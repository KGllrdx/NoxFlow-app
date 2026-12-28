/**
 * NoxBudget (NoxFlow-app)
 * Author / Architect: Keith Alejandro Gallardo Iturbe
 * Development Assistance: Gemini / Google AI Studio
 * License: See LICENSE
 *
 * Stage 0/2 Local Persistence Layer (IndexedDB)
 * Dependency-free, Node/SSR-safe wrapper around IndexedDB providing:
 * - `meta`: device/migration/cursor metadata
 * - `snapshots`: per-budget full snapshots (non-blocking mirror during Stage 0/1)
 * - `entities`: flat per-entity rows partitioned by budgetId (ready for Stage 2/4)
 * - `outbox`: ordered pending sync operations queue (ready for Stage 2/3)
 *
 * Never removes or breaks localStorage["noxflow_v7_state"] continuity.
 */

import { SYNC_SCHEMA_VERSION, flattenStateToEntities } from "./sync-schema.js";
import { coalesceOutboxOps } from "./sync-engine.js";

export const IDB_NAME = "noxbudget_local_db";
export const IDB_VERSION = 1;
export const DEFAULT_BUDGET_ID = "default";

const STORE_META = "meta";
const STORE_SNAPSHOTS = "snapshots";
const STORE_ENTITIES = "entities";
const STORE_OUTBOX = "outbox";

let dbPromise = null;

/**
 * Returns true when running in an environment with IndexedDB available.
 */
export function isIndexedDbAvailable(idb = typeof globalThis !== "undefined" ? globalThis.indexedDB : null) {
  return Boolean(idb && typeof idb.open === "function");
}

function requestToPromise(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error("IndexedDB request failed"));
  });
}

function txDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error("IndexedDB transaction failed"));
    tx.onabort = () => reject(tx.error || new Error("IndexedDB transaction aborted"));
  });
}

/**
 * Opens (and initializes schema for) the local IndexedDB database.
 * Returns null gracefully if IndexedDB is unavailable or blocked.
 */
export function openNoxDb(idb = typeof globalThis !== "undefined" ? globalThis.indexedDB : null) {
  if (!isIndexedDbAvailable(idb)) return Promise.resolve(null);
  if (dbPromise && idb === globalThis.indexedDB) return dbPromise;

  const p = new Promise((resolve) => {
    let settled = false;
    const finish = (val) => {
      if (settled) return;
      settled = true;
      resolve(val);
    };
    try {
      const req = idb.open(IDB_NAME, IDB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_META)) {
          db.createObjectStore(STORE_META, { keyPath: "key" });
        }
        if (!db.objectStoreNames.contains(STORE_SNAPSHOTS)) {
          db.createObjectStore(STORE_SNAPSHOTS, { keyPath: "budgetId" });
        }
        if (!db.objectStoreNames.contains(STORE_ENTITIES)) {
          const entStore = db.createObjectStore(STORE_ENTITIES, { keyPath: "pk" });
          entStore.createIndex("by_budget", "budgetId", { unique: false });
          entStore.createIndex("by_budget_type", ["budgetId", "entityType"], { unique: false });
          entStore.createIndex("by_updatedAt", "updatedAt", { unique: false });
        }
        if (!db.objectStoreNames.contains(STORE_OUTBOX)) {
          const outStore = db.createObjectStore(STORE_OUTBOX, { keyPath: "opId" });
          outStore.createIndex("by_budget", "budgetId", { unique: false });
          outStore.createIndex("by_status", "status", { unique: false });
          outStore.createIndex("by_createdAt", "createdAt", { unique: false });
        }
      };
      req.onsuccess = () => {
        const db = req.result;
        db.onversionchange = () => {
          try { db.close(); } catch (_) {}
          if (idb === globalThis.indexedDB) dbPromise = null;
        };
        finish(db);
      };
      req.onerror = () => finish(null);
      req.onblocked = () => finish(null);
    } catch (_) {
      finish(null);
    }
  });

  if (idb === globalThis.indexedDB) dbPromise = p;
  return p;
}

export async function idbGetMeta(key, dbOverride = null) {
  const db = dbOverride || await openNoxDb();
  if (!db) return null;
  try {
    const tx = db.transaction(STORE_META, "readonly");
    const row = await requestToPromise(tx.objectStore(STORE_META).get(String(key)));
    return row ? row.value : null;
  } catch (_) {
    return null;
  }
}

export async function idbSetMeta(key, value, dbOverride = null) {
  const db = dbOverride || await openNoxDb();
  if (!db) return false;
  try {
    const tx = db.transaction(STORE_META, "readwrite");
    tx.objectStore(STORE_META).put({ key: String(key), value, updatedAt: Date.now() });
    await txDone(tx);
    return true;
  } catch (_) {
    return false;
  }
}

export async function idbSaveSnapshot(stateObj, budgetId = DEFAULT_BUDGET_ID, dbOverride = null) {
  const db = dbOverride || await openNoxDb();
  if (!db || !stateObj || typeof stateObj !== "object") return false;
  try {
    const record = {
      budgetId: String(budgetId || DEFAULT_BUDGET_ID),
      schemaVersion: stateObj.schemaVersion || SYNC_SCHEMA_VERSION,
      savedAt: Date.now(),
      state: stateObj
    };
    const tx = db.transaction(STORE_SNAPSHOTS, "readwrite");
    tx.objectStore(STORE_SNAPSHOTS).put(record);
    await txDone(tx);
    return true;
  } catch (_) {
    return false;
  }
}

export async function idbLoadSnapshot(budgetId = DEFAULT_BUDGET_ID, dbOverride = null) {
  const db = dbOverride || await openNoxDb();
  if (!db) return null;
  try {
    const tx = db.transaction(STORE_SNAPSHOTS, "readonly");
    const row = await requestToPromise(tx.objectStore(STORE_SNAPSHOTS).get(String(budgetId || DEFAULT_BUDGET_ID)));
    return row ? row.state : null;
  } catch (_) {
    return null;
  }
}

/**
 * Mirrors flat entity rows (plus tombstones) into the `entities` store for a budgetId.
 * Keeps `pk = "${budgetId}:${entityType}:${id}"` so Stage 2/4 can query per-entity or per-budget cleanly.
 */
export async function idbSyncEntityMirror(stateObj, budgetId = DEFAULT_BUDGET_ID, dbOverride = null) {
  const db = dbOverride || await openNoxDb();
  if (!db || !stateObj || typeof stateObj !== "object") return false;
  try {
    const bid = String(budgetId || DEFAULT_BUDGET_ID);
    const flatRows = flattenStateToEntities(stateObj, bid);
    const tx = db.transaction(STORE_ENTITIES, "readwrite");
    const store = tx.objectStore(STORE_ENTITIES);
    const idx = store.index("by_budget");
    const existingKeys = await requestToPromise(idx.getAllKeys(bid));
    const nextKeySet = new Set(flatRows.map((r) => r.pk));

    (existingKeys || []).forEach((pk) => {
      if (!nextKeySet.has(pk)) store.delete(pk);
    });
    flatRows.forEach((row) => {
      store.put(row);
    });
    await txDone(tx);
    return true;
  } catch (_) {
    return false;
  }
}

export async function idbGetEntitiesByBudget(budgetId = DEFAULT_BUDGET_ID, dbOverride = null) {
  const db = dbOverride || await openNoxDb();
  if (!db) return [];
  try {
    const bid = String(budgetId || DEFAULT_BUDGET_ID);
    const tx = db.transaction(STORE_ENTITIES, "readonly");
    const rows = await requestToPromise(tx.objectStore(STORE_ENTITIES).index("by_budget").getAll(bid));
    return Array.isArray(rows) ? rows : [];
  } catch (_) {
    return [];
  }
}

/**
 * One-shot idempotent migration/mirror from the synchronous localStorage state into IndexedDB.
 * Does NOT delete or mutate localStorage["noxflow_v7_state"].
 */
export async function mirrorStateToIndexedDb(stateObj, {
  budgetId = DEFAULT_BUDGET_ID,
  deviceId = "",
  markInitialMigration = false,
  dbOverride = null
} = {}) {
  const db = dbOverride || await openNoxDb();
  if (!db || !stateObj || typeof stateObj !== "object") return false;
  const bid = String(budgetId || DEFAULT_BUDGET_ID);
  const okSnap = await idbSaveSnapshot(stateObj, bid, db);
  const okEnt = await idbSyncEntityMirror(stateObj, bid, db);
  if (deviceId) {
    await idbSetMeta("deviceId", String(deviceId), db);
  }
  if (markInitialMigration) {
    const existing = await idbGetMeta("migratedFromLocalStorageAt", db);
    if (!existing) {
      await idbSetMeta("migratedFromLocalStorageAt", Date.now(), db);
    }
  }
  return Boolean(okSnap && okEnt);
}

/**
 * Stage 2-ready helper: writes/reads pending outbox records.
 */
export async function idbPutOutboxOp(op, dbOverride = null) {
  const db = dbOverride || await openNoxDb();
  if (!db || !op || !op.opId) return false;
  try {
    const tx = db.transaction(STORE_OUTBOX, "readwrite");
    tx.objectStore(STORE_OUTBOX).put({
      ...op,
      budgetId: String(op.budgetId || DEFAULT_BUDGET_ID),
      status: op.status || "pending",
      createdAt: Number(op.createdAt) || Date.now()
    });
    await txDone(tx);
    return true;
  } catch (_) {
    return false;
  }
}

export async function idbGetPendingOutbox(budgetId = DEFAULT_BUDGET_ID, dbOverride = null) {
  const db = dbOverride || await openNoxDb();
  if (!db) return [];
  try {
    const bid = String(budgetId || DEFAULT_BUDGET_ID);
    const tx = db.transaction(STORE_OUTBOX, "readonly");
    const rows = await requestToPromise(tx.objectStore(STORE_OUTBOX).index("by_budget").getAll(bid));
    return (Array.isArray(rows) ? rows : [])
      .filter((r) => r && r.status === "pending")
      .sort((a, b) => (Number(a.createdAt) || 0) - (Number(b.createdAt) || 0));
  } catch (_) {
    return [];
  }
}

/**
 * Atomically enqueues a batch of outbox operations and coalesces pending duplicates
 * for the same (budgetId, entityType, entityId) using LWW rules.
 */
export async function idbEnqueueOutboxOps(ops = [], { budgetId = DEFAULT_BUDGET_ID, dbOverride = null } = {}) {
  const list = Array.isArray(ops) ? ops.filter((o) => o && o.opId && o.entityType && o.entityId) : [];
  if (list.length === 0) return { ok: true, enqueued: 0, coalescedRemoved: 0 };
  const db = dbOverride || await openNoxDb();
  if (!db) return { ok: false, enqueued: 0, coalescedRemoved: 0 };
  try {
    const bid = String(budgetId || DEFAULT_BUDGET_ID);
    const tx = db.transaction(STORE_OUTBOX, "readwrite");
    const store = tx.objectStore(STORE_OUTBOX);
    const existingRows = await requestToPromise(store.index("by_budget").getAll(bid));
    const existingPending = (Array.isArray(existingRows) ? existingRows : []).filter((r) => r && r.status === "pending");

    const normalizedNew = list.map((op) => ({
      ...op,
      budgetId: String(op.budgetId || bid),
      status: "pending",
      createdAt: Number(op.createdAt) || Date.now()
    }));

    const { kept, replacedOpIds } = coalesceOutboxOps([...existingPending, ...normalizedNew]);
    const existingIds = new Set(existingPending.map((r) => r.opId));
    replacedOpIds.forEach((opId) => {
      if (existingIds.has(opId)) store.delete(opId);
    });
    kept.forEach((op) => {
      store.put(op);
    });
    await txDone(tx);
    return {
      ok: true,
      enqueued: kept.filter((o) => !existingIds.has(o.opId)).length,
      coalescedRemoved: replacedOpIds.filter((id) => existingIds.has(id)).length
    };
  } catch (_) {
    return { ok: false, enqueued: 0, coalescedRemoved: 0 };
  }
}

/**
 * Marks pushed outbox operations as synced (or removes them if `remove: true`).
 */
export async function idbAckOutboxOps(opIds = [], { status = "synced", syncedAt = Date.now(), remove = false, dbOverride = null } = {}) {
  const ids = Array.isArray(opIds) ? opIds.map(String).filter(Boolean) : [];
  if (ids.length === 0) return true;
  const db = dbOverride || await openNoxDb();
  if (!db) return false;
  try {
    const tx = db.transaction(STORE_OUTBOX, "readwrite");
    const store = tx.objectStore(STORE_OUTBOX);
    for (const opId of ids) {
      if (remove) {
        store.delete(opId);
      } else {
        const row = await requestToPromise(store.get(opId));
        if (row) {
          row.status = status;
          row.syncedAt = Number(syncedAt) || Date.now();
          store.put(row);
        }
      }
    }
    await txDone(tx);
    return true;
  } catch (_) {
    return false;
  }
}

/**
 * Deletes already-synced outbox rows for a budgetId to keep local storage compact.
 */
export async function idbClearSyncedOutbox(budgetId = DEFAULT_BUDGET_ID, dbOverride = null) {
  const db = dbOverride || await openNoxDb();
  if (!db) return false;
  try {
    const bid = String(budgetId || DEFAULT_BUDGET_ID);
    const tx = db.transaction(STORE_OUTBOX, "readwrite");
    const store = tx.objectStore(STORE_OUTBOX);
    const rows = await requestToPromise(store.index("by_budget").getAll(bid));
    (Array.isArray(rows) ? rows : []).forEach((r) => {
      if (r && r.status === "synced") store.delete(r.opId);
    });
    await txDone(tx);
    return true;
  } catch (_) {
    return false;
  }
}

/**
 * Returns the number of pending outbox operations waiting to sync for a budgetId.
 */
export async function idbGetOutboxCount(budgetId = DEFAULT_BUDGET_ID, dbOverride = null) {
  const pending = await idbGetPendingOutbox(budgetId, dbOverride);
  return pending.length;
}

/* -------------------------------------------------------------------------- */
/* Stage 3.5: Rolling Local Auto-Snapshots (10 real changes, keep last 10)    */
/* -------------------------------------------------------------------------- */

export const AUTO_SNAPSHOT_THRESHOLD = 10;
export const AUTO_SNAPSHOT_MAX_KEEP = 10;

const AUTO_SNAPSHOT_PREFIX = "__auto__:";
const META_AUTO_SNAP_INDEX_PREFIX = "auto_snapshots_index:";
const META_AUTO_SNAP_COUNTER_PREFIX = "auto_snapshot_changes:";

let autoSnapSeq = 0;

function computeSnapshotStats(stateObj) {
  const periods = Array.isArray(stateObj && stateObj.periods) ? stateObj.periods : [];
  let itemCount = 0;
  for (let i = 0; i < periods.length; i++) {
    const items = periods[i] && Array.isArray(periods[i].items) ? periods[i].items : [];
    itemCount += items.length;
  }
  let sizeBytes = 0;
  try {
    sizeBytes = JSON.stringify(stateObj || {}).length;
  } catch (_) {}
  return {
    periodCount: periods.length,
    itemCount,
    sizeBytes
  };
}

function cloneSnapshotPayload(stateObj) {
  try {
    if (typeof structuredClone === "function") return structuredClone(stateObj);
    return JSON.parse(JSON.stringify(stateObj));
  } catch (_) {
    return null;
  }
}

/**
 * Reads the lightweight metadata index of rolling auto-snapshots (newest first).
 */
export async function idbListAutoSnapshots(budgetId = DEFAULT_BUDGET_ID, dbOverride = null) {
  const bid = String(budgetId || DEFAULT_BUDGET_ID);
  const raw = await idbGetMeta(`${META_AUTO_SNAP_INDEX_PREFIX}${bid}`, dbOverride);
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((entry) => entry && typeof entry === "object" && entry.id)
    .slice()
    .sort((a, b) => (Number(b.savedAt) || 0) - (Number(a.savedAt) || 0));
}

/**
 * Creates a rolling local snapshot in the `snapshots` store under an isolated
 * `__auto__:` key (leaving `snapshots[budgetId]` untouched) and rotates to keep
 * only the newest `maxKeep` snapshots.
 */
export async function idbCreateAutoSnapshot(stateObj, {
  budgetId = DEFAULT_BUDGET_ID,
  reason = "auto_local",
  changeCount = 0,
  maxKeep = AUTO_SNAPSHOT_MAX_KEEP,
  savedAt = null,
  dbOverride = null
} = {}) {
  const db = dbOverride || await openNoxDb();
  if (!db || !stateObj || typeof stateObj !== "object") return { ok: false, entry: null, evictedIds: [] };
  const cloned = cloneSnapshotPayload(stateObj);
  if (!cloned) return { ok: false, entry: null, evictedIds: [] };

  const bid = String(budgetId || DEFAULT_BUDGET_ID);
  const ts = Number.isFinite(Number(savedAt)) && Number(savedAt) > 0 ? Math.round(Number(savedAt)) : Date.now();
  const limit = Math.max(1, Math.round(Number(maxKeep) || AUTO_SNAPSHOT_MAX_KEEP));
  autoSnapSeq = (autoSnapSeq + 1) % 1000000;
  const id = `${AUTO_SNAPSHOT_PREFIX}${bid}:${ts}_${String(autoSnapSeq).padStart(4, "0")}`;
  const stats = computeSnapshotStats(cloned);

  const entry = {
    id,
    budgetId: bid,
    savedAt: ts,
    reason: String(reason || "auto_local"),
    changeCount: Math.max(0, Math.round(Number(changeCount) || 0)),
    periodCount: stats.periodCount,
    itemCount: stats.itemCount,
    sizeBytes: stats.sizeBytes,
    schemaVersion: cloned.schemaVersion || SYNC_SCHEMA_VERSION
  };

  try {
    const existing = await idbListAutoSnapshots(bid, db);
    const nextList = [entry, ...existing.filter((e) => e.id !== id)]
      .sort((a, b) => (Number(b.savedAt) || 0) - (Number(a.savedAt) || 0) || String(b.id).localeCompare(String(a.id)));
    const kept = nextList.slice(0, limit);
    const evicted = nextList.slice(limit);

    const tx = db.transaction([STORE_SNAPSHOTS, STORE_META], "readwrite");
    const snapStore = tx.objectStore(STORE_SNAPSHOTS);
    const metaStore = tx.objectStore(STORE_META);

    snapStore.put({
      budgetId: id,
      schemaVersion: entry.schemaVersion,
      savedAt: entry.savedAt,
      reason: entry.reason,
      isAutoSnapshot: true,
      parentBudgetId: bid,
      state: cloned
    });
    evicted.forEach((old) => {
      snapStore.delete(old.id);
    });
    metaStore.put({
      key: `${META_AUTO_SNAP_INDEX_PREFIX}${bid}`,
      value: kept,
      updatedAt: Date.now()
    });
    await txDone(tx);

    return {
      ok: true,
      entry,
      total: kept.length,
      evictedIds: evicted.map((e) => e.id)
    };
  } catch (_) {
    return { ok: false, entry: null, evictedIds: [] };
  }
}

/**
 * Loads the full state payload for a specific rolling auto-snapshot by ID.
 */
export async function idbLoadAutoSnapshot(snapshotId, dbOverride = null) {
  const id = String(snapshotId || "");
  if (!id || !id.startsWith(AUTO_SNAPSHOT_PREFIX)) return null;
  const db = dbOverride || await openNoxDb();
  if (!db) return null;
  try {
    const tx = db.transaction(STORE_SNAPSHOTS, "readonly");
    const row = await requestToPromise(tx.objectStore(STORE_SNAPSHOTS).get(id));
    return row && row.state && typeof row.state === "object" ? row.state : null;
  } catch (_) {
    return null;
  }
}

/**
 * Deletes a single rolling auto-snapshot and removes it from the index.
 */
export async function idbDeleteAutoSnapshot(snapshotId, budgetId = DEFAULT_BUDGET_ID, dbOverride = null) {
  const id = String(snapshotId || "");
  if (!id || !id.startsWith(AUTO_SNAPSHOT_PREFIX)) return false;
  const db = dbOverride || await openNoxDb();
  if (!db) return false;
  try {
    const bid = String(budgetId || DEFAULT_BUDGET_ID);
    const existing = await idbListAutoSnapshots(bid, db);
    const nextList = existing.filter((e) => e.id !== id);
    const tx = db.transaction([STORE_SNAPSHOTS, STORE_META], "readwrite");
    tx.objectStore(STORE_SNAPSHOTS).delete(id);
    tx.objectStore(STORE_META).put({
      key: `${META_AUTO_SNAP_INDEX_PREFIX}${bid}`,
      value: nextList,
      updatedAt: Date.now()
    });
    await txDone(tx);
    return true;
  } catch (_) {
    return false;
  }
}

export async function idbGetAutoSnapshotCounter(budgetId = DEFAULT_BUDGET_ID, dbOverride = null) {
  const bid = String(budgetId || DEFAULT_BUDGET_ID);
  return Math.max(0, Number(await idbGetMeta(`${META_AUTO_SNAP_COUNTER_PREFIX}${bid}`, dbOverride)) || 0);
}

export async function idbSetAutoSnapshotCounter(value, budgetId = DEFAULT_BUDGET_ID, dbOverride = null) {
  const bid = String(budgetId || DEFAULT_BUDGET_ID);
  const safeVal = Math.max(0, Math.round(Number(value) || 0));
  return idbSetMeta(`${META_AUTO_SNAP_COUNTER_PREFIX}${bid}`, safeVal, dbOverride);
}

/**
 * Tracks real entity changes for a budget. Once the accumulated count reaches
 * `threshold` (default 10), captures a rolling auto-snapshot (keeping max 10)
 * and resets the counter to 0.
 */
export async function idbRecordAutoSnapshotProgress(deltaChanges, stateObj, {
  budgetId = DEFAULT_BUDGET_ID,
  reason = "auto_local",
  threshold = AUTO_SNAPSHOT_THRESHOLD,
  maxKeep = AUTO_SNAPSHOT_MAX_KEEP,
  dbOverride = null
} = {}) {
  const delta = Math.max(0, Math.round(Number(deltaChanges) || 0));
  if (delta <= 0) {
    const current = await idbGetAutoSnapshotCounter(budgetId, dbOverride);
    return { ok: true, count: current, snapshotTaken: false, entry: null, evictedIds: [] };
  }
  const db = dbOverride || await openNoxDb();
  if (!db) return { ok: false, count: 0, snapshotTaken: false, entry: null, evictedIds: [] };

  const bid = String(budgetId || DEFAULT_BUDGET_ID);
  const thresh = Math.max(1, Math.round(Number(threshold) || AUTO_SNAPSHOT_THRESHOLD));
  const prev = await idbGetAutoSnapshotCounter(bid, db);
  const nextCount = prev + delta;

  if (nextCount < thresh || !stateObj || typeof stateObj !== "object") {
    await idbSetAutoSnapshotCounter(nextCount, bid, db);
    return { ok: true, count: nextCount, snapshotTaken: false, entry: null, evictedIds: [] };
  }

  const snapRes = await idbCreateAutoSnapshot(stateObj, {
    budgetId: bid,
    reason,
    changeCount: nextCount,
    maxKeep,
    dbOverride: db
  });
  if (snapRes.ok) {
    await idbSetAutoSnapshotCounter(0, bid, db);
    return {
      ok: true,
      count: 0,
      snapshotTaken: true,
      entry: snapRes.entry,
      total: snapRes.total,
      evictedIds: snapRes.evictedIds
    };
  }
  await idbSetAutoSnapshotCounter(nextCount, bid, db);
  return { ok: false, count: nextCount, snapshotTaken: false, entry: null, evictedIds: [] };
}
