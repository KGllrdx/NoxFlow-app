/**
 * NoxBudget (NoxFlow-app)
 * Author / Architect: Keith Alejandro Gallardo Iturbe
 * Development Assistance: Gemini / Google AI Studio
 * License: See LICENSE
 *
 * Stage 2 Offline-First Sync Engine (Pure, DOM-free, Node-testable)
 * Provides:
 * - Deterministic entity diffing into ordered outbox operations (ignoring derived fields/rows)
 * - Outbox coalescing per (budgetId, entityType, entityId)
 * - Per-entity Last-Write-Wins (LWW) merging with tombstone & parent-cascade protection
 * - Safe state reconstruction from merged flat entity rows
 */

import {
  SYNC_SCHEMA_VERSION,
  SYNC_ENTITY_TYPES,
  genEntityId,
  normalizeSyncMeta,
  upsertTombstone,
  flattenStateToEntities
} from "./sync-schema.js";

const DEFAULT_BUDGET_ID = "default";
const VOLATILE_META_KEYS = new Set(["updatedAt", "updatedBy", "schemaVersion"]);

function toTs(raw, fallback = 0) {
  if (raw === null || raw === undefined || raw === "") return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? Math.round(n) : fallback;
}

function toDelTs(raw) {
  if (raw === null || raw === undefined || raw === "" || raw === false) return null;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : null;
}

/**
 * Canonical JSON serialization with sorted keys so field order never triggers bogus diffs.
 */
export function stableSerialize(value, { stripKeys = null } = {}) {
  const skip = stripKeys instanceof Set ? stripKeys : null;
  const normalize = (val) => {
    if (val === undefined) return null;
    if (val === null || typeof val !== "object") return val;
    if (Array.isArray(val)) return val.map(normalize);
    const out = {};
    Object.keys(val).sort().forEach((k) => {
      if (skip && skip.has(k)) return;
      if (val[k] !== undefined) out[k] = normalize(val[k]);
    });
    return out;
  };
  return JSON.stringify(normalize(value));
}

/**
 * Returns true if a flat entity row was auto-synthesized by tax-engine carry-forward
 * and has not yet been touched by a real user edit.
 */
export function isDerivedEntityRow(row) {
  if (!row || row.deletedAt != null || !row.data) return false;
  return row.updatedBy === "derived" || row.data.isDerived === true;
}

function effectiveTimestamp(rec) {
  if (!rec) return 0;
  const del = toDelTs(rec.deletedAt);
  const upd = toTs(rec.updatedAt, 0);
  return del !== null ? Math.max(del, upd) : upd;
}

function normalizeRow(row) {
  if (!row || !row.entityType || !row.id) return null;
  const budgetId = String(row.budgetId || DEFAULT_BUDGET_ID);
  const entityType = String(row.entityType);
  const id = String(row.id);
  const del = toDelTs(row.deletedAt);
  const upd = toTs(row.updatedAt, del !== null ? del : 0);
  const pk = row.pk ? String(row.pk) : `${budgetId}:${entityType}:${id}`;
  return {
    pk,
    budgetId,
    entityType,
    id,
    periodId: row.periodId ? String(row.periodId) : "",
    itemId: row.itemId ? String(row.itemId) : "",
    pinId: row.pinId ? String(row.pinId) : (row.data && row.data.pinId ? String(row.data.pinId) : ""),
    debtId: row.debtId ? String(row.debtId) : (row.data && row.data.debtId ? String(row.data.debtId) : ""),
    updatedAt: upd,
    updatedBy: String(row.updatedBy || "legacy").trim() || "legacy",
    deletedAt: del,
    schemaVersion: Number(row.schemaVersion) >= 1 ? Math.round(Number(row.schemaVersion)) : SYNC_SCHEMA_VERSION,
    data: del !== null ? null : (row.data && typeof row.data === "object" ? { ...row.data } : null)
  };
}

/**
 * Deterministic LWW comparator between two entity rows or outbox ops.
 * Returns 1 if `a` wins, -1 if `b` wins, 0 if exact tie.
 *
 * Rules:
 * 1. Higher effective timestamp (max(deletedAt, updatedAt)) wins.
 * 2. On timestamp tie, a tombstone (deletedAt != null) beats an active record.
 * 3. On remaining tie, lexicographically higher updatedBy wins (deterministic across devices).
 */
export function compareEntityVersions(a, b) {
  const effA = effectiveTimestamp(a);
  const effB = effectiveTimestamp(b);
  if (effA !== effB) return effA > effB ? 1 : -1;

  const delA = toDelTs(a && a.deletedAt) !== null;
  const delB = toDelTs(b && b.deletedAt) !== null;
  if (delA !== delB) return delA ? 1 : -1;

  const byA = String((a && a.updatedBy) || "");
  const byB = String((b && b.updatedBy) || "");
  if (byA !== byB) return byA > byB ? 1 : -1;

  return 0;
}

/**
 * Computes minimal outbox operations between two snapshots of NoxBudget state.
 * - Derived fields (projectedFunds, debtPriorPaid, real when purchases exist) are already stripped.
 * - Auto-synthesized derived items do NOT emit upsert or phantom delete ops.
 * - Explicit tombstones emit `delete` ops so deletions propagate across offline devices.
 */
export function diffStatesToOutboxOps(prevState, nextState, {
  budgetId = DEFAULT_BUDGET_ID,
  deviceId = "local",
  nowTs = Date.now()
} = {}) {
  const bid = String(budgetId || DEFAULT_BUDGET_ID);
  const actor = String(deviceId || "local").trim() || "local";
  const createdAt = toTs(nowTs, Date.now());

  const prevRows = prevState ? flattenStateToEntities(prevState, bid) : [];
  const nextRows = nextState ? flattenStateToEntities(nextState, bid) : [];

  const prevMap = new Map();
  prevRows.forEach((raw) => {
    const r = normalizeRow(raw);
    if (r) prevMap.set(r.pk, r);
  });

  const tbMetaByKey = new Map();
  if (nextState && Array.isArray(nextState.tombstones)) {
    nextState.tombstones.forEach((tb) => {
      if (!tb || !tb.entityType || !tb.id) return;
      tbMetaByKey.set(`${bid}:${tb.entityType}:${tb.id}`, tb);
    });
  }

  const ops = [];
  nextRows.forEach((rawNext) => {
    const nextRow = normalizeRow(rawNext);
    if (!nextRow) return;
    const prevRow = prevMap.get(nextRow.pk) || null;

    if (nextRow.deletedAt !== null) {
      const tbExtra = tbMetaByKey.get(nextRow.pk) || null;
      const shouldEmitDelete =
        !prevRow ||
        prevRow.deletedAt === null ||
        compareEntityVersions(nextRow, prevRow) > 0;
      if (!shouldEmitDelete) return;
      ops.push({
        opId: genEntityId("op"),
        budgetId: bid,
        entityType: nextRow.entityType,
        entityId: nextRow.id,
        periodId: nextRow.periodId,
        itemId: nextRow.itemId,
        pinId: (tbExtra && tbExtra.pinId) ? String(tbExtra.pinId) : "",
        debtId: (tbExtra && tbExtra.debtId) ? String(tbExtra.debtId) : "",
        op: "delete",
        updatedAt: Math.max(nextRow.updatedAt, nextRow.deletedAt),
        updatedBy: nextRow.updatedBy || actor,
        deletedAt: nextRow.deletedAt,
        schemaVersion: nextRow.schemaVersion,
        payload: null,
        status: "pending",
        createdAt
      });
      return;
    }

    // Never enqueue purely derived carry-forward records until a user edits them.
    if (isDerivedEntityRow(nextRow)) return;

    if (!prevRow || prevRow.deletedAt !== null) {
      ops.push({
        opId: genEntityId("op"),
        budgetId: bid,
        entityType: nextRow.entityType,
        entityId: nextRow.id,
        periodId: nextRow.periodId,
        itemId: nextRow.itemId,
        pinId: nextRow.pinId,
        debtId: nextRow.debtId,
        op: "upsert",
        updatedAt: nextRow.updatedAt || createdAt,
        updatedBy: nextRow.updatedBy || actor,
        deletedAt: null,
        schemaVersion: nextRow.schemaVersion,
        payload: nextRow.data,
        status: "pending",
        createdAt
      });
      return;
    }

    const wasDerived = isDerivedEntityRow(prevRow);
    const prevSig = stableSerialize(prevRow.data, { stripKeys: VOLATILE_META_KEYS });
    const nextSig = stableSerialize(nextRow.data, { stripKeys: VOLATILE_META_KEYS });
    const refsChanged = prevRow.periodId !== nextRow.periodId || prevRow.itemId !== nextRow.itemId;

    if (wasDerived || refsChanged || prevSig !== nextSig) {
      ops.push({
        opId: genEntityId("op"),
        budgetId: bid,
        entityType: nextRow.entityType,
        entityId: nextRow.id,
        periodId: nextRow.periodId,
        itemId: nextRow.itemId,
        pinId: nextRow.pinId,
        debtId: nextRow.debtId,
        op: "upsert",
        updatedAt: nextRow.updatedAt || createdAt,
        updatedBy: nextRow.updatedBy || actor,
        deletedAt: null,
        schemaVersion: nextRow.schemaVersion,
        payload: nextRow.data,
        status: "pending",
        createdAt
      });
    }
  });

  return ops;
}

/**
 * Coalesces pending outbox operations by (budgetId, entityType, entityId),
 * keeping only the winning version according to LWW rules.
 * Returns { kept, replacedOpIds }.
 */
export function coalesceOutboxOps(ops = []) {
  const byKey = new Map();
  const replacedOpIds = [];

  (Array.isArray(ops) ? ops : []).forEach((op) => {
    if (!op || !op.opId || !op.entityType || !op.entityId) return;
    const key = `${op.budgetId || DEFAULT_BUDGET_ID}:${op.entityType}:${op.entityId}`;
    const existing = byKey.get(key);
    if (!existing) {
      byKey.set(key, op);
      return;
    }
    const cmp = compareEntityVersions(op, existing);
    if (cmp > 0 || (cmp === 0 && toTs(op.createdAt, 0) >= toTs(existing.createdAt, 0))) {
      replacedOpIds.push(existing.opId);
      byKey.set(key, op);
    } else {
      replacedOpIds.push(op.opId);
    }
  });

  const kept = Array.from(byKey.values()).sort(
    (a, b) => toTs(a.createdAt, 0) - toTs(b.createdAt, 0)
  );
  return { kept, replacedOpIds };
}

/**
 * Converts a list of outbox operations into flat entity rows so they can be merged
 * directly with local or remote state via mergeEntityRows.
 */
export function outboxOpsToEntityRows(ops = []) {
  return (Array.isArray(ops) ? ops : [])
    .filter((op) => op && op.entityType && op.entityId)
    .map((op) => {
      const budgetId = String(op.budgetId || DEFAULT_BUDGET_ID);
      const isDel = op.op === "delete" || toDelTs(op.deletedAt) !== null;
      return normalizeRow({
        pk: `${budgetId}:${op.entityType}:${op.entityId}`,
        budgetId,
        entityType: op.entityType,
        id: op.entityId,
        periodId: op.periodId || "",
        itemId: op.itemId || "",
        pinId: op.pinId || "",
        debtId: op.debtId || "",
        updatedAt: op.updatedAt,
        updatedBy: op.updatedBy,
        deletedAt: isDel ? (toDelTs(op.deletedAt) || toTs(op.updatedAt, Date.now())) : null,
        schemaVersion: op.schemaVersion,
        data: isDel ? null : op.payload
      });
    })
    .filter(Boolean);
}

/**
 * Merges two sets of flat entity rows using per-entity Last-Write-Wins (LWW),
 * tombstone dominance on timestamp ties, and parent-period/parent-item delete cascades.
 */
export function mergeEntityRows(localRows = [], remoteRows = []) {
  const stats = {
    localKept: 0,
    remoteApplied: 0,
    conflictsResolved: 0,
    tombstonesWon: 0,
    cascadeSuppressed: 0
  };

  const mergedMap = new Map();
  (Array.isArray(localRows) ? localRows : []).forEach((raw) => {
    const row = normalizeRow(raw);
    if (row) mergedMap.set(row.pk, row);
  });

  const seenRemote = new Set();
  (Array.isArray(remoteRows) ? remoteRows : []).forEach((raw) => {
    const rem = normalizeRow(raw);
    if (!rem) return;
    seenRemote.add(rem.pk);
    const loc = mergedMap.get(rem.pk);
    if (!loc) {
      mergedMap.set(rem.pk, rem);
      stats.remoteApplied++;
      if (rem.deletedAt !== null) stats.tombstonesWon++;
      return;
    }

    const sameState =
      (loc.deletedAt === null) === (rem.deletedAt === null) &&
      stableSerialize(loc.data, { stripKeys: VOLATILE_META_KEYS }) ===
        stableSerialize(rem.data, { stripKeys: VOLATILE_META_KEYS });

    const cmp = compareEntityVersions(rem, loc);
    if (!sameState) stats.conflictsResolved++;

    if (cmp > 0) {
      mergedMap.set(rem.pk, rem);
      stats.remoteApplied++;
      if (rem.deletedAt !== null && loc.deletedAt === null) stats.tombstonesWon++;
    } else {
      stats.localKept++;
      if (loc.deletedAt !== null && rem.deletedAt === null) stats.tombstonesWon++;
    }
  });

  // Count untouched local-only rows
  mergedMap.forEach((row, pk) => {
    if (!seenRemote.has(pk)) stats.localKept++;
  });

  // Build parent tombstone cutoffs so stale offline edits under a deleted period/item do not resurrect orphans.
  const deletedPeriodCutoff = new Map();
  const deletedItemCutoff = new Map();
  mergedMap.forEach((row) => {
    if (row.deletedAt === null) return;
    const cutoff = effectiveTimestamp(row);
    if (row.entityType === "period") {
      deletedPeriodCutoff.set(`${row.budgetId}:${row.id}`, cutoff);
    } else if (row.entityType === "item") {
      deletedItemCutoff.set(`${row.budgetId}:${row.id}`, cutoff);
    }
  });

  const mergedRows = [];
  mergedMap.forEach((row) => {
    if (row.deletedAt === null) {
      if (row.periodId) {
        const pCut = deletedPeriodCutoff.get(`${row.budgetId}:${row.periodId}`);
        if (pCut !== undefined && effectiveTimestamp(row) <= pCut) {
          stats.cascadeSuppressed++;
          return;
        }
      }
      if (row.entityType === "purchase" && row.itemId) {
        const iCut = deletedItemCutoff.get(`${row.budgetId}:${row.itemId}`);
        if (iCut !== undefined && effectiveTimestamp(row) <= iCut) {
          stats.cascadeSuppressed++;
          return;
        }
      }
    }
    mergedRows.push(row);
  });

  mergedRows.sort((a, b) => {
    const tA = SYNC_ENTITY_TYPES.indexOf(a.entityType);
    const tB = SYNC_ENTITY_TYPES.indexOf(b.entityType);
    if (tA !== tB) return tA - tB;
    return a.id < b.id ? -1 : (a.id > b.id ? 1 : 0);
  });

  return { mergedRows, stats };
}

function comparePeriodDesc(a, b) {
  const da = String((a && a.date) || "");
  const db = String((b && b.date) || "");
  if (da !== db) return db.localeCompare(da);
  const ia = String((a && a.id) || "");
  const ib = String((b && b.id) || "");
  return ib.localeCompare(ia);
}

/**
 * Reconstructs a nested NoxBudget state object from merged flat entity rows,
 * preserving local UI preferences from `basePrefs`.
 */
export function reconstructStateFromEntityRows(rows = [], basePrefs = {}) {
  const next = basePrefs && typeof basePrefs === "object" ? { ...basePrefs } : {};
  const periodsById = new Map();
  const itemsById = new Map();
  const pinnedMonthly = [];
  const tombstones = [];

  const earnersQueue = [];
  const extrasQueue = [];
  const itemsQueue = [];
  const purchasesQueue = [];

  (Array.isArray(rows) ? rows : []).forEach((raw) => {
    const row = normalizeRow(raw);
    if (!row) return;
    if (row.deletedAt !== null) {
      const tb = {
        entityType: row.entityType,
        id: row.id,
        updatedAt: row.updatedAt,
        updatedBy: row.updatedBy,
        deletedAt: row.deletedAt,
        schemaVersion: row.schemaVersion
      };
      if (row.periodId) tb.periodId = row.periodId;
      if (row.itemId) tb.itemId = row.itemId;
      if (row.pinId) tb.pinId = row.pinId;
      if (row.debtId) tb.debtId = row.debtId;
      upsertTombstone(tombstones, tb);
      return;
    }

    const meta = normalizeSyncMeta(row, row.updatedBy);
    const body = { ...(row.data || {}), id: row.id, ...meta };

    if (row.entityType === "period") {
      body.earners = [];
      body.extraIncomes = [];
      body.items = [];
      periodsById.set(row.id, body);
    } else if (row.entityType === "pinnedMonthly") {
      pinnedMonthly.push(body);
    } else if (row.entityType === "earner") {
      earnersQueue.push({ periodId: row.periodId, body });
    } else if (row.entityType === "extra") {
      extrasQueue.push({ periodId: row.periodId, body });
    } else if (row.entityType === "item") {
      body.purchases = [];
      itemsById.set(row.id, body);
      itemsQueue.push({ periodId: row.periodId, body });
    } else if (row.entityType === "purchase") {
      purchasesQueue.push({ itemId: row.itemId, body });
    }
  });

  earnersQueue.forEach(({ periodId, body }) => {
    const per = periodsById.get(periodId);
    if (per) per.earners.push(body);
  });
  extrasQueue.forEach(({ periodId, body }) => {
    const per = periodsById.get(periodId);
    if (per) per.extraIncomes.push(body);
  });
  itemsQueue.forEach(({ periodId, body }) => {
    const per = periodsById.get(periodId);
    if (per) per.items.push(body);
  });
  purchasesQueue.forEach(({ itemId, body }) => {
    const it = itemsById.get(itemId);
    if (it) it.purchases.push(body);
  });

  // Sync item.real from purchases when purchases exist so reconstructed totals are consistent immediately.
  itemsById.forEach((it) => {
    if (Array.isArray(it.purchases) && it.purchases.length > 0) {
      const sum = it.purchases.reduce((acc, pu) => {
        const amt = Number(pu && pu.amount);
        const signed = (it.cat === "savings" && pu && pu.kind === "withdrawal") ? -Math.abs(amt || 0) : (Number.isFinite(amt) ? amt : 0);
        return acc + signed;
      }, 0);
      it.real = sum.toFixed(2);
    }
  });

  const periods = Array.from(periodsById.values()).sort(comparePeriodDesc);
  next.schemaVersion = SYNC_SCHEMA_VERSION;
  next.periods = periods;
  next.pinnedMonthly = pinnedMonthly;
  next.tombstones = tombstones;
  next.activeId = next.activeId && periods.some((p) => p.id === next.activeId)
    ? next.activeId
    : (periods.length > 0 ? periods[0].id : "");
  return next;
}

/**
 * High-level helper merging a local state snapshot with a remote state snapshot
 * (and optional pending local outbox ops) using per-entity LWW semantics.
 */
export function mergeStates(localState, remoteState, {
  budgetId = DEFAULT_BUDGET_ID,
  pendingOutboxOps = []
} = {}) {
  const bid = String(budgetId || DEFAULT_BUDGET_ID);
  const localRows = flattenStateToEntities(localState || {}, bid);
  const pendingRows = outboxOpsToEntityRows(pendingOutboxOps);
  const remoteRows = flattenStateToEntities(remoteState || {}, bid);

  // Local pending outbox ops overlay local snapshot before merging against remote.
  const localWithPending = pendingRows.length > 0
    ? mergeEntityRows(localRows, pendingRows).mergedRows
    : localRows;

  const { mergedRows, stats } = mergeEntityRows(localWithPending, remoteRows);
  const mergedState = reconstructStateFromEntityRows(mergedRows, localState || {});
  return { mergedState, mergedRows, stats };
}
