/**
 * NoxBudget (NoxFlow-app)
 * Author / Architect: Keith Alejandro Gallardo Iturbe
 * Development Assistance: Gemini / Google AI Studio
 * License: See LICENSE
 */

import { US_STATES, effectiveCountry, getLocalTodayISO, num, parseHours } from "./config.js";
import { SYNC_SCHEMA_VERSION, createSyncMeta, isActiveEntity } from "./sync-schema.js";

/**
 * Computes deposits, withdrawals, and net flow for a savings item.
 */
export function getSavingsItemFlow(it) {
  if (!it) return { deposits: 0, withdrawals: 0, net: 0 };
  if (Array.isArray(it.purchases) && it.purchases.length > 0) {
    let deposits = 0;
    let withdrawals = 0;
    it.purchases.forEach((pu) => {
      if (!isActiveEntity(pu)) return;
      const amt = Math.max(0, num(pu && pu.amount));
      if (pu && pu.kind === "withdrawal") withdrawals += amt;
      else deposits += amt;
    });
    const d = +deposits.toFixed(2);
    const w = +withdrawals.toFixed(2);
    const net = +(d - w).toFixed(2);
    it.real = net.toFixed(2);
    return { deposits: d, withdrawals: w, net };
  }
  const rawVal = num(it.real);
  if (it.savingsKind === "withdrawal") {
    const w = +Math.abs(rawVal).toFixed(2);
    return { deposits: 0, withdrawals: w, net: +(-w).toFixed(2) };
  }
  if (rawVal < 0) {
    const w = +Math.abs(rawVal).toFixed(2);
    return { deposits: 0, withdrawals: w, net: +(-w).toFixed(2) };
  }
  const d = +rawVal.toFixed(2);
  return { deposits: d, withdrawals: 0, net: d };
}

/**
 * Syncs and returns actual spent for a budget item from its itemized sub-purchases when present.
 */
export function getItemRealSpent(it) {
  if (!it || typeof it !== "object") return 0;
  if (it.cat === "savings") {
    return getSavingsItemFlow(it).net;
  }
  if (Array.isArray(it.purchases) && it.purchases.length > 0) {
    let sum = 0;
    it.purchases.forEach((pu) => {
      if (!isActiveEntity(pu)) return;
      sum += num(pu.amount);
    });
    it.real = sum.toFixed(2);
    return sum;
  }
  return num(it.real);
}

/**
 * Progressive Tax Bracket Helper.
 */
export function calcProgressiveAnnual(taxableAnnual, brackets) {
  if (taxableAnnual <= 0) return 0;
  let tax = 0;
  let prev = 0;
  for (let i = 0; i < brackets.length; i++) {
    const limit = brackets[i][0];
    const rate = brackets[i][1];
    if (taxableAnnual > prev) {
      const slice = limit === Infinity ? (taxableAnnual - prev) : Math.min(taxableAnnual - prev, limit - prev);
      tax += slice * rate;
      prev = limit;
    } else {
      break;
    }
  }
  return tax;
}

export function calcEarnerExtra(e) {
  if (!e) return 0;
  if (e.bonusMode === "unit") {
    return Math.max(0, num(e.bonusUnitAmount)) * Math.max(0, num(e.bonusUnits));
  }
  return num(e.tips);
}

/**
 * Multi-Country Tax & Paycheck Engine (US, MX, ES, CA, VE, CO, FR, CN, Custom).
 */
export function calcEarner(e, p, defaultCountry = "US") {
  if (!e || typeof e !== "object") {
    return { gross: 0, wages: 0, tips: 0, fit: 0, ss: 0, med: 0, sit: 0, net: 0, otHours: 0, regHours: 0 };
  }
  const rule = effectiveCountry(p, defaultCountry);
  const rate = num(e.rate);
  const h1 = parseHours(e.hours1);
  const h2 = parseHours(e.hours2);
  const tips = calcEarnerExtra(e);
  const freq = num(e.payFreq) || 26;
  const payType = e.payType || "";

  if (!payType && rate === 0 && h1 === 0 && h2 === 0 && tips === 0) {
    return { gross: 0, wages: 0, tips: 0, fit: 0, ss: 0, med: 0, sit: 0, net: 0, otHours: 0, regHours: 0 };
  }

  let wages = 0;
  let regHours = h1 + h2;
  let otHours = 0;
  if (payType === "salary") {
    wages = rate;
  } else {
    if (e.overtime) {
      const r1 = Math.min(40, h1), o1 = Math.max(0, h1 - 40);
      const r2 = Math.min(40, h2), o2 = Math.max(0, h2 - 40);
      regHours = r1 + r2;
      otHours = o1 + o2;
      wages = (regHours * rate) + (otHours * rate * 1.5);
    } else {
      wages = regHours * rate;
    }
  }
  const gross = wages + tips;
  if (gross <= 0) {
    return { gross: 0, wages: 0, tips: 0, fit: 0, ss: 0, med: 0, sit: 0, net: 0, otHours, regHours };
  }

  if (rule === "US") {
    if (e.residency === "contractor_1099") {
      return { gross, wages, tips, fit: 0, ss: 0, med: 0, sit: 0, net: gross, otHours, regHours };
    }
    const preTax = num(e.preTax);
    const taxableGross = Math.max(0, gross - preTax);
    const annual = taxableGross * freq;
    const isNra = (e.residency === "nra_fica" || e.residency === "f1_exempt");
    const stdDed = isNra ? 0 : (e.w4 === "married" ? 32200 : (e.w4 === "hoh" ? 24150 : 16100));
    const taxableAnnual = Math.max(0, annual - stdDed);
    let annualFit = 0;
    if (e.step2) {
      const b1 = 12400, b2 = 50400, b3 = 105700;
      if (taxableAnnual > 0) annualFit += Math.min(taxableAnnual, b1) * 0.10;
      if (taxableAnnual > b1) annualFit += Math.min(taxableAnnual - b1, b2 - b1) * 0.12;
      if (taxableAnnual > b2) annualFit += Math.min(taxableAnnual - b2, b3 - b2) * 0.22;
      if (taxableAnnual > b3) annualFit += (taxableAnnual - b3) * 0.24;
    } else {
      const m = (!isNra && e.w4 === "married") ? 2 : 1;
      const s1 = 12400 * m, s2 = 50400 * m, s3 = 105700 * m;
      if (taxableAnnual > 0) annualFit += Math.min(taxableAnnual, s1) * 0.10;
      if (taxableAnnual > s1) annualFit += Math.min(taxableAnnual - s1, s2 - s1) * 0.12;
      if (taxableAnnual > s2) annualFit += Math.min(taxableAnnual - s2, s3 - s2) * 0.22;
      if (taxableAnnual > s3) annualFit += (taxableAnnual - s3) * 0.24;
    }
    annualFit = Math.max(0, annualFit - num(e.step3));
    const fit = (annualFit / freq) + num(e.step4c);
    const ficaExempt = (e.residency === "f1_exempt");
    const ss = ficaExempt ? 0 : taxableGross * 0.062;
    const med = ficaExempt ? 0 : taxableGross * 0.0145;
    const stRate = (e.state && US_STATES[e.state]) ? US_STATES[e.state][1] : 0;
    const sit = taxableGross * stRate;
    const net = Math.max(0, gross - preTax - fit - ss - med - sit);
    return { gross, wages, tips, fit, ss, med, sit, net, otHours, regHours };
  }

  if (rule === "MX") {
    const mxAnnual = gross * freq;
    const mxIsrAnnual = calcProgressiveAnnual(mxAnnual, [
      [8952, 0.0192],
      [75984, 0.064],
      [133536, 0.1088],
      [155229, 0.16],
      [185852, 0.1792],
      [374837, 0.2136],
      [590796, 0.2352],
      [1127926, 0.30],
      [1503902, 0.32],
      [4511707, 0.34],
      [Infinity, 0.35]
    ]);
    const mxIsr = mxIsrAnnual / freq;
    const mxImss = gross * 0.02375;
    return { gross, wages, tips, fit: mxIsr, ss: mxImss, med: 0, sit: 0, net: Math.max(0, gross - mxIsr - mxImss), otHours, regHours };
  }

  if (rule === "ES") {
    const esSs = gross * 0.0647;
    const esTaxableAnnual = Math.max(0, ((gross - esSs) * freq) - 5550);
    const esIrpfAnnual = calcProgressiveAnnual(esTaxableAnnual, [
      [12450, 0.19],
      [20200, 0.24],
      [35200, 0.30],
      [60000, 0.37],
      [300000, 0.45],
      [Infinity, 0.47]
    ]);
    const esIrpf = esIrpfAnnual / freq;
    return { gross, wages, tips, fit: esIrpf, ss: esSs, med: 0, sit: 0, net: Math.max(0, gross - esIrpf - esSs), otHours, regHours };
  }

  if (rule === "CA") {
    const caAnnual = gross * freq;
    const caCppAnnual = Math.min(Math.max(0, caAnnual - 3500) * 0.0595, 4034.10);
    const caEiAnnual = Math.min(caAnnual * 0.0164, 1077.48);
    const caTaxableAnnual = Math.max(0, caAnnual - 16129 - caCppAnnual - caEiAnnual);
    const caFedAnnual = calcProgressiveAnnual(caTaxableAnnual, [
      [57375, 0.15],
      [114750, 0.205],
      [177882, 0.26],
      [253414, 0.29],
      [Infinity, 0.33]
    ]);
    const caFed = caFedAnnual / freq;
    const caCpp = caCppAnnual / freq;
    const caEi = caEiAnnual / freq;
    return { gross, wages, tips, fit: caFed, ss: caCpp, med: caEi, sit: 0, net: Math.max(0, gross - caFed - caCpp - caEi), otHours, regHours };
  }

  if (rule === "VE") {
    const sso = e.veFormal ? gross * 0.045 : 0;
    return { gross, wages, tips, fit: 0, ss: sso, med: 0, sit: 0, net: Math.max(0, gross - sso), otHours, regHours };
  }
  if (rule === "CO") {
    const salud = gross * 0.04;
    const pension = gross * 0.04;
    return { gross, wages, tips, fit: 0, ss: salud, med: pension, sit: 0, net: Math.max(0, gross - salud - pension), otHours, regHours };
  }
  if (rule === "FR") {
    const cot = gross * 0.22;
    return { gross, wages, tips, fit: 0, ss: cot, med: 0, sit: 0, net: Math.max(0, gross - cot), otHours, regHours };
  }
  if (rule === "CN") {
    const iit = gross * 0.105;
    return { gross, wages, tips, fit: iit, ss: 0, med: 0, sit: 0, net: Math.max(0, gross - iit), otHours, regHours };
  }
  const pct = Math.max(0, Math.min(100, num(e.customDedPct))) / 100;
  const ded = gross * pct;
  return { gross, wages, tips, fit: ded, ss: 0, med: 0, sit: 0, net: Math.max(0, gross - ded), otHours, regHours };
}

/**
 * Calculates full period totals across earners, extra incomes, and expense items/sub-purchases.
 *
 * Carryover policy:
 * - Any prior-period carryover field (`p.carryoverBalance`) is NOT silently mixed into `totalRealFunds`
 *   (Actual Funds). Callers that explicitly want carryover included must pass `{ includeCarryover: true }`.
 * - Received extra incomes (`ex.received === true`) are summed once in `extraReceivedTotal` and added to
 *   `realFundsBase` (received paycheck deposit / base cash) with no double counting.
 */
export function calcTotals(p, defaultCountry = "US", options = {}) {
  const includeCarryover = Boolean(options && options.includeCarryover);
  if (!p) {
    return {
      payrollNet: 0, payrollReal: 0, realFundsBase: 0,
      extraTotal: 0, extraReceivedTotal: 0, carryoverBalance: 0, carryoverIncluded: includeCarryover,
      proj: 0, totalRealFunds: 0, actualFundsDelta: 0,
      budgeted: 0, realSpent: 0, remainingVsPlan: 0, freeBalance: 0,
      savingsDeposits: 0, savingsWithdrawals: 0, savingsNet: 0, savingsRate: 0,
      varianceStatus: "no_plan", variancePct: 0,
      catSummary: {
        fixed: { bud: 0, real: 0 },
        variable: { bud: 0, real: 0 },
        debt: { bud: 0, real: 0 },
        savings: { bud: 0, real: 0, deposits: 0, withdrawals: 0, net: 0 }
      }
    };
  }
  let payrollNet = 0;
  let payrollReal = 0;
  let hasEarnerRealInput = false;
  (p.earners || []).forEach((e) => {
    if (!isActiveEntity(e)) return;
    if (e.active !== false) {
      payrollNet += calcEarner(e, p, defaultCountry).net;
      const rawReal = e.realIncome != null ? String(e.realIncome).trim() : "";
      if (rawReal !== "") {
        hasEarnerRealInput = true;
        payrollReal += num(rawReal);
      }
    }
  });

  let extraTotal = 0;
  let extraReceivedTotal = 0;
  (p.extraIncomes || []).forEach((ex) => {
    if (!isActiveEntity(ex)) return;
    const amt = num(ex.amount);
    extraTotal += amt;
    if (ex.received) extraReceivedTotal += amt;
  });

  if (p.syncPayroll) {
    p.projectedFunds = +(payrollNet + extraTotal).toFixed(2);
  }
  if (hasEarnerRealInput) {
    p.realFundsFromEarners = true;
    p.realFunds = +payrollReal.toFixed(2);
  } else if (p.realFundsFromEarners) {
    p.realFunds = 0;
  }

  const carryoverBalance = +num(p.carryoverBalance).toFixed(2);
  const proj = num(p.projectedFunds);
  const realFundsBase = num(p.realFunds);
  // Explicit opt-in only: carryoverBalance is never silently blended into Actual Funds.
  const totalRealFunds = +(realFundsBase + extraReceivedTotal + (includeCarryover ? carryoverBalance : 0)).toFixed(2);
  const actualFundsDelta = +(totalRealFunds - proj).toFixed(2);

  let budgeted = 0;
  let ordinarySpent = 0;
  let savingsDeposits = 0;
  let savingsWithdrawals = 0;
  let savingsNet = 0;
  const catSummary = {
    fixed: { bud: 0, real: 0 },
    variable: { bud: 0, real: 0 },
    debt: { bud: 0, real: 0 },
    savings: { bud: 0, real: 0, deposits: 0, withdrawals: 0, net: 0 }
  };
  (p.items || []).forEach((it) => {
    if (!isActiveEntity(it)) return;
    const b = num(it.budgeted);
    budgeted += b;
    const cKey = catSummary[it.cat] ? it.cat : "variable";
    catSummary[cKey].bud += b;
    if (cKey === "savings") {
      const flow = getSavingsItemFlow(it);
      savingsDeposits += flow.deposits;
      savingsWithdrawals += flow.withdrawals;
      savingsNet += flow.net;
    } else {
      const r = getItemRealSpent(it);
      ordinarySpent += r;
      catSummary[cKey].real += r;
    }
  });

  const sDep = +savingsDeposits.toFixed(2);
  const sWdr = +savingsWithdrawals.toFixed(2);
  const sNet = +savingsNet.toFixed(2);
  const sPos = Math.max(0, sNet);
  catSummary.savings.real = sPos;
  catSummary.savings.deposits = sDep;
  catSummary.savings.withdrawals = sWdr;
  catSummary.savings.net = sNet;

  const budgetedFixed = +budgeted.toFixed(2);
  const realSpent = +(ordinarySpent + sPos).toFixed(2);
  const remainingVsPlan = +(budgetedFixed - realSpent).toFixed(2);
  const freeBalance = +(totalRealFunds - realSpent).toFixed(2);
  const savingsRate = totalRealFunds > 0 ? +((sPos / totalRealFunds) * 100).toFixed(1) : 0;

  let varianceStatus = "no_plan";
  let variancePct = 0;
  if (budgetedFixed > 0) {
    variancePct = Math.round(((realSpent - budgetedFixed) / budgetedFixed) * 100);
    if (realSpent > budgetedFixed + 0.005) varianceStatus = "over";
    else if (realSpent < budgetedFixed - 0.005) varianceStatus = "under";
    else varianceStatus = "on_plan";
  } else if (realSpent > 0) {
    varianceStatus = "over";
    variancePct = 100;
  }

  return {
    payrollNet,
    payrollReal,
    realFundsBase,
    extraTotal,
    extraReceivedTotal,
    carryoverBalance,
    carryoverIncluded: includeCarryover,
    proj,
    totalRealFunds,
    actualFundsDelta,
    budgeted: budgetedFixed,
    realSpent,
    remainingVsPlan,
    freeBalance,
    savingsDeposits: sDep,
    savingsWithdrawals: sWdr,
    savingsNet: sNet,
    savingsRate,
    varianceStatus,
    variancePct,
    catSummary
  };
}

/* -------------------------------------------------------------------------- */
/* Recurring Pin Pay-Cycle Evaluation & Flexible Accumulation                 */
/* -------------------------------------------------------------------------- */

export function parseISODateParts(isoStr) {
  const m = String(isoStr || "").trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return null;
  const year = parseInt(m[1], 10);
  const month = parseInt(m[2], 10);
  const day = parseInt(m[3], 10);
  if (!year || month < 1 || month > 12 || day < 1 || day > 31) return null;
  return { year, month, day };
}

function toIsoString(utcMs) {
  const d = new Date(utcMs);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export function addDaysToISO(isoStr, deltaDays) {
  const parts = parseISODateParts(isoStr) || parseISODateParts(getLocalTodayISO());
  const ms = Date.UTC(parts.year, parts.month - 1, parts.day + Math.round(num(deltaDays)));
  return toIsoString(ms);
}

export function diffISODays(isoA, isoB) {
  const a = parseISODateParts(isoA);
  const b = parseISODateParts(isoB);
  if (!a || !b) return 0;
  const msA = Date.UTC(a.year, a.month - 1, a.day);
  const msB = Date.UTC(b.year, b.month - 1, b.day);
  return Math.round((msA - msB) / 86400000);
}

function makeClampedMonthDate(year, month1To12, targetDay) {
  const firstMs = Date.UTC(year, month1To12 - 1, 1);
  const firstD = new Date(firstMs);
  const normY = firstD.getUTCFullYear();
  const normM = firstD.getUTCMonth() + 1;
  const maxDay = new Date(Date.UTC(normY, normM, 0)).getUTCDate();
  const clampedDay = Math.max(1, Math.min(maxDay, targetDay));
  const utcMs = Date.UTC(normY, normM - 1, clampedDay);
  return {
    year: normY,
    month: normM,
    day: clampedDay,
    iso: toIsoString(utcMs),
    utcMs
  };
}

const VALID_PAY_FREQS = new Set(["52", "26", "24", "12", "1"]);

/**
 * Infers the effective income pay frequency for a budget period from its active earners.
 */
export function inferPeriodPayFrequency(period, fallbackPayFreq = "26") {
  const fb = VALID_PAY_FREQS.has(String(fallbackPayFreq)) ? String(fallbackPayFreq) : "26";
  const earners = Array.isArray(period && period.earners) ? period.earners : [];
  const activeFreqs = earners
    .filter((e) => e && e.active !== false && VALID_PAY_FREQS.has(String(e.payFreq)))
    .map((e) => String(e.payFreq));
  if (activeFreqs.length === 0) return fb;
  activeFreqs.sort((a, b) => parseInt(b, 10) - parseInt(a, 10));
  return activeFreqs[0];
}

/**
 * Computes the next paycheck date internally from the cut date and pay frequency.
 */
export function computeNextPayDate(cutDate, payFreq = "26") {
  const parts = parseISODateParts(cutDate) || parseISODateParts(getLocalTodayISO());
  const cutIso = `${parts.year}-${String(parts.month).padStart(2, "0")}-${String(parts.day).padStart(2, "0")}`;
  const freq = VALID_PAY_FREQS.has(String(payFreq)) ? String(payFreq) : "26";

  if (freq === "52") return addDaysToISO(cutIso, 7);
  if (freq === "26") return addDaysToISO(cutIso, 14);
  if (freq === "24") {
    if (parts.day <= 15) {
      return makeClampedMonthDate(parts.year, parts.month, parts.day + 15).iso;
    }
    return makeClampedMonthDate(parts.year, parts.month + 1, parts.day - 15).iso;
  }
  if (freq === "12") return makeClampedMonthDate(parts.year, parts.month + 1, parts.day).iso;
  if (freq === "1") return makeClampedMonthDate(parts.year + 1, parts.month, parts.day).iso;
  return addDaysToISO(cutIso, 14);
}

/**
 * Evaluates whether a monthly expense due on day X comes due before (or on) the next paycheck.
 */
export function evaluateMonthlyPinDue({ cutDate, dueDay, payFreq = "26" }) {
  const cutParts = parseISODateParts(cutDate) || parseISODateParts(getLocalTodayISO());
  const cutIso = `${cutParts.year}-${String(cutParts.month).padStart(2, "0")}-${String(cutParts.day).padStart(2, "0")}`;
  const cutUtcMs = Date.UTC(cutParts.year, cutParts.month - 1, cutParts.day);

  const freq = VALID_PAY_FREQS.has(String(payFreq)) ? String(payFreq) : "26";
  const safeDueDay = Math.max(1, Math.min(31, Math.round(num(dueDay) || cutParts.day)));
  const nextPayIso = computeNextPayDate(cutIso, freq);

  const candidates = [-1, 0, 1, 2].map((offset) => makeClampedMonthDate(cutParts.year, cutParts.month + offset, safeDueDay));
  const pastCandidates = candidates.filter((c) => c.utcMs < cutUtcMs);
  const futureCandidates = candidates.filter((c) => c.utcMs >= cutUtcMs);
  const prevDue = pastCandidates[pastCandidates.length - 1] || null;
  const nextDue = futureCandidates[0] || candidates[candidates.length - 1];

  const daysFromCut = diffISODays(nextDue.iso, cutIso);
  const daysBeforeNextPay = diffISODays(nextPayIso, nextDue.iso);
  const dueBeforeNextPay = daysFromCut >= 0 && daysBeforeNextPay > 0;
  const dueOnNextPay = daysFromCut >= 0 && daysBeforeNextPay === 0;
  const needsAdvanceReserve = daysFromCut >= 0 && daysBeforeNextPay >= 0;

  return {
    cutIso,
    nextPayIso,
    payFreq: freq,
    nextDueIso: nextDue.iso,
    prevDueIso: prevDue ? prevDue.iso : "",
    dueDay: safeDueDay,
    daysFromCut,
    daysBeforeNextPay,
    dueBeforeNextPay,
    dueOnNextPay,
    needsAdvanceReserve
  };
}

/**
 * Aggregates how much has been accumulated across cuts toward a monthly bill's target due date
 * and how much remains to reach the expense target.
 */
export function getMonthlyCycleAccumulation({
  periods = [],
  activePeriodId = "",
  pinId,
  dueDay,
  targetDueIso,
  payFreq = "26",
  targetBudgeted = 0,
  currentBudgeted = null,
  currentReal = null
}) {
  let priorAccumulated = 0;
  let currentAllocation = 0;
  let targetAmount = Math.max(0, num(targetBudgeted));

  if (currentBudgeted !== null || currentReal !== null) {
    currentAllocation = Math.max(0, Math.max(num(currentReal), num(currentBudgeted)));
  }

  (Array.isArray(periods) ? periods : []).forEach((per) => {
    if (!per || !Array.isArray(per.items)) return;
    const perFreq = inferPeriodPayFrequency(per, payFreq);
    const perEval = evaluateMonthlyPinDue({ cutDate: per.date, dueDay, payFreq: perFreq });
    if (perEval.nextDueIso !== targetDueIso) return;

    per.items.forEach((it) => {
      if (!it) return;
      const itPid = String(it.pinId || it.id);
      if (itPid !== String(pinId)) return;

      const baseTarget = Math.max(num(it.pinBaseBudgeted), num(it.budgeted));
      if (baseTarget > targetAmount) targetAmount = baseTarget;

      if (per.id === activePeriodId) {
        if (currentBudgeted === null && currentReal === null) {
          const curR = it.cat === "savings" ? Math.max(0, getSavingsItemFlow(it).net) : getItemRealSpent(it);
          currentAllocation += Math.max(0, Math.max(curR, num(it.budgeted)));
        }
      } else {
        const priR = it.cat === "savings" ? Math.max(0, getSavingsItemFlow(it).net) : getItemRealSpent(it);
        priorAccumulated += Math.max(0, Math.max(priR, num(it.budgeted)));
      }
    });
  });

  const totalAccumulated = +(priorAccumulated + currentAllocation).toFixed(2);
  const remaining = +Math.max(0, targetAmount - totalAccumulated).toFixed(2);
  const progressPct = targetAmount > 0 ? Math.min(100, Math.round((totalAccumulated / targetAmount) * 100)) : 0;

  return {
    priorAccumulated: +priorAccumulated.toFixed(2),
    currentAllocation: +currentAllocation.toFixed(2),
    totalAccumulated,
    targetAmount: +targetAmount.toFixed(2),
    remaining,
    progressPct
  };
}

/**
 * Normalizes a period's date to sortable YYYY-MM-DD format when valid.
 */
export function getSortablePeriodISODate(per) {
  if (!per) return "";
  const raw = String(per.date || per.cutDate || "").trim();
  if (!raw) return "";
  const parts = parseISODateParts(raw);
  if (parts) {
    return `${String(parts.year).padStart(4, "0")}-${String(parts.month).padStart(2, "0")}-${String(parts.day).padStart(2, "0")}`;
  }
  const parsed = Date.parse(raw);
  if (!isNaN(parsed)) {
    return toIsoString(parsed);
  }
  return "";
}

function getExplicitPeriodCreatedAt(per) {
  if (!per) return 0;
  if (typeof per.createdAt === "number" && isFinite(per.createdAt) && per.createdAt > 0) {
    return per.createdAt;
  }
  if (per.id) {
    const match = String(per.id).match(/\d{10,}/);
    if (match) return Number(match[0]);
  }
  return 0;
}

/**
 * Extracts a numeric creation timestamp from period ID or date for reliable ordering.
 */
export function getPeriodCreationTimestamp(per) {
  const explicitTs = getExplicitPeriodCreatedAt(per);
  if (explicitTs > 0) return explicitTs;
  if (per && (per.date || per.cutDate)) {
    const ts = Date.parse(per.date || per.cutDate);
    if (!isNaN(ts)) return ts;
  }
  return 0;
}

/**
 * Sorts budget periods chronologically with most recent real date first.
 * Breaks same-day ties by creation timestamp (newest first), then title, then id.
 */
export function sortPeriodsByDateDesc(periods = []) {
  if (!Array.isArray(periods)) return [];
  return [...periods].sort((a, b) => {
    const dateA = getSortablePeriodISODate(a);
    const dateB = getSortablePeriodISODate(b);
    if (dateA !== dateB) {
      if (!dateA) return 1;
      if (!dateB) return -1;
      return dateB.localeCompare(dateA);
    }
    const tsA = getExplicitPeriodCreatedAt(a);
    const tsB = getExplicitPeriodCreatedAt(b);
    if (tsA !== tsB) {
      return tsB - tsA;
    }
    const titleA = String((a && a.title) || "").trim();
    const titleB = String((b && b.title) || "").trim();
    if (titleA !== titleB) {
      return titleA.localeCompare(titleB);
    }
    return String((a && a.id) || "").localeCompare(String((b && b.id) || ""));
  });
}

/**
 * Determines whether candidatePer is chronologically earlier than activePer.
 */
export function isPeriodEarlier(candidatePer, activePer, allPeriods = []) {
  if (!candidatePer || !activePer || candidatePer === activePer) return false;
  if (candidatePer.id && activePer.id && candidatePer.id === activePer.id) return false;

  const cDate = getSortablePeriodISODate(candidatePer);
  const aDate = getSortablePeriodISODate(activePer);
  if (cDate && aDate && cDate !== aDate) {
    return cDate < aDate;
  }

  const cTs = getPeriodCreationTimestamp(candidatePer);
  const aTs = getPeriodCreationTimestamp(activePer);
  if (cTs && aTs && cTs !== aTs) {
    return cTs < aTs;
  }

  const cTitle = String(candidatePer.title || "").trim();
  const aTitle = String(activePer.title || "").trim();
  if (cDate === aDate && cTitle !== aTitle) {
    return cTitle.localeCompare(aTitle) > 0;
  }

  const cIdx = allPeriods.indexOf(candidatePer);
  const aIdx = allPeriods.indexOf(activePer);
  if (cIdx >= 0 && aIdx >= 0) {
    return cIdx > aIdx;
  }
  return false;
}

/**
 * Computes cumulative paid amount, remaining balance, and progress for a debt item
 * across chronologically earlier cuts plus the active cut.
 */
export function getDebtProgress({
  periods = [],
  activePeriodId = "",
  item,
  periodDate = ""
}) {
  const it = item || {};
  const debtId = String(it.debtId || it.pinId || it.id || "");
  const pinId = String(it.pinId || it.id || "");
  const itName = String(it.name || "").trim().toLowerCase();
  let debtTotal = Math.max(0, num(it.debtTotal));

  const list = Array.isArray(periods) ? periods : [];
  const activeIdx = activePeriodId ? list.findIndex((per) => per && per.id === activePeriodId) : -1;
  const activePer = activeIdx >= 0 ? list[activeIdx] : { id: activePeriodId, date: periodDate };

  let earlierPaid = 0;
  let foundEarlier = false;

  list.forEach((per) => {
    if (!per || !Array.isArray(per.items)) return;
    if (activePeriodId && per.id === activePeriodId) return;

    if (!isPeriodEarlier(per, activePer, list)) return;

    per.items.forEach((otherIt) => {
      if (!otherIt || otherIt.cat !== "debt") return;
      const otherDebtId = String(otherIt.debtId || otherIt.pinId || otherIt.id || "");
      const otherPinId = String(otherIt.pinId || otherIt.id || "");
      const otherName = String(otherIt.name || "").trim().toLowerCase();

      const matches =
        (debtId && (otherDebtId === debtId || otherPinId === debtId)) ||
        (pinId && (otherDebtId === pinId || otherPinId === pinId)) ||
        (itName && otherName === itName);

      if (!matches) return;

      foundEarlier = true;
      earlierPaid += Math.max(0, getItemRealSpent(otherIt));
      if (debtTotal === 0 && num(otherIt.debtTotal) > 0) {
        debtTotal = num(otherIt.debtTotal);
      }
    });
  });

  const priorPaid = foundEarlier ? +earlierPaid.toFixed(2) : Math.max(0, num(it.debtPriorPaid));
  const currentPaid = Math.max(0, getItemRealSpent(it));
  const totalPaid = +(priorPaid + currentPaid).toFixed(2);
  const remaining = debtTotal > 0 ? +Math.max(0, debtTotal - totalPaid).toFixed(2) : 0;
  const progressPct = debtTotal > 0 ? Math.min(100, Math.round((totalPaid / debtTotal) * 100)) : 0;
  const isPaidOff = debtTotal > 0 && remaining <= 0;

  return {
    debtId,
    debtTotal: +debtTotal.toFixed(2),
    priorPaid: +priorPaid.toFixed(2),
    currentPaid: +currentPaid.toFixed(2),
    totalPaid,
    remaining,
    progressPct,
    isPaidOff
  };
}

/**
 * Computes net savings flow and cumulative balance across chronologically earlier cuts plus the active cut.
 */
export function getSavingsAccumulated({
  periods = [],
  activePeriodId = "",
  item = null,
  periodDate = ""
} = {}) {
  const flow = getSavingsItemFlow(item);
  if (!item) {
    return { priorNet: 0, deposits: 0, withdrawals: 0, net: 0, accumulatedBalance: 0, hasPrior: false };
  }
  const list = Array.isArray(periods) ? periods : [];
  const activeIdx = activePeriodId ? list.findIndex((p) => p && p.id === activePeriodId) : -1;
  const activePer = activeIdx >= 0 ? list[activeIdx] : { id: activePeriodId, date: periodDate };
  const curPid = String(item.pinId || item.id || "");
  const curName = String(item.name || "").trim().toLowerCase();

  let priorNet = 0;
  let hasPrior = false;

  list.forEach((per) => {
    if (!per || !Array.isArray(per.items)) return;
    if (activePeriodId && per.id === activePeriodId) return;

    if (!isPeriodEarlier(per, activePer, list)) return;

    per.items.forEach((otherIt) => {
      if (!otherIt || otherIt.cat !== "savings") return;
      const otherPid = String(otherIt.pinId || otherIt.id || "");
      const otherName = String(otherIt.name || "").trim().toLowerCase();
      const samePin = Boolean(curPid && otherPid === curPid);
      const sameName = Boolean(curName && otherName === curName);
      if (!samePin && !sameName) return;
      hasPrior = true;
      priorNet += getSavingsItemFlow(otherIt).net;
    });
  });

  const pNet = +priorNet.toFixed(2);
  const accBal = +(pNet + flow.net).toFixed(2);
  return {
    priorNet: pNet,
    deposits: flow.deposits,
    withdrawals: flow.withdrawals,
    net: flow.net,
    accumulatedBalance: accBal,
    hasPrior
  };
}

/**
 * Generates recurring items for a newly created budget cut using the inferred pay frequency,
 * retaining off-cycle monthly templates, carrying forward remaining balances of partial plans,
 * automatically carrying forward active debts (or explicitly pinned debts),
 * and carrying forward active savings accounts with accumulated balances or active pin.
 */
export function buildItemsForNewPeriod({
  prevPeriod,
  newCutDate,
  allPeriods = [],
  pinnedMonthly = [],
  payFreq = "26",
  nowTs = Date.now()
}) {
  const cutIso = (parseISODateParts(newCutDate) ? newCutDate : getLocalTodayISO());
  const effFreq = inferPeriodPayFrequency(prevPeriod, payFreq);
  const monthlyMap = new Map();

  (Array.isArray(pinnedMonthly) ? pinnedMonthly : []).forEach((tpl) => {
    if (!tpl || !tpl.pinId) return;
    monthlyMap.set(String(tpl.pinId), {
      pinId: String(tpl.pinId),
      cat: tpl.cat || "variable",
      name: String(tpl.name || ""),
      budgeted: tpl.budgeted != null ? String(tpl.budgeted) : "",
      owner: tpl.owner || "shared",
      pinDay: Math.max(1, Math.min(31, Math.round(num(tpl.pinDay) || 1)))
    });
  });

  if (prevPeriod && Array.isArray(prevPeriod.items)) {
    prevPeriod.items.forEach((it) => {
      if (it && it.recurring && it.pinFreq === "monthly") {
        const pid = String(it.pinId || it.id);
        const baseBud = it.pinBaseBudgeted && num(it.pinBaseBudgeted) > 0
          ? String(it.pinBaseBudgeted)
          : (num(it.budgeted) > 0 ? String(it.budgeted) : "");
        monthlyMap.set(pid, {
          pinId: pid,
          cat: it.cat || "variable",
          name: String(it.name || ""),
          budgeted: baseBud,
          owner: it.owner || "shared",
          pinDay: Math.max(1, Math.min(31, Math.round(num(it.pinDay) || 1)))
        });
      }
    });
  }

  const periodsList = Array.isArray(allPeriods) && allPeriods.length > 0
    ? allPeriods
    : (prevPeriod ? [prevPeriod] : []);

  const items = [];
  let seq = 0;

  // 1. Automatically carry forward active debts (Saldo Restante > $0) or explicitly pinned debts
  const handledDebtIds = new Set();
  const handledDebtPinIds = new Set();
  const paidOffDebtPinIds = new Set();

  if (prevPeriod && Array.isArray(prevPeriod.items)) {
    prevPeriod.items.forEach((it) => {
      if (!it || it.cat !== "debt") return;
      const dp = getDebtProgress({
        periods: periodsList,
        activePeriodId: prevPeriod.id,
        item: it,
        periodDate: prevPeriod.date
      });
      if (dp.debtTotal <= 0 && !it.recurring) return;

      handledDebtIds.add(dp.debtId);
      if (it.pinId) handledDebtPinIds.add(String(it.pinId));

      if (dp.remaining <= 0) {
        if (!it.recurring) {
          if (it.pinId) paidOffDebtPinIds.add(String(it.pinId));
          return;
        }
      }

      const prevBud = num(it.budgeted);
      const nextBud = dp.remaining > 0
        ? (prevBud > 0 ? Math.min(prevBud, dp.remaining).toFixed(2) : "")
        : "";
      items.push({
        id: `i_${nowTs}_${seq++}`,
        pinId: String(it.pinId || it.id),
        debtId: dp.debtId,
        cat: "debt",
        name: String(it.name || ""),
        debtTotal: dp.debtTotal.toFixed(2),
        debtPriorPaid: dp.totalPaid.toFixed(2),
        debtRemaining: dp.remaining.toFixed(2),
        budgeted: nextBud,
        pinBaseBudgeted: nextBud,
        real: "",
        owner: it.owner || "shared",
        paid: false,
        recurring: Boolean(it.recurring),
        pinFreq: it.pinFreq === "monthly" ? "monthly" : "each",
        pinDay: Math.max(1, Math.min(31, Math.round(num(it.pinDay) || 1))),
        pinDecision: "",
        pinPartialMode: "amount",
        pinPartialVal: "",
        pinPartialOpen: false,
        pinOpen: false,
        purchases: [],
        purchasesOpen: false,
        cardClosed: false
      });
    });
  }

  // 2. Carry forward active savings (accumulated balance != 0 or explicit pin)
  const handledSavingsPinIds = new Set();
  if (prevPeriod && Array.isArray(prevPeriod.items)) {
    prevPeriod.items.forEach((it) => {
      if (!it || it.cat !== "savings") return;
      const pid = String(it.pinId || it.id);
      const acc = getSavingsAccumulated({
        periods: periodsList,
        activePeriodId: prevPeriod.id,
        item: it,
        periodDate: prevPeriod.date
      });
      const hasBalance = Math.abs(acc.accumulatedBalance) > 0.001;
      const shouldCarry = hasBalance || Boolean(it.recurring);
      if (!shouldCarry) return;

      handledSavingsPinIds.add(pid);
      items.push({
        id: `i_${nowTs}_${seq++}`,
        pinId: pid,
        debtId: "",
        cat: "savings",
        name: String(it.name || ""),
        debtTotal: "",
        debtPriorPaid: "",
        debtRemaining: "",
        budgeted: it.recurring ? (it.budgeted != null ? String(it.budgeted) : "") : "",
        pinBaseBudgeted: it.pinBaseBudgeted != null ? String(it.pinBaseBudgeted) : String(it.budgeted || ""),
        real: "",
        savingsKind: "deposit",
        owner: it.owner || "shared",
        paid: false,
        recurring: Boolean(it.recurring),
        pinFreq: it.pinFreq === "monthly" ? "monthly" : "each",
        pinDay: Math.max(1, Math.min(31, Math.round(num(it.pinDay) || 1))),
        pinDecision: "",
        pinPartialMode: "amount",
        pinPartialVal: "",
        pinPartialOpen: false,
        pinOpen: false,
        purchases: [],
        purchasesOpen: false,
        cardClosed: false
      });
    });
  }

  // 3. Carry forward "each period" pinned expenses (skipping debts & savings already handled)
  if (prevPeriod && Array.isArray(prevPeriod.items)) {
    prevPeriod.items.forEach((it) => {
      if (!it || !it.recurring || (it.pinFreq || "each") !== "each") return;
      const did = String(it.debtId || it.pinId || it.id);
      const pid = String(it.pinId || it.id);
      if (it.cat === "debt" && (handledDebtIds.has(did) || handledDebtPinIds.has(pid))) return;
      if (it.cat === "savings" && handledSavingsPinIds.has(pid)) return;

      items.push({
        id: `i_${nowTs}_${seq++}`,
        pinId: pid,
        debtId: did,
        cat: it.cat || "variable",
        name: String(it.name || ""),
        debtTotal: "",
        debtPriorPaid: "",
        debtRemaining: "",
        budgeted: it.budgeted != null ? String(it.budgeted) : "",
        pinBaseBudgeted: it.pinBaseBudgeted != null ? String(it.pinBaseBudgeted) : String(it.budgeted || ""),
        real: "",
        owner: it.owner || "shared",
        paid: false,
        recurring: true,
        pinFreq: "each",
        pinDay: Math.max(1, Math.min(31, Math.round(num(it.pinDay) || 1))),
        pinDecision: "",
        pinPartialMode: "amount",
        pinPartialVal: "",
        pinPartialOpen: false,
        pinOpen: false,
        purchases: [],
        purchasesOpen: false,
        cardClosed: false
      });
    });
  }

  // 4. Evaluate monthly pinned expenses
  const nextPinnedMonthly = [];
  monthlyMap.forEach((tpl) => {
    if (paidOffDebtPinIds.has(String(tpl.pinId))) return;
    nextPinnedMonthly.push(tpl);
    if (handledDebtPinIds.has(String(tpl.pinId))) return;
    if (handledSavingsPinIds.has(String(tpl.pinId))) return;

    const evalRes = evaluateMonthlyPinDue({
      cutDate: cutIso,
      dueDay: tpl.pinDay,
      payFreq: effFreq
    });
    const targetAmt = num(tpl.budgeted);
    const acc = getMonthlyCycleAccumulation({
      periods: periodsList,
      activePeriodId: "__new__",
      pinId: tpl.pinId,
      dueDay: tpl.pinDay,
      targetDueIso: evalRes.nextDueIso,
      payFreq: effFreq,
      targetBudgeted: targetAmt
    });

    const hasPartialProgress = acc.priorAccumulated > 0 && acc.remaining > 0;
    const dueNeedsReserve = evalRes.needsAdvanceReserve && (targetAmt === 0 || acc.remaining > 0);
    if (!hasPartialProgress && !dueNeedsReserve) return;

    const assignedStr = targetAmt > 0 ? acc.remaining.toFixed(2) : "";
    items.push({
      id: `i_${nowTs}_${seq++}`,
      pinId: tpl.pinId,
      debtId: tpl.pinId,
      cat: tpl.cat,
      name: tpl.name,
      debtTotal: "",
      debtPriorPaid: "",
      debtRemaining: "",
      budgeted: assignedStr,
      pinBaseBudgeted: targetAmt > 0 ? targetAmt.toFixed(2) : "",
      real: "",
      owner: tpl.owner || "shared",
      paid: false,
      recurring: true,
      pinFreq: "monthly",
      pinDay: tpl.pinDay,
      pinDecision: hasPartialProgress ? "partial" : "",
      pinPartialMode: "amount",
      pinPartialVal: hasPartialProgress ? assignedStr : "",
      pinPartialOpen: hasPartialProgress,
      pinOpen: false,
      purchases: [],
      purchasesOpen: false,
      cardClosed: false
    });
  });

  return {
    items,
    nextPinnedMonthly,
    nextDeferredPins: [],
    effectivePayFreq: effFreq
  };
}

/**
 * Synchronizes Debts and Savings across all budget periods in chronological order.
 * Ensures active debts (remaining > 0 or with pin) and savings (accumulated balance != 0 or with pin)
 * from earlier cuts propagate to subsequent cuts without creating duplicates.
 */
export function syncCrossPeriodDebtsAndSavings(periods = [], options = {}) {
  if (!Array.isArray(periods) || periods.length === 0) return periods;
  const nowTs = options.nowTs || Date.now();
  const tombstones = Array.isArray(options.tombstones) ? options.tombstones : [];
  const report = { addedIds: [], removedIds: [], derivedUpdatedIds: [] };

  const tombstonedItemKeysByPeriod = new Map();
  if (tombstones.length > 0) {
    tombstones.forEach((tb) => {
      if (!tb || tb.entityType !== "item" || !tb.periodId) return;
      const pid = String(tb.periodId);
      let set = tombstonedItemKeysByPeriod.get(pid);
      if (!set) {
        set = new Set();
        tombstonedItemKeysByPeriod.set(pid, set);
      }
      if (tb.id) set.add(String(tb.id));
      if (tb.pinId) set.add(String(tb.pinId));
      if (tb.debtId) set.add(String(tb.debtId));
    });
  }

  const isTombstonedInPeriod = (periodId, ...keys) => {
    if (tombstonedItemKeysByPeriod.size === 0) return false;
    const set = tombstonedItemKeysByPeriod.get(String(periodId || ""));
    if (!set || set.size === 0) return false;
    return keys.some((k) => k && set.has(String(k)));
  };

  const chronological = sortPeriodsByDateDesc(periods).reverse();

  for (let i = 0; i < chronological.length; i++) {
    const targetPeriod = chronological[i];
    if (!targetPeriod) continue;
    if (!Array.isArray(targetPeriod.items)) targetPeriod.items = [];

    const earlierPeriods = chronological.slice(0, i);

    if (earlierPeriods.length > 0) {
      // 1. Gather earlier debts (scan from closest earlier period backwards)
      const earlierDebts = [];
      const seenEarlierDebtKeys = new Set();

      for (let j = earlierPeriods.length - 1; j >= 0; j--) {
        const ep = earlierPeriods[j];
        if (!ep || !Array.isArray(ep.items)) continue;
        ep.items.forEach((it) => {
          if (!it || it.cat !== "debt") return;
          const did = String(it.debtId || it.pinId || it.id || "");
          const dName = String(it.name || "").trim().toLowerCase();
          const key = did || dName;
          if (!key || seenEarlierDebtKeys.has(key)) return;
          if (dName) seenEarlierDebtKeys.add(dName);
          if (did) seenEarlierDebtKeys.add(did);
          earlierDebts.push({ item: it, period: ep });
        });
      }

      earlierDebts.forEach(({ item: srcDebt }) => {
        const srcDebtId = String(srcDebt.debtId || srcDebt.pinId || srcDebt.id || "");
        const srcPinId = String(srcDebt.pinId || srcDebt.id || "");
        const srcName = String(srcDebt.name || "").trim().toLowerCase();

        const matchIdx = targetPeriod.items.findIndex((it) => {
          if (!it || it.cat !== "debt") return false;
          const itDebtId = String(it.debtId || it.pinId || it.id || "");
          const itPinId = String(it.pinId || it.id || "");
          const itName = String(it.name || "").trim().toLowerCase();
          if (srcDebtId && (itDebtId === srcDebtId || itPinId === srcDebtId)) return true;
          if (srcPinId && (itDebtId === srcPinId || itPinId === srcPinId)) return true;
          if (srcName && itName === srcName) return true;
          return false;
        });

        const match = matchIdx >= 0 ? targetPeriod.items[matchIdx] : null;
        const evalDebt = match ? { ...match } : { ...srcDebt, id: `__tmp_${srcDebtId}`, real: "", purchases: [] };
        if (num(srcDebt.debtTotal) > 0) {
          evalDebt.debtTotal = num(srcDebt.debtTotal).toFixed(2);
        }

        const dp = getDebtProgress({
          periods,
          activePeriodId: targetPeriod.id,
          item: evalDebt,
          periodDate: targetPeriod.date
        });

        const shouldExist = (dp.debtTotal > 0 && dp.remaining > 0) || Boolean(srcDebt.recurring);

        if (matchIdx >= 0) {
          const matchRealSpent = Math.max(0, getItemRealSpent(match));
          const hasPurchases = Array.isArray(match.purchases) && match.purchases.length > 0;

          if (!shouldExist && matchRealSpent === 0 && !hasPurchases && !match.recurring) {
            const [removed] = targetPeriod.items.splice(matchIdx, 1);
            if (removed && removed.id) report.removedIds.push(removed.id);
          } else {
            const prevPrior = match.debtPriorPaid;
            const prevRem = match.debtRemaining;
            if (!match.debtId || match.debtId === match.id) match.debtId = srcDebtId;
            if (!match.pinId) match.pinId = srcPinId;
            if (num(srcDebt.debtTotal) > 0) {
              match.debtTotal = num(srcDebt.debtTotal).toFixed(2);
            } else if (!match.debtTotal && dp.debtTotal > 0) {
              match.debtTotal = dp.debtTotal.toFixed(2);
            }
            if (srcDebt.recurring && !match.recurring) {
              match.recurring = true;
              match.pinFreq = srcDebt.pinFreq;
              match.pinDay = srcDebt.pinDay;
            }
            if (!match.name && srcDebt.name) match.name = srcDebt.name;
            match.debtPriorPaid = dp.priorPaid.toFixed(2);
            match.debtRemaining = Math.max(0, (num(match.debtTotal || dp.debtTotal) - dp.priorPaid - matchRealSpent)).toFixed(2);
            if (match.id && (match.debtPriorPaid !== prevPrior || match.debtRemaining !== prevRem)) {
              report.derivedUpdatedIds.push(match.id);
            }
          }
        } else if (shouldExist && !isTombstonedInPeriod(targetPeriod.id, srcDebtId, srcPinId, srcDebt.id)) {
          const prevBud = num(srcDebt.budgeted);
          const nextBud = dp.remaining > 0
            ? (prevBud > 0 ? Math.min(prevBud, dp.remaining).toFixed(2) : (srcDebt.budgeted || ""))
            : "";
          const newId = `i_${nowTs}_${Math.random().toString(36).slice(2, 8)}`;
          targetPeriod.items.push({
            id: newId,
            pinId: srcPinId,
            debtId: srcDebtId,
            cat: "debt",
            name: srcDebt.name || "",
            debtTotal: dp.debtTotal > 0 ? dp.debtTotal.toFixed(2) : (srcDebt.debtTotal || ""),
            debtPriorPaid: dp.priorPaid.toFixed(2),
            debtRemaining: dp.remaining.toFixed(2),
            budgeted: nextBud,
            pinBaseBudgeted: srcDebt.pinBaseBudgeted || nextBud,
            real: "",
            savingsKind: "deposit",
            owner: srcDebt.owner || "shared",
            paid: false,
            recurring: Boolean(srcDebt.recurring),
            pinFreq: srcDebt.pinFreq || "each",
            pinDay: srcDebt.pinDay || 1,
            pinDecision: "",
            pinPartialMode: srcDebt.pinPartialMode || "amount",
            pinPartialVal: "",
            pinPartialOpen: false,
            pinOpen: false,
            purchases: [],
            purchasesOpen: false,
            cardClosed: false,
            isDerived: true,
            ...createSyncMeta({ updatedAt: 0, updatedBy: "derived", deletedAt: null, schemaVersion: SYNC_SCHEMA_VERSION })
          });
          report.addedIds.push(newId);
        }
      });

      // 2. Gather earlier savings (scan backwards)
      const earlierSavings = [];
      const seenEarlierSavKeys = new Set();

      for (let j = earlierPeriods.length - 1; j >= 0; j--) {
        const ep = earlierPeriods[j];
        if (!ep || !Array.isArray(ep.items)) continue;
        ep.items.forEach((it) => {
          if (!it || it.cat !== "savings") return;
          const pid = String(it.pinId || it.id || "");
          const sName = String(it.name || "").trim().toLowerCase();
          const key = pid || sName;
          if (!key || seenEarlierSavKeys.has(key)) return;
          if (sName) seenEarlierSavKeys.add(sName);
          if (pid) seenEarlierSavKeys.add(pid);
          earlierSavings.push({ item: it, period: ep });
        });
      }

      earlierSavings.forEach(({ item: srcSav }) => {
        const srcPinId = String(srcSav.pinId || srcSav.id || "");
        const srcName = String(srcSav.name || "").trim().toLowerCase();

        const match = targetPeriod.items.find((it) => {
          if (!it || it.cat !== "savings") return false;
          const itPinId = String(it.pinId || it.id || "");
          const itName = String(it.name || "").trim().toLowerCase();
          if (srcPinId && itPinId === srcPinId) return true;
          if (srcName && itName === srcName) return true;
          return false;
        });

        const evalSav = match || { ...srcSav, id: `__tmp_${srcPinId}`, real: "", purchases: [] };

        const acc = getSavingsAccumulated({
          periods,
          activePeriodId: targetPeriod.id,
          item: evalSav,
          periodDate: targetPeriod.date
        });

        const shouldExist = Boolean(srcSav.recurring) || Math.abs(acc.priorNet) > 0.001;

        if (match) {
          if (!match.pinId) match.pinId = srcPinId;
          if (srcSav.recurring && !match.recurring) {
            match.recurring = true;
            match.pinFreq = srcSav.pinFreq;
            match.pinDay = srcSav.pinDay;
          }
          if (!match.name && srcSav.name) match.name = srcSav.name;
        } else if (shouldExist && (srcName || srcSav.recurring) && !isTombstonedInPeriod(targetPeriod.id, srcPinId, srcSav.id)) {
          const newId = `i_${nowTs}_${Math.random().toString(36).slice(2, 8)}`;
          targetPeriod.items.push({
            id: newId,
            pinId: srcPinId,
            debtId: "",
            cat: "savings",
            name: srcSav.name || "",
            debtTotal: "",
            debtPriorPaid: "",
            debtRemaining: "",
            budgeted: srcSav.recurring ? String(srcSav.budgeted || "") : "",
            pinBaseBudgeted: srcSav.pinBaseBudgeted || srcSav.budgeted || "",
            real: "",
            savingsKind: "deposit",
            owner: srcSav.owner || "shared",
            paid: false,
            recurring: Boolean(srcSav.recurring),
            pinFreq: srcSav.pinFreq || "each",
            pinDay: srcSav.pinDay || 1,
            pinDecision: "",
            pinPartialMode: "amount",
            pinPartialVal: "",
            pinPartialOpen: false,
            pinOpen: false,
            purchases: [],
            purchasesOpen: false,
            cardClosed: false,
            isDerived: true,
            ...createSyncMeta({ updatedAt: 0, updatedBy: "derived", deletedAt: null, schemaVersion: SYNC_SCHEMA_VERSION })
          });
          report.addedIds.push(newId);
        }
      });
    }

    // 3. Deduplicate any duplicate items within targetPeriod.items
    const deduped = [];
    const seenItemKeys = new Set();
    targetPeriod.items.forEach((it) => {
      if (!it) return;
      const cat = it.cat;
      if (cat !== "debt" && cat !== "savings") {
        deduped.push(it);
        return;
      }
      const did = String(it.debtId || it.pinId || it.id || "");
      const pid = String(it.pinId || it.id || "");
      const nameKey = String(it.name || "").trim().toLowerCase();
      const primaryKey = `${cat}:${nameKey || did || pid}`;
      if (seenItemKeys.has(primaryKey)) {
        const prevIdx = deduped.findIndex((d) => {
          const dName = String(d.name || "").trim().toLowerCase();
          const dId = String(d.debtId || d.pinId || d.id || "");
          return d.cat === cat && (dName === nameKey || dId === did);
        });
        if (prevIdx >= 0) {
          const prevIt = deduped[prevIdx];
          const curSpent = Math.max(0, getItemRealSpent(it));
          const prevSpent = Math.max(0, getItemRealSpent(prevIt));
          if (curSpent > prevSpent || ((it.purchases || []).length > (prevIt.purchases || []).length)) {
            if (prevIt && prevIt.id) report.removedIds.push(prevIt.id);
            deduped[prevIdx] = it;
          } else if (it.id) {
            report.removedIds.push(it.id);
          }
        }
        return;
      }
      seenItemKeys.add(primaryKey);
      deduped.push(it);
    });
    targetPeriod.items = deduped;
  }

  if (typeof options.onReport === "function") {
    try { options.onReport(report); } catch (_) {}
  }

  return periods;
}


