import test from "node:test";
import assert from "node:assert/strict";

import {
  getLocalTodayISO,
  formatNaturalDate,
  num,
  parseHours,
  THEME_OPTIONS,
  normalizeThemeId,
  resolveSettingsNav,
  evaluateFirstUseState,
  buildOnboardingSelection,
  getCountryDefaultCurrency,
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
  TOUR_STEPS,
  resolveTourTargetSelector,
  getTourStepConfig,
  STORAGE_KEY,
  I18N
} from "./config.js";
import fs from "node:fs";
import {
  calcEarner,
  calcEarnerExtra,
  calcTotals,
  getItemRealSpent,
  getSavingsItemFlow,
  getSavingsAccumulated,
  computeNextPayDate,
  inferPeriodPayFrequency,
  evaluateMonthlyPinDue,
  getMonthlyCycleAccumulation,
  getDebtProgress,
  buildItemsForNewPeriod,
  syncCrossPeriodDebtsAndSavings,
  isPeriodEarlier,
  sortPeriodsByDateDesc
} from "./tax-engine.js";
import {
  extractTablesFromGrid,
  analyzeWorkbookForImport,
  buildPeriodsFromImportPreview,
  evaluateMobileLargeImportNotice,
  detectWorkbookDateOrder,
  parseSheetDateFromText,
  normalizeImportedState,
  normalizePeriodObj,
  normalizeEarnerObj,
  normalizeItemObj,
  normalizePinnedMonthlyObj,
  createBlankPeriod,
  getPayFreqOptions,
  cloneEarnersStructureForNewPeriod,
  resolveNewPeriodDefaults,
  defaultData,
} from "./app.js";
import {
  SYNC_SCHEMA_VERSION,
  DEVICE_ID_STORAGE_KEY,
  genEntityId,
  getOrCreateDeviceId,
  createSyncMeta,
  normalizeSyncMeta,
  isActiveEntity,
  touchEntity,
  buildTombstone,
  upsertTombstone,
  collectPeriodTombstones,
  compactTombstones,
  ensureStateSyncMeta,
  DERIVED_FIELDS,
  stripDerivedForSync,
  flattenStateToEntities
} from "./sync-schema.js";
import {
  IDB_VERSION,
  AUTO_SNAPSHOT_THRESHOLD,
  AUTO_SNAPSHOT_MAX_KEEP,
  isIndexedDbAvailable,
  openNoxDb,
  mirrorStateToIndexedDb,
  idbSaveSnapshot,
  idbLoadSnapshot,
  idbCreateAutoSnapshot,
  idbListAutoSnapshots,
  idbLoadAutoSnapshot,
  idbDeleteAutoSnapshot,
  idbGetAutoSnapshotCounter,
  idbRecordAutoSnapshotProgress,
  idbEnqueueOutboxOps,
  idbAckOutboxOps,
  idbClearSyncedOutbox,
  idbGetOutboxCount
} from "./storage-idb.js";
import {
  stableSerialize,
  isDerivedEntityRow,
  compareEntityVersions,
  diffStatesToOutboxOps,
  coalesceOutboxOps,
  mergeEntityRows,
  reconstructStateFromEntityRows,
  mergeStates
} from "./sync-engine.js";
import {
  SYNC_AUTO_SNAPSHOT_THRESHOLD,
  SYNC_AUTO_SNAPSHOT_MAX_KEEP,
  readSupabaseConfig,
  resolveSyncStatus,
  opToRemoteRow,
  remoteRowToEntityRow,
  createSyncAdapter
} from "./sync-adapter.js";

test("Local date helpers avoid UTC off-by-one shifts", () => {
  // 23:55 local time on Dec 9, 2026 (in UTC-8 this would be 2026-12-10T07:55:00Z in ISO!)
  const lateLocal = new Date(2026, 11, 9, 23, 55, 0);
  assert.equal(getLocalTodayISO(lateLocal), "2026-12-09");
  assert.equal(formatNaturalDate("2026-12-09", "short", "es"), "9 dic 2026");
  assert.equal(formatNaturalDate("2026-12-09", "short", "en"), "Dec 9, 2026");
});

test("Tax engine calculates US W-4, overtime 1.5x, 1099, and multi-country rules accurately", () => {
  const periodUS = createBlankPeriod("p1", "2026-12-09", "Test US", "US", "USD");

  // Hourly + overtime (45h + 40h = 80 reg + 5 OT @ 20/hr = 1600 + 150 = 1750 gross)
  const hourlyEarner = {
    id: "e1",
    active: true,
    payType: "hourly",
    rate: "20",
    hours1: "45",
    hours2: "40",
    overtime: true,
    payFreq: "26",
    w4: "single",
    state: "FL", // 0% state tax
  };
  const resUS = calcEarner(hourlyEarner, periodUS, "US");
  assert.equal(resUS.regHours, 80);
  assert.equal(resUS.otHours, 5);
  assert.equal(resUS.gross, 1750);
  assert.ok(resUS.fit > 0);
  assert.ok(Math.abs(resUS.ss - 1750 * 0.062) < 0.01);
  assert.ok(Math.abs(resUS.med - 1750 * 0.0145) < 0.01);
  assert.equal(resUS.sit, 0);
  assert.ok(resUS.net < resUS.gross && resUS.net > 1200);

  // 1099 contractor has 0 withholding
  const res1099 = calcEarner({ ...hourlyEarner, residency: "contractor_1099" }, periodUS, "US");
  assert.equal(res1099.net, 1750);
  assert.equal(res1099.fit, 0);

  // Venezuela formal SSO/FAOV (~4.5%)
  const periodVE = createBlankPeriod("p2", "2026-12-09", "Test VE", "VE", "USD");
  const resVE = calcEarner({ id: "e2", active: true, payType: "salary", rate: "1000", veFormal: true }, periodVE, "VE");
  assert.equal(resVE.gross, 1000);
  assert.equal(resVE.ss, 45);
  assert.equal(resVE.net, 955);

  // Custom % rule (e.g. UK / INTL)
  const periodCustom = createBlankPeriod("p3", "2026-12-09", "Custom", "GB", "GBP");
  const resCustom = calcEarner({ id: "e3", active: true, payType: "salary", rate: "2000", customDedPct: "15" }, periodCustom, "GB");
  assert.equal(resCustom.fit, 300);
  assert.equal(resCustom.net, 1700);
});

test("parseHours and calcEarner handle both decimal (42.60) and HH:MM (42:36) accurately including overtime", () => {
  assert.equal(parseHours("42.60"), 42.6);
  assert.equal(parseHours("42:36"), 42.6);
  assert.equal(parseHours("40:15"), 40.25);
  assert.equal(parseHours("42:"), 42);
  assert.equal(parseHours(":30"), 0.5);
  assert.equal(parseHours(""), 0);

  const period = createBlankPeriod("p_hhmm", "2026-12-09", "HH:MM Test", "US", "USD");

  // 42:36 (= 42.60h -> 40 reg + 2.6 OT) + 40:15 (= 40.25h -> 40 reg + 0.25 OT)
  // Rate = $20/hr, 1099 contractor so Gross == Net
  const earnerHHMM = {
    id: "e_hhmm",
    active: true,
    payType: "hourly",
    rate: "20",
    hours1: "42:36",
    hours2: "40:15",
    overtime: true,
    payFreq: "26",
    residency: "contractor_1099",
  };
  const earnerDec = { ...earnerHHMM, hours1: "42.60", hours2: "40.25" };

  const resHHMM = calcEarner(earnerHHMM, period, "US");
  const resDec = calcEarner(earnerDec, period, "US");

  assert.equal(resHHMM.regHours, 80);
  assert.ok(Math.abs(resHHMM.otHours - 2.85) < 1e-9);
  // 80 * 20 + 2.85 * 30 = 1600 + 85.5 = 1685.5
  assert.ok(Math.abs(resHHMM.gross - 1685.5) < 1e-9);
  assert.equal(resHHMM.gross, resDec.gross);
  assert.equal(resHHMM.net, resDec.net);

  // Exact repeating minutes (40:20 @ $40/hr -> 1/3 hr OT * 1.5 * 40 = $20.00 exact overtime)
  const resRepeating = calcEarner({
    id: "e_rep",
    active: true,
    payType: "hourly",
    rate: "40",
    hours1: "40:20",
    hours2: "0",
    overtime: true,
    residency: "contractor_1099",
  }, period, "US");
  assert.ok(Math.abs(resRepeating.gross - 1620) < 1e-9);
});

test("calcTotals auto-sums itemized purchases and respects received extra incomes", () => {
  const period = createBlankPeriod("p_tot", "2026-12-09", "Quincena", "US", "USD");
  period.realFunds = 1500;
  period.earners = [
    { id: "e1", active: true, payType: "salary", rate: "1500", payFreq: "24", residency: "contractor_1099" }
  ];
  period.extraIncomes = [
    { id: "ex1", label: "Saldo previo", amount: "200", received: true },
    { id: "ex2", label: "Reembolso pendiente", amount: "100", received: false }
  ];
  period.items = [
    {
      id: "i1",
      cat: "variable",
      name: "Supermercado",
      budgeted: "300",
      real: "50",
      purchases: [
        { id: "pu1", note: "Tienda A", amount: "85.50", date: "2026-12-08" },
        { id: "pu2", note: "Tienda B", amount: "34.50", date: "2026-12-09" }
      ]
    },
    {
      id: "i2",
      cat: "fixed",
      name: "Internet",
      budgeted: "60",
      real: "60",
      purchases: []
    }
  ];

  assert.equal(getItemRealSpent(period.items[0]), 120);
  const tot = calcTotals(period, "US");
  assert.equal(tot.payrollNet, 1500);
  assert.equal(tot.extraTotal, 300);
  assert.equal(tot.extraReceivedTotal, 200);
  assert.equal(tot.proj, 1800);
  assert.equal(tot.totalRealFunds, 1700); // 1500 + 200 received
  assert.equal(tot.budgeted, 360);
  assert.equal(tot.realSpent, 180); // 120 + 60
  assert.equal(tot.freeBalance, 1520); // 1700 - 180
});

test("extractTablesFromGrid separates stacked and side-by-side multi-table sheets accurately", () => {
  const grid = [
    ["Ingresos Quincena", "", "", "", "Gastos Mensuales", "", ""],
    ["Concepto", "Monto", "Fecha", "", "Concepto", "Presupuestado", "Gastado Real"],
    ["Salario Principal", 2200, "12/25/2026", "", "Alquiler Apartamento", 950, 950],
    ["Bono Freelance", 350, "2026-12-10", "", "Supermercado", 400, 315.40],
    ["", "", "", "", "Total Gastos", 1350, 1265.40],
    [],
    ["Movimientos Tarjeta", "", ""],
    ["Descripción", "Importe", "Tipo"],
    ["Devolución Amazon", 45.20, "Abono"],
    ["Restaurante", -68.90, ""],
  ];

  const tables = extractTablesFromGrid(grid, "Resumen");
  assert.equal(tables.length, 3);

  // Table 1: Incomes (side-by-side left)
  assert.equal(tables[0].title, "Ingresos Quincena");
  assert.equal(tables[0].rows.length, 2);
  assert.equal(tables[0].rows[0].kind, "income");
  assert.equal(tables[0].rows[0].date, "2026-12-25"); // MM/DD/YYYY fallback verified!
  assert.equal(num(tables[0].rows[0].real), 2200);

  // Table 2: Expenses (side-by-side right)
  assert.equal(tables[1].title, "Gastos Mensuales");
  assert.equal(tables[1].rows.length, 3);
  assert.equal(tables[1].rows[0].kind, "expense");
  assert.equal(tables[1].rows[0].category, "fixed"); // Alquiler -> fixed
  assert.equal(tables[1].rows[0].budgeted, "950.00");
  assert.equal(tables[1].rows[1].real, "315.40");
  assert.equal(tables[1].rows[2].kind, "skip"); // "Total Gastos" summary row auto-skipped!

  // Table 3: Stacked below
  assert.equal(tables[2].title, "Movimientos Tarjeta");
  assert.equal(tables[2].rows.length, 2);
  assert.equal(tables[2].rows[0].kind, "income");
  assert.equal(tables[2].rows[1].kind, "expense");
  assert.equal(tables[2].rows[1].real, "68.90");
});

test("normalizeImportedState preserves retro-compatible backups safely", () => {
  const legacy = {
    lang: "en",
    cuts: [
      {
        name: "Old Cut",
        cutDate: "2026-11-15",
        expenses: [{ title: "Rent", category: "fijo", bud: "1000", real: "1000" }],
        extras: [{ name: "Refund", val: "50", inBank: true }],
      }
    ]
  };
  const norm = normalizeImportedState(legacy);
  assert.ok(norm);
  assert.equal(norm.lang, "en");
  assert.equal(norm.periods.length, 1);
  assert.equal(norm.periods[0].title, "Old Cut");
  assert.equal(norm.periods[0].items[0].cat, "fixed");
  assert.equal(norm.periods[0].extraIncomes[0].received, true);
});

test("computeNextPayDate and evaluateMonthlyPinDue derive next paycheck from payFreq and warn when due early", () => {
  assert.equal(computeNextPayDate("2026-12-07", "52"), "2026-12-14"); // Weekly +7d
  assert.equal(computeNextPayDate("2026-12-07", "26"), "2026-12-21"); // Bi-weekly +14d
  assert.equal(computeNextPayDate("2026-12-01", "24"), "2026-12-16"); // Semi-monthly
  assert.equal(computeNextPayDate("2026-12-16", "24"), "2027-01-01"); // Semi-monthly next half
  assert.equal(computeNextPayDate("2026-12-07", "12"), "2027-01-07"); // Monthly

  const perWeekly = createBlankPeriod("pw", "2026-12-07", "Semanal", "US", "USD");
  perWeekly.earners = [{ id: "e1", active: true, payFreq: "52" }];
  assert.equal(inferPeriodPayFrequency(perWeekly, "26"), "52");

  // Rent due day 20, cut Dec 7, bi-weekly pay (next pay Dec 21) -> due BEFORE next pay!
  const evBi = evaluateMonthlyPinDue({ cutDate: "2026-12-07", dueDay: 20, payFreq: "26" });
  assert.equal(evBi.nextPayIso, "2026-12-21");
  assert.equal(evBi.nextDueIso, "2026-12-20");
  assert.equal(evBi.dueBeforeNextPay, true);
  assert.equal(evBi.needsAdvanceReserve, true);
  assert.equal(evBi.daysBeforeNextPay, 1);

  // Rent due day 20, cut Dec 7, weekly pay (next pay Dec 14) -> due AFTER next pay
  const evWk = evaluateMonthlyPinDue({ cutDate: "2026-12-07", dueDay: 20, payFreq: "52" });
  assert.equal(evWk.nextPayIso, "2026-12-14");
  assert.equal(evWk.dueBeforeNextPay, false);
  assert.equal(evWk.needsAdvanceReserve, false);

  // Exact day of next pay (Dec 21 on bi-weekly) -> alerts to set aside ahead
  const evSameDay = evaluateMonthlyPinDue({ cutDate: "2026-12-07", dueDay: 21, payFreq: "26" });
  assert.equal(evSameDay.dueOnNextPay, true);
  assert.equal(evSameDay.needsAdvanceReserve, true);

  // Short-month clamping (day 31 in Feb -> Feb 28)
  const evFeb = evaluateMonthlyPinDue({ cutDate: "2026-02-20", dueDay: 31, payFreq: "26" });
  assert.equal(evFeb.nextDueIso, "2026-02-28");
  assert.equal(evFeb.dueBeforeNextPay, true);
});

test("getMonthlyCycleAccumulation and buildItemsForNewPeriod track flexible partial contributions and cycle resets", () => {
  const cut1 = createBlankPeriod("p_dec1", "2026-12-01", "Semana 1", "US", "USD");
  cut1.earners = [{ id: "e1", active: true, payFreq: "52" }]; // Weekly
  cut1.items = [
    {
      id: "i_groceries",
      pinId: "pin_groceries",
      cat: "variable",
      name: "Supermercado",
      budgeted: "180.00",
      recurring: true,
      pinFreq: "each",
      pinDay: 1,
    },
    {
      id: "i_rent_1",
      pinId: "pin_rent",
      cat: "fixed",
      name: "Renta",
      budgeted: "300.00", // Allocated 25% ($300) during a tight week out of $1200 goal
      pinBaseBudgeted: "1200.00",
      recurring: true,
      pinFreq: "monthly",
      pinDay: 20,
      pinDecision: "partial",
    },
  ];

  // Off-cycle monthly item due day 1 next month (Jan 1) is preserved in pinnedMonthly
  const pinnedMonthly = [
    { pinId: "pin_rent", cat: "fixed", name: "Renta", budgeted: "1200.00", owner: "shared", pinDay: 20 },
    { pinId: "pin_gym", cat: "fixed", name: "Gimnasio", budgeted: "45.00", owner: "shared", pinDay: 2 },
  ];

  // Accumulation in Cut 1: $300 / $1200 (25%), $900 remaining
  const acc1 = getMonthlyCycleAccumulation({
    periods: [cut1],
    activePeriodId: cut1.id,
    pinId: "pin_rent",
    dueDay: 20,
    targetDueIso: "2026-12-20",
    payFreq: "52",
  });
  assert.equal(acc1.totalAccumulated, 300);
  assert.equal(acc1.targetAmount, 1200);
  assert.equal(acc1.remaining, 900);
  assert.equal(acc1.progressPct, 25);

  // Create Cut 2 on Dec 8 (weekly -> next pay Dec 15). Dec 20 is still > Dec 15,
  // yet Renta MUST carry forward with remaining $900.00 because partial progress started!
  const built2 = buildItemsForNewPeriod({
    prevPeriod: cut1,
    newCutDate: "2026-12-08",
    allPeriods: [cut1],
    pinnedMonthly,
    payFreq: "52",
    nowTs: 1000,
  });

  assert.equal(built2.effectivePayFreq, "52");
  assert.equal(built2.items.length, 2); // Groceries ("each") + Renta ($900 remaining)
  const rentCut2 = built2.items.find((x) => x.name === "Renta");
  assert.ok(rentCut2);
  assert.equal(rentCut2.budgeted, "900.00");
  assert.equal(rentCut2.pinBaseBudgeted, "1200.00");
  assert.equal(rentCut2.pinDecision, "partial");

  // User tightens Cut 2 to $400 instead of $900 -> total accumulated $700, remaining $500
  rentCut2.budgeted = "400.00";
  const cut2 = { ...createBlankPeriod("p_dec8", "2026-12-08", "Semana 2", "US", "USD"), earners: cut1.earners, items: built2.items };
  const acc2 = getMonthlyCycleAccumulation({
    periods: [cut2, cut1],
    activePeriodId: cut2.id,
    pinId: "pin_rent",
    dueDay: 20,
    targetDueIso: "2026-12-20",
    payFreq: "52",
  });
  assert.equal(acc2.priorAccumulated, 300);
  assert.equal(acc2.currentAllocation, 400);
  assert.equal(acc2.totalAccumulated, 700);
  assert.equal(acc2.remaining, 500);

  // Create Cut 3 on Dec 15 -> pre-fills final $500 remaining, then completes 100%
  const built3 = buildItemsForNewPeriod({
    prevPeriod: cut2,
    newCutDate: "2026-12-15",
    allPeriods: [cut2, cut1],
    pinnedMonthly: built2.nextPinnedMonthly,
    payFreq: "52",
    nowTs: 2000,
  });
  const rentCut3 = built3.items.find((x) => x.name === "Renta");
  assert.ok(rentCut3);
  assert.equal(rentCut3.budgeted, "500.00");

  // Once Cut 3 covers the remaining $500 ($1200 total), creating Cut 4 on Dec 18 does NOT double-charge Dec Rent!
  const cut3 = { ...createBlankPeriod("p_dec15", "2026-12-15", "Semana 3", "US", "USD"), earners: cut1.earners, items: built3.items };
  const built4 = buildItemsForNewPeriod({
    prevPeriod: cut3,
    newCutDate: "2026-12-18",
    allPeriods: [cut3, cut2, cut1],
    pinnedMonthly: built3.nextPinnedMonthly,
    payFreq: "52",
    nowTs: 3000,
  });
  assert.equal(built4.items.some((x) => x.name === "Renta"), false);

  // When a new month arrives (Dec 29 -> nextPay Jan 5), Gimnasio (due Jan 2) appears with full $45!
  const builtJan = buildItemsForNewPeriod({
    prevPeriod: cut3,
    newCutDate: "2026-12-29",
    allPeriods: [cut3, cut2, cut1],
    pinnedMonthly: built3.nextPinnedMonthly,
    payFreq: "52",
    nowTs: 4000,
  });
  const gymJan = builtJan.items.find((x) => x.name === "Gimnasio");
  assert.ok(gymJan);
  assert.equal(gymJan.budgeted, "45.00");
});

test("getDebtProgress and buildItemsForNewPeriod track cumulative debt payments and carry remaining > $0 across cuts", () => {
  const cut1 = createBlankPeriod("d_cut1", "2026-12-01", "Corte 1", "US", "USD");
  cut1.items = [
    {
      id: "debt_item_1",
      pinId: "debt_item_1",
      debtId: "debt_visa",
      cat: "debt",
      name: "Tarjeta Visa",
      debtTotal: "200.00",
      budgeted: "50.00",
      real: "50.00",
      recurring: false,
      purchases: []
    },
    {
      id: "debt_item_paid",
      pinId: "debt_item_paid",
      debtId: "debt_friend",
      cat: "debt",
      name: "Préstamo Amigo",
      debtTotal: "80.00",
      budgeted: "80.00",
      real: "80.00",
      recurring: false,
      pinFreq: "each",
      purchases: []
    }
  ];

  // Cut 1 progress: $50 / $200 paid, $150 remaining (25%); Préstamo Amigo is $80/$80 paid off
  const dp1 = getDebtProgress({ periods: [cut1], activePeriodId: cut1.id, item: cut1.items[0], periodDate: cut1.date });
  assert.equal(dp1.debtTotal, 200);
  assert.equal(dp1.priorPaid, 0);
  assert.equal(dp1.currentPaid, 50);
  assert.equal(dp1.totalPaid, 50);
  assert.equal(dp1.remaining, 150);
  assert.equal(dp1.progressPct, 25);
  assert.equal(dp1.isPaidOff, false);

  const dpPaid1 = getDebtProgress({ periods: [cut1], activePeriodId: cut1.id, item: cut1.items[1], periodDate: cut1.date });
  assert.equal(dpPaid1.remaining, 0);
  assert.equal(dpPaid1.isPaidOff, true);

  // Build Cut 2: carries Tarjeta Visa automatically (even without recurring pin!) with $150 remaining;
  // Préstamo Amigo reached $0 and has no explicit Pin so it is NOT carried!
  const built2 = buildItemsForNewPeriod({
    prevPeriod: cut1,
    newCutDate: "2026-12-15",
    allPeriods: [cut1],
    pinnedMonthly: [],
    payFreq: "26",
    nowTs: 5000
  });
  assert.equal(built2.items.length, 1);
  const visaCut2 = built2.items[0];
  assert.equal(visaCut2.name, "Tarjeta Visa");
  assert.equal(visaCut2.debtId, "debt_visa");
  assert.equal(visaCut2.debtTotal, "200.00");
  assert.equal(visaCut2.debtPriorPaid, "50.00");
  assert.equal(visaCut2.debtRemaining, "150.00");
  assert.equal(visaCut2.budgeted, "50.00");
  assert.equal(visaCut2.real, "");

  // In Cut 2, user records two sub-payments ($30 + $20 = $50)
  visaCut2.purchases = [
    { id: "pu1", note: "Abono 1", amount: "30.00", date: "2026-12-16" },
    { id: "pu2", note: "Abono 2", amount: "20.00", date: "2026-12-18" }
  ];
  const cut2 = { ...createBlankPeriod("d_cut2", "2026-12-15", "Corte 2", "US", "USD"), items: [visaCut2] };
  const periodsOrder = [cut2, cut1]; // newest first, like state.periods.unshift

  // Check Cut 2 progress ($50 prev + $50 this cut = $100 / $200, remaining $100, 50%)
  const dp2 = getDebtProgress({ periods: periodsOrder, activePeriodId: cut2.id, item: visaCut2, periodDate: cut2.date });
  assert.equal(dp2.priorPaid, 50);
  assert.equal(dp2.currentPaid, 50);
  assert.equal(dp2.totalPaid, 100);
  assert.equal(dp2.remaining, 100);
  assert.equal(dp2.progressPct, 50);
  assert.equal(dp2.isPaidOff, false);

  // Cut 1 point-in-time view remains $50 / $200 (not polluted by future Cut 2)
  const dp1ViewingHistory = getDebtProgress({ periods: periodsOrder, activePeriodId: cut1.id, item: cut1.items[0], periodDate: cut1.date });
  assert.equal(dp1ViewingHistory.totalPaid, 50);
  assert.equal(dp1ViewingHistory.remaining, 150);

  // If Cut 1 is later deleted, Cut 2 still preserves persisted debtPriorPaid ($50) -> still $100/$200
  const dp2AfterDelCut1 = getDebtProgress({ periods: [cut2], activePeriodId: cut2.id, item: visaCut2, periodDate: cut2.date });
  assert.equal(dp2AfterDelCut1.priorPaid, 50);
  assert.equal(dp2AfterDelCut1.totalPaid, 100);
  assert.equal(dp2AfterDelCut1.remaining, 100);

  // Build Cut 3 with higher planned payment ($120 in Cut 2 capped at remaining $100 in Cut 3!)
  visaCut2.budgeted = "120.00";
  const built3 = buildItemsForNewPeriod({
    prevPeriod: cut2,
    newCutDate: "2026-12-29",
    allPeriods: periodsOrder,
    pinnedMonthly: [],
    payFreq: "26",
    nowTs: 6000
  });
  assert.equal(built3.items.length, 1);
  const visaCut3 = built3.items[0];
  assert.equal(visaCut3.budgeted, "100.00"); // capped at remaining $100
  assert.equal(visaCut3.debtPriorPaid, "100.00");
  assert.equal(visaCut3.debtRemaining, "100.00");

  // Pay off remaining $100 in Cut 3 -> Cut 4 must NOT carry Tarjeta Visa anymore
  visaCut3.real = "100.00";
  const cut3 = { ...createBlankPeriod("d_cut3", "2026-12-29", "Corte 3", "US", "USD"), items: [visaCut3] };
  const dp3 = getDebtProgress({ periods: [cut3, cut2, cut1], activePeriodId: cut3.id, item: visaCut3, periodDate: cut3.date });
  assert.equal(dp3.totalPaid, 200);
  assert.equal(dp3.remaining, 0);
  assert.equal(dp3.progressPct, 100);
  assert.equal(dp3.isPaidOff, true);

  const built4 = buildItemsForNewPeriod({
    prevPeriod: cut3,
    newCutDate: "2027-01-12",
    allPeriods: [cut3, cut2, cut1],
    pinnedMonthly: [],
    payFreq: "26",
    nowTs: 7000
  });
  assert.equal(built4.items.length, 0);

  // Verify normalizeImportedState keeps debt cumulative fields intact
  const reimported = normalizeImportedState({ periods: [cut2, cut1] });
  assert.equal(reimported.periods[0].items[0].debtId, "debt_visa");
  assert.equal(reimported.periods[0].items[0].debtTotal, "200.00");
  assert.equal(reimported.periods[0].items[0].debtPriorPaid, "50.00");
});

function makeMockWorkbookFromGrids(sheetsMap) {
  const SheetNames = Object.keys(sheetsMap);
  const Sheets = {};
  const encodeCell = ({ r, c }) => {
    let col = "";
    let n = c;
    do {
      col = String.fromCharCode(65 + (n % 26)) + col;
      n = Math.floor(n / 26) - 1;
    } while (n >= 0);
    return `${col}${r + 1}`;
  };
  const decodeCell = (ref) => {
    const m = String(ref).match(/^([A-Z]+)(\d+)$/);
    let c = 0;
    for (let i = 0; i < m[1].length; i++) {
      c = c * 26 + (m[1].charCodeAt(i) - 64);
    }
    return { c: c - 1, r: parseInt(m[2], 10) - 1 };
  };
  const utils = {
    encode_cell: encodeCell,
    decode_range: (rng) => {
      const [a, b] = rng.split(":");
      return { s: decodeCell(a), e: decodeCell(b) };
    }
  };
  const xlsxLib = { utils, SSF: { is_date: () => false } };

  SheetNames.forEach((name) => {
    const grid = sheetsMap[name];
    const ws = {};
    let maxR = 0;
    let maxC = 0;
    grid.forEach((row, r) => {
      row.forEach((val, c) => {
        if (r > maxR) maxR = r;
        if (c > maxC) maxC = c;
        if (val === "" || val === null || val === undefined) return;
        const addr = encodeCell({ r, c });
        ws[addr] = typeof val === "number" ? { t: "n", v: val } : { t: "s", v: String(val) };
      });
    });
    ws["!ref"] = `A1:${encodeCell({ r: maxR, c: maxC })}`;
    Sheets[name] = ws;
  });

  return { workbook: { SheetNames, Sheets }, xlsxLib };
}

test("parseSheetDateFromText and detectWorkbookDateOrder resolve date-named tabs accurately", () => {
  assert.equal(detectWorkbookDateOrder(["12-07-26", "12-21-26"], "es"), "MDY");
  assert.equal(detectWorkbookDateOrder(["07-12-26", "21-12-26"], "en"), "DMY");
  assert.equal(parseSheetDateFromText("12-07-26", "MDY", 2026), "2026-12-07");
  assert.equal(parseSheetDateFromText("Dec 21, 2026", "MDY", 2026), "2026-12-21");
  assert.equal(parseSheetDateFromText("7-Dic-26", "DMY", 2026), "2026-12-07");
  assert.equal(parseSheetDateFromText("Corte 15 de diciembre 2026", "DMY", 2026), "2026-12-15");
});

test("analyzeWorkbookForImport & buildPeriodsFromImportPreview handle single-sheet dashboard with paycheck metrics, 4 categories, and ignore totals/loose cells", () => {
  const dashboardGrid = [
    ["PERSONAL BUDGET DASHBOARD", "", "", "", ""],
    ["Last Updated", "2026-12-07", "", "", ""],
    ["", "", "", "", ""],
    ["Paycheck Estimator", "", "", "", ""],
    ["Hours Worked", 80, "Hourly Rate", 25, ""],
    ["Bonus", 150, "Taxes", 320, ""],
    ["Total Projection", 1830, "Actual Pay", 1795.50, ""],
    ["", "", "", "", ""],
    ["Budget Items", "Budgeted", "Actual", "", ""],
    ["Fixed Bills", "", "", "", ""],
    ["Rent", 950, 950, "", ""],
    ["Internet & Phone", 85, 85, "", ""],
    ["Total Fixed", 1035, 1035, "", ""],
    ["Variable Expenses", "", "", "", ""],
    ["Groceries", 320, 290, "", ""],
    ["Debts & Loans", "", "", "", ""],
    ["Capital One Visa", 120, 120, "", ""],
    ["Savings & Investing", "", "", "", ""],
    ["Emergency Fund", 200, 200, "", ""],
    ["Remaining Balance", 155, 150.50, "", ""],
    ["Grand Total", 1675, 1645, "", ""],
    ["", "", "", "", ""],
    ["Note: verify bank on Friday", "", "", "", ""],
  ];

  const { workbook, xlsxLib } = makeMockWorkbookFromGrids({ "Dec 7, 2026": dashboardGrid });
  const analysis = analyzeWorkbookForImport(workbook, xlsxLib, { filename: "Dashboard.xlsx", lang: "es" });

  assert.equal(analysis.sheets.length, 1);
  assert.equal(analysis.sheets[0].cutDate, "2026-12-07");

  const incomeRows = analysis.rows.filter((r) => r.kind === "income");
  const expenseRows = analysis.rows.filter((r) => r.kind === "expense");
  const skipRows = analysis.rows.filter((r) => r.kind === "skip");

  // Paycheck block collapses Hours/Rate/Bonus/Taxes into 1 non-zero projected + actual income!
  assert.equal(incomeRows.length, 1);
  assert.equal(incomeRows[0].budgeted, "1830.00");
  assert.equal(incomeRows[0].real, "1795.50");
  assert.equal(incomeRows[0].received, true);

  // Hours, Rate, Bonus, Taxes must NOT leak as expenses; loose note must NOT appear!
  assert.equal(expenseRows.length, 5);
  assert.deepEqual(expenseRows.map((r) => r.concept), [
    "Rent",
    "Internet & Phone",
    "Groceries",
    "Capital One Visa",
    "Emergency Fund"
  ]);
  assert.deepEqual(expenseRows.map((r) => r.category), [
    "fixed",
    "fixed",
    "variable",
    "debt",
    "savings"
  ]);

  // Total Fixed, Remaining Balance, and Grand Total were ignored as skip!
  assert.equal(skipRows.length, 3);
  assert.equal(analysis.rows.some((r) => /Hours|Rate|Note|Dashboard|Last Updated/i.test(r.concept)), false);

  // Importing must preserve non-zero Projected & Actual funds via calcTotals (syncPayroll disabled!)
  const built = buildPeriodsFromImportPreview({
    targetMode: "new",
    cutTitle: "Dashboard Dec 7",
    cutDate: "2026-12-07",
    sheets: analysis.sheets,
    rows: analysis.rows
  }, { lang: "es", nowTs: 9000 });

  assert.equal(built.createdPeriods.length, 1);
  const per = built.createdPeriods[0];
  assert.equal(per.syncPayroll, false);
  const tot = calcTotals(per, "US");
  assert.equal(tot.proj, 1830);
  assert.equal(tot.totalRealFunds, 1795.5);
  assert.equal(tot.realSpent, 1645);
});

test("analyzeWorkbookForImport & buildPeriodsFromImportPreview create independent cuts per selected tab without mixing", () => {
  const sheet1 = [
    ["Paycheck 1", "Amount", "Actual"],
    ["Total Projection", 2000, ""],
    ["Actual Pay", "", 1950],
    [],
    ["Gastos", "Presupuestado", "Real"],
    ["Alquiler", 900, 900],
    ["Tarjeta Visa", 150, 150],
    ["Grand Total", 1050, 1050]
  ];
  const sheet2 = [
    ["Paycheck 2 Estimator", ""],
    ["Hours", 75],
    ["Rate", 20],
    ["Bonus", 100],
    [],
    ["Expenses", "Budgeted", "Actual"],
    ["Groceries", 250, 230],
    ["Fondo de Emergencia", 300, 300]
  ];
  const sheet3Skipped = [
    ["Expenses", "Amount"],
    ["Extra Test", 50]
  ];

  const { workbook, xlsxLib } = makeMockWorkbookFromGrids({
    "12-07-26": sheet1,
    "12-21-26": sheet2,
    "Plantilla Vacía": sheet3Skipped
  });
  const analysis = analyzeWorkbookForImport(workbook, xlsxLib, { filename: "Quincenas.xlsx", lang: "es" });

  assert.equal(analysis.sheets.length, 3);
  assert.equal(analysis.sheets[0].cutDate, "2026-12-07");
  assert.equal(analysis.sheets[1].cutDate, "2026-12-21");

  // User unchecks sheet 3 ("Plantilla Vacía") so only Dec 7 and Dec 21 load as independent cuts
  analysis.sheets[2].selected = false;

  const built = buildPeriodsFromImportPreview({
    targetMode: "per_sheet",
    sheets: analysis.sheets,
    rows: analysis.rows
  }, { lang: "es", nowTs: 12000 });

  assert.equal(built.mode, "per_sheet");
  assert.equal(built.createdPeriods.length, 2);

  const cutDec7 = built.createdPeriods[0];
  const cutDec21 = built.createdPeriods[1];

  assert.equal(cutDec7.date, "2026-12-07");
  assert.equal(cutDec7.title, "12-07-26");
  const totDec7 = calcTotals(cutDec7, "US");
  assert.equal(totDec7.proj, 2000);
  assert.equal(totDec7.totalRealFunds, 1950);
  assert.deepEqual(cutDec7.items.map((x) => [x.name, x.cat]), [
    ["Alquiler", "fixed"],
    ["Tarjeta Visa", "debt"]
  ]);

  assert.equal(cutDec21.date, "2026-12-21");
  assert.equal(cutDec21.title, "12-21-26");
  // Computed from Hours(75)*Rate(20) + Bonus(100) = 1600 projected & real
  const totDec21 = calcTotals(cutDec21, "US");
  assert.equal(totDec21.proj, 1600);
  assert.equal(totDec21.totalRealFunds, 1600);
  assert.deepEqual(cutDec21.items.map((x) => [x.name, x.cat]), [
    ["Groceries", "variable"],
    ["Fondo de Emergencia", "savings"]
  ]);
});

test("evaluateMobileLargeImportNotice flags large imports (>3 sheets or >75 rows) only on narrow viewports (<768px)", () => {
  // Desktop / tablet (>= 768px): never warns even on huge files
  assert.equal(evaluateMobileLargeImportNotice({ viewportWidth: 1440, sheetCount: 6, rowCount: 140, lang: "es" }).show, false);
  assert.equal(evaluateMobileLargeImportNotice({ viewportWidth: 768, sheetCount: 5, rowCount: 90, lang: "es" }).show, false);

  // Mobile (< 768px) with small file (<= 3 sheets and <= 75 rows): no warning
  assert.equal(evaluateMobileLargeImportNotice({ viewportWidth: 390, sheetCount: 3, rowCount: 75, lang: "es" }).show, false);

  // Mobile (< 768px) with > 3 sheets: shows notice with counts and tablet/desktop recommendation
  const resSheets = evaluateMobileLargeImportNotice({ viewportWidth: 390, sheetCount: 4, rowCount: 28, lang: "es" });
  assert.equal(resSheets.show, true);
  assert.ok(resSheets.message.includes("4 pestañas") && resSheets.message.includes("28 filas"));
  assert.ok(/tablet o computadora/i.test(resSheets.message));

  // Mobile (< 768px) with > 75 rows even on 1 sheet: shows notice in English
  const resRows = evaluateMobileLargeImportNotice({ viewportWidth: 412, sheetCount: 1, rowCount: 82, lang: "en" });
  assert.equal(resRows.show, true);
  assert.ok(resRows.message.includes("1 sheet") && resRows.message.includes("82 rows"));
  assert.ok(/tablet or computer/i.test(resRows.message));
});

test("THEME_OPTIONS and normalizeThemeId expose all 4 expected themes safely", () => {
  assert.deepEqual(
    THEME_OPTIONS.map((t) => [t.id, t.es]),
    [
      ["light", "Claro Original"],
      ["cream", "Crema Cálido"],
      ["dark", "Oscuro"],
      ["midnight", "Medianoche"]
    ]
  );
  assert.equal(normalizeThemeId("cream"), "cream");
  assert.equal(normalizeThemeId("MIDNIGHT"), "midnight");
  assert.equal(normalizeThemeId("dark"), "dark");
  assert.equal(normalizeThemeId("light"), "light");
  assert.equal(normalizeThemeId("invalid-theme"), "light");
});

test("resolveSettingsNav drills into the 4 Settings categories and navigates back cleanly", () => {
  // Opening settings from budget view remembers prevView="budget" and lands at category menu (null)
  let nav = resolveSettingsNav({ view: "budget", settingsCategory: null, prevView: "home" }, "open-settings");
  assert.deepEqual(nav, { view: "settings", settingsCategory: null, prevView: "budget" });

  // Drilling into each category
  nav = resolveSettingsNav(nav, "settings-open-cat", "appearance");
  assert.deepEqual(nav, { view: "settings", settingsCategory: "appearance", prevView: "budget" });

  // Back from subpage returns to Settings category menu (preserving prevView)
  nav = resolveSettingsNav(nav, "settings-back");
  assert.deepEqual(nav, { view: "settings", settingsCategory: null, prevView: "budget" });

  // Back from Settings category menu returns to previous app view
  nav = resolveSettingsNav(nav, "settings-back");
  assert.deepEqual(nav, { view: "budget", settingsCategory: null, prevView: "budget" });

  // Direct shortcut to files from home empty state
  const shortcut = resolveSettingsNav({ view: "home", settingsCategory: null, prevView: "home" }, "open-settings", "files");
  assert.deepEqual(shortcut, { view: "settings", settingsCategory: "files", prevView: "home" });
});

test("evaluateFirstUseState triggers welcome on fresh storage and skips for returning or legacy users", () => {
  // Fresh device with no saved localStorage -> requires onboarding
  assert.deepEqual(evaluateFirstUseState({ hasSavedStorage: false, parsedState: null }), {
    needsOnboarding: true,
    onboardingCompleted: false
  });

  // Incomplete saved draft -> still requires onboarding
  assert.deepEqual(evaluateFirstUseState({ hasSavedStorage: true, parsedState: { onboardingCompleted: false, periods: [] } }), {
    needsOnboarding: true,
    onboardingCompleted: false
  });

  // Returning user (onboardingCompleted: true) -> skip onboarding
  assert.deepEqual(evaluateFirstUseState({ hasSavedStorage: true, parsedState: { onboardingCompleted: true, periods: [] } }), {
    needsOnboarding: false,
    onboardingCompleted: true
  });

  // Legacy saved state created prior to onboardingCompleted flag -> skip onboarding safely
  assert.deepEqual(evaluateFirstUseState({ hasSavedStorage: true, parsedState: { defaultCountry: "MX", periods: [] } }), {
    needsOnboarding: false,
    onboardingCompleted: true
  });
});

test("defaultData does not assume US on first boot and buildOnboardingSelection validates country + currency", () => {
  const fresh = defaultData();
  assert.equal(fresh.onboardingCompleted, false);
  assert.equal(fresh.defaultCountry, "");
  assert.equal(fresh.defaultCurrency, "");

  // Cannot proceed before choosing country & currency
  const emptySel = buildOnboardingSelection({ lang: "es", country: "", currency: "" });
  assert.equal(emptySel.isValid, false);

  // Choosing a country auto-fills its default currency and makes selection valid
  const mxSel = buildOnboardingSelection({
    lang: "es",
    country: "MX",
    currency: "",
    autoFillCurrency: true,
    getCountryDefaultCurr: getCountryDefaultCurrency
  });
  assert.deepEqual(mxSel, {
    lang: "es",
    country: "MX",
    currency: "MXN",
    isValid: true
  });

  // User can switch language and customize currency manually
  const customSel = buildOnboardingSelection({
    lang: "en",
    country: "MX",
    currency: "USD"
  });
  assert.deepEqual(customSel, {
    lang: "en",
    country: "MX",
    currency: "USD",
    isValid: true
  });
});

test("resolveSidebarAction collapses desktop/tablet sidebar on X and hides hamburger whenever sidebar is open", () => {
  // Desktop/tablet landscape (>960px): starts open, hamburger hidden
  let st = resolveSidebarAction({ action: "sync", viewportWidth: 1280, desktopCollapsed: false, mobileOpen: false });
  assert.equal(st.isSidebarOpen, true);
  assert.equal(st.showHamburger, false);

  // Clicking X ("close-sidebar") on large screen collapses sidebar and reveals hamburger
  st = resolveSidebarAction({ action: "close-sidebar", viewportWidth: 1280, desktopCollapsed: false, mobileOpen: false });
  assert.equal(st.desktopCollapsed, true);
  assert.equal(st.isSidebarOpen, false);
  assert.equal(st.showHamburger, true);

  // Clicking hamburger ("toggle-sidebar") opens desktop sidebar and hides hamburger
  st = resolveSidebarAction({ action: "toggle-sidebar", viewportWidth: 1280, desktopCollapsed: st.desktopCollapsed, mobileOpen: st.mobileOpen });
  assert.equal(st.desktopCollapsed, false);
  assert.equal(st.isSidebarOpen, true);
  assert.equal(st.showHamburger, false);

  // Navigating between views on desktop keeps sidebar open
  st = resolveSidebarAction({ action: "close-mobile-only", viewportWidth: 1280, desktopCollapsed: false, mobileOpen: false });
  assert.equal(st.desktopCollapsed, false);
  assert.equal(st.isSidebarOpen, true);
  assert.equal(st.showHamburger, false);

  // Tablet portrait / mobile (<=960px): starts closed with hamburger visible; toggle opens drawer & hides hamburger
  let mob = resolveSidebarAction({ action: "sync", viewportWidth: 820, desktopCollapsed: false, mobileOpen: false });
  assert.equal(mob.isSidebarOpen, false);
  assert.equal(mob.showHamburger, true);

  mob = resolveSidebarAction({ action: "toggle-sidebar", viewportWidth: 820, desktopCollapsed: mob.desktopCollapsed, mobileOpen: mob.mobileOpen });
  assert.equal(mob.mobileOpen, true);
  assert.equal(mob.isSidebarOpen, true);
  assert.equal(mob.showHamburger, false);

  mob = resolveSidebarAction({ action: "close-sidebar", viewportWidth: 820, desktopCollapsed: mob.desktopCollapsed, mobileOpen: mob.mobileOpen });
  assert.equal(mob.mobileOpen, false);
  assert.equal(mob.isSidebarOpen, false);
  assert.equal(mob.showHamburger, true);
});

test("calcTotals derives Fondos Reales (Banco) from active earners' realIncome without altering projected pay", () => {
  const period = createBlankPeriod("p_real", "2026-12-13", "Quincena Keith & Eduard", "US", "USD");
  period.earners = [
    {
      id: "e_keith", name: "Keith", active: true, payType: "hourly",
      rate: "30", hours1: "40", hours2: "40", tips: "100", payFreq: "26",
      residency: "resident", w4: "single", realIncome: ""
    },
    {
      id: "e_eduard", name: "Eduard", active: true, payType: "hourly",
      rate: "25", hours1: "40", hours2: "40", tips: "", payFreq: "26",
      residency: "resident", w4: "single", realIncome: ""
    }
  ];
  period.extraIncomes = [
    { id: "ex1", label: "Saldo previo", amount: "250", received: true },
    { id: "ex2", label: "Reembolso", amount: "100", received: false }
  ];
  period.items = [
    { id: "i1", cat: "fixed", name: "Renta", budgeted: "1200", real: "1200", purchases: [] }
  ];

  // 1. No realIncome entered yet: projected baseline intact, bank funds = 0 (+ 250 bank extra)
  const projKeithBefore = calcEarner(period.earners[0], period, "US");
  const projEduardBefore = calcEarner(period.earners[1], period, "US");
  const tot0 = calcTotals(period, "US");
  assert.ok(Math.abs(tot0.payrollNet - (projKeithBefore.net + projEduardBefore.net)) < 1e-9);
  assert.equal(tot0.proj, +(tot0.payrollNet + 350).toFixed(2));
  assert.equal(tot0.payrollReal, 0);
  assert.equal(tot0.realFundsBase, 0);
  assert.equal(tot0.totalRealFunds, 250);
  assert.equal(tot0.freeBalance, 250 - 1200);

  // 2. Keith enters realIncome = "1850.50"; Eduard stays blank
  period.earners[0].realIncome = "1850.50";
  const projKeithAfter = calcEarner(period.earners[0], period, "US");
  assert.equal(projKeithAfter.gross, projKeithBefore.gross);
  assert.equal(projKeithAfter.net, projKeithBefore.net);
  assert.equal(projKeithAfter.fit, projKeithBefore.fit);

  const tot1 = calcTotals(period, "US");
  assert.equal(tot1.payrollReal, 1850.5);
  assert.equal(tot1.realFundsBase, 1850.5);
  assert.equal(tot1.totalRealFunds, 2100.5); // 1850.50 + 250 received extra
  assert.equal(tot1.freeBalance, 2100.5 - 1200);

  // 3. Eduard enters realIncome = "1400"; sum becomes 3250.50
  period.earners[1].realIncome = "1400";
  const tot2 = calcTotals(period, "US");
  assert.equal(tot2.payrollReal, 3250.5);
  assert.equal(tot2.realFundsBase, 3250.5);
  assert.equal(tot2.totalRealFunds, 3500.5);
  assert.equal(tot2.freeBalance, 3500.5 - 1200);

  // 4. Deactivating Eduard excludes Eduard's realIncome & projected net
  period.earners[1].active = false;
  const totInactive = calcTotals(period, "US");
  assert.equal(totInactive.payrollReal, 1850.5);
  assert.equal(totInactive.realFundsBase, 1850.5);

  // 5. Clearing Keith's realIncome resets realFundsBase cleanly back to 0
  period.earners[0].realIncome = "";
  const totCleared = calcTotals(period, "US");
  assert.equal(totCleared.payrollReal, 0);
  assert.equal(totCleared.realFundsBase, 0);
  assert.equal(totCleared.totalRealFunds, 250);
});

test("normalizeEarnerObj and normalizePeriodObj preserve realIncome and realFundsFromEarners on backup restore", () => {
  const norm = normalizePeriodObj({
    id: "p_bak",
    date: "2026-12-13",
    title: "Backup",
    realFunds: 3200,
    realFundsFromEarners: true,
    earners: [
      { id: "e1", name: "Keith", payType: "salary", rate: "2000", realIncome: "1800" },
      { id: "e2", name: "Eduard", payType: "salary", rate: "1600", actualPay: "1400" }
    ]
  }, 0);

  assert.equal(norm.realFundsFromEarners, true);
  assert.equal(norm.earners[0].realIncome, "1800");
  assert.equal(norm.earners[1].realIncome, "1400");
  const tot = calcTotals(norm, "US");
  assert.equal(tot.realFundsBase, 3200);
});

test("calcEarnerExtra and calcEarner support Propina, Bono Fijo, and Bono por Unidad (amount * units)", () => {
  const period = createBlankPeriod("p_bonus", "2026-12-13", "Bonos", "US", "USD");

  // 1. Tip & Fixed Bonus modes read tips directly
  const tipEarner = normalizeEarnerObj({
    id: "e_tip", name: "Ana", payType: "hourly", rate: "20", hours1: "40", hours2: "40",
    bonusMode: "tip", tips: "175", payFreq: "26", residency: "contractor_1099"
  }, 0);
  assert.equal(calcEarnerExtra(tipEarner), 175);
  assert.equal(calcEarner(tipEarner, period, "US").gross, 1775);

  const fixedEarner = normalizeEarnerObj({
    id: "e_fix", name: "Luis", payType: "salary", rate: "1500",
    bonusMode: "fixed", tips: "250", payFreq: "24", residency: "contractor_1099"
  }, 1);
  assert.equal(calcEarnerExtra(fixedEarner), 250);
  assert.equal(calcEarner(fixedEarner, period, "US").gross, 1750);

  // 2. Per-Unit Bonus calculates montoPorUnidad * unidades and integrates into Gross, Taxes, Net, and Totals
  const unitEarner = normalizeEarnerObj({
    id: "e_unit", name: "Keith", payType: "hourly", rate: "25", hours1: "40", hours2: "40",
    bonusMode: "unit", bonusUnitAmount: "150", bonusUnits: "3", tips: "999",
    payFreq: "26", residency: "resident", w4: "single"
  }, 2);
  assert.equal(unitEarner.bonusMode, "unit");
  assert.equal(calcEarnerExtra(unitEarner), 450); // ignores stale tips, uses 150 * 3
  const resUnit = calcEarner(unitEarner, period, "US");
  assert.equal(resUnit.wages, 2000);
  assert.equal(resUnit.tips, 450);
  assert.equal(resUnit.gross, 2450);
  assert.ok(resUnit.net > 0 && resUnit.net < resUnit.gross);

  // 3. Per-Unit Bonus works even when only unit bonuses are earned (no base hourly/salary)
  const unitOnly = normalizeEarnerObj({
    id: "e_uonly", bonusMode: "unit", bonusUnitAmount: "150", bonusUnits: "2.5", residency: "contractor_1099"
  }, 3);
  assert.equal(calcEarner(unitOnly, period, "US").gross, 375);

  period.earners = [tipEarner, unitEarner];
  const tot = calcTotals(period, "US");
  assert.equal(tot.proj, +(1775 + resUnit.net).toFixed(2));
});

test("evaluateFabVisibility keeps Speed Dial FAB hidden at top or while anchor visible, and shows it after scrolling past", () => {
  // 1. At top of Budget view: anchor is below viewport (targetTop > 0, isIntersecting = false) -> HIDDEN
  assert.equal(evaluateFabVisibility({
    view: "budget", hasPeriods: true, onboardingCompleted: true, modalOpen: false,
    targetFound: true, isIntersecting: false, targetTop: 820
  }), false);

  // 2. While first '+ Añadir' button (Gastos Fijos) is visible on screen -> HIDDEN
  assert.equal(evaluateFabVisibility({
    view: "budget", hasPeriods: true, onboardingCompleted: true, modalOpen: false,
    targetFound: true, isIntersecting: true, targetTop: 240
  }), false);

  // 3. Once first '+ Añadir' exits top edge on scroll down -> VISIBLE
  assert.equal(evaluateFabVisibility({
    view: "budget", hasPeriods: true, onboardingCompleted: true, modalOpen: false,
    targetFound: true, isIntersecting: false, targetTop: -12
  }), true);

  // 4. Remains visible all the way to bottom of page (donut & totals) -> VISIBLE
  assert.equal(evaluateFabVisibility({
    view: "budget", hasPeriods: true, onboardingCompleted: true, modalOpen: false,
    targetFound: true, isIntersecting: false, targetTop: -1650
  }), true);

  // 5. Hidden on non-budget views, empty periods, onboarding, or open modals
  assert.equal(evaluateFabVisibility({
    view: "home", hasPeriods: true, onboardingCompleted: true, modalOpen: false,
    targetFound: true, isIntersecting: false, targetTop: -200
  }), false);
  assert.equal(evaluateFabVisibility({
    view: "budget", hasPeriods: false, onboardingCompleted: true, modalOpen: false,
    targetFound: true, isIntersecting: false, targetTop: -200
  }), false);
  assert.equal(evaluateFabVisibility({
    view: "budget", hasPeriods: true, onboardingCompleted: false, modalOpen: false,
    targetFound: true, isIntersecting: false, targetTop: -200
  }), false);
  assert.equal(evaluateFabVisibility({
    view: "budget", hasPeriods: true, onboardingCompleted: true, modalOpen: true,
    targetFound: true, isIntersecting: false, targetTop: -200
  }), false);
});

test("getCategoryCardsToggleState, normalizeItemObj, and buildItemsForNewPeriod handle cardClosed & purchasesOpen cleanly", () => {
  assert.deepEqual(getCategoryCardsToggleState([]), { hasItems: false, allCollapsed: false });
  assert.deepEqual(getCategoryCardsToggleState([
    { id: "1", cardClosed: true },
    { id: "2", cardClosed: false }
  ]), { hasItems: true, allCollapsed: false });
  assert.deepEqual(getCategoryCardsToggleState([
    { id: "1", cardClosed: true },
    { id: "2", cardClosed: true }
  ]), { hasItems: true, allCollapsed: true });

  const normCollapsed = normalizeItemObj({
    id: "i1",
    cat: "variable",
    name: "Supermercado",
    budgeted: "150",
    cardClosed: true,
    purchasesOpen: false,
    purchases: [{ id: "pu1", note: "A", amount: "37.19" }]
  }, "variable", 0);
  assert.equal(normCollapsed.cardClosed, true);
  assert.equal(normCollapsed.purchasesOpen, false);
  assert.equal(normCollapsed.real, "37.19");

  const prev = createBlankPeriod("p_prev", "2026-12-01", "Prev", "US", "USD");
  prev.items = [
    { ...normCollapsed, recurring: true, pinFreq: "each" }
  ];
  const carried = buildItemsForNewPeriod({
    prevPeriod: prev,
    newCutDate: "2026-12-15",
    allPeriods: [prev],
    pinnedMonthly: [],
    payFreq: "26"
  });
  assert.equal(carried.items.length, 1);
  assert.equal(carried.items[0].cardClosed, false);
  assert.equal(carried.items[0].purchasesOpen, false);
});

test("evaluateFloatingMenuVisibility hides button when topbar visible or sidebar/modal open, and shows when topbar scrolled out", () => {
  // 1. At top of page with header visible -> HIDDEN
  assert.equal(evaluateFloatingMenuVisibility({
    onboardingCompleted: true, modalOpen: false, isSidebarOpen: false,
    topbarFound: true, topbarIntersecting: true, topbarBottom: 68
  }), false);

  // 2. Header scrolled past top edge (bottom <= 0) and sidebar closed -> VISIBLE
  assert.equal(evaluateFloatingMenuVisibility({
    onboardingCompleted: true, modalOpen: false, isSidebarOpen: false,
    topbarFound: true, topbarIntersecting: false, topbarBottom: -14
  }), true);

  // 3. Even when scrolled past top edge, if sidebar is currently OPEN -> HIDDEN
  assert.equal(evaluateFloatingMenuVisibility({
    onboardingCompleted: true, modalOpen: false, isSidebarOpen: true,
    topbarFound: true, topbarIntersecting: false, topbarBottom: -140
  }), false);

  // 4. Hidden during onboarding or open modal
  assert.equal(evaluateFloatingMenuVisibility({
    onboardingCompleted: false, modalOpen: false, isSidebarOpen: false,
    topbarFound: true, topbarIntersecting: false, topbarBottom: -50
  }), false);
  assert.equal(evaluateFloatingMenuVisibility({
    onboardingCompleted: true, modalOpen: true, isSidebarOpen: false,
    topbarFound: true, topbarIntersecting: false, topbarBottom: -50
  }), false);

  // 5. Scrolling back up until topbar re-enters viewport -> HIDDEN again
  assert.equal(evaluateFloatingMenuVisibility({
    onboardingCompleted: true, modalOpen: false, isSidebarOpen: false,
    topbarFound: true, topbarIntersecting: true, topbarBottom: 4
  }), false);
});

test("evaluateLeftEdgeSwipe opens sidebar cleanly on rightward edge swipe without capturing vertical scroll", () => {
  // Touch outside left 24px edge -> ignored
  assert.equal(evaluateLeftEdgeSwipe({ startX: 60, startY: 200, currentX: 160, currentY: 205 }), "ignore");

  // Left-edge start moving vertically -> cancelled so scroll stays native
  assert.equal(evaluateLeftEdgeSwipe({ startX: 12, startY: 300, currentX: 18, currentY: 240 }), "cancel");

  // Left-edge start moving short distance horizontally -> still tracking
  assert.equal(evaluateLeftEdgeSwipe({ startX: 10, startY: 300, currentX: 35, currentY: 304 }), "track");

  // Left-edge start swiping clearly right -> open sidebar
  assert.equal(evaluateLeftEdgeSwipe({ startX: 8, startY: 300, currentX: 72, currentY: 312 }), "open");
});

test("computeResultsChartSummary computes remaining budget and segments cleanly including over-budget and zero cases", () => {
  // 1. Under budget: budgeted 1800, spent 1680 -> remaining 120 (7%)
  const resUnder = computeResultsChartSummary({
    budgeted: 1800,
    realSpent: 1680,
    catSummary: {
      fixed: { bud: 1200, real: 1200 },
      variable: { bud: 300, real: 180 },
      debt: { bud: 100, real: 100 },
      savings: { bud: 200, real: 200 }
    }
  });
  assert.equal(resUnder.remaining, 120);
  assert.equal(resUnder.remainingPct, 7);
  assert.equal(resUnder.totalForRing, 1800);
  assert.deepEqual(resUnder.segments.map((s) => [s.key, s.value, s.pct]), [
    ["fixed", 1200, 67],
    ["variable", 180, 10],
    ["debt", 100, 6],
    ["savings", 200, 11]
  ]);

  // 2. Over budget: spent exceeds budgeted -> remaining clamped to 0, totalForRing = realSpent
  const resOver = computeResultsChartSummary({
    budgeted: 1000,
    realSpent: 1250,
    catSummary: {
      fixed: { bud: 700, real: 800 },
      variable: { bud: 300, real: 450 },
      debt: { bud: 0, real: 0 },
      savings: { bud: 0, real: 0 }
    }
  });
  assert.equal(resOver.remaining, 0);
  assert.equal(resOver.remainingPct, 0);
  assert.equal(resOver.totalForRing, 1250);
  assert.equal(resOver.segments[0].pct, 64);
  assert.equal(resOver.segments[1].pct, 36);

  // 3. Zero budget & zero spent -> safe zeros without NaN
  const resZero = computeResultsChartSummary({
    budgeted: 0,
    realSpent: 0,
    catSummary: {}
  });
  assert.equal(resZero.remaining, 0);
  assert.equal(resZero.remainingPct, 0);
  assert.equal(resZero.totalForRing, 0);
  assert.equal(resZero.segments.every((s) => s.pct === 0 && s.value === 0), true);
});

test("Savings flow and calcTotals separate deposits from withdrawals without inflating spending or Free Balance", () => {
  const savMixed = {
    id: "sav1",
    cat: "savings",
    name: "Fondo Emergencia",
    budgeted: "400",
    real: "",
    purchases: [
      { id: "m1", note: "Aporte quincena", amount: "400", date: "2026-12-01", kind: "deposit" },
      { id: "m2", note: "Retiro taller", amount: "150", date: "2026-12-05", kind: "withdrawal" }
    ]
  };
  const flowMixed = getSavingsItemFlow(savMixed);
  assert.equal(flowMixed.deposits, 400);
  assert.equal(flowMixed.withdrawals, 150);
  assert.equal(flowMixed.net, 250);
  assert.equal(savMixed.real, "250.00");

  // Direct single-line withdrawal from savings
  const savWithdrawOnly = {
    id: "sav2",
    cat: "savings",
    name: "Viajes",
    budgeted: "0",
    real: "200",
    savingsKind: "withdrawal",
    purchases: []
  };
  const flowWdr = getSavingsItemFlow(savWithdrawOnly);
  assert.equal(flowWdr.deposits, 0);
  assert.equal(flowWdr.withdrawals, 200);
  assert.equal(flowWdr.net, -200);

  // Period with $2000 real funds, $500 fixed expense, and $400 deposit + $150 withdrawal
  const periodMixed = {
    id: "p_mix",
    date: "2026-12-10",
    earners: [{ id: "e1", active: true, realIncome: "2000" }],
    extraIncomes: [],
    items: [
      { id: "fx1", cat: "fixed", name: "Renta", budgeted: "500", real: "500", purchases: [] },
      savMixed
    ]
  };
  const totMixed = calcTotals(periodMixed, "US");
  assert.equal(totMixed.totalRealFunds, 2000);
  assert.equal(totMixed.catSummary.savings.deposits, 400);
  assert.equal(totMixed.catSummary.savings.withdrawals, 150);
  assert.equal(totMixed.catSummary.savings.net, 250);
  assert.equal(totMixed.catSummary.savings.real, 250);
  // Real spent includes ordinary $500 + net positive savings $250 = $750 (NOT $500 + $400 + $150)
  assert.equal(totMixed.realSpent, 750);
  assert.equal(totMixed.freeBalance, 1250);

  // Period with ONLY a $200 withdrawal from savings (should NOT count as ordinary expense or inflate freeBalance)
  const periodOnlyWdr = {
    id: "p_wdr",
    date: "2026-12-24",
    earners: [{ id: "e1", active: true, realIncome: "2000" }],
    extraIncomes: [],
    items: [
      { id: "fx1", cat: "fixed", name: "Renta", budgeted: "500", real: "500", purchases: [] },
      savWithdrawOnly
    ]
  };
  const totOnlyWdr = calcTotals(periodOnlyWdr, "US");
  assert.equal(totOnlyWdr.catSummary.savings.deposits, 0);
  assert.equal(totOnlyWdr.catSummary.savings.withdrawals, 200);
  assert.equal(totOnlyWdr.catSummary.savings.net, -200);
  assert.equal(totOnlyWdr.catSummary.savings.real, 0);
  assert.equal(totOnlyWdr.realSpent, 500);
  assert.equal(totOnlyWdr.freeBalance, 1500);
});

test("getSavingsAccumulated tracks prior deposits minus later withdrawals and normalizeItemObj keeps savings kinds", () => {
  const cut1 = {
    id: "cut1",
    date: "2026-11-15",
    items: [
      { id: "s1", pinId: "pin_sav", cat: "savings", name: "Fondo Emergencia", real: "500", savingsKind: "deposit", recurring: true, purchases: [] }
    ]
  };
  const cut2 = {
    id: "cut2",
    date: "2026-12-01",
    items: [
      {
        id: "s2",
        pinId: "pin_sav",
        cat: "savings",
        name: "Fondo Emergencia",
        real: "",
        recurring: true,
        purchases: [
          { id: "m1", note: "Aporte", amount: "200", kind: "deposit" },
          { id: "m2", note: "Reparación", amount: "150", kind: "withdrawal" }
        ]
      }
    ]
  };
  const acc = getSavingsAccumulated({
    periods: [cut2, cut1],
    activePeriodId: "cut2",
    item: cut2.items[0],
    periodDate: "2026-12-01"
  });
  assert.equal(acc.hasPrior, true);
  assert.equal(acc.priorNet, 500);
  assert.equal(acc.deposits, 200);
  assert.equal(acc.withdrawals, 150);
  assert.equal(acc.net, 50);
  assert.equal(acc.accumulatedBalance, 550);

  const normSav = normalizeItemObj({
    cat: "savings",
    name: "Ahorro",
    savingsKind: "withdrawal",
    purchases: [
      { note: "Dep", amount: "300", kind: "deposit" },
      { note: "Ret", amount: "100", kind: "withdrawal" }
    ]
  }, "savings", 0);
  assert.equal(normSav.savingsKind, "withdrawal");
  assert.equal(normSav.purchases[0].kind, "deposit");
  assert.equal(normSav.purchases[1].kind, "withdrawal");
  assert.equal(normSav.real, "200.00");
});

test("evaluatePwaInstallState and evaluateConnectivityState handle installability, standalone suppression, and offline labels", () => {
  assert.deepEqual(
    evaluatePwaInstallState({ hasDeferredPrompt: false, isStandalone: false, isIOS: false }),
    { showSidebarBtn: true, canPromptDirect: false, showIOSGuide: false, isInstalled: false }
  );
  assert.deepEqual(
    evaluatePwaInstallState({ hasDeferredPrompt: true, isStandalone: false, isIOS: false }),
    { showSidebarBtn: true, canPromptDirect: true, showIOSGuide: false, isInstalled: false }
  );
  assert.deepEqual(
    evaluatePwaInstallState({ hasDeferredPrompt: true, isStandalone: true, isIOS: true }),
    { showSidebarBtn: false, canPromptDirect: false, showIOSGuide: false, isInstalled: true }
  );

  assert.deepEqual(evaluateConnectivityState({ online: true, lang: "es" }), {
    isOffline: false,
    label: "",
    cloudTitle: ""
  });
  assert.deepEqual(evaluateConnectivityState({ online: false, lang: "es" }), {
    isOffline: true,
    label: "Sin conexión · Guardado local activo",
    cloudTitle: "Guardado local (sin conexión)"
  });
  assert.deepEqual(evaluateConnectivityState({ online: false, lang: "en" }), {
    isOffline: true,
    label: "Offline · Local save active",
    cloudTitle: "Saved locally (offline)"
  });
});

test("PWA manifest.json and sw.js include required metadata, icon resolutions, and clean cache strategy", () => {
  const manifest = JSON.parse(fs.readFileSync("./public/manifest.json", "utf8"));
  assert.equal(manifest.name, "NoxBudget");
  assert.equal(manifest.short_name, "NoxBudget");
  assert.ok(manifest.short_name.length <= 12);
  assert.equal(manifest.display, "standalone");
  assert.equal(manifest.start_url, "./");
  assert.equal(manifest.scope, "./");
  assert.ok(manifest.theme_color);
  assert.ok(manifest.background_color);
  assert.ok(manifest.icons.some((i) => i.sizes === "192x192" && i.purpose === "any"));
  assert.ok(manifest.icons.some((i) => i.sizes === "512x512" && i.purpose === "any"));
  assert.ok(manifest.icons.some((i) => i.sizes === "512x512" && i.purpose === "maskable"));

  const swCode = fs.readFileSync("./public/sw.js", "utf8");
  assert.ok(swCode.includes("CACHE_VERSION"));
  assert.ok(swCode.includes("noxbudget-v13-pwa-4"));
  const iconSvg = fs.readFileSync("./public/icon.svg", "utf8");
  assert.ok(iconSvg.includes(">NB<"));
  assert.equal(iconSvg.includes(">NF<"), false);
  assert.ok(swCode.includes("styles.css"));
  assert.ok(swCode.includes("config.js"));
  assert.ok(swCode.includes("tax-engine.js"));
  assert.ok(swCode.includes("app.js"));
  assert.ok(swCode.includes("url.origin !== self.location.origin"));
});

test("LocalStorage storage key and theme key remain strictly preserved for user data continuity", () => {
  assert.equal(STORAGE_KEY, "noxflow_v7_state");
});

test("TOUR_STEPS defines 10 bilingual actionable steps with graceful fallback selectors and clamped navigation", () => {
  assert.equal(TOUR_STEPS.es.length, 10);
  assert.equal(TOUR_STEPS.en.length, 10);

  TOUR_STEPS.es.forEach((step, idx) => {
    const enStep = TOUR_STEPS.en[idx];
    assert.equal(step.id, enStep.id);
    assert.equal(step.prepare, enStep.prepare);
    assert.ok(Array.isArray(step.selectors) && step.selectors.length > 0);
    assert.deepEqual(step.selectors, enStep.selectors);
    assert.ok(step.title.startsWith(`${idx + 1}. `));
    assert.ok(enStep.title.startsWith(`${idx + 1}. `));
    assert.ok(step.desc.length > 25 && enStep.desc.length > 25);
  });

  // Fallback selector resolution handles missing optional DOM targets cleanly
  const resolvedFallback = resolveTourTargetSelector(
    ['[data-purchases-collapse]:not(.is-collapsed)', ".expense-purchases-section", "#tourCardBlocks"],
    (sel) => sel === "#tourCardBlocks"
  );
  assert.equal(resolvedFallback, "#tourCardBlocks");
  assert.equal(resolveTourTargetSelector(["#missing"], () => false), null);

  // Clamping & first/last boundaries
  const first = getTourStepConfig("es", -5);
  assert.equal(first.index, 0);
  assert.equal(first.total, 10);
  assert.equal(first.isFirst, true);
  assert.equal(first.isLast, false);

  const last = getTourStepConfig("en", 99);
  assert.equal(last.index, 9);
  assert.equal(last.total, 10);
  assert.equal(last.isFirst, false);
  assert.equal(last.isLast, true);

  const indexHtml = fs.readFileSync("./index.html", "utf8");
  const tourBtnMatch = indexHtml.match(/data-action="start-tour"[\s\S]*?<svg([^>]*)>([\s\S]*?)<\/svg>/);
  assert.ok(tourBtnMatch);
  const svgAttrs = tourBtnMatch[1];
  assert.ok(svgAttrs.includes('viewBox="0 0 24 24"'));
  assert.ok(svgAttrs.includes('fill="none"'));
  assert.ok(svgAttrs.includes('stroke="currentColor"'));
  assert.ok(svgAttrs.includes('stroke-width="2"'));
  assert.ok(svgAttrs.includes('stroke-linecap="round"'));
  assert.ok(svgAttrs.includes('stroke-linejoin="round"'));
});

test("syncCrossPeriodDebtsAndSavings propagates debts and savings across existing anterior and posterior cuts", () => {
  // Scenario: Two existing cuts: "11 dic 2026 — Aubergine" (cut1) and "25 dic 2026 — Aubergine" (cut2)
  const cut1 = {
    id: "p_aubergine_1",
    date: "2026-12-11",
    title: "Aubergine",
    items: [
      {
        id: "d_visa_1",
        pinId: "d_visa_pin",
        debtId: "d_visa_debt",
        cat: "debt",
        name: "Tarjeta Visa",
        debtTotal: "600.00",
        budgeted: "100.00",
        real: "100.00",
        recurring: false,
        purchases: []
      },
      {
        id: "s_emer_1",
        pinId: "s_emer_pin",
        debtId: "",
        cat: "savings",
        name: "Fondo Emergencia",
        budgeted: "300.00",
        real: "300.00",
        savingsKind: "deposit",
        recurring: false,
        purchases: []
      }
    ]
  };

  const cut2 = {
    id: "p_aubergine_2",
    date: "2026-12-25",
    title: "Aubergine",
    items: [] // Initially empty when cut1 was edited or created
  };

  const periods = [cut2, cut1]; // newest first, typical state.periods

  // 1. Initial sync forward into cut2
  syncCrossPeriodDebtsAndSavings(periods);

  assert.equal(cut2.items.length, 2);

  const visaCut2 = cut2.items.find((it) => it.cat === "debt" && it.name === "Tarjeta Visa");
  assert.ok(visaCut2);
  assert.equal(visaCut2.debtTotal, "600.00");
  assert.equal(visaCut2.debtPriorPaid, "100.00");
  assert.equal(visaCut2.debtRemaining, "500.00");
  assert.equal(visaCut2.real, "");

  const savCut2 = cut2.items.find((it) => it.cat === "savings" && it.name === "Fondo Emergencia");
  assert.ok(savCut2);
  assert.equal(savCut2.pinId, "s_emer_pin");

  // Check savings accumulated in cut2
  const acc2 = getSavingsAccumulated({ periods, activePeriodId: cut2.id, item: savCut2, periodDate: cut2.date });
  assert.equal(acc2.hasPrior, true);
  assert.equal(acc2.priorNet, 300);
  assert.equal(acc2.accumulatedBalance, 300);

  // 2. User in Cut 2 makes an abono of $200 to Tarjeta Visa and a withdrawal of $50 from Fondo Emergencia
  visaCut2.real = "200.00";
  savCut2.real = "50.00";
  savCut2.savingsKind = "withdrawal";

  const dpCut2 = getDebtProgress({ periods, activePeriodId: cut2.id, item: visaCut2, periodDate: cut2.date });
  assert.equal(dpCut2.priorPaid, 100);
  assert.equal(dpCut2.currentPaid, 200);
  assert.equal(dpCut2.totalPaid, 300);
  assert.equal(dpCut2.remaining, 300);
  assert.equal(dpCut2.isPaidOff, false);

  const acc2After = getSavingsAccumulated({ periods, activePeriodId: cut2.id, item: savCut2, periodDate: cut2.date });
  assert.equal(acc2After.priorNet, 300);
  assert.equal(acc2After.withdrawals, 50);
  assert.equal(acc2After.net, -50);
  assert.equal(acc2After.accumulatedBalance, 250);

  // 3. User goes back to Cut 1 and modifies the initial deposit from 300 to 400, and debt total to 700
  cut1.items[0].debtTotal = "700.00";
  cut1.items[1].real = "400.00";

  // Re-sync
  syncCrossPeriodDebtsAndSavings(periods);

  // No duplicates created in cut2!
  assert.equal(cut2.items.length, 2);

  const dpCut2Updated = getDebtProgress({ periods, activePeriodId: cut2.id, item: visaCut2, periodDate: cut2.date });
  assert.equal(dpCut2Updated.debtTotal, 700);
  assert.equal(dpCut2Updated.priorPaid, 100);
  assert.equal(dpCut2Updated.currentPaid, 200);
  assert.equal(dpCut2Updated.totalPaid, 300);
  assert.equal(dpCut2Updated.remaining, 400);

  const acc2Updated = getSavingsAccumulated({ periods, activePeriodId: cut2.id, item: savCut2, periodDate: cut2.date });
  assert.equal(acc2Updated.priorNet, 400);
  assert.equal(acc2Updated.accumulatedBalance, 350);

  // 4. Create Cut 3 ("08 ene 2027 — Aubergine")
  const cut3 = {
    id: "p_aubergine_3",
    date: "2027-01-08",
    title: "Aubergine",
    items: []
  };
  const periods3 = [cut3, cut2, cut1];
  syncCrossPeriodDebtsAndSavings(periods3);

  assert.equal(cut3.items.length, 2);
  const visaCut3 = cut3.items.find((it) => it.cat === "debt");
  assert.equal(visaCut3.debtTotal, "700.00");
  assert.equal(visaCut3.debtPriorPaid, "300.00"); // 100 in cut1 + 200 in cut2
  assert.equal(visaCut3.debtRemaining, "400.00");

  const savCut3 = cut3.items.find((it) => it.cat === "savings");
  const acc3 = getSavingsAccumulated({ periods: periods3, activePeriodId: cut3.id, item: savCut3, periodDate: cut3.date });
  assert.equal(acc3.priorNet, 350); // 400 - 50 = 350
  assert.equal(acc3.accumulatedBalance, 350);

  // 5. If debt is fully paid off in Cut 3 ($400) and user creates Cut 4:
  // Since it has NO recurring pin, it stops dragging into Cut 4!
  visaCut3.real = "400.00";
  const cut4 = {
    id: "p_aubergine_4",
    date: "2027-01-22",
    title: "Aubergine",
    items: []
  };
  const periods4 = [cut4, cut3, cut2, cut1];
  syncCrossPeriodDebtsAndSavings(periods4);

  const visaCut4 = cut4.items.find((it) => it.cat === "debt" && it.name === "Tarjeta Visa");
  assert.equal(visaCut4, undefined); // Stopped dragging because paid off & no explicit pin!

  // But if explicit pin was active on another debt, it carries even when paid off:
  cut3.items.push({
    id: "d_pinned_paid",
    pinId: "pin_paid_debt",
    debtId: "debt_paid_pinned",
    cat: "debt",
    name: "Deuda Pinned Saldada",
    debtTotal: "100.00",
    budgeted: "100.00",
    real: "100.00",
    recurring: true,
    purchases: []
  });
  syncCrossPeriodDebtsAndSavings(periods4);
  const pinnedPaidInCut4 = cut4.items.find((it) => it.cat === "debt" && it.name === "Deuda Pinned Saldada");
  assert.ok(pinnedPaidInCut4);
  assert.equal(pinnedPaidInCut4.recurring, true);
  assert.equal(pinnedPaidInCut4.debtTotal, "100.00");
  assert.equal(pinnedPaidInCut4.debtRemaining, "0.00");
});

test("sortPeriodsByDateDesc and normalizeImportedState sort periods chronologically newest-first with deterministic tie-breakers", () => {
  const unordered = [
    { id: "p_1700000000001", date: "2026-12-04", title: "Corte 4 dic" },
    { id: "p_1700000000003", date: "2026-12-25", title: "Navidad" },
    { id: "p_1700000000002", date: "2026-12-11", title: "Quincena 11" }
  ];

  const sorted = sortPeriodsByDateDesc(unordered);
  assert.deepEqual(sorted.map((p) => p.date), ["2026-12-25", "2026-12-11", "2026-12-04"]);

  // Same-day tie-breaker 1: newest creation timestamp first
  const sameDayWithTs = [
    { id: "p_1700000001000", date: "2026-12-11", title: "Primero" },
    { id: "p_1700000009000", date: "2026-12-11", title: "Segundo" }
  ];
  assert.deepEqual(sortPeriodsByDateDesc(sameDayWithTs).map((p) => p.title), ["Segundo", "Primero"]);

  // Same-day tie-breaker 2: alphabetical title when no distinct creation timestamp
  const sameDayByName = [
    { id: "cut_b", date: "2026-12-11", title: "Quincena B" },
    { id: "cut_a", date: "2026-12-11", title: "Quincena A" }
  ];
  assert.deepEqual(sortPeriodsByDateDesc(sameDayByName).map((p) => p.title), ["Quincena A", "Quincena B"]);

  // Undated cuts go last
  const withUndated = [
    { id: "no_date", date: "", title: "Sin Fecha" },
    { id: "dated", date: "2026-12-04", title: "Con Fecha" }
  ];
  assert.deepEqual(sortPeriodsByDateDesc(withUndated).map((p) => p.id), ["dated", "no_date"]);

  // normalizeImportedState automatically sorts imported cuts newest-first
  const imported = normalizeImportedState({
    periods: [
      { id: "p_a", date: "2026-12-04", title: "Corte 4" },
      { id: "p_c", date: "2026-12-25", title: "Corte 25" },
      { id: "p_b", date: "2026-12-11", title: "Corte 11" }
    ]
  });
  assert.deepEqual(imported.periods.map((p) => p.date), ["2026-12-25", "2026-12-11", "2026-12-04"]);
  assert.equal(imported.activeId, "p_c");
});

test("tax-engine, backup import/export, metadata, local save copy, and public cleanup resist empty/zero inputs cleanly", () => {
  // Null/empty/zero safety in tax-engine
  assert.equal(getItemRealSpent(null), 0);
  assert.equal(getItemRealSpent({}), 0);
  assert.deepEqual(getSavingsItemFlow(null), { deposits: 0, withdrawals: 0, net: 0 });
  assert.deepEqual(calcEarner(null, null), { gross: 0, wages: 0, tips: 0, fit: 0, ss: 0, med: 0, sit: 0, net: 0, otHours: 0, regHours: 0 });

  const zeroEarner = calcEarner({ rate: "", hours1: "", hours2: "", tips: "" }, {}, "US");
  Object.values(zeroEarner).forEach((v) => assert.ok(Number.isFinite(v)));
  assert.equal(zeroEarner.net, 0);

  const emptyTotals = calcTotals({});
  assert.equal(emptyTotals.proj, 0);
  assert.equal(emptyTotals.totalRealFunds, 0);
  assert.equal(emptyTotals.budgeted, 0);
  assert.equal(emptyTotals.realSpent, 0);
  assert.equal(emptyTotals.freeBalance, 0);

  const zeroDebt = getDebtProgress({ periods: [], activePeriodId: "", item: { debtTotal: "0", real: "" } });
  assert.equal(zeroDebt.debtTotal, 0);
  assert.equal(zeroDebt.remaining, 0);
  assert.equal(zeroDebt.progressPct, 0);

  // Empty/zero backup import resilience
  assert.equal(normalizeImportedState(null), null);
  assert.equal(normalizeImportedState({}), null);
  const emptyBackup = normalizeImportedState({ periods: [] });
  assert.ok(emptyBackup);
  assert.deepEqual(emptyBackup.periods, []);
  assert.equal(emptyBackup.activeId, "");

  const emptyPreview = buildPeriodsFromImportPreview({ sheets: [], rows: [] });
  assert.equal(emptyPreview.incAdded, 0);
  assert.equal(emptyPreview.expAdded, 0);
  assert.deepEqual(emptyPreview.createdPeriods, []);

  // Identity, cleanup, and local-save clarity
  const meta = JSON.parse(fs.readFileSync("./metadata.json", "utf8"));
  assert.equal(meta.name, "NoxBudget");
  const pkg = JSON.parse(fs.readFileSync("./package.json", "utf8"));
  assert.equal(pkg.name, "noxbudget");
  const gitignore = fs.readFileSync("./.gitignore", "utf8");
  assert.ok(gitignore.split(/\r?\n/).some((line) => line.trim() === ".aistudio/"));
  assert.equal(fs.existsSync("./public/assets/aistudio"), false);
  const swCode = fs.readFileSync("./public/sw.js", "utf8");
  assert.equal(swCode.includes("aistudio"), false);
  assert.equal(swCode.includes("localStorage"), false);
  assert.equal(I18N.es.saved, "Guardado local");
  assert.equal(I18N.en.saved, "Saved locally");
});

test("Dual donut summary, funds delta, savings rate, variance status, and explicit carryover policy behave accurately", () => {
  // Carryover is excluded unless explicitly opted in
  const per = createBlankPeriod("p_dual", "2026-12-20", "Corte Dual", "US", "USD");
  per.syncPayroll = false;
  per.projectedFunds = 2000;
  per.realFunds = 1600;
  per.carryoverBalance = 350;
  per.extraIncomes = [
    { id: "ex_r", label: "Bono recibido", amount: "200", received: true },
    { id: "ex_p", label: "Reembolso pendiente", amount: "100", received: false }
  ];
  per.items = [
    { id: "f1", cat: "fixed", name: "Renta", budgeted: "1000", real: "1000", purchases: [] },
    { id: "v1", cat: "variable", name: "Súper", budgeted: "300", real: "420", purchases: [] },
    { id: "d1", cat: "debt", name: "Tarjeta", budgeted: "0", real: "0", purchases: [] },
    { id: "s1", cat: "savings", name: "Emergencia", budgeted: "400", real: "360", savingsKind: "deposit", purchases: [] }
  ];

  const totDefault = calcTotals(per, "US");
  assert.equal(totDefault.totalRealFunds, 1800); // 1600 + 200 received (carryover NOT mixed silently)
  assert.equal(totDefault.carryoverBalance, 350);
  assert.equal(totDefault.carryoverIncluded, false);
  assert.equal(totDefault.actualFundsDelta, -200); // 1800 - 2000
  assert.equal(totDefault.budgeted, 1700);
  assert.equal(totDefault.realSpent, 1780);
  assert.equal(totDefault.remainingVsPlan, -80); // 1700 - 1780
  assert.equal(totDefault.freeBalance, 20); // 1800 - 1780
  assert.equal(totDefault.savingsRate, 20); // 360 / 1800 * 100
  assert.equal(totDefault.varianceStatus, "over");
  assert.equal(totDefault.variancePct, 5);

  const totWithCarry = calcTotals(per, "US", { includeCarryover: true });
  assert.equal(totWithCarry.totalRealFunds, 2150);
  assert.equal(totWithCarry.carryoverIncluded, true);
  assert.equal(totWithCarry.actualFundsDelta, 150);
  assert.equal(totWithCarry.freeBalance, 370);

  // Dual donut scales actual against the Projected/Budgeted referenceTotal (1700), flags overruns & empty categories
  const chart = computeResultsChartSummary(totDefault);
  assert.equal(chart.referenceTotal, 1700);
  assert.equal(chart.isTotalOverBudget, true);
  assert.deepEqual(chart.overBudgetCats, ["variable"]);
  assert.equal(chart.hasAnyEntries, true);
  const debtSeg = chart.dualSegments.find((s) => s.key === "debt");
  assert.equal(debtSeg.hasEntries, false);
  const varSeg = chart.dualSegments.find((s) => s.key === "variable");
  assert.equal(varSeg.isOverBudget, true);
  assert.equal(varSeg.overBy, 120);
  assert.equal(varSeg.actualPctOfRef, Math.round((420 / 1700) * 100));

  // Zero funds & zero budget safety (no division by zero or NaN)
  const zeroTot = calcTotals({ earners: [], extraIncomes: [], items: [] }, "US");
  assert.equal(zeroTot.savingsRate, 0);
  assert.equal(zeroTot.actualFundsDelta, 0);
  assert.equal(zeroTot.varianceStatus, "no_plan");
  const zeroChart = computeResultsChartSummary(zeroTot);
  assert.equal(zeroChart.hasAnyEntries, false);
  assert.equal(zeroChart.dualSegments.every((s) => !s.hasEntries), true);
});

test("Budget sub-tabs, tour sub-tab mapping, and quick comparison notes work cleanly in EN/ES", () => {
  assert.deepEqual(BUDGET_SUB_TABS, ["overview", "expenses", "insights"]);
  assert.equal(normalizeBudgetSubTab("expenses"), "expenses");
  assert.equal(normalizeBudgetSubTab("insights"), "insights");
  assert.equal(normalizeBudgetSubTab("overview"), "overview");
  assert.equal(normalizeBudgetSubTab("invalid"), "overview");
  assert.equal(normalizeBudgetSubTab(null), "overview");

  assert.equal(resolveTourBudgetSubTab("payroll"), "overview");
  assert.equal(resolveTourBudgetSubTab("extra"), "overview");
  assert.equal(resolveTourBudgetSubTab("category-header"), "expenses");
  assert.equal(resolveTourBudgetSubTab("pin-panel"), "expenses");
  assert.equal(resolveTourBudgetSubTab("savings-and-fab"), "expenses");
  assert.equal(resolveTourBudgetSubTab("results"), "insights");

  const per = {
    projectedFunds: 2000,
    realFunds: 1800,
    syncPayroll: false,
    earners: [],
    extraIncomes: [],
    items: [
      { id: "f1", cat: "fixed", name: "Rent", budgeted: "1000", real: "1000", purchases: [] },
      { id: "v1", cat: "variable", name: "Groceries", budgeted: "300", real: "420", purchases: [] },
      { id: "s1", cat: "savings", name: "Savings", budgeted: "400", real: "360", savingsKind: "deposit", purchases: [] }
    ]
  };
  const tot = calcTotals(per, "US");
  const chart = computeResultsChartSummary(tot);

  const enNotes = buildInsightsNotes(tot, chart, "en", (v) => `$${Number(v).toFixed(2)}`);
  assert.ok(enNotes.some((n) => n.tone === "over" && n.text.includes("Variable") && n.text.includes("$120.00")));
  assert.ok(enNotes.some((n) => n.tone === "warn" && n.text.includes("$200.00")));
  assert.ok(enNotes.some((n) => n.label === "Savings Pace" && n.text.includes("20%")));

  const esNotes = buildInsightsNotes(tot, chart, "es", (v) => `$${Number(v).toFixed(2)}`);
  assert.ok(esNotes.some((n) => n.tone === "over" && n.text.includes("Variables")));
  assert.ok(esNotes.some((n) => n.label === "Ritmo de Ahorro" && n.text.includes("20%")));

  const emptyTot = calcTotals({ earners: [], extraIncomes: [], items: [] }, "US");
  const emptyNotes = buildInsightsNotes(emptyTot, computeResultsChartSummary(emptyTot), "en");
  assert.equal(emptyNotes.length, 1);
  assert.equal(emptyNotes[0].tone, "neutral");
});

test("evaluateBudgetTabSwipe enforces deliberate horizontal threshold, axis ratio, and bounds", () => {
  // Swipe left from Overview (0) -> Expenses (1)
  assert.equal(evaluateBudgetTabSwipe({ startX: 250, startY: 200, endX: 160, endY: 210, currentIndex: 0 }), 1);
  // Swipe left from Expenses (1) -> Insights (2)
  assert.equal(evaluateBudgetTabSwipe({ startX: 250, startY: 200, endX: 140, endY: 195, currentIndex: 1 }), 2);
  // Swipe right from Insights (2) -> Expenses (1)
  assert.equal(evaluateBudgetTabSwipe({ startX: 120, startY: 200, endX: 220, endY: 205, currentIndex: 2 }), 1);
  // Clamped boundaries
  assert.equal(evaluateBudgetTabSwipe({ startX: 120, startY: 200, endX: 260, endY: 200, currentIndex: 0 }), null);
  assert.equal(evaluateBudgetTabSwipe({ startX: 260, startY: 200, endX: 100, endY: 200, currentIndex: 2 }), null);
  // Too short (<= 60px)
  assert.equal(evaluateBudgetTabSwipe({ startX: 200, startY: 200, endX: 140, endY: 200, currentIndex: 1 }), null);
  // Diagonal / mostly vertical rejected (|dx| <= |dy| * 1.4)
  assert.equal(evaluateBudgetTabSwipe({ startX: 200, startY: 200, endX: 120, endY: 270, currentIndex: 1 }), null);
  assert.equal(evaluateBudgetTabSwipe({ startX: 200, startY: 200, endX: 190, endY: 320, currentIndex: 1 }), null);
});

test("num parses comma-decimal, mixed separators, strict thousands, and purchase totals accurately", () => {
  // Comma decimal entries
  assert.equal(num("32,11"), 32.11);
  assert.equal(num("32,5"), 32.5);
  assert.equal(num("0,99"), 0.99);
  assert.equal(num(",50"), 0.5);
  assert.equal(num("32,"), 32);
  assert.equal(num("0,125"), 0.125);
  assert.equal(num("-32,11"), -32.11);
  assert.equal(num("Bs. 32,11"), 32.11);
  assert.equal(num("€ 15,75"), 15.75);

  // Both comma and dot present: last separator is decimal
  assert.equal(num("1.234,56"), 1234.56);
  assert.equal(num("1,234.56"), 1234.56);
  assert.equal(num("1.234.567,89"), 1234567.89);
  assert.equal(num("1,234,567.89"), 1234567.89);

  // Strict thousands grouping
  assert.equal(num("1,200"), 1200);
  assert.equal(num("1,000,000"), 1000000);
  assert.equal(num("-1,200"), -1200);
  assert.equal(num("1.000.000"), 1000000);

  // Standard dots and empty/invalid inputs
  assert.equal(num("32.11"), 32.11);
  assert.equal(num(".5"), 0.5);
  assert.equal(num("12.345"), 12.345);
  assert.equal(num(""), 0);
  assert.equal(num(null), 0);
  assert.equal(num(","), 0);
  assert.equal(num("."), 0);

  // Real (Auto) sums comma-decimal purchase line items accurately
  const item = {
    cat: "variable",
    purchases: [
      { id: "p1", amount: "32,11" },
      { id: "p2", amount: "7,89" }
    ]
  };
  assert.equal(getItemRealSpent(item), 40);
  assert.equal(item.real, "40.00");
});

test("Stage 1 sync-schema generates unique IDs, stable deviceId, and normalizes metadata", () => {
  const idA = genEntityId("i");
  const idB = genEntityId("i");
  assert.ok(idA.startsWith("i_"));
  assert.notEqual(idA, idB);

  const store = new Map();
  const mockStorage = {
    getItem: (k) => store.get(k) ?? null,
    setItem: (k, v) => { store.set(k, String(v)); }
  };
  const d1 = getOrCreateDeviceId(mockStorage);
  const d2 = getOrCreateDeviceId(mockStorage);
  assert.ok(d1.startsWith("dev_"));
  assert.equal(d1, d2);
  assert.equal(store.get(DEVICE_ID_STORAGE_KEY), d1);

  const legacyMeta = normalizeSyncMeta({});
  assert.deepEqual(legacyMeta, {
    updatedAt: 0,
    updatedBy: "legacy",
    deletedAt: null,
    schemaVersion: SYNC_SCHEMA_VERSION
  });
  assert.equal(isActiveEntity(legacyMeta), true);

  const ent = { id: "i_1", name: "Rent", ...legacyMeta };
  touchEntity(ent, d1, 1735300000000);
  assert.equal(ent.updatedAt, 1735300000000);
  assert.equal(ent.updatedBy, d1);
  assert.equal(ent.deletedAt, null);
  assert.equal(ent.schemaVersion, SYNC_SCHEMA_VERSION);

  assert.equal(isActiveEntity({ deletedAt: 1735300001000 }), false);
  const freshMeta = createSyncMeta({ updatedAt: 500, updatedBy: "dev_x" });
  assert.equal(freshMeta.updatedAt, 500);
  assert.equal(freshMeta.updatedBy, "dev_x");
  assert.equal(freshMeta.deletedAt, null);
  assert.equal(freshMeta.schemaVersion, SYNC_SCHEMA_VERSION);
});

test("Stage 1 keeps legacy JSON backups compatible and moves inline deletedAt entities into tombstones", () => {
  const legacyBackup = {
    lang: "es",
    defaultCountry: "US",
    defaultCurrency: "USD",
    pinnedMonthly: [
      { pinId: "pin_1", cat: "fixed", name: "Internet", budgeted: "60", owner: "shared", pinDay: 15 },
      { pinId: "pin_old", cat: "fixed", name: "Cable", budgeted: "40", owner: "shared", pinDay: 10, deletedAt: 1735300005000, updatedBy: "dev_a" }
    ],
    periods: [
      {
        id: "p_legacy_1",
        date: "2026-12-15",
        title: "Quincena Legacy",
        earners: [
          { id: "e_1", name: "Titular", payType: "salary", rate: "2000", active: true },
          { id: "e_del", name: "Ex", payType: "salary", rate: "1000", active: true, deletedAt: 1735300002000, updatedBy: "dev_a" }
        ],
        extraIncomes: [
          { id: "ex_1", label: "Bono", amount: "100", received: true },
          { id: "ex_del", label: "Viejo", amount: "50", received: true, deletedAt: 1735300003000, updatedBy: "dev_a" }
        ],
        items: [
          {
            id: "i_1",
            cat: "variable",
            name: "Super",
            budgeted: "200",
            purchases: [
              { id: "pu_1", note: "Compra A", amount: "45.50", date: "2026-12-15" },
              { id: "pu_del", note: "Borrada", amount: "99.00", date: "2026-12-15", deletedAt: 1735300004000, updatedBy: "dev_a" }
            ]
          },
          { id: "i_sav", cat: "savings", name: "Reserva", budgeted: "150", purchases: [{ id: "pu_s1", note: "Dep", amount: "100", kind: "deposit" }] },
          { id: "i_del", cat: "fixed", name: "Cancelado", budgeted: "80", deletedAt: 1735300006000, updatedBy: "dev_b" }
        ]
      }
    ]
  };

  const imported = normalizeImportedState(legacyBackup);
  assert.ok(imported);
  assert.equal(imported.schemaVersion, SYNC_SCHEMA_VERSION);
  assert.equal(imported.periods.length, 1);

  const per = imported.periods[0];
  assert.equal(per.id, "p_legacy_1"); // legacy ID preserved
  assert.equal(per.updatedBy, "legacy");
  assert.equal(per.updatedAt, 0);
  assert.equal(per.deletedAt, null);
  assert.equal(per.earners.length, 1);
  assert.equal(per.extraIncomes.length, 1);
  assert.equal(per.items.length, 2);
  assert.equal(per.items[0].purchases.length, 1);
  assert.equal(per.items[0].real, "45.50");
  assert.equal(imported.pinnedMonthly.length, 1);
  assert.equal(imported.pinnedMonthly[0].schemaVersion, SYNC_SCHEMA_VERSION);
  assert.equal(imported.tombstones.length, 5); // pin_old, e_del, ex_del, pu_del, i_del

  // Ensure tax-engine also ignores raw tombstoned objects passed directly
  const rawPeriodWithDeleted = {
    date: "2026-12-15",
    syncPayroll: true,
    earners: [{ id: "e1", payType: "salary", rate: "1000", realIncome: "900", deletedAt: 123 }],
    extraIncomes: [{ id: "x1", amount: "50", received: true, deletedAt: 123 }],
    items: [
      { id: "i1", cat: "variable", budgeted: "100", real: "50" },
      { id: "i2", cat: "variable", budgeted: "300", real: "300", deletedAt: 123 }
    ]
  };
  const totals = calcTotals(rawPeriodWithDeleted, "US");
  assert.equal(totals.budgeted, 100);
  assert.equal(totals.realSpent, 50);
  assert.equal(totals.extraReceivedTotal, 0);
  assert.equal(totals.realFundsBase, 0);

  const savFlow = getSavingsItemFlow({
    cat: "savings",
    purchases: [
      { id: "a", amount: "100", kind: "deposit" },
      { id: "b", amount: "40", kind: "withdrawal", deletedAt: 555 }
    ]
  });
  assert.equal(savFlow.net, 100);
  assert.equal(savFlow.withdrawals, 0);
});

test("Stage 1 tombstones deduplicate, cascade on period delete, compact by age, and tag derived items", () => {
  const list = [];
  upsertTombstone(list, buildTombstone({ entityType: "item", id: "i_1", deletedAt: 1000, updatedBy: "dev_a" }));
  upsertTombstone(list, buildTombstone({ entityType: "item", id: "i_1", deletedAt: 900, updatedBy: "dev_b" }));
  upsertTombstone(list, buildTombstone({ entityType: "item", id: "i_1", deletedAt: 2000, updatedBy: "dev_c" }));
  assert.equal(list.length, 1);
  assert.equal(list[0].deletedAt, 2000);
  assert.equal(list[0].updatedBy, "dev_c");

  const per = createBlankPeriod("p_del", "2026-12-01", "Corte");
  per.earners = [{ id: "e_1" }];
  per.extraIncomes = [{ id: "ex_1" }];
  per.items = [{ id: "i_1", purchases: [{ id: "pu_1" }] }];
  const cascaded = collectPeriodTombstones(per, "dev_a", 5000);
  assert.equal(cascaded.length, 5);
  assert.deepEqual(
    cascaded.map((t) => `${t.entityType}:${t.id}`).sort(),
    ["earner:e_1", "extra:ex_1", "item:i_1", "period:p_del", "purchase:pu_1"]
  );

  const compacted = compactTombstones(
    [
      buildTombstone({ entityType: "item", id: "old", deletedAt: 1000 }),
      buildTombstone({ entityType: "item", id: "new", deletedAt: 9900 })
    ],
    { maxAgeMs: 5000, nowTs: 10000 }
  );
  assert.deepEqual(compacted.map((t) => t.id), ["new"]);

  // ensureStateSyncMeta is idempotent and never bumps updatedAt on legacy untouched rows
  const rawState = defaultData();
  rawState.periods = [{ id: "p_1", date: "2026-12-01", items: [{ id: "i_1", cat: "fixed", name: "Luz" }], earners: [], extraIncomes: [] }];
  ensureStateSyncMeta(rawState, "dev_local");
  assert.equal(rawState.deviceId, "dev_local");
  assert.equal(rawState.periods[0].updatedAt, 0);
  assert.equal(rawState.periods[0].updatedBy, "legacy");
  assert.equal(rawState.periods[0].items[0].schemaVersion, SYNC_SCHEMA_VERSION);
  assert.equal(normalizePinnedMonthlyObj({ pinId: "pm_1", name: "Agua", budgeted: "25", cat: "fixed", pinDay: 5 }).updatedBy, "legacy");

  // Auto-carried debt items from syncCrossPeriodDebtsAndSavings are marked as derived
  const carryPeriods = [
    { id: "p_old", date: "2026-11-01", items: [{ id: "d1", cat: "debt", name: "Tarjeta", debtTotal: "1000", budgeted: "100", real: "100", purchases: [] }] },
    { id: "p_new", date: "2026-12-01", items: [] }
  ];
  syncCrossPeriodDebtsAndSavings(carryPeriods);
  assert.equal(carryPeriods[1].items.length, 1);
  assert.equal(carryPeriods[1].items[0].updatedBy, "derived");
  assert.equal(carryPeriods[1].items[0].updatedAt, 0);
  assert.equal(carryPeriods[1].items[0].deletedAt, null);

  // Service worker precaches sync-schema.js for unbundled GitHub Pages offline loads
  const swCode = fs.readFileSync("./public/sw.js", "utf8");
  assert.ok(swCode.includes("sync-schema.js"));
});

test("Stage 0: stripDerivedForSync & flattenStateToEntities strip derived fields and emit unique flat rows with tombstones", () => {
  assert.ok(DERIVED_FIELDS.period.includes("projectedFunds"));
  assert.ok(DERIVED_FIELDS.item.includes("debtPriorPaid"));

  const strippedPeriod = stripDerivedForSync({
    id: "p_1",
    date: "2026-12-01",
    title: "Dic",
    projectedFunds: "1000",
    realFunds: "900",
    realFundsFromEarners: "800",
    earners: [{ id: "e_1" }],
    extraIncomes: [],
    items: [{ id: "i_1" }]
  }, "period");
  assert.equal("projectedFunds" in strippedPeriod, false);
  assert.equal("realFunds" in strippedPeriod, false);
  assert.equal("realFundsFromEarners" in strippedPeriod, false);
  assert.equal("earners" in strippedPeriod, false);
  assert.equal("items" in strippedPeriod, false);
  assert.equal(strippedPeriod.title, "Dic");

  const strippedItemNoPurchases = stripDerivedForSync({
    id: "i_1",
    name: "Luz",
    real: "55.00",
    debtPriorPaid: "10.00",
    debtRemaining: "40.00",
    purchases: []
  }, "item");
  assert.equal("debtPriorPaid" in strippedItemNoPurchases, false);
  assert.equal("debtRemaining" in strippedItemNoPurchases, false);
  assert.equal("purchases" in strippedItemNoPurchases, false);
  assert.equal(strippedItemNoPurchases.real, "55.00");

  const strippedItemWithPurchases = stripDerivedForSync({
    id: "i_2",
    name: "Super",
    real: "120.00",
    purchases: [{ id: "pu_1", amount: "120" }]
  }, "item");
  assert.equal("real" in strippedItemWithPurchases, false);

  const sampleState = defaultData();
  sampleState.pinnedMonthly = [{ id: "pm_1", pinId: "pm_1", name: "Agua", updatedAt: 10, updatedBy: "dev_a", deletedAt: null, schemaVersion: 1 }];
  sampleState.periods = [{
    id: "p_1",
    date: "2026-12-01",
    projectedFunds: "999",
    earners: [{ id: "e_1", name: "Ana" }],
    extraIncomes: [{ id: "ex_1", title: "Bono", amount: "50" }],
    items: [{
      id: "i_1",
      name: "Super",
      real: "80",
      debtPriorPaid: "0",
      purchases: [{ id: "pu_1", title: "Pan", amount: "80" }]
    }]
  }];
  sampleState.tombstones = [buildTombstone({ entityType: "purchase", id: "pu_old", periodId: "p_1", itemId: "i_1", updatedBy: "dev_a", deletedAt: 2000 })];

  const rows = flattenStateToEntities(sampleState, "b_42");
  const pks = rows.map((r) => r.pk);
  assert.equal(new Set(pks).size, rows.length);
  assert.ok(pks.includes("b_42:pinnedMonthly:pm_1"));
  assert.ok(pks.includes("b_42:period:p_1"));
  assert.ok(pks.includes("b_42:earner:e_1"));
  assert.ok(pks.includes("b_42:extra:ex_1"));
  assert.ok(pks.includes("b_42:item:i_1"));
  assert.ok(pks.includes("b_42:purchase:pu_1"));
  assert.ok(pks.includes("b_42:purchase:pu_old"));

  const tbRow = rows.find((r) => r.pk === "b_42:purchase:pu_old");
  assert.equal(tbRow.data, null);
  assert.equal(tbRow.deletedAt, 2000);
  const itemRow = rows.find((r) => r.pk === "b_42:item:i_1");
  assert.equal("real" in itemRow.data, false);
  assert.equal("debtPriorPaid" in itemRow.data, false);
});

test("Stage 0: storage-idb degrades gracefully in Node without IndexedDB", async () => {
  assert.equal(isIndexedDbAvailable(null), false);
  assert.equal(await openNoxDb(null), null);
  const ok = await mirrorStateToIndexedDb(defaultData(), { deviceId: "dev_node" });
  assert.equal(ok, false);
});

test("Stage 0: syncCrossPeriodDebtsAndSavings honors tombstones, tags isDerived, emits onReport, and sw.js precaches storage-idb.js", () => {
  const debtPeriods = [
    {
      id: "p_old",
      date: "2026-11-01",
      items: [{
        id: "d_src",
        pinId: "pin_card",
        debtId: "debt_card",
        cat: "debt",
        name: "Tarjeta",
        debtTotal: "500",
        budgeted: "100",
        real: "100",
        purchases: []
      }]
    },
    {
      id: "p_new",
      date: "2026-12-01",
      items: []
    }
  ];

  // Without tombstone: carried forward with isDerived: true and reported in addedIds
  let reportA = null;
  syncCrossPeriodDebtsAndSavings(debtPeriods, { onReport: (r) => { reportA = r; } });
  assert.equal(debtPeriods[1].items.length, 1);
  assert.equal(debtPeriods[1].items[0].isDerived, true);
  assert.equal(debtPeriods[1].items[0].updatedBy, "derived");
  assert.equal(reportA.addedIds.length, 1);
  assert.equal(reportA.addedIds[0], debtPeriods[1].items[0].id);

  // When user edits a derived item via touchEntity, isDerived is cleared
  touchEntity(debtPeriods[1].items[0], "dev_user", 123456);
  assert.equal("isDerived" in debtPeriods[1].items[0], false);
  assert.equal(debtPeriods[1].items[0].updatedBy, "dev_user");

  // With tombstone matching debtId/pinId for target period: must NOT resurrect
  const suppressedPeriods = [
    {
      id: "p_old",
      date: "2026-11-01",
      items: [{
        id: "d_src",
        pinId: "pin_card",
        debtId: "debt_card",
        cat: "debt",
        name: "Tarjeta",
        debtTotal: "500",
        budgeted: "100",
        real: "100",
        purchases: []
      }, {
        id: "s_src",
        pinId: "pin_sav",
        cat: "savings",
        name: "Emergencia",
        budgeted: "200",
        real: "200",
        savingsKind: "deposit",
        purchases: []
      }]
    },
    {
      id: "p_new",
      date: "2026-12-01",
      items: []
    }
  ];
  const tbDebt = buildTombstone({
    entityType: "item",
    id: "i_deleted_in_new",
    periodId: "p_new",
    pinId: "pin_card",
    debtId: "debt_card",
    updatedBy: "dev_user",
    deletedAt: 5000
  });
  const tbSav = buildTombstone({
    entityType: "item",
    id: "i_sav_deleted",
    periodId: "p_new",
    pinId: "pin_sav",
    updatedBy: "dev_user",
    deletedAt: 5000
  });
  let reportB = null;
  syncCrossPeriodDebtsAndSavings(suppressedPeriods, {
    tombstones: [tbDebt, tbSav],
    onReport: (r) => { reportB = r; }
  });
  assert.equal(suppressedPeriods[1].items.length, 0);
  assert.equal(reportB.addedIds.length, 0);

  // Service worker precaches storage-idb.js and keeps cache version unchanged
  const swCode = fs.readFileSync("./public/sw.js", "utf8");
  assert.ok(swCode.includes("storage-idb.js"));
  assert.ok(swCode.includes("noxbudget-v13-pwa-4"));
});

test("Stage 2: diffStatesToOutboxOps ignores derived churn, emits real upserts/deletes, and coalesceOutboxOps collapses duplicates", () => {
  assert.equal(
    stableSerialize({ b: 2, a: 1 }),
    stableSerialize({ a: 1, b: 2 })
  );

  const prev = defaultData();
  prev.periods = [{
    id: "p_1",
    date: "2026-12-01",
    title: "Dic",
    projectedFunds: "1000",
    earners: [],
    extraIncomes: [],
    items: [
      {
        id: "i_1",
        cat: "var",
        name: "Super",
        budgeted: "200",
        real: "50",
        updatedAt: 100,
        updatedBy: "dev_a",
        deletedAt: null,
        schemaVersion: 1,
        purchases: [{ id: "pu_1", title: "Pan", amount: "50", updatedAt: 100, updatedBy: "dev_a", deletedAt: null, schemaVersion: 1 }]
      },
      {
        id: "i_derived",
        cat: "debt",
        name: "AutoDebt",
        debtPriorPaid: "10",
        debtRemaining: "90",
        isDerived: true,
        updatedAt: 0,
        updatedBy: "derived",
        deletedAt: null,
        schemaVersion: 1,
        purchases: []
      }
    ],
    updatedAt: 100,
    updatedBy: "dev_a",
    deletedAt: null,
    schemaVersion: 1
  }];

  // Only derived fields changed -> zero ops
  const nextDerivedOnly = structuredClone(prev);
  nextDerivedOnly.periods[0].projectedFunds = "1500";
  nextDerivedOnly.periods[0].items[0].real = "999"; // stripped because purchases.length > 0
  nextDerivedOnly.periods[0].items[1].debtPriorPaid = "50";
  nextDerivedOnly.periods[0].items[1].debtRemaining = "50";
  assert.equal(
    diffStatesToOutboxOps(prev, nextDerivedOnly, { deviceId: "dev_a", nowTs: 200 }).length,
    0
  );

  // Auto-synthesized derived item pruned without tombstone -> zero phantom delete ops
  const nextPruned = structuredClone(prev);
  nextPruned.periods[0].items = nextPruned.periods[0].items.filter((i) => i.id !== "i_derived");
  assert.equal(
    diffStatesToOutboxOps(prev, nextPruned, { deviceId: "dev_a", nowTs: 200 }).length,
    0
  );

  // Real edit + user editing derived item + deleting purchase -> 3 ops (2 upserts + 1 delete)
  const nextReal = structuredClone(prev);
  nextReal.periods[0].items[0].name = "Supermercado";
  touchEntity(nextReal.periods[0].items[0], "dev_a", 300);
  nextReal.periods[0].items[1].budgeted = "75";
  touchEntity(nextReal.periods[0].items[1], "dev_a", 310);
  nextReal.periods[0].items[0].purchases = [];
  nextReal.tombstones = [
    buildTombstone({ entityType: "purchase", id: "pu_1", periodId: "p_1", itemId: "i_1", updatedBy: "dev_a", deletedAt: 320 })
  ];
  const ops = diffStatesToOutboxOps(prev, nextReal, { deviceId: "dev_a", nowTs: 350 });
  assert.equal(ops.length, 3);
  assert.equal(ops.filter((o) => o.op === "upsert").length, 2);
  assert.equal(ops.filter((o) => o.op === "delete" && o.entityId === "pu_1").length, 1);
  assert.equal(isDerivedEntityRow({ updatedBy: "derived", deletedAt: null, data: { name: "x" } }), true);

  // Coalescing collapses repeated edits & lets tombstone win on timestamp tie
  const { kept, replacedOpIds } = coalesceOutboxOps([
    { opId: "op1", budgetId: "default", entityType: "item", entityId: "i_1", op: "upsert", updatedAt: 100, updatedBy: "dev_a", deletedAt: null, createdAt: 100 },
    { opId: "op2", budgetId: "default", entityType: "item", entityId: "i_1", op: "upsert", updatedAt: 200, updatedBy: "dev_a", deletedAt: null, createdAt: 200 },
    { opId: "op3", budgetId: "default", entityType: "item", entityId: "i_1", op: "delete", updatedAt: 200, updatedBy: "dev_a", deletedAt: 200, createdAt: 205 }
  ]);
  assert.equal(kept.length, 1);
  assert.equal(kept[0].opId, "op3");
  assert.equal(kept[0].op, "delete");
  assert.deepEqual(replacedOpIds.sort(), ["op1", "op2"]);
});

test("Stage 2: mergeStates resolves two-device offline conflicts with LWW, tombstones, cascade protection, and purchase real recompute", () => {
  // Tie-break rules: higher timestamp wins; tie -> tombstone wins; tie both active -> higher updatedBy wins
  assert.equal(
    compareEntityVersions(
      { updatedAt: 200, updatedBy: "dev_a", deletedAt: null },
      { updatedAt: 100, updatedBy: "dev_z", deletedAt: null }
    ),
    1
  );
  assert.equal(
    compareEntityVersions(
      { updatedAt: 200, updatedBy: "dev_a", deletedAt: 200 },
      { updatedAt: 200, updatedBy: "dev_z", deletedAt: null }
    ),
    1
  );
  assert.equal(
    compareEntityVersions(
      { updatedAt: 200, updatedBy: "dev_b", deletedAt: null },
      { updatedAt: 200, updatedBy: "dev_a", deletedAt: null }
    ),
    1
  );

  // Device A edits item X, deletes item Z, deletes old period p_old
  const deviceA = defaultData();
  deviceA.lang = "es";
  deviceA.theme = "dark";
  deviceA.deviceId = "dev_a";
  deviceA.periods = [{
    id: "p_active",
    date: "2026-12-01",
    title: "Diciembre",
    earners: [],
    extraIncomes: [],
    items: [{
      id: "i_x",
      cat: "var",
      name: "Renta A (newer)",
      budgeted: "1050",
      real: "",
      updatedAt: 5000,
      updatedBy: "dev_a",
      deletedAt: null,
      schemaVersion: 1,
      purchases: [
        { id: "pu_1", title: "Pago 1", amount: "400", updatedAt: 5000, updatedBy: "dev_a", deletedAt: null, schemaVersion: 1 }
      ]
    }],
    updatedAt: 1000,
    updatedBy: "dev_a",
    deletedAt: null,
    schemaVersion: 1
  }];
  deviceA.tombstones = [
    buildTombstone({ entityType: "item", id: "i_z", periodId: "p_active", updatedBy: "dev_a", deletedAt: 5000 }),
    buildTombstone({ entityType: "period", id: "p_old", updatedBy: "dev_a", deletedAt: 5000 })
  ];

  // Device B has older edit on i_x, new item i_y, stale edit on deleted i_z, another purchase on i_x, and stale edit under deleted p_old
  const deviceB = defaultData();
  deviceB.lang = "en";
  deviceB.theme = "light";
  deviceB.deviceId = "dev_b";
  deviceB.periods = [
    {
      id: "p_active",
      date: "2026-12-01",
      title: "Diciembre",
      earners: [],
      extraIncomes: [],
      items: [
        {
          id: "i_x",
          cat: "var",
          name: "Renta B (older)",
          budgeted: "1000",
          real: "",
          updatedAt: 4000,
          updatedBy: "dev_b",
          deletedAt: null,
          schemaVersion: 1,
          purchases: [
            { id: "pu_2", title: "Pago 2", amount: "650", updatedAt: 4500, updatedBy: "dev_b", deletedAt: null, schemaVersion: 1 }
          ]
        },
        {
          id: "i_y",
          cat: "fixed",
          name: "Internet",
          budgeted: "60",
          real: "60",
          updatedAt: 4500,
          updatedBy: "dev_b",
          deletedAt: null,
          schemaVersion: 1,
          purchases: []
        },
        {
          id: "i_z",
          cat: "var",
          name: "Stale deleted item",
          budgeted: "10",
          real: "",
          updatedAt: 3000,
          updatedBy: "dev_b",
          deletedAt: null,
          schemaVersion: 1,
          purchases: []
        }
      ],
      updatedAt: 1000,
      updatedBy: "dev_b",
      deletedAt: null,
      schemaVersion: 1
    },
    {
      id: "p_old",
      date: "2026-10-01",
      title: "Octubre",
      earners: [],
      extraIncomes: [],
      items: [{
        id: "i_old_orphan",
        cat: "var",
        name: "Orphan",
        budgeted: "20",
        real: "",
        updatedAt: 4000,
        updatedBy: "dev_b",
        deletedAt: null,
        schemaVersion: 1,
        purchases: []
      }],
      updatedAt: 1000,
      updatedBy: "dev_b",
      deletedAt: null,
      schemaVersion: 1
    }
  ];

  // Include a pending local outbox op updating i_y budgeted to 65 at t=6000
  const pendingOutboxOps = [{
    opId: "op_pending_1",
    budgetId: "default",
    entityType: "item",
    entityId: "i_y",
    periodId: "p_active",
    itemId: "",
    op: "upsert",
    updatedAt: 6000,
    updatedBy: "dev_a",
    deletedAt: null,
    schemaVersion: 1,
    payload: { id: "i_y", cat: "fixed", name: "Internet", budgeted: "65", real: "60" },
    status: "pending",
    createdAt: 6000
  }];

  const { mergedState, stats } = mergeStates(deviceA, deviceB, { pendingOutboxOps });
  // Keeps local device UI preferences
  assert.equal(mergedState.lang, "es");
  assert.equal(mergedState.theme, "dark");
  assert.equal(mergedState.deviceId, "dev_a");
  // Deleted period stays deleted & suppresses orphan child
  assert.equal(mergedState.periods.length, 1);
  assert.equal(mergedState.periods[0].id, "p_active");
  assert.ok(stats.cascadeSuppressed >= 1);
  // Active items: i_x (deviceA won) and i_y (pending local outbox won); i_z deleted
  const items = mergedState.periods[0].items;
  assert.deepEqual(items.map((i) => i.id).sort(), ["i_x", "i_y"]);
  const ix = items.find((i) => i.id === "i_x");
  assert.equal(ix.name, "Renta A (newer)");
  assert.equal(ix.purchases.length, 2); // BOTH offline purchases consolidated automatically!
  assert.equal(ix.real, "1050.00"); // Recomputed cleanly from consolidated purchases
  const iy = items.find((i) => i.id === "i_y");
  assert.equal(iy.budgeted, "65");
  assert.ok(stats.tombstonesWon >= 1);

  // Reconstruction directly checks no orphan leakage
  const rec = reconstructStateFromEntityRows(
    [{ pk: "default:item:orphan", budgetId: "default", entityType: "item", id: "orphan", periodId: "missing", updatedAt: 1, updatedBy: "dev_a", deletedAt: null, schemaVersion: 1, data: { name: "x" } }],
    defaultData()
  );
  assert.equal(rec.periods.length, 0);

  // mergeEntityRows direct check
  const { mergedRows } = mergeEntityRows([], []);
  assert.equal(mergedRows.length, 0);
});

test("Stage 2: storage-idb outbox helpers degrade gracefully in Node and sw.js precaches sync-engine.js", async () => {
  const enq = await idbEnqueueOutboxOps([{ opId: "op_1", entityType: "item", entityId: "i_1", op: "upsert" }]);
  assert.equal(enq.ok, false);
  assert.equal(await idbAckOutboxOps(["op_1"]), false);
  assert.equal(await idbClearSyncedOutbox("default"), false);
  assert.equal(await idbGetOutboxCount("default"), 0);

  const swCode = fs.readFileSync("./public/sw.js", "utf8");
  assert.ok(swCode.includes("sync-engine.js"));
  assert.ok(swCode.includes("noxbudget-v13-pwa-4"));
});

function createFakeIdb() {
  const stores = {
    meta: new Map(),
    snapshots: new Map(),
    entities: new Map(),
    outbox: new Map()
  };
  const makeReq = (fn) => {
    const req = { result: undefined, error: null, onsuccess: null, onerror: null };
    queueMicrotask(() => {
      try {
        req.result = fn();
        if (typeof req.onsuccess === "function") req.onsuccess();
      } catch (e) {
        req.error = e;
        if (typeof req.onerror === "function") req.onerror();
      }
    });
    return req;
  };
  return {
    _stores: stores,
    transaction(names) {
      const storeList = Array.isArray(names) ? names : [names];
      const tx = { oncomplete: null, onerror: null, onabort: null };
      let pending = 0;
      let finishScheduled = false;
      const scheduleFinish = () => {
        if (finishScheduled || pending > 0) return;
        finishScheduled = true;
        queueMicrotask(() => {
          if (pending > 0) {
            finishScheduled = false;
            return;
          }
          if (typeof tx.oncomplete === "function") tx.oncomplete();
        });
      };
      const wrapReq = (fn) => {
        pending++;
        const req = { result: undefined, error: null, onsuccess: null, onerror: null };
        queueMicrotask(() => {
          try {
            req.result = fn();
            if (typeof req.onsuccess === "function") req.onsuccess();
          } catch (e) {
            req.error = e;
            if (typeof req.onerror === "function") req.onerror();
          } finally {
            pending--;
            scheduleFinish();
          }
        });
        return req;
      };
      return {
        get oncomplete() { return tx.oncomplete; },
        set oncomplete(v) { tx.oncomplete = v; scheduleFinish(); },
        get onerror() { return tx.onerror; },
        set onerror(v) { tx.onerror = v; },
        get onabort() { return tx.onabort; },
        set onabort(v) { tx.onabort = v; },
        objectStore(storeName) {
          const name = storeName || storeList[0];
          const map = stores[name];
          const keyField = name === "meta" ? "key" : (name === "outbox" ? "opId" : (name === "snapshots" ? "budgetId" : "pk"));
          return {
            get: (k) => wrapReq(() => map.get(k)),
            put: (v) => wrapReq(() => { map.set(v[keyField], structuredClone(v)); return v[keyField]; }),
            delete: (k) => wrapReq(() => { map.delete(k); }),
            index: (idxName) => ({
              getAll: (val) => wrapReq(() => Array.from(map.values()).filter((r) => idxName === "by_budget" ? r.budgetId === val : true))
            })
          };
        }
      };
    }
  };
}

function makeFakeJwt(role) {
  const b64 = (obj) => Buffer.from(JSON.stringify(obj)).toString("base64url");
  return `${b64({ alg: "HS256", typ: "JWT" })}.${b64({ role })}.sig`;
}

test("Stage 3: readSupabaseConfig rejects missing env, insecure http, and service_role; resolveSyncStatus covers all states", () => {
  assert.equal(readSupabaseConfig({}).configured, false);
  assert.equal(readSupabaseConfig({ VITE_SUPABASE_URL: "http://evil.example.com", VITE_SUPABASE_ANON_KEY: makeFakeJwt("anon") }).reason, "invalid_url");
  assert.equal(readSupabaseConfig({ VITE_SUPABASE_URL: "https://abc.supabase.co", VITE_SUPABASE_ANON_KEY: makeFakeJwt("service_role") }).reason, "forbidden_service_role");

  const valid = readSupabaseConfig({ VITE_SUPABASE_URL: "https://abc.supabase.co/", VITE_SUPABASE_ANON_KEY: makeFakeJwt("anon") });
  assert.equal(valid.configured, true);
  assert.equal(valid.url, "https://abc.supabase.co");

  assert.equal(resolveSyncStatus({ configured: false, signedIn: false, lang: "es" }).mode, "local_only");
  assert.equal(resolveSyncStatus({ configured: true, signedIn: true, online: true, pendingCount: 0, lang: "es" }).mode, "synced");
  assert.equal(resolveSyncStatus({ configured: true, signedIn: true, online: true, pendingCount: 3, lang: "en" }).label, "3 pending change(s)");
  assert.equal(resolveSyncStatus({ configured: true, signedIn: true, online: false, pendingCount: 2, lang: "es" }).mode, "offline");
  assert.equal(resolveSyncStatus({ configured: true, signedIn: true, online: true, syncing: true, lang: "es" }).mode, "syncing");
  assert.equal(resolveSyncStatus({ configured: true, signedIn: true, online: true, lastError: "boom", lang: "es" }).mode, "error");

  // Round-trip mapping preserves tombstones cleanly
  const delRow = opToRemoteRow({ opId: "op1", budgetId: "default", entityType: "item", entityId: "i_1", op: "delete", deletedAt: 5000, updatedBy: "dev_a", schemaVersion: 1 }, "u_1");
  assert.equal(delRow.payload, null);
  assert.equal(delRow.deleted_at, 5000);
  const backRow = remoteRowToEntityRow({ ...delRow, id: "srv_1", server_updated_at: "2026-12-27T00:00:00Z" });
  assert.equal(backRow.data, null);
  assert.equal(backRow.deletedAt, 5000);
  assert.equal(backRow.serverUpdatedAt, "2026-12-27T00:00:00Z");
});

test("Stage 3: sync-adapter handles auth, first-link choices, incremental cursor push-pull-merge, offline error safety, and Stage 3.5 counter hook", async () => {
  const fakeDb = createFakeIdb();
  const env = { VITE_SUPABASE_URL: "https://demo.supabase.co", VITE_SUPABASE_ANON_KEY: makeFakeJwt("anon") };
  const serverRows = new Map();
  let serverClock = 1;
  const calls = [];
  let failNextPush = false;
  let hookCalls = [];

  const nextIso = () => `2026-12-27T10:00:${String(serverClock++).padStart(2, "0")}.000Z`;
  const fakeFetch = async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method || "GET", body: init.body || null });
    const u = String(url);
    if (u.includes("/auth/v1/token?grant_type=password")) {
      return new Response(JSON.stringify({
        access_token: makeFakeJwt("authenticated"),
        refresh_token: "rt_1",
        expires_in: 3600,
        user: { id: "user_1", email: "user@example.com" }
      }), { status: 200 });
    }
    if (u.includes("/auth/v1/otp")) {
      return new Response(JSON.stringify({}), { status: 200 });
    }
    if (u.includes("/auth/v1/logout")) {
      return new Response("", { status: 204 });
    }
    if (u.includes("/rest/v1/nox_entities") && (init.method || "GET") === "POST") {
      if (failNextPush) return new Response(JSON.stringify({ message: "Network down" }), { status: 503 });
      const rows = JSON.parse(init.body || "[]");
      rows.forEach((r) => {
        const key = `${r.user_id}:${r.budget_id}:${r.entity_type}:${r.entity_id}`;
        const existing = serverRows.get(key);
        serverRows.set(key, {
          ...r,
          id: existing ? existing.id : `srv_${serverRows.size + 1}`,
          server_updated_at: nextIso()
        });
      });
      return new Response("", { status: 201 });
    }
    if (u.includes("/rest/v1/nox_entities") && (init.method || "GET") === "GET") {
      let rows = Array.from(serverRows.values()).sort((a, b) => a.server_updated_at.localeCompare(b.server_updated_at));
      const mGt = u.match(/server_updated_at\.gt\.([^,&)]+)/);
      if (mGt) {
        const cutoff = decodeURIComponent(mGt[1]);
        rows = rows.filter((r) => r.server_updated_at > cutoff);
      }
      return new Response(JSON.stringify(rows), { status: 200 });
    }
    return new Response("{}", { status: 404 });
  };

  const adapter = createSyncAdapter({
    env,
    fetchImpl: fakeFetch,
    dbOverride: fakeDb,
    onPostMerge: (payload) => { hookCalls.push(payload); }
  });

  // Sign in & OTP smoke check
  const signInRes = await adapter.signInWithPassword("user@example.com", "secret123");
  assert.equal(signInRes.ok, true);
  assert.equal(adapter.isSignedIn(), true);
  assert.equal((await adapter.sendMagicLinkOrOtp("user@example.com")).ok, true);

  // Empty cloud -> inspect reports false -> upload_local
  const localState = defaultData();
  localState.deviceId = "dev_a";
  localState.periods = [{
    id: "p_1", date: "2026-12-01", title: "Dic", earners: [], extraIncomes: [],
    items: [{ id: "i_1", cat: "var", name: "Super", budgeted: "100", real: "50", purchases: [], updatedAt: 1000, updatedBy: "dev_a", deletedAt: null, schemaVersion: 1 }],
    updatedAt: 1000, updatedBy: "dev_a", deletedAt: null, schemaVersion: 1
  }];

  assert.equal((await adapter.inspectRemoteBudgetState()).hasRemoteData, false);
  const linkRes = await adapter.executeInitialLink("upload_local", { localState });
  assert.equal(linkRes.ok, true);
  assert.equal(serverRows.size, 2); // period + item
  assert.ok(hookCalls.length >= 1);
  assert.equal(hookCalls[0].threshold, SYNC_AUTO_SNAPSHOT_THRESHOLD);
  assert.equal(hookCalls[0].maxSnapshots, SYNC_AUTO_SNAPSHOT_MAX_KEEP);

  // Simulate a second device adding an item on the server
  serverRows.set("user_1:default:item:i_remote", {
    id: "srv_remote",
    user_id: "user_1",
    budget_id: "default",
    entity_type: "item",
    entity_id: "i_remote",
    period_id: "p_1",
    item_id: "",
    pin_id: "",
    debt_id: "",
    payload: { id: "i_remote", cat: "fixed", name: "Internet", budgeted: "60", real: "60" },
    updated_at: 2000,
    updated_by: "dev_b",
    deleted_at: null,
    schema_version: 1,
    server_updated_at: nextIso()
  });

  // Queue a local edit in fakeDb outbox
  fakeDb._stores.outbox.set("op_local_1", {
    opId: "op_local_1",
    budgetId: "default",
    entityType: "item",
    entityId: "i_1",
    periodId: "p_1",
    itemId: "",
    op: "upsert",
    updatedAt: 2500,
    updatedBy: "dev_a",
    deletedAt: null,
    schemaVersion: 1,
    payload: { id: "i_1", cat: "var", name: "Super Editado", budgeted: "120", real: "50" },
    status: "pending",
    createdAt: 2500
  });

  // Failed push leaves outbox intact without throwing
  failNextPush = true;
  const failRes = await adapter.syncNow({ localState });
  assert.equal(failRes.ok, false);
  assert.equal(fakeDb._stores.outbox.size, 1);

  // Retry succeeds: pushes op_local_1, pulls ONLY after lastPulledCursor, merges i_remote, acks outbox, increments Stage 3.5 counter
  failNextPush = false;
  const syncRes = await adapter.syncNow({ localState });
  assert.equal(syncRes.ok, true);
  assert.equal(syncRes.pushed, 1);
  assert.equal(syncRes.changed, true);
  assert.equal(fakeDb._stores.outbox.size, 0); // cleared after ack
  const itemIds = syncRes.nextState.periods[0].items.map((i) => i.id).sort();
  assert.deepEqual(itemIds, ["i_1", "i_remote"]);
  const pullWithCursor = calls.some((c) => c.method === "GET" && c.url.includes("server_updated_at.gt."));
  assert.equal(pullWithCursor, true);
  assert.ok((await adapter.getAutoSnapshotCounter()) >= 2);
  await adapter.resetAutoSnapshotCounter();
  assert.equal(await adapter.getAutoSnapshotCounter(), 0);

  // Sign out clears session cleanly
  await adapter.signOut();
  assert.equal(adapter.isSignedIn(), false);
});

test("Stage 3: supabase/schema.sql enforces strict RLS + LWW trigger, sw.js precaches sync-adapter.js, and client has no service_role", () => {
  const sql = fs.readFileSync("./supabase/schema.sql", "utf8");
  assert.ok(sql.includes("enable row level security"));
  assert.ok(sql.includes("force row level security"));
  assert.ok(sql.includes("auth.uid() = user_id"));
  assert.ok(sql.includes("server_updated_at"));
  assert.ok(sql.includes("deleted_at"));
  assert.ok(sql.includes("nox_entities_lww_before_update"));

  const adapterSrc = fs.readFileSync("./sync-adapter.js", "utf8");
  assert.ok(adapterSrc.includes("VITE_SUPABASE_URL"));
  assert.ok(adapterSrc.includes("VITE_SUPABASE_ANON_KEY"));
  assert.equal(/supabase\.co/.test(adapterSrc), false); // never hardcoded project URL

  const swCode = fs.readFileSync("./public/sw.js", "utf8");
  assert.ok(swCode.includes("sync-adapter.js"));
  assert.ok(swCode.includes("noxbudget-v13-pwa-4"));
});

test("Stage 3.5: rolling local auto-snapshots trigger every 10 real changes, keep newest 10, isolate live mirror, and restore accurately", async () => {
  const fakeDb = createFakeIdb();
  assert.equal(AUTO_SNAPSHOT_THRESHOLD, 10);
  assert.equal(AUTO_SNAPSHOT_MAX_KEEP, 10);
  assert.equal(IDB_VERSION, 1);

  const liveState = defaultData();
  liveState.periods = [{
    id: "p_live",
    date: "2026-12-01",
    title: "Live",
    earners: [],
    extraIncomes: [],
    items: [{ id: "i_live", name: "Renta", cat: "fixed", budgeted: "1000", real: "1000", purchases: [] }]
  }];
  assert.equal(await idbSaveSnapshot(liveState, "default", fakeDb), true);

  // Zero changes should never increment or take a snapshot
  const zeroRes = await idbRecordAutoSnapshotProgress(0, liveState, { dbOverride: fakeDb });
  assert.equal(zeroRes.snapshotTaken, false);
  assert.equal(zeroRes.count, 0);

  // 9 real changes: still below threshold
  const r1 = await idbRecordAutoSnapshotProgress(6, liveState, { dbOverride: fakeDb });
  assert.equal(r1.snapshotTaken, false);
  assert.equal(r1.count, 6);
  const r2 = await idbRecordAutoSnapshotProgress(3, liveState, { dbOverride: fakeDb });
  assert.equal(r2.snapshotTaken, false);
  assert.equal(r2.count, 9);
  assert.equal((await idbListAutoSnapshots("default", fakeDb)).length, 0);

  // 10th real change triggers snapshot #1 and resets counter to 0
  const snap1State = structuredClone(liveState);
  snap1State.periods[0].items[0].name = "Renta v1";
  const r3 = await idbRecordAutoSnapshotProgress(1, snap1State, { dbOverride: fakeDb });
  assert.equal(r3.snapshotTaken, true);
  assert.equal(r3.count, 0);
  assert.equal(await idbGetAutoSnapshotCounter("default", fakeDb), 0);
  assert.equal(r3.entry.changeCount, 10);
  assert.equal(r3.entry.periodCount, 1);
  assert.equal(r3.entry.itemCount, 1);

  // Create 11 more snapshots (12 total) -> only newest 10 kept, oldest 2 evicted from BOTH index and snapshots store
  const baseTs = Date.now() + 10000;
  for (let i = 2; i <= 12; i++) {
    const s = structuredClone(liveState);
    s.periods[0].items[0].name = `Renta v${i}`;
    const res = await idbCreateAutoSnapshot(s, {
      budgetId: "default",
      reason: i === 12 ? "manual" : "auto_local",
      changeCount: 10,
      savedAt: baseTs + i * 1000,
      dbOverride: fakeDb
    });
    assert.equal(res.ok, true);
  }

  const listed = await idbListAutoSnapshots("default", fakeDb);
  assert.equal(listed.length, 10);
  assert.equal(listed[0].reason, "manual");
  // Live mirror row + 10 rolling auto snapshots = 11 total keys in snapshots store
  assert.equal(fakeDb._stores.snapshots.size, 11);

  // Live mirror must remain untouched
  const stillLive = await idbLoadSnapshot("default", fakeDb);
  assert.equal(stillLive.periods[0].items[0].name, "Renta");

  // Oldest auto-snapshot (#1) was evicted and cannot be loaded
  assert.equal(await idbLoadAutoSnapshot(r3.entry.id, fakeDb), null);

  // Newest snapshot loads accurately
  const newestLoaded = await idbLoadAutoSnapshot(listed[0].id, fakeDb);
  assert.equal(newestLoaded.periods[0].items[0].name, "Renta v12");

  // Deleting one snapshot removes it from both index and snapshots store
  assert.equal(await idbDeleteAutoSnapshot(listed[0].id, "default", fakeDb), true);
  assert.equal((await idbListAutoSnapshots("default", fakeDb)).length, 9);
  assert.equal(fakeDb._stores.snapshots.size, 10);
});

test("Stage 3.5: sync-adapter reports remoteApplied separately and app.js keeps safe snapshot rendering + no cache/storage key changes", () => {
  const adapterSrc = fs.readFileSync("./sync-adapter.js", "utf8");
  assert.ok(adapterSrc.includes("remoteApplied"));

  const configSrc = fs.readFileSync("./config.js", "utf8");
  assert.ok(configSrc.includes('STORAGE_KEY = "noxflow_v7_state"'));

  const appSrc = fs.readFileSync("./app.js", "utf8");
  assert.ok(appSrc.includes("idbRecordAutoSnapshotProgress"));
  assert.ok(appSrc.includes("before_cloud_replace"));
  assert.ok(appSrc.includes("before_restore"));
  assert.equal(/syncSnapshotsList[\s\S]{0,200}innerHTML/.test(appSrc), false);

  const htmlSrc = fs.readFileSync("./index.html", "utf8");
  assert.ok(htmlSrc.includes("syncSnapshotsPanel"));
  assert.ok(htmlSrc.includes("syncSnapshotsList"));
  assert.ok(htmlSrc.includes("btnSyncSnapCreate"));
});

test("UX: add-item scrolls and focuses new expense card; add-purchase uses local today date, auto-expands, and scrolls/focuses new row", () => {
  const appSrc = fs.readFileSync("./app.js", "utf8");

  // add-item passes focusAndScroll = true
  const addItemMatch = appSrc.match(/act === "add-item"[\s\S]{0,120}/);
  assert.ok(addItemMatch);
  assert.ok(addItemMatch[0].includes("addExpenseItemToCategory(btn.getAttribute(\"data-cat\"), true)"));

  // add-purchase creates new purchase using getLocalTodayISO() (never p.date or toISOString)
  const addPurStart = appSrc.indexOf('act === "add-purchase"');
  assert.ok(addPurStart > 0);
  const addPurBlock = appSrc.slice(addPurStart, addPurStart + 2600);
  assert.ok(addPurBlock.includes("const newPurchaseId = genEntityId(\"pu\");"));
  assert.ok(addPurBlock.includes("date: getLocalTodayISO(),"));
  assert.equal(addPurBlock.includes("toISOString"), false);
  assert.ok(addPurBlock.includes("targetIt.purchasesOpen = true;"));
  assert.ok(addPurBlock.includes("scrollIntoView"));
  assert.ok(addPurBlock.includes('block: "center"'));
  assert.ok(addPurBlock.includes("noteInp.focus({ preventScroll: true })"));
});

test("UX: guided tour closes sidebar without reopening, auto-runs once via noxbudget_tour_seen, and cloud coachmark waits for tour and skips signed-in users", () => {
  const appSrc = fs.readFileSync("./app.js", "utf8");
  const htmlSrc = fs.readFileSync("./index.html", "utf8");

  assert.ok(appSrc.includes('const TOUR_SEEN_KEY = "noxbudget_tour_seen";'));
  assert.ok(appSrc.includes('const CLOUD_HINT_DISMISSED_KEY = "noxbudget_cloud_hint_dismissed";'));
  assert.ok(appSrc.includes("markTourSeen()"));
  assert.ok(appSrc.includes("hideCloudCoachmark()"));
  assert.ok(appSrc.includes("scheduleCloudCoachmark("));

  // startTour closes sidebar and hides coachmark
  const startTourStart = appSrc.indexOf("function startTour()");
  const startTourBlock = appSrc.slice(startTourStart, startTourStart + 420);
  assert.ok(startTourBlock.includes("closeSidebar();"));
  assert.ok(startTourBlock.includes("closeMobileSidebar();"));
  assert.ok(startTourBlock.includes("hideCloudCoachmark();"));

  // prepareTourStepState must not reopen the sidebar during the tour
  const prepStart = appSrc.indexOf("function prepareTourStepState(");
  const prepBlock = appSrc.slice(prepStart, prepStart + 1000);
  assert.equal(prepBlock.includes('applySidebarAction("toggle-sidebar")'), false);

  // endTour marks seen and schedules cloud coachmark after tour ends
  const endTourStart = appSrc.indexOf("function endTour()");
  const endTourBlock = appSrc.slice(endTourStart, endTourStart + 900);
  assert.ok(endTourBlock.includes("markTourSeen();"));
  assert.ok(endTourBlock.includes("scheduleCloudCoachmark("));

  // maybeShowCloudCoachmark guards against tourActive, signed-in, dismissed, and unauthenticated boot race
  const maybeStart = appSrc.indexOf("function maybeShowCloudCoachmark()");
  const maybeBlock = appSrc.slice(maybeStart, maybeStart + 450);
  assert.ok(maybeBlock.includes("!cloudAuthChecked"));
  assert.ok(maybeBlock.includes("tourActive"));
  assert.ok(maybeBlock.includes("isCloudHintDismissed()"));
  assert.ok(maybeBlock.includes("syncAdapter.isSignedIn()"));

  // HTML coachmark markup present with arrow and Got it / dismiss button
  assert.ok(htmlSrc.includes('id="cloudCoachmark"'));
  assert.ok(htmlSrc.includes('id="cloudCoachArrow"'));
  assert.ok(htmlSrc.includes('data-action="dismiss-cloud-hint"'));
});

test("UX: Crear Nuevo Corte modal has generic placeholder (no Aubergine), aligned payFreq options, unified dropdowns, and optional earner structure cloning", () => {
  // No previous cut -> hides suggested, defaults to today in local YYYY-MM-DD, empty title
  const emptyDef = resolveNewPeriodDefaults({ prevPeriod: null, lastPayFreq: "24", todayIso: "2026-12-30" });
  assert.equal(emptyDef.hasPrev, false);
  assert.equal(emptyDef.title, "");
  assert.equal(emptyDef.freq, "24");
  assert.equal(emptyDef.todayDate, "2026-12-30");
  assert.equal(emptyDef.suggestedDate, "");
  assert.equal(emptyDef.defaultDateMode, "today");

  // Previous cut -> NEVER prefills previous cut title ("Aubergine"), inherits freq including "1" (Annual / One-time)
  const wk = resolveNewPeriodDefaults({ prevPeriod: { title: "Aubergine", date: "2026-12-15", payFreq: "52", earners: [] }, todayIso: "2026-12-30" });
  assert.equal(wk.hasPrev, true);
  assert.equal(wk.title, "");
  assert.equal(wk.freq, "52");
  assert.equal(wk.suggestedDate, "2026-12-22");
  assert.equal(wk.defaultDateMode, "suggested");

  const bi = resolveNewPeriodDefaults({ prevPeriod: { title: "Aubergine", date: "2026-12-15", payFreq: "26", earners: [] }, todayIso: "2026-12-30" });
  assert.equal(bi.title, "");
  assert.equal(bi.freq, "26");
  assert.equal(bi.suggestedDate, "2026-12-29");

  const sm = resolveNewPeriodDefaults({ prevPeriod: { title: "Quincena", date: "2026-12-15", payFreq: "24", earners: [] }, todayIso: "2026-12-30" });
  assert.equal(sm.freq, "24");
  assert.equal(sm.suggestedDate, "2026-12-30");

  const mo = resolveNewPeriodDefaults({ prevPeriod: { title: "Mensual", date: "2026-12-15", payFreq: "12", earners: [] }, todayIso: "2026-12-30" });
  assert.equal(mo.freq, "12");
  assert.equal(mo.suggestedDate, "2027-01-15");

  const yr = resolveNewPeriodDefaults({ prevPeriod: { title: "Bono Anual", date: "2026-12-15", payFreq: "1", earners: [] }, todayIso: "2026-12-30" });
  assert.equal(yr.freq, "1");
  assert.equal(yr.suggestedDate, "2027-12-15");

  // Fallback when prevPeriod has invalid freq -> uses "26"
  const badFreq = resolveNewPeriodDefaults({ prevPeriod: { title: "Corte", date: "2026-12-10", payFreq: "99", earners: [] }, lastPayFreq: "99", todayIso: "2026-12-30" });
  assert.equal(badFreq.freq, "26");
  assert.equal(badFreq.suggestedDate, "2026-12-24");

  // Exact same 5 frequency options for Cut Frequency and Person Pay Frequency
  assert.deepEqual(getPayFreqOptions(false).map((o) => o.value), ["52", "26", "24", "12", "1"]);
  assert.deepEqual(getPayFreqOptions(true).map((o) => o.value), ["52", "26", "24", "12", "1"]);
  assert.equal(getPayFreqOptions(false)[0].label, "Semanal (52 — cada semana)");
  assert.equal(getPayFreqOptions(false)[1].label, "Bisemanal (26 — cada 2 semanas)");
  assert.equal(getPayFreqOptions(false)[2].label, "Quincenal (24 — 2 veces al mes)");
  assert.equal(getPayFreqOptions(false)[3].label, "Mensual (12 — 1 vez al mes)");
  assert.equal(getPayFreqOptions(false)[4].label, "Anual / Pago Único (1)");

  // Cloning earners copies structure & W-4 settings, clears rate/hours/tips, sets realIncome = "0.00", skips deleted
  const cloned = cloneEarnersStructureForNewPeriod([
    {
      id: "e_old",
      name: "Keith",
      active: true,
      payType: "hourly",
      rate: "28.50",
      hours1: "40",
      hours2: "38:30",
      bonusMode: "unit",
      tips: "120",
      bonusUnitAmount: "150",
      bonusUnits: "2",
      realIncome: "1850.00",
      overtime: true,
      payFreq: "26",
      w4: "single",
      step2: true,
      residency: "resident",
      state: "CA",
      preTax: "100",
      step3: "500",
      step4c: "25",
      veFormal: false,
      customDedPct: "10",
      w4Open: true
    },
    { id: "e_del", name: "Borrado", deletedAt: 123456 }
  ], { actor: "dev_t", nowTs: 99999 });

  assert.equal(cloned.length, 1);
  assert.notEqual(cloned[0].id, "e_old");
  assert.equal(cloned[0].name, "Keith");
  assert.equal(cloned[0].active, true);
  assert.equal(cloned[0].payType, "hourly");
  assert.equal(cloned[0].payFreq, "26");
  assert.equal(cloned[0].bonusMode, "unit");
  assert.equal(cloned[0].overtime, true);
  assert.equal(cloned[0].w4, "single");
  assert.equal(cloned[0].step2, true);
  assert.equal(cloned[0].residency, "resident");
  assert.equal(cloned[0].state, "CA");
  assert.equal(cloned[0].preTax, "100");
  assert.equal(cloned[0].step3, "500");
  assert.equal(cloned[0].step4c, "25");
  assert.equal(cloned[0].customDedPct, "10");
  assert.equal(cloned[0].w4Open, false);
  // Cleared pay figures & realIncome reset to "0.00"
  assert.equal(cloned[0].rate, "");
  assert.equal(cloned[0].hours1, "");
  assert.equal(cloned[0].hours2, "");
  assert.equal(cloned[0].tips, "");
  assert.equal(cloned[0].bonusUnitAmount, "");
  assert.equal(cloned[0].bonusUnits, "");
  assert.equal(cloned[0].realIncome, "0.00");

  // calcEarner on cloned structure yields strictly finite zeros (no NaN)
  const calcRes = calcEarner(cloned[0], { payFreq: "26" }, "US");
  Object.values(calcRes).forEach((v) => assert.ok(Number.isFinite(v)));
  assert.equal(calcRes.net, 0);

  // Markup invariants in index.html (no Aubergine, aligned options, inherit checkbox, unified dropdown popover)
  const htmlSrc = fs.readFileSync("./index.html", "utf8");
  assert.ok(htmlSrc.includes('id="newPeriodModal"'));
  assert.ok(htmlSrc.includes('id="newPerTitleInp"'));
  assert.equal(htmlSrc.toLowerCase().includes("aubergine"), false);
  assert.ok(htmlSrc.includes('id="newPerFreqSel"'));
  assert.ok(htmlSrc.includes("Semanal (52 — cada semana)"));
  assert.ok(htmlSrc.includes("Anual / Pago Único (1)"));
  assert.ok(htmlSrc.includes('id="newPerInheritWrap"'));
  assert.ok(htmlSrc.includes('id="newPerInheritChk"'));
  assert.ok(htmlSrc.includes('id="newPerOptSuggestedWrap"'));
  assert.ok(htmlSrc.includes('id="newPerModeSuggested"'));
  assert.ok(htmlSrc.includes('id="newPerModeToday"'));
  assert.ok(htmlSrc.includes('id="newPerModeManual"'));
  assert.ok(htmlSrc.includes('id="newPerDateManualInp"'));
  assert.ok(htmlSrc.includes('id="newPerTypePersonal"'));
  assert.ok(htmlSrc.includes('id="newPerTypeShared" disabled'));
  assert.ok(htmlSrc.includes("Próximamente"));
  assert.ok(htmlSrc.includes('data-action="confirm-new-period"'));
  assert.ok(htmlSrc.includes('id="nbSelectMenu"'));

  // Unified dropdown styles in styles.css
  const cssSrc = fs.readFileSync("./styles.css", "utf8");
  assert.ok(cssSrc.includes(".nb-select-btn"));
  assert.ok(cssSrc.includes(".nb-select-menu"));
  assert.ok(cssSrc.includes(".nb-select-option"));
  assert.ok(cssSrc.includes(".new-per-inherit-wrap"));

  // Code invariants in app.js: no Aubergine in openNewPeriodModal, no toISOString, inherits structure cleanly
  const appSrc = fs.readFileSync("./app.js", "utf8");
  const openStart = appSrc.indexOf("function openNewPeriodModal()");
  const openBlock = appSrc.slice(openStart, openStart + 4200);
  assert.equal(openBlock.toLowerCase().includes("aubergine"), false);
  assert.ok(openBlock.includes('titleInp.value = "";'));
  assert.ok(openBlock.includes("getPayFreqOptions(isEn)"));
  assert.ok(openBlock.includes("refreshAllNoxSelects(modal)"));
  assert.equal(openBlock.includes("toISOString"), false);

  const confirmStart = appSrc.indexOf('act === "confirm-new-period"');
  const confirmBlock = appSrc.slice(confirmStart, confirmStart + 3600);
  assert.ok(confirmBlock.includes("getLocalTodayISO()"));
  assert.ok(confirmBlock.includes("cloneEarnersStructureForNewPeriod("));
  assert.ok(confirmBlock.includes("evaluateMonthlyPinDue("));
  assert.ok(confirmBlock.includes("np.payFreq = chosenFreq;"));
  assert.equal(confirmBlock.includes("toISOString"), false);

  // Standing invariants preserved
  const configSrc = fs.readFileSync("./config.js", "utf8");
  const swSrc = fs.readFileSync("./public/sw.js", "utf8");
  assert.ok(configSrc.includes('STORAGE_KEY = "noxflow_v7_state"'));
  assert.ok(swSrc.includes("noxbudget-v13-pwa-4"));
});

