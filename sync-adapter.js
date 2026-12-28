/**
 * NoxBudget (NoxFlow-app)
 * Author / Architect: Keith Alejandro Gallardo Iturbe
 * Development Assistance: Gemini / Google AI Studio
 * License: See LICENSE
 *
 * Stage 3 Cloud Sync & Lightweight Auth Adapter (Supabase via native fetch)
 * - Reads VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY from environment (never hardcoded).
 * - Rejects misplaced service_role keys at runtime.
 * - Falls back cleanly to 100% local-only mode with zero errors when unconfigured or signed out.
 * - Orchestrates push -> pull -> merge using sync-engine.js and IndexedDB outbox.
 * - Never touches localStorage["noxflow_v7_state"] or Cache Storage "noxbudget-v13-pwa-4".
 * - Exposes Stage 3.5 post-merge change counter hook (AUTO_SNAPSHOT_THRESHOLD = 10, max 10 rolling).
 */

import { flattenStateToEntities } from "./sync-schema.js";
import {
  isDerivedEntityRow,
  diffStatesToOutboxOps,
  mergeEntityRows,
  reconstructStateFromEntityRows,
  mergeStates
} from "./sync-engine.js";
import {
  DEFAULT_BUDGET_ID,
  idbGetMeta,
  idbSetMeta,
  idbGetPendingOutbox,
  idbAckOutboxOps,
  idbClearSyncedOutbox
} from "./storage-idb.js";

export const SYNC_AUTO_SNAPSHOT_THRESHOLD = 10;
export const SYNC_AUTO_SNAPSHOT_MAX_KEEP = 10;

const PUSH_CHUNK_SIZE = 100;
const PULL_PAGE_SIZE = 500;
const META_SESSION_KEY = "supabase_session";
const META_CURSOR_PREFIX = "sync_cursor:";
const META_LAST_SYNC_PREFIX = "sync_last_at:";
const META_LINKED_USER_PREFIX = "sync_linked_user:";
const META_SNAP_COUNTER_PREFIX = "sync_changes_since_snapshot:";

function getSafeImportMetaEnv() {
  try {
    return typeof import.meta !== "undefined" && import.meta && import.meta.env
      ? import.meta.env
      : {};
  } catch (_) {
    return {};
  }
}

function decodeJwtPayloadSafe(token) {
  try {
    const parts = String(token || "").split(".");
    if (parts.length !== 3) return null;
    const b64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const padded = b64 + "=".repeat((4 - (b64.length % 4)) % 4);
    const jsonStr = typeof atob === "function"
      ? atob(padded)
      : Buffer.from(padded, "base64").toString("utf8");
    return JSON.parse(jsonStr);
  } catch (_) {
    return null;
  }
}

function isAllowedSupabaseUrl(rawUrl) {
  if (!rawUrl) return false;
  try {
    const u = new URL(rawUrl);
    if (u.protocol === "https:") return true;
    if (u.protocol === "http:" && (u.hostname === "localhost" || u.hostname === "127.0.0.1")) {
      return true;
    }
    return false;
  } catch (_) {
    return false;
  }
}

/**
 * Reads and validates Supabase public browser configuration from env vars.
 * Never accepts service_role keys or insecure remote HTTP endpoints.
 */
export function readSupabaseConfig(envOverride = null) {
  const env = envOverride || getSafeImportMetaEnv();
  const rawUrl = String(env.VITE_SUPABASE_URL || "").trim().replace(/\/+$/, "");
  const rawKey = String(env.VITE_SUPABASE_ANON_KEY || "").trim();

  if (!rawUrl || !rawKey) {
    return { configured: false, url: "", anonKey: "", reason: "missing_env" };
  }
  if (!isAllowedSupabaseUrl(rawUrl)) {
    return { configured: false, url: "", anonKey: "", reason: "invalid_url" };
  }
  const jwt = decodeJwtPayloadSafe(rawKey);
  if (jwt && jwt.role === "service_role") {
    return { configured: false, url: "", anonKey: "", reason: "forbidden_service_role" };
  }
  return { configured: true, url: rawUrl, anonKey: rawKey, reason: "" };
}

/**
 * Resolves the discreet cloud sync UI status and bilingual labels.
 */
export function resolveSyncStatus({
  configured = false,
  signedIn = false,
  online = true,
  syncing = false,
  pendingCount = 0,
  lastError = "",
  lang = "es"
} = {}) {
  const isEn = lang === "en";
  if (!configured || !signedIn) {
    return {
      mode: "local_only",
      label: isEn ? "Local only" : "Solo local",
      shortLabel: isEn ? "Local" : "Local",
      cssClass: "saved"
    };
  }
  if (syncing) {
    return {
      mode: "syncing",
      label: isEn ? "Syncing..." : "Sincronizando...",
      shortLabel: isEn ? "Syncing" : "Sync...",
      cssClass: "syncing"
    };
  }
  if (!online) {
    return {
      mode: "offline",
      label: pendingCount > 0
        ? (isEn ? `Offline · ${pendingCount} pending` : `Sin conexión · ${pendingCount} pend.`)
        : (isEn ? "Offline" : "Sin conexión"),
      shortLabel: isEn ? "Offline" : "Offline",
      cssClass: "warn"
    };
  }
  if (lastError) {
    return {
      mode: "error",
      label: isEn ? "Sync error · Retry" : "Error de sync · Reintentar",
      shortLabel: isEn ? "Error" : "Error",
      cssClass: "warn"
    };
  }
  if (pendingCount > 0) {
    return {
      mode: "pending",
      label: isEn ? `${pendingCount} pending change(s)` : `${pendingCount} cambio(s) pendiente(s)`,
      shortLabel: isEn ? `${pendingCount} pend.` : `${pendingCount} pend.`,
      cssClass: "pending"
    };
  }
  return {
    mode: "synced",
    label: isEn ? "Synced" : "Sincronizado",
    shortLabel: isEn ? "Synced" : "Al día",
    cssClass: "saved"
  };
}

/**
 * Converts a local outbox operation into a Supabase public.nox_entities row.
 */
export function opToRemoteRow(op, userId) {
  const isDel = op.op === "delete" || op.deletedAt != null;
  const delAt = isDel ? Number(op.deletedAt || op.updatedAt || Date.now()) : null;
  return {
    user_id: String(userId),
    budget_id: String(op.budgetId || DEFAULT_BUDGET_ID),
    entity_type: String(op.entityType),
    entity_id: String(op.entityId),
    period_id: String(op.periodId || ""),
    item_id: String(op.itemId || ""),
    pin_id: String(op.pinId || ""),
    debt_id: String(op.debtId || ""),
    payload: isDel ? null : (op.payload && typeof op.payload === "object" ? op.payload : null),
    updated_at: Math.max(Number(op.updatedAt) || 0, delAt || 0),
    updated_by: String(op.updatedBy || "local"),
    deleted_at: delAt,
    schema_version: Number(op.schemaVersion) >= 1 ? Math.round(Number(op.schemaVersion)) : 1
  };
}

/**
 * Converts a Supabase public.nox_entities row into a flat sync-engine.js row.
 */
export function remoteRowToEntityRow(row) {
  if (!row || !row.entity_type || !row.entity_id) return null;
  const budgetId = String(row.budget_id || DEFAULT_BUDGET_ID);
  const delAt = row.deleted_at != null && Number(row.deleted_at) > 0 ? Math.round(Number(row.deleted_at)) : null;
  return {
    pk: `${budgetId}:${row.entity_type}:${row.entity_id}`,
    budgetId,
    entityType: String(row.entity_type),
    id: String(row.entity_id),
    periodId: String(row.period_id || ""),
    itemId: String(row.item_id || ""),
    pinId: String(row.pin_id || ""),
    debtId: String(row.debt_id || ""),
    updatedAt: Number(row.updated_at) || 0,
    updatedBy: String(row.updated_by || "remote"),
    deletedAt: delAt,
    schemaVersion: Number(row.schema_version) >= 1 ? Math.round(Number(row.schema_version)) : 1,
    data: delAt !== null ? null : (row.payload && typeof row.payload === "object" ? { ...row.payload } : null),
    serverUpdatedAt: row.server_updated_at || "",
    serverRowId: row.id || ""
  };
}

function normalizeSessionPayload(raw) {
  if (!raw || !raw.access_token || !raw.user || !raw.user.id) return null;
  const expiresAt = raw.expires_at
    ? Number(raw.expires_at)
    : (raw.expires_in ? Math.floor(Date.now() / 1000) + Number(raw.expires_in) : 0);
  return {
    access_token: String(raw.access_token),
    refresh_token: raw.refresh_token ? String(raw.refresh_token) : "",
    expires_at: expiresAt,
    user: {
      id: String(raw.user.id),
      email: raw.user.email ? String(raw.user.email) : ""
    }
  };
}

/**
 * Creates a reusable Stage 3 Supabase sync adapter instance.
 * Dependencies (env, fetch, dbOverride) can be injected cleanly for Node tests.
 */
export function createSyncAdapter({
  env = null,
  fetchImpl = null,
  dbOverride = null,
  onStatusChange = null,
  onPostMerge = null
} = {}) {
  const config = readSupabaseConfig(env);
  const doFetch = fetchImpl || (typeof globalThis !== "undefined" && typeof globalThis.fetch === "function" ? globalThis.fetch.bind(globalThis) : null);

  let session = null;
  let isSyncing = false;
  let lastError = "";
  let inFlightSync = null;

  const isOnline = () => (typeof navigator !== "undefined" && navigator.onLine === false ? false : true);

  const emitStatus = async (budgetId = DEFAULT_BUDGET_ID) => {
    if (typeof onStatusChange !== "function") return;
    const pendingCount = await idbGetPendingOutbox(budgetId, dbOverride).then((r) => r.length).catch(() => 0);
    const lastSyncedAt = await idbGetMeta(`${META_LAST_SYNC_PREFIX}${budgetId}`, dbOverride).catch(() => null);
    onStatusChange({
      configured: config.configured,
      signedIn: Boolean(session),
      userEmail: session ? session.user.email : "",
      userId: session ? session.user.id : "",
      online: isOnline(),
      syncing: isSyncing,
      pendingCount,
      lastError,
      lastSyncedAt: lastSyncedAt || null
    });
  };

  const persistSession = async (nextSession) => {
    session = nextSession;
    if (!nextSession) {
      await idbSetMeta(META_SESSION_KEY, null, dbOverride);
      return;
    }
    // Persist minimal session in IndexedDB meta (keeps localStorage free of bearer tokens).
    await idbSetMeta(META_SESSION_KEY, nextSession, dbOverride);
  };

  const authHeaders = (includeBearer = false) => {
    const h = {
      apikey: config.anonKey,
      "Content-Type": "application/json"
    };
    if (includeBearer && session && session.access_token) {
      h.Authorization = `Bearer ${session.access_token}`;
    }
    return h;
  };

  async function parseJsonSafe(res) {
    try {
      const text = await res.text();
      return text ? JSON.parse(text) : null;
    } catch (_) {
      return null;
    }
  }

  function extractErrorMsg(data, fallback) {
    if (!data || typeof data !== "object") return fallback;
    return String(data.error_description || data.msg || data.message || data.error || fallback);
  }

  async function ensureFreshSession() {
    if (!config.configured || !doFetch || !session) return false;
    const nowSec = Math.floor(Date.now() / 1000);
    if (!session.expires_at || session.expires_at - nowSec > 60) return true;
    if (!session.refresh_token) return true;
    return refreshSession();
  }

  async function refreshSession() {
    if (!config.configured || !doFetch || !session || !session.refresh_token) return false;
    try {
      const res = await doFetch(`${config.url}/auth/v1/token?grant_type=refresh_token`, {
        method: "POST",
        headers: authHeaders(false),
        body: JSON.stringify({ refresh_token: session.refresh_token })
      });
      if (!res.ok) {
        if (res.status === 400 || res.status === 401) {
          await persistSession(null);
          await emitStatus();
        }
        return false;
      }
      const data = await parseJsonSafe(res);
      const next = normalizeSessionPayload(data);
      if (!next) return false;
      await persistSession(next);
      return true;
    } catch (_) {
      return false;
    }
  }

  async function restoreSession() {
    if (!config.configured) return null;
    // Check magic-link URL hash first and immediately scrub it from browser history
    if (typeof window !== "undefined" && window.location && window.location.hash && window.location.hash.includes("access_token=")) {
      const parsedHash = await extractSessionFromUrlHash();
      if (parsedHash) return parsedHash;
    }
    const saved = await idbGetMeta(META_SESSION_KEY, dbOverride);
    const norm = normalizeSessionPayload(saved);
    if (norm) {
      session = norm;
      if (isOnline()) await ensureFreshSession();
    }
    await emitStatus();
    return session;
  }

  async function extractSessionFromUrlHash() {
    if (!config.configured || !doFetch || typeof window === "undefined" || !window.location) return null;
    const rawHash = String(window.location.hash || "").replace(/^#/, "");
    if (!rawHash || !rawHash.includes("access_token=")) return null;
    const params = new URLSearchParams(rawHash);
    const accessToken = params.get("access_token") || "";
    const refreshToken = params.get("refresh_token") || "";
    const expiresIn = Number(params.get("expires_in") || 3600);
    // Immediately scrub sensitive hash parameters from URL bar and history
    try {
      const cleanUrl = window.location.pathname + window.location.search;
      window.history.replaceState(null, "", cleanUrl);
    } catch (_) {}
    if (!accessToken) return null;
    try {
      const res = await doFetch(`${config.url}/auth/v1/user`, {
        method: "GET",
        headers: { apikey: config.anonKey, Authorization: `Bearer ${accessToken}` }
      });
      if (!res.ok) return null;
      const user = await parseJsonSafe(res);
      const next = normalizeSessionPayload({
        access_token: accessToken,
        refresh_token: refreshToken,
        expires_in: expiresIn,
        user
      });
      if (!next) return null;
      await persistSession(next);
      lastError = "";
      await emitStatus();
      return next;
    } catch (_) {
      return null;
    }
  }

  async function signUpWithPassword(email, password) {
    if (!config.configured || !doFetch) return { ok: false, error: "Supabase not configured" };
    const cleanEmail = String(email || "").trim().toLowerCase();
    if (!cleanEmail || !password) return { ok: false, error: "Email and password required" };
    try {
      const res = await doFetch(`${config.url}/auth/v1/signup`, {
        method: "POST",
        headers: authHeaders(false),
        body: JSON.stringify({ email: cleanEmail, password: String(password) })
      });
      const data = await parseJsonSafe(res);
      if (!res.ok) return { ok: false, error: extractErrorMsg(data, "Sign up failed") };
      const next = normalizeSessionPayload(data);
      if (next) {
        await persistSession(next);
        lastError = "";
        await emitStatus();
        return { ok: true, session: next, needsEmailConfirm: false };
      }
      return { ok: true, session: null, needsEmailConfirm: true };
    } catch (e) {
      return { ok: false, error: "Network error" };
    }
  }

  async function signInWithPassword(email, password) {
    if (!config.configured || !doFetch) return { ok: false, error: "Supabase not configured" };
    const cleanEmail = String(email || "").trim().toLowerCase();
    if (!cleanEmail || !password) return { ok: false, error: "Email and password required" };
    try {
      const res = await doFetch(`${config.url}/auth/v1/token?grant_type=password`, {
        method: "POST",
        headers: authHeaders(false),
        body: JSON.stringify({ email: cleanEmail, password: String(password) })
      });
      const data = await parseJsonSafe(res);
      if (!res.ok) return { ok: false, error: extractErrorMsg(data, "Invalid credentials") };
      const next = normalizeSessionPayload(data);
      if (!next) return { ok: false, error: "Invalid session response" };
      await persistSession(next);
      lastError = "";
      await emitStatus();
      return { ok: true, session: next };
    } catch (_) {
      return { ok: false, error: "Network error" };
    }
  }

  async function sendMagicLinkOrOtp(email, emailRedirectTo = "") {
    if (!config.configured || !doFetch) return { ok: false, error: "Supabase not configured" };
    const cleanEmail = String(email || "").trim().toLowerCase();
    if (!cleanEmail) return { ok: false, error: "Email required" };
    try {
      const body = { email: cleanEmail, create_user: true };
      const redirect = emailRedirectTo || (typeof window !== "undefined" && window.location ? window.location.origin + window.location.pathname : "");
      if (redirect && isAllowedSupabaseUrl(redirect)) body.email_redirect_to = redirect;
      const res = await doFetch(`${config.url}/auth/v1/otp`, {
        method: "POST",
        headers: authHeaders(false),
        body: JSON.stringify(body)
      });
      const data = await parseJsonSafe(res);
      if (!res.ok) return { ok: false, error: extractErrorMsg(data, "Could not send code") };
      return { ok: true };
    } catch (_) {
      return { ok: false, error: "Network error" };
    }
  }

  async function verifyEmailOtp(email, token) {
    if (!config.configured || !doFetch) return { ok: false, error: "Supabase not configured" };
    const cleanEmail = String(email || "").trim().toLowerCase();
    const cleanToken = String(token || "").trim();
    if (!cleanEmail || !cleanToken) return { ok: false, error: "Email and code required" };
    try {
      const res = await doFetch(`${config.url}/auth/v1/verify`, {
        method: "POST",
        headers: authHeaders(false),
        body: JSON.stringify({ email: cleanEmail, token: cleanToken, type: "email" })
      });
      const data = await parseJsonSafe(res);
      if (!res.ok) return { ok: false, error: extractErrorMsg(data, "Invalid or expired code") };
      const next = normalizeSessionPayload(data);
      if (!next) return { ok: false, error: "Invalid session response" };
      await persistSession(next);
      lastError = "";
      await emitStatus();
      return { ok: true, session: next };
    } catch (_) {
      return { ok: false, error: "Network error" };
    }
  }

  async function signOut() {
    if (config.configured && doFetch && session && session.access_token) {
      try {
        await doFetch(`${config.url}/auth/v1/logout`, {
          method: "POST",
          headers: authHeaders(true)
        });
      } catch (_) {}
    }
    lastError = "";
    await persistSession(null);
    await emitStatus();
    return { ok: true };
  }

  async function pushOutboxOps(ops = []) {
    if (!config.configured || !session || !doFetch || !Array.isArray(ops) || ops.length === 0) {
      return { ok: true, pushed: 0, ackedIds: [] };
    }
    const okAuth = await ensureFreshSession();
    if (!okAuth || !session) return { ok: false, error: "Auth expired", pushed: 0, ackedIds: [] };

    const ackedIds = [];
    for (let i = 0; i < ops.length; i += PUSH_CHUNK_SIZE) {
      const chunk = ops.slice(i, i + PUSH_CHUNK_SIZE);
      const rows = chunk.map((op) => opToRemoteRow(op, session.user.id));
      const res = await doFetch(
        `${config.url}/rest/v1/nox_entities?on_conflict=user_id,budget_id,entity_type,entity_id`,
        {
          method: "POST",
          headers: {
            ...authHeaders(true),
            Prefer: "resolution=merge-duplicates,return=minimal"
          },
          body: JSON.stringify(rows)
        }
      );
      if (!res.ok) {
        const errData = await parseJsonSafe(res);
        return {
          ok: false,
          error: extractErrorMsg(errData, `Push failed (${res.status})`),
          pushed: ackedIds.length,
          ackedIds
        };
      }
      chunk.forEach((op) => { if (op.opId) ackedIds.push(op.opId); });
    }
    return { ok: true, pushed: ackedIds.length, ackedIds };
  }

  async function pullIncrementalEntities({ budgetId = DEFAULT_BUDGET_ID, cursor = null, full = false } = {}) {
    if (!config.configured || !session || !doFetch) {
      return { ok: true, rows: [], nextCursor: cursor };
    }
    const okAuth = await ensureFreshSession();
    if (!okAuth || !session) return { ok: false, error: "Auth expired", rows: [], nextCursor: cursor };

    const bid = encodeURIComponent(String(budgetId || DEFAULT_BUDGET_ID));
    const uid = encodeURIComponent(String(session.user.id));
    let cur = full ? null : (cursor && cursor.ts ? { ts: String(cursor.ts), id: String(cursor.id || "") } : null);
    const allRows = [];

    for (let page = 0; page < 50; page++) {
      let query = `${config.url}/rest/v1/nox_entities?user_id=eq.${uid}&budget_id=eq.${bid}&select=*&order=server_updated_at.asc,id.asc&limit=${PULL_PAGE_SIZE}`;
      if (cur && cur.ts) {
        const encTs = encodeURIComponent(cur.ts);
        if (cur.id) {
          const encId = encodeURIComponent(cur.id);
          query += `&or=(server_updated_at.gt.${encTs},and(server_updated_at.eq.${encTs},id.gt.${encId}))`;
        } else {
          query += `&server_updated_at=gt.${encTs}`;
        }
      }
      const res = await doFetch(query, {
        method: "GET",
        headers: authHeaders(true)
      });
      if (!res.ok) {
        const errData = await parseJsonSafe(res);
        return { ok: false, error: extractErrorMsg(errData, `Pull failed (${res.status})`), rows: [], nextCursor: cursor };
      }
      const rawBatch = await parseJsonSafe(res);
      const batch = Array.isArray(rawBatch) ? rawBatch : [];
      if (batch.length === 0) break;

      batch.forEach((r) => {
        const norm = remoteRowToEntityRow(r);
        if (norm) allRows.push(norm);
      });

      const lastRaw = batch[batch.length - 1];
      if (lastRaw && lastRaw.server_updated_at) {
        cur = { ts: String(lastRaw.server_updated_at), id: String(lastRaw.id || "") };
      }
      if (batch.length < PULL_PAGE_SIZE) break;
    }

    return { ok: true, rows: allRows, nextCursor: cur };
  }

  /**
   * Checks whether this user already has remote data in Supabase for `budgetId`.
   * Used during first-time device linking.
   */
  async function inspectRemoteBudgetState({ budgetId = DEFAULT_BUDGET_ID } = {}) {
    if (!config.configured || !session || !doFetch) {
      return { ok: false, hasRemoteData: false, count: 0 };
    }
    const okAuth = await ensureFreshSession();
    if (!okAuth || !session) return { ok: false, hasRemoteData: false, count: 0 };
    const bid = encodeURIComponent(String(budgetId || DEFAULT_BUDGET_ID));
    const uid = encodeURIComponent(String(session.user.id));
    try {
      const res = await doFetch(
        `${config.url}/rest/v1/nox_entities?user_id=eq.${uid}&budget_id=eq.${bid}&select=id,deleted_at&limit=20`,
        { method: "GET", headers: authHeaders(true) }
      );
      if (!res.ok) return { ok: false, hasRemoteData: false, count: 0 };
      const rows = await parseJsonSafe(res);
      const list = Array.isArray(rows) ? rows : [];
      const activeCount = list.filter((r) => r && r.deleted_at == null).length;
      return {
        ok: true,
        hasRemoteData: list.length > 0,
        hasActiveData: activeCount > 0,
        sampleCount: list.length
      };
    } catch (_) {
      return { ok: false, hasRemoteData: false, count: 0 };
    }
  }

  async function isDeviceLinkedToCurrentUser(budgetId = DEFAULT_BUDGET_ID) {
    if (!session) return false;
    const linkedUid = await idbGetMeta(`${META_LINKED_USER_PREFIX}${budgetId}`, dbOverride);
    return Boolean(linkedUid && linkedUid === session.user.id);
  }

  /**
   * Stage 3.5 hook: increments the real-change counter after every clean merge/sync
   * and fires `onPostMerge` so Stage 3.5 can rotate rolling IndexedDB snapshots every 10 changes.
   */
  async function recordPostMergeChanges(budgetId, appliedChanges, mergedState, extraMeta = {}) {
    if (!appliedChanges || appliedChanges <= 0) return 0;
    const key = `${META_SNAP_COUNTER_PREFIX}${budgetId}`;
    const prev = Number(await idbGetMeta(key, dbOverride)) || 0;
    const nextCount = prev + Math.max(0, Math.round(appliedChanges));
    await idbSetMeta(key, nextCount, dbOverride);
    if (typeof onPostMerge === "function") {
      try {
        await onPostMerge({
          budgetId,
          appliedChanges,
          remoteApplied: Math.max(0, Math.round(Number(extraMeta.remoteApplied) || 0)),
          pushed: Math.max(0, Math.round(Number(extraMeta.pushed) || 0)),
          source: String(extraMeta.source || "sync"),
          changesSinceAutoSnapshot: nextCount,
          threshold: SYNC_AUTO_SNAPSHOT_THRESHOLD,
          maxSnapshots: SYNC_AUTO_SNAPSHOT_MAX_KEEP,
          shouldTakeAutoSnapshot: nextCount >= SYNC_AUTO_SNAPSHOT_THRESHOLD,
          mergedState
        });
      } catch (_) {}
    }
    return nextCount;
  }

  async function resetAutoSnapshotCounter(budgetId = DEFAULT_BUDGET_ID) {
    await idbSetMeta(`${META_SNAP_COUNTER_PREFIX}${budgetId}`, 0, dbOverride);
    return true;
  }

  async function getAutoSnapshotCounter(budgetId = DEFAULT_BUDGET_ID) {
    return Number(await idbGetMeta(`${META_SNAP_COUNTER_PREFIX}${budgetId}`, dbOverride)) || 0;
  }

  /**
   * Executes first-time linking when a device signs in to a Supabase account:
   * - "upload_local": pushes all real local entities & tombstones to an empty (or chosen) cloud.
   * - "use_cloud": pulls all cloud entities and replaces local entities (preserving local UI prefs).
   * - "merge": pulls cloud entities, merges via sync-engine LWW, pushes local winning delta back.
   */
  async function executeInitialLink(strategy, {
    localState,
    budgetId = DEFAULT_BUDGET_ID
  } = {}) {
    if (!config.configured || !session) return { ok: false, reason: "local_only" };
    if (!isOnline()) return { ok: false, reason: "offline" };

    const bid = String(budgetId || DEFAULT_BUDGET_ID);
    const localRows = flattenStateToEntities(localState || {}, bid)
      .filter((r) => !isDerivedEntityRow(r));
    const pendingOps = await idbGetPendingOutbox(bid, dbOverride);

    isSyncing = true;
    lastError = "";
    await emitStatus(bid);

    try {
      if (strategy === "upload_local") {
        const seedOps = diffStatesToOutboxOps(null, localState || {}, {
          budgetId: bid,
          deviceId: (localState && localState.deviceId) || "local"
        });
        const pushRes = await pushOutboxOps(seedOps.length > 0 ? seedOps : pendingOps);
        if (!pushRes.ok) {
          lastError = pushRes.error || "Upload failed";
          isSyncing = false;
          await emitStatus(bid);
          return { ok: false, error: lastError };
        }
        // Pull back cursor cleanly so future incremental pulls start from server head
        const pullHead = await pullIncrementalEntities({ budgetId: bid, full: true });
        if (pullHead.ok && pullHead.nextCursor) {
          await idbSetMeta(`${META_CURSOR_PREFIX}${bid}`, pullHead.nextCursor, dbOverride);
        }
        if (pendingOps.length > 0) {
          await idbAckOutboxOps(pendingOps.map((o) => o.opId), { dbOverride });
          await idbClearSyncedOutbox(bid, dbOverride);
        }
        await idbSetMeta(`${META_LINKED_USER_PREFIX}${bid}`, session.user.id, dbOverride);
        await idbSetMeta(`${META_LAST_SYNC_PREFIX}${bid}`, Date.now(), dbOverride);
        isSyncing = false;
        await emitStatus(bid);
        await recordPostMergeChanges(bid, localRows.length, localState, {
          source: "upload_local",
          pushed: pushRes.pushed,
          remoteApplied: 0
        });
        return { ok: true, strategy, nextState: localState, pushed: pushRes.pushed, pulled: 0 };
      }

      if (strategy === "use_cloud") {
        const pullRes = await pullIncrementalEntities({ budgetId: bid, full: true });
        if (!pullRes.ok) {
          lastError = pullRes.error || "Pull failed";
          isSyncing = false;
          await emitStatus(bid);
          return { ok: false, error: lastError };
        }
        const nextState = reconstructStateFromEntityRows(pullRes.rows, localState || {});
        if (pullRes.nextCursor) {
          await idbSetMeta(`${META_CURSOR_PREFIX}${bid}`, pullRes.nextCursor, dbOverride);
        }
        if (pendingOps.length > 0) {
          await idbAckOutboxOps(pendingOps.map((o) => o.opId), { remove: true, dbOverride });
        }
        await idbSetMeta(`${META_LINKED_USER_PREFIX}${bid}`, session.user.id, dbOverride);
        await idbSetMeta(`${META_LAST_SYNC_PREFIX}${bid}`, Date.now(), dbOverride);
        isSyncing = false;
        await emitStatus(bid);
        await recordPostMergeChanges(bid, pullRes.rows.length, nextState, {
          source: "use_cloud",
          pushed: 0,
          remoteApplied: pullRes.rows.length
        });
        return { ok: true, strategy, nextState, pushed: 0, pulled: pullRes.rows.length };
      }

      // Default: "merge" — combine local + cloud via sync-engine LWW and push winning local delta
      const pullRes = await pullIncrementalEntities({ budgetId: bid, full: true });
      if (!pullRes.ok) {
        lastError = pullRes.error || "Pull failed";
        isSyncing = false;
        await emitStatus(bid);
        return { ok: false, error: lastError };
      }
      const remoteAsState = reconstructStateFromEntityRows(pullRes.rows, {});
      const { mergedState, stats } = mergeStates(localState || {}, remoteAsState, {
        budgetId: bid,
        pendingOutboxOps: pendingOps
      });
      const pushDeltaOps = diffStatesToOutboxOps(remoteAsState, mergedState, {
        budgetId: bid,
        deviceId: (localState && localState.deviceId) || "local"
      });
      let pushed = 0;
      if (pushDeltaOps.length > 0) {
        const pushRes = await pushOutboxOps(pushDeltaOps);
        if (!pushRes.ok) {
          lastError = pushRes.error || "Merge push failed";
          isSyncing = false;
          await emitStatus(bid);
          return { ok: false, error: lastError };
        }
        pushed = pushRes.pushed;
        const headPull = await pullIncrementalEntities({ budgetId: bid, cursor: pullRes.nextCursor });
        if (headPull.ok && headPull.nextCursor) {
          await idbSetMeta(`${META_CURSOR_PREFIX}${bid}`, headPull.nextCursor, dbOverride);
        }
      } else if (pullRes.nextCursor) {
        await idbSetMeta(`${META_CURSOR_PREFIX}${bid}`, pullRes.nextCursor, dbOverride);
      }

      if (pendingOps.length > 0) {
        await idbAckOutboxOps(pendingOps.map((o) => o.opId), { dbOverride });
        await idbClearSyncedOutbox(bid, dbOverride);
      }
      await idbSetMeta(`${META_LINKED_USER_PREFIX}${bid}`, session.user.id, dbOverride);
      await idbSetMeta(`${META_LAST_SYNC_PREFIX}${bid}`, Date.now(), dbOverride);
      isSyncing = false;
      await emitStatus(bid);
      const appliedChanges = (stats.remoteApplied || 0) + pushed;
      await recordPostMergeChanges(bid, appliedChanges, mergedState, {
        source: "merge",
        pushed,
        remoteApplied: stats.remoteApplied || 0
      });
      return { ok: true, strategy: "merge", nextState: mergedState, pushed, pulled: pullRes.rows.length, stats };
    } catch (_) {
      lastError = "Network error";
      isSyncing = false;
      await emitStatus(bid);
      return { ok: false, error: lastError };
    }
  }

  /**
   * Standard incremental sync cycle: push pending outbox -> pull since lastPulledCursor -> merge -> ack.
   * Safe to invoke anytime; returns gracefully in local-only / offline mode.
   */
  async function syncNow({ localState, budgetId = DEFAULT_BUDGET_ID } = {}) {
    if (!config.configured || !session) return { ok: false, reason: "local_only" };
    if (!isOnline()) {
      await emitStatus(budgetId);
      return { ok: false, reason: "offline" };
    }
    if (inFlightSync) return inFlightSync;

    const bid = String(budgetId || DEFAULT_BUDGET_ID);
    inFlightSync = (async () => {
      isSyncing = true;
      lastError = "";
      await emitStatus(bid);

      try {
        const pendingOps = await idbGetPendingOutbox(bid, dbOverride);
        let pushed = 0;

        // 1. PUSH pending outbox operations
        if (pendingOps.length > 0) {
          const pushRes = await pushOutboxOps(pendingOps);
          if (!pushRes.ok) {
            lastError = pushRes.error || "Push failed";
            return { ok: false, error: lastError, pushed: 0, pulled: 0 };
          }
          pushed = pushRes.pushed;
          await idbAckOutboxOps(pushRes.ackedIds, { dbOverride });
        }

        // 2. PULL incremental changes since lastPulledCursor
        const prevCursor = await idbGetMeta(`${META_CURSOR_PREFIX}${bid}`, dbOverride);
        const pullRes = await pullIncrementalEntities({ budgetId: bid, cursor: prevCursor });
        if (!pullRes.ok) {
          lastError = pullRes.error || "Pull failed";
          return { ok: false, error: lastError, pushed, pulled: 0 };
        }

        // 3. MERGE remote delta with current local state using sync-engine.js LWW
        let nextState = localState;
        let stats = { localKept: 0, remoteApplied: 0, conflictsResolved: 0, tombstonesWon: 0, cascadeSuppressed: 0 };
        if (pullRes.rows.length > 0) {
          const localRows = flattenStateToEntities(localState || {}, bid);
          const merged = mergeEntityRows(localRows, pullRes.rows);
          stats = merged.stats;
          nextState = reconstructStateFromEntityRows(merged.mergedRows, localState || {});
        }

        // 4. Advance cursor & compact synced outbox only after clean merge
        if (pullRes.nextCursor) {
          await idbSetMeta(`${META_CURSOR_PREFIX}${bid}`, pullRes.nextCursor, dbOverride);
        }
        await idbClearSyncedOutbox(bid, dbOverride);
        await idbSetMeta(`${META_LAST_SYNC_PREFIX}${bid}`, Date.now(), dbOverride);

        const appliedChanges = pushed + (stats.remoteApplied || 0);
        await recordPostMergeChanges(bid, appliedChanges, nextState, {
          source: "sync_now",
          pushed,
          remoteApplied: stats.remoteApplied || 0
        });

        return {
          ok: true,
          pushed,
          pulled: pullRes.rows.length,
          appliedChanges,
          nextState,
          changed: stats.remoteApplied > 0 || stats.cascadeSuppressed > 0,
          stats
        };
      } catch (_) {
        lastError = "Network error";
        return { ok: false, error: lastError };
      } finally {
        isSyncing = false;
        inFlightSync = null;
        await emitStatus(bid);
      }
    })();

    return inFlightSync;
  }

  return {
    config,
    isConfigured: () => config.configured,
    getSession: () => session,
    isSignedIn: () => Boolean(session),
    getLastError: () => lastError,
    restoreSession,
    extractSessionFromUrlHash,
    signUpWithPassword,
    signInWithPassword,
    sendMagicLinkOrOtp,
    verifyEmailOtp,
    refreshSession,
    signOut,
    inspectRemoteBudgetState,
    isDeviceLinkedToCurrentUser,
    executeInitialLink,
    syncNow,
    getAutoSnapshotCounter,
    resetAutoSnapshotCounter,
    emitStatus
  };
}
