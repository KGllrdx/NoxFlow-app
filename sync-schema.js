/**
 * NoxBudget (NoxFlow-app)
 * Author / Architect: Keith Alejandro Gallardo Iturbe
 * Development Assistance: Gemini / Google AI Studio
 * License: See LICENSE
 *
 * Stage 1 Sync Schema Helpers (Pure, DOM-free, Node-testable)
 * Provides consistent entity metadata, collision-free IDs, and soft-delete tombstones
 * without altering UI behavior or breaking legacy JSON backup compatibility.
 */

export const SYNC_SCHEMA_VERSION = 1;
export const DEVICE_ID_STORAGE_KEY = "noxflow_device_id";
export const SYNC_ENTITY_TYPES = ["period", "earner", "extra", "item", "purchase", "pinnedMonthly"];

let memoryDeviceId = "";

function generateUuidV4() {
  const c = typeof globalThis !== "undefined" ? globalThis.crypto : null;
  if (c && typeof c.randomUUID === "function") {
    return c.randomUUID();
  }
  const bytes = new Uint8Array(16);
  if (c && typeof c.getRandomValues === "function") {
    c.getRandomValues(bytes);
  } else {
    for (let i = 0; i < 16; i++) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/**
 * Generates a collision-resistant entity ID (prefix + UUIDv4) for newly created records.
 * Existing legacy IDs (e.g., p_1700..., i_1700...) are always preserved verbatim.
 */
export function genEntityId(prefix = "id") {
  const cleanPrefix = String(prefix || "id").replace(/[^a-zA-Z0-9_-]/g, "") || "id";
  return `${cleanPrefix}_${generateUuidV4()}`;
}

/**
 * Returns a stable per-device identifier persisted in storage (or in memory fallback).
 */
export function getOrCreateDeviceId(storage = null) {
  try {
    if (storage && typeof storage.getItem === "function") {
      const existing = String(storage.getItem(DEVICE_ID_STORAGE_KEY) || "").trim();
      if (existing) {
        memoryDeviceId = existing;
        return existing;
      }
    }
  } catch (_) {}
  if (memoryDeviceId) return memoryDeviceId;
  const created = genEntityId("dev");
  memoryDeviceId = created;
  try {
    if (storage && typeof storage.setItem === "function") {
      storage.setItem(DEVICE_ID_STORAGE_KEY, created);
    }
  } catch (_) {}
  return created;
}

function toValidTimestamp(raw, fallback = 0) {
  if (raw === null || raw === undefined || raw === "") return fallback;
  const n = Number(raw);
  if (Number.isFinite(n) && n >= 0) return Math.round(n);
  return fallback;
}

function toValidDeletedAt(raw) {
  if (raw === null || raw === undefined || raw === "" || raw === false) return null;
  const n = Number(raw);
  if (Number.isFinite(n) && n > 0) return Math.round(n);
  return null;
}

function toValidSchemaVersion(raw) {
  const n = Number(raw);
  if (Number.isFinite(n) && n >= 1) return Math.round(n);
  return SYNC_SCHEMA_VERSION;
}

/**
 * Creates a clean metadata object for a brand-new or derived entity.
 */
export function createSyncMeta({
  updatedAt = Date.now(),
  updatedBy = "legacy",
  deletedAt = null,
  schemaVersion = SYNC_SCHEMA_VERSION
} = {}) {
  return {
    updatedAt: toValidTimestamp(updatedAt, 0),
    updatedBy: String(updatedBy || "legacy").trim() || "legacy",
    deletedAt: toValidDeletedAt(deletedAt),
    schemaVersion: toValidSchemaVersion(schemaVersion)
  };
}

/**
 * Normalizes sync metadata fields from a raw/legacy object without inventing fresh timestamps.
 */
export function normalizeSyncMeta(raw, fallbackUpdatedBy = "legacy") {
  const obj = raw && typeof raw === "object" ? raw : {};
  return {
    updatedAt: toValidTimestamp(obj.updatedAt, 0),
    updatedBy: String(obj.updatedBy || fallbackUpdatedBy || "legacy").trim() || "legacy",
    deletedAt: toValidDeletedAt(obj.deletedAt),
    schemaVersion: toValidSchemaVersion(obj.schemaVersion)
  };
}

/**
 * Returns true if an entity exists and has not been soft-deleted.
 */
export function isActiveEntity(entity) {
  if (!entity || typeof entity !== "object") return false;
  return toValidDeletedAt(entity.deletedAt) === null;
}

/**
 * Stamps an entity with fresh modification metadata on user-initiated changes.
 */
export function touchEntity(entity, updatedBy = "local", nowTs = Date.now()) {
  if (!entity || typeof entity !== "object") return entity;
  const ts = toValidTimestamp(nowTs, Date.now());
  entity.updatedAt = ts;
  entity.updatedBy = String(updatedBy || "local").trim() || "local";
  if (entity.deletedAt === undefined) entity.deletedAt = null;
  if (entity.isDerived) delete entity.isDerived;
  entity.schemaVersion = SYNC_SCHEMA_VERSION;
  return entity;
}

/**
 * Builds a normalized soft-delete tombstone record.
 */
export function buildTombstone({
  entityType,
  id,
  periodId = "",
  itemId = "",
  pinId = "",
  debtId = "",
  updatedBy = "local",
  deletedAt = Date.now(),
  updatedAt = null,
  schemaVersion = SYNC_SCHEMA_VERSION
} = {}) {
  const cleanType = SYNC_ENTITY_TYPES.includes(entityType) ? entityType : String(entityType || "item");
  const cleanId = String(id || "").trim();
  if (!cleanId) return null;
  const delTs = toValidDeletedAt(deletedAt) || Date.now();
  const updTs = updatedAt != null ? Math.max(delTs, toValidTimestamp(updatedAt, delTs)) : delTs;
  const record = {
    entityType: cleanType,
    id: cleanId,
    updatedAt: updTs,
    updatedBy: String(updatedBy || "local").trim() || "local",
    deletedAt: delTs,
    schemaVersion: toValidSchemaVersion(schemaVersion)
  };
  if (periodId) record.periodId = String(periodId);
  if (itemId) record.itemId = String(itemId);
  if (pinId) record.pinId = String(pinId);
  if (debtId) record.debtId = String(debtId);
  return record;
}

/**
 * Inserts or updates a tombstone record in place, deduplicating by entityType:id
 * and keeping the entry with the newest deletedAt (tie-break: updatedAt, updatedBy).
 */
export function upsertTombstone(tombstones, entry) {
  const list = Array.isArray(tombstones) ? tombstones : [];
  if (!entry || !entry.id || !entry.entityType) return list;
  const key = `${entry.entityType}:${entry.id}`;
  const idx = list.findIndex((t) => t && `${t.entityType}:${t.id}` === key);
  if (idx < 0) {
    list.push(entry);
    return list;
  }
  const existing = list[idx];
  const exDel = toValidDeletedAt(existing.deletedAt) || 0;
  const newDel = toValidDeletedAt(entry.deletedAt) || 0;
  if (
    newDel > exDel ||
    (newDel === exDel && toValidTimestamp(entry.updatedAt, 0) > toValidTimestamp(existing.updatedAt, 0)) ||
    (newDel === exDel && toValidTimestamp(entry.updatedAt, 0) === toValidTimestamp(existing.updatedAt, 0) &&
      String(entry.updatedBy || "") > String(existing.updatedBy || ""))
  ) {
    list[idx] = entry;
  }
  return list;
}

/**
 * Validates and deduplicates an array of raw tombstones.
 */
export function normalizeTombstones(rawList) {
  if (!Array.isArray(rawList)) return [];
  const out = [];
  rawList.forEach((raw) => {
    if (!raw || typeof raw !== "object") return;
    const tb = buildTombstone({
      entityType: raw.entityType,
      id: raw.id,
      periodId: raw.periodId || "",
      itemId: raw.itemId || "",
      pinId: raw.pinId || "",
      debtId: raw.debtId || "",
      updatedBy: raw.updatedBy || "legacy",
      deletedAt: raw.deletedAt,
      updatedAt: raw.updatedAt,
      schemaVersion: raw.schemaVersion
    });
    if (tb) upsertTombstone(out, tb);
  });
  return out;
}

/**
 * Splits a normalized entity list into active entities (deletedAt === null)
 * and tombstone records for any entity carrying deletedAt != null.
 */
export function partitionActiveAndTombstones(entities, entityType, refs = {}) {
  const active = [];
  const tombstones = [];
  if (!Array.isArray(entities)) return { active, tombstones };
  entities.forEach((ent) => {
    if (!ent || typeof ent !== "object") return;
    const delAt = toValidDeletedAt(ent.deletedAt);
    if (delAt !== null) {
      const idVal = ent.id != null ? ent.id : (entityType === "pinnedMonthly" ? ent.pinId : "");
      const tb = buildTombstone({
        entityType,
        id: idVal,
        periodId: refs.periodId || ent.periodId || "",
        itemId: refs.itemId || ent.itemId || "",
        pinId: entityType === "item" ? (ent.pinId || "") : "",
        debtId: entityType === "item" ? (ent.debtId || "") : "",
        updatedBy: ent.updatedBy || "legacy",
        deletedAt: delAt,
        updatedAt: ent.updatedAt,
        schemaVersion: ent.schemaVersion
      });
      if (tb) upsertTombstone(tombstones, tb);
    } else {
      active.push(ent);
    }
  });
  return { active, tombstones };
}

/**
 * Generates soft-delete tombstones for a period and all of its active child entities
 * so child records cannot resurrect as orphans during future offline merges.
 */
export function collectPeriodTombstones(period, updatedBy = "local", nowTs = Date.now()) {
  if (!period || !period.id) return [];
  const ts = toValidTimestamp(nowTs, Date.now());
  const actor = String(updatedBy || "local").trim() || "local";
  const out = [];
  const pTb = buildTombstone({ entityType: "period", id: period.id, updatedBy: actor, deletedAt: ts });
  if (pTb) out.push(pTb);

  (period.earners || []).forEach((e) => {
    if (!e || !e.id) return;
    const tb = buildTombstone({ entityType: "earner", id: e.id, periodId: period.id, updatedBy: actor, deletedAt: ts });
    if (tb) out.push(tb);
  });
  (period.extraIncomes || []).forEach((ex) => {
    if (!ex || !ex.id) return;
    const tb = buildTombstone({ entityType: "extra", id: ex.id, periodId: period.id, updatedBy: actor, deletedAt: ts });
    if (tb) out.push(tb);
  });
  (period.items || []).forEach((it) => {
    if (!it || !it.id) return;
    const tb = buildTombstone({ entityType: "item", id: it.id, periodId: period.id, updatedBy: actor, deletedAt: ts });
    if (tb) out.push(tb);
    (it.purchases || []).forEach((pu) => {
      if (!pu || !pu.id) return;
      const puiTb = buildTombstone({
        entityType: "purchase",
        id: pu.id,
        periodId: period.id,
        itemId: it.id,
        updatedBy: actor,
        deletedAt: ts
      });
      if (puiTb) out.push(puiTb);
    });
  });
  return out;
}

/**
 * Pure helper to prune expired tombstones (intended for Stage 2/3 post-sync cleanup).
 */
export function compactTombstones(tombstones, { maxAgeMs = 90 * 24 * 60 * 60 * 1000, nowTs = Date.now() } = {}) {
  const list = normalizeTombstones(tombstones);
  const cutoff = toValidTimestamp(nowTs, Date.now()) - Math.max(0, Number(maxAgeMs) || 0);
  return list.filter((tb) => (toValidDeletedAt(tb.deletedAt) || 0) >= cutoff);
}

/**
 * Ensures root state and every nested entity carry Stage 1 sync metadata.
 * Idempotent: never bumps updatedAt on existing/legacy untouched records.
 */
export function ensureStateSyncMeta(stateObj, deviceId = "legacy") {
  if (!stateObj || typeof stateObj !== "object") return stateObj;
  stateObj.schemaVersion = toValidSchemaVersion(stateObj.schemaVersion);
  if (!stateObj.deviceId && deviceId && deviceId !== "legacy") {
    stateObj.deviceId = String(deviceId);
  } else if (stateObj.deviceId == null) {
    stateObj.deviceId = "";
  }
  const tombstones = normalizeTombstones(stateObj.tombstones);

  const applyMeta = (obj) => {
    if (!obj || typeof obj !== "object") return;
    const meta = normalizeSyncMeta(obj, "legacy");
    obj.updatedAt = meta.updatedAt;
    obj.updatedBy = meta.updatedBy;
    obj.deletedAt = meta.deletedAt;
    obj.schemaVersion = meta.schemaVersion;
  };

  if (Array.isArray(stateObj.pinnedMonthly)) {
    const activePins = [];
    stateObj.pinnedMonthly.forEach((tpl) => {
      if (!tpl || typeof tpl !== "object") return;
      applyMeta(tpl);
      if (tpl.deletedAt !== null) {
        const tb = buildTombstone({
          entityType: "pinnedMonthly",
          id: tpl.id || tpl.pinId,
          updatedBy: tpl.updatedBy,
          deletedAt: tpl.deletedAt,
          updatedAt: tpl.updatedAt,
          schemaVersion: tpl.schemaVersion
        });
        if (tb) upsertTombstone(tombstones, tb);
      } else {
        activePins.push(tpl);
      }
    });
    stateObj.pinnedMonthly = activePins;
  } else {
    stateObj.pinnedMonthly = [];
  }

  if (Array.isArray(stateObj.periods)) {
    const activePeriods = [];
    stateObj.periods.forEach((per) => {
      if (!per || typeof per !== "object") return;
      applyMeta(per);
      if (per.deletedAt !== null) {
        const tb = buildTombstone({
          entityType: "period",
          id: per.id,
          updatedBy: per.updatedBy,
          deletedAt: per.deletedAt,
          updatedAt: per.updatedAt,
          schemaVersion: per.schemaVersion
        });
        if (tb) upsertTombstone(tombstones, tb);
        return;
      }

      if (Array.isArray(per.earners)) {
        const nextEarners = [];
        per.earners.forEach((e) => {
          if (!e || typeof e !== "object") return;
          applyMeta(e);
          if (e.deletedAt !== null) {
            const tb = buildTombstone({
              entityType: "earner",
              id: e.id,
              periodId: per.id,
              updatedBy: e.updatedBy,
              deletedAt: e.deletedAt,
              updatedAt: e.updatedAt,
              schemaVersion: e.schemaVersion
            });
            if (tb) upsertTombstone(tombstones, tb);
          } else {
            nextEarners.push(e);
          }
        });
        per.earners = nextEarners;
      }

      if (Array.isArray(per.extraIncomes)) {
        const nextExtras = [];
        per.extraIncomes.forEach((ex) => {
          if (!ex || typeof ex !== "object") return;
          applyMeta(ex);
          if (ex.deletedAt !== null) {
            const tb = buildTombstone({
              entityType: "extra",
              id: ex.id,
              periodId: per.id,
              updatedBy: ex.updatedBy,
              deletedAt: ex.deletedAt,
              updatedAt: ex.updatedAt,
              schemaVersion: ex.schemaVersion
            });
            if (tb) upsertTombstone(tombstones, tb);
          } else {
            nextExtras.push(ex);
          }
        });
        per.extraIncomes = nextExtras;
      }

      if (Array.isArray(per.items)) {
        const nextItems = [];
        per.items.forEach((it) => {
          if (!it || typeof it !== "object") return;
          applyMeta(it);
          if (it.deletedAt !== null) {
            const tb = buildTombstone({
              entityType: "item",
              id: it.id,
              periodId: per.id,
              updatedBy: it.updatedBy,
              deletedAt: it.deletedAt,
              updatedAt: it.updatedAt,
              schemaVersion: it.schemaVersion
            });
            if (tb) upsertTombstone(tombstones, tb);
            return;
          }
          if (Array.isArray(it.purchases)) {
            const nextPurchases = [];
            it.purchases.forEach((pu) => {
              if (!pu || typeof pu !== "object") return;
              applyMeta(pu);
              if (pu.deletedAt !== null) {
                const tb = buildTombstone({
                  entityType: "purchase",
                  id: pu.id,
                  periodId: per.id,
                  itemId: it.id,
                  updatedBy: pu.updatedBy,
                  deletedAt: pu.deletedAt,
                  updatedAt: pu.updatedAt,
                  schemaVersion: pu.schemaVersion
                });
                if (tb) upsertTombstone(tombstones, tb);
              } else {
                nextPurchases.push(pu);
              }
            });
            it.purchases = nextPurchases;
          }
          nextItems.push(it);
        });
        per.items = nextItems;
      }

      activePeriods.push(per);
    });
    stateObj.periods = activePeriods;
  }

  stateObj.tombstones = tombstones;
  return stateObj;
}

/**
 * Fields computed dynamically by tax-engine.js that should NOT trigger sync writes
 * or overwrite another device's source fields during LWW merges.
 */
export const DERIVED_FIELDS = {
  period: ["projectedFunds", "realFunds", "realFundsFromEarners"],
  item: ["debtPriorPaid", "debtRemaining"]
};

/**
 * Returns a shallow clone of an entity stripped of purely derived fields and nested arrays,
 * suitable for flat IndexedDB storage and Stage 2 outbox payloads.
 */
export function stripDerivedForSync(entity, entityType) {
  if (!entity || typeof entity !== "object") return null;
  const copy = { ...entity };
  if (entityType === "period") {
    delete copy.earners;
    delete copy.extraIncomes;
    delete copy.items;
    DERIVED_FIELDS.period.forEach((k) => { delete copy[k]; });
  } else if (entityType === "item") {
    const hasPurchases = Array.isArray(entity.purchases) && entity.purchases.length > 0;
    delete copy.purchases;
    DERIVED_FIELDS.item.forEach((k) => { delete copy[k]; });
    if (hasPurchases) delete copy.real;
  }
  return copy;
}

/**
 * Flattens a nested NoxBudget state object into independent entity rows
 * keyed by `${budgetId}:${entityType}:${id}` for IndexedDB and Stage 2/4 sync.
 */
export function flattenStateToEntities(stateObj, budgetId = "default") {
  if (!stateObj || typeof stateObj !== "object") return [];
  const bid = String(budgetId || "default");
  const rows = [];
  const seen = new Set();

  const pushRow = (entityType, id, payload, refs = {}) => {
    const cleanId = String(id || "").trim();
    if (!cleanId) return;
    const pk = `${bid}:${entityType}:${cleanId}`;
    if (seen.has(pk)) return;
    seen.add(pk);
    const meta = normalizeSyncMeta(payload, "legacy");
    rows.push({
      pk,
      budgetId: bid,
      entityType,
      id: cleanId,
      periodId: refs.periodId ? String(refs.periodId) : "",
      itemId: refs.itemId ? String(refs.itemId) : "",
      updatedAt: meta.updatedAt,
      updatedBy: meta.updatedBy,
      deletedAt: meta.deletedAt,
      schemaVersion: meta.schemaVersion,
      data: stripDerivedForSync(payload, entityType)
    });
  };

  (stateObj.pinnedMonthly || []).forEach((tpl) => {
    if (!tpl) return;
    pushRow("pinnedMonthly", tpl.id || tpl.pinId, tpl);
  });

  (stateObj.periods || []).forEach((per) => {
    if (!per || !per.id) return;
    pushRow("period", per.id, per);
    (per.earners || []).forEach((e) => {
      if (e && e.id) pushRow("earner", e.id, e, { periodId: per.id });
    });
    (per.extraIncomes || []).forEach((ex) => {
      if (ex && ex.id) pushRow("extra", ex.id, ex, { periodId: per.id });
    });
    (per.items || []).forEach((it) => {
      if (!it || !it.id) return;
      pushRow("item", it.id, it, { periodId: per.id });
      (it.purchases || []).forEach((pu) => {
        if (pu && pu.id) pushRow("purchase", pu.id, pu, { periodId: per.id, itemId: it.id });
      });
    });
  });

  (stateObj.tombstones || []).forEach((tb) => {
    if (!tb || !tb.entityType || !tb.id) return;
    const pk = `${bid}:${tb.entityType}:${tb.id}`;
    if (seen.has(pk)) return;
    seen.add(pk);
    rows.push({
      pk,
      budgetId: bid,
      entityType: tb.entityType,
      id: String(tb.id),
      periodId: tb.periodId ? String(tb.periodId) : "",
      itemId: tb.itemId ? String(tb.itemId) : "",
      updatedAt: toValidTimestamp(tb.updatedAt, 0),
      updatedBy: String(tb.updatedBy || "local"),
      deletedAt: toValidDeletedAt(tb.deletedAt) || Date.now(),
      schemaVersion: toValidSchemaVersion(tb.schemaVersion),
      data: null
    });
  });

  return rows;
}

