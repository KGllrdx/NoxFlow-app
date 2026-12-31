/**
 * NoxBudget (NoxFlow-app)
 * Author / Architect: Keith Alejandro Gallardo Iturbe
 * Development Assistance: Gemini / Google AI Studio
 * License: See LICENSE
 */

import {
  STORAGE_KEY,
  ACCENT_PALETTE,
  THEME_OPTIONS,
  SETTINGS_CATEGORIES,
  normalizeThemeId,
  evaluateFirstUseState,
  buildOnboardingSelection,
  resolveSettingsNav,
  resolveSidebarAction,
  getCategoryCardsToggleState,
  evaluateFabVisibility,
  evaluateFloatingMenuVisibility,
  evaluateLeftEdgeSwipe,
  evaluateBudgetTabSwipe,
  computeResultsChartSummary,
  BUDGET_SUB_TABS,
  normalizeBudgetSubTab,
  resolveTourBudgetSubTab,
  buildInsightsNotes,
  evaluatePwaInstallState,
  evaluateConnectivityState,
  CURRENCIES,
  PINNED_COUNTRIES,
  ALL_WORLD_COUNTRIES,
  US_STATES,
  CAT_COLORS,
  TOUR_STEPS,
  resolveTourTargetSelector,
  getTourStepConfig,
  trKey,
  num,
  parseHours,
  esc,
  getLocalTodayISO,
  formatNaturalDate,
  formatMonthLabel,
  getCountryName,
  getCountryDefaultCurrency,
  effectiveCountry,
  effectiveCurrency,
  currInfo,
  money,
  baseMoney,
  toBaseCurrency
} from "./config.js";
import {
  getItemRealSpent,
  getSavingsItemFlow,
  getSavingsAccumulated,
  calcEarner,
  calcEarnerExtra,
  calcTotals,
  parseISODateParts,
  inferPeriodPayFrequency,
  computeNextPayDate,
  getMonthlyCycleAccumulation,
  evaluateMonthlyPinDue,
  getDebtProgress,
  buildItemsForNewPeriod,
  syncCrossPeriodDebtsAndSavings,
  sortPeriodsByDateDesc
} from "./tax-engine.js";
import {
  SYNC_SCHEMA_VERSION,
  genEntityId,
  getOrCreateDeviceId,
  createSyncMeta,
  normalizeSyncMeta,
  touchEntity,
  buildTombstone,
  upsertTombstone,
  normalizeTombstones,
  partitionActiveAndTombstones,
  collectPeriodTombstones,
  ensureStateSyncMeta
} from "./sync-schema.js";
import {
  DEFAULT_BUDGET_ID,
  AUTO_SNAPSHOT_THRESHOLD,
  AUTO_SNAPSHOT_MAX_KEEP,
  mirrorStateToIndexedDb,
  idbEnqueueOutboxOps,
  idbCreateAutoSnapshot,
  idbListAutoSnapshots,
  idbLoadAutoSnapshot,
  idbGetAutoSnapshotCounter,
  idbSetAutoSnapshotCounter,
  idbRecordAutoSnapshotProgress
} from "./storage-idb.js";
import { diffStatesToOutboxOps } from "./sync-engine.js";
import { createSyncAdapter, resolveSyncStatus } from "./sync-adapter.js";

function formatHoursHint(rawVal) {
  const s = String(rawVal || "");
  if (!s.includes(":")) return "";
  return `(= ${parseHours(s).toFixed(2)}h)`;
}

function formatHoursSummary(e, res, isEn) {
  if (e.payType === "salary") return "";
  const total = res.regHours + res.otHours;
  if (total <= 0) return "";
  if (res.otHours > 0) {
    return `${total.toFixed(2)}h (${res.otHours.toFixed(2)}h ${isEn ? "OT" : "extra"})`;
  }
  return `${total.toFixed(2)}h`;
}

/* -------------------------------------------------------------------------- */
/* Pure Data Builders & Normalizers (Exported for Unit Tests)                 */
/* -------------------------------------------------------------------------- */

export function createBlankPeriod(id, dateStr, title, countryRule, currency) {
  return {
    id: id || genEntityId("p"),
    date: dateStr || getLocalTodayISO(),
    title: title || "",
    countryRule: countryRule || "",
    currency: currency || "",
    fxRate: "",
    veBcv: "",
    veEur: "",
    vePar: "",
    syncPayroll: true,
    projectedFunds: 0,
    realFunds: 0,
    realFundsFromEarners: false,
    splitMode: "proportional",
    splitBase: "budgeted",
    customPct: {},
    earners: [],
    extraIncomes: [],
    items: [],
    ...createSyncMeta({ updatedAt: Date.now(), updatedBy: "local", deletedAt: null, schemaVersion: SYNC_SCHEMA_VERSION })
  };
}

/**
 * Shared pay frequency options (single source of truth for Cut Frequency and Person Pay Frequency).
 */
export function getPayFreqOptions(isEn = false) {
  return [
    { value: "52", label: isEn ? "Weekly (52 — every week)" : "Semanal (52 — cada semana)" },
    { value: "26", label: isEn ? "Bi-weekly (26 — every 2 weeks)" : "Bisemanal (26 — cada 2 semanas)" },
    { value: "24", label: isEn ? "Semi-monthly (24 — twice a month)" : "Quincenal (24 — 2 veces al mes)" },
    { value: "12", label: isEn ? "Monthly (12 — once a month)" : "Mensual (12 — 1 vez al mes)" },
    { value: "1", label: isEn ? "Annual / One-time (1)" : "Anual / Pago Único (1)" }
  ];
}

/**
 * Pure helper to clone only the structural fields of previous earners for a new cut.
 * Clears rate, hours, and extra/tip amounts and resets realIncome to "0.00" (editable).
 */
export function cloneEarnersStructureForNewPeriod(prevEarners, { actor = "local", nowTs = Date.now() } = {}) {
  if (!Array.isArray(prevEarners)) return [];
  return prevEarners
    .filter((e) => e && !e.deletedAt)
    .map((e) => ({
      id: genEntityId("e"),
      name: e.name != null ? String(e.name) : "",
      active: e.active !== undefined ? !!e.active : true,
      cardClosed: false,
      payType: e.payType ? String(e.payType) : "",
      rate: "",
      hours1: "",
      hours2: "",
      bonusMode: e.bonusMode === "fixed" || e.bonusMode === "unit" ? e.bonusMode : "tip",
      tips: "",
      bonusUnitAmount: "",
      bonusUnits: "",
      realIncome: "0.00",
      overtime: !!e.overtime,
      payFreq: e.payFreq != null && e.payFreq !== "" ? String(e.payFreq) : "",
      w4: e.w4 ? String(e.w4) : "",
      step2: !!e.step2,
      residency: e.residency ? String(e.residency) : "",
      state: e.state ? String(e.state) : "",
      preTax: e.preTax != null && e.preTax !== "" ? String(e.preTax) : "",
      step3: e.step3 != null && e.step3 !== "" ? String(e.step3) : "",
      step4c: e.step4c != null && e.step4c !== "" ? String(e.step4c) : "",
      veFormal: !!e.veFormal,
      customDedPct: e.customDedPct != null && e.customDedPct !== "" ? String(e.customDedPct) : "",
      w4Open: false,
      ...createSyncMeta({ updatedAt: nowTs, updatedBy: actor, deletedAt: null, schemaVersion: SYNC_SCHEMA_VERSION })
    }));
}

/**
 * Pure helper to compute defaults for the "Create New Cut" modal using local YYYY-MM-DD dates.
 */
export function resolveNewPeriodDefaults({
  prevPeriod = null,
  lastPayFreq = "26",
  todayIso = getLocalTodayISO()
} = {}) {
  const validFreqs = new Set(["52", "26", "24", "12", "1"]);
  const hasPrev = Boolean(prevPeriod && prevPeriod.date);
  const inferred = prevPeriod
    ? inferPeriodPayFrequency(prevPeriod, (prevPeriod.payFreq && validFreqs.has(String(prevPeriod.payFreq))) ? String(prevPeriod.payFreq) : lastPayFreq)
    : (validFreqs.has(String(lastPayFreq)) ? String(lastPayFreq) : "26");
  const freq = validFreqs.has(String(inferred)) ? String(inferred) : "26";
  const suggestedDate = hasPrev ? computeNextPayDate(prevPeriod.date, freq) : "";
  return {
    hasPrev,
    title: "",
    freq,
    todayDate: todayIso,
    suggestedDate,
    defaultDateMode: hasPrev && suggestedDate ? "suggested" : "today"
  };
}

export function defaultData() {
  return {
    schemaVersion: SYNC_SCHEMA_VERSION,
    deviceId: "",
    lang: "es",
    theme: "light",
    accent: "#7851A9",
    defaultCountry: "",
    defaultCurrency: "",
    onboardingCompleted: false,
    view: "home",
    budgetSubTab: "overview",
    catTab: "all",
    collapsedBlocks: {},
    payrollClosed: false,
    calcRegionClosed: true,
    calcExtraClosed: false,
    splitClosed: false,
    histViewMode: "folders",
    histSortBy: "date",
    histSortDir: "desc",
    histShowDetails: true,
    collapsedMonths: {},
    annViewMode: "summary",
    annYear: "",
    roomCode: "",
    lastPayFreq: "26",
    pinnedMonthly: [],
    tombstones: [],
    activeId: "",
    periods: []
  };
}

export function mapLegacyCategory(rawCat) {
  const c = String(rawCat || "").toLowerCase().trim();
  if (!c) return "variable";
  if (/^(fixed|fijo|fijos|1)$/.test(c) || /\b(fijo|fijos|fixed|bills?|utilities|renta|alquiler|arriendo|hipoteca|mortgage|internet|luz|agua|seguro|insurance|telefono|teléfono|suscrip)\b/.test(c)) return "fixed";
  if (/^(debt|debts|deuda|deudas|3)$/.test(c) || /\b(deuda|deudas|debt|debts|tarjeta|credit\s*card|prestamo|préstamo|loan|credito|crédito|cuota|financiam)\b/.test(c)) return "debt";
  if (/^(savings|saving|ahorro|ahorros|4)$/.test(c) || /\b(ahorro|ahorros|saving|savings|inversion|inversión|invest|fondo|reserva|emergencia|emergency|retiro|401k|ira|etf)\b/.test(c)) return "savings";
  return "variable";
}

export function normalizeEarnerObj(rawE, idx) {
  const e = rawE || {};
  const rawPayType = String(e.payType || e.type || e.mode || "").toLowerCase();
  let payType = "";
  if (rawPayType === "salary" || rawPayType === "fijo" || rawPayType === "fixed") payType = "salary";
  else if (rawPayType === "hourly" || rawPayType === "hora" || parseHours(e.hours1) > 0 || parseHours(e.hours2) > 0 || parseHours(e.hours) > 0) payType = "hourly";

  const h1 = e.hours1 != null && e.hours1 !== "" ? String(e.hours1) : (e.hours != null && e.hours !== "" ? String(e.hours) : "");
  const h2 = e.hours2 != null && e.hours2 !== "" ? String(e.hours2) : "";
  const rateVal = e.rate != null && e.rate !== "" ? String(e.rate) : (e.hourlyRate != null ? String(e.hourlyRate) : (e.salary != null ? String(e.salary) : ""));

  const rawBonusMode = String(e.bonusMode || e.extraMode || "").toLowerCase();
  let bonusMode = "tip";
  if (rawBonusMode === "fixed" || rawBonusMode === "bono_fijo" || rawBonusMode === "fixed_bonus") bonusMode = "fixed";
  else if (rawBonusMode === "unit" || rawBonusMode === "per_unit" || rawBonusMode === "bono_unidad") bonusMode = "unit";

  return {
    id: e.id || genEntityId("e"),
    name: String(e.name || e.person || e.label || ""),
    active: e.active !== undefined ? !!e.active : true,
    cardClosed: !!e.cardClosed,
    payType,
    rate: rateVal,
    hours1: h1,
    hours2: h2,
    bonusMode,
    tips: e.tips != null && e.tips !== "" ? String(e.tips) : "",
    bonusUnitAmount: e.bonusUnitAmount != null && e.bonusUnitAmount !== "" ? String(e.bonusUnitAmount) : "",
    bonusUnits: e.bonusUnits != null && e.bonusUnits !== "" ? String(e.bonusUnits) : "",
    realIncome: e.realIncome != null && e.realIncome !== "" ? String(e.realIncome) : (e.actualIncome != null && e.actualIncome !== "" ? String(e.actualIncome) : (e.actualPay != null && e.actualPay !== "" ? String(e.actualPay) : "")),
    overtime: !!(e.overtime || e.ot),
    payFreq: e.payFreq != null && e.payFreq !== "" ? String(e.payFreq) : (e.frequency != null ? String(e.frequency) : ""),
    w4: e.w4 || e.filingStatus || "",
    step2: !!e.step2,
    residency: e.residency || e.ficaStatus || "",
    state: e.state || e.usState || "",
    preTax: e.preTax != null && e.preTax !== "" ? String(e.preTax) : "",
    step3: e.step3 != null && e.step3 !== "" ? String(e.step3) : "",
    step4c: e.step4c != null && e.step4c !== "" ? String(e.step4c) : "",
    veFormal: !!(e.veFormal || e.formalVe),
    customDedPct: e.customDedPct != null && e.customDedPct !== "" ? String(e.customDedPct) : "",
    w4Open: !!e.w4Open,
    ...normalizeSyncMeta(e, "legacy")
  };
}

export function normalizeExtraObj(rawEx, idx) {
  const ex = rawEx || {};
  const amt = ex.amount != null && ex.amount !== "" ? String(ex.amount) : (ex.val != null ? String(ex.val) : (ex.value != null ? String(ex.value) : ""));
  return {
    id: ex.id || genEntityId("ex"),
    label: String(ex.label || ex.name || ex.concept || ex.title || ""),
    amount: amt,
    owner: ex.owner || "shared",
    received: !!(ex.received || ex.inBank || ex.deposited),
    ...normalizeSyncMeta(ex, "legacy")
  };
}

export function normalizeItemObj(rawIt, fallbackCat, idx) {
  const it = rawIt || {};
  const cat = mapLegacyCategory(it.cat || it.category || fallbackCat);
  const bud = it.budgeted != null && it.budgeted !== "" ? String(it.budgeted) : (it.planned != null ? String(it.planned) : (it.est != null ? String(it.est) : ""));
  let rl = it.real != null && it.real !== "" ? String(it.real) : (it.actual != null ? String(it.actual) : (it.spent != null ? String(it.spent) : ""));
  const rawPurchases = Array.isArray(it.purchases) ? it.purchases : (Array.isArray(it.subExpenses) ? it.subExpenses : []);
  const purchases = rawPurchases.map((pu, pIdx) => ({
    id: pu.id || genEntityId("pu"),
    note: String(pu.note || pu.label || pu.name || ""),
    amount: pu.amount != null && pu.amount !== "" ? String(pu.amount) : "",
    date: pu.date || "",
    kind: (pu.kind === "withdrawal" || pu.type === "withdrawal") ? "withdrawal" : "deposit",
    ...normalizeSyncMeta(pu, "legacy")
  }));
  const savingsKind = (it.savingsKind === "withdrawal" || it.kind === "withdrawal") ? "withdrawal" : "deposit";
  if (purchases.length > 0) {
    if (cat === "savings") {
      rl = getSavingsItemFlow({ cat: "savings", purchases }).net.toFixed(2);
    } else {
      let pSum = 0;
      purchases.forEach((pu) => {
        if (pu.deletedAt == null) pSum += num(pu.amount);
      });
      rl = pSum.toFixed(2);
    }
  }
  const itemId = it.id || genEntityId("i");
  return {
    id: itemId,
    pinId: String(it.pinId || itemId),
    debtId: String(it.debtId || it.pinId || itemId),
    cat,
    name: String(it.name || it.label || it.concept || it.title || ""),
    debtTotal: it.debtTotal != null && it.debtTotal !== "" ? String(it.debtTotal) : (it.totalBalance != null ? String(it.totalBalance) : ""),
    debtPriorPaid: it.debtPriorPaid != null && it.debtPriorPaid !== "" ? String(it.debtPriorPaid) : "",
    debtRemaining: it.debtRemaining != null && it.debtRemaining !== "" ? String(it.debtRemaining) : (it.remainingBalance != null ? String(it.remainingBalance) : ""),
    budgeted: bud,
    pinBaseBudgeted: it.pinBaseBudgeted != null && it.pinBaseBudgeted !== "" ? String(it.pinBaseBudgeted) : bud,
    real: rl,
    savingsKind,
    owner: it.owner || "shared",
    paid: !!(it.paid || it.done || it.checked),
    recurring: !!(it.recurring || it.repeat || it.keep),
    pinFreq: it.pinFreq === "monthly" ? "monthly" : "each",
    pinDay: Math.max(1, Math.min(31, Math.round(num(it.pinDay) || 1))),
    pinDecision: (it.pinDecision === "split" || it.pinDecision === "split_remainder" || it.pinDecision === "partial") ? "partial" : String(it.pinDecision || ""),
    pinPartialMode: it.pinPartialMode === "pct" ? "pct" : "amount",
    pinPartialVal: it.pinPartialVal != null ? String(it.pinPartialVal) : "",
    pinPartialOpen: !!(it.pinPartialOpen || it.pinDecision === "split" || it.pinDecision === "split_remainder" || it.pinDecision === "partial"),
    pinOpen: !!it.pinOpen,
    purchases,
    purchasesOpen: !!it.purchasesOpen,
    cardClosed: !!it.cardClosed,
    ...normalizeSyncMeta(it, "legacy")
  };
}

export function normalizePeriodObj(rawP, idx) {
  const p = rawP || {};
  const rawEarners = Array.isArray(p.earners) ? p.earners : (Array.isArray(p.people) ? p.people : (Array.isArray(p.accounts) ? p.accounts : []));
  const earners = rawEarners.map((e, i) => normalizeEarnerObj(e, i));

  const rawExtras = Array.isArray(p.extraIncomes) ? p.extraIncomes : (Array.isArray(p.extras) ? p.extras : (Array.isArray(p.otherIncomes) ? p.otherIncomes : []));
  const extraIncomes = rawExtras.map((ex, i) => normalizeExtraObj(ex, i));

  const items = [];
  const rawItems = Array.isArray(p.items) ? p.items : (Array.isArray(p.expenses) ? p.expenses : (Array.isArray(p.rows) ? p.rows : (Array.isArray(p.budgetItems) ? p.budgetItems : null)));
  if (rawItems) {
    rawItems.forEach((it, i) => {
      items.push(normalizeItemObj(it, it.cat || "variable", i));
    });
  } else if (p.blocks && typeof p.blocks === "object") {
    ["fixed", "variable", "debt", "savings"].forEach((bk) => {
      if (Array.isArray(p.blocks[bk])) {
        p.blocks[bk].forEach((it, i) => {
          items.push(normalizeItemObj(it, bk, i));
        });
      }
    });
  } else {
    ["fixed", "variable", "debt", "savings"].forEach((bk) => {
      if (Array.isArray(p[bk])) {
        p[bk].forEach((it, i) => {
          items.push(normalizeItemObj(it, bk, i));
        });
      }
    });
  }

  const cRule = p.countryRule || p.taxRule || p.country || "";
  const curr = p.currency || p.curr || "";

  const realBank = p.realFunds != null ? num(p.realFunds) : (p.bankFunds != null ? num(p.bankFunds) : (p.bankBalance != null ? num(p.bankBalance) : 0));
  const projVal = p.projectedFunds != null ? num(p.projectedFunds) : (p.projected != null ? num(p.projected) : 0);

  return {
    id: p.id || genEntityId("p"),
    date: p.date || p.cutDate || getLocalTodayISO(),
    title: String(p.title || p.name || p.cutName || ""),
    countryRule: cRule,
    currency: curr,
    fxRate: p.fxRate != null && p.fxRate !== "" ? String(p.fxRate) : "",
    veBcv: p.veBcv != null && p.veBcv !== "" ? String(p.veBcv) : "",
    veEur: p.veEur != null && p.veEur !== "" ? String(p.veEur) : "",
    vePar: p.vePar != null && p.vePar !== "" ? String(p.vePar) : "",
    syncPayroll: p.syncPayroll !== undefined ? !!p.syncPayroll : true,
    projectedFunds: projVal,
    realFunds: realBank,
    realFundsFromEarners: !!p.realFundsFromEarners,
    splitMode: p.splitMode || "proportional",
    splitBase: p.splitBase || "budgeted",
    customPct: p.customPct && typeof p.customPct === "object" ? p.customPct : {},
    earners,
    extraIncomes,
    items,
    ...(p.payFreq != null && p.payFreq !== "" ? { payFreq: String(p.payFreq) } : {}),
    ...normalizeSyncMeta(p, "legacy")
  };
}

export function normalizePinnedMonthlyObj(rawTpl) {
  const t = rawTpl || {};
  const pid = String(t.pinId || t.id || "").trim();
  if (!pid) return null;
  return {
    id: String(t.id || pid),
    pinId: pid,
    cat: mapLegacyCategory(t.cat || "fixed"),
    name: String(t.name || ""),
    budgeted: t.budgeted != null ? String(t.budgeted) : "",
    owner: t.owner || "shared",
    pinDay: Math.max(1, Math.min(31, Math.round(num(t.pinDay) || 1))),
    ...normalizeSyncMeta(t, "legacy")
  };
}

export function normalizeImportedState(rawObj, fallbackPrefs = {}) {
  if (!rawObj || typeof rawObj !== "object") return null;
  let root = rawObj;
  if (root.data && typeof root.data === "object" && Array.isArray(root.data.periods)) root = root.data;
  else if (root.state && typeof root.state === "object" && Array.isArray(root.state.periods)) root = root.state;

  let rawPeriods = null;
  if (Array.isArray(root.periods)) rawPeriods = root.periods;
  else if (Array.isArray(root.cuts)) rawPeriods = root.cuts;
  else if (Array.isArray(root.budgets)) rawPeriods = root.budgets;
  else if (Array.isArray(root)) rawPeriods = root;
  else if (root.earners || root.items || root.expenses || root.realFunds != null) rawPeriods = [root];

  if (!rawPeriods) return null;

  const base = defaultData();
  base.schemaVersion = SYNC_SCHEMA_VERSION;
  base.deviceId = fallbackPrefs.deviceId || root.deviceId || "";
  base.lang = root.lang || fallbackPrefs.lang || "es";
  base.theme = normalizeThemeId(root.theme || fallbackPrefs.theme || "light");
  base.accent = root.accent || fallbackPrefs.accent || "#7851A9";
  base.defaultCountry = root.defaultCountry || fallbackPrefs.defaultCountry || "US";
  base.defaultCurrency = root.defaultCurrency || fallbackPrefs.defaultCurrency || "USD";
  base.onboardingCompleted = true;
  base.lastPayFreq = root.lastPayFreq || fallbackPrefs.lastPayFreq || "26";
  base.budgetSubTab = normalizeBudgetSubTab(root.budgetSubTab || fallbackPrefs.budgetSubTab);

  const tombstones = normalizeTombstones(root.tombstones);
  const rawPins = Array.isArray(root.pinnedMonthly)
    ? root.pinnedMonthly.map((tpl) => normalizePinnedMonthlyObj(tpl)).filter(Boolean)
    : [];
  const pinPart = partitionActiveAndTombstones(rawPins, "pinnedMonthly");
  pinPart.tombstones.forEach((tb) => upsertTombstone(tombstones, tb));
  base.pinnedMonthly = pinPart.active;

  const normalizedPeriods = rawPeriods.map((per, idx) => normalizePeriodObj(per, idx));
  const activePeriods = [];
  normalizedPeriods.forEach((per) => {
    if (per.deletedAt != null) {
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
    const earnerPart = partitionActiveAndTombstones(per.earners, "earner", { periodId: per.id });
    earnerPart.tombstones.forEach((tb) => upsertTombstone(tombstones, tb));
    per.earners = earnerPart.active;

    const extraPart = partitionActiveAndTombstones(per.extraIncomes, "extra", { periodId: per.id });
    extraPart.tombstones.forEach((tb) => upsertTombstone(tombstones, tb));
    per.extraIncomes = extraPart.active;

    const itemPart = partitionActiveAndTombstones(per.items, "item", { periodId: per.id });
    itemPart.tombstones.forEach((tb) => upsertTombstone(tombstones, tb));
    per.items = itemPart.active.map((it) => {
      const puPart = partitionActiveAndTombstones(it.purchases, "purchase", { periodId: per.id, itemId: it.id });
      puPart.tombstones.forEach((tb) => upsertTombstone(tombstones, tb));
      it.purchases = puPart.active;
      return it;
    });
    activePeriods.push(per);
  });

  base.periods = sortPeriodsByDateDesc(activePeriods);
  base.tombstones = tombstones;
  syncCrossPeriodDebtsAndSavings(base.periods, { tombstones: base.tombstones });
  base.activeId = root.activeId && base.periods.some((x) => x.id === root.activeId)
    ? root.activeId
    : (base.periods.length > 0 ? base.periods[0].id : "");
  return base;
}

/* -------------------------------------------------------------------------- */
/* Universal Excel / CSV Importer Engine (Pure, Unit-Testable)                */
/* -------------------------------------------------------------------------- */

function isCellEmpty(val) {
  return val === undefined || val === null || String(val).trim() === "";
}

function isSpreadsheetErrorCell(val) {
  return /^#(DIV\/0!|REF!|NAME\?|VALUE!|N\/A|NUM!|NULL!|ERROR!)$/i.test(String(val || "").trim());
}

function isNumericLike(val) {
  if (typeof val === "number") return isFinite(val);
  const s = String(val || "").trim();
  if (!s || isSpreadsheetErrorCell(s)) return false;
  if (/^\d{4}[-/]\d{1,2}[-/]\d{1,2}$/.test(s)) return false;
  if (/^\d{1,2}[-/]\d{1,2}[-/]\d{2,4}$/.test(s)) return false;
  if (/^\d{1,2}\.\d{1,2}\.\d{2,4}$/.test(s)) return false;
  return /^[+-]?(?:[A-Za-z]{1,4}[./]{1,2}\s*|[$€£¥\s])*[\d.,]+%?$/.test(s) && /\d/.test(s) && !/^[+-]?[.,]+%?$/.test(s);
}

const MONTH_NAME_MAP = {
  ene: 1, enero: 1, jan: 1, january: 1,
  feb: 2, febrero: 2, february: 2,
  mar: 3, marzo: 3, march: 3,
  abr: 4, abril: 4, apr: 4, april: 4,
  may: 5, mayo: 5,
  jun: 6, junio: 6, june: 6,
  jul: 7, julio: 7, july: 7,
  ago: 8, agosto: 8, aug: 8, august: 8,
  sep: 9, sept: 9, septiembre: 9, setiembre: 9, september: 9,
  oct: 10, octubre: 10, october: 10,
  nov: 11, noviembre: 11, november: 11,
  dic: 12, diciembre: 12, dec: 12, december: 12
};

function expandTwoDigitYear(yStr) {
  const n = parseInt(yStr, 10);
  if (String(yStr).length === 4) return n;
  return n >= 70 ? (1900 + n) : (2000 + n);
}

function formatValidIso(year, month, day) {
  if (!year || month < 1 || month > 12 || day < 1 || day > 31) return "";
  const maxD = new Date(Date.UTC(year, month, 0)).getUTCDate();
  if (day > maxD) return "";
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

export function detectWorkbookDateOrder(sheetNames = [], lang = "es") {
  let dmyScore = 0;
  let mdyScore = 0;
  (Array.isArray(sheetNames) ? sheetNames : []).forEach((name) => {
    const matches = String(name || "").matchAll(/(\d{1,2})[-/._](\d{1,2})[-/._](\d{2,4})/g);
    for (const m of matches) {
      const a = parseInt(m[1], 10);
      const b = parseInt(m[2], 10);
      if (a > 12 && b <= 12) dmyScore += 2;
      else if (b > 12 && a <= 12) mdyScore += 2;
    }
  });
  if (mdyScore > dmyScore) return "MDY";
  if (dmyScore > mdyScore) return "DMY";
  return lang === "en" ? "MDY" : "DMY";
}

function parseCellDate(val, preferredOrder = "DMY") {
  if (val == null || val === "") return "";
  if (val instanceof Date && !isNaN(val.getTime())) {
    return getLocalTodayISO(val);
  }
  const s = String(val).trim();
  const isoMatch = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/);
  if (isoMatch) {
    return formatValidIso(parseInt(isoMatch[1], 10), parseInt(isoMatch[2], 10), parseInt(isoMatch[3], 10));
  }
  const numMatch = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})$/);
  if (numMatch) {
    const a = parseInt(numMatch[1], 10);
    const b = parseInt(numMatch[2], 10);
    const y = expandTwoDigitYear(numMatch[3]);
    let day = preferredOrder === "MDY" ? b : a;
    let month = preferredOrder === "MDY" ? a : b;
    if (b > 12 && a <= 12) {
      month = a;
      day = b;
    } else if (a > 12 && b <= 12) {
      day = a;
      month = b;
    }
    return formatValidIso(y, month, day);
  }
  return "";
}

export function parseSheetDateFromText(text, preferredOrder = "MDY", fallbackYear = new Date().getFullYear()) {
  const s = String(text || "").trim();
  if (!s) return "";

  const isoMatch = s.match(/(?:^|[^\d])(\d{4})[-/._](\d{1,2})[-/._](\d{1,2})(?:$|[^\d])/);
  if (isoMatch) {
    const iso = formatValidIso(parseInt(isoMatch[1], 10), parseInt(isoMatch[2], 10), parseInt(isoMatch[3], 10));
    if (iso) return iso;
  }

  const numMatch = s.match(/(?:^|[^\d])(\d{1,2})[-/._](\d{1,2})[-/._](\d{2,4})(?:$|[^\d])/);
  if (numMatch) {
    const a = parseInt(numMatch[1], 10);
    const b = parseInt(numMatch[2], 10);
    const y = expandTwoDigitYear(numMatch[3]);
    let day = preferredOrder === "MDY" ? b : a;
    let month = preferredOrder === "MDY" ? a : b;
    if (b > 12 && a <= 12) {
      month = a;
      day = b;
    } else if (a > 12 && b <= 12) {
      day = a;
      month = b;
    }
    const iso = formatValidIso(y, month, day);
    if (iso) return iso;
  }

  // Day [de] Month [Year] e.g. "7 Dic", "7-Dic-26", "15 de diciembre 2026"
  const dmyRe = /\b(\d{1,2})\s*(?:de\s+|[-/.\s])\s*([a-zA-Záéíóúñ]{3,12})(?:\s*(?:de\s+|[-/.,\s])\s*(\d{2,4}))?\b/gi;
  for (const dmyMatch of s.matchAll(dmyRe)) {
    const prefix = s.slice(0, dmyMatch.index).toLowerCase();
    const hasExplicitDe = /\bde\b/i.test(dmyMatch[0]);
    if (!hasExplicitDe && /(?:week|semana|quincena|no\.?|#)\s*$/.test(prefix) && (!dmyMatch[3] || dmyMatch[3].length <= 2)) continue;
    const mNum = MONTH_NAME_MAP[dmyMatch[2].toLowerCase()];
    if (mNum) {
      const d = parseInt(dmyMatch[1], 10);
      const y = dmyMatch[3] ? expandTwoDigitYear(dmyMatch[3]) : fallbackYear;
      const iso = formatValidIso(y, mNum, d);
      if (iso) return iso;
    }
  }

  // Month Day[, Year] e.g. "Dec 7, 2026", "Dic 21", "December 7 26"
  const mdyText = s.match(/\b([a-zA-Záéíóúñ]{3,12})\s*[-/.,\s]\s*(\d{1,2})(?:st|nd|rd|th)?(?:\s*[-/.,\s]+(\d{2,4}))?\b/i);
  if (mdyText) {
    const mNum = MONTH_NAME_MAP[mdyText[1].toLowerCase()];
    if (mNum) {
      const d = parseInt(mdyText[2], 10);
      const y = mdyText[3] ? expandTwoDigitYear(mdyText[3]) : fallbackYear;
      const iso = formatValidIso(y, mNum, d);
      if (iso) return iso;
    }
  }

  // Month [Year] e.g. "Diciembre 2026"
  const myText = s.match(/\b([a-zA-Záéíóúñ]{3,12})\s*[-/.,\s]\s*(20\d{2}|\d{2})\b/i);
  if (myText) {
    const mNum = MONTH_NAME_MAP[myText[1].toLowerCase()];
    if (mNum) {
      const y = expandTwoDigitYear(myText[2]);
      const iso = formatValidIso(y, mNum, 1);
      if (iso) return iso;
    }
  }

  return "";
}

function extractSheetMetaDate(grid, preferredOrder = "MDY") {
  const maxR = Math.min(grid.length, 8);
  for (let r = 0; r < maxR; r++) {
    const row = grid[r] || [];
    for (let c = 0; c < row.length; c++) {
      const cell = row[c];
      if (isCellEmpty(cell)) continue;
      const direct = parseCellDate(cell, preferredOrder);
      if (direct) return direct;
      const s = String(cell).trim();
      if (/fecha|date|corte|period|payday|pay\s*date|semana|week|quincena/i.test(s) || row.filter((x) => !isCellEmpty(x)).length <= 2) {
        const parsed = parseSheetDateFromText(s, preferredOrder);
        if (parsed) return parsed;
      }
    }
  }
  return "";
}

function splitRegionsXY(grid, r0, r1, c0, c1, depth = 0) {
  if (r0 > r1 || c0 > c1 || depth > 8) return [];

  while (r0 <= r1) {
    let empty = true;
    for (let c = c0; c <= c1; c++) {
      if (!isCellEmpty(grid[r0] && grid[r0][c])) { empty = false; break; }
    }
    if (!empty) break;
    r0++;
  }
  while (r1 >= r0) {
    let empty = true;
    for (let c = c0; c <= c1; c++) {
      if (!isCellEmpty(grid[r1] && grid[r1][c])) { empty = false; break; }
    }
    if (!empty) break;
    r1--;
  }
  if (r0 > r1) return [];

  while (c0 <= c1) {
    let empty = true;
    for (let r = r0; r <= r1; r++) {
      if (!isCellEmpty(grid[r] && grid[r][c0])) { empty = false; break; }
    }
    if (!empty) break;
    c0++;
  }
  while (c1 >= c0) {
    let empty = true;
    for (let r = r0; r <= r1; r++) {
      if (!isCellEmpty(grid[r] && grid[r][c1])) { empty = false; break; }
    }
    if (!empty) break;
    c1--;
  }
  if (c0 > c1) return [];

  const rowBands = [];
  let bandStart = -1;
  for (let r = r0; r <= r1; r++) {
    let hasContent = false;
    for (let c = c0; c <= c1; c++) {
      if (!isCellEmpty(grid[r] && grid[r][c])) { hasContent = true; break; }
    }
    if (hasContent && bandStart === -1) bandStart = r;
    else if (!hasContent && bandStart !== -1) {
      rowBands.push([bandStart, r - 1]);
      bandStart = -1;
    }
  }
  if (bandStart !== -1) rowBands.push([bandStart, r1]);

  if (rowBands.length > 1) {
    let out = [];
    rowBands.forEach(([bs, be]) => {
      out = out.concat(splitRegionsXY(grid, bs, be, c0, c1, depth + 1));
    });
    return out;
  }

  const colBands = [];
  let cBandStart = -1;
  for (let c = c0; c <= c1; c++) {
    let hasContent = false;
    for (let r = r0; r <= r1; r++) {
      if (!isCellEmpty(grid[r] && grid[r][c])) { hasContent = true; break; }
    }
    if (hasContent && cBandStart === -1) cBandStart = c;
    else if (!hasContent && cBandStart !== -1) {
      colBands.push([cBandStart, c - 1]);
      cBandStart = -1;
    }
  }
  if (cBandStart !== -1) colBands.push([cBandStart, c1]);

  if (colBands.length > 1) {
    let out = [];
    colBands.forEach(([cs, ce]) => {
      out = out.concat(splitRegionsXY(grid, r0, r1, cs, ce, depth + 1));
    });
    return out;
  }

  return [{ r0, r1, c0, c1 }];
}

function detectPaycheckMetricRole(label) {
  const s = String(label || "").toLowerCase().trim();
  if (!s) return "";
  if (/\b(total\s*proj(ect(ed|ion))?|projected\s*(pay|income|net|total|earnings)|proyecci[oó]n(\s*total)?|ingreso\s*proyectado|salario\s*proyectado|paycheck\s*projection)\b/i.test(s)) return "totalProjection";
  if (/\b(actual\s*(pay|income|net|received|deposit(ed)?|earnings|check)|pago\s*real|sueldo\s*real|salario\s*real|neto\s*recibido|depositado|actual\s*take[\s-]*home)\b/i.test(s)) return "actualPay";
  if (/\b(gross\s*(pay|wages|income|earnings)|total\s*gross|salario\s*bruto|pago\s*bruto|sueldo\s*bruto)\b/i.test(s)) return "grossPay";
  if (/\b(net\s*(pay|income|earnings|check)|take[\s-]*home(\s*pay)?|pago\s*neto|sueldo\s*neto|salario\s*neto)\b/i.test(s)) return "netPay";
  if (/\b((ot|overtime|extra)\s*(hours|hrs)|horas?\s*extra(s)?)\b/i.test(s)) return "otHours";
  if (/\b(regular\s*pay|base\s*pay|overtime\s*(pay|amount)|pago\s*(de\s*)?(horas?\s*)?extra(s)?)\b/i.test(s)) return "payComponent";
  if (/^(ot|overtime|horas?\s*extra)$/i.test(s)) return "otHours";
  if (/\b((hourly|base|pay|regular)?\s*(rate|tarifa)(\s*(per|por)\s*hour|\/hr|\/h)?|pago\s*(por\s*)?hora|precio\s*hora)\b/i.test(s)) return "rate";
  if (/\b((reg(ular)?|total|work(ed)?|week\s*[12]?|sem(ana)?\s*[12]?)?\s*(hours|hrs|horas)(\s*(worked|trabajadas))?)\b/i.test(s) && !/rate|tarifa|precio|pay\b/.test(s)) return "hours";
  if (/\b(bonus(es)?|bono(s)?|tips?|propinas?|commission(s)?|comisi[oó]n(es)?|incentive(s)?)\b/i.test(s)) return "bonus";
  if (/\b(tax(es)?|withhold(ing)?s?|retenci[oó]n(es)?|impuesto(s)?|deduction(s)?|deducci[oó]n(es)?|fica|medicare|social\s*security|federal\s*tax|state\s*tax)\b/i.test(s)) return "tax";
  return "";
}

function isTotalOrSummaryLabel(label) {
  const s = String(label || "").toLowerCase().trim();
  if (!s) return false;
  if (/^(total|totales|totals|sub[\s-]*total|gran\s*total|grand\s*total|sum(a|mary)?|resumen|balance(\s*(final|disponible|libre|restante))?|remaining(\s*(balance|funds|budget|income|money))?|left\s*over|leftover|zero[\s-]*based(\s*check)?|diff(erence)?|diferencia|sobrante|disponible|neto\s*(final|restante)|cash\s*flow|flujo\s*neto)\b/i.test(s)) {
    return true;
  }
  if (/\b(grand\s*total|gran\s*total|sub[\s-]*total|total\s+(gastos?|ingresos?|egresos?|fijos?|variables?|deudas?|ahorros?|fixed(\s*(bills?|costs?|expenses?))?|variable(\s*(costs?|expenses?|spending))?|debts?|loans?|savings?|expenses?|bills?|spending|budget(ed)?|actual|real|outflows?|inflows?)|(expenses?|income|bills?|fixed|variable|debts?|savings?)\s+total)\b/i.test(s)) {
    return true;
  }
  return false;
}

function isExplicitSectionHeading(label) {
  const s = String(label || "").toLowerCase().trim();
  if (!s) return false;
  return /^(ingresos?|income(\s*sources?)?|paycheck(\s*estimator|\s*summary|\s*calc)?|payroll|n[oó]mina|salario|sueldo|entradas|gastos?\s*fijos?|fijos?|fixed(\s*(bills?|costs?|expenses?))?|bills?(\s*&\s*utilities)?|utilities|obligaciones|recibos|gastos?\s*variables?|variables?|variable(\s*(costs?|expenses?|spending))?|discretionary|spending|gastos?\s*diarios?|deudas?(\s*y\s*cr[eé]ditos?)?|debts?(\s*&\s*loans?)?|loans?|pr[eé]stamos?|credit\s*cards?|tarjetas?|ahorros?(\s*e\s*inversi[oó]n)?|savings?(\s*&\s*investing)?|investments?|inversiones?|sinking\s*funds?|emergenc(y|ia)|metas?)\b/i.test(s);
}

function isLooseMetaRowLabel(label) {
  const s = String(label || "").toLowerCase().trim();
  if (!s) return false;
  return /^(fecha|date|pay\s*date|period|corte|month|mes|year|a[ñn]o|semana|week|nota|notes|observaci[oó]n|last\s*updated|dashboard|resumen|summary|tracker|budget\s*tracker|currency|moneda)\b/i.test(s);
}

function inferDefaultKind(titleText, sheetName, conceptText, rawType, numericVal, hasMixedSigns) {
  const t = String(rawType || "").toLowerCase().trim();
  if (t) {
    if (/ingres|income|entrada|abono|deposito|depósito|salario|sueldo|nomina|nómina|cobro|reembolso|credit|paycheck|earn/.test(t)) return "income";
    if (/gast|expense|egreso|compra|pago|deuda|debit|salida|bill|saving|ahorro/.test(t)) return "expense";
    if (/omit|skip|ignorar/.test(t)) return "skip";
  }

  const cLower = String(conceptText || "").toLowerCase().trim();
  const metricRole = detectPaycheckMetricRole(cLower);
  if (metricRole === "totalProjection" || metricRole === "actualPay" || metricRole === "grossPay" || metricRole === "netPay") {
    return "income";
  }

  if (isTotalOrSummaryLabel(cLower)) {
    return "skip";
  }

  const ctxTitle = String(titleText || "").toLowerCase();
  const ctxAll = (ctxTitle + " " + String(sheetName || "")).toLowerCase();
  const titleIsExpense = /\b(gasto|gastos|egreso|egresos|expense|expenses|bills?|fijo|fijos|fixed|variable|variables|deuda|deudas|debt|debts|ahorro|ahorros|saving|savings|spending|outflows?|pagos?|tarjeta|loan|credit)\b/i.test(ctxTitle);
  const titleIsIncome = /\b(ingres|income|entrada|entradas|sueldo|nomina|nómina|salario|cobro|ventas|ganancias|paycheck|payroll|earnings|inflows?|deposits?)\b/i.test(ctxTitle) && !titleIsExpense;
  if (titleIsIncome) return "income";

  const sheetIsPureIncome = /\b(ingres|income|paycheck|payroll|n[oó]mina|salario)\b/i.test(ctxAll) && !titleIsExpense && !/\b(gasto|expense|budget|presupuesto|summary|resumen|bills?)\b/i.test(ctxAll);
  if (sheetIsPureIncome) return "income";

  if (hasMixedSigns) {
    return numericVal > 0 ? "income" : "expense";
  }

  if (numericVal < 0) return "expense";
  if (/\b(salario|sueldo|n[oó]mina|nomina|quincena|pago\s*recibido|ingreso|ingresos|reembolso|refund|freelance|bono\s*recibido|bonus\s*received|paycheck|salary|wages|side\s*hustle|deposit)\b/i.test(cLower) && !titleIsExpense) {
    return "income";
  }
  return "expense";
}

function inferDefaultCategory(titleText, catRaw, conceptText) {
  if (catRaw) return mapLegacyCategory(catRaw);

  const heading = String(titleText || "").toLowerCase();
  if (heading) {
    if (/\b(ahorro|ahorros|saving|savings|inversi[oó]n|inversiones|invest(ing|ments?)?|sinking\s*funds?|emergenc(y|ia)|reserva|metas?)\b/i.test(heading)) return "savings";
    if (/\b(deuda|deudas|debt|debts|pr[eé]stamo|prestamo|pr[eé]stamos|loans?|credit\s*cards?|tarjetas?\s*(de\s*)?cr[eé]dito|cr[eé]ditos?)\b/i.test(heading)) return "debt";
    if (/\b(fijo|fijos|fixed(\s*(costs?|bills?|expenses?))?|gastos?\s*fijos?|obligaciones|recibos|servicios\s*b[aá]sicos|bills?|utilities|housing)\b/i.test(heading)) return "fixed";
    if (/\b(variable|variables|variable(\s*(costs?|expenses?|spending))?|gastos?\s*variables?|daily\s*spending|discretionary)\b/i.test(heading)) return "variable";
  }

  const combined = (heading + " " + String(conceptText || "")).toLowerCase();
  if (/\b(ahorro|ahorros|saving|savings|inversi[oó]n|inversiones|invest|fondo|reserva|emergencia|emergency|cdt|etf|401k|roth|ira|hysa|brokerage|crypto|alcanc[ií]a|college\s*fund|retiro|retire)\b/i.test(combined)) return "savings";
  if (/\b(deuda|deudas|debt|debts|tarjeta|credit\s*card|visa|mastercard|amex|discover|capital\s*one|chase|pr[eé]stamo|prestamo|loan|cr[eé]dito|credito|cuota|financiam|affirm|klarna|afterpay|sezzle|student\s*loan|auto\s*loan|car\s*payment|min(imum)?\s*pay(ment)?|pago\s*m[ií]nimo|l[ií]nea\s*de\s*cr[eé]dito)\b/i.test(combined)) return "debt";
  if (/\b(fijo|fijos|fixed|renta|rent|alquiler|arriendo|hipoteca|mortgage|hoa|internet|wifi|fiber|luz|electric|electricity|agua|water|gas\b(?!olina)|utilit|seguro|insurance|tel[eé]fono|telefono|phone|cel|celular|verizon|t[\s-]*mobile|colegio|tuition|guarder[ií]a|daycare|childcare|suscrip|subscription|netflix|spotify|disney|hulu|icloud|membres[ií]a|membership|gym)\b/i.test(combined)) return "fixed";
  return "variable";
}

function splitStackedSectionsInRegion(subRows) {
  if (!Array.isArray(subRows) || subRows.length < 3) {
    return [{ sectionTitle: "", rows: subRows }];
  }

  const segments = [];
  let curTitle = "";
  let curRows = [];

  for (let i = 0; i < subRows.length; i++) {
    const row = subRows[i];
    const nonEmpty = [];
    row.forEach((cell) => {
      if (!isCellEmpty(cell)) nonEmpty.push(String(cell).trim());
    });

    const isSingleBanner = nonEmpty.length === 1 && !isNumericLike(nonEmpty[0]) && !parseCellDate(nonEmpty[0]);
    const prevWasTable = curRows.length >= 1;
    const nextRow = subRows[i + 1];
    const nextHasData = !!nextRow && nextRow.some((c) => !isCellEmpty(c));

    if (isSingleBanner && isExplicitSectionHeading(nonEmpty[0]) && nextHasData && prevWasTable) {
      segments.push({ sectionTitle: curTitle, rows: curRows });
      curTitle = nonEmpty[0];
      curRows = [];
      continue;
    }

    if (curRows.length === 0 && !curTitle && isSingleBanner && subRows.length - i >= 2) {
      const nextNonEmpty = nextRow ? nextRow.filter((x) => !isCellEmpty(x)) : [];
      if (nextNonEmpty.length >= 2 || isExplicitSectionHeading(nonEmpty[0])) {
        curTitle = nonEmpty[0];
        continue;
      }
    }

    curRows.push(row);
  }

  if (curRows.length > 0) {
    segments.push({ sectionTitle: curTitle, rows: curRows });
  }

  return segments.length > 0 ? segments : [{ sectionTitle: "", rows: subRows }];
}

function extractPaycheckBlockSummary(dataRows, titleText, sheetName, tableId, displayLabel) {
  // Scan rows for [labelCell, numericValue] pairs across key-value or 4-col dashboard blocks
  let metricCount = 0;
  let nonMetricCount = 0;
  let regHours = 0;
  let otHours = 0;
  let rate = 0;
  let bonus = 0;
  let taxes = 0;
  let totalProjection = 0;
  let actualPay = 0;
  let grossPay = 0;
  let netPay = 0;
  let detectedDate = "";

  const extraNonMetricRows = [];

  dataRows.forEach((row) => {
    // Scan left-to-right for pairs (label -> number)
    const pairs = [];
    for (let c = 0; c < row.length; c++) {
      const cell = row[c];
      if (isCellEmpty(cell)) continue;
      const d = parseCellDate(cell);
      if (d && !detectedDate) detectedDate = d;
      if (!isNumericLike(cell) && !d) {
        // Look ahead for the next numeric value before the next label
        let foundVal = null;
        for (let k = c + 1; k < row.length; k++) {
          const nextCell = row[k];
          if (isCellEmpty(nextCell)) continue;
          if (isNumericLike(nextCell)) {
            foundVal = num(nextCell);
            c = k;
          }
          break;
        }
        pairs.push({ label: String(cell).trim(), value: foundVal });
      }
    }

    if (pairs.length === 0) return;

    // If single pair row has >=2 numeric columns right after it (Tabular income row e.g. Concept | Bud | Real), skip key-value collapse
    const numericCellsInRow = row.filter((x) => !isCellEmpty(x) && isNumericLike(x));
    if (pairs.length === 1 && numericCellsInRow.length >= 2) {
      nonMetricCount++;
      extraNonMetricRows.push(row);
      return;
    }

    let rowMatchedMetric = false;
    pairs.forEach(({ label, value }) => {
      if (value === null) return;
      const role = detectPaycheckMetricRole(label);
      if (role) {
        rowMatchedMetric = true;
        metricCount++;
        if (role === "hours") regHours += Math.max(0, value);
        else if (role === "otHours") otHours += Math.max(0, value);
        else if (role === "rate") rate = Math.max(0, value);
        else if (role === "bonus") bonus += value;
        else if (role === "tax") taxes += Math.abs(value);
        else if (role === "totalProjection") totalProjection = Math.max(0, value);
        else if (role === "actualPay") actualPay = Math.max(0, value);
        else if (role === "grossPay") grossPay = Math.max(0, value);
        else if (role === "netPay") netPay = Math.max(0, value);
      }
    });

    if (!rowMatchedMetric && pairs.some((p) => p.value !== null)) {
      nonMetricCount++;
      extraNonMetricRows.push(row);
    }
  });

  const hasCorePaycheckSignal = totalProjection > 0 || actualPay > 0 || netPay > 0 || grossPay > 0 || (rate > 0 && (regHours > 0 || otHours > 0));
  if (!hasCorePaycheckSignal || metricCount === 0) return null;

  // Compute projected and actual pay cleanly without double counting
  const calcFromHours = rate > 0 && (regHours > 0 || otHours > 0)
    ? Math.max(0, (regHours * rate) + (otHours * rate * 1.5) + bonus - taxes)
    : 0;

  let projAmt = totalProjection > 0 ? totalProjection : (netPay > 0 ? netPay : (grossPay > 0 ? Math.max(0, grossPay - taxes) : calcFromHours));
  if (projAmt === 0 && actualPay > 0) projAmt = actualPay;

  let actAmt = actualPay > 0 ? actualPay : (netPay > 0 ? netPay : (calcFromHours > 0 && totalProjection === 0 ? calcFromHours : 0));
  if (actAmt === 0 && grossPay > 0 && totalProjection === 0) actAmt = Math.max(0, grossPay - taxes);

  const cleanConcept = (titleText && !isTotalOrSummaryLabel(titleText) && !isLooseMetaRowLabel(titleText))
    ? titleText
    : (rate > 0 && regHours > 0 ? `Nómina / Paycheck (${regHours}h × $${rate})` : `Paycheck / Nómina · ${sheetName}`);

  const summaryRows = [{
    id: `${tableId}_pay0`,
    tableId,
    tableLabel: displayLabel,
    sheetName,
    concept: cleanConcept,
    kind: "income",
    category: "variable",
    budgeted: projAmt > 0 ? projAmt.toFixed(2) : "",
    real: actAmt > 0 ? actAmt.toFixed(2) : "",
    date: detectedDate,
    received: actAmt > 0,
    isPayrollSummary: true,
    payrollHints: { regHours, otHours, rate, bonus, taxes }
  }];

  return {
    summaryRows,
    remainingRows: extraNonMetricRows
  };
}

/**
 * Extracts one or multiple tables from a 2D sheet matrix (even stacked or side-by-side tables
 * and single-sheet dashboards with paycheck estimator blocks).
 */
export function extractTablesFromGrid(grid, sheetName = "Hoja1", startIndex = 0, options = {}) {
  if (!Array.isArray(grid) || grid.length === 0) return [];
  const preferredOrder = options.preferredOrder || "DMY";
  let maxCols = 0;
  grid.forEach((row) => {
    if (Array.isArray(row) && row.length > maxCols) maxCols = row.length;
  });
  if (maxCols === 0) return [];

  const regions = splitRegionsXY(grid, 0, grid.length - 1, 0, maxCols - 1);
  const tables = [];

  const processRegionRows = (rawSubRows, initialTitle = "") => {
    if (!Array.isArray(rawSubRows) || rawSubRows.length === 0) return;

    // Strip leading single-cell sheet banner and re-split if multiple side-by-side blocks lie beneath it
    let workingRows = rawSubRows;
    let bannerTitle = initialTitle;
    const row0NonEmpty = (workingRows[0] || []).filter((x) => !isCellEmpty(x));
    if (workingRows.length >= 2 && row0NonEmpty.length === 1 && !isNumericLike(row0NonEmpty[0]) && !parseCellDate(row0NonEmpty[0], preferredOrder)) {
      const subWidth = workingRows.reduce((m, r) => Math.max(m, r.length), 0);
      const innerRegions = splitRegionsXY(workingRows, 1, workingRows.length - 1, 0, Math.max(0, subWidth - 1));
      if (innerRegions.length > 1) {
        const outerCandidate = String(row0NonEmpty[0]).trim();
        innerRegions.forEach((ir) => {
          const sliceRows = [];
          for (let r = ir.r0; r <= ir.r1; r++) {
            sliceRows.push(workingRows[r].slice(ir.c0, ir.c1 + 1));
          }
          processRegionRows(sliceRows, innerRegions.length === 1 ? outerCandidate : "");
        });
        return;
      }
    }

    const segments = splitStackedSectionsInRegion(workingRows);
    segments.forEach((seg) => {
      const subRows = seg.rows;
      if (!subRows || subRows.length === 0) return;

      let titleText = seg.sectionTitle || bannerTitle || "";
      let headerSearchStart = 0;

      const nonEmptyRow0 = (subRows[0] || []).filter((x) => !isCellEmpty(x));
      if (!titleText && subRows.length >= 2 && nonEmptyRow0.length === 1 && !isNumericLike(nonEmptyRow0[0]) && !parseCellDate(nonEmptyRow0[0], preferredOrder)) {
        const nonEmptyRow1 = (subRows[1] || []).filter((x) => !isCellEmpty(x));
        if (nonEmptyRow1.length >= 2 || isExplicitSectionHeading(nonEmptyRow0[0])) {
          titleText = String(nonEmptyRow0[0]).trim();
          headerSearchStart = 1;
        }
      }

      const firstRow = subRows[headerSearchStart] || [];
      const firstRowNonEmpty = firstRow.filter((x) => !isCellEmpty(x));
      const hasHeader = subRows.length - headerSearchStart >= 2 &&
        firstRowNonEmpty.length >= 1 &&
        firstRowNonEmpty.every((cell) => !isNumericLike(cell) && !parseCellDate(cell, preferredOrder));

      // Guard: Do NOT treat a key-value metric row header like "Hours | 80" as column headers (already safe via !isNumericLike),
      // AND do NOT treat a lone header row with zero data rows as a table.
      const headers = hasHeader
        ? firstRow.map((h) => String(h || "").trim())
        : firstRow.map((_, idx) => `Col ${idx + 1}`);
      let dataRows = subRows.slice(hasHeader ? headerSearchStart + 1 : headerSearchStart);

      if (dataRows.length === 0) return;

      // Ignore isolated 1-row loose cells / stray summary cards outside tables unless clearly paycheck income
      if (dataRows.length === 1 && !hasHeader) {
        const rowCells = dataRows[0].filter((x) => !isCellEmpty(x));
        const textCells = rowCells.filter((x) => !isNumericLike(x) && !parseCellDate(x, preferredOrder));
        const numCells = rowCells.filter((x) => isNumericLike(x));
        if (numCells.length === 0 || textCells.length === 0) return;
        const loneLabel = String(textCells[0] || "").trim();
        const role = detectPaycheckMetricRole(loneLabel);
        if ((isLooseMetaRowLabel(loneLabel) || isTotalOrSummaryLabel(loneLabel)) &&
          role !== "totalProjection" && role !== "actualPay" && role !== "netPay" && role !== "grossPay") {
          return;
        }
      }

      const tableId = `tbl_${startIndex + tables.length}_${Date.now()}`;
      const displayLabel = titleText ? `${sheetName} · ${titleText}` : `${sheetName} · Tabla ${tables.length + 1}`;
      const rows = [];

      // Try detecting Paycheck / Hours-Rate-Bonus-TotalProjection-ActualPay block
      const paycheckAnalysis = extractPaycheckBlockSummary(
        hasHeader ? [firstRow, ...dataRows] : dataRows,
        titleText,
        sheetName,
        tableId,
        displayLabel
      );

      if (paycheckAnalysis) {
        paycheckAnalysis.summaryRows.forEach((sr, idx) => {
          rows.push({ ...sr, id: `${tableId}_r${idx}` });
        });
        dataRows = paycheckAnalysis.remainingRows;
        if (dataRows.length === 0) {
          tables.push({
            id: tableId,
            sheetName,
            title: titleText || "Paycheck / Nómina",
            label: displayLabel,
            rows
          });
          return;
        }
      }

      const lowerHeaders = headers.map((h) => h.toLowerCase());
      let idxType = lowerHeaders.findIndex((h) => /flujo|movimiento|ingreso.*gasto|kind|naturaleza|direction|^tipo$|^type$/.test(h));
      let idxCat = lowerHeaders.findIndex((h) => /cat|categor|bloque|grupo|bucket/.test(h));
      let idxDate = lowerHeaders.findIndex((h) => /fecha|date|dia|día|day/.test(h));
      let idxName = lowerHeaders.findIndex((h, i) => i !== idxCat && i !== idxType && i !== idxDate && /concepto|nombre|desc|detalle|item|producto|fuente|origen|name|title|label|tienda|comercio|merchant|bill|expense|source/.test(h));
      let idxDebtTot = lowerHeaders.findIndex((h) => /^(deuda\s*total|saldo\s*total|total\s*debt|balance\s*total|total\s*balance|original\s*balance)$/.test(h));
      let idxBud = lowerHeaders.findIndex((h, i) => i !== idxDebtTot && /presup|budget|plan|estimad|proyecc|project|projected/.test(h));
      let idxReal = lowerHeaders.findIndex((h, i) => i !== idxBud && i !== idxDebtTot && /real|actual|gast|spent|pagad|paid|import|monto|amount|valor|total|ingreso|income|deposito|depósito|saldo|precio|price|abono/.test(h));

      const colCount = headers.length;
      const numericScores = new Array(colCount).fill(0);
      const textScores = new Array(colCount).fill(0);
      dataRows.forEach((row) => {
        for (let c = 0; c < colCount; c++) {
          const v = row[c];
          if (isCellEmpty(v)) continue;
          if (isNumericLike(v)) numericScores[c]++;
          else if (!parseCellDate(v, preferredOrder)) textScores[c]++;
        }
      });

      if (idxName === -1) {
        let bestTextCol = -1;
        let bestTextScore = 0;
        for (let c = 0; c < colCount; c++) {
          if (c === idxDate || c === idxType || c === idxCat) continue;
          if (textScores[c] > bestTextScore) {
            bestTextScore = textScores[c];
            bestTextCol = c;
          }
        }
        idxName = bestTextCol !== -1 ? bestTextCol : 0;
      }

      const numericCols = [];
      for (let c = 0; c < colCount; c++) {
        if (c === idxName || c === idxDate || c === idxType || c === idxCat || c === idxDebtTot) continue;
        if (numericScores[c] > 0) numericCols.push(c);
      }

      if (idxBud === -1 && idxReal === -1) {
        if (numericCols.length === 1) {
          idxReal = numericCols[0];
        } else if (numericCols.length >= 2) {
          idxBud = numericCols[0];
          idxReal = numericCols[1];
        }
      }

      if (!paycheckAnalysis && numericCols.length === 0 && idxBud === -1 && idxReal === -1) {
        return;
      }

      let hasPos = false;
      let hasNeg = false;
      dataRows.forEach((row) => {
        const rawVal = idxReal !== -1 ? row[idxReal] : (idxBud !== -1 ? row[idxBud] : 0);
        if (isNumericLike(rawVal)) {
          const v = num(rawVal);
          if (v > 0) hasPos = true;
          if (v < 0) hasNeg = true;
        }
      });
      const hasMixedSigns = hasPos && hasNeg;

      let activeSectionTitle = titleText;

      dataRows.forEach((row, rIdx) => {
        const concept = String(row[idxName] || "").trim();
        const hasBudCol = idxBud !== -1;
        const hasRealCol = idxReal !== -1;
        const budRaw = hasBudCol ? row[idxBud] : "";
        const realRaw = hasRealCol ? row[idxReal] : "";

        const hasBudNum = isNumericLike(budRaw);
        const hasRealNum = isNumericLike(realRaw);
        const budNum = hasBudNum ? num(budRaw) : 0;
        const realNum = hasRealNum ? num(realRaw) : 0;
        const primaryNum = hasRealNum ? realNum : budNum;

        // Detect intra-table section banner row (e.g. "Debts" or "Fixed Expenses" without amounts)
        if (concept && !hasBudNum && !hasRealNum && isExplicitSectionHeading(concept)) {
          activeSectionTitle = concept;
          return;
        }

        if (!concept && !hasBudNum && !hasRealNum) return;
        if (!hasBudNum && !hasRealNum && isLooseMetaRowLabel(concept)) return;
        if (concept && !hasBudNum && !hasRealNum) return;

        // Ignore raw payroll parameter lines if somehow left in a non-collapsed block
        const metricRole = detectPaycheckMetricRole(concept);
        if (metricRole === "hours" || metricRole === "otHours" || metricRole === "rate") {
          return;
        }

        const rawType = idxType !== -1 ? row[idxType] : "";
        const rawCat = idxCat !== -1 ? row[idxCat] : "";
        const rawDate = idxDate !== -1 ? parseCellDate(row[idxDate], preferredOrder) : "";
        const debtTotalRaw = idxDebtTot !== -1 && isNumericLike(row[idxDebtTot]) ? Math.abs(num(row[idxDebtTot])).toFixed(2) : "";

        const kind = inferDefaultKind(activeSectionTitle, sheetName, concept, rawType, primaryNum, hasMixedSigns);
        const category = inferDefaultCategory(activeSectionTitle, rawCat, concept);

        let finalBudgeted = "";
        let finalReal = "";
        if (hasBudCol && hasRealCol && idxBud !== idxReal) {
          finalBudgeted = hasBudNum ? Math.abs(budNum).toFixed(2) : "";
          finalReal = hasRealNum ? Math.abs(realNum).toFixed(2) : "";
        } else if (hasBudCol && !hasRealCol) {
          finalBudgeted = Math.abs(budNum).toFixed(2);
          finalReal = "";
        } else {
          const hName = hasRealCol ? (lowerHeaders[idxReal] || "") : "";
          const isExplicitActual = /real|actual|gast|spent|pagad/.test(hName);
          finalReal = Math.abs(realNum).toFixed(2);
          finalBudgeted = isExplicitActual ? "" : Math.abs(realNum).toFixed(2);
        }

        rows.push({
          id: `${tableId}_r${rows.length}_${rIdx}`,
          tableId,
          tableLabel: activeSectionTitle && activeSectionTitle !== titleText
            ? `${sheetName} · ${activeSectionTitle}`
            : displayLabel,
          sheetName,
          concept: concept || (kind === "income" ? "Ingreso importado" : "Gasto importado"),
          kind,
          category,
          budgeted: finalBudgeted,
          real: finalReal,
          debtTotal: debtTotalRaw,
          date: rawDate,
          received: kind === "income" ? (finalReal !== "" ? num(finalReal) > 0 : true) : true
        });
      });

      if (rows.length > 0 && rows.some((r) => r.kind === "income" || r.kind === "expense")) {
        tables.push({
          id: tableId,
          sheetName,
          title: titleText || `Tabla ${tables.length + 1}`,
          label: displayLabel,
          rows
        });
      }
    });
  };

  regions.forEach((reg) => {
    const subRows = [];
    for (let r = reg.r0; r <= reg.r1; r++) {
      const slice = [];
      for (let c = reg.c0; c <= reg.c1; c++) {
        slice.push((grid[r] && grid[r][c] !== undefined) ? grid[r][c] : "");
      }
      subRows.push(slice);
    }
    processRegionRows(subRows);
  });

  return tables;
}

/**
 * Analyzes an entire SheetJS workbook into per-sheet cut metadata + preview tables & rows,
 * preserving local dates, payroll projection/actual pay, and multi-sheet separation.
 */
export function analyzeWorkbookForImport(workbook, xlsxLib, options = {}) {
  const tables = [];
  const sheets = [];
  const rows = [];
  const sheetNames = Array.isArray(workbook?.SheetNames) ? workbook.SheetNames : [];
  const preferredOrder = options.preferredOrder || detectWorkbookDateOrder(sheetNames, options.lang || "es");
  const fallbackYear = options.fallbackYear || new Date().getFullYear();

  sheetNames.forEach((sName, sIdx) => {
    const ws = workbook.Sheets[sName];
    if (!ws) return;
    const ref = ws["!ref"];
    if (!ref) return;
    const range = xlsxLib.utils.decode_range(ref);
    const grid = [];
    for (let r = range.s.r; r <= range.e.r; r++) {
      const rowArr = [];
      for (let c = range.s.c; c <= range.e.c; c++) {
        const addr = xlsxLib.utils.encode_cell({ r, c });
        const cell = ws[addr];
        if (!cell || cell.t === "e") {
          rowArr.push("");
          continue;
        }
        if (cell.t === "d" && cell.v instanceof Date) {
          rowArr.push(getLocalTodayISO(cell.v));
        } else if (cell.t === "n" && cell.z && xlsxLib.SSF && typeof xlsxLib.SSF.is_date === "function" && xlsxLib.SSF.is_date(cell.z)) {
          const parsed = xlsxLib.SSF.parse_date_code(cell.v);
          if (parsed && parsed.y && parsed.m && parsed.d) {
            rowArr.push(formatValidIso(parsed.y, parsed.m, parsed.d) || (cell.w || cell.v));
          } else {
            rowArr.push(cell.w || cell.v);
          }
        } else if (cell.t === "n") {
          rowArr.push(cell.v);
        } else {
          const txt = cell.v != null ? String(cell.v) : (cell.w || "");
          rowArr.push(isSpreadsheetErrorCell(txt) ? "" : txt);
        }
      }
      grid.push(rowArr);
    }

    // Propagate short purely vertical merged category/type tags down their column
    const merges = Array.isArray(ws["!merges"]) ? ws["!merges"] : [];
    merges.forEach((m) => {
      if (m.s.c === m.e.c && m.e.r > m.s.r) {
        const gr0 = m.s.r - range.s.r;
        const gc0 = m.s.c - range.s.c;
        const topVal = grid[gr0] && grid[gr0][gc0];
        const txt = String(topVal || "").trim();
        if (txt && txt.length <= 40 && !isNumericLike(txt) && !parseCellDate(txt, preferredOrder)) {
          for (let rr = m.s.r + 1; rr <= m.e.r; rr++) {
            const gr = rr - range.s.r;
            if (grid[gr] && isCellEmpty(grid[gr][gc0])) {
              grid[gr][gc0] = txt;
            }
          }
        }
      }
    });

    const found = extractTablesFromGrid(grid, sName, tables.length, { preferredOrder });
    if (found.length === 0) return;

    const sheetNameDate = parseSheetDateFromText(sName, preferredOrder, fallbackYear);
    const metaCellDate = extractSheetMetaDate(grid, preferredOrder);
    let firstRowDate = "";
    found.forEach((t) => {
      t.rows.forEach((r) => {
        if (!firstRowDate && r.date) firstRowDate = r.date;
      });
    });

    const detectedDate = sheetNameDate || metaCellDate || firstRowDate || getLocalTodayISO();
    const isGenericSheetName = /^(hoja\s*\d+|sheet\s*\d+)$/i.test(String(sName || "").trim());
    const cleanFileBase = String(options.filename || "").replace(/\.(xlsx|xls|xlsm|xlsb|ods|csv|tsv|txt)$/i, "").trim();
    const cutTitle = isGenericSheetName && cleanFileBase ? cleanFileBase : String(sName || `Corte ${sIdx + 1}`).trim();

    found.forEach((t) => {
      t.sheetDate = detectedDate;
      tables.push(t);
      t.rows.forEach((r) => rows.push(r));
    });

    sheets.push({
      id: `sh_${sIdx}`,
      sheetName: sName,
      cutTitle,
      cutDate: detectedDate,
      selected: true
    });
  });

  return { tables, sheets, rows };
}

/**
 * Converts a SheetJS workbook object into preview tables, preserving local calendar dates.
 */
export function buildPreviewFromWorkbook(workbook, xlsxLib, options = {}) {
  return analyzeWorkbookForImport(workbook, xlsxLib, options).tables;
}

/**
 * Applies selected rows from previewState into target budget period(s) without mixing sheets
 * when targetMode === "per_sheet" and preserving both projected and actual income amounts.
 */
export function buildPeriodsFromImportPreview(previewState, options = {}) {
  const lang = options.lang || "es";
  const nowTs = options.nowTs || Date.now();
  const sheets = Array.isArray(previewState?.sheets) ? previewState.sheets : [];
  const allRows = Array.isArray(previewState?.rows) ? previewState.rows : [];
  const targetMode = previewState?.targetMode || (sheets.length > 1 ? "per_sheet" : "new");

  const applyRowsToPeriod = (targetPeriod, bucketRows, baseTs) => {
    if (!Array.isArray(targetPeriod.extraIncomes)) targetPeriod.extraIncomes = [];
    if (!Array.isArray(targetPeriod.items)) targetPeriod.items = [];

    let incBudAdded = 0;
    let incRealAdded = 0;
    let incCount = 0;
    let expCount = 0;

    const incomeRows = bucketRows.filter((r) => r.kind === "income");
    const expenseRows = bucketRows.filter((r) => r.kind === "expense");

    // Populate incomes into projectedFunds + realFunds cleanly so calcTotals never zeroes them out!
    // Secondary itemized entries (with equal bud/real that aren't primary paycheck summary) also appear in extraIncomes.
    let extraReceivedPut = 0;
    incomeRows.forEach((r, idx) => {
      const budStr = r.budgeted !== "" ? r.budgeted : r.real;
      const budVal = num(budStr);
      const hasExplicitReal = r.real !== "";
      const realVal = r.received !== false
        ? (hasExplicitReal ? num(r.real) : budVal)
        : 0;

      incBudAdded += budVal;
      incRealAdded += realVal;
      incCount++;

      const looksLikeSecondaryExtra = incomeRows.length > 1 &&
        !r.isPayrollSummary &&
        Math.abs(budVal - realVal) < 0.01 &&
        budVal > 0 &&
        !/total\s*proj|actual\s*pay|paycheck|salario|sueldo|n[oó]mina|salary|wages/i.test(String(r.concept || ""));

      if (looksLikeSecondaryExtra) {
        targetPeriod.extraIncomes.push({
          id: `ex_${baseTs}_${idx}`,
          label: r.concept || (lang === "en" ? "Imported income" : "Ingreso importado"),
          amount: budVal.toFixed(2),
          owner: "shared",
          received: r.received !== false
        });
        if (r.received !== false) extraReceivedPut += budVal;
      }
    });

    if (incCount > 0) {
      const curProj = num(targetPeriod.projectedFunds);
      const curReal = num(targetPeriod.realFunds);
      if (targetPeriod.earners.length === 0) {
        targetPeriod.syncPayroll = false;
      }
      targetPeriod.projectedFunds = +(curProj + incBudAdded).toFixed(2);
      targetPeriod.realFunds = +Math.max(0, curReal + incRealAdded - extraReceivedPut).toFixed(2);
    }

    expenseRows.forEach((r, idx) => {
      const impItemId = `i_${baseTs}_${idx}`;
      const cat = mapLegacyCategory(r.category);
      const budFmt = r.budgeted !== "" ? String(num(r.budgeted).toFixed(2)) : "";
      const realFmt = r.real !== "" ? String(num(r.real).toFixed(2)) : "";
      const debtTotFmt = r.debtTotal ? String(num(r.debtTotal).toFixed(2)) : "";
      targetPeriod.items.push({
        id: impItemId,
        pinId: impItemId,
        debtId: impItemId,
        cat,
        name: r.concept || (lang === "en" ? "Imported expense" : "Gasto importado"),
        debtTotal: cat === "debt" ? debtTotFmt : "",
        debtPriorPaid: "",
        debtRemaining: cat === "debt" ? debtTotFmt : "",
        budgeted: budFmt,
        pinBaseBudgeted: budFmt,
        real: realFmt,
        owner: "shared",
        paid: false,
        recurring: false,
        pinFreq: "each",
        pinDay: 1,
        pinDecision: "",
        pinPartialMode: "amount",
        pinPartialVal: "",
        pinPartialOpen: false,
        pinOpen: false,
        purchases: [],
        purchasesOpen: false,
        cardClosed: false
      });
      expCount++;
    });

    return { incCount, expCount };
  };

  if (targetMode === "per_sheet") {
    const activeSheets = sheets.filter((s) => s.selected !== false);
    const createdPeriods = [];
    let totalInc = 0;
    let totalExp = 0;

    activeSheets.forEach((sh, sIdx) => {
      const sheetRows = allRows.filter((r) => r.sheetName === sh.sheetName && (r.kind === "income" || r.kind === "expense"));
      if (sheetRows.length === 0) return;

      const per = createBlankPeriod(
        `p_${nowTs}_${sIdx}`,
        sh.cutDate || getLocalTodayISO(),
        sh.cutTitle || sh.sheetName,
        "",
        ""
      );
      const res = applyRowsToPeriod(per, sheetRows, nowTs + (sIdx * 1000));
      totalInc += res.incCount;
      totalExp += res.expCount;
      createdPeriods.push(per);
    });

    return { mode: "per_sheet", createdPeriods, incAdded: totalInc, expAdded: totalExp };
  }

  // "new" or "active": restrict to rows belonging to selected sheets (when sheets metadata exists)
  const selectedSheetSet = sheets.length > 0
    ? new Set(sheets.filter((s) => s.selected !== false).map((s) => s.sheetName))
    : null;
  const actionableRows = allRows.filter((r) =>
    (r.kind === "income" || r.kind === "expense") &&
    (!selectedSheetSet || selectedSheetSet.has(r.sheetName))
  );
  if (actionableRows.length === 0) {
    return { mode: targetMode, createdPeriods: [], incAdded: 0, expAdded: 0 };
  }

  if (targetMode === "active" && options.activePeriod) {
    const res = applyRowsToPeriod(options.activePeriod, actionableRows, nowTs);
    return { mode: "active", createdPeriods: [], updatedPeriod: options.activePeriod, incAdded: res.incCount, expAdded: res.expCount };
  }

  const targetPeriod = createBlankPeriod(
    `p_${nowTs}`,
    previewState?.cutDate || getLocalTodayISO(),
    previewState?.cutTitle || (lang === "en" ? "Imported Spreadsheet" : "Importado de Excel"),
    "",
    ""
  );
  const res = applyRowsToPeriod(targetPeriod, actionableRows, nowTs);
  return { mode: "new", createdPeriods: [targetPeriod], incAdded: res.incCount, expAdded: res.expCount };
}

/**
 * Evaluates whether to show a non-blocking advisory banner on narrow phone viewports (< 768px)
 * when importing a large spreadsheet (> 3 sheets or > 75 rows).
 */
export function evaluateMobileLargeImportNotice({ viewportWidth, sheetCount, rowCount, lang = "es" }) {
  const vw = Number(viewportWidth);
  const isNarrowViewport = isFinite(vw) && vw > 0 && vw < 768;
  const sheets = Math.max(0, Math.round(Number(sheetCount) || 0));
  const rows = Math.max(0, Math.round(Number(rowCount) || 0));
  const isLargeImport = sheets > 3 || rows > 75;
  const show = isNarrowViewport && isLargeImport;
  const isEn = lang === "en";

  const sheetWord = isEn ? (sheets === 1 ? "sheet" : "sheets") : (sheets === 1 ? "pestaña" : "pestañas");
  const rowWord = isEn ? (rows === 1 ? "row" : "rows") : (rows === 1 ? "fila" : "filas");

  return {
    show,
    isNarrowViewport,
    isLargeImport,
    sheetCount: sheets,
    rowCount: rows,
    title: isEn
      ? "Large spreadsheet detected on a small screen"
      : "Archivo grande detectado en pantalla pequeña",
    message: isEn
      ? `This file contains ${sheets} ${sheetWord} and ${rows} ${rowWord}. To review and verify large audits more comfortably, we recommend using a tablet or computer with a wider screen. You can still continue directly from your phone if you prefer.`
      : `Este archivo contiene ${sheets} ${sheetWord} y ${rows} ${rowWord}. Para revisar y verificar auditorías grandes con mayor comodidad, te recomendamos usar una tablet o computadora por sus vistas más amplias. Si lo prefieres, puedes continuar desde tu teléfono.`
  };
}

/* -------------------------------------------------------------------------- */
/* Browser Application Runtime                                                */
/* -------------------------------------------------------------------------- */

function initApp() {
  /* Fail-safe Splash Screen dismissal aligned to ~2.3s X-style animation */
  function dismissSplash() {
    const sp = document.getElementById("splashScreen");
    if (sp) sp.classList.add("fade-out");
  }
  try {
    const qp = new URLSearchParams(window.location.search);
    if (qp.get("autostart") === "1") {
      dismissSplash();
    } else {
      setTimeout(dismissSplash, 2300);
    }
  } catch (e) {
    setTimeout(dismissSplash, 2300);
  }

  let memStore = null;
  let saveTimer = null;
  let toastTimer = null;
  let pendingDeletePeriodId = null;
  let newPeriodModalRefPeriod = null;

  /* Import Preview State */
  let importPreviewState = {
    filename: "",
    tables: [],
    sheets: [],
    rows: [],
    activeTableId: "all",
    targetMode: "new",
    cutTitle: "",
    cutDate: getLocalTodayISO(),
    mobileNoticeDismissed: false
  };

  function loadState() {
    let loaded = null;
    let hasSavedStorage = false;
    let parsedStored = null;
    try {
      if (window.__NOXFLOW_PRESEED__) {
        const existing = window.localStorage.getItem(STORAGE_KEY);
        if (!existing) {
          loaded = normalizeImportedState(window.__NOXFLOW_PRESEED__) || JSON.parse(JSON.stringify(window.__NOXFLOW_PRESEED__));
          window.localStorage.setItem(STORAGE_KEY, JSON.stringify(loaded));
          hasSavedStorage = true;
          parsedStored = loaded;
        }
      }
      if (!loaded) {
        const raw = window.localStorage.getItem(STORAGE_KEY);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (parsed && Array.isArray(parsed.periods)) {
            loaded = parsed;
            hasSavedStorage = true;
            parsedStored = parsed;
          }
        }
      }
    } catch (e) {}
    if (!loaded) loaded = memStore || defaultData();
    const firstUse = evaluateFirstUseState({ hasSavedStorage, parsedState: parsedStored });
    loaded.onboardingCompleted = firstUse.onboardingCompleted;
    try {
      const quickTheme = window.localStorage.getItem("noxflow_theme");
      if (!loaded.theme && quickTheme) loaded.theme = quickTheme;
    } catch (e) {}
    loaded.theme = normalizeThemeId(loaded.theme);
    if (!Array.isArray(loaded.periods)) loaded.periods = [];
    if (loaded.onboardingCompleted) {
      if (!loaded.defaultCountry) loaded.defaultCountry = "US";
      if (!loaded.defaultCurrency) loaded.defaultCurrency = "USD";
    } else {
      loaded.defaultCountry = loaded.defaultCountry || "";
      loaded.defaultCurrency = loaded.defaultCurrency || "";
    }
    if (loaded.calcRegionClosed === undefined) loaded.calcRegionClosed = true;
    if (!loaded.histViewMode) loaded.histViewMode = "folders";
    if (!loaded.histSortBy) loaded.histSortBy = "date";
    if (!loaded.histSortDir) loaded.histSortDir = "desc";
    if (loaded.histShowDetails === undefined) loaded.histShowDetails = true;
    if (!loaded.collapsedMonths) loaded.collapsedMonths = {};
    if (!loaded.annViewMode) loaded.annViewMode = "summary";
    if (loaded.annYear === undefined) loaded.annYear = "";
    if (!loaded.lastPayFreq) loaded.lastPayFreq = "26";
    if (!Array.isArray(loaded.pinnedMonthly)) loaded.pinnedMonthly = [];
    const validViews = ["home", "budget", "history", "annual", "settings"];
    if (validViews.indexOf(loaded.view) === -1) loaded.view = "home";
    if (!SETTINGS_CATEGORIES.includes(loaded.settingsCategory)) loaded.settingsCategory = null;
    if (!["home", "budget", "history", "annual"].includes(loaded.prevView)) loaded.prevView = "home";
    try {
      const params = new URLSearchParams(window.location.search);
      const r = (params.get("room") || "").trim().toUpperCase();
      if (r) loaded.roomCode = r;
    } catch (e) {}
    loaded.periods = sortPeriodsByDateDesc(loaded.periods);
    let localDeviceId = "";
    try {
      localDeviceId = getOrCreateDeviceId(window.localStorage);
    } catch (e) {
      localDeviceId = getOrCreateDeviceId(null);
    }
    ensureStateSyncMeta(loaded, localDeviceId);
    syncCrossPeriodDebtsAndSavings(loaded.periods, { tombstones: loaded.tombstones });
    return loaded;
  }

  function cloneStateSnapshot(src) {
    try {
      return typeof structuredClone === "function" ? structuredClone(src) : JSON.parse(JSON.stringify(src));
    } catch (_) {
      try {
        return JSON.parse(JSON.stringify(src));
      } catch (__) {
        return null;
      }
    }
  }

  let state = loadState();
  let lastOutboxSnapshot = cloneStateSnapshot(state);
  let onboardingDraft = {
    lang: state.lang === "en" ? "en" : "es",
    country: state.onboardingCompleted ? (state.defaultCountry || "") : "",
    currency: state.onboardingCompleted ? (state.defaultCurrency || "") : ""
  };
  let prevSettingsView = state.view !== "settings" ? state.view : (state.prevView || "home");
  let histSelectMode = false;
  let histSelectedIds = {};
  let histSearchQuery = "";
  let lastRenderedView = "";
  let lastCloudMode = "";
  let cloudPulseTimer = null;
  let lastAddedEarnerId = null;
  let lastAddedItemId = null;
  let lastAddedExtraId = null;
  let lastCreatedPeriodId = null;
  const deletingEarnerIds = {};
  const deletingExtraIds = {};
  const deletingItemIds = {};
  const justExpandedKeys = new Set();
  let speedDialOpen = false;
  let periodPickerOpen = false;
  let fabObserver = null;
  let topbarObserver = null;
  let fabScrollRaf = 0;
  let edgeSwipeState = null;
  let tabSwipeState = null;
  let prevBudgetSubTab = null;
  let prevAnimatedPeriodId = null;
  const lastMetricTexts = {};
  let deferredInstallPrompt = null;
  let isStandaloneApp = Boolean(
    (typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(display-mode: standalone)").matches) ||
    (typeof window !== "undefined" && window.navigator && window.navigator.standalone === true)
  );
  const isIOSDevice = typeof navigator !== "undefined" && /iphone|ipad|ipod/i.test(navigator.userAgent || "");

  function prefersReducedMotion() {
    return typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  }

  function markExpanded(key) {
    if (key && !prefersReducedMotion()) justExpandedKeys.add(key);
  }

  function consumeExpanded(key) {
    if (!key || !justExpandedKeys.has(key)) return false;
    justExpandedKeys.delete(key);
    return true;
  }

  function isAnyModalOpen() {
    return !!document.querySelector(".modal-bg.open");
  }

  function setSpeedDialOpen(nextOpen) {
    speedDialOpen = Boolean(nextOpen);
    const wrap = document.getElementById("speedDialWrap");
    const backdrop = document.getElementById("fabBackdrop");
    const fabBtn = document.getElementById("fabAddBtn");
    const menu = document.getElementById("speedDialMenu");
    if (wrap) wrap.classList.toggle("is-open", speedDialOpen);
    if (backdrop) {
      backdrop.classList.toggle("is-open", speedDialOpen);
      backdrop.setAttribute("aria-hidden", speedDialOpen ? "false" : "true");
    }
    if (fabBtn) fabBtn.setAttribute("aria-expanded", speedDialOpen ? "true" : "false");
    if (menu) menu.setAttribute("aria-hidden", speedDialOpen ? "false" : "true");
  }

  function syncBudgetFabVisibility(explicitEntry) {
    const wrap = document.getElementById("speedDialWrap");
    const fabBtn = document.getElementById("fabAddBtn");
    if (!wrap || !fabBtn) return;

    const activeTab = normalizeBudgetSubTab(state.budgetSubTab);
    const onExpensesTab = activeTab === "expenses";
    const anchor = onExpensesTab
      ? (document.getElementById("fixedAddItemBtn") || document.querySelector('#blocksContainer [data-action="add-item"]'))
      : null;
    let isIntersecting = false;
    let targetTop = 1;
    if (explicitEntry && anchor && explicitEntry.target === anchor) {
      isIntersecting = Boolean(explicitEntry.isIntersecting);
      targetTop = explicitEntry.boundingClientRect ? explicitEntry.boundingClientRect.top : 1;
    } else if (anchor) {
      const rect = anchor.getBoundingClientRect();
      const vh = window.innerHeight || document.documentElement.clientHeight || 800;
      isIntersecting = rect.bottom > 0 && rect.top < vh;
      targetTop = rect.top;
    }

    const shouldShow = (typeof tourForceFab !== "undefined" && tourForceFab) || evaluateFabVisibility({
      view: state.view,
      hasPeriods: Boolean(state.periods && state.periods.length > 0),
      onboardingCompleted: Boolean(state.onboardingCompleted),
      modalOpen: isAnyModalOpen(),
      targetFound: Boolean(anchor),
      isIntersecting,
      targetTop
    });

    wrap.classList.toggle("is-visible", shouldShow);
    wrap.setAttribute("aria-hidden", shouldShow ? "false" : "true");
    fabBtn.setAttribute("tabindex", shouldShow ? "0" : "-1");
    if (!shouldShow && speedDialOpen) {
      setSpeedDialOpen(false);
    }
  }

  function setupBudgetFabObserver() {
    if (fabObserver) {
      fabObserver.disconnect();
      fabObserver = null;
    }
    const anchor = document.getElementById("fixedAddItemBtn") || document.querySelector('#blocksContainer [data-action="add-item"]');
    syncBudgetFabVisibility();
    if (anchor && typeof IntersectionObserver === "function") {
      fabObserver = new IntersectionObserver((entries) => {
        const entry = entries && entries[0];
        if (entry) syncBudgetFabVisibility(entry);
        else syncBudgetFabVisibility();
      }, { threshold: 0 });
      fabObserver.observe(anchor);
    }
  }

  function isSidebarCurrentlyOpen() {
    const sb = document.getElementById("appSidebar");
    if (!sb) return false;
    return resolveSidebarAction({
      action: "sync",
      viewportWidth: window.innerWidth,
      desktopCollapsed: sb.classList.contains("collapsed"),
      mobileOpen: sb.classList.contains("mobile-open")
    }).isSidebarOpen;
  }

  function syncFloatingMenuVisibility(explicitEntry) {
    const floatBtn = document.getElementById("floatingMenuBtn");
    if (!floatBtn) return;

    const topbar = document.getElementById("mainTopbar");
    let topbarIntersecting = true;
    let topbarBottom = 1;
    if (explicitEntry && topbar && explicitEntry.target === topbar) {
      topbarIntersecting = Boolean(explicitEntry.isIntersecting);
      topbarBottom = explicitEntry.boundingClientRect ? explicitEntry.boundingClientRect.bottom : 1;
    } else if (topbar) {
      const rect = topbar.getBoundingClientRect();
      const vh = window.innerHeight || document.documentElement.clientHeight || 800;
      topbarIntersecting = rect.bottom > 0 && rect.top < vh;
      topbarBottom = rect.bottom;
    }

    const shouldShow = evaluateFloatingMenuVisibility({
      onboardingCompleted: Boolean(state.onboardingCompleted),
      modalOpen: isAnyModalOpen(),
      isSidebarOpen: isSidebarCurrentlyOpen(),
      topbarFound: Boolean(topbar),
      topbarIntersecting,
      topbarBottom
    });

    floatBtn.classList.toggle("is-visible", shouldShow);
    floatBtn.setAttribute("aria-hidden", shouldShow ? "false" : "true");
    floatBtn.setAttribute("tabindex", shouldShow ? "0" : "-1");
    syncStickyPeriodBarVisibility(topbarIntersecting, topbarBottom);
  }

  function syncStickyPeriodBarVisibility(topbarIntersecting = true, topbarBottom = 1) {
    const bar = document.getElementById("stickyPeriodBar");
    if (!bar) return;
    const hasPeriods = Boolean(state.periods && state.periods.length > 0);
    const shouldShow = Boolean(
      state.onboardingCompleted &&
      !isAnyModalOpen() &&
      state.view === "budget" &&
      hasPeriods &&
      !topbarIntersecting &&
      topbarBottom <= 0
    );
    bar.classList.toggle("is-visible", shouldShow);
    bar.classList.toggle("sidebar-open", isSidebarCurrentlyOpen());
    bar.setAttribute("aria-hidden", shouldShow ? "false" : "true");
  }

  function setMetricTextWithPulse(el, nextText, key) {
    if (!el) return;
    const prev = lastMetricTexts[key];
    el.textContent = nextText;
    lastMetricTexts[key] = nextText;
    if (prev !== undefined && prev !== nextText && !prefersReducedMotion()) {
      el.classList.remove("anim-metric-pulse");
      void el.offsetWidth;
      el.classList.add("anim-metric-pulse");
    }
  }

  function triggerInsightsChartAnim() {
    if (prefersReducedMotion()) return;
    const svgEl = document.getElementById("resultsDonutSvg");
    if (svgEl) {
      svgEl.classList.remove("anim-donut-enter");
      void svgEl.offsetWidth;
      svgEl.classList.add("anim-donut-enter");
    }
    document.querySelectorAll("#resultsCatBars .prog-fill").forEach((barEl) => {
      barEl.classList.remove("anim-bar-grow");
      void barEl.offsetWidth;
      barEl.classList.add("anim-bar-grow");
    });
  }

  function syncBudgetSubTabIndicator() {
    const bar = document.getElementById("budgetSubTabBar");
    const ind = document.getElementById("budgetSubTabIndicator");
    if (!bar || !ind) return;
    const activeBtn = bar.querySelector(".budget-subtab-btn.is-active");
    if (!activeBtn || activeBtn.offsetWidth <= 0) {
      bar.classList.remove("has-indicator");
      return;
    }
    ind.style.width = `${activeBtn.offsetWidth}px`;
    ind.style.transform = `translateX(${activeBtn.offsetLeft}px)`;
    bar.classList.add("has-indicator");
  }

  function syncStickyPeriodBar(p, tot) {
    if (!p || !tot) return;
    const isEn = state.lang === "en";
    const nameEl = document.getElementById("stickyPeriodName");
    if (nameEl) {
      const rawTitle = (p.title || "").trim();
      const natDate = formatNaturalDate(p.date, "short", state.lang);
      nameEl.textContent = rawTitle ? `${rawTitle} · ${natDate}` : `${isEn ? "Untitled Budget" : "Presupuesto Sin Título"} · ${natDate}`;
    }
    setMetricTextWithPulse(document.getElementById("stickyActFundsVal"), fmtMoney(tot.totalRealFunds, p), "stickyFunds");
    setMetricTextWithPulse(document.getElementById("stickyActSpendVal"), fmtMoney(tot.realSpent, p), "stickySpend");
    const freeEl = document.getElementById("stickyFreeBalVal");
    if (freeEl) {
      const freeVal = Number(tot.freeBalance) || 0;
      setMetricTextWithPulse(freeEl, `${freeVal < 0 ? "-" : ""}${fmtMoney(Math.abs(freeVal), p)}`, "stickyFree");
      freeEl.classList.toggle("is-green", freeVal >= 0);
      freeEl.classList.toggle("is-red", freeVal < 0);
    }
  }

  function syncBudgetSubTabsUi(animate = false) {
    const active = normalizeBudgetSubTab(state.budgetSubTab);
    const prevTab = prevBudgetSubTab;
    state.budgetSubTab = active;
    prevBudgetSubTab = active;

    const btnMap = {
      overview: "budgetSubTabOverview",
      expenses: "budgetSubTabExpenses",
      insights: "budgetSubTabInsights"
    };
    const panelMap = {
      overview: "budgetPanelOverview",
      expenses: "budgetPanelExpenses",
      insights: "budgetPanelInsights"
    };

    const prevIdx = prevTab ? BUDGET_SUB_TABS.indexOf(prevTab) : -1;
    const nextIdx = BUDGET_SUB_TABS.indexOf(active);
    const slideCls = nextIdx >= prevIdx ? "anim-tab-enter-next" : "anim-tab-enter-prev";

    Object.keys(btnMap).forEach((key) => {
      const isAct = key === active;
      const btn = document.getElementById(btnMap[key]);
      if (btn) {
        btn.classList.toggle("is-active", isAct);
        btn.setAttribute("aria-selected", isAct ? "true" : "false");
      }
      const panel = document.getElementById(panelMap[key]);
      if (panel) {
        panel.classList.toggle("hidden", !isAct);
        panel.classList.remove("anim-tab-enter-next", "anim-tab-enter-prev");
        if (isAct && animate && prevTab && prevTab !== active && !prefersReducedMotion()) {
          void panel.offsetWidth;
          panel.classList.add(slideCls);
        }
      }
    });

    const raf = typeof window !== "undefined" && window.requestAnimationFrame
      ? window.requestAnimationFrame.bind(window)
      : (fn) => setTimeout(fn, 16);
    raf(() => { syncBudgetSubTabIndicator(); });

    if (animate && prevTab !== active && active === "insights") {
      raf(() => { triggerInsightsChartAnim(); });
    }
  }

  function setupTopbarObserver() {
    if (topbarObserver) {
      topbarObserver.disconnect();
      topbarObserver = null;
    }
    const topbar = document.getElementById("mainTopbar");
    syncFloatingMenuVisibility();
    if (topbar && typeof IntersectionObserver === "function") {
      topbarObserver = new IntersectionObserver((entries) => {
        const entry = entries && entries[0];
        if (entry) syncFloatingMenuVisibility(entry);
        else syncFloatingMenuVisibility();
      }, { threshold: 0 });
      topbarObserver.observe(topbar);
    }
  }

  function tr(k) {
    return trKey(k, state.lang);
  }

  function fmtMoney(val, p) {
    return money(val, p, state.defaultCurrency);
  }

  function fmtBaseMoney(val) {
    return baseMoney(val, state.defaultCurrency);
  }

  function showToast(msg) {
    const tb = document.getElementById("toastBar");
    if (!tb) return;
    tb.textContent = msg;
    tb.classList.remove("hidden");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { tb.classList.add("hidden"); }, 2800);
  }

  function syncPwaInstallUi() {
    const pwa = evaluatePwaInstallState({
      hasDeferredPrompt: Boolean(deferredInstallPrompt),
      isStandalone: isStandaloneApp,
      isIOS: isIOSDevice
    });
    const navInstallBtn = document.querySelector('#appSidebar [data-action="open-install"]');
    if (navInstallBtn) navInstallBtn.classList.toggle("hidden", !pwa.showSidebarBtn);

    const directWrap = document.getElementById("installDirectWrap");
    if (directWrap) directWrap.classList.toggle("hidden", !pwa.canPromptDirect);

    const installNowBtn = document.getElementById("btnPwaInstallNow");
    if (installNowBtn) installNowBtn.textContent = tr("installNowBtn");

    const installedNote = document.getElementById("installInstalledNote");
    if (installedNote) {
      installedNote.textContent = tr("installAlreadyTxt");
      installedNote.classList.toggle("hidden", !pwa.isInstalled);
    }
  }

  function syncConnectivityUi() {
    const isOnline = typeof navigator !== "undefined" ? navigator.onLine !== false : true;
    const conn = evaluateConnectivityState({ online: isOnline, lang: state.lang });
    const pill = document.getElementById("offlineStatusPill");
    const pillTxt = document.getElementById("offlineStatusTxt");
    if (pillTxt && conn.label) pillTxt.textContent = conn.label;
    if (pill) pill.classList.toggle("hidden", !conn.isOffline);
  }

  function registerServiceWorker() {
    if (typeof window === "undefined" || typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
    const doRegister = () => {
      try {
        navigator.serviceWorker.register("./sw.js", { scope: "./" }).catch(() => {});
      } catch (_) {}
    };
    if (document.readyState === "complete") doRegister();
    else window.addEventListener("load", doRegister, { once: true });
  }

  let cloudSyncInfo = {
    configured: false,
    signedIn: false,
    userEmail: "",
    userId: "",
    online: typeof navigator === "undefined" || navigator.onLine !== false,
    syncing: false,
    pendingCount: 0,
    lastError: "",
    lastSyncedAt: null
  };
  let awaitingFirstLinkChoice = false;
  let syncFeedbackText = "";
  let syncFeedbackIsError = false;
  let syncOtpSent = false;
  let lastPostMergeHookPayload = null;
  let autoSnapshotQueue = Promise.resolve();
  let autoSnapshotList = [];
  let autoSnapshotCounter = 0;
  let pendingRestoreSnapId = "";

  function queueAutoSnapshotTask(taskFn) {
    autoSnapshotQueue = autoSnapshotQueue
      .then(() => taskFn())
      .catch(() => null);
    return autoSnapshotQueue;
  }

  function formatSnapshotReason(reason, isEn) {
    switch (reason) {
      case "manual":
        return isEn ? "Manual backup" : "Respaldo manual";
      case "auto_sync":
        return isEn ? "Auto (sync)" : "Auto (sincronización)";
      case "before_restore":
        return isEn ? "Before restore" : "Antes de restaurar";
      case "before_cloud_replace":
        return isEn ? "Before cloud replace" : "Antes de usar nube";
      default:
        return isEn ? "Auto (local)" : "Auto (local)";
    }
  }

  function renderAutoSnapshotsPanel() {
    const isEn = state.lang === "en";
    setTxt("syncSnapTitle", isEn ? "Automatic local backups" : "Respaldos locales automáticos");
    const btnCreate = document.getElementById("btnSyncSnapCreate");
    if (btnCreate) {
      btnCreate.textContent = isEn ? "Back up now" : "Crear respaldo";
    }
    const remaining = Math.max(0, AUTO_SNAPSHOT_THRESHOLD - autoSnapshotCounter);
    const metaText = isEn
      ? `${autoSnapshotList.length}/${AUTO_SNAPSHOT_MAX_KEEP} saved · Next auto backup in ${remaining} change(s)`
      : `${autoSnapshotList.length}/${AUTO_SNAPSHOT_MAX_KEEP} guardados · Próximo respaldo en ${remaining} cambio(s)`;
    setTxt("syncSnapMeta", metaText);

    const listEl = document.getElementById("syncSnapshotsList");
    if (!listEl) return;
    while (listEl.firstChild) listEl.removeChild(listEl.firstChild);

    if (autoSnapshotList.length === 0) {
      const empty = document.createElement("div");
      empty.className = "sync-snap-empty";
      empty.textContent = isEn
        ? `No local backups yet. One is saved automatically every ${AUTO_SNAPSHOT_THRESHOLD} real changes (up to ${AUTO_SNAPSHOT_MAX_KEEP}).`
        : `Aún no hay respaldos. Se crea uno automáticamente cada ${AUTO_SNAPSHOT_THRESHOLD} cambios reales (hasta ${AUTO_SNAPSHOT_MAX_KEEP}).`;
      listEl.appendChild(empty);
      return;
    }

    autoSnapshotList.forEach((entry) => {
      const row = document.createElement("div");
      row.className = "sync-snap-row";
      row.setAttribute("data-snap-id", entry.id);

      const info = document.createElement("div");
      info.className = "sync-snap-info";

      const dt = document.createElement("div");
      dt.className = "sync-snap-date";
      dt.textContent = new Date(entry.savedAt).toLocaleString(isEn ? "en-US" : "es-MX", {
        month: "short",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit"
      });

      const sub = document.createElement("div");
      sub.className = "sync-snap-sub";
      const reasonLbl = formatSnapshotReason(entry.reason, isEn);
      const countLbl = isEn
        ? `${entry.periodCount || 0} period(s) · ${entry.itemCount || 0} item(s)`
        : `${entry.periodCount || 0} periodo(s) · ${entry.itemCount || 0} concepto(s)`;
      sub.textContent = `${reasonLbl} · ${countLbl}`;

      info.appendChild(dt);
      info.appendChild(sub);

      const actions = document.createElement("div");
      actions.className = "sync-snap-actions";

      if (pendingRestoreSnapId === entry.id) {
        const confirmBtn = document.createElement("button");
        confirmBtn.type = "button";
        confirmBtn.className = "btn-secondary sync-snap-btn is-danger";
        confirmBtn.setAttribute("data-action", "sync-snap-confirm-restore");
        confirmBtn.setAttribute("data-snap-id", entry.id);
        confirmBtn.setAttribute("aria-label", isEn ? "Confirm restore backup" : "Confirmar restauración");
        confirmBtn.textContent = isEn ? "Confirm" : "Confirmar";

        const cancelBtn = document.createElement("button");
        cancelBtn.type = "button";
        cancelBtn.className = "btn-secondary sync-snap-btn";
        cancelBtn.setAttribute("data-action", "sync-snap-cancel-restore");
        cancelBtn.setAttribute("aria-label", isEn ? "Cancel restore" : "Cancelar restauración");
        cancelBtn.textContent = isEn ? "Cancel" : "Cancelar";

        actions.appendChild(confirmBtn);
        actions.appendChild(cancelBtn);
      } else {
        const restoreBtn = document.createElement("button");
        restoreBtn.type = "button";
        restoreBtn.className = "btn-secondary sync-snap-btn";
        restoreBtn.setAttribute("data-action", "sync-snap-arm-restore");
        restoreBtn.setAttribute("data-snap-id", entry.id);
        restoreBtn.setAttribute("aria-label", isEn ? `Restore backup from ${dt.textContent}` : `Restaurar respaldo del ${dt.textContent}`);
        restoreBtn.textContent = isEn ? "Restore" : "Restaurar";
        actions.appendChild(restoreBtn);
      }

      row.appendChild(info);
      row.appendChild(actions);
      listEl.appendChild(row);
    });
  }

  async function refreshAutoSnapshotsUi() {
    try {
      const [list, count] = await Promise.all([
        idbListAutoSnapshots(DEFAULT_BUDGET_ID),
        idbGetAutoSnapshotCounter(DEFAULT_BUDGET_ID)
      ]);
      autoSnapshotList = Array.isArray(list) ? list : [];
      autoSnapshotCounter = Math.max(0, Number(count) || 0);
      const modal = document.getElementById("cloudSyncModal");
      if (modal && modal.classList.contains("open")) {
        renderAutoSnapshotsPanel();
      }
    } catch (_) {}
  }

  function applyRestoredSnapshotState(restored) {
    if (!restored || typeof restored !== "object") return false;
    const prevLang = state.lang;
    const prevTheme = state.theme;
    const prevDevice = state.deviceId;
    const cloned = cloneStateSnapshot(restored);
    if (!cloned) return false;
    state = cloned;
    state.lang = prevLang;
    state.theme = prevTheme;
    if (prevDevice) state.deviceId = prevDevice;
    ensureStateSyncMeta(state, state.deviceId || "local");
    syncPeriodsOrder();
    syncCrossPeriodDebtsAndSavings(state.periods, { tombstones: state.tombstones });
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
      window.localStorage.setItem("noxflow_theme", normalizeThemeId(state.theme));
    } catch (_) {}
    lastOutboxSnapshot = cloneStateSnapshot(state);
    mirrorStateToIndexedDb(state, { deviceId: state.deviceId }).catch(() => {});
    renderAll();
    return true;
  }

  const TOUR_SEEN_KEY = "noxbudget_tour_seen";
  const CLOUD_HINT_DISMISSED_KEY = "noxbudget_cloud_hint_dismissed";
  let cloudAuthChecked = false;
  let autoTourTimer = null;
  let cloudCoachTimer = null;

  function hasSeenTour() {
    try {
      return window.localStorage.getItem(TOUR_SEEN_KEY) === "true";
    } catch (_) {
      return false;
    }
  }

  function markTourSeen() {
    try {
      window.localStorage.setItem(TOUR_SEEN_KEY, "true");
    } catch (_) {}
  }

  function isCloudHintDismissed() {
    try {
      return window.localStorage.getItem(CLOUD_HINT_DISMISSED_KEY) === "true";
    } catch (_) {
      return false;
    }
  }

  function hideCloudCoachmark() {
    clearTimeout(cloudCoachTimer);
    cloudCoachTimer = null;
    const el = document.getElementById("cloudCoachmark");
    if (el) el.classList.add("hidden");
  }

  function dismissCloudHint() {
    try {
      window.localStorage.setItem(CLOUD_HINT_DISMISSED_KEY, "true");
    } catch (_) {}
    hideCloudCoachmark();
  }

  function positionCloudCoachmark() {
    const coach = document.getElementById("cloudCoachmark");
    const btn = document.getElementById("cloudStatusBtn");
    const arrow = document.getElementById("cloudCoachArrow");
    if (!coach || !btn) return false;
    const rect = btn.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0 || rect.bottom < 0 || rect.top > window.innerHeight) {
      coach.classList.add("hidden");
      return false;
    }
    const vw = window.innerWidth;
    const coachW = Math.min(296, vw - 24);
    const rightMargin = Math.max(12, Math.min(vw - coachW - 12, vw - rect.right - 2));
    const topPos = Math.max(12, Math.round(rect.bottom + 12));
    coach.style.top = `${topPos}px`;
    coach.style.right = `${Math.round(rightMargin)}px`;
    if (arrow) {
      const btnCenterFromRight = vw - (rect.left + rect.width / 2);
      const arrowRight = Math.max(14, Math.min(coachW - 26, Math.round(btnCenterFromRight - rightMargin - 6)));
      arrow.style.right = `${arrowRight}px`;
    }
    return true;
  }

  function renderCloudCoachmarkCopy() {
    const isEn = state.lang === "en";
    setTxt("cloudCoachTitle", isEn ? "Back up to the cloud" : "Respalda en la nube");
    setTxt("cloudCoachDesc", isEn
      ? "Tap here anytime to sign up or sign in, back up your budgets in the cloud, and use NoxBudget across devices."
      : "Desde aquí puedes registrarte o iniciar sesión cuando quieras para respaldar tus datos en la nube y usar NoxBudget en varios dispositivos.");
    setTxt("cloudCoachGotItBtn", isEn ? "Got it" : "Entendido");
    const closeBtn = document.querySelector("#cloudCoachmark .cloud-coach-close");
    if (closeBtn) closeBtn.setAttribute("aria-label", isEn ? "Close tip" : "Cerrar aviso");
  }

  function maybeShowCloudCoachmark() {
    const coach = document.getElementById("cloudCoachmark");
    if (!coach) return;
    if (!cloudAuthChecked || !state.onboardingCompleted || tourActive || isCloudHintDismissed() || syncAdapter.isSignedIn() || isAnyModalOpen() || (window.innerWidth <= 960 && isSidebarCurrentlyOpen())) {
      coach.classList.add("hidden");
      return;
    }
    renderCloudCoachmarkCopy();
    if (positionCloudCoachmark()) {
      coach.classList.remove("hidden");
    }
  }

  function scheduleCloudCoachmark(delayMs = 300) {
    clearTimeout(cloudCoachTimer);
    cloudCoachTimer = setTimeout(() => {
      maybeShowCloudCoachmark();
    }, delayMs);
  }

  const syncAdapter = createSyncAdapter({
    onStatusChange: (info) => {
      cloudSyncInfo = { ...cloudSyncInfo, ...info };
      const resolved = resolveSyncStatus({ ...cloudSyncInfo, lang: state.lang });
      setCloudStatus(resolved.cssClass, resolved.label, resolved.mode === "synced");
      if (cloudSyncInfo.signedIn) {
        hideCloudCoachmark();
      }
      const modal = document.getElementById("cloudSyncModal");
      if (modal && modal.classList.contains("open")) {
        renderCloudSyncModal();
      }
    },
    onPostMerge: (payload) => {
      // Stage 3.5: count only remoteApplied changes so local saves already counted in save() are never double-counted.
      lastPostMergeHookPayload = payload;
      const remoteCount = Number(payload && payload.remoteApplied) || 0;
      if (remoteCount > 0 && payload && payload.mergedState && payload.source !== "use_cloud") {
        queueAutoSnapshotTask(async () => {
          await idbRecordAutoSnapshotProgress(remoteCount, payload.mergedState, {
            budgetId: payload.budgetId || DEFAULT_BUDGET_ID,
            reason: "auto_sync",
            threshold: AUTO_SNAPSHOT_THRESHOLD,
            maxKeep: AUTO_SNAPSHOT_MAX_KEEP
          });
          await refreshAutoSnapshotsUi();
        });
      }
    }
  });

  function setSyncFeedback(msg, isError = false) {
    syncFeedbackText = String(msg || "");
    syncFeedbackIsError = Boolean(isError);
    const el = document.getElementById("syncFeedbackMsg");
    if (!el) return;
    if (!syncFeedbackText) {
      el.textContent = "";
      el.classList.add("hidden");
      return;
    }
    el.textContent = syncFeedbackText;
    el.style.color = syncFeedbackIsError ? "var(--red)" : "var(--text-muted)";
    el.classList.remove("hidden");
  }

  function applyMergedStateFromCloud(nextState) {
    if (!nextState || typeof nextState !== "object") return;
    const prevLang = state.lang;
    const prevTheme = state.theme;
    const prevDevice = state.deviceId;
    state = nextState;
    state.lang = prevLang;
    state.theme = prevTheme;
    if (prevDevice) state.deviceId = prevDevice;
    syncPeriodsOrder();
    syncCrossPeriodDebtsAndSavings(state.periods, { tombstones: state.tombstones });
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
      window.localStorage.setItem("noxflow_theme", normalizeThemeId(state.theme));
    } catch (_) {}
    lastOutboxSnapshot = cloneStateSnapshot(state);
    mirrorStateToIndexedDb(state, { deviceId: state.deviceId }).catch(() => {});
    renderAll();
  }

  function renderCloudSyncModal() {
    const isEn = state.lang === "en";
    const resolved = resolveSyncStatus({ ...cloudSyncInfo, lang: state.lang });
    setTxt("syncModTitle", isEn ? "Cloud Sync" : "Sincronización en la Nube");
    setTxt("syncStatusBadge", resolved.label);

    const btnNow = document.getElementById("btnSyncNow");
    if (btnNow) {
      btnNow.textContent = isEn ? "Sync now" : "Sincronizar ahora";
      btnNow.disabled = !cloudSyncInfo.configured || !cloudSyncInfo.signedIn || cloudSyncInfo.syncing || !cloudSyncInfo.online || awaitingFirstLinkChoice;
    }

    const metaEl = document.getElementById("syncStatusMeta");
    if (metaEl) {
      if (!cloudSyncInfo.configured || !cloudSyncInfo.signedIn) {
        metaEl.textContent = isEn
          ? "Your data stays saved locally on this device."
          : "Tus datos se guardan localmente en este dispositivo.";
      } else if (cloudSyncInfo.lastSyncedAt) {
        const dtStr = new Date(cloudSyncInfo.lastSyncedAt).toLocaleString(isEn ? "en-US" : "es-MX", {
          month: "short", day: "numeric", hour: "2-digit", minute: "2-digit"
        });
        metaEl.textContent = isEn
          ? `Last sync: ${dtStr} · Pending: ${cloudSyncInfo.pendingCount}`
          : `Última sync: ${dtStr} · Pendientes: ${cloudSyncInfo.pendingCount}`;
      } else {
        metaEl.textContent = isEn
          ? `Pending local changes: ${cloudSyncInfo.pendingCount}`
          : `Cambios locales pendientes: ${cloudSyncInfo.pendingCount}`;
      }
    }

    const unconfPanel = document.getElementById("syncUnconfiguredPanel");
    const authPanel = document.getElementById("syncAuthPanel");
    const linkPanel = document.getElementById("syncFirstLinkPanel");
    const acctPanel = document.getElementById("syncAccountPanel");
    const otpRow = document.getElementById("syncOtpRow");

    if (unconfPanel) unconfPanel.classList.toggle("hidden", cloudSyncInfo.configured);
    if (authPanel) authPanel.classList.toggle("hidden", !cloudSyncInfo.configured || cloudSyncInfo.signedIn);
    if (linkPanel) linkPanel.classList.toggle("hidden", !(cloudSyncInfo.configured && cloudSyncInfo.signedIn && awaitingFirstLinkChoice));
    if (acctPanel) acctPanel.classList.toggle("hidden", !(cloudSyncInfo.configured && cloudSyncInfo.signedIn));
    if (otpRow) otpRow.classList.toggle("hidden", !syncOtpSent);

    setTxt("syncUnconfiguredTxt", isEn
      ? "Cloud sync is not configured in this environment yet. You can keep using NoxBudget 100% locally with no limits."
      : "La sincronización en la nube aún no está configurada en este entorno. Puedes seguir usando NoxBudget 100% en modo solo local sin límites.");
    setTxt("syncAuthTitle", isEn ? "Connect account (optional)" : "Conectar cuenta (opcional)");
    setTxt("btnSyncSignIn", isEn ? "Sign in" : "Entrar");
    setTxt("btnSyncSignUp", isEn ? "Create account" : "Crear cuenta");
    setTxt("btnSyncSendOtp", isEn ? "Send magic link / email code" : "Enviar enlace mágico / código por correo");
    setTxt("btnSyncVerifyOtp", isEn ? "Verify" : "Verificar");
    setTxt("syncFirstLinkTitle", isEn ? "Existing cloud data found" : "Ya existen datos en la nube");
    setTxt("syncFirstLinkDesc", isEn
      ? "Choose how to link this device before syncing:"
      : "Elige cómo vincular este dispositivo antes de sincronizar:");
    setTxt("btnSyncLinkMerge", isEn ? "Merge both (recommended)" : "Combinar ambos (recomendado)");
    setTxt("btnSyncLinkCloud", isEn ? "Use cloud data" : "Usar datos de la nube");
    setTxt("btnSyncLinkExport", isEn ? "Export local JSON first" : "Exportar JSON local primero");
    setTxt("syncAccountLbl", isEn ? "Connected account" : "Cuenta conectada");
    setTxt("btnSyncSignOut", isEn ? "Sign out" : "Cerrar sesión");
    setTxt("syncUserEmail", cloudSyncInfo.userEmail || "");
    renderAutoSnapshotsPanel();
    setSyncFeedback(syncFeedbackText, syncFeedbackIsError);
  }

  async function runCloudSyncNow(showFeedback = false) {
    if (!syncAdapter.isConfigured() || !syncAdapter.isSignedIn()) return;
    if (awaitingFirstLinkChoice) return;
    const isEn = state.lang === "en";
    save(true);
    const res = await syncAdapter.syncNow({ localState: state, budgetId: DEFAULT_BUDGET_ID });
    if (res && res.ok) {
      if (res.changed && res.nextState) {
        applyMergedStateFromCloud(res.nextState);
      }
      if (showFeedback) {
        setSyncFeedback(
          isEn
            ? `Synced (↑${res.pushed} · ↓${res.pulled})`
            : `Sincronizado (↑${res.pushed} · ↓${res.pulled})`,
          false
        );
      }
    } else if (showFeedback && res && res.reason === "offline") {
      setSyncFeedback(isEn ? "Offline — changes queued locally." : "Sin conexión — cambios guardados en cola.", false);
    } else if (showFeedback && res && res.error) {
      setSyncFeedback(res.error, true);
    }
  }

  async function handlePostAuthLinkCheck() {
    const isEn = state.lang === "en";
    const alreadyLinked = await syncAdapter.isDeviceLinkedToCurrentUser(DEFAULT_BUDGET_ID);
    if (alreadyLinked) {
      awaitingFirstLinkChoice = false;
      renderCloudSyncModal();
      await runCloudSyncNow(true);
      return;
    }
    const inspect = await syncAdapter.inspectRemoteBudgetState({ budgetId: DEFAULT_BUDGET_ID });
    if (!inspect.ok) {
      setSyncFeedback(isEn ? "Could not check cloud state. Retry when online." : "No se pudo verificar la nube. Reintenta con conexión.", true);
      renderCloudSyncModal();
      return;
    }
    if (!inspect.hasRemoteData) {
      awaitingFirstLinkChoice = false;
      setSyncFeedback(isEn ? "Empty cloud detected — uploading local data..." : "Nube vacía — subiendo tus datos locales...", false);
      renderCloudSyncModal();
      const up = await syncAdapter.executeInitialLink("upload_local", { localState: state, budgetId: DEFAULT_BUDGET_ID });
      if (up.ok) {
        setSyncFeedback(isEn ? "Local budget uploaded and synced." : "Presupuesto local subido y sincronizado.", false);
      } else {
        setSyncFeedback(up.error || (isEn ? "Upload failed" : "Error al subir datos"), true);
      }
      renderCloudSyncModal();
      return;
    }
    awaitingFirstLinkChoice = true;
    setSyncFeedback("", false);
    renderCloudSyncModal();
  }

  function setCloudStatus(mode, customTxt, forcePulse = false) {
    const btn = document.getElementById("cloudStatusBtn");
    if (!btn) return;
    const dot = document.getElementById("cloudStatusDot");
    const isOffline = typeof navigator !== "undefined" && navigator.onLine === false;
    const conn = evaluateConnectivityState({ online: !isOffline, lang: state.lang });
    const resolved = syncAdapter.isConfigured() && syncAdapter.isSignedIn()
      ? resolveSyncStatus({ ...cloudSyncInfo, online: !isOffline, lang: state.lang })
      : null;

    let effectiveMode = mode || "saved";
    let nextText = customTxt;
    if (resolved) {
      effectiveMode = resolved.cssClass;
      if (!nextText) nextText = resolved.label;
    } else if (!nextText) {
      if (mode === "syncing") nextText = tr("saving");
      else if (mode === "warn") nextText = tr("localSaved");
      else nextText = conn.isOffline ? conn.cloudTitle : (state.lang === "en" ? "Local only" : "Solo local");
    }

    if (dot) {
      dot.classList.toggle("hidden", !resolved);
    }

    const prevMode = lastCloudMode;
    if (prevMode !== effectiveMode) {
      btn.classList.remove("saved", "pending", "syncing", "warn");
      btn.classList.add(effectiveMode);
      lastCloudMode = effectiveMode;
    }
    if (btn.title !== nextText) {
      btn.title = nextText;
    }
    if (btn.getAttribute("aria-label") !== nextText) {
      btn.setAttribute("aria-label", nextText);
    }
    if ((forcePulse || (effectiveMode === "saved" && prevMode === "syncing")) && !prefersReducedMotion()) {
      clearTimeout(cloudPulseTimer);
      btn.classList.remove("is-updated");
      const raf = typeof window !== "undefined" && window.requestAnimationFrame
        ? window.requestAnimationFrame.bind(window)
        : (fn) => setTimeout(fn, 16);
      raf(() => {
        btn.classList.add("is-updated");
        cloudPulseTimer = setTimeout(() => { btn.classList.remove("is-updated"); }, 260);
      });
    }
  }

  function save(immediate) {
    memStore = state;
    setCloudStatus("syncing");
    clearTimeout(saveTimer);
    saveTimer = null;
    const commit = () => {
      saveTimer = null;
      try {
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
        window.localStorage.setItem("noxflow_theme", normalizeThemeId(state.theme));
        setCloudStatus("saved");
        const nextSnap = cloneStateSnapshot(state);
        if (lastOutboxSnapshot && nextSnap) {
          const ops = diffStatesToOutboxOps(lastOutboxSnapshot, nextSnap, {
            budgetId: DEFAULT_BUDGET_ID,
            deviceId: state.deviceId || "local"
          });
          if (ops.length > 0) {
            idbEnqueueOutboxOps(ops, { budgetId: DEFAULT_BUDGET_ID })
              .then(() => syncAdapter.emitStatus(DEFAULT_BUDGET_ID))
              .catch(() => {});
            queueAutoSnapshotTask(async () => {
              await idbRecordAutoSnapshotProgress(ops.length, nextSnap, {
                budgetId: DEFAULT_BUDGET_ID,
                reason: "auto_local",
                threshold: AUTO_SNAPSHOT_THRESHOLD,
                maxKeep: AUTO_SNAPSHOT_MAX_KEEP
              });
              await refreshAutoSnapshotsUi();
            });
          }
        }
        if (nextSnap) lastOutboxSnapshot = nextSnap;
        mirrorStateToIndexedDb(state, { deviceId: state.deviceId }).catch(() => {});
      } catch (e) {
        setCloudStatus("warn");
      }
    };
    if (immediate) commit();
    else saveTimer = setTimeout(commit, 220);
  }

  function syncPeriodsOrder() {
    if (!Array.isArray(state.periods)) {
      state.periods = [];
      return;
    }
    state.periods = sortPeriodsByDateDesc(state.periods);
  }

  function setPeriodPickerOpen(nextOpen) {
    periodPickerOpen = Boolean(nextOpen);
    if (periodPickerOpen && typeof closeNoxSelectMenu === "function") {
      closeNoxSelectMenu();
    }
    const wrap = document.getElementById("periodSelectWrap");
    const btn = document.getElementById("periodSelectBtn");
    const menu = document.getElementById("periodSelectMenu");
    if (wrap) wrap.classList.toggle("is-open", periodPickerOpen);
    if (btn) btn.setAttribute("aria-expanded", periodPickerOpen ? "true" : "false");
    if (menu) menu.setAttribute("aria-hidden", periodPickerOpen ? "false" : "true");
  }

  function syncPeriodPickerDisplay(p) {
    if (!p) return;
    const isEn = state.lang === "en";
    const untitled = isEn ? "Untitled Budget" : "Presupuesto Sin Título";
    const natDate = formatNaturalDate(p.date, "short", state.lang);
    const rawTitle = (p.title || "").trim();
    const titleStr = rawTitle || untitled;
    const dateEl = document.getElementById("periodSelectDate");
    const textEl = document.getElementById("periodSelectText");
    if (dateEl) dateEl.textContent = natDate;
    if (textEl) {
      textEl.textContent = titleStr;
      textEl.classList.toggle("is-untitled", !rawTitle);
    }
    const activeOptTitle = document.querySelector(`#periodSelectMenu [data-id="${p.id}"] .period-picker-opt-title`);
    if (activeOptTitle) {
      activeOptTitle.textContent = titleStr;
    }
  }

  function activePeriod() {
    if (!state.periods || state.periods.length === 0) return null;
    let found = state.periods.find((p) => p.id === state.activeId);
    if (!found) {
      found = state.periods[0];
      state.activeId = found.id;
    }
    return found;
  }

  /* Populate Full World Country & Currency Dropdowns */
  function buildCountryOptionsHtml(includeInheritOption, placeholderLabel = "") {
    const isEn = state.lang === "en";
    let html = "";
    if (placeholderLabel) {
      html += `<option value="">${esc(placeholderLabel)}</option>`;
    } else if (includeInheritOption) {
      const defC = getCountryName(state.defaultCountry || "US", state.lang);
      html += `<option value="">${isEn ? `Use Default (${defC})` : `Usar Predeterminado (${defC})`}</option>`;
    }
    html += `<optgroup label="${isEn ? "Frequent Countries" : "Países Frecuentes"}">`;
    PINNED_COUNTRIES.forEach((c) => {
      html += `<option value="${c.code}">${esc(isEn ? c.en : c.es)}</option>`;
    });
    html += `</optgroup>`;

    const sortedAll = ALL_WORLD_COUNTRIES.slice().sort((a, b) => {
      const na = isEn ? a[2] : a[1];
      const nb = isEn ? b[2] : b[1];
      return na.localeCompare(nb);
    });
    html += `<optgroup label="${isEn ? "All Countries (A–Z)" : "Todos los Países (A–Z)"}">`;
    sortedAll.forEach((c) => {
      html += `<option value="${c[0]}">${esc(isEn ? c[2] : c[1])}</option>`;
    });
    html += `<option value="INTL">${isEn ? "International / Custom Rule" : "Internacional / Regla Personalizada"}</option>`;
    html += `</optgroup>`;
    return html;
  }

  function buildCurrencyOptionsHtml(includeInheritOption, placeholderLabel = "") {
    const isEn = state.lang === "en";
    let html = "";
    if (placeholderLabel) {
      html += `<option value="">${esc(placeholderLabel)}</option>`;
    } else if (includeInheritOption) {
      const defCurr = state.defaultCurrency || "USD";
      html += `<option value="">${isEn ? `Use Default (${defCurr})` : `Usar Predeterminada (${defCurr})`}</option>`;
    }
    Object.keys(CURRENCIES).forEach((k) => {
      const c = CURRENCIES[k];
      html += `<option value="${k}">${esc(isEn ? c.nameEn : c.nameEs)}</option>`;
    });
    return html;
  }

  function populateRegionDropdowns() {
    const defCSel = document.getElementById("defaultCountrySel");
    const defCurrSel = document.getElementById("defaultCurrencySel");
    const perCSel = document.getElementById("countryRuleSel");
    const perCurrSel = document.getElementById("budgetCurrSel");
    const onbCSel = document.getElementById("onbCountrySel");
    const onbCurrSel = document.getElementById("onbCurrencySel");

    if (defCSel) {
      defCSel.innerHTML = buildCountryOptionsHtml(false);
      defCSel.value = state.defaultCountry || "US";
    }
    if (defCurrSel) {
      defCurrSel.innerHTML = buildCurrencyOptionsHtml(false);
      defCurrSel.value = state.defaultCurrency || "USD";
    }
    if (perCSel) {
      perCSel.innerHTML = buildCountryOptionsHtml(true);
    }
    if (perCurrSel) {
      perCurrSel.innerHTML = buildCurrencyOptionsHtml(true);
    }
    if (onbCSel) {
      onbCSel.innerHTML = buildCountryOptionsHtml(false, tr("onbCountryPh"));
      onbCSel.value = onboardingDraft.country || "";
    }
    if (onbCurrSel) {
      onbCurrSel.innerHTML = buildCurrencyOptionsHtml(false, tr("onbCurrencyPh"));
      onbCurrSel.value = onboardingDraft.currency || "";
    }
  }

  /* Theme, Accent & Language */
  function applyThemeAndAccent() {
    const activeTheme = normalizeThemeId(state.theme);
    state.theme = activeTheme;
    document.documentElement.setAttribute("data-theme", activeTheme);
    const acc = state.accent || "#7851A9";
    document.documentElement.style.setProperty("--accent", acc);
    const r = parseInt(acc.slice(1, 3), 16) || 120;
    const g = parseInt(acc.slice(3, 5), 16) || 81;
    const b = parseInt(acc.slice(5, 7), 16) || 169;
    const softAlpha = activeTheme === "midnight" ? 0.2 : 0.13;
    document.documentElement.style.setProperty("--accent-soft", `rgba(${r},${g},${b},${softAlpha})`);

    document.querySelectorAll(".theme-card[data-theme]").forEach((card) => {
      const isAct = card.getAttribute("data-theme") === activeTheme;
      card.classList.toggle("active", isAct);
      card.setAttribute("aria-pressed", isAct ? "true" : "false");
    });

    const isEn = state.lang === "en";
    const btnEs = document.getElementById("btnLangEs");
    const btnEn = document.getElementById("btnLangEn");
    if (btnEs) {
      btnEs.classList.toggle("active", !isEn);
      btnEs.setAttribute("aria-pressed", !isEn ? "true" : "false");
    }
    if (btnEn) {
      btnEn.classList.toggle("active", isEn);
      btnEn.setAttribute("aria-pressed", isEn ? "true" : "false");
    }

    const sw = document.getElementById("accentSwatches");
    if (sw) {
      sw.innerHTML = "";
      ACCENT_PALETTE.forEach((c) => {
        const isAct = acc.toUpperCase() === c.hex.toUpperCase();
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "swatch-btn" + (isAct ? " active" : "");
        btn.style.backgroundColor = c.hex;
        btn.title = c.name;
        btn.setAttribute("aria-label", c.name);
        btn.setAttribute("aria-pressed", isAct ? "true" : "false");
        btn.setAttribute("data-action", "set-accent");
        btn.setAttribute("data-hex", c.hex);
        sw.appendChild(btn);
      });
    }
  }

  function setTxt(id, val) {
    const el = document.getElementById(id);
    if (el && el.textContent !== val) el.textContent = val;
  }

  function syncTexts() {
    setTxt("sideSub", tr("sideSub"));
    setTxt("navSecMain", tr("navSecMain"));
    setTxt("navSecTools", tr("navSecTools"));
    setTxt("topbarSub", tr("sub"));
    setTxt("navHomeTxt", tr("navHome"));
    setTxt("navBudgetTxt", tr("navBudget"));
    setTxt("navHistoryTxt", tr("navHistory"));
    setTxt("navAnnualTxt", tr("navAnnual"));
    setTxt("navRoomTxt", tr("navRoom"));
    setTxt("navTourTxt", tr("navTour"));
    setTxt("navInstallTxt", tr("navInstall"));
    setTxt("navSettingsTxt", tr("navSettings"));

    setTxt("homeBadgeLatest", tr("homeLatest"));
    setTxt("btnOpenBudgetTxt", tr("homeOpenBtn"));
    setTxt("btnHomeNewTxt", tr("homeNewBtn"));
    setTxt("btnHomeRoomTxt", tr("homeRoomBtn"));
    setTxt("btnHomeImportTxt", tr("homeImportBtn"));
    setTxt("homeLblReal", tr("homeLblReal"));
    setTxt("homeLblFree", tr("homeLblFree"));
    setTxt("homeRingSub", tr("homeRingSub"));
    setTxt("homeDistTitle", tr("homeDistTitle"));
    setTxt("homeEmptyTitle", tr("homeEmptyTitle"));
    setTxt("homeEmptyDesc", tr("homeEmptyDesc"));
    setTxt("btnHomeFirstBudgetTxt", tr("homeFirstBtn"));

    setTxt("budEmptyTitle", tr("budEmptyTitle"));
    setTxt("budEmptyDesc", tr("budEmptyDesc"));
    setTxt("btnBudFirstTxt", tr("homeFirstBtn"));
    setTxt("lblActivePeriod", tr("lblActivePeriod"));
    setTxt("btnNewCutTxt", tr("btnNewCut"));
    setTxt("lblPeriodTitle", tr("lblPeriodTitle"));
    const pTitleInp = document.getElementById("periodTitleInp");
    if (pTitleInp) pTitleInp.placeholder = tr("phPeriodTitle");
    setTxt("lblPeriodDate", tr("lblPeriodDate"));
    setTxt("secPayrollTitle", tr("secPayrollTitle"));
    setTxt("lblSyncChk", tr("lblSyncChk"));
    setTxt("btnAddPersonTxt", tr("btnAddPerson"));
    setTxt("subRegionTitle", tr("subRegionTitle"));
    setTxt("regionOverrideHint", tr("regionOverrideHint"));
    setTxt("lblCountryRule", tr("lblCountryRule"));
    setTxt("lblBudgetCurr", tr("lblBudgetCurr"));
    setTxt("lblFxRate", tr("lblFxRate"));
    setTxt("secExtraTitle", tr("secExtraTitle"));
    setTxt("btnAddExtraTxt", tr("btnAddExtra"));
    setTxt("secExtraSub", tr("secExtraSub"));
    setTxt("kpiProjLbl", tr("kpiProjLbl"));
    setTxt("kpiProjSub", tr("kpiProjSub"));
    setTxt("kpiRealLbl", tr("kpiRealLbl"));
    setTxt("secSplitTitle", tr("secSplitTitle"));
    setTxt("secSplitSub", tr("secSplitSub"));
    setTxt("optBaseBud", tr("optBaseBud"));
    setTxt("optBaseReal", tr("optBaseReal"));
    setTxt("btnSplitProp", tr("btnSplitProp"));
    setTxt("btnSplitEq", tr("btnSplitEq"));
    setTxt("btnSplitCust", tr("btnSplitCust"));
    setTxt("tabAll", tr("tabAll"));
    setTxt("tabFixed", tr("tabFixed"));
    setTxt("tabVar", tr("tabVar"));
    setTxt("tabDebt", tr("tabDebt"));
    setTxt("tabSav", tr("tabSav"));
    setTxt("btnExpAll", tr("btnExpAll"));
    setTxt("btnColAll", tr("btnColAll"));
    setTxt("sdCatFixedTxt", tr("cat_fixed"));
    setTxt("sdCatVarTxt", tr("cat_variable"));
    setTxt("sdCatDebtTxt", tr("cat_debt"));
    setTxt("sdCatSavTxt", tr("cat_savings"));
    const fabBtnTxt = document.getElementById("fabAddBtn");
    if (fabBtnTxt) fabBtnTxt.setAttribute("aria-label", state.lang === "en" ? "Quick add expense" : "Añadir gasto rápido");
    const sdMenuTxt = document.getElementById("speedDialMenu");
    if (sdMenuTxt) sdMenuTxt.setAttribute("aria-label", state.lang === "en" ? "Add expense by category" : "Añadir gasto por categoría");
    const floatMenuTxt = document.getElementById("floatingMenuBtn");
    if (floatMenuTxt) floatMenuTxt.setAttribute("aria-label", state.lang === "en" ? "Open sidebar menu" : "Abrir menú lateral");
    setTxt("resSecTitle", tr("resSecTitle"));
    setTxt("resSecSub", tr("resSecSub"));
    setTxt("donutCenterLbl", tr("donutCenterLbl"));
    setTxt("budgetSubTabOverview", tr("subTabOverview"));
    setTxt("budgetSubTabExpenses", tr("subTabExpenses"));
    setTxt("budgetSubTabInsights", tr("subTabInsights"));
    setTxt("stickyActFundsLbl", tr("stickyActFunds"));
    setTxt("stickyActSpendLbl", tr("stickyActSpend"));
    setTxt("stickyFreeBalLbl", tr("stickyFreeBal"));
    setTxt("insightsNotesTitle", tr("insightsNotesTitle"));
    setTxt("insightsNotesSub", tr("insightsNotesSub"));
    setTxt("summaryGridCaption", tr("summaryGridCaption"));

    setTxt("histTitle", tr("histTitle"));
    setTxt("btnHistAnnualTxt", tr("btnHistAnnual"));
    setTxt("btnHistNewTxt", tr("btnHistNew"));
    const hSearch = document.getElementById("histSearchInp");
    if (hSearch) hSearch.placeholder = tr("phHistSearch");
    setTxt("optSortDate", tr("optSortDate"));
    setTxt("optSortName", tr("optSortName"));
    setTxt("optSortAmount", tr("optSortAmount"));
    setTxt("lblHistDetails", tr("lblHistDetails"));
    setTxt("histEmptyTitle", tr("histEmptyTitle"));
    setTxt("histEmptyDesc", tr("histEmptyDesc"));
    setTxt("btnHistCancelSel", tr("histCancel"));
    setTxt("emptyEarnersTxt", tr("emptyEarners"));
    setTxt("btnEmptyAddPersonTxt", tr("btnEmptyAddPerson"));

    setTxt("setCatRegionTitle", tr("setCatRegionTitle"));
    setTxt("setCatAppearanceTitle", tr("setCatAppearanceTitle"));
    setTxt("setCatFilesTitle", tr("setCatFilesTitle"));
    setTxt("setCatFilesSub", tr("setCatFilesSub"));
    setTxt("setCatSystemTitle", tr("setCatSystemTitle"));
    setTxt("setCatSystemSub", tr("setCatSystemSub"));
    setTxt("setGrpRegion", tr("setGrpRegion"));
    setTxt("setRegionDesc", tr("setRegionDesc"));
    setTxt("lblDefaultCountry", tr("lblDefaultCountry"));
    setTxt("lblDefaultCurrency", tr("lblDefaultCurrency"));
    setTxt("setGrpLang", tr("setGrpLang"));
    setTxt("setGrpTheme", tr("setGrpTheme"));
    setTxt("setThemeDesc", tr("setThemeDesc"));
    setTxt("btnThemeLightTxt", tr("btnThemeLight"));
    setTxt("btnThemeCreamTxt", tr("btnThemeCream"));
    setTxt("btnThemeDarkTxt", tr("btnThemeDark"));
    setTxt("btnThemeMidnightTxt", tr("btnThemeMidnight"));
    setTxt("setGrpAccent", tr("setGrpAccent"));
    setTxt("setGrpData", tr("setGrpData"));
    setTxt("setDataHelperTxt", tr("setDataHelperTxt"));
    setTxt("btnImpJsonTxt", tr("btnImpJson"));
    setTxt("btnExpJsonTxt", tr("btnExpJson"));
    setTxt("btnExpCsvTxt", tr("btnExpCsv"));
    setTxt("btnShareCleanTxt", tr("btnShareClean"));
    setTxt("setGrpReset", tr("setGrpReset"));
    setTxt("setResetDesc", tr("setResetDesc"));
    setTxt("setDangerDesc", tr("setDangerDesc"));
    setTxt("btnResetSettingsTxt", tr("btnResetSettings"));
    setTxt("btnDeleteDataTxt", tr("btnDeleteData"));

    setTxt("delPeriodTitle", tr("delPeriodTitle"));
    setTxt("delPeriodWarnTitle", tr("delPeriodWarnTitle"));
    setTxt("delPeriodWarnDesc", tr("delPeriodWarnDesc"));
    setTxt("btnCancelDelPeriod", tr("cancel"));
    setTxt("btnConfirmDelPeriod", tr("btnConfirmDelPeriod"));

    setTxt("delDataTitle", tr("delDataTitle"));
    setTxt("delDataWarnTitle", tr("delDataWarnTitle"));
    setTxt("delDataWarnDesc", tr("delDataWarnDesc"));
    setTxt("delDataPromptLbl", tr("delDataPrompt"));
    setTxt("btnCancelDelData", tr("cancel"));
    setTxt("btnConfirmDelData", tr("delDataTitle"));
    setTxt("rstSetTitle", tr("rstSetTitle"));
    setTxt("rstSetDesc", tr("rstSetDesc"));
    setTxt("btnCancelRstSet", tr("cancel"));
    setTxt("btnConfirmRstSet", tr("rstSetTitle"));

    setTxt("impModTitle", tr("impModTitle"));
    setTxt("impTargetModeLbl", tr("impTargetModeLbl"));
    setTxt("optImpTargetPerSheet", tr("impTargetPerSheet"));
    setTxt("optImpTargetNew", tr("impTargetNew"));
    setTxt("optImpTargetActive", tr("impTargetActive"));
    setTxt("impCutTitleLbl", tr("impCutTitleLbl"));
    setTxt("impCutDateLbl", tr("impCutDateLbl"));
    setTxt("impSheetsTitleLbl", tr("impSheetsTitle"));
    setTxt("btnImpSheetsAll", tr("impSheetsAll"));
    setTxt("btnImpSheetsNone", tr("impSheetsNone"));
    setTxt("btnImpBulkIncome", tr("impBulkIncome"));
    setTxt("btnImpBulkExpense", tr("impBulkExpense"));
    setTxt("btnImpBulkSkip", tr("impBulkSkip"));
    setTxt("btnCancelImportPreview", tr("cancel"));
    setTxt("btnConfirmImportPreview", tr("impConfirmBtn"));

    setTxt("roomModTitle", tr("roomModTitle"));
    setTxt("roomModIntro", tr("roomModIntro"));
    setTxt("roomActiveLbl", tr("roomActiveLbl"));
    setTxt("roomStatusDetail", tr("roomStatusDetail"));
    setTxt("btnCopyRoomLink", tr("btnCopyRoomLink"));
    setTxt("btnLeaveRoom", tr("btnLeaveRoom"));
    setTxt("roomStep1Lbl", tr("roomStep1Lbl"));
    setTxt("btnCreateRoom", tr("btnCreateRoom"));
    setTxt("roomStep2Lbl", tr("roomStep2Lbl"));
    setTxt("btnJoinRoom", tr("btnJoinRoom"));
    const jRoomInp = document.getElementById("joinRoomInp");
    if (jRoomInp) jRoomInp.placeholder = state.lang === "en" ? "e.g. NOX-842" : "Ej. NOX-842";

    setTxt("shareModTitle", tr("shareModTitle"));
    setTxt("shareModDesc", tr("shareModDesc"));
    setTxt("btnDownloadTemplate", tr("btnDownloadTemplate"));
    setTxt("installModTitle", tr("installModTitle"));
    setTxt("installAndroidTxt", tr("installAndroidTxt"));
    setTxt("installIosTxt", tr("installIosTxt"));

    populateRegionDropdowns();
    syncPwaInstallUi();
    syncConnectivityUi();
    setCloudStatus(lastCloudMode || "saved");
  }

  /* Render Views */
  function renderNavigation() {
    const views = ["home", "budget", "history", "annual", "settings"];
    const viewChanged = state.view !== lastRenderedView;
    const animateView = viewChanged && lastRenderedView !== "" && !prefersReducedMotion();
    views.forEach((v) => {
      const el = document.getElementById("view" + v.charAt(0).toUpperCase() + v.slice(1));
      if (!el) return;
      const isTarget = state.view === v;
      if (el.classList.contains("hidden") === isTarget) {
        el.classList.toggle("hidden", !isTarget);
      }
      if (viewChanged) {
        el.classList.toggle("view-enter", isTarget && animateView);
      }
    });
    lastRenderedView = state.view;
    document.querySelectorAll(".nav-btn[data-view]").forEach((b) => {
      b.classList.toggle("active", b.getAttribute("data-view") === state.view);
    });
    const setNavBtn = document.querySelector('.nav-btn[data-action="open-settings"]');
    if (setNavBtn) {
      setNavBtn.classList.toggle("active", state.view === "settings");
    }
    applySidebarAction("sync");
    const pill = document.getElementById("sideRoomPill");
    if (pill) {
      if (state.roomCode) {
        pill.textContent = state.roomCode;
        pill.classList.remove("hidden");
      } else {
        pill.classList.add("hidden");
      }
    }
  }

  function renderOnboarding() {
    const overlay = document.getElementById("onboardingOverlay");
    if (!overlay) return;
    const isCompleted = !!state.onboardingCompleted;
    overlay.classList.toggle("hidden", isCompleted);
    if (isCompleted) return;

    const isEn = state.lang === "en";
    const bEs = document.getElementById("btnOnbLangEs");
    const bEn = document.getElementById("btnOnbLangEn");
    if (bEs) {
      bEs.classList.toggle("active", !isEn);
      bEs.setAttribute("aria-pressed", !isEn ? "true" : "false");
    }
    if (bEn) {
      bEn.classList.toggle("active", isEn);
      bEn.setAttribute("aria-pressed", isEn ? "true" : "false");
    }

    setTxt("onbBrandSub", tr("sideSub"));
    setTxt("onbTitle", tr("onbTitle"));
    setTxt("onbSub", tr("onbSub"));
    setTxt("onbLangLbl", tr("onbLangLbl"));
    setTxt("onbCountryLbl", tr("onbCountryLbl"));
    setTxt("onbCurrencyLbl", tr("onbCurrencyLbl"));
    setTxt("onbHint", tr("onbHint"));
    setTxt("btnOnbStart", tr("onbStartBtn"));

    const sel = buildOnboardingSelection({
      lang: state.lang,
      country: onboardingDraft.country,
      currency: onboardingDraft.currency
    });
    const startBtn = document.getElementById("btnOnbStart");
    if (startBtn) startBtn.disabled = !sel.isValid;
  }

  function renderSettings() {
    const isEn = state.lang === "en";
    const activeCat = SETTINGS_CATEGORIES.includes(state.settingsCategory) ? state.settingsCategory : null;
    state.settingsCategory = activeCat;

    const menuEl = document.getElementById("settingsMenuView");
    const subEl = document.getElementById("settingsSubView");
    if (menuEl) menuEl.classList.toggle("hidden", !!activeCat);
    if (subEl) subEl.classList.toggle("hidden", !activeCat);

    const panels = {
      region: document.getElementById("setPanelRegion"),
      appearance: document.getElementById("setPanelAppearance"),
      files: document.getElementById("setPanelFiles"),
      system: document.getElementById("setPanelSystem")
    };
    Object.keys(panels).forEach((k) => {
      if (panels[k]) panels[k].classList.toggle("hidden", activeCat !== k);
    });

    const themeObj = THEME_OPTIONS.find((t) => t.id === normalizeThemeId(state.theme)) || THEME_OPTIONS[0];
    const themeLabel = isEn ? themeObj.en : themeObj.es;
    const accObj = ACCENT_PALETTE.find((a) => a.hex.toUpperCase() === String(state.accent || "").toUpperCase());
    const accLabel = accObj ? accObj.name : (state.accent || "#7851A9");
    const countryName = state.defaultCountry ? getCountryName(state.defaultCountry, state.lang) : tr("onbUnselected");
    const currLabel = state.defaultCurrency || tr("onbUnselected");
    const langLabel = isEn ? "English" : "Español";

    setTxt("setCatRegionSub", `${countryName} · ${currLabel} · ${langLabel}`);
    setTxt("setCatAppearanceSub", `${themeLabel} · ${accLabel}`);

    if (!activeCat) {
      setTxt("btnSettingsBackTxt", tr("setBackApp"));
      setTxt("setPageTitle", tr("setModTitle"));
      setTxt("setPageSub", tr("setModSub"));
    } else {
      const catTitleKeyMap = {
        region: "setCatRegionTitle",
        appearance: "setCatAppearanceTitle",
        files: "setCatFilesTitle",
        system: "setCatSystemTitle"
      };
      setTxt("btnSettingsBackTxt", tr("setBackCats"));
      setTxt("setPageTitle", tr(catTitleKeyMap[activeCat] || "setModTitle"));
      setTxt("setPageSub", tr("setModTitle"));
    }
  }

  function renderHome() {
    const hasPeriods = state.periods && state.periods.length > 0;
    document.getElementById("homeEmptyCard").classList.toggle("hidden", hasPeriods);
    document.getElementById("homeDataWrap").classList.toggle("hidden", !hasPeriods);
    if (!hasPeriods) return;

    const p = activePeriod();
    const tot = calcTotals(p, state.defaultCountry);
    const effC = effectiveCountry(p, state.defaultCountry);
    const effCurr = effectiveCurrency(p, state.defaultCurrency);
    document.getElementById("homeDatePill").textContent = formatNaturalDate(p.date, "short", state.lang);
    document.getElementById("homePeriodTitle").textContent = p.title || (state.lang === "en" ? "Untitled Budget" : "Presupuesto Sin Título");
    document.getElementById("homeRegionTag").textContent =
      (state.lang === "en" ? "Country: " : "País: ") + getCountryName(effC, state.lang) + " • " +
      (state.lang === "en" ? "Currency: " : "Moneda: ") + effCurr;
    document.getElementById("homeValReal").textContent = fmtMoney(tot.totalRealFunds, p);
    document.getElementById("homeValFree").textContent = fmtMoney(tot.freeBalance, p);
    document.getElementById("homeValFree").style.color = tot.freeBalance >= 0 ? "var(--accent-ink)" : "var(--red)";

    const baseRef = tot.totalRealFunds > 0 ? tot.totalRealFunds : tot.proj;
    const pct = baseRef > 0 ? Math.min(100, Math.round((tot.realSpent / baseRef) * 100)) : 0;
    const offset = 377 - (377 * pct) / 100;
    document.getElementById("homeRingArc").style.strokeDashoffset = String(offset);
    document.getElementById("homeRingPct").textContent = pct + "%";
    document.getElementById("homeRingCaption").textContent =
      (state.lang === "en" ? "Projected: " : "Proyectado: ") + fmtMoney(tot.proj, p) + " • " +
      (state.lang === "en" ? "Spent: " : "Gastado: ") + fmtMoney(tot.realSpent, p);

    const items = p.items || [];
    document.getElementById("homeItemsCount").textContent = items.length + (state.lang === "en" ? " items" : " partidas");
    const bars = document.getElementById("homeCatBars");
    bars.innerHTML = "";
    ["fixed", "variable", "debt", "savings"].forEach((cat) => {
      const cs = tot.catSummary[cat];
      const w = cs.bud > 0 ? Math.min(100, Math.round((cs.real / cs.bud) * 100)) : (cs.real > 0 ? 100 : 0);
      const row = document.createElement("div");
      row.innerHTML =
        `<div style="display:flex; justify-content:space-between; font-size:12px; font-weight:700; margin-bottom:4px;">` +
          `<span>${esc(tr("cat_" + cat))}</span>` +
          `<span>${fmtMoney(cs.real, p)} / ${fmtMoney(cs.bud, p)}</span>` +
        `</div>` +
        `<div style="height:7px; border-radius:999px; background:var(--bg-subtle); overflow:hidden;">` +
          `<div style="height:100%; width:${w}%; background:${CAT_COLORS[cat]}; border-radius:999px;"></div>` +
        `</div>`;
      bars.appendChild(row);
    });
  }

  function renderEarners(p) {
    const grid = document.getElementById("earnersGrid");
    const emptyEl = document.getElementById("earnersEmptySlate");
    grid.innerHTML = "";
    const earners = p.earners || [];

    if (earners.length === 0) {
      grid.classList.add("hidden");
      emptyEl.classList.remove("hidden");
      return;
    }
    grid.classList.remove("hidden");
    emptyEl.classList.add("hidden");

    const isEn = state.lang === "en";
    const rule = effectiveCountry(p, state.defaultCountry);
    const selDefault = isEn ? "-- Select --" : "-- Seleccionar --";
    const stOpts = `<option value="">${selDefault}</option>` + Object.keys(US_STATES).map((code) => `<option value="${code}">${code} — ${US_STATES[code][0]}</option>`).join("");

    earners.forEach((e, idx) => {
      const res = calcEarner(e, p, state.defaultCountry);
      const isAct = e.active !== false;
      const isClosed = !!e.cardClosed;
      const isJustAdded = lastAddedEarnerId === e.id && !prefersReducedMotion();
      const cardBodyOpenAnim = !isClosed && consumeExpanded("earner:" + e.id);
      const w4OpenAnim = !!e.w4Open && consumeExpanded("w4:" + e.id);
      const card = document.createElement("div");
      card.className = "earner-card" + (isAct ? "" : " inactive") + (isJustAdded ? " anim-item-enter" : "");

      let taxSectionHtml = "";
      if (rule === "US") {
        taxSectionHtml =
          `<button type="button" class="w4-btn" data-action="toggle-w4" data-id="${e.id}">` +
            `<span>${isEn ? "W-4 2026 Settings & Tax Breakdown" : "Ajustes W-4 2026 y Desglose de Impuestos"}</span>` +
            `<span>${e.w4Open ? "▲" : "▼"}</span>` +
          `</button>` +
          `<div class="w4-body ${e.w4Open ? (w4OpenAnim ? "anim-collapse-open" : "") : "hidden"}">` +
            `<div class="earner-fields">` +
              `<div class="field-grp"><label class="field-lbl">${isEn ? "W-4 Filing Status" : "Estado Civil W-4"}</label>` +
                `<select class="select" data-earner="${e.id}" data-key="w4">` +
                  `<option value="">${selDefault}</option>` +
                  `<option value="single"${e.w4 === "single" ? " selected" : ""}>${isEn ? "Single" : "Soltero (Single)"}</option>` +
                  `<option value="married"${e.w4 === "married" ? " selected" : ""}>${isEn ? "Married Filing Jointly" : "Casado Conjunta (Married Filing Jointly)"}</option>` +
                  `<option value="hoh"${e.w4 === "hoh" ? " selected" : ""}>${isEn ? "Head of Household" : "Cabeza de Familia (Head of Household)"}</option>` +
                `</select>` +
              `</div>` +
              `<div class="field-grp"><label class="field-lbl">${isEn ? "State (U.S.)" : "Estado (EE.UU.)"}</label>` +
                `<select class="select" data-earner="${e.id}" data-key="state">` +
                  stOpts.replace(`value="${e.state}"`, `value="${e.state}" selected`) +
                `</select>` +
              `</div>` +
              `<div class="field-grp"><label class="field-lbl">${isEn ? "Tax / FICA Status" : "Estatus Fiscal / FICA"}</label>` +
                `<select class="select" data-earner="${e.id}" data-key="residency">` +
                  `<option value="">${selDefault}</option>` +
                  `<option value="resident"${e.residency === "resident" ? " selected" : ""}>${isEn ? "Citizen / Resident (7.65% FICA)" : "Ciudadano / Residente (7.65% FICA)"}</option>` +
                  `<option value="nra_fica"${e.residency === "nra_fica" ? " selected" : ""}>${isEn ? "Non-Resident Alien w/ FICA (No Std Ded)" : "Non-Resident Alien con FICA (Sin Ded. Estándar)"}</option>` +
                  `<option value="f1_exempt"${e.residency === "f1_exempt" ? " selected" : ""}>${isEn ? "NRA FICA Exempt (F-1 / J-1 — 0% FICA)" : "NRA Exento FICA (F-1 / J-1 — 0% FICA)"}</option>` +
                  `<option value="contractor_1099"${e.residency === "contractor_1099" ? " selected" : ""}>${isEn ? "1099 Contractor (No payroll withholding)" : "Contratista 1099 (Sin retención en nómina)"}</option>` +
                `</select>` +
              `</div>` +
              `<div class="field-grp"><label class="field-lbl">${isEn ? "Pre-Tax (401k / Insurance)" : "Pre-Tax (401k / Seguro)"}</label>` +
                `<input type="text" inputmode="decimal" class="input" data-earner="${e.id}" data-key="preTax" value="${esc(e.preTax)}" placeholder="0.00" />` +
              `</div>` +
              `<div class="field-grp"><label class="field-lbl">${isEn ? "W-4 Step 3 Credits ($/yr)" : "Créditos W-4 Paso 3 ($/año)"}</label>` +
                `<input type="text" inputmode="decimal" class="input" data-earner="${e.id}" data-key="step3" value="${esc(e.step3)}" placeholder="0.00" />` +
              `</div>` +
              `<div class="field-grp"><label class="field-lbl">${isEn ? "Step 4(c) Extra Withholding" : "Retención Extra Paso 4(c)"}</label>` +
                `<input type="text" inputmode="decimal" class="input" data-earner="${e.id}" data-key="step4c" value="${esc(e.step4c)}" placeholder="0.00" />` +
              `</div>` +
            `</div>` +
            `<label style="display:flex; align-items:center; gap:6px; font-size:11.5px; font-weight:700;">` +
              `<input type="checkbox" data-earner="${e.id}" data-key="step2"${e.step2 ? " checked" : ""} />` +
              (isEn ? "W-4 Step 2: Multiple jobs simultaneously" : "Paso 2 W-4: Dos empleos simultáneos") +
            `</label>` +
            `<div class="receipt-box">` +
              `<div class="receipt-line"><span>${isEn ? "Federal Tax (IRS):" : "Impuesto Federal (IRS):"}</span><strong data-earner-fit="${e.id}">-${fmtMoney(res.fit, p)}</strong></div>` +
              `<div class="receipt-line"><span>${isEn ? "Social Security (6.2%):" : "Seguro Social (6.2%):"}</span><strong data-earner-ss="${e.id}">-${fmtMoney(res.ss, p)}</strong></div>` +
              `<div class="receipt-line"><span>Medicare (1.45%):</span><strong data-earner-med="${e.id}">-${fmtMoney(res.med, p)}</strong></div>` +
              `<div class="receipt-line"><span>${isEn ? "State Tax" : "Impuesto Estatal"} (${e.state || "--"}):</span><strong data-earner-sit="${e.id}">-${fmtMoney(res.sit, p)}</strong></div>` +
            `</div>` +
          `</div>`;
      } else if (rule === "MX") {
        taxSectionHtml =
          `<div class="receipt-box" style="margin-top:8px;">` +
            `<div class="receipt-line"><span>${isEn ? "Income Tax (ISR Est.):" : "ISR Estimado:"}</span><strong data-earner-fit="${e.id}">-${fmtMoney(res.fit, p)}</strong></div>` +
            `<div class="receipt-line"><span>${isEn ? "IMSS Worker Quota (~2.38%):" : "Cuota Obrera IMSS (~2.38%):"}</span><strong data-earner-ss="${e.id}">-${fmtMoney(res.ss, p)}</strong></div>` +
          `</div>`;
      } else if (rule === "ES") {
        taxSectionHtml =
          `<div class="receipt-box" style="margin-top:8px;">` +
            `<div class="receipt-line"><span>${isEn ? "IRPF Withholding (Est.):" : "Retención IRPF (Est.):"}</span><strong data-earner-fit="${e.id}">-${fmtMoney(res.fit, p)}</strong></div>` +
            `<div class="receipt-line"><span>${isEn ? "Social Security (6.47%):" : "Seguridad Social (6.47%):"}</span><strong data-earner-ss="${e.id}">-${fmtMoney(res.ss, p)}</strong></div>` +
          `</div>`;
      } else if (rule === "CA") {
        taxSectionHtml =
          `<div class="receipt-box" style="margin-top:8px;">` +
            `<div class="receipt-line"><span>${isEn ? "Federal Tax (CRA Est.):" : "Impuesto Federal (CRA):"}</span><strong data-earner-fit="${e.id}">-${fmtMoney(res.fit, p)}</strong></div>` +
            `<div class="receipt-line"><span>CPP (5.95%):</span><strong data-earner-ss="${e.id}">-${fmtMoney(res.ss, p)}</strong></div>` +
            `<div class="receipt-line"><span>EI (1.64%):</span><strong data-earner-med="${e.id}">-${fmtMoney(res.med, p)}</strong></div>` +
          `</div>`;
      } else if (rule === "CO") {
        taxSectionHtml =
          `<div class="receipt-box" style="margin-top:8px;">` +
            `<div class="receipt-line"><span>${isEn ? "Health (4%):" : "Salud (4%):"}</span><strong data-earner-ss="${e.id}">-${fmtMoney(res.ss, p)}</strong></div>` +
            `<div class="receipt-line"><span>${isEn ? "Pension (4%):" : "Pensión (4%):"}</span><strong data-earner-med="${e.id}">-${fmtMoney(res.med, p)}</strong></div>` +
          `</div>`;
      } else if (rule === "VE") {
        taxSectionHtml =
          `<div style="margin-top:8px; padding:8px 10px; border-radius:10px; background:var(--bg-card); border:1px solid var(--border); font-size:11.5px;">` +
            `<label style="display:flex; align-items:center; gap:6px; font-weight:700;">` +
              `<input type="checkbox" data-earner="${e.id}" data-key="veFormal"${e.veFormal ? " checked" : ""} />` +
              (isEn ? "Apply Venezuela SSO / FAOV withholding (~4.5%)" : "Aplicar retención SSO / FAOV Venezuela (~4.5%)") +
            `</label>` +
          `</div>`;
      } else if (rule !== "FR" && rule !== "CN") {
        taxSectionHtml =
          `<div class="field-grp" style="margin-top:8px;">` +
            `<label class="field-lbl">${isEn ? "Custom Deduction / Withholding (%)" : "Deducción / Retención Personalizada (%)"}</label>` +
            `<input type="text" inputmode="decimal" class="input" style="background:var(--bg-card);" data-earner="${e.id}" data-key="customDedPct" value="${esc(e.customDedPct)}" placeholder="0" />` +
          `</div>`;
      }

      const personTitle = (e.name && e.name.trim()) ? e.name.trim() : ((isEn ? "Person " : "Persona ") + (idx + 1));
      const bMode = e.bonusMode === "fixed" || e.bonusMode === "unit" ? e.bonusMode : "tip";
      const bonusTotal = calcEarnerExtra(e);
      const bonusHint = bMode === "unit" ? ("= " + fmtMoney(bonusTotal, p)) : "";
      const bonusControlHtml = bMode === "unit"
        ? `<div class="earner-unit-grid">` +
            `<div class="field-grp"><label class="field-lbl" style="font-size:10px;">${isEn ? "Amount per Unit" : "Monto por Unidad"}</label>` +
              `<input type="text" inputmode="decimal" class="input" style="background:var(--bg-card);" data-earner="${e.id}" data-key="bonusUnitAmount" value="${esc(e.bonusUnitAmount || "")}" placeholder="150" />` +
            `</div>` +
            `<div class="field-grp"><label class="field-lbl" style="font-size:10px;">${isEn ? "Units" : "Unidades"}</label>` +
              `<input type="text" inputmode="decimal" class="input" style="background:var(--bg-card);" data-earner="${e.id}" data-key="bonusUnits" value="${esc(e.bonusUnits || "")}" placeholder="0" />` +
            `</div>` +
          `</div>`
        : `<input type="text" inputmode="decimal" class="input" style="background:var(--bg-card);" data-earner="${e.id}" data-key="tips" value="${esc(e.tips || "")}" placeholder="0.00" aria-label="${bMode === "fixed" ? (isEn ? "Fixed Bonus" : "Bono Fijo") : (isEn ? "Tip" : "Propina")}" />`;

      card.innerHTML =
        `<div class="earner-top">` +
          `<div style="display:flex; align-items:center; gap:7px; flex:1; min-width:130px;">` +
            `<input type="checkbox" data-earner="${e.id}" data-key="active"${isAct ? " checked" : ""} title="${isEn ? "Include in this period" : "Activar en este corte"}" />` +
            `<input type="text" class="input" style="background:var(--bg-card); font-weight:800; padding:6px 8px;" data-earner="${e.id}" data-key="name" value="${esc(e.name)}" placeholder="${esc(personTitle)}" />` +
          `</div>` +
          `<div style="display:flex; align-items:center; gap:5px;">` +
            `<span class="mini-summary-pill" style="color:var(--green);" data-earner-net-pill="${e.id}">${fmtMoney(res.net, p)}</span>` +
            `<button type="button" class="chev-btn${isClosed ? " collapsed" : ""}" data-action="toggle-earner-card" data-id="${e.id}" aria-label="Toggle person">` +
              `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg>` +
            `</button>` +
            `<button type="button" class="btn-secondary" style="padding:4px 8px; color:var(--red); background:var(--bg-card);" data-action="del-earner" data-id="${e.id}" aria-label="Eliminar persona">✕</button>` +
          `</div>` +
        `</div>` +
        `<div class="${isClosed ? "hidden" : (cardBodyOpenAnim ? "anim-collapse-open" : "")}" style="margin-top:8px;">` +
          `<div class="earner-fields">` +
            `<div class="field-grp"><label class="field-lbl">${isEn ? "Pay Frequency" : "Frecuencia de Pago"}</label>` +
              `<select class="select" style="background:var(--bg-card);" data-earner="${e.id}" data-key="payFreq">` +
                `<option value="">${(() => { const cutFreq = (p && p.payFreq && ["52", "26", "24", "12", "1"].includes(String(p.payFreq))) ? String(p.payFreq) : (state.lastPayFreq || "26"); return isEn ? `Inherit from cut (${payFreqShortLabel(cutFreq, true)})` : `Heredar del corte (${payFreqShortLabel(cutFreq, false)})`; })()}</option>` +
                getPayFreqOptions(isEn).map((opt) =>
                  `<option value="${opt.value}"${String(e.payFreq) === opt.value ? " selected" : ""}>${esc(opt.label)}</option>`
                ).join("") +
              `</select>` +
            `</div>` +
            `<div class="field-grp"><label class="field-lbl">${isEn ? "Pay Type" : "Tipo de Pago"}</label>` +
              `<select class="select" style="background:var(--bg-card);" data-earner="${e.id}" data-key="payType">` +
                `<option value="">${selDefault}</option>` +
                `<option value="hourly"${e.payType === "hourly" ? " selected" : ""}>${isEn ? "Hourly" : "Por Hora"}</option>` +
                `<option value="salary"${e.payType === "salary" ? " selected" : ""}>${isEn ? "Fixed Salary" : "Salario Fijo"}</option>` +
              `</select>` +
            `</div>` +
            `<div class="field-grp"><label class="field-lbl">${e.payType === "salary" ? (isEn ? "Fixed Amount" : "Monto Fijo") : (isEn ? "Hourly Rate" : "Tarifa / Hora")}</label>` +
              `<input type="text" inputmode="decimal" class="input" style="background:var(--bg-card);" data-earner="${e.id}" data-key="rate" value="${esc(e.rate)}" placeholder="0.00" />` +
            `</div>` +
            `<div class="field-grp">` +
              `<label class="field-lbl">${isEn ? "Tips / Bonus" : "Propinas / Bono"} <span style="color:var(--accent-ink);" data-earner-bonus-eq="${e.id}">${esc(bonusHint)}</span></label>` +
              `<div class="earner-bonus-stack">` +
                `<select class="select" style="background:var(--bg-card);" data-earner="${e.id}" data-key="bonusMode" aria-label="${isEn ? "Extra type" : "Tipo de extra"}">` +
                  `<option value="tip"${bMode === "tip" ? " selected" : ""}>${isEn ? "Tip" : "Propina"}</option>` +
                  `<option value="fixed"${bMode === "fixed" ? " selected" : ""}>${isEn ? "Fixed Bonus" : "Bono Fijo"}</option>` +
                  `<option value="unit"${bMode === "unit" ? " selected" : ""}>${isEn ? "Per-Unit Bonus" : "Bono por Unidad"}</option>` +
                `</select>` +
                bonusControlHtml +
              `</div>` +
            `</div>` +
            (e.payType === "salary" ? "" :
              `<div class="field-grp"><label class="field-lbl">${isEn ? "Week 1 Hours" : "Horas Sem. 1"} <span style="color:var(--accent-ink);" data-earner-h1-eq="${e.id}">${esc(formatHoursHint(e.hours1))}</span></label>` +
                `<input type="text" inputmode="text" class="input" style="background:var(--bg-card);" data-earner="${e.id}" data-key="hours1" value="${esc(e.hours1)}" placeholder="0 / 0:00" />` +
              `</div>` +
              `<div class="field-grp"><label class="field-lbl">${isEn ? "Week 2 Hours" : "Horas Sem. 2"} <span style="color:var(--accent-ink);" data-earner-h2-eq="${e.id}">${esc(formatHoursHint(e.hours2))}</span></label>` +
                `<input type="text" inputmode="text" class="input" style="background:var(--bg-card);" data-earner="${e.id}" data-key="hours2" value="${esc(e.hours2)}" placeholder="0 / 0:00" />` +
              `</div>`
            ) +
          `</div>` +
          (e.payType === "salary" ? "" :
            `<label style="display:flex; align-items:center; gap:6px; font-size:11.5px; font-weight:700; margin-top:8px;">` +
              `<input type="checkbox" data-earner="${e.id}" data-key="overtime"${e.overtime ? " checked" : ""} />` +
              (isEn ? "Overtime 1.5x (>40h/wk)" : "Horas Extra 1.5x (>40h/sem)") +
            `</label>`
          ) +
          taxSectionHtml +
          `<div class="earner-sum">` +
            `<span data-earner-gross="${e.id}">${isEn ? "Gross: " : "Bruto: "}${fmtMoney(res.gross, p)}</span>` +
            `<span class="hint-txt" style="font-weight:700;" data-earner-hours-sum="${e.id}">${esc(formatHoursSummary(e, res, isEn))}</span>` +
            `<span style="color:var(--green);" data-earner-net="${e.id}">${isEn ? "Net: " : "Neto: "}${fmtMoney(res.net, p)}</span>` +
          `</div>` +
          `<div class="field-grp earner-real-wrap"><label class="field-lbl">${isEn ? "Actual Income" : "Ingreso Real"}</label>` +
            `<input type="text" inputmode="decimal" class="input" style="background:var(--bg-card);" data-earner="${e.id}" data-key="realIncome" value="${esc(e.realIncome || "")}" placeholder="0.00" />` +
          `</div>` +
        `</div>`;
      grid.appendChild(card);
    });
    lastAddedEarnerId = null;
  }

  function renderExtras(p) {
    const list = document.getElementById("extraList");
    list.innerHTML = "";
    let tot = 0;
    const isEn = state.lang === "en";
    const ownerOpts = `<option value="shared">${isEn ? "Shared" : "Compartido"}</option>` + (p.earners || []).map((e, i) => {
      const lbl = (e.name && e.name.trim()) ? e.name.trim() : ((isEn ? "Person " : "Persona ") + (i + 1));
      return `<option value="${e.id}">${esc(lbl)}</option>`;
    }).join("");

    (p.extraIncomes || []).forEach((ex) => {
      tot += num(ex.amount);
      const isNewEx = lastAddedExtraId === ex.id && !prefersReducedMotion();
      const row = document.createElement("div");
      row.className = "extra-row" + (isNewEx ? " anim-item-enter" : "");
      row.innerHTML =
        `<input type="text" class="input extra-label-inp" data-extra="${ex.id}" data-key="label" value="${esc(ex.label)}" placeholder="${isEn ? "Concept (e.g. Previous bank balance)" : "Concepto (ej. Saldo previo en banco)"}" />` +
        `<input type="text" inputmode="decimal" class="input extra-amount-inp" data-extra="${ex.id}" data-key="amount" value="${esc(ex.amount)}" placeholder="0.00" />` +
        `<select class="select extra-owner-sel" data-extra="${ex.id}" data-key="owner">${ownerOpts.replace(`value="${ex.owner}"`, `value="${ex.owner}" selected`)}</select>` +
        `<label class="extra-check-lbl" style="display:inline-flex; align-items:center; gap:5px; font-size:11.5px; font-weight:700; white-space:nowrap;">` +
          `<input type="checkbox" data-extra="${ex.id}" data-key="received"${ex.received ? " checked" : ""} />` +
          `<span>${isEn ? "In bank" : "En banco"}</span>` +
        `</label>` +
        `<button type="button" class="del-item-btn extra-del-btn" style="width:28px; height:28px;" data-action="del-extra" data-id="${ex.id}" aria-label="Eliminar ingreso extra">✕</button>`;
      list.appendChild(row);
    });
    lastAddedExtraId = null;
    document.getElementById("extraTotalBadge").textContent = "Extra: " + fmtMoney(tot, p);
  }

  function renderSplit(p) {
    const activeEarners = (p.earners || []).filter((e) => e.active !== false);
    const card = document.getElementById("splitCard");
    if (activeEarners.length < 2) {
      card.classList.add("hidden");
      return;
    }
    card.classList.remove("hidden");

    const isClosed = !!state.splitClosed;
    const splitBodyEl = document.getElementById("splitBody");
    splitBodyEl.classList.toggle("hidden", isClosed);
    if (!isClosed && consumeExpanded("calc:split")) {
      splitBodyEl.classList.add("anim-collapse-open");
    } else if (isClosed) {
      splitBodyEl.classList.remove("anim-collapse-open");
    }
    document.getElementById("chevSplitBtn").classList.toggle("collapsed", isClosed);
    if (isClosed) return;

    document.getElementById("splitBaseSelect").value = p.splitBase || "budgeted";
    ["proportional", "equal", "custom"].forEach((m) => {
      const b = document.getElementById(m === "proportional" ? "btnSplitProp" : (m === "equal" ? "btnSplitEq" : "btnSplitCust"));
      if (b) {
        b.style.borderColor = p.splitMode === m ? "var(--accent)" : "var(--border)";
        b.style.color = p.splitMode === m ? "var(--accent-ink)" : "var(--text-main)";
      }
    });

    let sharedTotal = 0;
    const personalTotals = {};
    activeEarners.forEach((e) => { personalTotals[e.id] = 0; });

    (p.items || []).forEach((it) => {
      const realAmt = it.cat === "savings" ? Math.max(0, getSavingsItemFlow(it).net) : getItemRealSpent(it);
      const v = p.splitBase === "real" ? realAmt : num(it.budgeted);
      if (!it.owner || it.owner === "shared") sharedTotal += v;
      else if (personalTotals[it.owner] !== undefined) personalTotals[it.owner] += v;
    });

    let totalNet = 0;
    const nets = {};
    activeEarners.forEach((e) => {
      const n = calcEarner(e, p, state.defaultCountry).net;
      nets[e.id] = n;
      totalNet += n;
    });

    const isEn = state.lang === "en";
    const grid = document.getElementById("splitGrid");
    grid.innerHTML = "";
    activeEarners.forEach((e, i) => {
      let pct = 0;
      if (p.splitMode === "equal") pct = 100 / activeEarners.length;
      else if (p.splitMode === "custom") pct = num((p.customPct && p.customPct[e.id]) || (100 / activeEarners.length));
      else pct = totalNet > 0 ? (nets[e.id] / totalNet) * 100 : (100 / activeEarners.length);

      const share = (sharedTotal * (pct / 100)) + (personalTotals[e.id] || 0);
      const rem = nets[e.id] - share;
      const pName = (e.name && e.name.trim()) ? e.name.trim() : ((isEn ? "Person " : "Persona ") + (i + 1));

      const box = document.createElement("div");
      box.style.cssText = "padding:12px; border-radius:12px; background:var(--bg-subtle); border:1px solid var(--border);";
      box.innerHTML =
        `<div style="display:flex; justify-content:space-between; font-weight:800; font-size:13.5px;">` +
          `<span>${esc(pName)}</span>` +
          `<span style="color:var(--accent-ink);">${pct.toFixed(1)}%</span>` +
        `</div>` +
        (p.splitMode === "custom"
          ? `<input type="text" inputmode="decimal" class="input" style="margin-top:6px; background:var(--bg-card);" data-split-pct="${e.id}" value="${pct.toFixed(1)}" />`
          : "") +
        `<div style="font-size:12px; margin-top:6px; color:var(--text-muted);">${isEn ? "Suggested share: " : "Aporte sugerido: "}<strong style="color:var(--text-main);">${fmtMoney(share, p)}</strong></div>` +
        `<div style="font-size:12px; margin-top:2px; color:var(--text-muted);">${isEn ? "Remaining: " : "Sobrante: "}<strong style="color:${rem >= 0 ? "var(--green)" : "var(--red)"};">${fmtMoney(rem, p)}</strong></div>`;
      grid.appendChild(box);
    });
  }

  function getEffectivePayFreq(p) {
    const periodFallback = (p && p.payFreq && ["52", "26", "24", "12", "1"].includes(String(p.payFreq)))
      ? String(p.payFreq)
      : (state.lastPayFreq || "26");
    return inferPeriodPayFrequency(p, periodFallback);
  }

  function payFreqShortLabel(freq, isEn) {
    const f = String(freq || "26");
    if (f === "52") return isEn ? "Weekly" : "Semanal";
    if (f === "24") return isEn ? "Semi-monthly" : "Quincenal";
    if (f === "12") return isEn ? "Monthly" : "Mensual";
    if (f === "1") return isEn ? "Annual" : "Anual";
    return isEn ? "Bi-weekly" : "Bisemanal";
  }

  function computeItemPinMeta(it, p) {
    const isEn = state.lang === "en";
    const pinFreq = it.pinFreq === "monthly" ? "monthly" : "each";
    const pinDay = Math.max(1, Math.min(31, Math.round(num(it.pinDay) || 1)));
    const effPayFreq = getEffectivePayFreq(p);
    const pinEval = (it.recurring && pinFreq === "monthly")
      ? evaluateMonthlyPinDue({ cutDate: p.date, dueDay: pinDay, payFreq: effPayFreq })
      : null;
    const targetAmt = Math.max(num(it.pinBaseBudgeted), num(it.budgeted));
    const acc = (it.recurring && pinFreq === "monthly" && pinEval)
      ? getMonthlyCycleAccumulation({
          periods: state.periods,
          activePeriodId: p.id,
          pinId: it.pinId || it.id,
          dueDay: pinDay,
          targetDueIso: pinEval.nextDueIso,
          payFreq: effPayFreq,
          targetBudgeted: targetAmt,
          currentBudgeted: num(it.budgeted),
          currentReal: getItemRealSpent(it)
        })
      : null;

    const isComplete = !!(acc && acc.targetAmount > 0 && acc.remaining <= 0);
    const isPartial = !!(it.pinDecision === "partial" || (acc && acc.priorAccumulated > 0));
    const needsAlert = !!(pinEval && pinEval.needsAdvanceReserve && !(isPartial && isComplete));

    let pinBadgeTxt = "📌";
    if (it.recurring && pinFreq === "monthly") {
      if (isPartial && isComplete) pinBadgeTxt = `📌 ${pinDay} ✓`;
      else if (isPartial && acc && acc.targetAmount > 0) pinBadgeTxt = `📌 ${pinDay} · ${acc.progressPct}%`;
      else if (needsAlert) pinBadgeTxt = `📌 ${pinDay} ⚠️`;
      else pinBadgeTxt = `📌 ${pinDay}`;
    }

    const pinTitle = !it.recurring
      ? (isEn ? "Pin recurring schedule" : "Fijar frecuencia de gasto")
      : (pinFreq === "monthly"
          ? (isEn ? `Monthly on day ${pinDay}` : `Mensual el día ${pinDay}`)
          : (isEn ? "Every period" : "Cada corte"));

    return { pinFreq, pinDay, effPayFreq, pinEval, acc, isComplete, isPartial, needsAlert, pinBadgeTxt, pinTitle };
  }

  function buildPinWarningHtml(it, p, meta) {
    const isEn = state.lang === "en";
    const { pinEval, effPayFreq, isComplete } = meta;
    if (!pinEval) return "";
    const natDue = formatNaturalDate(pinEval.nextDueIso, "short", state.lang);
    const natPay = formatNaturalDate(pinEval.nextPayIso, "short", state.lang);
    const freqLbl = payFreqShortLabel(effPayFreq, isEn);

    if (pinEval.needsAdvanceReserve) {
      let msg = "";
      if (pinEval.dueOnNextPay) {
        msg = isEn
          ? `⚠️ Due ${natDue}, the same day as your next ${freqLbl.toLowerCase()} pay (${natPay}). Set aside funds in advance.`
          : `⚠️ Vence el ${natDue}, el mismo día de tu próx. pago ${freqLbl.toLowerCase()} (${natPay}). Apártalo con anticipación.`;
      } else {
        const d = pinEval.daysBeforeNextPay;
        msg = isEn
          ? `⚠️ Due ${natDue} (${d}d before your next ${freqLbl.toLowerCase()} pay on ${natPay}). Reserve ahead of time.`
          : `⚠️ Vence el ${natDue} (${d}d antes de tu próx. pago ${freqLbl.toLowerCase()} del ${natPay}). Apártalo con anticipación.`;
      }
      const boxCls = isComplete ? "pin-boundary-box resolved" : "pin-boundary-box";
      return `<div class="${boxCls}"><div style="font-size:11.5px; font-weight:700; color:var(--text-main);">${esc(msg)}</div></div>`;
    }

    const infoMsg = isEn
      ? `📅 Due ${natDue} · Est. next pay (${freqLbl}): ${natPay}. You can save a partial contribution in this cut.`
      : `📅 Vence el ${natDue} · Próx. pago est. (${freqLbl}): ${natPay}. Puedes ir apartando un aporte parcial en este corte.`;
    return `<div class="pin-info-box"><span>${esc(infoMsg)}</span></div>`;
  }

  function buildPinAccHtml(it, p, meta) {
    const isEn = state.lang === "en";
    const { acc } = meta;
    if (!acc || acc.targetAmount <= 0) {
      return `<div class="hint-txt">${isEn ? "Enter a budgeted amount above to track accumulation and remaining balance." : "Ingresa un monto en Presupuestado para ver cuánto llevas acumulado y cuánto falta."}</div>`;
    }
    const barCls = acc.remaining <= 0 ? "pin-acc-fill done" : "pin-acc-fill";
    const priorNote = acc.priorAccumulated > 0
      ? (isEn ? ` (${fmtMoney(acc.priorAccumulated, p)} prev. + ${fmtMoney(acc.currentAllocation, p)} this cut)` : ` (${fmtMoney(acc.priorAccumulated, p)} prev. + ${fmtMoney(acc.currentAllocation, p)} este corte)`)
      : "";
    return (
      `<div class="pin-acc-summary">` +
        `<div class="pin-acc-metrics">` +
          `<span>${isEn ? "Accumulated:" : "Acumulado:"} <strong>${fmtMoney(acc.totalAccumulated, p)}</strong> / ${fmtMoney(acc.targetAmount, p)} (${acc.progressPct}%)${esc(priorNote)}</span>` +
          `<span style="color:${acc.remaining <= 0 ? "var(--green)" : "var(--amber)"};">${isEn ? "Remaining:" : "Falta:"} <strong>${fmtMoney(acc.remaining, p)}</strong></span>` +
        `</div>` +
        `<div class="pin-acc-track"><div class="${barCls}" style="width:${acc.progressPct}%;"></div></div>` +
      `</div>`
    );
  }

  function buildPinPartialEqText(it, p, meta) {
    const isEn = state.lang === "en";
    const { acc } = meta;
    const targetAmt = acc ? acc.targetAmount : Math.max(num(it.pinBaseBudgeted), num(it.budgeted));
    const pMode = it.pinPartialMode === "pct" ? "pct" : "amount";
    const rawNum = Math.max(0, num(it.pinPartialVal !== "" ? it.pinPartialVal : it.budgeted));
    if (pMode === "pct") {
      const calcAmt = targetAmt > 0 ? +(targetAmt * (rawNum / 100)).toFixed(2) : 0;
      return `= ${fmtMoney(calcAmt, p)}`;
    }
    const calcPct = targetAmt > 0 ? Math.round((rawNum / targetAmt) * 100) : 0;
    return targetAmt > 0 ? `(${calcPct}% ${isEn ? "of goal" : "del gasto"})` : "";
  }

  function refreshItemPinLive(it, p) {
    const meta = computeItemPinMeta(it, p);
    const btnEl = document.querySelector(`[data-pin-btn="${it.id}"]`);
    if (btnEl) {
      btnEl.textContent = meta.pinBadgeTxt;
      btnEl.title = meta.pinTitle;
      btnEl.setAttribute("aria-label", meta.pinTitle);
      btnEl.classList.toggle("boundary", it.recurring && meta.needsAlert);
      btnEl.classList.toggle("active", it.recurring && !meta.needsAlert);
    }
    const warnEl = document.querySelector(`[data-pin-warning="${it.id}"]`);
    if (warnEl) warnEl.innerHTML = buildPinWarningHtml(it, p, meta);
    const accEl = document.querySelector(`[data-pin-acc-summary="${it.id}"]`);
    if (accEl) accEl.innerHTML = buildPinAccHtml(it, p, meta);
    const eqEl = document.querySelector(`[data-pin-partial-eq="${it.id}"]`);
    if (eqEl) eqEl.textContent = buildPinPartialEqText(it, p, meta);
  }

  function computeDebtMeta(it, p) {
    const dp = getDebtProgress({
      periods: state.periods || [],
      activePeriodId: p.id,
      item: it,
      periodDate: p.date
    });
    if ((!it.debtTotal || num(it.debtTotal) === 0) && dp.debtTotal > 0) {
      it.debtTotal = dp.debtTotal.toFixed(2);
    }
    it.debtRemaining = dp.debtTotal > 0 ? dp.remaining.toFixed(2) : "";
    return dp;
  }

  function buildDebtProgressHtml(it, p, dp) {
    const isEn = state.lang === "en";
    if (!dp || dp.debtTotal <= 0) {
      return `<div class="hint-txt">${isEn ? "Enter Total Balance to deduct payments and carry remaining balance across cuts." : "Ingresa el Saldo Total para descontar abonos y arrastrar el saldo pendiente entre cortes."}</div>`;
    }
    const priorNote = dp.priorPaid > 0
      ? (isEn ? ` (${fmtMoney(dp.priorPaid, p)} prev. + ${fmtMoney(dp.currentPaid, p)} this cut)` : ` (${fmtMoney(dp.priorPaid, p)} prev. + ${fmtMoney(dp.currentPaid, p)} este corte)`)
      : "";
    const leftTxt = `${fmtMoney(dp.totalPaid, p)} / ${fmtMoney(dp.debtTotal, p)} ${isEn ? "paid" : "abonado"} (${dp.progressPct}%)${priorNote}`;
    const rightTxt = dp.isPaidOff
      ? (isEn ? "Paid off ✓" : "Liquidada ✓")
      : `${isEn ? "Remains:" : "Resta:"} ${fmtMoney(dp.remaining, p)}`;
    const barCls = dp.isPaidOff ? "pin-acc-fill done" : "pin-acc-fill";
    return (
      `<div class="pin-acc-metrics">` +
        `<span>${esc(leftTxt)}</span>` +
        `<span style="color:${dp.isPaidOff ? "var(--green)" : "var(--amber)"};">${esc(rightTxt)}</span>` +
      `</div>` +
      `<div class="pin-acc-track"><div class="${barCls}" style="width:${dp.progressPct}%;"></div></div>`
    );
  }

  function refreshDebtCatHeader(p) {
    const debtItems = (p.items || []).filter((it) => it.cat === "debt");
    let totalRem = 0;
    let hasTrackedDebt = false;
    debtItems.forEach((it) => {
      const dp = computeDebtMeta(it, p);
      if (dp.debtTotal > 0) {
        hasTrackedDebt = true;
        totalRem += dp.remaining;
      }
    });
    const catRemEl = document.querySelector("[data-debt-cat-rem]");
    if (catRemEl) {
      const isEn = state.lang === "en";
      catRemEl.classList.toggle("hidden", !hasTrackedDebt);
      catRemEl.textContent = (isEn ? "Bal:" : "Saldo:") + " " + fmtMoney(totalRem, p);
    }
  }

  function refreshDebtCardLive(it, p) {
    if (!it || it.cat !== "debt") return;
    const dp = computeDebtMeta(it, p);
    const isEn = state.lang === "en";
    const inpTotal = document.querySelector(`input[data-item="${it.id}"][data-key="debtTotal"]`);
    if (inpTotal && !inpTotal.value && dp.debtTotal > 0) {
      inpTotal.value = dp.debtTotal.toFixed(2);
    }
    const boxEl = document.querySelector(`[data-debt-rem-box="${it.id}"]`);
    if (boxEl) {
      boxEl.classList.toggle("paid-off", dp.isPaidOff);
      const lblEl = boxEl.querySelector("span:first-child");
      if (lblEl) lblEl.textContent = dp.isPaidOff ? (isEn ? "Status" : "Estado") : (isEn ? "Pending" : "Pendiente");
    }
    const valEl = document.querySelector(`[data-debt-rem-val="${it.id}"]`);
    if (valEl) {
      valEl.textContent = dp.debtTotal > 0 ? (dp.isPaidOff ? `${fmtMoney(0, p)} ✓` : fmtMoney(dp.remaining, p)) : "--";
    }
    const progEl = document.querySelector(`[data-debt-progress="${it.id}"]`);
    if (progEl) {
      progEl.innerHTML = buildDebtProgressHtml(it, p, dp);
    }
    refreshDebtCatHeader(p);
  }

  function buildSavingsSummaryHtml(it, p) {
    const isEn = state.lang === "en";
    const acc = getSavingsAccumulated({
      periods: state.periods || [],
      activePeriodId: p.id,
      item: it,
      periodDate: p.date
    });
    const balColor = acc.accumulatedBalance >= 0 ? "var(--green)" : "var(--red)";
    const netColor = acc.net >= 0 ? "var(--green)" : "var(--red)";
    const accChip = (acc.hasPrior || acc.accumulatedBalance !== 0)
      ? `<span>${isEn ? "Accumulated: " : "Saldo acumulado: "}<strong style="color:${balColor};">${fmtMoney(acc.accumulatedBalance, p)}</strong></span>`
      : "";
    return (
      `<div class="savings-summary-pills">` +
        `<span>${isEn ? "Deposits: " : "Aportes: "}<strong style="color:var(--green);">+${fmtMoney(acc.deposits, p)}</strong></span>` +
        `<span>${isEn ? "Withdrawals: " : "Retiros: "}<strong style="color:${acc.withdrawals > 0 ? "var(--amber)" : "var(--text-muted)"};">${acc.withdrawals > 0 ? "-" : ""}${fmtMoney(acc.withdrawals, p)}</strong></span>` +
      `</div>` +
      `<div class="savings-summary-pills">` +
        `<span>${isEn ? "Period Net: " : "Saldo del corte: "}<strong style="color:${netColor};">${acc.net < 0 ? "-" : ""}${fmtMoney(Math.abs(acc.net), p)}</strong></span>` +
        accChip +
      `</div>`
    );
  }

  function refreshSavingsCardLive(it, p) {
    if (!it || it.cat !== "savings") return;
    const isEn = state.lang === "en";
    const sumEl = document.querySelector(`[data-savings-summary="${it.id}"]`);
    if (sumEl) sumEl.innerHTML = buildSavingsSummaryHtml(it, p);

    const catWdrEl = document.querySelector(`[data-savings-cat-wdr]`);
    if (catWdrEl) {
      let totalWdr = 0;
      (p.items || []).filter((x) => x.cat === "savings").forEach((x) => {
        totalWdr += getSavingsItemFlow(x).withdrawals;
      });
      catWdrEl.classList.toggle("hidden", totalWdr <= 0);
      catWdrEl.textContent = (isEn ? "Withdrawals: -" : "Retiros: -") + fmtMoney(totalWdr, p);
    }
  }

  function syncExpenseCardCollapsedUi(cardEl, it) {
    if (!cardEl || !it) return;
    const isEn = state.lang === "en";
    const isClosed = !!it.cardClosed;
    const hasName = !!(it.name && it.name.trim());
    const displayItemName = hasName ? it.name.trim() : (isEn ? "Untitled item" : "Partida sin nombre");
    const toggleAria = (isClosed ? (isEn ? "Expand " : "Expandir ") : (isEn ? "Collapse " : "Contraer ")) + displayItemName;

    cardEl.classList.toggle("collapsed", isClosed);
    const chev = cardEl.querySelector(".expense-top-chev");
    if (chev) {
      chev.classList.toggle("collapsed", isClosed);
      chev.setAttribute("aria-expanded", isClosed ? "false" : "true");
      chev.setAttribute("aria-label", toggleAria);
      chev.setAttribute("title", toggleAria);
    }
    const inlineWrap = cardEl.querySelector(".expense-collapsed-inline");
    if (inlineWrap) {
      inlineWrap.setAttribute("aria-hidden", isClosed ? "false" : "true");
    }
    const colChk = cardEl.querySelector(".expense-collapsed-chk");
    if (colChk) {
      colChk.checked = !!it.paid;
      colChk.tabIndex = isClosed ? 0 : -1;
    }
    const colTitle = cardEl.querySelector(".expense-collapsed-title");
    if (colTitle) {
      colTitle.textContent = displayItemName;
      colTitle.classList.toggle("is-empty", !hasName);
      colTitle.setAttribute("aria-expanded", isClosed ? "false" : "true");
      colTitle.setAttribute("title", toggleAria);
      colTitle.tabIndex = isClosed ? 0 : -1;
    }
    const delBtn = cardEl.querySelector(".expense-top-del");
    if (delBtn) {
      delBtn.tabIndex = isClosed ? -1 : 0;
      delBtn.setAttribute("aria-hidden", isClosed ? "true" : "false");
    }
    const collapseWrap = cardEl.querySelector(`[data-item-collapse="${it.id}"]`);
    if (collapseWrap) {
      collapseWrap.classList.toggle("is-collapsed", isClosed);
      collapseWrap.setAttribute("aria-hidden", isClosed ? "true" : "false");
      if (isClosed) collapseWrap.setAttribute("inert", "");
      else collapseWrap.removeAttribute("inert");
    }
  }

  function autoSizeExpenseName(el) {
    if (!el || el.tagName !== "TEXTAREA") return;
    el.style.height = "auto";
    if (!el.scrollHeight) {
      el.style.height = "";
      return;
    }
    const borderY = Math.max(0, el.offsetHeight - el.clientHeight);
    el.style.height = `${el.scrollHeight + borderY}px`;
  }

  function syncBlockCollapseUi(blockEl, cat, isCol) {
    if (!blockEl) return;
    const chev = blockEl.querySelector(`.block-head .chev-btn[data-cat="${cat}"]`);
    if (chev) {
      chev.classList.toggle("collapsed", isCol);
      chev.setAttribute("aria-expanded", isCol ? "false" : "true");
    }
    const bodyWrap = blockEl.querySelector(`[data-block-collapse="${cat}"]`);
    if (bodyWrap) {
      bodyWrap.classList.toggle("is-collapsed", isCol);
      bodyWrap.setAttribute("aria-hidden", isCol ? "true" : "false");
      if (isCol) bodyWrap.setAttribute("inert", "");
      else bodyWrap.removeAttribute("inert");
    }
  }

  function syncCatCardsToggleBtn(blockEl, cat, p) {
    if (!blockEl || !p) return;
    const btn = blockEl.querySelector(`[data-action="toggle-cat-cards"][data-cat="${cat}"]`);
    if (!btn) return;
    const isEn = state.lang === "en";
    const catItems = (p.items || []).filter((it) => it.cat === cat);
    const { allCollapsed } = getCategoryCardsToggleState(catItems);
    const label = allCollapsed
      ? (isEn ? "Expand expenses" : "Expandir gastos")
      : (isEn ? "Collapse expenses" : "Contraer gastos");
    btn.setAttribute("aria-label", label);
    btn.setAttribute("title", label);
    const span = btn.querySelector("span");
    if (span) span.textContent = label;
    const svg = btn.querySelector("svg");
    if (svg) {
      svg.innerHTML = allCollapsed
        ? '<polyline points="7 13 12 18 17 13"/><polyline points="7 6 12 11 17 6"/>'
        : '<polyline points="7 11 12 6 17 11"/><polyline points="7 18 12 13 17 18"/>';
    }
  }

  function syncPurchasesCollapseUi(cardEl, it) {
    if (!cardEl || !it) return;
    const isOpen = !!it.purchasesOpen;
    const toggleBtn = cardEl.querySelector(`[data-action="toggle-purchases"][data-id="${it.id}"]`);
    if (toggleBtn) toggleBtn.setAttribute("aria-expanded", isOpen ? "true" : "false");
    const drawerWrap = cardEl.querySelector(`[data-purchases-collapse="${it.id}"]`);
    if (drawerWrap) {
      drawerWrap.classList.toggle("is-collapsed", !isOpen);
      drawerWrap.setAttribute("aria-hidden", isOpen ? "false" : "true");
      if (isOpen) drawerWrap.removeAttribute("inert");
      else drawerWrap.setAttribute("inert", "");
    }
  }

  function renderBlocks(p) {
    const wrap = document.getElementById("blocksContainer");
    wrap.innerHTML = "";
    const cats = ["fixed", "variable", "debt", "savings"];
    const isEn = state.lang === "en";
    const sharedLbl = isEn ? "Shared" : "Compartido";
    const ownerOpts = `<option value="shared">${sharedLbl}</option>` + (p.earners || []).map((e, i) => {
      const lbl = (e.name && e.name.trim()) ? e.name.trim() : ((isEn ? "Person " : "Persona ") + (i + 1));
      return `<option value="${e.id}">${esc(lbl)}</option>`;
    }).join("");

    const lblBud = isEn ? "Budgeted" : "Presupuestado";
    const lblReal = isEn ? "Actual" : "Real";
    const lblResp = isEn ? "Owner" : "Responsable";
    const phName = isEn ? "Expense name (e.g. Groceries)" : "Concepto del gasto (ej. Supermercado)";
    const phDebtName = isEn ? "Debt / loan (e.g. Credit Card)" : "Deuda o crédito (ej. Tarjeta / Préstamo)";
    const phSavName = isEn ? "Savings goal / fund (e.g. Emergency Fund)" : "Meta o fondo de ahorro (ej. Fondo de emergencia)";

    cats.forEach((cat) => {
      if (state.catTab !== "all" && state.catTab !== cat) return;
      const isCol = !!(state.collapsedBlocks && state.collapsedBlocks[cat]);
      const items = (p.items || []).filter((it) => it.cat === cat);
      const isSavingsCat = cat === "savings";
      const addPurchaseLbl = isSavingsCat
        ? (isEn ? "+ Movement" : "+ Movimiento")
        : (isEn ? "+ Purchase" : "+ Compra");
      let sumBud = 0;
      let sumReal = 0;
      let sumDebtRem = 0;
      let sumSavWdr = 0;
      let hasTrackedDebt = false;
      items.forEach((it) => {
        sumBud += num(it.budgeted);
        if (isSavingsCat) {
          const flow = getSavingsItemFlow(it);
          sumReal += flow.net;
          sumSavWdr += flow.withdrawals;
        } else {
          sumReal += getItemRealSpent(it);
        }
        if (cat === "debt") {
          const dp = computeDebtMeta(it, p);
          if (dp.debtTotal > 0) {
            hasTrackedDebt = true;
            sumDebtRem += dp.remaining;
          }
        }
      });
      if (isSavingsCat) sumReal = Math.max(0, +sumReal.toFixed(2));

      const debtCatRemPill = cat === "debt"
        ? `<span class="badge-soft${hasTrackedDebt ? "" : " hidden"}" data-debt-cat-rem style="background:rgba(245,158,11,0.12); color:var(--amber);">${isEn ? "Bal:" : "Saldo:"} ${fmtMoney(sumDebtRem, p)}</span>`
        : "";
      const savCatWdrPill = isSavingsCat
        ? `<span class="badge-soft${sumSavWdr > 0 ? "" : " hidden"}" data-savings-cat-wdr style="background:rgba(245,158,11,0.12); color:var(--amber);">${isEn ? "Withdrawals: -" : "Retiros: -"}${fmtMoney(sumSavWdr, p)}</span>`
        : "";

      const { hasItems, allCollapsed } = getCategoryCardsToggleState(items);
      const catCardsBtnLabel = allCollapsed
        ? (isEn ? "Expand expenses" : "Expandir gastos")
        : (isEn ? "Collapse expenses" : "Contraer gastos");
      const catCardsBtnHtml = hasItems
        ? `<button type="button" class="cat-cards-toggle-btn" data-action="toggle-cat-cards" data-cat="${cat}" aria-label="${esc(catCardsBtnLabel)}" title="${esc(catCardsBtnLabel)}">` +
            `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${allCollapsed ? '<polyline points="7 13 12 18 17 13"/><polyline points="7 6 12 11 17 6"/>' : '<polyline points="7 11 12 6 17 11"/><polyline points="7 18 12 13 17 18"/>'}</svg>` +
            `<span>${esc(catCardsBtnLabel)}</span>` +
          `</button>`
        : "";

      const card = document.createElement("div");
      card.className = "card";
      card.setAttribute("data-block-card", cat);
      card.innerHTML =
        `<div class="block-head" data-action="toggle-block" data-cat="${cat}">` +
          `<div class="block-head-row-1">` +
            `<div class="block-head-title-grp">` +
              `<button type="button" class="chev-btn${isCol ? " collapsed" : ""}" data-action="toggle-block" data-cat="${cat}" aria-expanded="${isCol ? "false" : "true"}" aria-label="${isEn ? "Toggle category" : "Contraer categoría"}">` +
                `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg>` +
              `</button>` +
              `<span class="sec-title">${esc(tr("cat_" + cat))}</span>` +
            `</div>` +
            `<button type="button" class="btn-primary block-add-btn"${cat === "fixed" ? ' id="fixedAddItemBtn"' : ""} data-action="add-item" data-cat="${cat}">+ ${isEn ? "Expense" : "Gasto"}</button>` +
          `</div>` +
          `<div class="block-head-row-2">` +
            catCardsBtnHtml +
            `<div class="block-head-summary-grp">` +
              `<span class="badge-soft" data-cat-sum="${cat}">${fmtMoney(sumReal, p)} / ${fmtMoney(sumBud, p)}</span>` +
              debtCatRemPill +
              savCatWdrPill +
            `</div>` +
          `</div>` +
        `</div>` +
        `<div class="nf-collapse block-collapse${isCol ? " is-collapsed" : ""}" data-block-collapse="${cat}" aria-hidden="${isCol ? "true" : "false"}"${isCol ? " inert" : ""}>` +
          `<div class="nf-collapse-inner">` +
          (items.length === 0 ? `<div class="hint-txt" style="padding:6px 2px;">${isEn ? "No items in this category yet." : "Sin partidas en esta categoría."}</div>` : "") +
          items.map((it) => {
            const purchases = Array.isArray(it.purchases) ? it.purchases : [];
            const hasPurchases = purchases.length > 0;
            const savFlow = isSavingsCat ? getSavingsItemFlow(it) : null;
            const realVal = isSavingsCat ? savFlow.net : getItemRealSpent(it);
            const isItemClosed = !!it.cardClosed;
            const isNewItem = lastAddedItemId === it.id && !prefersReducedMotion();

            const meta = computeItemPinMeta(it, p);
            const { pinFreq, pinDay, acc, needsAlert, pinBadgeTxt, pinTitle } = meta;

            let pinPanelHtml = "";
            if (it.pinOpen) {
              let bodyHtml = "";
              if (!it.recurring) {
                bodyHtml = `<div class="hint-txt">${isEn ? "Choose how often this expense repeats." : "Elige cómo se repetirá este gasto."}</div>`;
              } else if (pinFreq === "each") {
                bodyHtml = `<div class="pin-info-box"><span>${isEn ? "Repeats automatically in every new budget period." : "Se copiará automáticamente en cada nuevo corte."}</span></div>`;
              } else {
                const pMode = it.pinPartialMode === "pct" ? "pct" : "amount";
                const pOpen = !!it.pinPartialOpen;
                const pinPartialAnim = pOpen && consumeExpanded("pinpartial:" + it.id);
                const pInpVal = it.pinPartialVal !== "" && it.pinPartialVal != null
                  ? String(it.pinPartialVal)
                  : (pMode === "pct"
                      ? (acc && acc.targetAmount > 0 ? String(Math.round((num(it.budgeted) / acc.targetAmount) * 100)) : "")
                      : String(it.budgeted || ""));
                const remOtherCuts = acc ? Math.max(0, +(acc.targetAmount - acc.priorAccumulated).toFixed(2)) : 0;

                const partialEditorHtml = pOpen
                  ? `<div class="pin-partial-card${pinPartialAnim ? " anim-panel-enter" : ""}" data-pin-partial-card="${it.id}">` +
                      `<div style="font-size:11.5px; font-weight:800; color:var(--text-main);">${isEn ? "Flexible / partial contribution for this cut" : "Aporte flexible / parcial para este corte"}</div>` +
                      `<div class="pin-partial-row">` +
                        `<div class="view-pills">` +
                          `<button type="button" class="view-pill-btn${pMode === "amount" ? " active" : ""}" data-action="set-pin-partial-mode" data-mode="amount" data-id="${it.id}">$ ${isEn ? "Amount" : "Monto"}</button>` +
                          `<button type="button" class="view-pill-btn${pMode === "pct" ? " active" : ""}" data-action="set-pin-partial-mode" data-mode="pct" data-id="${it.id}">% ${isEn ? "of bill" : "del gasto"}</button>` +
                        `</div>` +
                        `<input type="number" min="0" step="any" class="pin-partial-inp" data-pin-partial-inp="${it.id}" value="${esc(pInpVal)}" placeholder="${pMode === "pct" ? "0–100" : "0.00"}" aria-label="${isEn ? "Partial contribution value" : "Valor del aporte parcial"}" />` +
                        `<span class="hint-txt" style="font-weight:800;" data-pin-partial-eq="${it.id}">${esc(buildPinPartialEqText(it, p, meta))}</span>` +
                        (remOtherCuts > 0
                          ? `<button type="button" class="pin-quick-btn" data-action="pin-fill-remaining" data-id="${it.id}">${acc && acc.priorAccumulated > 0 ? (isEn ? `Remaining (${fmtMoney(remOtherCuts, p)})` : `Restante (${fmtMoney(remOtherCuts, p)})`) : "100%"}</button>`
                          : "") +
                      `</div>` +
                    `</div>`
                  : "";

                bodyHtml =
                  `<div data-pin-warning="${it.id}">${buildPinWarningHtml(it, p, meta)}</div>` +
                  `<div data-pin-acc-summary="${it.id}">${buildPinAccHtml(it, p, meta)}</div>` +
                  `<div class="pin-quick-actions">` +
                    `<button type="button" class="pin-quick-btn${pOpen || it.pinDecision === "partial" ? " active" : ""}" data-action="toggle-pin-partial" data-id="${it.id}">${isEn ? "Flexible / partial contribution" : "Aporte flexible / parcial"}${pOpen ? " ▲" : " ▼"}</button>` +
                  `</div>` +
                  partialEditorHtml;
              }

              const pinOpenAnim = consumeExpanded("pin:" + it.id);
              pinPanelHtml =
                `<div class="pin-panel${pinOpenAnim ? " anim-panel-enter" : ""}" data-pin-panel="${it.id}">` +
                  `<div class="pin-panel-head">` +
                    `<span style="font-size:11.5px; font-weight:800; color:var(--accent-ink);">📌 ${isEn ? "Recurring Pin" : "Frecuencia de Pin"}</span>` +
                    `<div style="display:flex; gap:6px; align-items:center;">` +
                      (it.recurring ? `<button type="button" class="btn-secondary" style="padding:3px 8px; font-size:11px; color:var(--red);" data-action="unpin-item" data-id="${it.id}">${isEn ? "Unpin" : "Desfijar"}</button>` : "") +
                      `<button type="button" class="icon-btn" style="width:24px; height:24px; border-radius:8px; font-size:11px;" data-action="close-pin-panel" data-id="${it.id}" aria-label="${isEn ? "Close pin options" : "Cerrar opciones de pin"}">✕</button>` +
                    `</div>` +
                  `</div>` +
                  `<div class="pin-controls-row">` +
                    `<div class="view-pills">` +
                      `<button type="button" class="view-pill-btn${it.recurring && pinFreq === "each" ? " active" : ""}" data-action="set-pin-freq" data-freq="each" data-id="${it.id}">${isEn ? "Every period" : "Cada corte"}</button>` +
                      `<button type="button" class="view-pill-btn${it.recurring && pinFreq === "monthly" ? " active" : ""}" data-action="set-pin-freq" data-freq="monthly" data-id="${it.id}">${isEn ? "Monthly on day X" : "Mensual el día X"}</button>` +
                    `</div>` +
                    (it.recurring && pinFreq === "monthly"
                      ? `<label class="pin-day-wrap"><span>${isEn ? "Day" : "Día"}</span><input type="number" min="1" max="31" class="pin-num-inp" data-pin-item="${it.id}" data-key="pinDay" value="${pinDay}" aria-label="${isEn ? "Due day of month" : "Día del mes"}" /></label>`
                      : "") +
                  `</div>` +
                  bodyHtml +
                `</div>`;
            }

            const addPurchaseBtnHtml = `<button type="button" class="purchase-add-btn" data-action="add-purchase" data-id="${it.id}" title="${isSavingsCat ? (isEn ? "Add savings movement" : "Añadir movimiento de ahorro") : (isEn ? "Add individual purchase" : "Añadir compra individual")}">${addPurchaseLbl}</button>`;
            const pinBtnHtml = `<button type="button" class="rec-toggle pin-btn expense-pin-btn${it.recurring ? (needsAlert ? " boundary" : " active") : ""}" data-action="toggle-recurring" data-id="${it.id}" data-pin-btn="${it.id}" title="${esc(pinTitle)}" aria-label="${esc(pinTitle)}">${pinBadgeTxt}</button>`;
            let purchasesSectionHtml = "";
            if (hasPurchases) {
              const purchasesOpen = !!it.purchasesOpen;
              const purchasesAnim = purchasesOpen && consumeExpanded("purchases:" + it.id);
              const purchasesHeadTitle = isSavingsCat
                ? (isEn ? `Savings Movements (${purchases.length})` : `Movimientos de Ahorro (${purchases.length})`)
                : (isEn ? `Itemized Purchases (${purchases.length})` : `Compras Registradas (${purchases.length})`);
              const purchasesRowsHtml =
                `<div class="purchases-list${purchasesAnim ? " anim-collapse-open" : ""}">` +
                  purchases.map((pu) => {
                    const puKind = pu.kind === "withdrawal" ? "withdrawal" : "deposit";
                    const kindSelHtml = isSavingsCat
                      ? `<select class="select purchase-kind-sel ${puKind === "withdrawal" ? "is-withdrawal" : "is-deposit"}" data-purchase-item="${it.id}" data-purchase-id="${pu.id}" data-key="kind" aria-label="${isEn ? "Savings movement type" : "Tipo de movimiento de ahorro"}">` +
                          `<option value="deposit"${puKind === "deposit" ? " selected" : ""}>${isEn ? "Deposit (+)" : "Aporte (+)"}</option>` +
                          `<option value="withdrawal"${puKind === "withdrawal" ? " selected" : ""}>${isEn ? "Withdrawal (-)" : "Retiro / Gasto (-)"}</option>` +
                        `</select>`
                      : "";
                    return (
                      `<div class="purchase-row${isSavingsCat ? " is-savings-row" : ""}">` +
                        kindSelHtml +
                        `<input type="text" class="input purchase-note-inp" style="padding:6px 8px; font-size:12px;" data-purchase-item="${it.id}" data-purchase-id="${pu.id}" data-key="note" value="${esc(pu.note)}" placeholder="${isSavingsCat ? (isEn ? "Concept / destination" : "Concepto / destino") : (isEn ? "Store / concept" : "Comercio / detalle")}" />` +
                        `<input type="text" inputmode="decimal" class="input purchase-amount-inp" style="padding:6px 8px; font-size:12px;" data-purchase-item="${it.id}" data-purchase-id="${pu.id}" data-key="amount" value="${esc(pu.amount)}" placeholder="0.00" />` +
                        `<input type="date" class="input purchase-date-inp" style="padding:5px 7px; font-size:11.5px;" data-purchase-item="${it.id}" data-purchase-id="${pu.id}" data-key="date" value="${esc(pu.date || "")}" />` +
                        `<button type="button" class="del-item-btn purchase-del-btn" style="width:28px; height:28px;" data-action="del-purchase" data-item-id="${it.id}" data-purchase-id="${pu.id}" title="${isSavingsCat ? (isEn ? "Delete movement" : "Eliminar movimiento") : (isEn ? "Delete purchase" : "Eliminar compra")}" aria-label="${isSavingsCat ? (isEn ? "Delete movement" : "Eliminar movimiento") : (isEn ? "Delete purchase" : "Eliminar compra")}">✕</button>` +
                      `</div>`
                    );
                  }).join("") +
                `</div>`;

              purchasesSectionHtml =
                `<div class="expense-purchases-section">` +
                  `<div class="expense-purchases-bar">` +
                    `<div class="expense-purchases-bar-left">` +
                      addPurchaseBtnHtml +
                      `<button type="button" class="purchases-toggle-btn is-compact" data-action="toggle-purchases" data-id="${it.id}" aria-expanded="${purchasesOpen ? "true" : "false"}" title="${esc(purchasesHeadTitle)}">` +
                        `<svg class="purchases-chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="6 9 12 15 18 9"/></svg>` +
                        `<span>${esc(purchasesHeadTitle)}</span>` +
                      `</button>` +
                    `</div>` +
                  `</div>` +
                  `<div class="nf-collapse purchases-collapse${purchasesOpen ? "" : " is-collapsed"}" data-purchases-collapse="${it.id}" aria-hidden="${purchasesOpen ? "false" : "true"}"${purchasesOpen ? "" : " inert"}>` +
                    `<div class="nf-collapse-inner">` +
                      `<div class="purchases-drawer">${purchasesRowsHtml}</div>` +
                    `</div>` +
                  `</div>` +
                `</div>`;
            } else {
              purchasesSectionHtml =
                `<div class="expense-purchases-section">` +
                  `<div class="expense-purchases-bar">` +
                    `<div class="expense-purchases-bar-left">${addPurchaseBtnHtml}</div>` +
                  `</div>` +
                `</div>`;
            }

            let debtTrackerHtml = "";
            if (cat === "debt") {
              const dp = computeDebtMeta(it, p);
              const remStr = dp.debtTotal > 0
                ? (dp.isPaidOff ? `${fmtMoney(0, p)} ✓` : fmtMoney(dp.remaining, p))
                : "--";
              debtTrackerHtml =
                `<div class="debt-tracker-box" data-debt-tracker="${it.id}">` +
                  `<div class="debt-top-grid">` +
                    `<div class="field-grp">` +
                      `<label class="field-lbl">${isEn ? "Total Balance" : "Saldo Total"}</label>` +
                      `<input type="text" inputmode="decimal" class="input" style="background:var(--bg-subtle);" data-item="${it.id}" data-key="debtTotal" value="${esc(it.debtTotal || "")}" placeholder="0.00" aria-label="${isEn ? "Total debt balance" : "Saldo total de la deuda"}" />` +
                    `</div>` +
                    `<div class="field-grp">` +
                      `<label class="field-lbl">${isEn ? "Remaining Balance" : "Saldo Restante"}</label>` +
                      `<div class="debt-rem-box${dp.isPaidOff ? " paid-off" : ""}" data-debt-rem-box="${it.id}">` +
                        `<span style="font-size:11px; font-weight:700; color:var(--text-muted);">${dp.isPaidOff ? (isEn ? "Status" : "Estado") : (isEn ? "Pending" : "Pendiente")}</span>` +
                        `<span class="debt-rem-val" data-debt-rem-val="${it.id}">${esc(remStr)}</span>` +
                      `</div>` +
                    `</div>` +
                  `</div>` +
                  `<div class="debt-progress-wrap" data-debt-progress="${it.id}">${buildDebtProgressHtml(it, p, dp)}</div>` +
                `</div>`;
            }

            let savingsControlsHtml = "";
            if (isSavingsCat) {
              const curSavKind = it.savingsKind === "withdrawal" ? "withdrawal" : "deposit";
              if (!hasPurchases) {
                savingsControlsHtml +=
                  `<div class="savings-kind-bar">` +
                    `<span class="field-lbl">${isEn ? "Movement Type" : "Tipo de movimiento"}</span>` +
                    `<div class="view-pills">` +
                      `<button type="button" class="view-pill-btn${curSavKind === "deposit" ? " active" : ""}" data-action="set-savings-kind" data-kind="deposit" data-id="${it.id}">${isEn ? "Deposit to savings (+)" : "Aporte a ahorro (+)"}</button>` +
                      `<button type="button" class="view-pill-btn${curSavKind === "withdrawal" ? " active" : ""}" data-action="set-savings-kind" data-kind="withdrawal" data-id="${it.id}">${isEn ? "Withdrawal / Spend (-)" : "Retiro / Gasto desde ahorro (-)"}</button>` +
                    `</div>` +
                  `</div>`;
              }
              savingsControlsHtml += `<div class="savings-summary-strip" data-savings-summary="${it.id}">${buildSavingsSummaryHtml(it, p)}</div>`;
            }

            const itemBudLbl = cat === "debt"
              ? (isEn ? "Payment (Budgeted)" : "Abono Presupuestado")
              : (isSavingsCat ? (isEn ? "Goal (Budgeted)" : "Meta Presupuestada") : lblBud);
            const itemRealLbl = cat === "debt"
              ? (isEn ? "Payment (Actual)" : "Abono Real")
              : (isSavingsCat
                  ? (hasPurchases
                      ? (isEn ? "Net Flow" : "Saldo Neto")
                      : (it.savingsKind === "withdrawal" ? (isEn ? "Withdrawal" : "Monto Retiro") : (isEn ? "Deposit" : "Monto Aporte")))
                  : lblReal);
            const hasName = !!(it.name && it.name.trim());
            const displayItemName = hasName ? it.name.trim() : (isEn ? "Untitled item" : "Partida sin nombre");
            const toggleAria = (isItemClosed ? (isEn ? "Expand " : "Expandir ") : (isEn ? "Collapse " : "Contraer ")) + displayItemName;
            const namePlaceholder = cat === "debt" ? phDebtName : (isSavingsCat ? phSavName : phName);
            const headerCompactStr = (realVal < 0 ? "-" : "") + fmtMoney(Math.abs(realVal), p) + " / " + fmtMoney(num(it.budgeted), p);

            return (
              `<div class="expense-card${isItemClosed ? " collapsed" : ""}${it.paid ? " paid-done" : ""}${isNewItem ? " anim-item-enter" : ""}" data-item-card="${it.id}">` +
                `<div class="expense-top-controls">` +
                  `<button type="button" class="chev-btn expense-top-chev${isItemClosed ? " collapsed" : ""}" data-action="toggle-item-card" data-id="${it.id}" aria-expanded="${isItemClosed ? "false" : "true"}" aria-label="${esc(toggleAria)}" title="${esc(toggleAria)}">` +
                    `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg>` +
                  `</button>` +
                  `<div class="expense-collapsed-inline" aria-hidden="${isItemClosed ? "false" : "true"}">` +
                    `<input type="checkbox" class="expense-chk expense-collapsed-chk" data-item="${it.id}" data-key="paid"${it.paid ? " checked" : ""} tabindex="${isItemClosed ? "0" : "-1"}" title="${isEn ? "Paid" : "Pagado"}" aria-label="${isEn ? "Paid" : "Pagado"}" />` +
                    `<button type="button" class="expense-collapsed-title${hasName ? "" : " is-empty"}" data-action="toggle-item-card" data-id="${it.id}" aria-expanded="${isItemClosed ? "false" : "true"}" tabindex="${isItemClosed ? "0" : "-1"}" title="${esc(toggleAria)}">${esc(displayItemName)}</button>` +
                    `<span class="badge-soft expense-compact-sum" data-item-compact-sum="${it.id}">${headerCompactStr}</span>` +
                  `</div>` +
                  `<button type="button" class="del-item-btn expense-top-del" data-action="del-item" data-id="${it.id}" tabindex="${isItemClosed ? "-1" : "0"}" aria-hidden="${isItemClosed ? "true" : "false"}" title="${isEn ? "Delete item" : "Eliminar partida"}" aria-label="${isEn ? "Delete item" : "Eliminar partida"}">✕</button>` +
                `</div>` +
                `<div class="nf-collapse expense-body-collapse${isItemClosed ? " is-collapsed" : ""}" data-item-collapse="${it.id}" aria-hidden="${isItemClosed ? "true" : "false"}"${isItemClosed ? " inert" : ""}>` +
                  `<div class="nf-collapse-inner">` +
                    `<div class="expense-card-body" style="display:flex; flex-direction:column; gap:9px;">` +
                      `<div class="expense-identity-row">` +
                        `<input type="checkbox" class="expense-chk" data-item="${it.id}" data-key="paid"${it.paid ? " checked" : ""} title="${isEn ? "Paid" : "Pagado"}" aria-label="${isEn ? "Paid" : "Pagado"}" />` +
                        `<textarea rows="1" class="input expense-name-inp" data-item="${it.id}" data-key="name" placeholder="${esc(namePlaceholder)}" aria-label="${esc(namePlaceholder)}">${esc(it.name)}</textarea>` +
                        pinBtnHtml +
                      `</div>` +
                      pinPanelHtml +
                      `<div class="expense-amounts-grid">` +
                        `<div class="field-grp">` +
                          `<label class="field-lbl">${itemBudLbl}</label>` +
                          `<input type="text" inputmode="decimal" class="input" style="background:var(--bg-card);" data-item="${it.id}" data-key="budgeted" value="${esc(it.budgeted)}" placeholder="0.00" />` +
                        `</div>` +
                        `<div class="field-grp">` +
                          `<label class="field-lbl">${itemRealLbl}${hasPurchases ? " (Auto)" : ""}</label>` +
                          `<input type="text" inputmode="decimal" class="input" style="background:var(--bg-card);" data-item="${it.id}" data-key="real" value="${esc(hasPurchases ? realVal.toFixed(2) : it.real)}"${hasPurchases ? ` readonly title="${isSavingsCat ? (isEn ? "Auto-calculated from savings movements" : "Calculado desde tus movimientos de ahorro") : (isEn ? "Auto-summed from logged purchases" : "Calculado desde tus compras registradas")}"` : ""} placeholder="0.00" />` +
                        `</div>` +
                      `</div>` +
                      debtTrackerHtml +
                      savingsControlsHtml +
                      purchasesSectionHtml +
                      `<div class="expense-footer-row">` +
                        `<div class="expense-footer-owner">` +
                          `<label class="field-lbl">${lblResp}</label>` +
                          `<select class="select" style="background:var(--bg-card);" data-item="${it.id}" data-key="owner">` +
                            ownerOpts.replace(`value="${it.owner}"`, `value="${it.owner}" selected`) +
                          `</select>` +
                        `</div>` +
                        `<span class="badge-soft expense-compact-sum expense-footer-sum" data-item-compact-sum="${it.id}">${headerCompactStr}</span>` +
                      `</div>` +
                    `</div>` +
                  `</div>` +
                `</div>` +
              `</div>`
            );
          }).join("") +
          `</div>` +
        `</div>`;
      wrap.appendChild(card);
    });
    wrap.querySelectorAll("textarea.expense-name-inp").forEach(autoSizeExpenseName);
    lastAddedItemId = null;
    setupBudgetFabObserver();
  }

  function syncTopFundsKpis(p, tot) {
    const isEn = state.lang === "en";
    const projValEl = document.getElementById("projFundsVal");
    if (projValEl) projValEl.textContent = fmtMoney(tot.proj, p);
    setMetricTextWithPulse(document.getElementById("realFundsVal"), fmtMoney(tot.totalRealFunds, p), "kpiReal");

    const delta = Number(tot.actualFundsDelta) || 0;
    const deltaEl = document.getElementById("kpiRealDelta");
    if (deltaEl) {
      deltaEl.classList.remove("is-pos", "is-neg", "is-neutral");
      if (Math.abs(delta) < 0.005) {
        deltaEl.classList.add("is-neutral");
        deltaEl.textContent = `${fmtMoney(0, p)} ${tr("sumVsProj")}`;
      } else if (delta > 0) {
        deltaEl.classList.add("is-pos");
        deltaEl.textContent = `+${fmtMoney(delta, p)} ${tr("sumVsProj")}`;
      } else {
        deltaEl.classList.add("is-neg");
        deltaEl.textContent = `-${fmtMoney(Math.abs(delta), p)} ${tr("sumVsProj")}`;
      }
    }

    const realSubEl = document.getElementById("kpiRealSub");
    if (realSubEl) {
      if (tot.extraReceivedTotal > 0) {
        realSubEl.textContent = isEn
          ? `Deposit ${fmtMoney(tot.realFundsBase, p)} + extras ${fmtMoney(tot.extraReceivedTotal, p)}`
          : `Depósito ${fmtMoney(tot.realFundsBase, p)} + extras ${fmtMoney(tot.extraReceivedTotal, p)}`;
      } else {
        realSubEl.textContent = tr("kpiRealSubDefault");
      }
    }
  }

  function formatSavingsRatePct(rate) {
    const n = Number(rate) || 0;
    if (!Number.isFinite(n)) return "0%";
    return Number.isInteger(n) ? `${n}%` : `${n.toFixed(1)}%`;
  }

  function renderResultsSection(p, tot) {
    const cats = ["fixed", "variable", "debt", "savings"];
    const isEn = state.lang === "en";
    const chart = computeResultsChartSummary(tot);
    const overallPct = tot.budgeted > 0 ? Math.round((tot.realSpent / tot.budgeted) * 100) : (tot.realSpent > 0 ? 100 : 0);
    document.getElementById("resOverallBadge").textContent = tot.budgeted > 0
      ? `${overallPct}${isEn ? "% of plan used" : "% del plan usado"}`
      : (tot.realSpent > 0 ? (isEn ? "Unplanned spend" : "Gasto sin plan") : tr("donutNoEntries"));

    const barsWrap = document.getElementById("resultsCatBars");
    barsWrap.innerHTML = "";
    cats.forEach((cat) => {
      const cs = tot.catSummary[cat];
      const hasCatEntries = cs.bud > 0 || cs.real > 0;
      const pct = cs.bud > 0 ? Math.round((cs.real / cs.bud) * 100) : (cs.real > 0 ? 100 : 0);
      const barWidth = Math.min(100, pct);
      const diff = cs.bud - cs.real;
      let barColor = CAT_COLORS[cat];
      if (cat !== "savings" && cs.bud > 0) {
        if (pct > 100) barColor = "var(--red)";
        else if (pct >= 85) barColor = "var(--amber)";
      } else if (cat !== "savings" && cs.bud === 0 && cs.real > 0) {
        barColor = "var(--red)";
      }
      let statusTxt = "";
      if (!hasCatEntries) {
        statusTxt = `<span class="cat-empty-hint">${esc(tr("donutNoEntries"))}</span>`;
      } else if (cat === "savings") {
        statusTxt = cs.withdrawals > 0
          ? `${isEn ? "Net saved: " : "Ahorro neto: "}${fmtMoney(cs.real, p)} (${isEn ? "In: " : "Aportes: "}${fmtMoney(cs.deposits, p)} · ${isEn ? "Out: " : "Retiros: "}-${fmtMoney(cs.withdrawals, p)})`
          : (isEn ? "Saved: " : "Ahorrado: ") + fmtMoney(cs.real, p);
      } else if (diff >= 0) {
        statusTxt = (isEn ? "Left: " : "Disponible: ") + fmtMoney(diff, p);
      } else {
        statusTxt = (isEn ? "Over by: " : "Excedido: ") + fmtMoney(Math.abs(diff), p);
      }

      const card = document.createElement("div");
      card.className = "cat-prog-card";
      card.innerHTML =
        `<div style="display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap;">` +
          `<span style="font-size:13px; font-weight:800;">${esc(tr("cat_" + cat))}</span>` +
          `<span style="font-size:12px; font-weight:800;">${fmtMoney(cs.real, p)} / ${fmtMoney(cs.bud, p)}${hasCatEntries ? ` (${pct}%)` : ""}</span>` +
        `</div>` +
        `<div class="prog-track">` +
          `<div class="prog-fill" style="width:${barWidth}%; background:${barColor};"></div>` +
        `</div>` +
        `<div style="display:flex; justify-content:space-between; gap:8px; font-size:11px; font-weight:700; color:${hasCatEntries && diff < 0 && cat !== "savings" ? "var(--red)" : "var(--text-muted)"};">` +
          `<span>${statusTxt}</span>` +
          `<span>${tot.realSpent > 0 ? Math.round((cs.real / tot.realSpent) * 100) : 0}${isEn ? "% of total spent" : "% del gasto total"}</span>` +
        `</div>`;
      barsWrap.appendChild(card);
    });

    // Dual Donut Chart: Outer ring = Projected / Budgeted (muted tones), Inner ring = Actual scaled to same reference total (saturated)
    const scaleKeyEl = document.getElementById("resultsDonutScaleKey");
    if (scaleKeyEl) {
      scaleKeyEl.innerHTML =
        `<span class="donut-scale-item"><span class="donut-scale-swatch is-inner"></span><span>${esc(tr("donutInnerLbl"))}</span></span>` +
        `<span class="donut-scale-item"><span class="donut-scale-swatch is-outer"></span><span>${esc(tr("donutOuterLbl"))}</span></span>`;
    }

    const svg = document.getElementById("resultsDonutSvg");
    const legend = document.getElementById("resultsDonutLegend");
    const emptyHintEl = document.getElementById("resultsDonutEmptyHint");
    const centerValEl = document.getElementById("donutCenterVal");
    const centerSubEl = document.getElementById("donutCenterSub");

    if (centerValEl) centerValEl.textContent = fmtMoney(tot.realSpent, p);
    if (centerSubEl) {
      if (chart.hasAnyEntries && chart.budgeted > 0) {
        centerSubEl.classList.remove("hidden");
        centerSubEl.classList.toggle("is-over", chart.isTotalOverBudget);
        centerSubEl.textContent = `${chart.innerTotalScaledPct}% ${isEn ? "of plan" : "del plan"}`;
      } else {
        centerSubEl.classList.add("hidden");
        centerSubEl.classList.remove("is-over");
        centerSubEl.textContent = "";
      }
    }
    if (emptyHintEl) {
      emptyHintEl.textContent = tr("donutNoEntries");
      emptyHintEl.classList.toggle("hidden", chart.hasAnyEntries);
    }

    const cx = 100;
    const cy = 100;
    const outerR = 82;
    const outerW = 11;
    const outerCirc = 2 * Math.PI * outerR;
    const innerR = 62;
    const innerW = 14;
    const innerCirc = 2 * Math.PI * innerR;
    const refTotal = chart.referenceTotal;

    // Base tracks for both concentric rings
    let svgHtml =
      `<circle cx="${cx}" cy="${cy}" r="${outerR}" fill="none" stroke="var(--border)" stroke-opacity="0.48" stroke-width="${outerW}" />` +
      `<circle cx="${cx}" cy="${cy}" r="${innerR}" fill="none" stroke="var(--border)" stroke-opacity="0.6" stroke-width="${innerW}" />`;

    if (refTotal > 0) {
      // 1. Outer Ring: Projected / Budgeted allocations (light/muted tones)
      let outerOffset = 0;
      let outerOverMarks = "";
      chart.dualSegments.forEach((seg) => {
        if (seg.projected <= 0) return;
        const segLen = (seg.projected / refTotal) * outerCirc;
        svgHtml +=
          `<circle cx="${cx}" cy="${cy}" r="${outerR}" fill="none" stroke="${CAT_COLORS[seg.key]}" stroke-opacity="0.34" stroke-width="${outerW}" ` +
          `stroke-dasharray="${segLen.toFixed(2)} ${outerCirc.toFixed(2)}" ` +
          `stroke-dashoffset="${(-outerOffset).toFixed(2)}" ` +
          `transform="rotate(-90 ${cx} ${cy})" />`;
        if (seg.isOverBudget) {
          outerOverMarks +=
            `<circle cx="${cx}" cy="${cy}" r="${outerR + outerW / 2 + 2}" fill="none" stroke="var(--red)" stroke-width="2" ` +
            `stroke-dasharray="${((seg.projected / refTotal) * 2 * Math.PI * (outerR + outerW / 2 + 2)).toFixed(2)} ${(2 * Math.PI * (outerR + outerW / 2 + 2)).toFixed(2)}" ` +
            `stroke-dashoffset="${(-(outerOffset / outerCirc) * 2 * Math.PI * (outerR + outerW / 2 + 2)).toFixed(2)}" ` +
            `transform="rotate(-90 ${cx} ${cy})" />`;
        }
        outerOffset += segLen;
      });
      if (outerOverMarks) svgHtml += outerOverMarks;

      // 2. Inner Ring: Actual spend per category scaled directly against the same referenceTotal
      let innerAccumRatio = 0;
      let innerOverBorders = "";
      chart.dualSegments.forEach((seg) => {
        if (seg.actual <= 0 || innerAccumRatio >= 1) return;
        const rawRatio = seg.actual / refTotal;
        const drawRatio = Math.min(rawRatio, Math.max(0, 1 - innerAccumRatio));
        const segLen = drawRatio * innerCirc;
        const dashOffset = -(innerAccumRatio * innerCirc);
        svgHtml +=
          `<circle cx="${cx}" cy="${cy}" r="${innerR}" fill="none" stroke="${CAT_COLORS[seg.key]}" stroke-width="${innerW}" ` +
          `stroke-dasharray="${segLen.toFixed(2)} ${innerCirc.toFixed(2)}" ` +
          `stroke-dashoffset="${dashOffset.toFixed(2)}" ` +
          `transform="rotate(-90 ${cx} ${cy})" />`;
        if (seg.isOverBudget) {
          // Flag over-budget category segment explicitly with a crisp red edge indicator
          innerOverBorders +=
            `<circle cx="${cx}" cy="${cy}" r="${innerR + innerW / 2 + 1.5}" fill="none" stroke="var(--red)" stroke-width="2.2" ` +
            `stroke-dasharray="${(drawRatio * 2 * Math.PI * (innerR + innerW / 2 + 1.5)).toFixed(2)} ${(2 * Math.PI * (innerR + innerW / 2 + 1.5)).toFixed(2)}" ` +
            `stroke-dashoffset="${(-(innerAccumRatio * 2 * Math.PI * (innerR + innerW / 2 + 1.5))).toFixed(2)}" ` +
            `transform="rotate(-90 ${cx} ${cy})" />`;
        }
        innerAccumRatio += rawRatio;
      });
      if (innerOverBorders) svgHtml += innerOverBorders;

      // Outer dashed alert halo if total actual spend exceeds total budgeted plan
      if (chart.isTotalOverBudget) {
        svgHtml +=
          `<circle cx="${cx}" cy="${cy}" r="${outerR + outerW / 2 + 4.5}" fill="none" stroke="var(--red)" stroke-width="1.8" stroke-dasharray="5 4" stroke-opacity="0.9" />`;
      }
    }
    svg.innerHTML = svgHtml;

    const shortNames = {
      fixed: isEn ? "Fixed" : "Fijos",
      variable: isEn ? "Variable" : "Variables",
      debt: isEn ? "Debt" : "Deudas",
      savings: isEn ? "Savings" : "Ahorros"
    };
    const catLegendHtml = chart.dualSegments.map((seg) => {
      const cls = `legend-item${seg.isOverBudget ? " is-over" : ""}${!seg.hasEntries ? " is-empty" : ""}`;
      const rightHtml = !seg.hasEntries
        ? `<span class="legend-empty-lbl">${esc(tr("donutNoEntries"))}</span>`
        : seg.isOverBudget
          ? `<span class="legend-meta"><span style="color:var(--red);">${seg.actualPctOfRef}%</span><span class="legend-over-tag">+${fmtMoney(seg.overBy, p)}</span></span>`
          : `<span class="legend-meta" style="color:var(--text-muted);">${seg.actualPctOfRef}% / ${seg.outerPct}%</span>`;
      return (
        `<div class="${cls}">` +
          `<div style="display:flex; align-items:center; gap:6px; min-width:0;">` +
            `<span class="legend-dots-pair" aria-hidden="true">` +
              `<span class="legend-dot" style="background:${CAT_COLORS[seg.key]};"></span>` +
              `<span class="legend-dot legend-dot-outer" style="background:${CAT_COLORS[seg.key]};"></span>` +
            `</span>` +
            `<span style="overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${shortNames[seg.key]}</span>` +
          `</div>` +
          rightHtml +
        `</div>`
      );
    }).join("");
    const remVsPlanLegend = Number(tot.remainingVsPlan) || 0;
    const isRemOver = remVsPlanLegend < -0.004;
    const remPctLabel = chart.referenceTotal > 0 ? Math.round((chart.remaining / chart.referenceTotal) * 100) : 0;
    const remValueHtml = isRemOver
      ? `<span style="color:var(--red); white-space:nowrap;">-${fmtMoney(Math.abs(remVsPlanLegend), p)} · ${tot.variancePct > 0 ? `+${tot.variancePct}%` : (isEn ? "Over" : "Excedido")}</span>`
      : `<span style="color:var(--text-muted); white-space:nowrap;">${fmtMoney(chart.remaining, p)} · ${remPctLabel}%</span>`;
    const remLegendHtml =
      `<div class="legend-item legend-item-remaining${isRemOver ? " is-over" : ""}">` +
        `<div style="display:flex; align-items:center; gap:6px; min-width:0;">` +
          `<span class="legend-dot legend-dot-remaining"${isRemOver ? ` style="background:var(--red);"` : ""}></span>` +
          `<span style="overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${isEn ? "Remaining vs. Plan" : "Restante vs. Plan"}</span>` +
        `</div>` +
        remValueHtml +
      `</div>`;
    const legendColHdrHtml =
      `<div class="legend-col-hdr">` +
        `<span>${isEn ? "Category" : "Categoría"}</span>` +
        `<span>${esc(tr("donutLegendColHdr"))}</span>` +
      `</div>`;
    legend.innerHTML = legendColHdrHtml + catLegendHtml + remLegendHtml;

    // 4-Row Summary Grid (no duplicate numbers):
    // Row 1: Projected Funds | Actual Funds (with delta directly underneath)
    // Row 2: Budgeted        | Actual Spend
    // Row 3: Remaining vs Plan | Free Balance
    // Row 4: Savings Rate    | Variance / Status
    const fundsDelta = Number(tot.actualFundsDelta) || 0;
    const fundsDeltaCls = Math.abs(fundsDelta) < 0.005 ? "is-neutral" : (fundsDelta > 0 ? "is-pos" : "is-neg");
    const fundsDeltaStr = Math.abs(fundsDelta) < 0.005
      ? `${fmtMoney(0, p)} ${tr("sumVsProj")}`
      : `${fundsDelta > 0 ? "+" : "-"}${fmtMoney(Math.abs(fundsDelta), p)} ${tr("sumVsProj")}`;
    const actFundsSub = tot.extraReceivedTotal > 0
      ? (isEn
          ? `Deposit ${fmtMoney(tot.realFundsBase, p)} + extras ${fmtMoney(tot.extraReceivedTotal, p)}`
          : `Depósito ${fmtMoney(tot.realFundsBase, p)} + extras ${fmtMoney(tot.extraReceivedTotal, p)}`)
      : tr("kpiRealSubDefault");

    const remVsPlan = Number(tot.remainingVsPlan) || 0;
    const remColor = remVsPlan >= 0 ? "var(--green)" : "var(--red)";
    const freeColor = tot.freeBalance >= 0 ? "var(--green)" : "var(--red)";
    const savActual = tot.catSummary.savings.real;
    const savRateStr = formatSavingsRatePct(tot.savingsRate);
    const savSubHtml = tot.totalRealFunds <= 0
      ? `<div class="final-metric-sub">${esc(tr("sumSavRateEmpty"))}</div>`
      : tot.savingsWithdrawals > 0
        ? `<div class="final-metric-sub">${fmtMoney(savActual, p)} ${isEn ? "net" : "neto"} · ${isEn ? "Out:" : "Retiros:"} -${fmtMoney(tot.savingsWithdrawals, p)}</div>`
        : `<div class="final-metric-sub">${fmtMoney(savActual, p)} ${isEn ? "of actual funds" : "de fondos reales"}</div>`;

    const statusKey = tot.varianceStatus || "no_plan";
    const statusLabelMap = {
      under: tr("statusUnderPlan"),
      on_plan: tr("statusOnPlan"),
      over: tr("statusOverPlan"),
      no_plan: tr("statusNoPlan")
    };
    const statusLabel = statusLabelMap[statusKey] || tr("statusNoPlan");
    const statusSubTxt = statusKey === "no_plan"
      ? tr("donutNoEntries")
      : tot.budgeted <= 0
        ? (isEn ? "Spend recorded with $0 plan" : "Gasto sin presupuesto asignado")
        : tot.variancePct > 0
          ? (isEn ? `+${tot.variancePct}% above planned budget` : `+${tot.variancePct}% sobre el presupuesto`)
          : tot.variancePct < 0
            ? (isEn ? `${Math.abs(tot.variancePct)}% below planned budget` : `${Math.abs(tot.variancePct)}% por debajo del plan`)
            : (isEn ? "100% matched to plan" : "100% alineado al plan");

    document.getElementById("finalMetricsStrip").innerHTML =
      // Row 1
      `<div class="final-metric-box">` +
        `<div class="kpi-lbl">${esc(tr("sumProjFunds"))}</div>` +
        `<div class="final-metric-val">${fmtMoney(tot.proj, p)}</div>` +
        `<div class="final-metric-sub">${esc(tr("sumProjSub"))}</div>` +
      `</div>` +
      `<div class="final-metric-box">` +
        `<div class="kpi-lbl">${esc(tr("sumActFunds"))}</div>` +
        `<div class="final-metric-val" style="color:var(--green);">${fmtMoney(tot.totalRealFunds, p)}</div>` +
        `<div class="final-metric-delta ${fundsDeltaCls}">${fundsDeltaStr}</div>` +
        `<div class="final-metric-sub">${esc(actFundsSub)}</div>` +
      `</div>` +
      // Row 2
      `<div class="final-metric-box">` +
        `<div class="kpi-lbl">${esc(tr("sumBudgeted"))}</div>` +
        `<div class="final-metric-val">${fmtMoney(tot.budgeted, p)}</div>` +
        `<div class="final-metric-sub">${esc(tr("sumBudgetedSub"))}</div>` +
      `</div>` +
      `<div class="final-metric-box">` +
        `<div class="kpi-lbl">${esc(tr("sumActSpend"))}</div>` +
        `<div class="final-metric-val" style="color:var(--accent-ink);">${fmtMoney(tot.realSpent, p)}</div>` +
        `<div class="final-metric-sub">${esc(tr("sumActSpendSub"))}</div>` +
      `</div>` +
      // Row 3
      `<div class="final-metric-box">` +
        `<div class="kpi-lbl">${esc(tr("sumRemPlan"))}</div>` +
        `<div class="final-metric-val" style="color:${remColor};">${remVsPlan < 0 ? "-" : ""}${fmtMoney(Math.abs(remVsPlan), p)}</div>` +
        `<div class="final-metric-sub">${esc(tr("sumRemPlanSub"))}</div>` +
      `</div>` +
      `<div class="final-metric-box">` +
        `<div class="kpi-lbl">${esc(tr("sumFreeBal"))}</div>` +
        `<div class="final-metric-val" style="color:${freeColor};">${tot.freeBalance < 0 ? "-" : ""}${fmtMoney(Math.abs(tot.freeBalance), p)}</div>` +
        `<div class="final-metric-sub">${esc(tr("sumFreeBalSub"))}</div>` +
      `</div>` +
      // Row 4
      `<div class="final-metric-box">` +
        `<div class="kpi-lbl">${esc(tr("sumSavRate"))}</div>` +
        `<div class="final-metric-val" style="color:var(--green);">${savRateStr}</div>` +
        savSubHtml +
      `</div>` +
      `<div class="final-metric-box">` +
        `<div class="kpi-lbl">${esc(tr("sumVarStatus"))}</div>` +
        `<div><span class="status-badge is-${statusKey}">${esc(statusLabel)}</span></div>` +
        `<div class="final-metric-sub">${esc(statusSubTxt)}</div>` +
      `</div>`;

    const notesListEl = document.getElementById("insightsNotesList");
    if (notesListEl) {
      const notes = buildInsightsNotes(tot, chart, state.lang, (v) => fmtMoney(v, p));
      notesListEl.innerHTML = notes.map((n) =>
        `<div class="insights-note-item is-${esc(n.tone || "neutral")}">` +
          `<div class="insights-note-label">${esc(n.label)}</div>` +
          `<div class="insights-note-text">${esc(n.text)}</div>` +
        `</div>`
      ).join("");
    }
  }

  function updateVeRateDisplay(p, tot) {
    const veBar = document.getElementById("veRateBar");
    if (!veBar) return;
    const effC = effectiveCountry(p, state.defaultCountry);
    const effCurr = effectiveCurrency(p, state.defaultCurrency);
    const isEn = state.lang === "en";
    if (effC === "VE" || effCurr === "VES") {
      veBar.classList.remove("hidden");
      const bcv = num(p.veBcv), par = num(p.vePar);
      const gapBadge = document.getElementById("veGapBadge");
      const out = document.getElementById("veCompareOut");
      if (bcv > 0 && par > 0) {
        const gapPct = ((par - bcv) / bcv) * 100;
        gapBadge.textContent = (isEn ? "Gap: " : "Brecha: ") + gapPct.toFixed(1) + "%";
      } else {
        gapBadge.textContent = isEn ? "Quick Reference" : "Referencia Rápida";
      }
      if (bcv > 0 && tot.proj > 0) {
        const bsAmt = effCurr === "VES" ? tot.proj : tot.proj * bcv;
        const eqUsdBcv = bsAmt / bcv;
        const eqUsdPar = par > 0 ? bsAmt / par : 0;
        out.textContent = (isEn ? "Equivalent: Bs. " : "Equivalente: Bs. ") + bsAmt.toFixed(2) +
          (isEn ? " | At BCV: $" : " | A BCV: $") + eqUsdBcv.toFixed(2) +
          (par > 0 ? ((isEn ? " | At Parallel: $" : " | A Paralelo: $") + eqUsdPar.toFixed(2)) : "");
      } else {
        out.textContent = isEn
          ? "Enter BCV / Euro / Parallel rates to calculate local equivalents."
          : "Ingresa tasas BCV / Euro / Paralelo para calcular equivalencias o precios de cobro.";
      }
    } else {
      veBar.classList.add("hidden");
    }
  }

  function updateBudgetLiveMetrics() {
    const p = activePeriod();
    if (!p) return;
    const isEn = state.lang === "en";
    const tot = calcTotals(p, state.defaultCountry);

    (p.earners || []).forEach((e) => {
      const res = calcEarner(e, p, state.defaultCountry);
      const netPill = document.querySelector(`[data-earner-net-pill="${e.id}"]`);
      if (netPill) netPill.textContent = fmtMoney(res.net, p);
      const h1EqEl = document.querySelector(`[data-earner-h1-eq="${e.id}"]`);
      if (h1EqEl) h1EqEl.textContent = formatHoursHint(e.hours1);
      const h2EqEl = document.querySelector(`[data-earner-h2-eq="${e.id}"]`);
      if (h2EqEl) h2EqEl.textContent = formatHoursHint(e.hours2);
      const bonusEqEl = document.querySelector(`[data-earner-bonus-eq="${e.id}"]`);
      if (bonusEqEl) bonusEqEl.textContent = e.bonusMode === "unit" ? ("= " + fmtMoney(calcEarnerExtra(e), p)) : "";
      const hrsSumEl = document.querySelector(`[data-earner-hours-sum="${e.id}"]`);
      if (hrsSumEl) hrsSumEl.textContent = formatHoursSummary(e, res, isEn);
      const grossEl = document.querySelector(`[data-earner-gross="${e.id}"]`);
      if (grossEl) grossEl.textContent = (isEn ? "Gross: " : "Bruto: ") + fmtMoney(res.gross, p);
      const netEl = document.querySelector(`[data-earner-net="${e.id}"]`);
      if (netEl) netEl.textContent = (isEn ? "Net: " : "Neto: ") + fmtMoney(res.net, p);
      const fitEl = document.querySelector(`[data-earner-fit="${e.id}"]`);
      if (fitEl) fitEl.textContent = "-" + fmtMoney(res.fit, p);
      const ssEl = document.querySelector(`[data-earner-ss="${e.id}"]`);
      if (ssEl) ssEl.textContent = "-" + fmtMoney(res.ss, p);
      const medEl = document.querySelector(`[data-earner-med="${e.id}"]`);
      if (medEl) medEl.textContent = "-" + fmtMoney(res.med, p);
      const sitEl = document.querySelector(`[data-earner-sit="${e.id}"]`);
      if (sitEl) sitEl.textContent = "-" + fmtMoney(res.sit, p);
    });

    const extBadge = document.getElementById("extraTotalBadge");
    if (extBadge) extBadge.textContent = "Extra: " + fmtMoney(tot.extraTotal, p);

    const mainPill = document.getElementById("calcMainSummaryPill");
    if (mainPill && state.payrollClosed) {
      mainPill.textContent = (isEn ? "Net: " : "Neto: ") + fmtMoney(tot.payrollNet + tot.extraTotal, p);
    }

    ["fixed", "variable", "debt", "savings"].forEach((cat) => {
      const cs = tot.catSummary[cat];
      const catPill = document.querySelector(`[data-cat-sum="${cat}"]`);
      if (catPill) catPill.textContent = fmtMoney(cs.real, p) + " / " + fmtMoney(cs.bud, p);
    });
    (p.items || []).forEach((it) => {
      const realVal = it.cat === "savings" ? getSavingsItemFlow(it).net : getItemRealSpent(it);
      if (Array.isArray(it.purchases) && it.purchases.length > 0) {
        const realInp = document.querySelector(`input[data-item="${it.id}"][data-key="real"]`);
        if (realInp) realInp.value = realVal.toFixed(2);
      }
      document.querySelectorAll(`[data-item-compact-sum="${it.id}"]`).forEach((compactSumEl) => {
        const compactRealStr = (realVal < 0 ? "-" : "") + fmtMoney(Math.abs(realVal), p);
        compactSumEl.textContent = compactRealStr + " / " + fmtMoney(num(it.budgeted), p);
      });
      if (it.cat === "debt") {
        refreshDebtCardLive(it, p);
      } else if (it.cat === "savings") {
        refreshSavingsCardLive(it, p);
      }
    });

    syncTopFundsKpis(p, tot);
    syncStickyPeriodBar(p, tot);

    updateVeRateDisplay(p, tot);
    renderSplit(p);
    renderResultsSection(p, tot);
  }

  function renderBudget() {
    const hasPeriods = state.periods && state.periods.length > 0;
    document.getElementById("budgetEmptyCard").classList.toggle("hidden", hasPeriods);
    document.getElementById("budgetDataWrap").classList.toggle("hidden", !hasPeriods);
    if (!hasPeriods) {
      setPeriodPickerOpen(false);
      syncBudgetFabVisibility();
      syncFloatingMenuVisibility();
      return;
    }

    syncBudgetSubTabsUi();
    syncPeriodsOrder();
    syncCrossPeriodDebtsAndSavings(state.periods, { tombstones: state.tombstones });
    const isEn = state.lang === "en";
    const p = activePeriod();
    const tot = calcTotals(p, state.defaultCountry);

    syncPeriodPickerDisplay(p);
    syncStickyPeriodBar(p, tot);
    const menuEl = document.getElementById("periodSelectMenu");
    if (menuEl) {
      const untitled = isEn ? "Untitled Budget" : "Presupuesto Sin Título";
      const checkSvg = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>`;
      menuEl.innerHTML = state.periods.map((per) => {
        const natDate = formatNaturalDate(per.date, "short", state.lang);
        const rawTitle = (per.title || "").trim();
        const titleStr = rawTitle || untitled;
        const isSel = per.id === p.id;
        return `<button type="button" class="period-picker-option${isSel ? " is-active" : ""}" role="option" data-action="select-period" data-id="${esc(per.id)}" aria-selected="${isSel ? "true" : "false"}">` +
          `<span class="period-picker-opt-main">` +
            `<span class="period-picker-opt-date">${esc(natDate)}</span>` +
            `<span class="period-picker-opt-title">${esc(titleStr)}</span>` +
          `</span>` +
          (isSel ? `<span class="period-picker-opt-check">${checkSvg}</span>` : "") +
        `</button>`;
      }).join("");
    }

    document.getElementById("periodDateInp").value = p.date || "";
    document.getElementById("periodDateNaturalTxt").textContent = formatNaturalDate(p.date, "short", state.lang);
    document.getElementById("periodTitleInp").value = p.title || "";
    document.getElementById("countryRuleSel").value = p.countryRule || "";
    document.getElementById("budgetCurrSel").value = p.currency || "";
    document.getElementById("fxRateInp").value = p.fxRate || "";
    document.getElementById("syncPayrollChk").checked = !!p.syncPayroll;

    const periodCardEl = document.getElementById("tourCardPeriod");
    if (periodCardEl && lastCreatedPeriodId === p.id && !prefersReducedMotion()) {
      lastCreatedPeriodId = null;
      periodCardEl.classList.remove("anim-cut-enter");
      const raf = typeof window !== "undefined" && window.requestAnimationFrame
        ? window.requestAnimationFrame.bind(window)
        : (fn) => setTimeout(fn, 16);
      raf(() => { periodCardEl.classList.add("anim-cut-enter"); });
    }
    if (prevAnimatedPeriodId && prevAnimatedPeriodId !== p.id && normalizeBudgetSubTab(state.budgetSubTab) === "insights") {
      const raf = typeof window !== "undefined" && window.requestAnimationFrame
        ? window.requestAnimationFrame.bind(window)
        : (fn) => setTimeout(fn, 16);
      raf(() => { triggerInsightsChartAnim(); });
    }
    prevAnimatedPeriodId = p.id;

    const mainClosed = !!state.payrollClosed;
    const payrollEl = document.getElementById("payrollBody");
    payrollEl.classList.toggle("hidden", mainClosed);
    if (!mainClosed && consumeExpanded("calc:main")) payrollEl.classList.add("anim-collapse-open");
    else if (mainClosed) payrollEl.classList.remove("anim-collapse-open");
    document.getElementById("chevCalcMain").classList.toggle("collapsed", mainClosed);
    const mainPill = document.getElementById("calcMainSummaryPill");
    if (mainClosed) {
      mainPill.textContent = (isEn ? "Net: " : "Neto: ") + fmtMoney(tot.payrollNet + tot.extraTotal, p);
      mainPill.classList.remove("hidden");
    } else {
      mainPill.classList.add("hidden");
    }

    const regClosed = !!state.calcRegionClosed;
    const regionSubEl = document.getElementById("regionSubBody");
    regionSubEl.classList.toggle("hidden", regClosed);
    if (!regClosed && consumeExpanded("calc:region")) regionSubEl.classList.add("anim-collapse-open");
    else if (regClosed) regionSubEl.classList.remove("anim-collapse-open");
    document.getElementById("chevCalcRegion").classList.toggle("collapsed", regClosed);
    const effC = effectiveCountry(p, state.defaultCountry);
    const effCurr = effectiveCurrency(p, state.defaultCurrency);
    const isInherited = !p.countryRule && !p.currency;
    document.getElementById("regionSummaryPill").textContent =
      getCountryName(effC, state.lang) + " • " + effCurr + (isInherited ? (isEn ? " (Default)" : " (Global)") : "");

    const extClosed = !!state.calcExtraClosed;
    const extraSubEl = document.getElementById("extraSubBody");
    extraSubEl.classList.toggle("hidden", extClosed);
    if (!extClosed && consumeExpanded("calc:extra")) extraSubEl.classList.add("anim-collapse-open");
    else if (extClosed) extraSubEl.classList.remove("anim-collapse-open");
    document.getElementById("chevCalcExtra").classList.toggle("collapsed", extClosed);

    if (effC === "VE" || effCurr === "VES") {
      document.getElementById("veBcvInp").value = p.veBcv || "";
      document.getElementById("veEurInp").value = p.veEur || "";
      document.getElementById("veParInp").value = p.vePar || "";
    }
    updateVeRateDisplay(p, tot);

    renderEarners(p);
    renderExtras(p);

    syncTopFundsKpis(p, tot);

    renderSplit(p);
    renderBlocks(p);
    renderResultsSection(p, tot);
  }

  function renderHistory() {
    const box = document.getElementById("historyList");
    const bulkBar = document.getElementById("histBulkBar");
    const btnSel = document.getElementById("btnHistSelectTxt");
    const emptySlate = document.getElementById("histEmptySlate");
    const explorerCtrl = document.getElementById("histExplorerControls");
    const totalPill = document.getElementById("histTotalCountPill");
    const hasPeriods = state.periods && state.periods.length > 0;
    const isEn = state.lang === "en";

    if (totalPill) totalPill.textContent = String(state.periods.length);
    if (!hasPeriods) histSelectMode = false;
    if (explorerCtrl) explorerCtrl.classList.toggle("hidden", !hasPeriods);
    if (btnSel) {
      btnSel.classList.toggle("hidden", !hasPeriods);
      btnSel.textContent = histSelectMode ? tr("histCancel") : tr("histSelect");
    }
    if (emptySlate) emptySlate.classList.toggle("hidden", hasPeriods);

    const vMode = state.histViewMode || "folders";
    const bFolders = document.getElementById("btnViewFolders");
    const bList = document.getElementById("btnViewList");
    const bGrid = document.getElementById("btnViewGrid");
    if (bFolders) {
      bFolders.textContent = isEn ? "Month Folders" : "Carpetas por Mes";
      bFolders.classList.toggle("active", vMode === "folders");
    }
    if (bList) {
      bList.textContent = isEn ? "List" : "Lista";
      bList.classList.toggle("active", vMode === "list");
    }
    if (bGrid) {
      bGrid.textContent = isEn ? "Grid" : "Miniatura";
      bGrid.classList.toggle("active", vMode === "grid");
    }

    const sortSel = document.getElementById("histSortSel");
    if (sortSel) sortSel.value = state.histSortBy || "date";
    const sortDirBtn = document.getElementById("btnHistSortDir");
    if (sortDirBtn) sortDirBtn.textContent = (state.histSortDir || "desc") === "asc" ? "↑" : "↓";
    const detChk = document.getElementById("histShowDetailsChk");
    if (detChk) detChk.checked = state.histShowDetails !== false;

    const validIds = {};
    state.periods.forEach((per) => { validIds[per.id] = true; });
    Object.keys(histSelectedIds).forEach((k) => {
      if (!validIds[k]) delete histSelectedIds[k];
    });

    const selectedCount = Object.keys(histSelectedIds).filter((k) => !!histSelectedIds[k]).length;
    if (bulkBar) {
      bulkBar.classList.toggle("hidden", !histSelectMode || !hasPeriods);
      document.getElementById("histSelCountPill").textContent = selectedCount + (isEn ? " selected" : " seleccionados");
      const btnDel = document.getElementById("btnHistDelSel");
      btnDel.disabled = selectedCount === 0;
      btnDel.textContent = tr("histDeleteSel") + " (" + selectedCount + ")";
      const allSelected = state.periods.length > 0 && selectedCount === state.periods.length;
      document.getElementById("btnHistSelAll").textContent = allSelected ? tr("histDeselectAll") : tr("histSelectAll");
    }

    box.innerHTML = "";
    if (!hasPeriods) return;

    const q = (histSearchQuery || "").toLowerCase().trim();
    const filtered = state.periods.filter((per) => {
      if (!q) return true;
      const ym = (per.date || "").slice(0, 7);
      const mLabel = formatMonthLabel(ym, state.lang).toLowerCase();
      const natD = formatNaturalDate(per.date, "short", state.lang).toLowerCase();
      const natSlash = formatNaturalDate(per.date, "slash", state.lang).toLowerCase();
      const effC = getCountryName(effectiveCountry(per, state.defaultCountry), state.lang).toLowerCase();
      const hay = ((per.title || "") + " " + (per.date || "") + " " + natD + " " + natSlash + " " + mLabel + " " + effC + " " + effectiveCurrency(per, state.defaultCurrency)).toLowerCase();
      return hay.indexOf(q) !== -1;
    });

    const sortBy = state.histSortBy || "date";
    const dirMult = (state.histSortDir || "desc") === "asc" ? 1 : -1;
    filtered.sort((a, b) => {
      if (sortBy === "name") {
        return String(a.title || "").localeCompare(String(b.title || "")) * dirMult;
      } else if (sortBy === "amount") {
        return (toBaseCurrency(calcTotals(a, state.defaultCountry).proj, a, state.defaultCurrency).val -
                toBaseCurrency(calcTotals(b, state.defaultCountry).proj, b, state.defaultCurrency).val) * dirMult;
      }
      return String(a.date || "").localeCompare(String(b.date || "")) * dirMult;
    });

    if (filtered.length === 0) {
      box.innerHTML = `<div class="empty-slate"><div style="font-size:13.5px; font-weight:800;">${isEn ? "No matching budgets found" : "No se encontraron presupuestos con esa búsqueda"}</div></div>`;
      return;
    }

    const showDetails = state.histShowDetails !== false;

    function buildCutRowHtml(per) {
      const tot = calcTotals(per, state.defaultCountry);
      const isSel = histSelectMode && !!histSelectedIds[per.id];
      const natDate = formatNaturalDate(per.date, "short", state.lang);
      const effC = effectiveCountry(per, state.defaultCountry);
      const effCurr = effectiveCurrency(per, state.defaultCurrency);
      const chkHtml = histSelectMode
        ? `<input type="checkbox" data-action="toggle-hist-item" data-id="${per.id}"${isSel ? " checked" : ""} style="width:18px;height:18px;accent-color:var(--accent);" />`
        : "";
      const actionBtnHtml = histSelectMode
        ? ""
        : `<button type="button" class="btn-primary" style="padding:6px 12px;" data-action="open-period" data-id="${per.id}">${isEn ? "Open" : "Abrir"}</button>`;
      const subInfo = showDetails
        ? `<div class="hint-txt">${esc(natDate)} • ${esc(getCountryName(effC, state.lang))} (${effCurr}) • ${isEn ? "Spent: " : "Gastado: "}${fmtMoney(tot.realSpent, per)}</div>`
        : `<div class="hint-txt">${esc(natDate)}</div>`;
      const selAttrs = histSelectMode ? ` style="cursor:pointer; background:var(--bg-card);" data-action="toggle-hist-item" data-id="${per.id}"` : ` style="background:var(--bg-card);"`;
      return (
        `<div class="hist-row${isSel ? " selected" : ""}"${selAttrs}>` +
          `<div style="display:flex; align-items:center; gap:10px; min-width:0; flex:1;">` +
            chkHtml +
            `<div style="min-width:0;">` +
              `<div style="font-weight:800; font-size:13.5px; word-break:break-word;">${esc(per.title || (isEn ? "Untitled Budget" : "Presupuesto Sin Título"))}</div>` +
              subInfo +
            `</div>` +
          `</div>` +
          `<div style="display:flex; align-items:center; gap:10px;">` +
            `<span style="font-weight:800; font-size:13px; color:var(--accent-ink);">${fmtMoney(tot.proj, per)}</span>` +
            actionBtnHtml +
          `</div>` +
        `</div>`
      );
    }

    if (vMode === "folders") {
      const groups = {};
      const order = [];
      filtered.forEach((per) => {
        const ym = (per.date && per.date.length >= 7) ? per.date.slice(0, 7) : "sin-fecha";
        if (!groups[ym]) {
          groups[ym] = [];
          order.push(ym);
        }
        groups[ym].push(per);
      });

      order.forEach((ym) => {
        const list = groups[ym];
        const isClosed = !!(state.collapsedMonths && state.collapsedMonths[ym]);
        let mProj = 0, mSpent = 0, hasMissingFx = false;
        list.forEach((itemP) => {
          const t = calcTotals(itemP, state.defaultCountry);
          const cProj = toBaseCurrency(t.proj, itemP, state.defaultCurrency);
          const cSpent = toBaseCurrency(t.realSpent, itemP, state.defaultCurrency);
          mProj += cProj.val;
          mSpent += cSpent.val;
          if (cProj.missingFx) hasMissingFx = true;
        });

        const folder = document.createElement("div");
        folder.className = "folder-card";
        const fxNote = hasMissingFx ? (isEn ? " (set FX rate)" : " (sin tasa FX)") : "";
        const detailsBadge = showDetails
          ? `<div class="hint-txt">${list.length}${isEn ? " cuts" : " cortes"} • ${isEn ? "Income: " : "Ingresos: "}${fmtBaseMoney(mProj)} • ${isEn ? "Spent: " : "Gastado: "}${fmtBaseMoney(mSpent)}${fxNote}</div>`
          : `<div class="hint-txt">${list.length}${isEn ? " cuts" : " cortes"}</div>`;

        const folderOpenAnim = !isClosed && consumeExpanded("month:" + ym);
        folder.innerHTML =
          `<div class="folder-head" data-action="toggle-month-folder" data-ym="${esc(ym)}">` +
            `<div style="display:flex; align-items:center; gap:10px; min-width:0; flex:1;">` +
              `<div class="folder-icon-box">` +
                `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>` +
              `</div>` +
              `<div style="min-width:0;">` +
                `<div style="font-size:14px; font-weight:800;">${esc(formatMonthLabel(ym, state.lang))}</div>` +
                detailsBadge +
              `</div>` +
            `</div>` +
            `<button type="button" class="chev-btn${isClosed ? " collapsed" : ""}" data-action="toggle-month-folder" data-ym="${esc(ym)}" aria-label="Toggle month folder">` +
              `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg>` +
            `</button>` +
          `</div>` +
          `<div class="folder-body${isClosed ? " hidden" : (folderOpenAnim ? " anim-collapse-open" : "")}">` +
            list.map(buildCutRowHtml).join("") +
          `</div>`;
        box.appendChild(folder);
      });
    } else if (vMode === "grid") {
      const gridWrap = document.createElement("div");
      gridWrap.className = "hist-grid-cards";
      filtered.forEach((per) => {
        const tot = calcTotals(per, state.defaultCountry);
        const isSel = histSelectMode && !!histSelectedIds[per.id];
        const natDate = formatNaturalDate(per.date, "short", state.lang);
        const card = document.createElement("div");
        card.className = "hist-mini-card" + (isSel ? " selected" : "");
        if (histSelectMode) {
          card.style.cursor = "pointer";
          card.setAttribute("data-action", "toggle-hist-item");
          card.setAttribute("data-id", per.id);
        }
        card.innerHTML =
          `<div style="display:flex; justify-content:space-between; align-items:flex-start; gap:6px;">` +
            `<span class="mini-summary-pill">${esc(natDate)}</span>` +
            (histSelectMode
              ? `<input type="checkbox" data-action="toggle-hist-item" data-id="${per.id}"${isSel ? " checked" : ""} style="width:17px;height:17px;accent-color:var(--accent);" />`
              : `<span style="font-weight:900; font-size:13.5px; color:var(--accent-ink);">${fmtMoney(tot.proj, per)}</span>`) +
          `</div>` +
          `<div style="font-weight:800; font-size:14px; word-break:break-word;">${esc(per.title || (isEn ? "Untitled Budget" : "Presupuesto Sin Título"))}</div>` +
          (showDetails
            ? `<div class="hint-txt">${isEn ? "Spent: " : "Gastado: "}${fmtMoney(tot.realSpent, per)} • ${isEn ? "Free: " : "Libre: "}${fmtMoney(tot.freeBalance, per)}</div>`
            : "") +
          (histSelectMode
            ? ""
            : `<button type="button" class="btn-primary" style="width:100%; padding:6px 10px;" data-action="open-period" data-id="${per.id}">${isEn ? "Open" : "Abrir"}</button>`);
        gridWrap.appendChild(card);
      });
      box.appendChild(gridWrap);
    } else {
      filtered.forEach((per) => {
        const wrap = document.createElement("div");
        wrap.innerHTML = buildCutRowHtml(per);
        box.appendChild(wrap.firstChild);
      });
    }
  }

  function renderAnnual() {
    const isEn = state.lang === "en";
    const annMode = state.annViewMode || "summary";
    const bSum = document.getElementById("btnAnnSummary");
    const bFull = document.getElementById("btnAnnFull");
    if (bSum) {
      bSum.textContent = isEn ? "Summary" : "Resumen";
      bSum.classList.toggle("active", annMode === "summary");
    }
    if (bFull) {
      bFull.textContent = isEn ? "All Cuts" : "Todos los Cortes";
      bFull.classList.toggle("active", annMode === "full");
    }

    const currentYear = String(new Date().getFullYear());
    const yearMap = {};
    yearMap[currentYear] = true;
    (state.periods || []).forEach((per) => {
      const y = (per.date && per.date.length >= 4) ? per.date.slice(0, 4) : "";
      if (/^\d{4}$/.test(y)) yearMap[y] = true;
    });
    const years = Object.keys(yearMap).sort((a, b) => b.localeCompare(a));

    const yearSel = document.getElementById("annYearSel");
    if (yearSel) {
      let selectedYear = state.annYear || currentYear;
      if (selectedYear !== "all" && !yearMap[selectedYear]) selectedYear = "all";
      state.annYear = selectedYear;
      yearSel.innerHTML =
        years.map((y) => `<option value="${y}"${selectedYear === y ? " selected" : ""}>${y}</option>`).join("") +
        `<option value="all"${selectedYear === "all" ? " selected" : ""}>${isEn ? "All Years" : "Todos los Años"}</option>`;
    }

    const activeYear = state.annYear || currentYear;
    const yearSuffix = activeYear === "all" ? (isEn ? "(All Years)" : "(Todos los Años)") : activeYear;
    setTxt("annTitle", (isEn ? "Full Annual Report " : "Reporte Anual Completo ") + yearSuffix);
    setTxt("annBaseCurrBadge", (isEn ? "Base: " : "Base: ") + (state.defaultCurrency || "USD"));

    const filteredPeriods = (state.periods || []).filter((per) => {
      if (activeYear === "all") return true;
      return String(per.date || "").slice(0, 4) === activeYear;
    });

    let totProj = 0, totReal = 0, totSpent = 0, missingFxCount = 0;
    filteredPeriods.forEach((per) => {
      const t = calcTotals(per, state.defaultCountry);
      const cProj = toBaseCurrency(t.proj, per, state.defaultCurrency);
      const cReal = toBaseCurrency(t.totalRealFunds, per, state.defaultCurrency);
      const cSpent = toBaseCurrency(t.realSpent, per, state.defaultCurrency);
      totProj += cProj.val;
      totReal += cReal.val;
      totSpent += cSpent.val;
      if (cProj.missingFx) missingFxCount++;
    });

    const fxNotice = document.getElementById("annFxNotice");
    if (fxNotice) {
      if (missingFxCount > 0) {
        fxNotice.classList.remove("hidden");
        fxNotice.textContent = isEn
          ? `Note: ${missingFxCount} period(s) use a different currency without a Base Currency Rate set; unconverted amounts were added directly.`
          : `Nota: ${missingFxCount} corte(s) usan una moneda distinta sin Tasa a Moneda Base configurada; se sumaron sin convertir.`;
      } else {
        fxNotice.classList.add("hidden");
      }
    }

    document.getElementById("annualSummary").innerHTML =
      `<div class="kpi-card"><div class="kpi-lbl">${isEn ? "Projected Income" : "Ingresos Proyectados"}</div><div class="kpi-val">${fmtBaseMoney(totProj)}</div></div>` +
      `<div class="kpi-card"><div class="kpi-lbl">${isEn ? "Actual Income" : "Ingresos Reales"}</div><div class="kpi-val" style="color:var(--green);">${fmtBaseMoney(totReal)}</div></div>` +
      `<div class="kpi-card"><div class="kpi-lbl">${isEn ? "Total Spent" : "Gastado Acumulado"}</div><div class="kpi-val" style="color:var(--accent-ink);">${fmtBaseMoney(totSpent)}</div></div>` +
      `<div class="kpi-card"><div class="kpi-lbl">${isEn ? "Recorded Cuts" : "Cortes Registrados"}</div><div class="kpi-val">${filteredPeriods.length}</div></div>`;

    const bd = document.getElementById("annualBreakdown");
    bd.innerHTML = "";
    if (annMode === "full" && filteredPeriods.length > 0) {
      filteredPeriods.forEach((per) => {
        const t = calcTotals(per, state.defaultCountry);
        const natDate = formatNaturalDate(per.date, "short", state.lang);
        const c = document.createElement("div");
        c.className = "sub-box";
        c.style.marginTop = "0";
        c.innerHTML =
          `<div style="display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap;">` +
            `<div>` +
              `<div style="font-weight:800; font-size:14px;">${esc(per.title || (isEn ? "Untitled Budget" : "Presupuesto Sin Título"))}</div>` +
              `<div class="hint-txt">${esc(natDate)} • ${esc(getCountryName(effectiveCountry(per, state.defaultCountry), state.lang))} (${effectiveCurrency(per, state.defaultCurrency)})</div>` +
            `</div>` +
            `<div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">` +
              `<span class="mini-summary-pill">${isEn ? "Net: " : "Neto: "}${fmtMoney(t.proj, per)}</span>` +
              `<span class="mini-summary-pill" style="color:var(--accent-ink);">${isEn ? "Spent: " : "Gastado: "}${fmtMoney(t.realSpent, per)}</span>` +
              `<button type="button" class="btn-primary" style="padding:5px 10px; font-size:11.5px;" data-action="open-period" data-id="${per.id}">${isEn ? "Open" : "Abrir"}</button>` +
            `</div>` +
          `</div>`;
        bd.appendChild(c);
      });
    }
  }

  function renderRoomModal() {
    const activeP = document.getElementById("roomActivePanel");
    const setupP = document.getElementById("roomSetupPanel");
    if (state.roomCode) {
      activeP.classList.remove("hidden");
      setupP.classList.add("hidden");
      document.getElementById("roomCodeDisplay").textContent = state.roomCode;
    } else {
      activeP.classList.add("hidden");
      setupP.classList.remove("hidden");
    }
  }

  /* ------------------------------------------------------------------------ */
  /* Import Preview Modal Rendering & Confirmation                            */
  /* ------------------------------------------------------------------------ */

  function syncImportMobileNotice() {
    const noticeEl = document.getElementById("impMobileLargeNotice");
    if (!noticeEl) return;
    const sheets = importPreviewState.sheets || [];
    const rows = importPreviewState.rows || [];
    const sheetCount = sheets.length > 0 ? sheets.length : Math.max(1, (importPreviewState.tables || []).length);
    const info = evaluateMobileLargeImportNotice({
      viewportWidth: typeof window !== "undefined" ? window.innerWidth : 1440,
      sheetCount,
      rowCount: rows.length,
      lang: state.lang
    });
    const shouldShow = info.show && !importPreviewState.mobileNoticeDismissed;
    noticeEl.classList.toggle("hidden", !shouldShow);
    if (shouldShow) {
      setTxt("impMobileNoticeTitle", info.title);
      setTxt("impMobileNoticeBody", info.message);
    }
  }

  function renderImportPreview() {
    const isEn = state.lang === "en";
    const tables = importPreviewState.tables || [];
    const sheets = importPreviewState.sheets || [];
    const rows = importPreviewState.rows || [];
    const activeTbl = importPreviewState.activeTableId || "all";

    syncImportMobileNotice();

    const sheetWord = isEn ? (sheets.length === 1 ? "sheet" : "sheets") : (sheets.length === 1 ? "pestaña" : "pestañas");
    const tblWord = isEn ? (tables.length === 1 ? "table" : "tables") : (tables.length === 1 ? "tabla" : "tablas");
    setTxt("impFileBadge", `${importPreviewState.filename || "Excel"} • ${sheets.length} ${sheetWord} · ${tables.length} ${tblWord}`);
    setTxt("impThType", isEn ? "Load as" : "Cargar como");
    setTxt("impThTable", isEn ? "Table / Sheet" : "Tabla / Hoja");
    setTxt("impThConcept", isEn ? "Concept" : "Concepto");
    setTxt("impThBudgeted", isEn ? "Proj. / Budget" : "Proy. / Presup.");
    setTxt("impThReal", isEn ? "Actual / Bank" : "Real / Banco");
    setTxt("impThCategory", isEn ? "Category / Bank" : "Categoría / Banco");

    const modeSel = document.getElementById("impTargetModeSel");
    const optActive = document.getElementById("optImpTargetActive");
    const hasActive = !!activePeriod();
    if (optActive) optActive.disabled = !hasActive;
    if (!hasActive && importPreviewState.targetMode === "active") {
      importPreviewState.targetMode = sheets.length > 1 ? "per_sheet" : "new";
    }
    if (modeSel) modeSel.value = importPreviewState.targetMode;

    const showSingleCutFields = importPreviewState.targetMode === "new";
    document.getElementById("impCutTitleGrp").classList.toggle("hidden", !showSingleCutFields);
    document.getElementById("impCutDateGrp").classList.toggle("hidden", !showSingleCutFields);
    document.getElementById("impCutTitleInp").value = importPreviewState.cutTitle || "";
    document.getElementById("impCutDateInp").value = importPreviewState.cutDate || getLocalTodayISO();

    // Render sheet selector panel when sheets exist
    const sheetsSection = document.getElementById("impSheetsSection");
    const sheetListEl = document.getElementById("impSheetList");
    if (sheetsSection && sheetListEl) {
      const showSheetPanel = sheets.length > 1 || importPreviewState.targetMode === "per_sheet";
      sheetsSection.classList.toggle("hidden", !showSheetPanel);
      if (showSheetPanel) {
        const selectedSheetNames = new Set(sheets.filter((s) => s.selected !== false).map((s) => s.sheetName));
        sheetListEl.innerHTML = sheets.map((sh) => {
          const sRows = rows.filter((r) => r.sheetName === sh.sheetName);
          let shIncProj = 0;
          let shIncReal = 0;
          let shExpCnt = 0;
          sRows.forEach((r) => {
            if (r.kind === "income") {
              shIncProj += num(r.budgeted !== "" ? r.budgeted : r.real);
              shIncReal += r.received !== false ? num(r.real !== "" ? r.real : r.budgeted) : 0;
            } else if (r.kind === "expense") {
              shExpCnt++;
            }
          });
          const isChecked = sh.selected !== false;
          return (
            `<div class="imp-sheet-card ${isChecked ? "selected" : "unchecked"}">` +
              `<div class="imp-sheet-top">` +
                `<label class="imp-sheet-chk-lbl">` +
                  `<input type="checkbox" data-imp-sheet-chk="${esc(sh.id)}"${isChecked ? " checked" : ""} />` +
                  `<span title="${esc(sh.sheetName)}">${esc(sh.sheetName)}</span>` +
                `</label>` +
                `<button type="button" class="btn-secondary" style="padding:3px 7px; font-size:10.5px;" data-action="imp-focus-sheet" data-sheet-name="${esc(sh.sheetName)}">${isEn ? "View" : "Ver"}</button>` +
              `</div>` +
              `<div class="imp-sheet-fields">` +
                `<input type="text" class="input" style="padding:4px 6px; font-size:11.5px;" data-imp-sheet-title="${esc(sh.id)}" value="${esc(sh.cutTitle)}" placeholder="${isEn ? "Period title" : "Nombre del corte"}" />` +
                `<input type="date" class="input" style="padding:4px 6px; font-size:11.5px;" data-imp-sheet-date="${esc(sh.id)}" value="${esc(sh.cutDate)}" />` +
              `</div>` +
              `<div class="imp-sheet-meta">` +
                `<span style="color:var(--green);">+${fmtBaseMoney(shIncProj)} / ${fmtBaseMoney(shIncReal)}</span>` +
                `<span>${shExpCnt} ${isEn ? "exp." : (shExpCnt === 1 ? "gasto" : "gastos")}</span>` +
              `</div>` +
            `</div>`
          );
        }).join("");
        void selectedSheetNames;
      }
    }

    // Table / Sheet filter tabs
    const tabsWrap = document.getElementById("impTableTabs");
    tabsWrap.innerHTML = "";
    if (tables.length > 1) {
      const allBtn = document.createElement("button");
      allBtn.type = "button";
      allBtn.className = "imp-tab-btn" + (activeTbl === "all" ? " active" : "");
      allBtn.textContent = `${isEn ? "All Tables" : "Todas las Tablas"} (${rows.length})`;
      allBtn.setAttribute("data-action", "imp-select-table");
      allBtn.setAttribute("data-table-id", "all");
      tabsWrap.appendChild(allBtn);
    }
    tables.forEach((tbl) => {
      const cnt = rows.filter((r) => r.tableId === tbl.id).length;
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "imp-tab-btn" + (activeTbl === tbl.id ? " active" : "");
      btn.textContent = `${tbl.label} (${cnt})`;
      btn.setAttribute("data-action", "imp-select-table");
      btn.setAttribute("data-table-id", tbl.id);
      tabsWrap.appendChild(btn);
    });

    let visibleRows;
    if (activeTbl.indexOf("sheet:") === 0) {
      const targetSName = activeTbl.slice(6);
      visibleRows = rows.filter((r) => r.sheetName === targetSName);
    } else if (activeTbl === "all") {
      visibleRows = rows;
    } else {
      visibleRows = rows.filter((r) => r.tableId === activeTbl);
    }
    setTxt("impVisibleCountTxt", `${visibleRows.length} ${isEn ? "visible rows" : "filas visibles"}`);

    const tbody = document.getElementById("impPreviewTbody");
    tbody.innerHTML = visibleRows.map((row) => {
      const rowCls = row.kind === "income" ? "imp-row-income" : (row.kind === "expense" ? "imp-row-expense" : "imp-row-skip");
      const catOrBankHtml = row.kind === "income"
        ? `<label style="display:inline-flex; align-items:center; gap:5px; font-size:11.5px; font-weight:700; white-space:nowrap;">` +
            `<input type="checkbox" data-imp-row="${row.id}" data-key="received"${row.received ? " checked" : ""} />` +
            `<span>${isEn ? "In bank" : "En banco"}</span>` +
          `</label>`
        : (row.kind === "expense"
            ? `<select class="select" style="padding:5px 7px; font-size:11.5px;" data-imp-row="${row.id}" data-key="category">` +
                `<option value="fixed"${row.category === "fixed" ? " selected" : ""}>${isEn ? "1. Fixed" : "1. Fijos"}</option>` +
                `<option value="variable"${row.category === "variable" ? " selected" : ""}>${isEn ? "2. Variable" : "2. Variables"}</option>` +
                `<option value="debt"${row.category === "debt" ? " selected" : ""}>${isEn ? "3. Debt" : "3. Deudas"}</option>` +
                `<option value="savings"${row.category === "savings" ? " selected" : ""}>${isEn ? "4. Savings" : "4. Ahorros"}</option>` +
              `</select>`
            : `<span class="hint-txt">—</span>`);

      return (
        `<tr class="${rowCls}">` +
          `<td>` +
            `<select class="select" style="padding:5px 7px; font-size:11.5px;" data-imp-row="${row.id}" data-key="kind">` +
              `<option value="income"${row.kind === "income" ? " selected" : ""}>${isEn ? "Income" : "Ingreso"}</option>` +
              `<option value="expense"${row.kind === "expense" ? " selected" : ""}>${isEn ? "Expense" : "Gasto"}</option>` +
              `<option value="skip"${row.kind === "skip" ? " selected" : ""}>${isEn ? "Skip" : "Omitir"}</option>` +
            `</select>` +
          `</td>` +
          `<td><span class="hint-txt" style="font-weight:700;">${esc(row.tableLabel)}</span></td>` +
          `<td><input type="text" class="input" style="padding:5px 7px; font-size:12px;" data-imp-row="${row.id}" data-key="concept" value="${esc(row.concept)}" /></td>` +
          `<td><input type="text" inputmode="decimal" class="input" style="padding:5px 7px; font-size:12px;" data-imp-row="${row.id}" data-key="budgeted" value="${esc(row.budgeted)}" placeholder="0.00" /></td>` +
          `<td><input type="text" inputmode="decimal" class="input" style="padding:5px 7px; font-size:12px;" data-imp-row="${row.id}" data-key="real" value="${esc(row.real)}" placeholder="0.00" /></td>` +
          `<td>${catOrBankHtml}</td>` +
        `</tr>`
      );
    }).join("");

    updateImportSummary();
  }

  function updateImportSummary() {
    const isEn = state.lang === "en";
    const rows = importPreviewState.rows || [];
    const sheets = importPreviewState.sheets || [];
    const selectedSheets = sheets.filter((s) => s.selected !== false);
    const selectedSheetNames = sheets.length > 0 ? new Set(selectedSheets.map((s) => s.sheetName)) : null;

    let incCount = 0, incProjSum = 0, incRealSum = 0, expCount = 0, expSum = 0, skipCount = 0;

    rows.forEach((r) => {
      if (selectedSheetNames && !selectedSheetNames.has(r.sheetName)) {
        skipCount++;
        return;
      }
      if (r.kind === "income") {
        incCount++;
        incProjSum += num(r.budgeted !== "" ? r.budgeted : r.real);
        incRealSum += r.received !== false ? num(r.real !== "" ? r.real : r.budgeted) : 0;
      } else if (r.kind === "expense") {
        expCount++;
        expSum += num(r.real !== "" ? r.real : r.budgeted);
      } else {
        skipCount++;
      }
    });

    const cutsBadge = importPreviewState.targetMode === "per_sheet"
      ? `<span style="color:var(--text-main);">${selectedSheets.length} ${isEn ? (selectedSheets.length === 1 ? "cut" : "cuts") : (selectedSheets.length === 1 ? "corte" : "cortes")}</span>`
      : "";

    const bar = document.getElementById("impSummaryBar");
    bar.innerHTML =
      `<div style="display:flex; gap:10px; flex-wrap:wrap; align-items:center;">` +
        cutsBadge +
        `<span style="color:var(--green);">${incCount} ${isEn ? "Income" : "Ingresos"} (${isEn ? "Proj" : "Proy"} ${fmtBaseMoney(incProjSum)} · ${isEn ? "Act" : "Real"} ${fmtBaseMoney(incRealSum)})</span>` +
        `<span style="color:var(--accent-ink);">${expCount} ${isEn ? "Expenses" : "Gastos"} (${fmtBaseMoney(expSum)})</span>` +
        `<span class="hint-txt">${skipCount} ${isEn ? "Skipped" : "Omitidas"}</span>` +
      `</div>`;

    const confirmBtn = document.getElementById("btnConfirmImportPreview");
    if (confirmBtn) {
      confirmBtn.disabled = (incCount + expCount) === 0 || (sheets.length > 0 && selectedSheets.length === 0);
    }
  }

  function openImportPreviewModal(filename, analysisOrTables) {
    const isAnalysisObj = analysisOrTables && !Array.isArray(analysisOrTables) && Array.isArray(analysisOrTables.tables);
    const tables = isAnalysisObj ? analysisOrTables.tables : (analysisOrTables || []);
    const sheets = isAnalysisObj && Array.isArray(analysisOrTables.sheets) ? analysisOrTables.sheets : [];
    const flatRows = [];
    let firstDetectedDate = sheets[0]?.cutDate || "";
    tables.forEach((tbl) => {
      if (!firstDetectedDate && tbl.sheetDate) firstDetectedDate = tbl.sheetDate;
      tbl.rows.forEach((r) => {
        if (!firstDetectedDate && r.date) firstDetectedDate = r.date;
        flatRows.push(r);
      });
    });

    const cleanBaseName = String(filename || "Excel").replace(/\.(xlsx|xls|xlsm|xlsb|ods|csv|tsv|txt)$/i, "");
    const defaultMode = sheets.length > 1 ? "per_sheet" : "new";
    importPreviewState = {
      filename,
      tables,
      sheets,
      rows: flatRows,
      activeTableId: "all",
      targetMode: defaultMode,
      cutTitle: sheets.length === 1 ? (sheets[0].cutTitle || cleanBaseName) : cleanBaseName,
      cutDate: firstDetectedDate || getLocalTodayISO(),
      mobileNoticeDismissed: false
    };

    closeAllModals();
    syncTexts();
    renderImportPreview();
    document.getElementById("importPreviewModal").classList.add("open");
    syncBudgetFabVisibility();
    syncFloatingMenuVisibility();
  }

  function renderAll() {
    applyThemeAndAccent();
    syncTexts();
    renderNavigation();
    if (state.view === "home") renderHome();
    else if (state.view === "budget") renderBudget();
    else if (state.view === "history") renderHistory();
    else if (state.view === "annual") renderAnnual();
    else if (state.view === "settings") renderSettings();
    renderOnboarding();
    syncBudgetFabVisibility();
    syncFloatingMenuVisibility();
    refreshAllNoxSelects(document);
  }

  /* Interactive Guided Tour (with Temporary Sample Period & Non-Destructive UI Restoration) */
  let tourActive = false;
  let tourStep = 0;
  let tourTempPeriodId = null;
  let tourForceFab = false;
  let tourStepRevert = null;

  function clearTourHighlights() {
    document.querySelectorAll(".tour-highlight").forEach((el) => { el.classList.remove("tour-highlight"); });
  }

  function buildTourSamplePeriod() {
    const isEn = state.lang === "en";
    const today = getLocalTodayISO();
    const p = createBlankPeriod(
      "tour_sample_" + Date.now(),
      today,
      isEn ? "Sample Paycheck Period" : "Quincena de Ejemplo",
      state.defaultCountry || "US",
      state.defaultCurrency || "USD"
    );
    p.earners = [
      {
        id: "tour_e1",
        name: isEn ? "Alex" : "Alex",
        active: true,
        cardClosed: false,
        payType: "hourly",
        rate: "25",
        hours1: "40",
        hours2: "40",
        bonusMode: "tip",
        tips: "100",
        bonusUnitAmount: "",
        bonusUnits: "",
        realIncome: "1820.00",
        overtime: true,
        payFreq: "26",
        w4: "single",
        step2: false,
        residency: "resident",
        state: "FL",
        preTax: "",
        step3: "",
        step4c: "",
        veFormal: false,
        customDedPct: "",
        w4Open: false
      }
    ];
    p.extraIncomes = [
      {
        id: "tour_ex1",
        label: isEn ? "Prior Bank Balance" : "Saldo Previo en Banco",
        amount: "180",
        owner: "shared",
        received: true
      }
    ];
    p.items = [
      normalizeItemObj({
        id: "tour_i_fixed",
        cat: "fixed",
        name: isEn ? "Rent / Housing" : "Renta / Vivienda",
        budgeted: "950.00",
        real: "950.00",
        owner: "tour_e1",
        paid: true,
        recurring: true,
        pinFreq: "monthly",
        pinDay: 5,
        purchases: []
      }, "fixed", 0),
      normalizeItemObj({
        id: "tour_i_var",
        cat: "variable",
        name: isEn ? "Groceries" : "Supermercado",
        budgeted: "320.00",
        owner: "shared",
        paid: false,
        recurring: true,
        pinFreq: "each",
        purchases: [
          { id: "tour_pu1", note: isEn ? "Market Run" : "Mercado Central", amount: "94.50", date: today },
          { id: "tour_pu2", note: isEn ? "Fresh Produce" : "Frutas y Verduras", amount: "42.30", date: today }
        ]
      }, "variable", 1),
      normalizeItemObj({
        id: "tour_i_debt",
        cat: "debt",
        name: isEn ? "Credit Card" : "Tarjeta de Crédito",
        debtTotal: "600.00",
        budgeted: "120.00",
        real: "120.00",
        owner: "tour_e1",
        paid: true,
        purchases: []
      }, "debt", 2),
      normalizeItemObj({
        id: "tour_i_sav",
        cat: "savings",
        name: isEn ? "Emergency Fund" : "Fondo de Emergencia",
        budgeted: "250.00",
        savingsKind: "deposit",
        owner: "shared",
        paid: true,
        recurring: true,
        pinFreq: "each",
        purchases: [
          { id: "tour_spu1", note: isEn ? "Paycheck deposit" : "Aporte quincena", amount: "250.00", date: today, kind: "deposit" }
        ]
      }, "savings", 3)
    ];
    return p;
  }

  function restoreTourStepOverrides() {
    tourForceFab = false;
    if (!tourStepRevert) return;
    const rev = tourStepRevert;
    tourStepRevert = null;

    if (rev.budgetSubTab !== undefined) state.budgetSubTab = rev.budgetSubTab;
    if (rev.catTab !== undefined) state.catTab = rev.catTab;
    if (rev.payrollClosed !== undefined) state.payrollClosed = rev.payrollClosed;
    if (rev.calcExtraClosed !== undefined) state.calcExtraClosed = rev.calcExtraClosed;
    if (rev.collapsedBlocks && state.collapsedBlocks) {
      Object.keys(rev.collapsedBlocks).forEach((cat) => {
        state.collapsedBlocks[cat] = rev.collapsedBlocks[cat];
      });
    }
    if (Array.isArray(rev.itemChanges)) {
      const p = activePeriod();
      rev.itemChanges.forEach((chg) => {
        const it = p && Array.isArray(p.items) ? p.items.find((x) => x.id === chg.id) : null;
        if (!it) return;
        if ("cardClosed" in chg) it.cardClosed = chg.cardClosed;
        if ("pinOpen" in chg) it.pinOpen = chg.pinOpen;
        if ("purchasesOpen" in chg) it.purchasesOpen = chg.purchasesOpen;
      });
    }
    if (rev.openedSidebar) {
      if (window.innerWidth <= 960) {
        applySidebarAction("close-mobile-only");
      } else if (rev.desktopWasCollapsed) {
        applySidebarAction("close-sidebar");
      }
    }
  }

  function prepareTourStepState(stepCfg) {
    const revert = {
      collapsedBlocks: {},
      itemChanges: [],
      openedSidebar: false,
      desktopWasCollapsed: false
    };

    const p = activePeriod();
    const prep = stepCfg && stepCfg.prepare;
    if (stepCfg && stepCfg.view === "budget") {
      const targetSubTab = resolveTourBudgetSubTab(prep);
      if (normalizeBudgetSubTab(state.budgetSubTab) !== targetSubTab) {
        revert.budgetSubTab = state.budgetSubTab;
        state.budgetSubTab = targetSubTab;
      }
    }

    // Keep the sidebar closed when entering the tour so it never covers overlays or tooltips.
    if (prep === "sidebar") {
      revert.openedSidebar = false;
    }

    if (prep === "payroll" || prep === "extra") {
      if (state.payrollClosed) {
        revert.payrollClosed = true;
        state.payrollClosed = false;
      }
      if (prep === "extra" && state.calcExtraClosed) {
        revert.calcExtraClosed = true;
        state.calcExtraClosed = false;
      }
    }

    if (p && (prep === "category-header" || prep === "collapse-controls" || prep === "expense-card" || prep === "pin-panel" || prep === "purchases" || prep === "savings-and-fab")) {
      if (state.catTab !== "all") {
        revert.catTab = state.catTab;
        state.catTab = "all";
      }
      if (!state.collapsedBlocks) state.collapsedBlocks = {};
      const items = Array.isArray(p.items) ? p.items : [];

      if (prep === "category-header" || prep === "collapse-controls") {
        if (state.collapsedBlocks.fixed) {
          revert.collapsedBlocks.fixed = true;
          state.collapsedBlocks.fixed = false;
        }
      } else if (prep === "expense-card") {
        const targetIt = items.find((x) => x.cat === "fixed") || items[0];
        if (targetIt) {
          if (state.collapsedBlocks[targetIt.cat]) {
            revert.collapsedBlocks[targetIt.cat] = true;
            state.collapsedBlocks[targetIt.cat] = false;
          }
          if (targetIt.cardClosed) {
            revert.itemChanges.push({ id: targetIt.id, cardClosed: targetIt.cardClosed });
            targetIt.cardClosed = false;
          }
        }
      } else if (prep === "pin-panel") {
        const targetIt = items.find((x) => x.cat === "fixed") || items[0];
        if (targetIt) {
          if (state.collapsedBlocks[targetIt.cat]) {
            revert.collapsedBlocks[targetIt.cat] = true;
            state.collapsedBlocks[targetIt.cat] = false;
          }
          revert.itemChanges.push({
            id: targetIt.id,
            cardClosed: !!targetIt.cardClosed,
            pinOpen: !!targetIt.pinOpen
          });
          targetIt.cardClosed = false;
          targetIt.pinOpen = true;
        }
      } else if (prep === "purchases") {
        const targetIt = items.find((x) => x.cat !== "savings" && Array.isArray(x.purchases) && x.purchases.length > 0)
          || items.find((x) => Array.isArray(x.purchases) && x.purchases.length > 0)
          || items.find((x) => x.cat !== "savings")
          || items[0];
        if (targetIt) {
          if (state.collapsedBlocks[targetIt.cat]) {
            revert.collapsedBlocks[targetIt.cat] = true;
            state.collapsedBlocks[targetIt.cat] = false;
          }
          revert.itemChanges.push({
            id: targetIt.id,
            cardClosed: !!targetIt.cardClosed,
            purchasesOpen: !!targetIt.purchasesOpen
          });
          targetIt.cardClosed = false;
          if (Array.isArray(targetIt.purchases) && targetIt.purchases.length > 0) {
            targetIt.purchasesOpen = true;
          }
        }
      } else if (prep === "savings-and-fab") {
        if (state.collapsedBlocks.savings) {
          revert.collapsedBlocks.savings = true;
          state.collapsedBlocks.savings = false;
        }
        const savIt = items.find((x) => x.cat === "savings");
        if (savIt && savIt.cardClosed) {
          revert.itemChanges.push({ id: savIt.id, cardClosed: true });
          savIt.cardClosed = false;
        }
        tourForceFab = true;
      }
    }

    tourStepRevert = revert;
  }

  function renderTourHud() {
    const meta = getTourStepConfig(state.lang, tourStep);
    const s = meta.step;
    if (!s) return;
    tourStep = meta.index;

    restoreTourStepOverrides();
    clearTourHighlights();

    if (s.view === "budget" && state.periods.length === 0) {
      const tempP = buildTourSamplePeriod();
      tourTempPeriodId = tempP.id;
      state.periods.push(tempP);
      state.activeId = tempP.id;
    }

    closeAllModals();
    if (s.view === "settings") {
      state.settingsCategory = null;
    }
    if (state.view !== s.view) {
      state.view = s.view;
    }

    prepareTourStepState(s);
    renderAll();

    if (tourForceFab) {
      syncBudgetFabVisibility();
    }

    const hudEl = document.getElementById("tourHud");
    if (hudEl) {
      hudEl.classList.toggle("is-top", s.hudPosition === "top");
    }

    const rawSelectors = s.selectors || (s.el ? [s.el] : []);
    const candidateSelectors = isSidebarCurrentlyOpen()
      ? rawSelectors
      : rawSelectors.filter((sel) => sel !== "#appSidebar");
    const primarySel = resolveTourTargetSelector(
      candidateSelectors.length > 0 ? candidateSelectors : rawSelectors,
      (sel) => {
        const node = document.querySelector(sel);
        if (!node) return false;
        if (sel === "#appSidebar") return isSidebarCurrentlyOpen();
        return true;
      }
    );
    const target = primarySel ? document.querySelector(primarySel) : null;
    if (target) {
      target.classList.add("tour-highlight");
      if (primarySel !== "#appSidebar" && typeof target.scrollIntoView === "function") {
        target.scrollIntoView({
          behavior: prefersReducedMotion() ? "auto" : "smooth",
          block: s.hudPosition === "top" ? "end" : "center"
        });
      }
    }

    if (Array.isArray(s.secondarySelectors)) {
      s.secondarySelectors.forEach((secSel) => {
        const secEl = document.querySelector(secSel);
        if (secEl) secEl.classList.add("tour-highlight");
      });
    }

    const isEn = state.lang === "en";
    const stepPill = document.getElementById("tourStepPill");
    if (stepPill) stepPill.textContent = (isEn ? "Step " : "Paso ") + (meta.index + 1) + " / " + meta.total;
    const skipBtn = document.getElementById("tourSkipBtn");
    if (skipBtn) skipBtn.textContent = isEn ? "Skip / Close" : "Omitir / Cerrar";
    const titleEl = document.getElementById("tourTitle");
    if (titleEl) titleEl.textContent = s.title;
    const descEl = document.getElementById("tourDesc");
    if (descEl) descEl.textContent = s.desc;
    const prevBtn = document.getElementById("tourPrevBtn");
    if (prevBtn) {
      prevBtn.textContent = isEn ? "← Prev" : "← Anterior";
      prevBtn.disabled = meta.isFirst;
    }
    const nextBtn = document.getElementById("tourNextBtn");
    if (nextBtn) {
      nextBtn.textContent = meta.isLast
        ? (isEn ? "Finish ✓" : "Finalizar ✓")
        : (isEn ? "Next →" : "Siguiente →");
    }
  }

  function startTour() {
    clearTimeout(autoTourTimer);
    autoTourTimer = null;
    hideCloudCoachmark();
    closeSidebar();
    closeMobileSidebar();
    tourActive = true;
    tourStep = 0;
    tourTempPeriodId = null;
    tourStepRevert = null;
    tourForceFab = false;
    document.getElementById("tourHud").classList.remove("hidden");
    renderTourHud();
  }

  function endTour() {
    markTourSeen();
    tourActive = false;
    restoreTourStepOverrides();
    clearTourHighlights();
    closeAllModals();
    const hudEl = document.getElementById("tourHud");
    if (hudEl) {
      hudEl.classList.add("hidden");
      hudEl.classList.remove("is-top");
    }
    if (tourTempPeriodId) {
      const idx = state.periods.findIndex((x) => x.id === tourTempPeriodId);
      if (idx !== -1) {
        state.periods.splice(idx, 1);
        if (state.activeId === tourTempPeriodId) {
          state.activeId = state.periods.length > 0 ? state.periods[0].id : "";
        }
        if (state.periods.length === 0 && state.view === "budget") {
          state.view = "home";
        }
      }
      tourTempPeriodId = null;
    }
    renderAll();
    scheduleCloudCoachmark(280);
  }

  /* Build Clean Template HTML for Sharing */
  function buildStandaloneHtml(preseedObj) {
    const docClone = document.documentElement.cloneNode(true);
    const sp = docClone.querySelector("#splashScreen");
    if (sp) sp.classList.remove("fade-out");
    docClone.querySelectorAll(".modal-bg").forEach((m) => { m.classList.remove("open"); });
    const sb = docClone.querySelector("#appSidebar");
    if (sb) sb.classList.remove("mobile-open");
    const bd = docClone.querySelector("#sidebarBackdrop");
    if (bd) bd.classList.remove("open");
    const oldSeed = docClone.querySelector("#noxflowPreseedScript");
    if (oldSeed) oldSeed.remove();

    const safeSeed = preseedObj && typeof preseedObj === "object"
      ? { ...preseedObj, deviceId: "", roomCode: "", tombstones: [] }
      : preseedObj;
    const seedScript = document.createElement("script");
    seedScript.id = "noxflowPreseedScript";
    seedScript.textContent = "window.__NOXFLOW_PRESEED__ = " + JSON.stringify(safeSeed).replace(/<\/script>/gi, "<\\/script>") + ";";
    docClone.querySelector("head").appendChild(seedScript);
    return "<!DOCTYPE html>\n" + docClone.outerHTML;
  }

  function triggerDownload(filename, content, mime) {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => { URL.revokeObjectURL(url); }, 1000);
  }

  function applySidebarAction(action) {
    const shell = document.getElementById("appShell");
    const sb = document.getElementById("appSidebar");
    const bd = document.getElementById("sidebarBackdrop");
    const menuBtn = document.getElementById("btnToggleSidebar");
    if (!sb) return;
    const next = resolveSidebarAction({
      action,
      viewportWidth: window.innerWidth,
      desktopCollapsed: sb.classList.contains("collapsed"),
      mobileOpen: sb.classList.contains("mobile-open")
    });
    if (shell && shell.classList.contains("sidebar-collapsed") !== next.desktopCollapsed) {
      shell.classList.toggle("sidebar-collapsed", next.desktopCollapsed);
    }
    if (sb.classList.contains("collapsed") !== next.desktopCollapsed) {
      sb.classList.toggle("collapsed", next.desktopCollapsed);
    }
    if (sb.classList.contains("mobile-open") !== next.mobileOpen) {
      sb.classList.toggle("mobile-open", next.mobileOpen);
    }
    const sbAriaHidden = next.isSidebarOpen ? "false" : "true";
    if (sb.getAttribute("aria-hidden") !== sbAriaHidden) {
      sb.setAttribute("aria-hidden", sbAriaHidden);
    }
    if (bd && bd.classList.contains("open") !== next.mobileOpen) {
      bd.classList.toggle("open", next.mobileOpen);
    }
    if (menuBtn) {
      menuBtn.classList.remove("hidden");
      const hideBtn = !next.showHamburger;
      if (menuBtn.classList.contains("is-hidden-btn") !== hideBtn) {
        menuBtn.classList.toggle("is-hidden-btn", hideBtn);
      }
      const expStr = next.isSidebarOpen ? "true" : "false";
      if (menuBtn.getAttribute("aria-expanded") !== expStr) {
        menuBtn.setAttribute("aria-expanded", expStr);
      }
      const hiddenStr = hideBtn ? "true" : "false";
      if (menuBtn.getAttribute("aria-hidden") !== hiddenStr) {
        menuBtn.setAttribute("aria-hidden", hiddenStr);
      }
      menuBtn.tabIndex = hideBtn ? -1 : 0;
    }
    syncFloatingMenuVisibility();
  }

  function toggleSidebar() {
    applySidebarAction("toggle-sidebar");
  }

  function closeSidebar() {
    applySidebarAction("close-sidebar");
  }

  function closeMobileSidebar() {
    applySidebarAction("close-mobile-only");
  }

  function closeAllModals() {
    setPeriodPickerOpen(false);
    closeNoxSelectMenu();
    document.querySelectorAll(".modal-bg").forEach((m) => { m.classList.remove("open"); });
    syncBudgetFabVisibility();
    syncFloatingMenuVisibility();
  }

  /* Unified NoxBudget Custom Dropdown Controller (matches .period-picker) */
  let activeNoxSelect = null;
  let activeNoxSelectBtn = null;
  let noxSelectObserver = null;
  let noxSelectSyncRaf = 0;

  const nbSelectCheckSvg = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>`;
  const nbSelectChevSvg = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="6 9 12 15 18 9"/></svg>`;

  function getNoxSelectAccessibleLabel(sel) {
    if (!sel) return "";
    const direct = sel.getAttribute("aria-label");
    if (direct) return direct;
    if (sel.id) {
      const lbl = document.querySelector(`label[for="${CSS.escape ? CSS.escape(sel.id) : sel.id}"]`);
      if (lbl && lbl.textContent) return lbl.textContent.trim();
    }
    const grp = sel.closest(".field-grp");
    if (grp) {
      const lbl = grp.querySelector(".field-lbl");
      if (lbl && lbl.textContent) return lbl.textContent.trim();
    }
    return "";
  }

  function refreshNoxSelectButton(sel) {
    if (!sel) return;
    const wrap = sel.closest(".nb-select-wrap");
    if (!wrap) return;
    const btn = wrap.querySelector(".nb-select-btn");
    if (!btn) return;
    const lblSpan = btn.querySelector(".nb-select-label");
    const selectedOpt = sel.options && sel.selectedIndex >= 0 ? sel.options[sel.selectedIndex] : null;
    if (lblSpan) lblSpan.textContent = selectedOpt ? selectedOpt.textContent : "—";
    btn.disabled = !!sel.disabled;
    btn.classList.toggle("is-on-card", String(sel.style.background || "").includes("--bg-card"));
    const isCompact = sel.id === "histSortSel" || sel.id === "annYearSel" || sel.classList.contains("extra-owner-sel") || sel.classList.contains("purchase-kind-sel") || sel.hasAttribute("data-imp-row");
    btn.classList.toggle("is-compact", isCompact);
    btn.classList.toggle("is-deposit", sel.classList.contains("is-deposit"));
    btn.classList.toggle("is-withdrawal", sel.classList.contains("is-withdrawal"));
    if (sel.style.width === "auto") wrap.classList.add("is-auto");
    else if (sel.style.width) wrap.style.width = sel.style.width;
    const ariaLbl = getNoxSelectAccessibleLabel(sel);
    if (ariaLbl) btn.setAttribute("aria-label", ariaLbl);
    const expanded = activeNoxSelect === sel;
    wrap.classList.toggle("is-open", expanded);
    btn.setAttribute("aria-expanded", expanded ? "true" : "false");
  }

  function closeNoxSelectMenu(restoreFocus = false) {
    const menu = document.getElementById("nbSelectMenu");
    if (menu) {
      menu.classList.remove("is-open", "is-flip-up");
      menu.setAttribute("aria-hidden", "true");
    }
    const prevBtn = activeNoxSelectBtn;
    if (activeNoxSelect) {
      const prevWrap = activeNoxSelect.closest(".nb-select-wrap");
      if (prevWrap) {
        prevWrap.classList.remove("is-open");
        const b = prevWrap.querySelector(".nb-select-btn");
        if (b) b.setAttribute("aria-expanded", "false");
      }
    }
    activeNoxSelect = null;
    activeNoxSelectBtn = null;
    if (restoreFocus && prevBtn && prevBtn.isConnected && typeof prevBtn.focus === "function") {
      try { prevBtn.focus(); } catch (e) {}
    }
  }

  function positionNoxSelectMenu(btn, menu) {
    if (!btn || !menu) return;
    const rect = btn.getBoundingClientRect();
    const vw = window.innerWidth || document.documentElement.clientWidth || 390;
    const vh = window.innerHeight || document.documentElement.clientHeight || 844;
    const margin = 8;
    const gap = 6;
    const maxW = Math.max(180, vw - margin * 2);
    const minW = Math.min(maxW, Math.max(rect.width, 168));
    menu.style.minWidth = `${Math.round(minW)}px`;
    menu.style.maxWidth = `${Math.round(maxW)}px`;
    menu.style.maxHeight = "";

    const spaceBelow = Math.max(0, vh - rect.bottom - margin - gap);
    const spaceAbove = Math.max(0, rect.top - margin - gap);
    const flipUp = spaceBelow < 185 && spaceAbove > spaceBelow;
    const availH = Math.max(120, Math.min(290, Math.floor((flipUp ? spaceAbove : spaceBelow))));
    menu.style.maxHeight = `${availH}px`;

    const menuRect = menu.getBoundingClientRect();
    const actualW = Math.min(maxW, Math.max(minW, menuRect.width || minW));
    let left = rect.left;
    if (left + actualW > vw - margin) left = vw - margin - actualW;
    if (left < margin) left = margin;
    menu.style.left = `${Math.round(left)}px`;

    if (flipUp) {
      menu.classList.add("is-flip-up");
      const top = Math.max(margin, rect.top - gap - Math.min(availH, menu.scrollHeight || availH));
      menu.style.top = `${Math.round(top)}px`;
    } else {
      menu.classList.remove("is-flip-up");
      menu.style.top = `${Math.round(Math.min(vh - margin - 60, rect.bottom + gap))}px`;
    }
  }

  function openNoxSelectMenu(sel, btn) {
    if (!sel || !btn || sel.disabled) return;
    if (activeNoxSelect === sel) {
      closeNoxSelectMenu(true);
      return;
    }
    setPeriodPickerOpen(false);
    closeNoxSelectMenu(false);

    const menu = document.getElementById("nbSelectMenu");
    if (!menu) return;
    menu.textContent = "";

    const appendOptionBtn = (opt) => {
      const ob = document.createElement("button");
      ob.type = "button";
      const isSelected = sel.value === opt.value && sel.selectedIndex === opt.index;
      ob.className = "nb-select-option" + (isSelected ? " is-active" : "");
      ob.setAttribute("role", "option");
      ob.setAttribute("aria-selected", isSelected ? "true" : "false");
      ob.dataset.optIndex = String(opt.index);
      ob.disabled = !!opt.disabled;

      const txt = document.createElement("span");
      txt.className = "nb-select-opt-text";
      txt.textContent = opt.textContent;
      ob.appendChild(txt);

      if (isSelected) {
        const chk = document.createElement("span");
        chk.className = "nb-select-opt-check";
        chk.innerHTML = nbSelectCheckSvg;
        ob.appendChild(chk);
      }

      ob.addEventListener("click", (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        if (opt.disabled) return;
        const targetSel = activeNoxSelect;
        const changed = targetSel && (targetSel.selectedIndex !== opt.index || targetSel.value !== opt.value);
        if (targetSel) {
          targetSel.selectedIndex = opt.index;
          targetSel.value = opt.value;
          refreshNoxSelectButton(targetSel);
        }
        closeNoxSelectMenu(true);
        if (targetSel && changed) {
          targetSel.dispatchEvent(new Event("change", { bubbles: true }));
        }
      });
      menu.appendChild(ob);
    };

    Array.from(sel.children).forEach((child) => {
      if (child.tagName === "OPTGROUP") {
        const grpLbl = document.createElement("div");
        grpLbl.className = "nb-select-group-lbl";
        grpLbl.textContent = child.label || "";
        menu.appendChild(grpLbl);
        Array.from(child.children).forEach((sub) => {
          if (sub.tagName === "OPTION") appendOptionBtn(sub);
        });
      } else if (child.tagName === "OPTION") {
        appendOptionBtn(child);
      }
    });

    activeNoxSelect = sel;
    activeNoxSelectBtn = btn;
    const wrap = sel.closest(".nb-select-wrap");
    if (wrap) wrap.classList.add("is-open");
    btn.setAttribute("aria-expanded", "true");
    menu.setAttribute("aria-hidden", "false");
    positionNoxSelectMenu(btn, menu);
    menu.classList.add("is-open");

    const activeOptBtn = menu.querySelector(".nb-select-option.is-active") || menu.querySelector(".nb-select-option:not(:disabled)");
    if (activeOptBtn && typeof activeOptBtn.scrollIntoView === "function") {
      try { activeOptBtn.scrollIntoView({ block: "nearest" }); } catch (e) {}
    }
  }

  function enhanceNoxSelect(sel) {
    if (!sel || sel.tagName !== "SELECT" || !sel.classList.contains("select")) return;
    if (!sel.parentNode) return;
    if (sel.dataset.nbEnhanced === "1" && sel.closest(".nb-select-wrap")) {
      refreshNoxSelectButton(sel);
      return;
    }
    const wrap = document.createElement("div");
    wrap.className = "nb-select-wrap" + (sel.style.width === "auto" ? " is-auto" : "");
    if (sel.style.width && sel.style.width !== "auto") {
      wrap.style.width = sel.style.width;
    }
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "nb-select-btn";
    btn.setAttribute("role", "combobox");
    btn.setAttribute("aria-haspopup", "listbox");
    btn.setAttribute("aria-expanded", "false");
    btn.setAttribute("aria-controls", "nbSelectMenu");

    const lbl = document.createElement("span");
    lbl.className = "nb-select-label";
    btn.appendChild(lbl);

    const chev = document.createElement("span");
    chev.className = "nb-select-chev";
    chev.setAttribute("aria-hidden", "true");
    chev.innerHTML = nbSelectChevSvg;
    btn.appendChild(chev);

    btn.addEventListener("click", (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      openNoxSelectMenu(sel, btn);
    });
    btn.addEventListener("keydown", (ev) => {
      if (ev.key === "ArrowDown" || ev.key === "ArrowUp" || ev.key === "Enter" || ev.key === " ") {
        ev.preventDefault();
        ev.stopPropagation();
        if (activeNoxSelect !== sel) {
          openNoxSelectMenu(sel, btn);
          const menu = document.getElementById("nbSelectMenu");
          const target = menu && (menu.querySelector(".nb-select-option.is-active") || menu.querySelector(".nb-select-option:not(:disabled)"));
          if (target && typeof target.focus === "function") target.focus();
        }
      }
    });

    sel.parentNode.insertBefore(wrap, sel);
    wrap.appendChild(sel);
    wrap.appendChild(btn);
    sel.classList.add("nb-select-native");
    sel.setAttribute("tabindex", "-1");
    sel.setAttribute("aria-hidden", "true");
    sel.dataset.nbEnhanced = "1";
    refreshNoxSelectButton(sel);
  }

  function refreshAllNoxSelects(root = document) {
    if (!root || typeof root.querySelectorAll !== "function") return;
    root.querySelectorAll("select.select").forEach(enhanceNoxSelect);
    if (activeNoxSelect && !activeNoxSelect.isConnected) {
      closeNoxSelectMenu(false);
    }
  }

  function scheduleRefreshNoxSelects() {
    if (noxSelectSyncRaf) return;
    const raf = typeof window.requestAnimationFrame === "function"
      ? window.requestAnimationFrame.bind(window)
      : (fn) => setTimeout(fn, 16);
    noxSelectSyncRaf = raf(() => {
      noxSelectSyncRaf = 0;
      refreshAllNoxSelects(document);
    });
  }

  function initNoxSelects() {
    refreshAllNoxSelects(document);
    if (typeof MutationObserver === "function" && !noxSelectObserver) {
      noxSelectObserver = new MutationObserver((muts) => {
        for (const m of muts) {
          if (m.target && m.target.id === "nbSelectMenu") continue;
          if (m.type === "childList" && (m.addedNodes.length > 0 || m.removedNodes.length > 0)) {
            scheduleRefreshNoxSelects();
            return;
          }
        }
      });
      noxSelectObserver.observe(document.body, { childList: true, subtree: true });
    }
    document.addEventListener("click", (ev) => {
      if (!activeNoxSelect) return;
      const t = ev.target;
      if (t && t.closest && (t.closest("#nbSelectMenu") || t.closest(".nb-select-wrap"))) return;
      closeNoxSelectMenu(false);
    });
    document.addEventListener("keydown", (ev) => {
      if (!activeNoxSelect) return;
      const menu = document.getElementById("nbSelectMenu");
      if (!menu || !menu.classList.contains("is-open")) return;
      if (ev.key === "Escape") {
        ev.preventDefault();
        ev.stopImmediatePropagation();
        closeNoxSelectMenu(true);
        return;
      }
      const opts = Array.from(menu.querySelectorAll(".nb-select-option:not(:disabled)"));
      if (opts.length === 0) return;
      if (ev.key === "ArrowDown" || ev.key === "ArrowUp") {
        ev.preventDefault();
        ev.stopPropagation();
        const cur = opts.indexOf(document.activeElement);
        const next = ev.key === "ArrowDown"
          ? (cur >= 0 ? (cur + 1) % opts.length : 0)
          : (cur >= 0 ? (cur - 1 + opts.length) % opts.length : opts.length - 1);
        opts[next].focus();
      } else if (ev.key === "Home") {
        ev.preventDefault();
        opts[0].focus();
      } else if (ev.key === "End") {
        ev.preventDefault();
        opts[opts.length - 1].focus();
      }
    }, true);
    window.addEventListener("resize", () => {
      if (activeNoxSelect && activeNoxSelectBtn) {
        const menu = document.getElementById("nbSelectMenu");
        if (menu && menu.classList.contains("is-open")) positionNoxSelectMenu(activeNoxSelectBtn, menu);
      }
    });
    window.addEventListener("scroll", (ev) => {
      if (!activeNoxSelect) return;
      if (ev.target && ev.target.closest && ev.target.closest("#nbSelectMenu")) return;
      closeNoxSelectMenu(false);
    }, true);
  }

  function updateNewPeriodModalPreview() {
    const isEn = state.lang === "en";
    const freqSel = document.getElementById("newPerFreqSel");
    const validFreqs = new Set(["52", "26", "24", "12", "1"]);
    const freq = freqSel && validFreqs.has(String(freqSel.value)) ? String(freqSel.value) : "26";
    const todayIso = getLocalTodayISO();

    const optSuggestedWrap = document.getElementById("newPerOptSuggestedWrap");
    const suggestedMeta = document.getElementById("newPerSuggestedMeta");
    const todayTitle = document.getElementById("newPerTodayTitle");
    const manualWrap = document.getElementById("newPerManualWrap");
    const manualInp = document.getElementById("newPerDateManualInp");
    const errEl = document.getElementById("newPerErrMsg");
    const modeEl = document.querySelector('input[name="newPerDateMode"]:checked');
    const mode = modeEl ? modeEl.value : "today";

    const hasPrev = Boolean(newPeriodModalRefPeriod && newPeriodModalRefPeriod.date);
    if (optSuggestedWrap) optSuggestedWrap.classList.toggle("hidden", !hasPrev);
    if (hasPrev && suggestedMeta) {
      const nextIso = computeNextPayDate(newPeriodModalRefPeriod.date, freq);
      suggestedMeta.textContent = `${formatNaturalDate(nextIso, "short", state.lang)} (${nextIso})`;
      if (manualInp && !manualInp.value) manualInp.value = nextIso;
    } else if (manualInp && !manualInp.value) {
      manualInp.value = todayIso;
    }

    if (todayTitle) {
      todayTitle.textContent = isEn ? `Today (${todayIso})` : `Día actual (${todayIso})`;
    }
    if (manualWrap) {
      manualWrap.classList.toggle("hidden", mode !== "manual");
    }
    if (errEl) {
      errEl.textContent = "";
      errEl.classList.add("hidden");
    }
  }

  function openNewPeriodModal() {
    const modal = document.getElementById("newPeriodModal");
    if (!modal) return;
    const isEn = state.lang === "en";
    const latestPrev = (state.periods && state.periods.length > 0) ? state.periods[0] : null;
    newPeriodModalRefPeriod = latestPrev;

    const todayIso = getLocalTodayISO();
    const defs = resolveNewPeriodDefaults({
      prevPeriod: latestPrev,
      lastPayFreq: state.lastPayFreq || "26",
      todayIso
    });

    setTxt("newPerModTitle", isEn ? "Create New Cut" : "Crear Nuevo Corte");
    setTxt("newPerTitleLbl", isEn ? "Cut Name" : "Nombre del Corte");
    setTxt("newPerFreqLbl", isEn ? "Cut Frequency" : "Frecuencia del Corte");
    setTxt("newPerDateLbl", isEn ? "Cut Date" : "Fecha del Corte");
    setTxt("newPerSuggestedTitle", isEn ? "Next pay date (Suggested)" : "Próxima fecha de pago (Sugerido)");
    setTxt("newPerManualTitle", isEn ? "Select date manually..." : "Seleccionar fecha manualmente...");
    setTxt("newPerTypeLbl", isEn ? "Budget Type" : "Tipo de Presupuesto");
    setTxt("newPerTypePersonalTxt", isEn ? "Personal" : "Personal");
    setTxt("newPerTypeSharedTxt", isEn ? "Shared" : "Compartido");
    setTxt("newPerTypeSharedTag", isEn ? "Coming soon" : "Próximamente");
    setTxt("newPerInheritTitle", isEn ? "Inherit people and base settings" : "Heredar personas y datos base");
    setTxt(
      "newPerInheritSub",
      isEn
        ? "Copies name, country/currency, frequency, pay type, and W-4 settings. Clears rate, hours, and resets actual income to 0.00."
        : "Copia nombre, país/moneda, frecuencia, tipo de pago y ajustes W-4. Sin tarifa, horas ni ingreso real."
    );
    setTxt("btnCancelNewPer", isEn ? "Cancel" : "Cancelar");
    setTxt("btnConfirmNewPer", isEn ? "Create Cut" : "Crear Corte");

    const closeBtn = document.getElementById("btnCloseNewPerModal");
    if (closeBtn) closeBtn.setAttribute("aria-label", isEn ? "Close create new cut" : "Cerrar crear nuevo corte");

    const titleInp = document.getElementById("newPerTitleInp");
    if (titleInp) {
      titleInp.placeholder = isEn ? "e.g. Paycheck 1 / Bi-weekly" : "Ej. Pago Ene 1 / Quincena";
      titleInp.value = "";
    }

    const freqSel = document.getElementById("newPerFreqSel");
    if (freqSel) {
      freqSel.innerHTML = getPayFreqOptions(isEn)
        .map((opt) => `<option value="${opt.value}">${esc(opt.label)}</option>`)
        .join("");
      freqSel.value = defs.freq;
    }

    const inheritWrap = document.getElementById("newPerInheritWrap");
    const inheritChk = document.getElementById("newPerInheritChk");
    if (inheritWrap) inheritWrap.classList.toggle("hidden", !defs.hasPrev);
    if (inheritChk) inheritChk.checked = !!defs.hasPrev;

    const modeSuggested = document.getElementById("newPerModeSuggested");
    const modeToday = document.getElementById("newPerModeToday");
    const modeManual = document.getElementById("newPerModeManual");
    if (modeSuggested) modeSuggested.checked = defs.defaultDateMode === "suggested";
    if (modeToday) modeToday.checked = defs.defaultDateMode !== "suggested";
    if (modeManual) modeManual.checked = false;

    const manualInp = document.getElementById("newPerDateManualInp");
    if (manualInp) {
      manualInp.setAttribute("aria-label", isEn ? "Manual cut date" : "Fecha manual del corte");
      manualInp.value = defs.suggestedDate || defs.todayDate;
    }

    updateNewPeriodModalPreview();
    refreshAllNoxSelects(modal);
    modal.classList.add("open");
    syncBudgetFabVisibility();
    syncFloatingMenuVisibility();

    if (titleInp && typeof titleInp.focus === "function") {
      setTimeout(() => {
        try { titleInp.focus(); } catch (e) {}
      }, 30);
    }
  }

  function addExpenseItemToCategory(catAdd, focusAndScroll = false) {
    const p = activePeriod();
    if (!p) return;
    const validCat = ["fixed", "variable", "debt", "savings"].includes(catAdd) ? catAdd : "variable";
    if (!p.items) p.items = [];
    if (focusAndScroll && normalizeBudgetSubTab(state.budgetSubTab) !== "expenses") {
      state.budgetSubTab = "expenses";
    }
    if (focusAndScroll && state.catTab !== "all" && state.catTab !== validCat) {
      state.catTab = "all";
    }
    if (state.collapsedBlocks && state.collapsedBlocks[validCat]) markExpanded("block:" + validCat);
    state.collapsedBlocks[validCat] = false;
    const newId = genEntityId("i");
    p.items.push({
      id: newId,
      pinId: newId,
      debtId: newId,
      cat: validCat,
      name: "",
      debtTotal: "",
      debtPriorPaid: "",
      debtRemaining: "",
      budgeted: "",
      pinBaseBudgeted: "",
      real: "",
      savingsKind: "deposit",
      owner: "shared",
      paid: false,
      recurring: false,
      pinFreq: "each",
      pinDay: (parseISODateParts(p.date) || {}).day || 1,
      pinDecision: "",
      pinPartialMode: "amount",
      pinPartialVal: "",
      pinPartialOpen: false,
      pinOpen: false,
      purchases: [],
      purchasesOpen: false,
      cardClosed: false,
      ...createSyncMeta({ updatedAt: Date.now(), updatedBy: state.deviceId || "local", deletedAt: null, schemaVersion: SYNC_SCHEMA_VERSION })
    });
    touchEntity(p, state.deviceId || "local");
    lastAddedItemId = newId;
    renderBudget();
    save(false);
    if (focusAndScroll) {
      const doFocusScroll = () => {
        const nameInp = document.querySelector(`[data-item="${newId}"][data-key="name"]`);
        const cardEl = (nameInp && nameInp.closest("[data-item-card]")) || document.querySelector(`[data-item-card="${newId}"]`);
        if (cardEl && typeof cardEl.scrollIntoView === "function") {
          cardEl.scrollIntoView({ behavior: prefersReducedMotion() ? "auto" : "smooth", block: "center" });
        }
        if (nameInp && typeof nameInp.focus === "function") {
          nameInp.focus({ preventScroll: true });
        }
      };
      if (typeof window !== "undefined" && typeof window.requestAnimationFrame === "function") {
        window.requestAnimationFrame(doFocusScroll);
      } else {
        doFocusScroll();
      }
    }
  }

  /* Global Delegated Clicks */
  document.addEventListener("click", (ev) => {
    if (speedDialOpen && !ev.target.closest("#speedDialMenu, #fabAddBtn")) {
      setSpeedDialOpen(false);
    }
    if (periodPickerOpen && !ev.target.closest("#periodSelectWrap")) {
      setPeriodPickerOpen(false);
    }
    const btn = ev.target.closest("[data-action]");
    if (!btn) return;
    const act = btn.getAttribute("data-action");
    const p = activePeriod();

    if (act === "skip-splash") {
      dismissSplash();
    } else if (act === "onb-set-lang") {
      const chosenLang = btn.getAttribute("data-lang") === "en" ? "en" : "es";
      onboardingDraft.lang = chosenLang;
      state.lang = chosenLang;
      renderAll();
    } else if (act === "complete-onboarding") {
      const sel = buildOnboardingSelection({
        lang: state.lang,
        country: onboardingDraft.country,
        currency: onboardingDraft.currency
      });
      if (!sel.isValid) return;
      state.lang = sel.lang;
      state.defaultCountry = sel.country;
      state.defaultCurrency = sel.currency;
      state.onboardingCompleted = true;
      save(true);
      renderAll();
      showToast(state.lang === "en"
        ? `Ready! Configured for ${getCountryName(state.defaultCountry, "en")} (${state.defaultCurrency})`
        : `¡Listo! Configurado para ${getCountryName(state.defaultCountry, "es")} (${state.defaultCurrency})`);
      if (!hasSeenTour() && !tourActive) {
        clearTimeout(autoTourTimer);
        autoTourTimer = setTimeout(() => {
          if (state.onboardingCompleted && !tourActive && !hasSeenTour() && !isAnyModalOpen()) {
            startTour();
          }
        }, 420);
      } else {
        scheduleCloudCoachmark(350);
      }
    } else if (act === "toggle-sidebar") {
      toggleSidebar();
    } else if (act === "close-sidebar") {
      closeSidebar();
    } else if (act === "switch-view") {
      setPeriodPickerOpen(false);
      state.view = btn.getAttribute("data-view");
      state.settingsCategory = null;
      if (state.view !== "settings") {
        prevSettingsView = state.view;
        state.prevView = state.view;
      }
      histSelectMode = false;
      histSelectedIds = {};
      closeMobileSidebar();
      renderAll();
      save(false);
    } else if (act === "open-full-budget") {
      state.view = "budget";
      state.settingsCategory = null;
      prevSettingsView = "budget";
      state.prevView = "budget";
      renderAll();
      save(false);
    } else if (act === "cloud-ping") {
      dismissCloudHint();
      save(true);
      closeAllModals();
      pendingRestoreSnapId = "";
      setSyncFeedback("", false);
      renderCloudSyncModal();
      const syncMod = document.getElementById("cloudSyncModal");
      if (syncMod) syncMod.classList.add("open");
      syncBudgetFabVisibility();
      syncFloatingMenuVisibility();
      syncAdapter.emitStatus(DEFAULT_BUDGET_ID).catch(() => {});
      refreshAutoSnapshotsUi().catch(() => {});
    } else if (act === "dismiss-cloud-hint") {
      dismissCloudHint();
    } else if (act === "sync-snap-create") {
      save(true);
      const isEn = state.lang === "en";
      queueAutoSnapshotTask(async () => {
        const res = await idbCreateAutoSnapshot(state, {
          budgetId: DEFAULT_BUDGET_ID,
          reason: "manual",
          changeCount: autoSnapshotCounter,
          maxKeep: AUTO_SNAPSHOT_MAX_KEEP
        });
        if (res.ok) {
          await idbSetAutoSnapshotCounter(0, DEFAULT_BUDGET_ID);
          await refreshAutoSnapshotsUi();
          setSyncFeedback(isEn ? "Local backup created." : "Respaldo local creado.", false);
          showToast(isEn ? "Local backup saved" : "Respaldo local guardado");
        } else {
          setSyncFeedback(isEn ? "Could not save local backup." : "No se pudo guardar el respaldo local.", true);
        }
      });
    } else if (act === "sync-snap-arm-restore") {
      pendingRestoreSnapId = btn.getAttribute("data-snap-id") || "";
      renderAutoSnapshotsPanel();
    } else if (act === "sync-snap-cancel-restore") {
      pendingRestoreSnapId = "";
      renderAutoSnapshotsPanel();
    } else if (act === "sync-snap-confirm-restore") {
      const snapId = btn.getAttribute("data-snap-id") || "";
      const isEn = state.lang === "en";
      pendingRestoreSnapId = "";
      queueAutoSnapshotTask(async () => {
        const targetState = await idbLoadAutoSnapshot(snapId);
        if (!targetState) {
          setSyncFeedback(isEn ? "Backup not found." : "No se encontró el respaldo.", true);
          await refreshAutoSnapshotsUi();
          return;
        }
        await idbCreateAutoSnapshot(state, {
          budgetId: DEFAULT_BUDGET_ID,
          reason: "before_restore",
          changeCount: autoSnapshotCounter,
          maxKeep: AUTO_SNAPSHOT_MAX_KEEP
        });
        const ok = applyRestoredSnapshotState(targetState);
        if (ok) {
          await idbSetAutoSnapshotCounter(0, DEFAULT_BUDGET_ID);
          await refreshAutoSnapshotsUi();
          setSyncFeedback(isEn ? "Backup restored. Previous state saved." : "Respaldo restaurado. Estado previo guardado.", false);
          showToast(isEn ? "Backup restored" : "Respaldo restaurado");
        } else {
          setSyncFeedback(isEn ? "Could not restore backup." : "No se pudo restaurar el respaldo.", true);
          await refreshAutoSnapshotsUi();
        }
      });
    } else if (act === "sync-now") {
      runCloudSyncNow(true).catch(() => {});
    } else if (act === "sync-signin") {
      const email = String((document.getElementById("syncEmailInp") || {}).value || "").trim();
      const pass = String((document.getElementById("syncPassInp") || {}).value || "");
      const isEn = state.lang === "en";
      setSyncFeedback(isEn ? "Signing in..." : "Iniciando sesión...", false);
      syncAdapter.signInWithPassword(email, pass).then(async (res) => {
        if (!res.ok) {
          setSyncFeedback(res.error || (isEn ? "Sign in failed" : "No se pudo iniciar sesión"), true);
          return;
        }
        const passEl = document.getElementById("syncPassInp");
        if (passEl) passEl.value = "";
        syncOtpSent = false;
        await handlePostAuthLinkCheck();
      });
    } else if (act === "sync-signup") {
      const email = String((document.getElementById("syncEmailInp") || {}).value || "").trim();
      const pass = String((document.getElementById("syncPassInp") || {}).value || "");
      const isEn = state.lang === "en";
      setSyncFeedback(isEn ? "Creating account..." : "Creando cuenta...", false);
      syncAdapter.signUpWithPassword(email, pass).then(async (res) => {
        if (!res.ok) {
          setSyncFeedback(res.error || (isEn ? "Sign up failed" : "No se pudo crear la cuenta"), true);
          return;
        }
        const passEl = document.getElementById("syncPassInp");
        if (passEl) passEl.value = "";
        if (res.needsEmailConfirm) {
          setSyncFeedback(isEn ? "Check your email to confirm your account." : "Revisa tu correo para confirmar tu cuenta.", false);
        } else {
          await handlePostAuthLinkCheck();
        }
      });
    } else if (act === "sync-send-otp") {
      const email = String((document.getElementById("syncEmailInp") || {}).value || "").trim();
      const isEn = state.lang === "en";
      setSyncFeedback(isEn ? "Sending link / code..." : "Enviando enlace / código...", false);
      syncAdapter.sendMagicLinkOrOtp(email).then((res) => {
        if (!res.ok) {
          setSyncFeedback(res.error || (isEn ? "Could not send code" : "No se pudo enviar el código"), true);
          return;
        }
        syncOtpSent = true;
        setSyncFeedback(isEn ? "Sent! Click the email link or enter the 6-digit code." : "¡Enviado! Abre el enlace o ingresa el código de 6 dígitos.", false);
        renderCloudSyncModal();
      });
    } else if (act === "sync-verify-otp") {
      const email = String((document.getElementById("syncEmailInp") || {}).value || "").trim();
      const code = String((document.getElementById("syncOtpInp") || {}).value || "").trim();
      const isEn = state.lang === "en";
      setSyncFeedback(isEn ? "Verifying code..." : "Verificando código...", false);
      syncAdapter.verifyEmailOtp(email, code).then(async (res) => {
        if (!res.ok) {
          setSyncFeedback(res.error || (isEn ? "Invalid code" : "Código inválido"), true);
          return;
        }
        syncOtpSent = false;
        const otpEl = document.getElementById("syncOtpInp");
        if (otpEl) otpEl.value = "";
        await handlePostAuthLinkCheck();
      });
    } else if (act === "sync-link-choice") {
      const strategy = btn.getAttribute("data-strategy") === "use_cloud" ? "use_cloud" : "merge";
      const isEn = state.lang === "en";
      setSyncFeedback(isEn ? "Syncing..." : "Sincronizando...", false);
      const runLink = async () => {
        if (strategy === "use_cloud") {
          await queueAutoSnapshotTask(async () => {
            await idbCreateAutoSnapshot(state, {
              budgetId: DEFAULT_BUDGET_ID,
              reason: "before_cloud_replace",
              changeCount: autoSnapshotCounter,
              maxKeep: AUTO_SNAPSHOT_MAX_KEEP
            });
          });
        }
        const res = await syncAdapter.executeInitialLink(strategy, { localState: state, budgetId: DEFAULT_BUDGET_ID });
        if (!res.ok) {
          setSyncFeedback(res.error || (isEn ? "Sync failed" : "Error al sincronizar"), true);
          return;
        }
        awaitingFirstLinkChoice = false;
        if (res.nextState) applyMergedStateFromCloud(res.nextState);
        await refreshAutoSnapshotsUi();
        setSyncFeedback(isEn ? "Device linked and synced." : "Dispositivo vinculado y sincronizado.", false);
        renderCloudSyncModal();
      };
      runLink().catch(() => {});
    } else if (act === "sync-link-export") {
      triggerDownload("NoxBudget_Respaldo_" + getLocalTodayISO() + ".json", JSON.stringify(state, null, 2), "application/json");
      setSyncFeedback(state.lang === "en" ? "Local JSON exported. Now choose an option above." : "Respaldo JSON exportado. Ahora elige una opción arriba.", false);
    } else if (act === "sync-signout") {
      awaitingFirstLinkChoice = false;
      syncOtpSent = false;
      syncAdapter.signOut().then(() => {
        setSyncFeedback(state.lang === "en" ? "Signed out. Local data remains intact." : "Sesión cerrada. Tus datos locales siguen intactos.", false);
        renderCloudSyncModal();
      });
    } else if (act === "open-settings") {
      closeMobileSidebar();
      closeAllModals();
      const targetCat = btn.getAttribute("data-cat") || "";
      const nav = resolveSettingsNav(
        { view: state.view, settingsCategory: state.settingsCategory, prevView: prevSettingsView },
        "open-settings",
        targetCat
      );
      prevSettingsView = nav.prevView;
      state.prevView = nav.prevView;
      state.view = nav.view;
      state.settingsCategory = nav.settingsCategory;
      renderAll();
      window.scrollTo({ top: 0, behavior: "instant" });
      save(false);
    } else if (act === "settings-open-cat") {
      const cat = btn.getAttribute("data-cat") || "";
      const nav = resolveSettingsNav(
        { view: state.view, settingsCategory: state.settingsCategory, prevView: prevSettingsView },
        "settings-open-cat",
        cat
      );
      state.view = nav.view;
      state.settingsCategory = nav.settingsCategory;
      renderSettings();
      window.scrollTo({ top: 0, behavior: "instant" });
      save(false);
    } else if (act === "settings-back") {
      const nav = resolveSettingsNav(
        { view: state.view, settingsCategory: state.settingsCategory, prevView: prevSettingsView },
        "settings-back"
      );
      state.view = nav.view;
      state.settingsCategory = nav.settingsCategory;
      renderAll();
      window.scrollTo({ top: 0, behavior: "instant" });
      save(false);
    } else if (act === "open-delete-data") {
      closeAllModals();
      syncTexts();
      const inp = document.getElementById("delDataConfirmInp");
      inp.value = "";
      inp.placeholder = state.lang === "en" ? "DELETE" : "BORRAR";
      document.getElementById("btnConfirmDelData").disabled = true;
      document.getElementById("deleteDataModal").classList.add("open");
      syncFloatingMenuVisibility();
    } else if (act === "confirm-delete-data") {
      const typed = (document.getElementById("delDataConfirmInp").value || "").trim().toUpperCase();
      if (typed !== "BORRAR" && typed !== "DELETE") return;
      const delTs = Date.now();
      const actor = state.deviceId || "local";
      if (!Array.isArray(state.tombstones)) state.tombstones = [];
      (state.periods || []).forEach((per) => {
        collectPeriodTombstones(per, actor, delTs).forEach((tb) => upsertTombstone(state.tombstones, tb));
      });
      (state.pinnedMonthly || []).forEach((tpl) => {
        const tb = buildTombstone({ entityType: "pinnedMonthly", id: tpl.id || tpl.pinId, updatedBy: actor, deletedAt: delTs });
        if (tb) upsertTombstone(state.tombstones, tb);
      });
      state.periods = [];
      state.pinnedMonthly = [];
      state.activeId = "";
      state.view = "home";
      histSelectMode = false;
      histSelectedIds = {};
      save(true);
      closeAllModals();
      renderAll();
      showToast(state.lang === "en" ? "All financial data deleted" : "Todos los datos financieros eliminados");
    } else if (act === "open-reset-settings") {
      closeAllModals();
      syncTexts();
      document.getElementById("resetSettingsModal").classList.add("open");
      syncFloatingMenuVisibility();
    } else if (act === "confirm-reset-settings") {
      state.lang = "es";
      state.theme = "light";
      state.accent = "#7851A9";
      state.defaultCountry = "US";
      state.defaultCurrency = "USD";
      state.onboardingCompleted = true;
      state.catTab = "all";
      state.collapsedBlocks = {};
      state.payrollClosed = false;
      state.calcRegionClosed = true;
      state.calcExtraClosed = false;
      state.splitClosed = false;
      state.histViewMode = "folders";
      state.histSortBy = "date";
      state.histSortDir = "desc";
      state.histShowDetails = true;
      state.collapsedMonths = {};
      save(true);
      closeAllModals();
      renderAll();
      showToast("Ajustes restaurados (datos intactos)");
    } else if (act === "toggle-hist-select") {
      histSelectMode = !histSelectMode;
      histSelectedIds = {};
      renderHistory();
    } else if (act === "set-hist-view") {
      state.histViewMode = btn.getAttribute("data-mode") || "folders";
      renderHistory();
      save(false);
    } else if (act === "toggle-hist-sort-dir") {
      state.histSortDir = (state.histSortDir || "desc") === "desc" ? "asc" : "desc";
      renderHistory();
      save(false);
    } else if (act === "toggle-month-folder") {
      if (ev.target.closest("button") && !ev.target.closest(".chev-btn")) return;
      const ymKey = btn.getAttribute("data-ym");
      if (ymKey) {
        if (!state.collapsedMonths) state.collapsedMonths = {};
        state.collapsedMonths[ymKey] = !state.collapsedMonths[ymKey];
        if (!state.collapsedMonths[ymKey]) markExpanded("month:" + ymKey);
        renderHistory();
        save(false);
      }
    } else if (act === "set-ann-mode") {
      state.annViewMode = btn.getAttribute("data-mode") || "summary";
      renderAnnual();
      save(false);
    } else if (act === "toggle-hist-item") {
      const hId = btn.getAttribute("data-id");
      if (hId) {
        histSelectedIds[hId] = !histSelectedIds[hId];
        renderHistory();
      }
    } else if (act === "hist-select-all") {
      const allSel = state.periods.length > 0 && state.periods.every((per) => !!histSelectedIds[per.id]);
      histSelectedIds = {};
      if (!allSel) {
        state.periods.forEach((per) => { histSelectedIds[per.id] = true; });
      }
      renderHistory();
    } else if (act === "open-bulk-delete") {
      const cnt = Object.keys(histSelectedIds).filter((k) => !!histSelectedIds[k]).length;
      if (cnt === 0) return;
      document.getElementById("bulkDelTitle").textContent = state.lang === "en" ? `Delete ${cnt} Budgets` : `Eliminar ${cnt} Presupuestos`;
      document.getElementById("bulkDelWarnTitle").textContent = state.lang === "en" ? "Confirm deletion?" : "¿Confirmas la eliminación?";
      document.getElementById("bulkDelWarnDesc").textContent = state.lang === "en"
        ? `Permanently delete the ${cnt} selected budget periods?`
        : `Se eliminarán permanentemente los ${cnt} presupuestos seleccionados del historial.`;
      document.getElementById("btnCancelBulkDel").textContent = tr("cancel");
      document.getElementById("btnConfirmBulkDel").textContent = state.lang === "en" ? "Delete" : "Eliminar";
      document.getElementById("bulkDeleteModal").classList.add("open");
      syncFloatingMenuVisibility();
    } else if (act === "confirm-bulk-delete") {
      const delTs = Date.now();
      const actor = state.deviceId || "local";
      if (!Array.isArray(state.tombstones)) state.tombstones = [];
      state.periods.forEach((per) => {
        if (histSelectedIds[per.id]) {
          collectPeriodTombstones(per, actor, delTs).forEach((tb) => upsertTombstone(state.tombstones, tb));
        }
      });
      state.periods = state.periods.filter((per) => !histSelectedIds[per.id]);
      histSelectedIds = {};
      histSelectMode = false;
      if (!state.periods.some((per) => per.id === state.activeId)) {
        state.activeId = state.periods.length > 0 ? state.periods[0].id : "";
      }
      save(true);
      closeAllModals();
      renderAll();
      showToast(state.lang === "en" ? "Selected budgets deleted" : "Presupuestos seleccionados eliminados");
    } else if (act === "open-room") {
      closeMobileSidebar();
      closeAllModals();
      syncTexts();
      renderRoomModal();
      document.getElementById("roomModal").classList.add("open");
      syncBudgetFabVisibility();
      syncFloatingMenuVisibility();
    } else if (act === "open-share") {
      closeAllModals();
      syncTexts();
      document.getElementById("shareModal").classList.add("open");
      syncBudgetFabVisibility();
      syncFloatingMenuVisibility();
    } else if (act === "open-install") {
      closeMobileSidebar();
      closeAllModals();
      syncTexts();
      document.getElementById("installModal").classList.add("open");
      syncBudgetFabVisibility();
      syncFloatingMenuVisibility();
    } else if (act === "trigger-pwa-install") {
      if (deferredInstallPrompt && typeof deferredInstallPrompt.prompt === "function") {
        const promptEvt = deferredInstallPrompt;
        Promise.resolve()
          .then(() => promptEvt.prompt())
          .then(() => promptEvt.userChoice)
          .then((choice) => {
            deferredInstallPrompt = null;
            if (choice && choice.outcome === "accepted") {
              isStandaloneApp = true;
              closeAllModals();
              showToast(tr("installSuccessToast"));
            }
            syncPwaInstallUi();
          })
          .catch(() => {
            deferredInstallPrompt = null;
            syncPwaInstallUi();
          });
      }
    } else if (act === "close-modals") {
      pendingDeletePeriodId = null;
      closeAllModals();
    } else if (act === "set-lang") {
      state.lang = btn.getAttribute("data-lang");
      renderAll();
      save(true);
    } else if (act === "set-theme") {
      state.theme = normalizeThemeId(btn.getAttribute("data-theme"));
      renderAll();
      save(true);
    } else if (act === "set-accent") {
      state.accent = btn.getAttribute("data-hex");
      renderAll();
      save(true);
    } else if (act === "toggle-calc-sec") {
      if (ev.target.closest("button") && !ev.target.closest(".chev-btn")) return;
      const sec = btn.getAttribute("data-sec");
      if (sec === "main") {
        state.payrollClosed = !state.payrollClosed;
        if (!state.payrollClosed) markExpanded("calc:main");
      } else if (sec === "region") {
        state.calcRegionClosed = !state.calcRegionClosed;
        if (!state.calcRegionClosed) markExpanded("calc:region");
      } else if (sec === "extra") {
        state.calcExtraClosed = !state.calcExtraClosed;
        if (!state.calcExtraClosed) markExpanded("calc:extra");
      }
      renderBudget();
      save(false);
    } else if (act === "toggle-earner-card") {
      if (!p) return;
      const eObj = (p.earners || []).find((x) => x.id === btn.getAttribute("data-id"));
      if (eObj) {
        eObj.cardClosed = !eObj.cardClosed;
        if (!eObj.cardClosed) markExpanded("earner:" + eObj.id);
        renderBudget();
        save(false);
      }
    } else if (act === "toggle-split") {
      if (ev.target.closest("button") && !ev.target.closest(".chev-btn")) return;
      state.splitClosed = !state.splitClosed;
      if (!state.splitClosed) markExpanded("calc:split");
      renderBudget();
      save(false);
    } else if (act === "toggle-period-picker") {
      setPeriodPickerOpen(!periodPickerOpen);
    } else if (act === "select-period") {
      const nextId = btn.getAttribute("data-id");
      setPeriodPickerOpen(false);
      if (nextId && nextId !== state.activeId) {
        syncPeriodsOrder();
        syncCrossPeriodDebtsAndSavings(state.periods, { tombstones: state.tombstones });
        state.activeId = nextId;
        renderAll();
        save(false);
      }
    } else if (act === "new-period") {
      setPeriodPickerOpen(false);
      closeAllModals();
      openNewPeriodModal();
    } else if (act === "confirm-new-period") {
      const isEn = state.lang === "en";
      const titleInp = document.getElementById("newPerTitleInp");
      const freqSel = document.getElementById("newPerFreqSel");
      const manualInp = document.getElementById("newPerDateManualInp");
      const errEl = document.getElementById("newPerErrMsg");
      const modeEl = document.querySelector('input[name="newPerDateMode"]:checked');
      const mode = modeEl ? modeEl.value : "today";
      const validFreqs = new Set(["52", "26", "24", "12", "1"]);
      const chosenFreq = freqSel && validFreqs.has(String(freqSel.value)) ? String(freqSel.value) : "26";
      const refPrev = newPeriodModalRefPeriod || activePeriod() || (state.periods && state.periods[0]) || null;
      const inheritChk = document.getElementById("newPerInheritChk");
      const shouldInheritBase = Boolean(refPrev && inheritChk && inheritChk.checked);
      const todayIso = getLocalTodayISO();
      let chosenDate = todayIso;
      if (mode === "suggested" && refPrev && refPrev.date) {
        chosenDate = computeNextPayDate(refPrev.date, chosenFreq);
      } else if (mode === "manual") {
        const rawManual = manualInp ? String(manualInp.value || "").trim() : "";
        if (!/^\d{4}-\d{2}-\d{2}$/.test(rawManual)) {
          if (errEl) {
            errEl.textContent = isEn ? "Please select a valid date." : "Por favor selecciona una fecha válida.";
            errEl.classList.remove("hidden");
          }
          if (manualInp && typeof manualInp.focus === "function") manualInp.focus();
          return;
        }
        chosenDate = rawManual;
      }
      if (errEl) {
        errEl.textContent = "";
        errEl.classList.add("hidden");
      }
      const chosenTitle = titleInp ? String(titleInp.value || "").trim() : "";
      const built = buildItemsForNewPeriod({
        prevPeriod: refPrev,
        newCutDate: chosenDate,
        allPeriods: state.periods || [],
        pinnedMonthly: state.pinnedMonthly || [],
        payFreq: chosenFreq
      });
      state.lastPayFreq = chosenFreq;
      const actor = state.deviceId || "local";
      const nowTs = Date.now();
      const np = createBlankPeriod(
        genEntityId("p"),
        chosenDate,
        chosenTitle,
        shouldInheritBase ? (refPrev.countryRule || "") : "",
        shouldInheritBase ? (refPrev.currency || "") : ""
      );
      np.payFreq = chosenFreq;
      if (shouldInheritBase) {
        np.earners = cloneEarnersStructureForNewPeriod(refPrev.earners, { actor, nowTs });
      }
      touchEntity(np, actor, nowTs);
      np.items = (built.items || []).map((it) => ({
        ...it,
        ...createSyncMeta({ updatedAt: nowTs, updatedBy: actor, deletedAt: null, schemaVersion: SYNC_SCHEMA_VERSION })
      }));
      state.pinnedMonthly = (built.nextPinnedMonthly || []).map((tpl) => {
        const normalizedTpl = normalizePinnedMonthlyObj(tpl);
        return normalizedTpl || tpl;
      });
      state.periods.unshift(np);
      syncPeriodsOrder();
      syncCrossPeriodDebtsAndSavings(state.periods, { tombstones: state.tombstones });
      state.activeId = np.id;
      lastCreatedPeriodId = np.id;
      newPeriodModalRefPeriod = null;
      state.view = "budget";
      closeAllModals();
      renderAll();
      save(true);
      const alertCount = built.items.filter((it) => {
        if (!it.recurring || it.pinFreq !== "monthly") return false;
        const evPin = evaluateMonthlyPinDue({ cutDate: chosenDate, dueDay: it.pinDay || 1, payFreq: chosenFreq });
        return evPin.needsAdvanceReserve;
      }).length;
      const debtCarriedCount = built.items.filter((it) => it.cat === "debt" && num(it.debtTotal) > 0).length;
      if (built.items.length > 0) {
        if (alertCount > 0) {
          showToast(isEn
            ? `Cut created with ${built.items.length} item(s) (${alertCount} due before next pay ⚠️)`
            : `Corte creado con ${built.items.length} partida(s) (${alertCount} vence(n) antes del próx. pago ⚠️)`);
        } else if (debtCarriedCount > 0) {
          showToast(isEn
            ? `Cut created with ${built.items.length} item(s) (${debtCarriedCount} active debt(s) carried)`
            : `Corte creado con ${built.items.length} partida(s) (${debtCarriedCount} deuda(s) con saldo activo)`);
        } else {
          showToast(isEn
            ? `Cut created with ${built.items.length} recurring item(s)`
            : `Corte creado con ${built.items.length} gasto(s) recurrente(s)`);
        }
      } else {
        showToast(isEn ? "New blank cut created" : "Nuevo corte en blanco creado");
      }
    } else if (act === "delete-period") {
      if (!p) return;
      pendingDeletePeriodId = p.id;
      closeAllModals();
      syncTexts();
      const natD = formatNaturalDate(p.date, "short", state.lang);
      const cutTitle = p.title || (state.lang === "en" ? "Untitled Budget" : "Presupuesto Sin Título");
      setTxt("delPeriodTargetInfo", `${cutTitle} — ${natD}`);
      document.getElementById("deletePeriodModal").classList.add("open");
      syncBudgetFabVisibility();
      syncFloatingMenuVisibility();
    } else if (act === "confirm-delete-period") {
      const targetId = pendingDeletePeriodId || (p && p.id);
      if (!targetId) {
        closeAllModals();
        return;
      }
      const victimPer = state.periods.find((x) => x.id === targetId);
      if (victimPer) {
        if (!Array.isArray(state.tombstones)) state.tombstones = [];
        collectPeriodTombstones(victimPer, state.deviceId || "local", Date.now()).forEach((tb) => {
          upsertTombstone(state.tombstones, tb);
        });
      }
      state.periods = state.periods.filter((x) => x.id !== targetId);
      state.activeId = state.periods.length > 0 ? state.periods[0].id : "";
      pendingDeletePeriodId = null;
      closeAllModals();
      renderAll();
      save(true);
      showToast(state.lang === "en" ? "Budget period deleted" : "Presupuesto eliminado");
    } else if (act === "open-period") {
      syncCrossPeriodDebtsAndSavings(state.periods, { tombstones: state.tombstones });
      state.activeId = btn.getAttribute("data-id");
      state.view = "budget";
      renderAll();
      save(false);
    } else if (act === "add-earner") {
      if (!p) return;
      if (!p.earners) p.earners = [];
      const newEid = genEntityId("e");
      const wasClosed = !!state.payrollClosed;
      p.earners.push({
        id: newEid, name: "", active: true, cardClosed: false, payType: "", rate: "",
        hours1: "", hours2: "", bonusMode: "tip", tips: "", bonusUnitAmount: "", bonusUnits: "",
        realIncome: "", overtime: false, payFreq: "",
        w4: "", step2: false, residency: "", state: "", preTax: "", step3: "", step4c: "", w4Open: false,
        ...createSyncMeta({ updatedAt: Date.now(), updatedBy: state.deviceId || "local", deletedAt: null, schemaVersion: SYNC_SCHEMA_VERSION })
      });
      touchEntity(p, state.deviceId || "local");
      lastAddedEarnerId = newEid;
      if (wasClosed) markExpanded("calc:main");
      state.payrollClosed = false;
      renderBudget();
      save(false);
    } else if (act === "del-earner") {
      if (!p) return;
      const eid = btn.getAttribute("data-id");
      const removeEarnerNow = (curP) => {
        if (!curP) return;
        const tb = buildTombstone({ entityType: "earner", id: eid, periodId: curP.id, updatedBy: state.deviceId || "local", deletedAt: Date.now() });
        if (tb) {
          if (!Array.isArray(state.tombstones)) state.tombstones = [];
          upsertTombstone(state.tombstones, tb);
        }
        curP.earners = (curP.earners || []).filter((x) => x.id !== eid);
        touchEntity(curP, state.deviceId || "local");
        renderBudget();
        save(false);
      };
      const cardEl = btn.closest(".earner-card");
      if (cardEl && !prefersReducedMotion()) {
        if (deletingEarnerIds[eid]) return;
        deletingEarnerIds[eid] = true;
        cardEl.classList.add("anim-item-exit");
        setTimeout(() => {
          delete deletingEarnerIds[eid];
          removeEarnerNow(activePeriod());
        }, 155);
      } else {
        removeEarnerNow(p);
      }
    } else if (act === "toggle-w4") {
      if (!p) return;
      const wEarner = (p.earners || []).find((x) => x.id === btn.getAttribute("data-id"));
      if (wEarner) {
        wEarner.w4Open = !wEarner.w4Open;
        if (wEarner.w4Open) markExpanded("w4:" + wEarner.id);
        renderBudget();
        save(false);
      }
    } else if (act === "add-extra") {
      if (!p) return;
      if (!p.extraIncomes) p.extraIncomes = [];
      const newExId = genEntityId("ex");
      const wasExtraClosed = !!state.calcExtraClosed;
      p.extraIncomes.push({
        id: newExId, label: "", amount: "", owner: "shared", received: false,
        ...createSyncMeta({ updatedAt: Date.now(), updatedBy: state.deviceId || "local", deletedAt: null, schemaVersion: SYNC_SCHEMA_VERSION })
      });
      touchEntity(p, state.deviceId || "local");
      lastAddedExtraId = newExId;
      if (wasExtraClosed) markExpanded("calc:extra");
      state.calcExtraClosed = false;
      renderBudget();
      save(false);
    } else if (act === "del-extra") {
      if (!p) return;
      const xid = btn.getAttribute("data-id");
      const removeExtraNow = (curP) => {
        if (!curP) return;
        const tb = buildTombstone({ entityType: "extra", id: xid, periodId: curP.id, updatedBy: state.deviceId || "local", deletedAt: Date.now() });
        if (tb) {
          if (!Array.isArray(state.tombstones)) state.tombstones = [];
          upsertTombstone(state.tombstones, tb);
        }
        curP.extraIncomes = (curP.extraIncomes || []).filter((x) => x.id !== xid);
        touchEntity(curP, state.deviceId || "local");
        renderBudget();
        save(false);
      };
      const rowEl = btn.closest(".extra-row");
      if (rowEl && !prefersReducedMotion()) {
        if (deletingExtraIds[xid]) return;
        deletingExtraIds[xid] = true;
        rowEl.classList.add("anim-item-exit");
        setTimeout(() => {
          delete deletingExtraIds[xid];
          removeExtraNow(activePeriod());
        }, 155);
      } else {
        removeExtraNow(p);
      }
    } else if (act === "set-split-mode") {
      if (!p) return;
      p.splitMode = btn.getAttribute("data-mode");
      touchEntity(p, state.deviceId || "local");
      renderBudget();
      save(false);
    } else if (act === "set-budget-subtab") {
      switchBudgetSubTab(btn.getAttribute("data-subtab"));
    } else if (act === "set-cattab") {
      state.catTab = btn.getAttribute("data-tab");
      renderBudget();
      save(false);
    } else if (act === "toggle-block") {
      if (ev.target.closest("button") && !ev.target.closest(".chev-btn")) return;
      const c = btn.getAttribute("data-cat");
      state.collapsedBlocks[c] = !state.collapsedBlocks[c];
      const blockEl = btn.closest("[data-block-card]") || document.querySelector(`[data-block-card="${c}"]`);
      if (blockEl) {
        syncBlockCollapseUi(blockEl, c, !!state.collapsedBlocks[c]);
      } else {
        renderBudget();
      }
      save(false);
    } else if (act === "expand-all") {
      state.collapsedBlocks = {};
      document.querySelectorAll("[data-block-card]").forEach((blockEl) => {
        syncBlockCollapseUi(blockEl, blockEl.getAttribute("data-block-card"), false);
      });
      save(false);
    } else if (act === "collapse-all") {
      state.collapsedBlocks = { fixed: true, variable: true, debt: true, savings: true };
      document.querySelectorAll("[data-block-card]").forEach((blockEl) => {
        syncBlockCollapseUi(blockEl, blockEl.getAttribute("data-block-card"), true);
      });
      save(false);
    } else if (act === "add-item") {
      addExpenseItemToCategory(btn.getAttribute("data-cat"), true);
    } else if (act === "toggle-speed-dial") {
      setSpeedDialOpen(!speedDialOpen);
    } else if (act === "close-speed-dial") {
      setSpeedDialOpen(false);
    } else if (act === "speed-dial-add") {
      const sdCat = btn.getAttribute("data-cat");
      setSpeedDialOpen(false);
      addExpenseItemToCategory(sdCat, true);
    } else if (act === "toggle-item-card") {
      if (!p) return;
      const itemId = btn.getAttribute("data-id");
      const targetItem = (p.items || []).find((x) => x.id === itemId);
      if (targetItem) {
        targetItem.cardClosed = !targetItem.cardClosed;
        const cardEl = btn.closest("[data-item-card]") || document.querySelector(`[data-item-card="${itemId}"]`);
        if (cardEl) {
          syncExpenseCardCollapsedUi(cardEl, targetItem);
          const blockEl = cardEl.closest("[data-block-card]");
          if (blockEl) syncCatCardsToggleBtn(blockEl, targetItem.cat, p);
        } else {
          renderBudget();
        }
        save(false);
      }
    } else if (act === "toggle-cat-cards") {
      if (!p) return;
      const catKey = btn.getAttribute("data-cat");
      const catItems = (p.items || []).filter((it) => it.cat === catKey);
      if (catItems.length === 0) return;
      const { allCollapsed } = getCategoryCardsToggleState(catItems);
      const nextClosed = !allCollapsed;
      catItems.forEach((it) => {
        it.cardClosed = nextClosed;
      });
      state.collapsedBlocks[catKey] = false;
      const blockEl = btn.closest("[data-block-card]") || document.querySelector(`[data-block-card="${catKey}"]`);
      if (blockEl) {
        syncBlockCollapseUi(blockEl, catKey, false);
        catItems.forEach((it) => {
          const cEl = blockEl.querySelector(`[data-item-card="${it.id}"]`);
          if (cEl) syncExpenseCardCollapsedUi(cEl, it);
        });
        syncCatCardsToggleBtn(blockEl, catKey, p);
      } else {
        renderBudget();
      }
      save(false);
    } else if (act === "set-savings-kind") {
      if (!p) return;
      const skItem = (p.items || []).find((x) => x.id === btn.getAttribute("data-id"));
      if (skItem) {
        skItem.savingsKind = btn.getAttribute("data-kind") === "withdrawal" ? "withdrawal" : "deposit";
        touchEntity(skItem, state.deviceId || "local");
        renderBudget();
        save(false);
      }
    } else if (act === "add-purchase") {
      if (!p) return;
      const targetIt = (p.items || []).find((x) => x.id === btn.getAttribute("data-id"));
      if (targetIt) {
        const wasDrawerClosed = targetIt.purchasesOpen === false || !(Array.isArray(targetIt.purchases) && targetIt.purchases.length > 0);
        if (!Array.isArray(targetIt.purchases)) targetIt.purchases = [];
        const nowTs = Date.now();
        const actor = state.deviceId || "local";
        if (targetIt.purchases.length === 0 && num(targetIt.real) !== 0) {
          const initAmt = Math.abs(num(targetIt.real));
          const initKind = (targetIt.cat === "savings" && (targetIt.savingsKind === "withdrawal" || num(targetIt.real) < 0))
            ? "withdrawal"
            : "deposit";
          targetIt.purchases.push({
            id: genEntityId("pu"),
            note: targetIt.name || (targetIt.cat === "savings"
              ? (state.lang === "en" ? "Initial movement" : "Movimiento inicial")
              : (state.lang === "en" ? "Initial entry" : "Registro inicial")),
            amount: String(initAmt),
            date: p.date || getLocalTodayISO(),
            kind: initKind,
            ...createSyncMeta({ updatedAt: nowTs, updatedBy: actor, deletedAt: null, schemaVersion: SYNC_SCHEMA_VERSION })
          });
        }
        const newPurchaseId = genEntityId("pu");
        targetIt.purchases.push({
          id: newPurchaseId,
          note: "",
          amount: "",
          date: getLocalTodayISO(),
          kind: "deposit",
          ...createSyncMeta({ updatedAt: nowTs, updatedBy: actor, deletedAt: null, schemaVersion: SYNC_SCHEMA_VERSION })
        });
        touchEntity(targetIt, actor, nowTs);
        targetIt.cardClosed = false;
        targetIt.purchasesOpen = true;
        if (wasDrawerClosed) markExpanded("purchases:" + targetIt.id);
        renderBudget();
        save(false);
        const doPurchaseFocusScroll = () => {
          const noteInp = document.querySelector(`[data-purchase-item="${targetIt.id}"][data-purchase-id="${newPurchaseId}"][data-key="note"]`);
          const purRow = noteInp ? noteInp.closest(".purchase-row") : null;
          const scrollTarget = purRow || noteInp;
          if (scrollTarget && typeof scrollTarget.scrollIntoView === "function") {
            scrollTarget.scrollIntoView({ behavior: prefersReducedMotion() ? "auto" : "smooth", block: "center" });
          }
          if (noteInp && typeof noteInp.focus === "function") {
            noteInp.focus({ preventScroll: true });
          }
        };
        if (typeof window !== "undefined" && typeof window.requestAnimationFrame === "function") {
          window.requestAnimationFrame(doPurchaseFocusScroll);
        } else {
          doPurchaseFocusScroll();
        }
      }
    } else if (act === "toggle-purchases") {
      if (!p) return;
      const togIt = (p.items || []).find((x) => x.id === btn.getAttribute("data-id"));
      if (togIt) {
        togIt.purchasesOpen = togIt.purchasesOpen === false ? true : false;
        const cardEl = btn.closest("[data-item-card]") || document.querySelector(`[data-item-card="${togIt.id}"]`);
        if (cardEl) {
          syncPurchasesCollapseUi(cardEl, togIt);
        } else {
          renderBudget();
        }
        save(false);
      }
    } else if (act === "del-purchase") {
      if (!p) return;
      const pItemId = btn.getAttribute("data-item-id");
      const pId = btn.getAttribute("data-purchase-id");
      const parentIt = (p.items || []).find((x) => x.id === pItemId);
      if (parentIt && Array.isArray(parentIt.purchases)) {
        const actor = state.deviceId || "local";
        const nowTs = Date.now();
        const tb = buildTombstone({ entityType: "purchase", id: pId, periodId: p.id, itemId: parentIt.id, updatedBy: actor, deletedAt: nowTs });
        if (tb) {
          if (!Array.isArray(state.tombstones)) state.tombstones = [];
          upsertTombstone(state.tombstones, tb);
        }
        parentIt.purchases = parentIt.purchases.filter((pu) => pu.id !== pId);
        if (parentIt.purchases.length === 0) {
          parentIt.real = "";
          parentIt.purchasesOpen = false;
        }
        touchEntity(parentIt, actor, nowTs);
        renderBudget();
        save(false);
      }
    } else if (act === "toggle-recurring") {
      if (!p) return;
      const rItem = (p.items || []).find((x) => x.id === btn.getAttribute("data-id"));
      if (rItem) {
        if (!rItem.recurring) {
          rItem.recurring = true;
          rItem.pinId = rItem.pinId || rItem.id;
          rItem.pinFreq = rItem.pinFreq === "monthly" ? "monthly" : "each";
          rItem.pinDay = Math.max(1, Math.min(31, Math.round(num(rItem.pinDay) || (parseISODateParts(p.date) || {}).day || 1)));
          if (!rItem.pinBaseBudgeted && rItem.budgeted) rItem.pinBaseBudgeted = rItem.budgeted;
          rItem.pinOpen = true;
          touchEntity(rItem, state.deviceId || "local");
        } else {
          rItem.pinOpen = !rItem.pinOpen;
        }
        if (rItem.pinOpen) markExpanded("pin:" + rItem.id);
        renderBudget();
        save(false);
      }
    } else if (act === "close-pin-panel") {
      if (!p) return;
      const cItem = (p.items || []).find((x) => x.id === btn.getAttribute("data-id"));
      if (cItem) {
        cItem.pinOpen = false;
        renderBudget();
        save(false);
      }
    } else if (act === "unpin-item") {
      if (!p) return;
      const uItem = (p.items || []).find((x) => x.id === btn.getAttribute("data-id"));
      if (uItem) {
        const actor = state.deviceId || "local";
        const nowTs = Date.now();
        const pid = String(uItem.pinId || uItem.id);
        uItem.recurring = false;
        uItem.pinOpen = false;
        uItem.pinDecision = "";
        uItem.pinPartialOpen = false;
        touchEntity(uItem, actor, nowTs);
        const removedPin = (state.pinnedMonthly || []).find((t) => String(t.pinId) === pid);
        if (removedPin) {
          if (!Array.isArray(state.tombstones)) state.tombstones = [];
          const tb = buildTombstone({ entityType: "pinnedMonthly", id: removedPin.id || removedPin.pinId, updatedBy: actor, deletedAt: nowTs });
          if (tb) upsertTombstone(state.tombstones, tb);
        }
        state.pinnedMonthly = (state.pinnedMonthly || []).filter((t) => String(t.pinId) !== pid);
        renderBudget();
        save(false);
        showToast(state.lang === "en" ? "Unpinned from future periods" : "Desfijado de futuros cortes");
      }
    } else if (act === "set-pin-freq") {
      if (!p) return;
      const fItem = (p.items || []).find((x) => x.id === btn.getAttribute("data-id"));
      if (fItem) {
        const actor = state.deviceId || "local";
        const nowTs = Date.now();
        const freq = btn.getAttribute("data-freq") === "monthly" ? "monthly" : "each";
        fItem.recurring = true;
        fItem.pinId = fItem.pinId || fItem.id;
        fItem.pinFreq = freq;
        fItem.pinDay = Math.max(1, Math.min(31, Math.round(num(fItem.pinDay) || (parseISODateParts(p.date) || {}).day || 1)));
        if (!fItem.pinBaseBudgeted && fItem.budgeted) fItem.pinBaseBudgeted = fItem.budgeted;
        fItem.pinOpen = true;
        touchEntity(fItem, actor, nowTs);
        if (freq === "monthly") {
          const idxM = (state.pinnedMonthly || []).findIndex((t) => String(t.pinId) === String(fItem.pinId));
          const tpl = {
            id: String(idxM >= 0 && state.pinnedMonthly[idxM].id ? state.pinnedMonthly[idxM].id : fItem.pinId),
            pinId: String(fItem.pinId),
            cat: fItem.cat,
            name: fItem.name,
            budgeted: String(fItem.pinBaseBudgeted || fItem.budgeted || ""),
            owner: fItem.owner || "shared",
            pinDay: fItem.pinDay,
            ...createSyncMeta({ updatedAt: nowTs, updatedBy: actor, deletedAt: null, schemaVersion: SYNC_SCHEMA_VERSION })
          };
          if (idxM >= 0) state.pinnedMonthly[idxM] = tpl;
          else state.pinnedMonthly.push(tpl);
        } else {
          fItem.pinDecision = "";
          fItem.pinPartialOpen = false;
          const removedPin = (state.pinnedMonthly || []).find((t) => String(t.pinId) === String(fItem.pinId));
          if (removedPin) {
            if (!Array.isArray(state.tombstones)) state.tombstones = [];
            const tb = buildTombstone({ entityType: "pinnedMonthly", id: removedPin.id || removedPin.pinId, updatedBy: actor, deletedAt: nowTs });
            if (tb) upsertTombstone(state.tombstones, tb);
          }
          state.pinnedMonthly = (state.pinnedMonthly || []).filter((t) => String(t.pinId) !== String(fItem.pinId));
        }
        renderBudget();
        save(false);
      }
    } else if (act === "toggle-pin-partial") {
      if (!p) return;
      const ptItem = (p.items || []).find((x) => x.id === btn.getAttribute("data-id"));
      if (ptItem) {
        if (!ptItem.pinBaseBudgeted && ptItem.budgeted) ptItem.pinBaseBudgeted = ptItem.budgeted;
        ptItem.pinPartialOpen = !ptItem.pinPartialOpen;
        if (ptItem.pinPartialOpen) {
          markExpanded("pinpartial:" + ptItem.id);
          if (!ptItem.pinPartialVal && ptItem.budgeted) {
            ptItem.pinPartialVal = ptItem.pinPartialMode === "pct"
              ? (num(ptItem.pinBaseBudgeted) > 0 ? String(Math.round((num(ptItem.budgeted) / num(ptItem.pinBaseBudgeted)) * 100)) : "")
              : String(ptItem.budgeted);
          }
        }
        renderBudget();
        save(false);
      }
    } else if (act === "set-pin-partial-mode") {
      if (!p) return;
      const pmItem = (p.items || []).find((x) => x.id === btn.getAttribute("data-id"));
      if (pmItem) {
        const nextMode = btn.getAttribute("data-mode") === "pct" ? "pct" : "amount";
        const targetAmt = Math.max(num(pmItem.pinBaseBudgeted), num(pmItem.budgeted));
        if (!pmItem.pinBaseBudgeted && targetAmt > 0) pmItem.pinBaseBudgeted = targetAmt.toFixed(2);
        const curAmt = num(pmItem.budgeted);
        pmItem.pinPartialMode = nextMode;
        pmItem.pinPartialOpen = true;
        if (nextMode === "pct") {
          pmItem.pinPartialVal = targetAmt > 0 ? String(+( (curAmt / targetAmt) * 100 ).toFixed(1).replace(/\.0$/, "")) : "";
        } else {
          pmItem.pinPartialVal = curAmt > 0 ? curAmt.toFixed(2) : "";
        }
        touchEntity(pmItem, state.deviceId || "local");
        renderBudget();
        save(false);
      }
    } else if (act === "pin-fill-remaining") {
      if (!p) return;
      const frItem = (p.items || []).find((x) => x.id === btn.getAttribute("data-id"));
      if (frItem) {
        const meta = computeItemPinMeta(frItem, p);
        const targetAmt = meta.acc ? meta.acc.targetAmount : Math.max(num(frItem.pinBaseBudgeted), num(frItem.budgeted));
        const priorAmt = meta.acc ? meta.acc.priorAccumulated : 0;
        const fillAmt = Math.max(0, +(targetAmt - priorAmt).toFixed(2));
        if (!frItem.pinBaseBudgeted && targetAmt > 0) frItem.pinBaseBudgeted = targetAmt.toFixed(2);
        frItem.budgeted = fillAmt.toFixed(2);
        frItem.pinDecision = priorAmt > 0 ? "partial" : "";
        if (frItem.pinPartialMode === "pct") {
          frItem.pinPartialVal = targetAmt > 0 ? String(+((fillAmt / targetAmt) * 100).toFixed(1).replace(/\.0$/, "")) : "100";
        } else {
          frItem.pinPartialVal = fillAmt.toFixed(2);
        }
        touchEntity(frItem, state.deviceId || "local");
        renderBudget();
        save(false);
      }
    } else if (act === "del-item") {
      if (!p) return;
      const iid = btn.getAttribute("data-id");
      const removeItemNow = () => {
        const curP = activePeriod();
        if (!curP) return;
        const actor = state.deviceId || "local";
        const nowTs = Date.now();
        if (!Array.isArray(state.tombstones)) state.tombstones = [];
        const victim = (curP.items || []).find((x) => x.id === iid);
        if (victim) {
          const itTb = buildTombstone({
            entityType: "item",
            id: victim.id,
            periodId: curP.id,
            pinId: victim.pinId || "",
            debtId: victim.debtId || "",
            updatedBy: actor,
            deletedAt: nowTs
          });
          if (itTb) upsertTombstone(state.tombstones, itTb);
          (victim.purchases || []).forEach((pu) => {
            if (!pu || !pu.id) return;
            const puTb = buildTombstone({ entityType: "purchase", id: pu.id, periodId: curP.id, itemId: victim.id, updatedBy: actor, deletedAt: nowTs });
            if (puTb) upsertTombstone(state.tombstones, puTb);
          });
          if (victim.pinId) {
            const pid = String(victim.pinId);
            const removedPin = (state.pinnedMonthly || []).find((t) => String(t.pinId) === pid);
            if (removedPin) {
              const pTb = buildTombstone({ entityType: "pinnedMonthly", id: removedPin.id || removedPin.pinId, updatedBy: actor, deletedAt: nowTs });
              if (pTb) upsertTombstone(state.tombstones, pTb);
            }
            state.pinnedMonthly = (state.pinnedMonthly || []).filter((t) => String(t.pinId) !== pid);
          }
        }
        curP.items = (curP.items || []).filter((x) => x.id !== iid);
        touchEntity(curP, actor, nowTs);
        renderBudget();
        save(false);
      };
      const cardEl = btn.closest(".expense-card");
      if (cardEl && !prefersReducedMotion()) {
        if (deletingItemIds[iid]) return;
        deletingItemIds[iid] = true;
        cardEl.classList.add("anim-item-exit");
        setTimeout(() => {
          delete deletingItemIds[iid];
          removeItemNow();
        }, 155);
      } else {
        removeItemNow();
      }
    } else if (act === "export-json") {
      triggerDownload("NoxBudget_Respaldo_" + getLocalTodayISO() + ".json", JSON.stringify(state, null, 2), "application/json");
      showToast(state.lang === "en" ? "JSON backup downloaded" : "Respaldo JSON descargado");
    } else if (act === "export-csv") {
      const rows = [["Fecha", "Corte", "Moneda", "Tasa_Base", "Categoria", "Concepto", "Presupuestado", "Real", "Compras_Detalle", "Pagado", "Recurrente"]];
      state.periods.forEach((per) => {
        const effCurr = effectiveCurrency(per, state.defaultCurrency);
        (per.items || []).forEach((it) => {
          const puSummary = (it.purchases || []).map((pu) => `${pu.note || "Compra"} (${num(pu.amount).toFixed(2)})`).join(" | ");
          rows.push([
            per.date || "",
            '"' + String(per.title || "").replace(/"/g, '""') + '"',
            effCurr,
            per.fxRate || "1",
            it.cat || "variable",
            '"' + String(it.name || "").replace(/"/g, '""') + '"',
            num(it.budgeted).toFixed(2),
            (it.cat === "savings" ? getSavingsItemFlow(it).net : getItemRealSpent(it)).toFixed(2),
            '"' + puSummary.replace(/"/g, '""') + '"',
            it.paid ? "Si" : "No",
            it.recurring ? "Si" : "No"
          ]);
        });
      });
      const csv = rows.map((r) => r.join(",")).join("\n");
      triggerDownload("NoxBudget_Excel_" + getLocalTodayISO() + ".csv", "\uFEFF" + csv, "text/csv;charset=utf-8");
      showToast(state.lang === "en" ? "CSV file for Excel downloaded" : "Archivo CSV para Excel descargado");
    } else if (act === "trigger-import") {
      document.getElementById("importJsonFile").click();
    } else if (act === "imp-select-table") {
      importPreviewState.activeTableId = btn.getAttribute("data-table-id") || "all";
      renderImportPreview();
    } else if (act === "imp-focus-sheet") {
      const sName = btn.getAttribute("data-sheet-name") || "";
      importPreviewState.activeTableId = sName ? `sheet:${sName}` : "all";
      renderImportPreview();
    } else if (act === "imp-sheets-all" || act === "imp-sheets-none") {
      const nextSel = act === "imp-sheets-all";
      (importPreviewState.sheets || []).forEach((s) => { s.selected = nextSel; });
      renderImportPreview();
    } else if (act === "imp-dismiss-mobile-notice") {
      importPreviewState.mobileNoticeDismissed = true;
      syncImportMobileNotice();
    } else if (act === "imp-bulk-kind") {
      const kind = btn.getAttribute("data-kind") || "expense";
      const activeTbl = importPreviewState.activeTableId || "all";
      importPreviewState.rows.forEach((r) => {
        const matches = activeTbl === "all" ||
          (activeTbl.indexOf("sheet:") === 0 ? r.sheetName === activeTbl.slice(6) : r.tableId === activeTbl);
        if (matches) r.kind = kind;
      });
      renderImportPreview();
    } else if (act === "confirm-import-preview") {
      const built = buildPeriodsFromImportPreview(importPreviewState, {
        lang: state.lang,
        activePeriod: activePeriod(),
        nowTs: Date.now()
      });

      if (built.incAdded + built.expAdded === 0) return;

      if (built.mode === "per_sheet" || built.mode === "new") {
        // Insert and sort chronologically (newest first)
        for (let k = built.createdPeriods.length - 1; k >= 0; k--) {
          state.periods.unshift(built.createdPeriods[k]);
        }
        syncPeriodsOrder();
        if (built.createdPeriods.length > 0) {
          // Activate most recent cut by date among imported periods
          const sortedBest = sortPeriodsByDateDesc(built.createdPeriods);
          state.activeId = sortedBest[0].id;
        }
      }

      state.view = "budget";
      save(true);
      closeAllModals();
      renderAll();

      const cutsCount = built.createdPeriods.length;
      if (built.mode === "per_sheet" && cutsCount > 0) {
        showToast(state.lang === "en"
          ? `Created ${cutsCount} independent period(s) (${built.incAdded} income, ${built.expAdded} expenses)`
          : `Se crearon ${cutsCount} corte(s) independientes (${built.incAdded} ingresos, ${built.expAdded} gastos)`);
      } else {
        showToast(state.lang === "en"
          ? `Loaded ${built.incAdded} income(s) and ${built.expAdded} expense(s)`
          : `Se cargaron ${built.incAdded} ingreso(s) y ${built.expAdded} gasto(s)`);
      }
    } else if (act === "download-clean-template") {
      const blankHtml = buildStandaloneHtml(defaultData());
      triggerDownload("NoxBudget_Plantilla_Limpia.html", blankHtml, "text/html;charset=utf-8");
      showToast(state.lang === "en" ? "Blank template downloaded" : "Plantilla en blanco descargada");
    } else if (act === "create-room") {
      const code = "NOX-" + Math.floor(100 + Math.random() * 900);
      state.roomCode = code;
      save(true);
      renderRoomModal();
      renderNavigation();
    } else if (act === "join-room") {
      const inpCode = (document.getElementById("joinRoomInp").value || "").trim().toUpperCase();
      if (!inpCode) return;
      state.roomCode = inpCode.indexOf("NOX-") === 0 ? inpCode : ("NOX-" + inpCode);
      save(true);
      renderRoomModal();
      renderNavigation();
    } else if (act === "leave-room") {
      state.roomCode = "";
      save(true);
      renderRoomModal();
      renderNavigation();
    } else if (act === "copy-room-link") {
      const shareUrl = window.location.href.split("?")[0] + "?room=" + encodeURIComponent(state.roomCode);
      const ta = document.createElement("textarea");
      ta.value = shareUrl;
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand("copy"); } catch (e) {}
      document.body.removeChild(ta);
      document.getElementById("roomCopyFeedback").textContent = (state.lang === "en" ? "Link copied: " : "Enlace copiado: ") + shareUrl;
    } else if (act === "start-tour") {
      closeSidebar();
      closeMobileSidebar();
      startTour();
    } else if (act === "end-tour") {
      endTour();
    } else if (act === "tour-next") {
      const meta = getTourStepConfig(state.lang, tourStep);
      if (!meta.isLast) {
        tourStep = meta.index + 1;
        renderTourHud();
      } else {
        endTour();
      }
    } else if (act === "tour-prev") {
      if (tourStep > 0) {
        tourStep--;
        renderTourHud();
      }
    }
  });

  /* Live Input Handler */
  document.addEventListener("input", (ev) => {
    const t = ev.target;
    if (t.id === "delDataConfirmInp") {
      const val = (t.value || "").trim().toUpperCase();
      document.getElementById("btnConfirmDelData").disabled = (val !== "BORRAR" && val !== "DELETE");
      return;
    }
    if (t.id === "histSearchInp") {
      histSearchQuery = t.value || "";
      renderHistory();
      return;
    }
    if (t.id === "impCutTitleInp") {
      importPreviewState.cutTitle = t.value;
      return;
    }
    if (t.id === "impCutDateInp") {
      importPreviewState.cutDate = t.value;
      return;
    }
    if (t.hasAttribute("data-imp-sheet-title")) {
      const sid = t.getAttribute("data-imp-sheet-title");
      const sh = (importPreviewState.sheets || []).find((s) => s.id === sid);
      if (sh) sh.cutTitle = t.value;
      return;
    }
    if (t.hasAttribute("data-imp-sheet-date")) {
      const sid = t.getAttribute("data-imp-sheet-date");
      const sh = (importPreviewState.sheets || []).find((s) => s.id === sid);
      if (sh) sh.cutDate = t.value;
      return;
    }
    if (t.hasAttribute("data-imp-row")) {
      const rowId = t.getAttribute("data-imp-row");
      const key = t.getAttribute("data-key");
      const rObj = importPreviewState.rows.find((r) => r.id === rowId);
      if (rObj) {
        if (t.type === "checkbox") rObj[key] = t.checked;
        else rObj[key] = t.value;
        updateImportSummary();
      }
      return;
    }

    const p = activePeriod();
    if (!p) return;

    if (t.id === "periodTitleInp") {
      p.title = t.value;
      touchEntity(p, state.deviceId || "local");
      syncPeriodPickerDisplay(p);
      syncStickyPeriodBar(p, calcTotals(p, state.defaultCountry));
      save(false);
      return;
    }
    if (t.id === "fxRateInp") { p.fxRate = t.value; touchEntity(p, state.deviceId || "local"); save(false); return; }
    if (t.id === "veBcvInp") { p.veBcv = t.value; touchEntity(p, state.deviceId || "local"); updateBudgetLiveMetrics(false); save(false); return; }
    if (t.id === "veEurInp") { p.veEur = t.value; touchEntity(p, state.deviceId || "local"); updateBudgetLiveMetrics(false); save(false); return; }
    if (t.id === "veParInp") { p.vePar = t.value; touchEntity(p, state.deviceId || "local"); updateBudgetLiveMetrics(false); save(false); return; }

    if (t.hasAttribute("data-earner")) {
      const eObj = (p.earners || []).find((x) => x.id === t.getAttribute("data-earner"));
      if (eObj) {
        const k = t.getAttribute("data-key");
        if (t.type === "checkbox") {
          eObj[k] = t.checked;
          touchEntity(eObj, state.deviceId || "local");
          renderBudget();
        } else {
          eObj[k] = t.value;
          touchEntity(eObj, state.deviceId || "local");
          updateBudgetLiveMetrics(false);
        }
        save(false);
      }
      return;
    }

    if (t.hasAttribute("data-extra")) {
      const exObj = (p.extraIncomes || []).find((x) => x.id === t.getAttribute("data-extra"));
      if (exObj) {
        const xk = t.getAttribute("data-key");
        if (t.type === "checkbox") {
          exObj[xk] = t.checked;
          touchEntity(exObj, state.deviceId || "local");
          renderBudget();
        } else {
          exObj[xk] = t.value;
          touchEntity(exObj, state.deviceId || "local");
          updateBudgetLiveMetrics(false);
        }
        save(false);
      }
      return;
    }

    if (t.hasAttribute("data-purchase-item")) {
      const parentItem = (p.items || []).find((x) => x.id === t.getAttribute("data-purchase-item"));
      if (parentItem && Array.isArray(parentItem.purchases)) {
        const puObj = parentItem.purchases.find((pu) => pu.id === t.getAttribute("data-purchase-id"));
        if (puObj) {
          const pk = t.getAttribute("data-key");
          puObj[pk] = pk === "kind" ? (t.value === "withdrawal" ? "withdrawal" : "deposit") : t.value;
          touchEntity(puObj, state.deviceId || "local");
          if (pk === "kind") {
            t.classList.toggle("is-withdrawal", puObj.kind === "withdrawal");
            t.classList.toggle("is-deposit", puObj.kind !== "withdrawal");
          }
          updateBudgetLiveMetrics(false);
          save(false);
        }
      }
      return;
    }

    if (t.hasAttribute("data-pin-item")) {
      const pItem = (p.items || []).find((x) => x.id === t.getAttribute("data-pin-item"));
      if (pItem && t.getAttribute("data-key") === "pinDay") {
        const valNum = Math.round(num(t.value));
        if (valNum >= 1 && valNum <= 31) {
          pItem.pinDay = valNum;
          touchEntity(pItem, state.deviceId || "local");
          const idxM = (state.pinnedMonthly || []).findIndex((tpl) => String(tpl.pinId) === String(pItem.pinId || pItem.id));
          if (idxM >= 0) {
            state.pinnedMonthly[idxM].pinDay = valNum;
            touchEntity(state.pinnedMonthly[idxM], state.deviceId || "local");
          }
          refreshItemPinLive(pItem, p);
          save(false);
        }
      }
      return;
    }

    if (t.hasAttribute("data-pin-partial-inp")) {
      const ptItem = (p.items || []).find((x) => x.id === t.getAttribute("data-pin-partial-inp"));
      if (ptItem) {
        const rawStr = String(t.value || "");
        const rawVal = Math.max(0, num(rawStr));
        const metaBefore = computeItemPinMeta(ptItem, p);
        const targetAmt = metaBefore.acc ? metaBefore.acc.targetAmount : Math.max(num(ptItem.pinBaseBudgeted), num(ptItem.budgeted));
        if (!ptItem.pinBaseBudgeted && targetAmt > 0) ptItem.pinBaseBudgeted = targetAmt.toFixed(2);
        ptItem.pinPartialVal = rawStr;
        ptItem.pinDecision = "partial";
        if (ptItem.pinPartialMode === "pct") {
          const calcAmt = targetAmt > 0 ? +(targetAmt * (rawVal / 100)).toFixed(2) : 0;
          ptItem.budgeted = calcAmt.toFixed(2);
        } else {
          ptItem.budgeted = rawStr === "" ? "0.00" : rawVal.toFixed(2);
        }
        const budInp = document.querySelector(`input[data-item="${ptItem.id}"][data-key="budgeted"]`);
        if (budInp) budInp.value = ptItem.budgeted;
        touchEntity(ptItem, state.deviceId || "local");
        refreshItemPinLive(ptItem, p);
        updateBudgetLiveMetrics(false);
        save(false);
      }
      return;
    }

    if (t.hasAttribute("data-item")) {
      const itObj = (p.items || []).find((x) => x.id === t.getAttribute("data-item"));
      if (itObj) {
        const ik = t.getAttribute("data-key");
        if (t.type === "checkbox") {
          itObj[ik] = t.checked;
          touchEntity(itObj, state.deviceId || "local");
          const cardEl = t.closest("[data-item-card]") || document.querySelector(`[data-item-card="${itObj.id}"]`);
          if (cardEl && ik === "paid") {
            cardEl.classList.toggle("paid-done", !!itObj.paid);
            cardEl.querySelectorAll(`input.expense-chk[data-item="${itObj.id}"]`).forEach((chk) => {
              chk.checked = !!itObj.paid;
            });
          } else {
            renderBudget();
          }
        } else {
          itObj[ik] = t.value;
          touchEntity(itObj, state.deviceId || "local");
          if (ik === "name") {
            autoSizeExpenseName(t);
            const cardEl = t.closest("[data-item-card]") || document.querySelector(`[data-item-card="${itObj.id}"]`);
            if (cardEl) syncExpenseCardCollapsedUi(cardEl, itObj);
          }
          if (ik === "budgeted" && itObj.pinDecision !== "partial") {
            itObj.pinBaseBudgeted = t.value;
          }
          if (itObj.recurring && itObj.pinFreq === "monthly") {
            const idxM = (state.pinnedMonthly || []).findIndex((tpl) => String(tpl.pinId) === String(itObj.pinId || itObj.id));
            if (idxM >= 0) {
              if (ik === "name") state.pinnedMonthly[idxM].name = t.value;
              if (ik === "budgeted" && itObj.pinDecision !== "partial") state.pinnedMonthly[idxM].budgeted = t.value;
              if (ik === "name" || (ik === "budgeted" && itObj.pinDecision !== "partial")) {
                touchEntity(state.pinnedMonthly[idxM], state.deviceId || "local");
              }
            }
            if (ik === "budgeted" || ik === "real") {
              refreshItemPinLive(itObj, p);
            }
          }
          if (itObj.cat === "debt" && (ik === "debtTotal" || ik === "real" || ik === "budgeted")) {
            refreshDebtCardLive(itObj, p);
          }
          if (itObj.cat === "savings" && (ik === "name" || ik === "real" || ik === "budgeted")) {
            refreshSavingsCardLive(itObj, p);
          }
          if (itObj.cat === "debt" || itObj.cat === "savings") {
            syncCrossPeriodDebtsAndSavings(state.periods, { tombstones: state.tombstones });
          }
          updateBudgetLiveMetrics(false);
        }
        save(false);
      }
      return;
    }

    if (t.hasAttribute("data-split-pct")) {
      if (!p.customPct) p.customPct = {};
      p.customPct[t.getAttribute("data-split-pct")] = num(t.value);
      touchEntity(p, state.deviceId || "local");
      const activeEarners = (p.earners || []).filter((e) => e.active !== false);
      let sharedTotal = 0;
      const personalTotals = {};
      activeEarners.forEach((e) => { personalTotals[e.id] = 0; });
      (p.items || []).forEach((it) => {
        const realAmt = it.cat === "savings" ? Math.max(0, getSavingsItemFlow(it).net) : getItemRealSpent(it);
        const v = p.splitBase === "real" ? realAmt : num(it.budgeted);
        if (!it.owner || it.owner === "shared") sharedTotal += v;
        else if (personalTotals[it.owner] !== undefined) personalTotals[it.owner] += v;
      });
      const isEn = state.lang === "en";
      activeEarners.forEach((e) => {
        const pct = num(p.customPct[e.id] || 0);
        const net = calcEarner(e, p, state.defaultCountry).net;
        const share = (sharedTotal * (pct / 100)) + (personalTotals[e.id] || 0);
        const rem = net - share;
        const inpEl = document.querySelector(`[data-split-pct="${e.id}"]`);
        if (inpEl && inpEl.parentElement) {
          const box = inpEl.parentElement;
          const hdrSpan = box.querySelector("div span:last-child");
          if (hdrSpan) hdrSpan.textContent = pct.toFixed(1) + "%";
          const lines = box.querySelectorAll("div");
          if (lines[1]) lines[1].innerHTML = `${isEn ? "Suggested share: " : "Aporte sugerido: "}<strong style="color:var(--text-main);">${fmtMoney(share, p)}</strong>`;
          if (lines[2]) lines[2].innerHTML = `${isEn ? "Remaining: " : "Sobrante: "}<strong style="color:${rem >= 0 ? "var(--green)" : "var(--red)"};">${fmtMoney(rem, p)}</strong>`;
        }
      });
      save(false);
    }
  });

  document.addEventListener("change", (ev) => {
    const t = ev.target;

    if (t.id === "newPerFreqSel" || t.name === "newPerDateMode") {
      updateNewPeriodModalPreview();
      if (t.tagName === "SELECT") refreshNoxSelectButton(t);
      return;
    }
    if (t.tagName === "SELECT" && t.classList.contains("select")) {
      refreshNoxSelectButton(t);
    }
    if (t.id === "impTargetModeSel") {
      importPreviewState.targetMode = ["per_sheet", "active", "new"].includes(t.value) ? t.value : "new";
      renderImportPreview();
      return;
    }
    if (t.hasAttribute("data-imp-sheet-chk")) {
      const sid = t.getAttribute("data-imp-sheet-chk");
      const sh = (importPreviewState.sheets || []).find((s) => s.id === sid);
      if (sh) {
        sh.selected = t.checked;
        renderImportPreview();
      }
      return;
    }
    if (t.hasAttribute("data-imp-row")) {
      const rowId = t.getAttribute("data-imp-row");
      const key = t.getAttribute("data-key");
      const rObj = importPreviewState.rows.find((r) => r.id === rowId);
      if (rObj) {
        rObj[key] = t.type === "checkbox" ? t.checked : t.value;
        if (t.tagName === "SELECT" || t.type === "checkbox") {
          renderImportPreview();
        } else {
          updateImportSummary();
        }
      }
      return;
    }

    if (t.id === "onbCountrySel") {
      const next = buildOnboardingSelection({
        lang: state.lang,
        country: t.value || "",
        currency: onboardingDraft.currency,
        autoFillCurrency: true,
        getCountryDefaultCurr: getCountryDefaultCurrency
      });
      onboardingDraft.country = next.country;
      onboardingDraft.currency = next.currency;
      const curSel = document.getElementById("onbCurrencySel");
      if (curSel) {
        curSel.value = onboardingDraft.currency;
        refreshNoxSelectButton(curSel);
      }
      const startBtn = document.getElementById("btnOnbStart");
      if (startBtn) startBtn.disabled = !next.isValid;
      return;
    }
    if (t.id === "onbCurrencySel") {
      const next = buildOnboardingSelection({
        lang: state.lang,
        country: onboardingDraft.country,
        currency: t.value || ""
      });
      onboardingDraft.currency = next.currency;
      const startBtn = document.getElementById("btnOnbStart");
      if (startBtn) startBtn.disabled = !next.isValid;
      return;
    }

    if (t.id === "defaultCountrySel") {
      state.defaultCountry = t.value || "US";
      state.defaultCurrency = getCountryDefaultCurrency(state.defaultCountry);
      populateRegionDropdowns();
      renderAll();
      save(true);
      showToast((state.lang === "en" ? "Default country: " : "País predeterminado: ") + getCountryName(state.defaultCountry, state.lang));
      return;
    }
    if (t.id === "defaultCurrencySel") {
      state.defaultCurrency = t.value || "USD";
      populateRegionDropdowns();
      renderAll();
      save(true);
      return;
    }

    if (t.id === "annYearSel") {
      state.annYear = t.value || "all";
      renderAnnual();
      save(false);
      return;
    }

    if (t.id === "histSortSel") {
      state.histSortBy = t.value || "date";
      renderHistory();
      save(false);
      return;
    }
    if (t.id === "histShowDetailsChk") {
      state.histShowDetails = t.checked;
      renderHistory();
      save(false);
      return;
    }

    const p = activePeriod();
    if (p) {
      if (t.id === "periodTitleInp") {
        p.title = t.value;
        touchEntity(p, state.deviceId || "local");
        syncPeriodsOrder();
        renderBudget();
        save(false);
        return;
      }
      if (t.id === "periodDateInp") {
        p.date = t.value;
        touchEntity(p, state.deviceId || "local");
        syncPeriodsOrder();
        syncCrossPeriodDebtsAndSavings(state.periods, { tombstones: state.tombstones });
        renderAll();
        save(false);
        return;
      }
      if (t.id === "countryRuleSel") {
        p.countryRule = t.value;
        if (p.countryRule && !p.currency) {
          p.currency = getCountryDefaultCurrency(p.countryRule);
        }
        touchEntity(p, state.deviceId || "local");
        renderBudget();
        save(false);
        return;
      }
      if (t.id === "budgetCurrSel") { p.currency = t.value; touchEntity(p, state.deviceId || "local"); renderBudget(); save(false); return; }
      if (t.id === "syncPayrollChk") { p.syncPayroll = t.checked; touchEntity(p, state.deviceId || "local"); renderBudget(); save(false); return; }
      if (t.id === "splitBaseSelect") { p.splitBase = t.value; touchEntity(p, state.deviceId || "local"); renderSplit(p); save(false); return; }
      if (t.hasAttribute("data-pin-item") || t.hasAttribute("data-pin-partial-inp")) {
        renderBudget();
        save(false);
        return;
      }
      if (t.hasAttribute("data-earner") || t.hasAttribute("data-extra") || t.hasAttribute("data-item") || t.hasAttribute("data-purchase-item")) {
        if (t.hasAttribute("data-earner")) {
          const eObj = (p.earners || []).find((x) => x.id === t.getAttribute("data-earner"));
          const ek = t.getAttribute("data-key");
          if (eObj && ek) {
            eObj[ek] = t.type === "checkbox" ? t.checked : t.value;
            touchEntity(eObj, state.deviceId || "local");
          }
          if (ek === "payFreq" && t.value) {
            state.lastPayFreq = t.value;
          }
        } else if (t.hasAttribute("data-purchase-item")) {
          const parentItem = (p.items || []).find((x) => x.id === t.getAttribute("data-purchase-item"));
          if (parentItem && Array.isArray(parentItem.purchases)) {
            const puObj = parentItem.purchases.find((pu) => pu.id === t.getAttribute("data-purchase-id"));
            const pk = t.getAttribute("data-key");
            if (puObj && pk) {
              puObj[pk] = pk === "kind" ? (t.value === "withdrawal" ? "withdrawal" : "deposit") : t.value;
              touchEntity(puObj, state.deviceId || "local");
            }
          }
        } else if (t.hasAttribute("data-item")) {
          const itObj = (p.items || []).find((x) => x.id === t.getAttribute("data-item"));
          const ik = t.getAttribute("data-key");
          if (itObj && ik) {
            itObj[ik] = t.type === "checkbox" ? t.checked : t.value;
            touchEntity(itObj, state.deviceId || "local");
          }
        }
        if (t.tagName === "SELECT" || t.type === "checkbox" || t.type === "date") {
          renderBudget();
        } else {
          updateBudgetLiveMetrics(false);
        }
        save(false);
        return;
      }
    }

    if (t.id === "importJsonFile" && t.files && t.files[0]) {
      const fileObj = t.files[0];
      const fileName = fileObj.name || "archivo";
      const isJson = /\.json$/i.test(fileName) || fileObj.type === "application/json";
      const isExcelBinary = /\.(xlsx|xls|xlsm|xlsb|ods)$/i.test(fileName);
      const isCsvLike = /\.(csv|tsv|txt)$/i.test(fileName);

      if (isJson) {
        const reader = new FileReader();
        reader.onload = (e) => {
          const rawTxt = String(e.target.result || "").replace(/^\uFEFF/, "").trim();
          let importedOk = false;
          try {
            const parsedJson = JSON.parse(rawTxt);
            const normalized = normalizeImportedState(parsedJson, state);
            if (normalized) {
              state = normalized;
              importedOk = true;
            }
          } catch (err) {}

          if (importedOk) {
            state.view = "home";
            save(true);
            closeAllModals();
            renderAll();
            showToast(state.lang === "en"
              ? `Imported ${state.periods.length} budget(s) successfully`
              : `Se importaron ${state.periods.length} presupuesto(s) correctamente`);
          } else {
            showToast(state.lang === "en"
              ? "Invalid NoxBudget JSON backup file"
              : "Archivo de respaldo JSON de NoxBudget inválido");
          }
        };
        reader.readAsText(fileObj);
      } else if (isExcelBinary || isCsvLike) {
        const xlsxLib = window.XLSX;
        if (!xlsxLib) {
          showToast(state.lang === "en"
            ? "Spreadsheet library (SheetJS) is still loading or unavailable"
            : "La librería SheetJS no está disponible en este momento");
          t.value = "";
          return;
        }
        const reader = new FileReader();
        reader.onload = (e) => {
          try {
            let wb;
            if (isCsvLike) {
              const rawTxt = String(e.target.result || "").replace(/^\uFEFF/, "");
              wb = xlsxLib.read(rawTxt, { type: "string" });
            } else {
              const data = new Uint8Array(e.target.result);
              wb = xlsxLib.read(data, { type: "array" });
            }
            const analysis = analyzeWorkbookForImport(wb, xlsxLib, { filename: fileName, lang: state.lang });
            if (analysis.tables.length > 0) {
              openImportPreviewModal(fileName, analysis);
            } else {
              showToast(state.lang === "en"
                ? "No tables with numeric rows were detected in this file"
                : "No se detectaron tablas con filas numéricas en el archivo");
            }
          } catch (err) {
            showToast(state.lang === "en"
              ? "Could not read the spreadsheet file"
              : "No se pudo leer el archivo Excel o CSV");
          }
        };
        if (isCsvLike) reader.readAsText(fileObj);
        else reader.readAsArrayBuffer(fileObj);
      } else {
        showToast(state.lang === "en"
          ? "Unsupported format (use .xlsx, .xls, .csv, or .json)"
          : "Formato no soportado (usa .xlsx, .xls, .csv o .json)");
      }
      t.value = "";
    }
  });

  document.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape" && periodPickerOpen) {
      ev.preventDefault();
      setPeriodPickerOpen(false);
      const pickerBtn = document.getElementById("periodSelectBtn");
      if (pickerBtn) pickerBtn.focus();
      return;
    }
    if (ev.target && ev.target.closest && ev.target.closest("#periodSelectWrap")) {
      const opts = Array.from(document.querySelectorAll("#periodSelectMenu .period-picker-option"));
      if (ev.key === "ArrowDown" || ev.key === "ArrowUp") {
        ev.preventDefault();
        if (!periodPickerOpen) {
          setPeriodPickerOpen(true);
          const activeOpt = opts.find((el) => el.classList.contains("is-active")) || opts[0];
          if (activeOpt) activeOpt.focus();
          return;
        }
        if (opts.length > 0) {
          const curIdx = opts.indexOf(document.activeElement);
          const nextIdx = ev.key === "ArrowDown"
            ? (curIdx >= 0 ? (curIdx + 1) % opts.length : 0)
            : (curIdx >= 0 ? (curIdx - 1 + opts.length) % opts.length : opts.length - 1);
          opts[nextIdx].focus();
        }
        return;
      }
    }
    if (ev.key === "Escape" && speedDialOpen) {
      setSpeedDialOpen(false);
      const fabBtn = document.getElementById("fabAddBtn");
      if (fabBtn) fabBtn.focus();
      return;
    }
    const newPerModal = document.getElementById("newPeriodModal");
    if (newPerModal && newPerModal.classList.contains("open")) {
      if (ev.key === "Escape") {
        ev.preventDefault();
        newPeriodModalRefPeriod = null;
        closeAllModals();
        return;
      }
      if (ev.key === "Enter" && ev.target && ev.target.id === "newPerTitleInp") {
        ev.preventDefault();
        const confirmBtn = document.getElementById("btnConfirmNewPer");
        if (confirmBtn) confirmBtn.click();
        return;
      }
    }
    if (tourActive) {
      if (ev.key === "Escape") {
        ev.preventDefault();
        endTour();
        return;
      }
      const ae = document.activeElement;
      const isEditingField = !!(ae && (ae.tagName === "INPUT" || ae.tagName === "TEXTAREA" || ae.tagName === "SELECT" || ae.isContentEditable));
      if (isEditingField) return;
      if (ev.key === "ArrowRight") {
        ev.preventDefault();
        const meta = getTourStepConfig(state.lang, tourStep);
        if (!meta.isLast) {
          tourStep = meta.index + 1;
          renderTourHud();
        }
      } else if (ev.key === "ArrowLeft") {
        ev.preventDefault();
        if (tourStep > 0) {
          tourStep--;
          renderTourHud();
        }
      }
    }
  });

  window.addEventListener("scroll", () => {
    if (fabScrollRaf) return;
    const raf = typeof window.requestAnimationFrame === "function"
      ? window.requestAnimationFrame.bind(window)
      : (fn) => setTimeout(fn, 16);
    fabScrollRaf = raf(() => {
      fabScrollRaf = 0;
      syncFloatingMenuVisibility();
      if (state.view === "budget") {
        syncBudgetFabVisibility();
      }
    });
  }, { passive: true });

  document.addEventListener("touchstart", (ev) => {
    if (!ev.touches || ev.touches.length !== 1) {
      edgeSwipeState = null;
      return;
    }
    if (!state.onboardingCompleted || isAnyModalOpen() || isSidebarCurrentlyOpen()) {
      edgeSwipeState = null;
      return;
    }
    const t = ev.touches[0];
    if (t.clientX <= 24) {
      edgeSwipeState = { startX: t.clientX, startY: t.clientY };
    } else {
      edgeSwipeState = null;
    }
  }, { passive: true });

  document.addEventListener("touchmove", (ev) => {
    if (!edgeSwipeState || !ev.touches || ev.touches.length !== 1) return;
    const t = ev.touches[0];
    const verdict = evaluateLeftEdgeSwipe({
      startX: edgeSwipeState.startX,
      startY: edgeSwipeState.startY,
      currentX: t.clientX,
      currentY: t.clientY
    });
    if (verdict === "cancel" || verdict === "ignore") {
      edgeSwipeState = null;
    } else if (verdict === "open") {
      edgeSwipeState = null;
      if (!isSidebarCurrentlyOpen()) {
        applySidebarAction("toggle-sidebar");
      }
    }
  }, { passive: true });

  document.addEventListener("touchend", () => { edgeSwipeState = null; }, { passive: true });
  document.addEventListener("touchcancel", () => { edgeSwipeState = null; }, { passive: true });

  function switchBudgetSubTab(rawTab) {
    const nextTab = normalizeBudgetSubTab(rawTab);
    if (state.budgetSubTab !== nextTab) {
      state.budgetSubTab = nextTab;
      syncBudgetSubTabsUi(true);
      save(false);
    }
    setupBudgetFabObserver();
    syncFloatingMenuVisibility();
    const tabBar = document.getElementById("budgetSubTabBar");
    if (tabBar && tabBar.getBoundingClientRect().top < 0) {
      tabBar.scrollIntoView({ behavior: prefersReducedMotion() ? "auto" : "smooth", block: "start" });
    }
  }

  function isTabSwipeIgnoredTarget(el) {
    if (!el || typeof el.closest !== "function") return false;
    if (el.closest('input, select, textarea, button, a, label, [role="slider"], [role="listbox"], .cat-chips-row, .period-picker-menu, [contenteditable="true"]')) {
      return true;
    }
    let node = el;
    while (node && node.id !== "budgetDataWrap" && node !== document.body) {
      if (node.scrollWidth > node.clientWidth + 2) {
        const ox = window.getComputedStyle(node).overflowX;
        if (ox === "auto" || ox === "scroll") return true;
      }
      node = node.parentElement;
    }
    return false;
  }

  const budgetSwipeWrap = document.getElementById("budgetDataWrap");
  if (budgetSwipeWrap) {
    budgetSwipeWrap.addEventListener("touchstart", (ev) => {
      if (!ev.touches || ev.touches.length !== 1) {
        tabSwipeState = null;
        return;
      }
      if (
        state.view !== "budget" ||
        !state.onboardingCompleted ||
        isAnyModalOpen() ||
        isSidebarCurrentlyOpen() ||
        !state.periods || state.periods.length === 0
      ) {
        tabSwipeState = null;
        return;
      }
      const t = ev.touches[0];
      if (t.clientX <= 24 || isTabSwipeIgnoredTarget(ev.target)) {
        tabSwipeState = null;
        return;
      }
      tabSwipeState = { startX: t.clientX, startY: t.clientY };
    }, { passive: true });

    budgetSwipeWrap.addEventListener("touchend", (ev) => {
      if (!tabSwipeState) return;
      const start = tabSwipeState;
      tabSwipeState = null;
      if (!ev.changedTouches || ev.changedTouches.length !== 1) return;
      if (state.view !== "budget" || isAnyModalOpen() || isSidebarCurrentlyOpen()) return;
      const t = ev.changedTouches[0];
      const currentIdx = Math.max(0, BUDGET_SUB_TABS.indexOf(normalizeBudgetSubTab(state.budgetSubTab)));
      const nextIdx = evaluateBudgetTabSwipe({
        startX: start.startX,
        startY: start.startY,
        endX: t.clientX,
        endY: t.clientY,
        currentIndex: currentIdx,
        tabCount: BUDGET_SUB_TABS.length,
        minDistance: 60,
        axisRatio: 1.4
      });
      if (nextIdx !== null) {
        switchBudgetSubTab(BUDGET_SUB_TABS[nextIdx]);
      }
    }, { passive: true });

    budgetSwipeWrap.addEventListener("touchcancel", () => { tabSwipeState = null; }, { passive: true });
  }

  window.addEventListener("resize", () => {
    applySidebarAction("sync");
    syncBudgetFabVisibility();
    syncFloatingMenuVisibility();
    syncBudgetSubTabIndicator();
    const mod = document.getElementById("importPreviewModal");
    if (mod && mod.classList.contains("open")) {
      syncImportMobileNotice();
    }
  });

  window.addEventListener("beforeinstallprompt", (ev) => {
    ev.preventDefault();
    deferredInstallPrompt = ev;
    syncPwaInstallUi();
  });

  window.addEventListener("appinstalled", () => {
    deferredInstallPrompt = null;
    isStandaloneApp = true;
    syncPwaInstallUi();
    closeAllModals();
    showToast(tr("installSuccessToast"));
  });

  window.addEventListener("pagehide", () => {
    if (saveTimer) save(true);
  });

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden" && saveTimer) save(true);
  });

  window.addEventListener("online", () => {
    syncConnectivityUi();
    setCloudStatus(lastCloudMode || "saved");
    if (syncAdapter.isConfigured() && syncAdapter.isSignedIn()) {
      runCloudSyncNow(false).catch(() => {});
    }
  });

  window.addEventListener("offline", () => {
    syncConnectivityUi();
    setCloudStatus(lastCloudMode || "saved");
    syncAdapter.emitStatus(DEFAULT_BUDGET_ID).catch(() => {});
  });

  if (typeof window.matchMedia === "function") {
    const standaloneMq = window.matchMedia("(display-mode: standalone)");
    if (standaloneMq && typeof standaloneMq.addEventListener === "function") {
      standaloneMq.addEventListener("change", (ev) => {
        isStandaloneApp = Boolean(ev.matches || window.navigator?.standalone === true);
        syncPwaInstallUi();
      });
    }
  }

  renderAll();
  initNoxSelects();
  setupTopbarObserver();
  syncPwaInstallUi();
  syncConnectivityUi();
  registerServiceWorker();
  window.addEventListener("resize", () => {
    const coach = document.getElementById("cloudCoachmark");
    if (coach && !coach.classList.contains("hidden")) {
      positionCloudCoachmark();
    }
  });
  window.addEventListener("scroll", () => {
    const coach = document.getElementById("cloudCoachmark");
    if (coach && !coach.classList.contains("hidden")) {
      positionCloudCoachmark();
    }
  }, { passive: true });
  mirrorStateToIndexedDb(state, { deviceId: state.deviceId, markInitialMigration: true }).catch(() => {});
  syncAdapter.restoreSession().then((sess) => {
    cloudAuthChecked = true;
    if (sess && syncAdapter.isConfigured()) {
      hideCloudCoachmark();
      handlePostAuthLinkCheck().catch(() => {});
    } else if (state.onboardingCompleted) {
      if (!hasSeenTour() && !tourActive && !isAnyModalOpen()) {
        clearTimeout(autoTourTimer);
        autoTourTimer = setTimeout(() => {
          if (state.onboardingCompleted && !tourActive && !hasSeenTour() && !isAnyModalOpen()) {
            startTour();
          }
        }, 350);
      } else {
        scheduleCloudCoachmark(320);
      }
    }
  }).catch(() => {
    cloudAuthChecked = true;
    if (state.onboardingCompleted) {
      if (!hasSeenTour() && !tourActive && !isAnyModalOpen()) {
        startTour();
      } else {
        scheduleCloudCoachmark(320);
      }
    }
  });
  refreshAutoSnapshotsUi().catch(() => {});
  // Stage 3.5 integration point (read-only snapshot counter accessor)
  if (typeof window !== "undefined") {
    window.__NOX_SYNC_STATUS__ = () => ({
      ...cloudSyncInfo,
      lastPostMergeHookPayload,
      autoSnapshotCount: autoSnapshotList.length,
      autoSnapshotChanges: autoSnapshotCounter,
      autoSnapshotThreshold: AUTO_SNAPSHOT_THRESHOLD,
      autoSnapshotMaxKeep: AUTO_SNAPSHOT_MAX_KEEP
    });
  }
}

if (typeof window !== "undefined" && typeof document !== "undefined") {
  initApp();
}
