export const STORAGE_KEY = "noxflow_v7_state";

export const ACCENT_PALETTE = [
  { name: "Royal Purple", hex: "#7851A9" },
  { name: "Electric Blue", hex: "#2563EB" },
  { name: "Ocean Cyan", hex: "#0891B2" },
  { name: "Emerald", hex: "#059669" },
  { name: "Fresh Lime", hex: "#65A30D" },
  { name: "Amber Gold", hex: "#D97706" },
  { name: "Coral Orange", hex: "#EA580C" },
  { name: "Crimson", hex: "#DC2626" },
  { name: "Fuchsia Pink", hex: "#DB2777" },
  { name: "Deep Indigo", hex: "#4F46E5" }
];

export const THEME_OPTIONS = [
  {
    id: "light",
    es: "Claro Original",
    en: "Original Light",
    descEs: "Lienzo claro neutro con tarjetas blancas nítidas",
    descEn: "Crisp neutral light canvas with clean white cards",
    preview: { bg: "#f4f5f8", card: "#ffffff", text: "#121521", border: "#dfe3ec" }
  },
  {
    id: "cream",
    es: "Crema Cálido",
    en: "Warm Cream",
    descEs: "Tonos marfil suaves con tinta oscura de alto contraste",
    descEn: "Soft warm ivory tones with high-contrast dark ink",
    preview: { bg: "#f5efe6", card: "#fdfaf5", text: "#231c15", border: "#dcd0be" }
  },
  {
    id: "dark",
    es: "Oscuro",
    en: "Dark",
    descEs: "Pizarra oscura equilibrada para uso prolongado",
    descEn: "Balanced slate dark surface for everyday comfort",
    preview: { bg: "#0d1017", card: "#161b26", text: "#f3f5fa", border: "#2a3346" }
  },
  {
    id: "midnight",
    es: "Medianoche",
    en: "Midnight",
    descEs: "Negro puro de alto contraste con bordes definidos",
    descEn: "True pitch-black high-contrast mode with crisp borders",
    preview: { bg: "#000000", card: "#08080a", text: "#ffffff", border: "#2e2e38" }
  }
];

export const SETTINGS_CATEGORIES = ["region", "appearance", "files", "system"];

export function normalizeThemeId(raw) {
  const val = String(raw || "").trim().toLowerCase();
  if (val === "cream" || val === "dark" || val === "midnight") return val;
  return "light";
}

export function evaluateFirstUseState({ hasSavedStorage = false, parsedState = null } = {}) {
  if (!hasSavedStorage || !parsedState || typeof parsedState !== "object") {
    return { needsOnboarding: true, onboardingCompleted: false };
  }
  if (parsedState.onboardingCompleted === false) {
    return { needsOnboarding: true, onboardingCompleted: false };
  }
  return { needsOnboarding: false, onboardingCompleted: true };
}

export function buildOnboardingSelection({
  lang = "es",
  country = "",
  currency = "",
  autoFillCurrency = false,
  getCountryDefaultCurr = null
} = {}) {
  const cleanLang = lang === "en" ? "en" : "es";
  const cleanCountry = String(country || "").trim();
  let cleanCurrency = String(currency || "").trim();
  if (autoFillCurrency && cleanCountry && typeof getCountryDefaultCurr === "function") {
    cleanCurrency = String(getCountryDefaultCurr(cleanCountry) || "").trim();
  }
  return {
    lang: cleanLang,
    country: cleanCountry,
    currency: cleanCurrency,
    isValid: Boolean(cleanCountry && cleanCurrency)
  };
}

export const SIDEBAR_BREAKPOINT = 960;

export function resolveSidebarAction({
  action = "sync",
  viewportWidth = 1024,
  desktopCollapsed = false,
  mobileOpen = false
} = {}) {
  const isMobileViewport = Number(viewportWidth) <= SIDEBAR_BREAKPOINT;
  let nextDesktopCollapsed = Boolean(desktopCollapsed);
  let nextMobileOpen = Boolean(mobileOpen);

  if (action === "toggle-sidebar") {
    if (isMobileViewport) {
      nextMobileOpen = !nextMobileOpen;
    } else {
      nextDesktopCollapsed = !nextDesktopCollapsed;
      nextMobileOpen = false;
    }
  } else if (action === "close-sidebar") {
    if (isMobileViewport) {
      nextMobileOpen = false;
    } else {
      nextDesktopCollapsed = true;
      nextMobileOpen = false;
    }
  } else if (action === "close-mobile-only") {
    nextMobileOpen = false;
  }

  if (!isMobileViewport) {
    nextMobileOpen = false;
  }

  const isSidebarOpen = isMobileViewport ? nextMobileOpen : !nextDesktopCollapsed;
  return {
    isMobileViewport,
    desktopCollapsed: nextDesktopCollapsed,
    mobileOpen: nextMobileOpen,
    isSidebarOpen,
    showHamburger: !isSidebarOpen
  };
}

export function resolveSettingsNav(navState = {}, action, catPayload = "") {
  const curView = navState.view || "home";
  const curCat = SETTINGS_CATEGORIES.includes(navState.settingsCategory) ? navState.settingsCategory : null;
  const prevView = navState.prevView && navState.prevView !== "settings" ? navState.prevView : "home";

  if (action === "open-settings") {
    const targetCat = SETTINGS_CATEGORIES.includes(catPayload) ? catPayload : null;
    return {
      view: "settings",
      settingsCategory: targetCat,
      prevView: curView !== "settings" ? curView : prevView
    };
  }
  if (action === "settings-open-cat") {
    const targetCat = SETTINGS_CATEGORIES.includes(catPayload) ? catPayload : null;
    return {
      view: "settings",
      settingsCategory: targetCat,
      prevView
    };
  }
  if (action === "settings-back") {
    if (curCat) {
      return { view: "settings", settingsCategory: null, prevView };
    }
    return { view: prevView, settingsCategory: null, prevView };
  }
  return { view: curView, settingsCategory: curCat, prevView };
}

export function getCategoryCardsToggleState(items = []) {
  const list = Array.isArray(items) ? items : [];
  const hasItems = list.length > 0;
  const allCollapsed = hasItems && list.every((it) => Boolean(it && it.cardClosed));
  return { hasItems, allCollapsed };
}

export function evaluateFabVisibility({
  view = "home",
  hasPeriods = false,
  onboardingCompleted = true,
  modalOpen = false,
  targetFound = false,
  isIntersecting = false,
  targetTop = 1
} = {}) {
  if (view !== "budget") return false;
  if (!hasPeriods) return false;
  if (!onboardingCompleted) return false;
  if (modalOpen) return false;
  if (!targetFound) return false;
  if (isIntersecting) return false;
  return Number(targetTop) < 0;
}

export function evaluateFloatingMenuVisibility({
  onboardingCompleted = true,
  modalOpen = false,
  isSidebarOpen = false,
  topbarFound = false,
  topbarIntersecting = true,
  topbarBottom = 1
} = {}) {
  if (!onboardingCompleted) return false;
  if (modalOpen) return false;
  if (isSidebarOpen) return false;
  if (!topbarFound) return false;
  if (topbarIntersecting) return false;
  return Number(topbarBottom) <= 0;
}

export function evaluateLeftEdgeSwipe({
  startX = 999,
  startY = 0,
  currentX = 999,
  currentY = 0,
  edgeThreshold = 24,
  minSwipeX = 48
} = {}) {
  const sx = Number(startX);
  const sy = Number(startY);
  const cx = Number(currentX);
  const cy = Number(currentY);
  if (!Number.isFinite(sx) || !Number.isFinite(sy) || !Number.isFinite(cx) || !Number.isFinite(cy)) {
    return "ignore";
  }
  if (sx < 0 || sx > edgeThreshold) return "ignore";
  const dx = cx - sx;
  const dy = Math.abs(cy - sy);
  if (dy > Math.abs(dx) * 1.2 && dy > 14) return "cancel";
  if (dx >= minSwipeX && dx > dy * 1.35) return "open";
  return "track";
}

export function evaluateBudgetTabSwipe({
  startX = 0,
  startY = 0,
  endX = 0,
  endY = 0,
  currentIndex = 0,
  tabCount = 3,
  minDistance = 60,
  axisRatio = 1.4
} = {}) {
  const sx = Number(startX);
  const sy = Number(startY);
  const ex = Number(endX);
  const ey = Number(endY);
  const idx = Number(currentIndex);
  const count = Number(tabCount);
  if (
    !Number.isFinite(sx) || !Number.isFinite(sy) ||
    !Number.isFinite(ex) || !Number.isFinite(ey) ||
    !Number.isFinite(idx) || !Number.isFinite(count) || count < 2
  ) {
    return null;
  }
  const dx = ex - sx;
  const absX = Math.abs(dx);
  const absY = Math.abs(ey - sy);
  if (absX <= minDistance || absX <= absY * axisRatio) return null;
  const nextIdx = dx < 0 ? idx + 1 : idx - 1;
  if (nextIdx < 0 || nextIdx >= count || nextIdx === idx) return null;
  return nextIdx;
}

export function computeResultsChartSummary(tot = {}) {
  const budgeted = Math.max(0, Number(tot.budgeted) || 0);
  const realSpent = Math.max(0, Number(tot.realSpent) || 0);
  const remaining = Math.max(0, +(budgeted - realSpent).toFixed(2));
  const totalForRing = Math.max(budgeted, realSpent);
  // Reference scale for the dual donut: Projected / Budgeted plan when defined, else actual spent.
  const referenceTotal = budgeted > 0 ? budgeted : realSpent;
  const cats = ["fixed", "variable", "debt", "savings"];
  const catSummary = tot.catSummary || {};
  const segments = cats.map((cat) => {
    const cs = catSummary[cat] || {};
    const val = Math.max(0, Number(cs.real) || 0);
    const pct = totalForRing > 0 ? Math.round((val / totalForRing) * 100) : 0;
    return { key: cat, value: +val.toFixed(2), pct };
  });
  const dualSegments = cats.map((cat) => {
    const cs = catSummary[cat] || {};
    const projected = Math.max(0, Number(cs.bud) || 0);
    const actual = Math.max(0, Number(cs.real) || 0);
    const outerPct = referenceTotal > 0 ? Math.round((projected / referenceTotal) * 100) : 0;
    const actualPctOfRef = referenceTotal > 0 ? Math.round((actual / referenceTotal) * 100) : 0;
    const actualPctOfPlan = projected > 0 ? Math.round((actual / projected) * 100) : (actual > 0 ? 100 : 0);
    const isOverBudget = cat !== "savings" && actual > projected;
    const overBy = isOverBudget ? +(actual - projected).toFixed(2) : 0;
    const hasEntries = projected > 0 || actual > 0;
    return {
      key: cat,
      projected: +projected.toFixed(2),
      actual: +actual.toFixed(2),
      outerPct,
      actualPctOfRef,
      actualPctOfPlan,
      isOverBudget,
      overBy,
      hasEntries
    };
  });
  const remainingPct = totalForRing > 0 ? Math.round((remaining / totalForRing) * 100) : 0;
  const overBudgetCats = dualSegments.filter((s) => s.isOverBudget).map((s) => s.key);
  const isTotalOverBudget = budgeted > 0 && realSpent > budgeted;
  const hasAnyEntries = budgeted > 0 || realSpent > 0;
  const innerTotalScaledPct = referenceTotal > 0 ? Math.round((realSpent / referenceTotal) * 100) : 0;
  return {
    budgeted: +budgeted.toFixed(2),
    realSpent: +realSpent.toFixed(2),
    remaining,
    remainingPct,
    totalForRing: +totalForRing.toFixed(2),
    referenceTotal: +referenceTotal.toFixed(2),
    innerTotalScaledPct,
    isTotalOverBudget,
    overBudgetCats,
    hasAnyEntries,
    segments,
    dualSegments
  };
}

export const BUDGET_SUB_TABS = ["overview", "expenses", "insights"];

export function normalizeBudgetSubTab(raw) {
  return BUDGET_SUB_TABS.includes(raw) ? raw : "overview";
}

export function resolveTourBudgetSubTab(prepare) {
  if (
    prepare === "category-header" ||
    prepare === "collapse-controls" ||
    prepare === "expense-card" ||
    prepare === "pin-panel" ||
    prepare === "purchases" ||
    prepare === "savings-and-fab"
  ) {
    return "expenses";
  }
  if (prepare === "results") return "insights";
  return "overview";
}

export function buildInsightsNotes(tot = {}, chart = {}, lang = "es", fmt = (v) => `$${Number(v || 0).toFixed(2)}`) {
  const isEn = lang === "en";
  const catNames = isEn
    ? { fixed: "Fixed", variable: "Variable", debt: "Debt", savings: "Savings" }
    : { fixed: "Fijos", variable: "Variables", debt: "Deudas", savings: "Ahorros" };
  const notes = [];

  const delta = Number(tot.actualFundsDelta) || 0;
  const proj = Number(tot.proj) || 0;
  const totalRealFunds = Number(tot.totalRealFunds) || 0;
  if (proj > 0 || totalRealFunds > 0) {
    if (Math.abs(delta) < 0.005) {
      notes.push({
        tone: "neutral",
        label: isEn ? "Funds vs. Projection" : "Fondos vs. Proyección",
        text: isEn ? "Actual funds match your projected income exactly." : "Los fondos reales coinciden exactamente con lo proyectado."
      });
    } else if (delta > 0) {
      notes.push({
        tone: "good",
        label: isEn ? "Funds vs. Projection" : "Fondos vs. Proyección",
        text: isEn
          ? `${fmt(delta)} above projected funds.`
          : `${fmt(delta)} por encima de lo proyectado.`
      });
    } else {
      notes.push({
        tone: "warn",
        label: isEn ? "Funds vs. Projection" : "Fondos vs. Proyección",
        text: isEn
          ? `${fmt(Math.abs(delta))} below projected funds.`
          : `${fmt(Math.abs(delta))} por debajo de lo proyectado.`
      });
    }
  }

  const dual = Array.isArray(chart.dualSegments) ? chart.dualSegments : [];
  const overSegs = dual.filter((s) => s.isOverBudget);
  if (overSegs.length > 0) {
    const details = overSegs.map((s) => `${catNames[s.key] || s.key} (+${fmt(s.overBy)})`).join(", ");
    notes.push({
      tone: "over",
      label: isEn ? "Over Budget" : "Sobre Presupuesto",
      text: isEn
        ? `Exceeding plan in: ${details}.`
        : `Excedido sobre el plan en: ${details}.`
    });
  } else if (chart.hasAnyEntries && Number(tot.budgeted) > 0) {
    notes.push({
      tone: "good",
      label: isEn ? "Budget Discipline" : "Control del Plan",
      text: isEn
        ? "All spending categories remain within their planned allocations."
        : "Todas las categorías se mantienen dentro de lo presupuestado."
    });
  }

  const topSpend = dual.slice().sort((a, b) => (b.actual || 0) - (a.actual || 0))[0];
  if (topSpend && topSpend.actual > 0 && Number(tot.realSpent) > 0) {
    const share = Math.round((topSpend.actual / Number(tot.realSpent)) * 100);
    notes.push({
      tone: "neutral",
      label: isEn ? "Top Category" : "Mayor Categoría",
      text: isEn
        ? `${catNames[topSpend.key] || topSpend.key} accounts for ${share}% of actual spend (${fmt(topSpend.actual)}).`
        : `${catNames[topSpend.key] || topSpend.key} representa el ${share}% del gasto real (${fmt(topSpend.actual)}).`
    });
  }

  if (totalRealFunds > 0) {
    const rate = Number(tot.savingsRate) || 0;
    const rateTxt = Number.isInteger(rate) ? `${rate}%` : `${rate.toFixed(1)}%`;
    notes.push({
      tone: rate > 0 ? "good" : "neutral",
      label: isEn ? "Savings Pace" : "Ritmo de Ahorro",
      text: isEn
        ? `You are saving ${rateTxt} of actual funds (${fmt(tot.catSummary && tot.catSummary.savings ? tot.catSummary.savings.real : 0)}).`
        : `Estás ahorrando el ${rateTxt} de tus fondos reales (${fmt(tot.catSummary && tot.catSummary.savings ? tot.catSummary.savings.real : 0)}).`
    });
  }

  if (notes.length === 0) {
    notes.push({
      tone: "neutral",
      label: isEn ? "Quick Notes" : "Notas Rápidas",
      text: isEn
        ? "Add income or expense entries to unlock live comparison notes."
        : "Añade ingresos o gastos para ver notas comparativas en vivo."
    });
  }
  return notes;
}

export function evaluatePwaInstallState({
  hasDeferredPrompt = false,
  isStandalone = false,
  isIOS = false
} = {}) {
  const installed = Boolean(isStandalone);
  return {
    showSidebarBtn: !installed,
    canPromptDirect: !installed && Boolean(hasDeferredPrompt),
    showIOSGuide: !installed && Boolean(isIOS),
    isInstalled: installed
  };
}

export function evaluateConnectivityState({
  online = true,
  lang = "es"
} = {}) {
  const isOffline = online === false;
  const isEn = lang === "en";
  return {
    isOffline,
    label: isOffline
      ? (isEn ? "Offline · Local save active" : "Sin conexión · Guardado local activo")
      : "",
    cloudTitle: isOffline
      ? (isEn ? "Saved locally (offline)" : "Guardado local (sin conexión)")
      : ""
  };
}

export const CURRENCIES = {
  USD: { sym: "$", code: "USD", nameEs: "USD ($) — Dólar Estadounidense", nameEn: "USD ($) — US Dollar" },
  COP: { sym: "$", code: "COP", nameEs: "COP ($) — Peso Colombiano", nameEn: "COP ($) — Colombian Peso" },
  VES: { sym: "Bs.", code: "VES", nameEs: "VES (Bs.) — Bolívar Venezolano", nameEn: "VES (Bs.) — Venezuelan Bolívar" },
  EUR: { sym: "€", code: "EUR", nameEs: "EUR (€) — Euro", nameEn: "EUR (€) — Euro" },
  MXN: { sym: "$", code: "MXN", nameEs: "MXN ($) — Peso Mexicano", nameEn: "MXN ($) — Mexican Peso" },
  CAD: { sym: "CA$", code: "CAD", nameEs: "CAD (CA$) — Dólar Canadiense", nameEn: "CAD (CA$) — Canadian Dollar" },
  GBP: { sym: "£", code: "GBP", nameEs: "GBP (£) — Libra Esterlina", nameEn: "GBP (£) — British Pound" },
  ARS: { sym: "$", code: "ARS", nameEs: "ARS ($) — Peso Argentino", nameEn: "ARS ($) — Argentine Peso" },
  CLP: { sym: "$", code: "CLP", nameEs: "CLP ($) — Peso Chileno", nameEn: "CLP ($) — Chilean Peso" },
  PEN: { sym: "S/", code: "PEN", nameEs: "PEN (S/) — Sol Peruano", nameEn: "PEN (S/) — Peruvian Sol" },
  BRL: { sym: "R$", code: "BRL", nameEs: "BRL (R$) — Real Brasileño", nameEn: "BRL (R$) — Brazilian Real" },
  CNY: { sym: "¥", code: "CNY", nameEs: "CNY (¥) — Yuan Chino", nameEn: "CNY (¥) — Chinese Yuan" },
  JPY: { sym: "¥", code: "JPY", nameEs: "JPY (¥) — Yen Japonés", nameEn: "JPY (¥) — Japanese Yen" },
  CHF: { sym: "CHF", code: "CHF", nameEs: "CHF — Franco Suizo", nameEn: "CHF — Swiss Franc" },
  AUD: { sym: "A$", code: "AUD", nameEs: "AUD (A$) — Dólar Australiano", nameEn: "AUD (A$) — Australian Dollar" }
};

export const PINNED_COUNTRIES = [
  { code: "US", es: "Estados Unidos (IRS / W-4)", en: "United States (IRS / W-4)", curr: "USD" },
  { code: "CO", es: "Colombia (Salud/Pensión 8%)", en: "Colombia (Health/Pension 8%)", curr: "COP" },
  { code: "VE", es: "Venezuela (USD / BCV)", en: "Venezuela (USD / BCV)", curr: "USD" },
  { code: "MX", es: "México (ISR / IMSS)", en: "Mexico (ISR / IMSS)", curr: "MXN" },
  { code: "ES", es: "España (IRPF / Seg. Social)", en: "Spain (IRPF / Social Sec.)", curr: "EUR" },
  { code: "CA", es: "Canadá (CRA / CPP / EI)", en: "Canada (CRA / CPP / EI)", curr: "CAD" },
  { code: "FR", es: "Francia (Cotizaciones ~22%)", en: "France (Cotisations ~22%)", curr: "EUR" },
  { code: "AR", es: "Argentina", en: "Argentina", curr: "ARS" },
  { code: "CL", es: "Chile", en: "Chile", curr: "CLP" },
  { code: "PE", es: "Perú", en: "Peru", curr: "PEN" }
];

export const ALL_WORLD_COUNTRIES = [
  ["AF", "Afganistán", "Afghanistan", "USD"],
  ["AL", "Albania", "Albania", "EUR"],
  ["DE", "Alemania", "Germany", "EUR"],
  ["AD", "Andorra", "Andorra", "EUR"],
  ["AO", "Angola", "Angola", "USD"],
  ["AG", "Antigua y Barbuda", "Antigua and Barbuda", "USD"],
  ["SA", "Arabia Saudita", "Saudi Arabia", "USD"],
  ["DZ", "Argelia", "Algeria", "USD"],
  ["AR", "Argentina", "Argentina", "ARS"],
  ["AM", "Armenia", "Armenia", "USD"],
  ["AU", "Australia", "Australia", "AUD"],
  ["AT", "Austria", "Austria", "EUR"],
  ["AZ", "Azerbaiyán", "Azerbaijan", "USD"],
  ["BS", "Bahamas", "Bahamas", "USD"],
  ["BD", "Bangladés", "Bangladesh", "USD"],
  ["BB", "Barbados", "Barbados", "USD"],
  ["BH", "Baréin", "Bahrain", "USD"],
  ["BE", "Bélgica", "Belgium", "EUR"],
  ["BZ", "Belice", "Belize", "USD"],
  ["BJ", "Benín", "Benin", "USD"],
  ["BY", "Bielorrusia", "Belarus", "USD"],
  ["BO", "Bolivia", "Bolivia", "USD"],
  ["BA", "Bosnia y Herzegovina", "Bosnia and Herzegovina", "EUR"],
  ["BW", "Botsuana", "Botswana", "USD"],
  ["BR", "Brasil", "Brazil", "BRL"],
  ["BN", "Brunéi", "Brunei", "USD"],
  ["BG", "Bulgaria", "Bulgaria", "EUR"],
  ["BF", "Burkina Faso", "Burkina Faso", "USD"],
  ["BI", "Burundi", "Burundi", "USD"],
  ["BT", "Bután", "Bhutan", "USD"],
  ["CV", "Cabo Verde", "Cabo Verde", "EUR"],
  ["KH", "Camboya", "Cambodia", "USD"],
  ["CM", "Camerún", "Cameroon", "USD"],
  ["CA", "Canadá", "Canada", "CAD"],
  ["QA", "Catar", "Qatar", "USD"],
  ["TD", "Chad", "Chad", "USD"],
  ["CL", "Chile", "Chile", "CLP"],
  ["CN", "China", "China", "CNY"],
  ["CY", "Chipre", "Cyprus", "EUR"],
  ["VA", "Ciudad del Vaticano", "Vatican City", "EUR"],
  ["CO", "Colombia", "Colombia", "COP"],
  ["KM", "Comoras", "Comoros", "USD"],
  ["CG", "Congo", "Congo", "USD"],
  ["KP", "Corea del Norte", "North Korea", "USD"],
  ["KR", "Corea del Sur", "South Korea", "USD"],
  ["CI", "Costa de Marfil", "Côte d'Ivoire", "USD"],
  ["CR", "Costa Rica", "Costa Rica", "USD"],
  ["HR", "Croacia", "Croatia", "EUR"],
  ["CU", "Cuba", "Cuba", "USD"],
  ["DK", "Dinamarca", "Denmark", "EUR"],
  ["DM", "Dominica", "Dominica", "USD"],
  ["EC", "Ecuador", "Ecuador", "USD"],
  ["EG", "Egipto", "Egypt", "USD"],
  ["SV", "El Salvador", "El Salvador", "USD"],
  ["AE", "Emiratos Árabes Unidos", "United Arab Emirates", "USD"],
  ["ER", "Eritrea", "Eritrea", "USD"],
  ["SK", "Eslovaquia", "Slovakia", "EUR"],
  ["SI", "Eslovenia", "Slovenia", "EUR"],
  ["ES", "España", "Spain", "EUR"],
  ["US", "Estados Unidos", "United States", "USD"],
  ["EE", "Estonia", "Estonia", "EUR"],
  ["SZ", "Esuatini", "Eswatini", "USD"],
  ["ET", "Etiopía", "Ethiopia", "USD"],
  ["PH", "Filipinas", "Philippines", "USD"],
  ["FI", "Finlandia", "Finland", "EUR"],
  ["FJ", "Fiyi", "Fiji", "USD"],
  ["FR", "Francia", "France", "EUR"],
  ["GA", "Gabón", "Gabon", "USD"],
  ["GM", "Gambia", "Gambia", "USD"],
  ["GE", "Georgia", "Georgia", "USD"],
  ["GH", "Ghana", "Ghana", "USD"],
  ["GD", "Granada", "Grenada", "USD"],
  ["GR", "Grecia", "Greece", "EUR"],
  ["GT", "Guatemala", "Guatemala", "USD"],
  ["GN", "Guinea", "Guinea", "USD"],
  ["GQ", "Guinea Ecuatorial", "Equatorial Guinea", "USD"],
  ["GW", "Guinea-Bisáu", "Guinea-Bissau", "USD"],
  ["GY", "Guyana", "Guyana", "USD"],
  ["HT", "Haití", "Haiti", "USD"],
  ["HN", "Honduras", "Honduras", "USD"],
  ["HU", "Hungría", "Hungary", "EUR"],
  ["IN", "India", "India", "USD"],
  ["ID", "Indonesia", "Indonesia", "USD"],
  ["IQ", "Irak", "Iraq", "USD"],
  ["IR", "Irán", "Iran", "USD"],
  ["IE", "Irlanda", "Ireland", "EUR"],
  ["IS", "Islandia", "Iceland", "EUR"],
  ["MH", "Islas Marshall", "Marshall Islands", "USD"],
  ["SB", "Islas Salomón", "Solomon Islands", "USD"],
  ["IL", "Israel", "Israel", "USD"],
  ["IT", "Italia", "Italy", "EUR"],
  ["JM", "Jamaica", "Jamaica", "USD"],
  ["JP", "Japón", "Japan", "JPY"],
  ["JO", "Jordania", "Jordan", "USD"],
  ["KZ", "Kazajistán", "Kazakhstan", "USD"],
  ["KE", "Kenia", "Kenya", "USD"],
  ["KG", "Kirguistán", "Kyrgyzstan", "USD"],
  ["KI", "Kiribati", "Kiribati", "AUD"],
  ["KW", "Kuwait", "Kuwait", "USD"],
  ["LA", "Laos", "Laos", "USD"],
  ["LS", "Lesoto", "Lesotho", "USD"],
  ["LV", "Letonia", "Latvia", "EUR"],
  ["LB", "Líbano", "Lebanon", "USD"],
  ["LR", "Liberia", "Liberia", "USD"],
  ["LY", "Libia", "Libya", "USD"],
  ["LI", "Liechtenstein", "Liechtenstein", "CHF"],
  ["LT", "Lituania", "Lithuania", "EUR"],
  ["LU", "Luxemburgo", "Luxembourg", "EUR"],
  ["MK", "Macedonia del Norte", "North Macedonia", "EUR"],
  ["MG", "Madagascar", "Madagascar", "USD"],
  ["MY", "Malasia", "Malaysia", "USD"],
  ["MW", "Malaui", "Malawi", "USD"],
  ["MV", "Maldivas", "Maldives", "USD"],
  ["ML", "Malí", "Mali", "USD"],
  ["MT", "Malta", "Malta", "EUR"],
  ["MA", "Marruecos", "Morocco", "USD"],
  ["MU", "Mauricio", "Mauritius", "USD"],
  ["MR", "Mauritania", "Mauritania", "USD"],
  ["MX", "México", "Mexico", "MXN"],
  ["FM", "Micronesia", "Micronesia", "USD"],
  ["MD", "Moldavia", "Moldova", "EUR"],
  ["MC", "Mónaco", "Monaco", "EUR"],
  ["MN", "Mongolia", "Mongolia", "USD"],
  ["ME", "Montenegro", "Montenegro", "EUR"],
  ["MZ", "Mozambique", "Mozambique", "USD"],
  ["MM", "Myanmar", "Myanmar", "USD"],
  ["NA", "Namibia", "Namibia", "USD"],
  ["NR", "Nauru", "Nauru", "AUD"],
  ["NP", "Nepal", "Nepal", "USD"],
  ["NI", "Nicaragua", "Nicaragua", "USD"],
  ["NE", "Níger", "Niger", "USD"],
  ["NG", "Nigeria", "Nigeria", "USD"],
  ["NO", "Noruega", "Norway", "EUR"],
  ["NZ", "Nueva Zelanda", "New Zealand", "AUD"],
  ["OM", "Omán", "Oman", "USD"],
  ["NL", "Países Bajos", "Netherlands", "EUR"],
  ["PK", "Pakistán", "Pakistan", "USD"],
  ["PW", "Palaos", "Palau", "USD"],
  ["PS", "Palestina", "Palestine", "USD"],
  ["PA", "Panamá", "Panama", "USD"],
  ["PG", "Papúa Nueva Guinea", "Papua New Guinea", "USD"],
  ["PY", "Paraguay", "Paraguay", "USD"],
  ["PE", "Perú", "Peru", "PEN"],
  ["PL", "Polonia", "Poland", "EUR"],
  ["PT", "Portugal", "Portugal", "EUR"],
  ["GB", "Reino Unido", "United Kingdom", "GBP"],
  ["CF", "República Centroafricana", "Central African Republic", "USD"],
  ["CZ", "República Checa", "Czechia", "EUR"],
  ["CD", "República Democrática del Congo", "DR Congo", "USD"],
  ["DO", "República Dominicana", "Dominican Republic", "USD"],
  ["RW", "Ruanda", "Rwanda", "USD"],
  ["RO", "Rumania", "Romania", "EUR"],
  ["RU", "Rusia", "Russia", "USD"],
  ["WS", "Samoa", "Samoa", "USD"],
  ["KN", "San Cristóbal y Nieves", "Saint Kitts and Nevis", "USD"],
  ["SM", "San Marino", "San Marino", "EUR"],
  ["VC", "San Vicente y las Granadinas", "Saint Vincent and the Grenadines", "USD"],
  ["LC", "Santa Lucía", "Saint Lucia", "USD"],
  ["ST", "Santo Tomé y Príncipe", "Sao Tome and Principe", "USD"],
  ["SN", "Senegal", "Senegal", "USD"],
  ["RS", "Serbia", "Serbia", "EUR"],
  ["SC", "Seychelles", "Seychelles", "USD"],
  ["SL", "Sierra Leona", "Sierra Leone", "USD"],
  ["SG", "Singapur", "Singapore", "USD"],
  ["SY", "Siria", "Syria", "USD"],
  ["SO", "Somalia", "Somalia", "USD"],
  ["LK", "Sri Lanka", "Sri Lanka", "USD"],
  ["ZA", "Sudáfrica", "South Africa", "USD"],
  ["SD", "Sudán", "Sudan", "USD"],
  ["SS", "Sudán del Sur", "South Sudan", "USD"],
  ["SE", "Suecia", "Sweden", "EUR"],
  ["CH", "Suiza", "Switzerland", "CHF"],
  ["SR", "Surinam", "Suriname", "USD"],
  ["TH", "Tailandia", "Thailand", "USD"],
  ["TW", "Taiwán", "Taiwan", "USD"],
  ["TZ", "Tanzania", "Tanzania", "USD"],
  ["TJ", "Tayikistán", "Tajikistan", "USD"],
  ["TL", "Timor Oriental", "Timor-Leste", "USD"],
  ["TG", "Togo", "Togo", "USD"],
  ["TO", "Tonga", "Tonga", "USD"],
  ["TT", "Trinidad y Tobago", "Trinidad and Tobago", "USD"],
  ["TN", "Túnez", "Tunisia", "USD"],
  ["TM", "Turkmenistán", "Turkmenistan", "USD"],
  ["TR", "Turquía", "Turkey", "USD"],
  ["TV", "Tuvalu", "Tuvalu", "AUD"],
  ["UA", "Ucrania", "Ukraine", "EUR"],
  ["UG", "Uganda", "Uganda", "USD"],
  ["UY", "Uruguay", "Uruguay", "USD"],
  ["UZ", "Uzbekistán", "Uzbekistan", "USD"],
  ["VU", "Vanuatu", "Vanuatu", "USD"],
  ["VE", "Venezuela", "Venezuela", "USD"],
  ["VN", "Vietnam", "Vietnam", "USD"],
  ["YE", "Yemen", "Yemen", "USD"],
  ["DJ", "Yibuti", "Djibouti", "USD"],
  ["ZM", "Zambia", "Zambia", "USD"],
  ["ZW", "Zimbabue", "Zimbabwe", "USD"]
];

export const US_STATES = {
  AL: ["Alabama", 0.04], AK: ["Alaska", 0], AZ: ["Arizona", 0.025], AR: ["Arkansas", 0.039],
  CA: ["California", 0.06], CO: ["Colorado", 0.044], CT: ["Connecticut", 0.05], DE: ["Delaware", 0.052],
  FL: ["Florida", 0], GA: ["Georgia", 0.0539], HI: ["Hawaii", 0.065], ID: ["Idaho", 0.0569],
  IL: ["Illinois", 0.0495], IN: ["Indiana", 0.0305], IA: ["Iowa", 0.038], KS: ["Kansas", 0.052],
  KY: ["Kentucky", 0.04], LA: ["Louisiana", 0.03], ME: ["Maine", 0.058], MD: ["Maryland", 0.0475],
  MA: ["Massachusetts", 0.05], MI: ["Michigan", 0.0425], MN: ["Minnesota", 0.0535], MS: ["Mississippi", 0.044],
  MO: ["Missouri", 0.047], MT: ["Montana", 0.05], NE: ["Nebraska", 0.052], NV: ["Nevada", 0],
  NH: ["New Hampshire", 0], NJ: ["New Jersey", 0.055], NM: ["New Mexico", 0.049], NY: ["New York", 0.0585],
  NC: ["North Carolina", 0.0425], ND: ["North Dakota", 0.0195], OH: ["Ohio", 0.035], OK: ["Oklahoma", 0.0475],
  OR: ["Oregon", 0.075], PA: ["Pennsylvania", 0.0307], RI: ["Rhode Island", 0.0475], SC: ["South Carolina", 0.055],
  SD: ["South Dakota", 0], TN: ["Tennessee", 0], TX: ["Texas", 0], UT: ["Utah", 0.0455],
  VT: ["Vermont", 0.055], VA: ["Virginia", 0.05], WA: ["Washington", 0], WV: ["West Virginia", 0.048],
  WI: ["Wisconsin", 0.0465], WY: ["Wyoming", 0], DC: ["Washington D.C.", 0.06]
};

export const CAT_COLORS = {
  fixed: "#7851A9",
  variable: "#3b82f6",
  debt: "#f59e0b",
  savings: "#10b981"
};

export const I18N = {
  es: {
    sideSub: "Finanzas & Nómina",
    navSecMain: "Navegación",
    navSecTools: "Herramientas",
    sub: "Tu dinero, nómina y presupuestos en un solo lugar",
    navHome: "Inicio", navBudget: "Presupuesto", navHistory: "Registro por Fechas", navAnnual: "Reporte Anual",
    navRoom: "Sala Compartida", navTour: "Tour Interactivo", navInstall: "Instalar App", navSettings: "Configuración / Settings",
    saved: "Guardado local", saving: "Guardando localmente...", localSaved: "Guardado local",
    homeLatest: "Presupuesto Más Reciente", homeOpenBtn: "Abrir Presupuesto Completo", homeNewBtn: "Nuevo Corte",
    homeRoomBtn: "Sala Compartida", homeImportBtn: "Importar Respaldo / Excel",
    homeLblReal: "Fondos Reales", homeLblFree: "Balance Libre", homeRingSub: "Gastado",
    homeDistTitle: "Distribución del Corte Actual",
    homeEmptyTitle: "Aún no tienes presupuestos",
    homeEmptyDesc: "Crea tu primer presupuesto por fecha para calcular tus ingresos, registrar tus gastos y ver tu resumen aquí.",
    homeFirstBtn: "Crear Primer Presupuesto",
    budEmptyTitle: "Ningún presupuesto activo",
    budEmptyDesc: "Crea un corte nuevo para empezar a registrar tus ingresos, reglas fiscales y gastos.",
    lblActivePeriod: "Presupuesto Activo", btnNewCut: "Nuevo",
    lblPeriodTitle: "Nombre del Corte", phPeriodTitle: "Ej. Quincena Principal",
    lblPeriodDate: "Fecha del Corte",
    secPayrollTitle: "Calculadora de Ingresos, Reglas y Extras",
    lblSyncChk: "Sincronizar Neto", btnAddPerson: "Persona",
    subRegionTitle: "País y Moneda de este Corte",
    regionOverrideHint: "Hereda automáticamente tu país y moneda de Configuración. Cambia aquí solo si este corte específico es en otro país o divisa.",
    lblCountryRule: "País de Reglas (Este Corte)",
    lblBudgetCurr: "Moneda (Este Corte)",
    lblFxRate: "Tasa a Moneda Base (1 Corte = X Base)",
    secExtraTitle: "Ingresos Extra / Saldos / Reembolsos",
    btnAddExtra: "Añadir",
    secExtraSub: "Saldo previo en cuenta, deudas cobradas o bonos",
    kpiProjLbl: "Fondos Proyectados", kpiProjSub: "Nómina + extra estimado",
    kpiRealLbl: "Fondos Reales (Banco)", kpiRealSubDefault: "Depósito recibido + extras",
    kpiSpentLbl: "Gasto Real",
    kpiFreeLbl: "Balance Libre", kpiFreeSub: "vs. Fondos Reales",
    secSplitTitle: "Reparto de Responsabilidad",
    secSplitSub: "Divide los gastos compartidos según los ingresos activos",
    optBaseBud: "Sobre Presupuestado", optBaseReal: "Sobre Gastado Real",
    btnSplitProp: "Proporcional al Ingreso", btnSplitEq: "50% / 50%", btnSplitCust: "Manual %",
    tabAll: "Todas", tabFixed: "1. Fijos", tabVar: "2. Variables", tabDebt: "3. Deudas", tabSav: "4. Ahorros",
    btnExpAll: "Expandir", btnColAll: "Contraer",
    resSecTitle: "Resultados y Avance por Categoría",
    resSecSub: "Doble anillo comparativo: Proyectado / Plan (exterior) vs. Gasto Real (interior)",
    donutCenterLbl: "Gastado",
    donutOuterLbl: "Exterior: Plan / Proy.",
    donutInnerLbl: "Interior: Real",
    donutLegendColHdr: "Real / Proyectado",
    donutNoEntries: "Sin registros aún",
    donutOverTag: "Excedido",
    sumProjFunds: "Fondos Proyectados",
    sumProjSub: "Nómina esperada + extra est.",
    sumActFunds: "Fondos Reales",
    sumVsProj: "vs. proyectado",
    sumBudgeted: "Presupuestado",
    sumBudgetedSub: "Asignaciones planeadas",
    sumActSpend: "Gasto Real",
    sumActSpendSub: "Registrado / comprometido",
    sumRemPlan: "Restante vs. Plan",
    sumRemPlanSub: "Presupuestado − Gasto Real",
    sumFreeBal: "Balance Libre",
    sumFreeBalSub: "Fondos Reales − Gasto Real",
    sumSavRate: "Tasa de Ahorro",
    sumSavRateEmpty: "Sin fondos reales aún",
    sumVarStatus: "Variación / Estado",
    statusUnderPlan: "Bajo el plan",
    statusOnPlan: "En plan",
    statusOverPlan: "Sobre el plan",
    statusNoPlan: "Sin plan",
    subTabOverview: "Resumen y Fondos",
    subTabExpenses: "Gastos y Reparto",
    subTabInsights: "Análisis",
    stickyActFunds: "Fondos",
    stickyActSpend: "Gastado",
    stickyFreeBal: "Libre",
    insightsNotesTitle: "Notas de Comparación Rápida",
    insightsNotesSub: "Lectura rápida de tu corte frente al plan y los fondos reales",
    summaryGridCaption: "Las métricas de gasto y variación reflejan los registros de Gastos y Reparto.",
    histTitle: "Registro por Fechas", btnHistAnnual: "Reporte Completo", btnHistNew: "Nuevo Corte",
    phHistSearch: "Buscar por fecha, mes (ej. Diciembre) o nombre...",
    optSortDate: "Fecha", optSortName: "Nombre", optSortAmount: "Monto", lblHistDetails: "Detalles",
    histEmptyTitle: "Aún no hay presupuestos registrados",
    histEmptyDesc: "Cuando crees tu primer presupuesto por fecha aparecerá listado aquí.",
    histSelect: "Seleccionar", histCancel: "Cancelar", histSelectAll: "Seleccionar todo", histDeselectAll: "Deseleccionar todo",
    histDeleteSel: "Eliminar seleccionados",
    emptyEarners: "Sin personas añadidas en este presupuesto",
    btnEmptyAddPerson: "Añadir Persona",
    setModTitle: "Configuración",
    setModSub: "Preferencias generales, apariencia y respaldos",
    setBackApp: "Volver",
    setBackCats: "Configuración",
    setCatRegionTitle: "Región e Idioma",
    setCatAppearanceTitle: "Apariencia y Tema",
    setCatFilesTitle: "Archivos y Respaldos",
    setCatFilesSub: "Importar Excel/CSV/JSON, exportar o compartir plantilla",
    setCatSystemTitle: "Sistema y Datos",
    setCatSystemSub: "Restaurar ajustes o borrar datos financieros",
    setGrpRegion: "País y Moneda Predeterminados",
    setRegionDesc: "Todos los presupuestos nuevos heredarán este país de reglas y moneda automáticamente (puedes cambiarlo en cortes individuales si lo necesitas).",
    lblDefaultCountry: "País por Defecto", lblDefaultCurrency: "Moneda por Defecto",
    setGrpLang: "Idioma / Language",
    setGrpTheme: "Tema de Apariencia",
    setThemeDesc: "Se guarda automáticamente en este dispositivo con contraste optimizado en textos y tarjetas.",
    btnThemeLight: "Claro Original", btnThemeCream: "Crema Cálido", btnThemeDark: "Oscuro", btnThemeMidnight: "Medianoche",
    setGrpAccent: "Color de acento (10 opciones)",
    setGrpData: "Centro de Archivos y Respaldos",
    setDataHelperTxt: "Importa respaldos previos de NoxBudget (.json) o libros de Excel y CSV (.xlsx, .xls, .csv) con vista previa, exporta tus cuentas o comparte una copia en blanco.",
    btnImpJson: "Importar (.xlsx / .xls / .csv / .json)", btnExpJson: "Respaldo JSON",
    btnExpCsv: "Exportar para Excel (CSV)", btnShareClean: "Plantilla Limpia (.html)",
    setGrpReset: "Limpieza y Ajustes",
    setResetDesc: "Devuelve el idioma, país predeterminado, tema y color de acento a sus valores iniciales sin afectar tus presupuestos.",
    setDangerDesc: "Elimina permanentemente todos tus presupuestos, ingresos y gastos registrados en este navegador.",
    btnResetSettings: "Restaurar Ajustes", btnDeleteData: "Borrar Todos los Datos",
    delPeriodTitle: "Eliminar Corte",
    delPeriodWarnTitle: "¿Confirmas eliminar este corte?",
    delPeriodWarnDesc: "Esta acción eliminará permanentemente el presupuesto activo con todas sus partidas, compras e ingresos registrados.",
    btnConfirmDelPeriod: "Eliminar Corte",
    delDataTitle: "Borrar Todos los Datos",
    delDataWarnTitle: "Advertencia: Esta acción no se puede deshacer",
    delDataWarnDesc: "Se eliminarán permanentemente todos los presupuestos por fecha, cálculos de nómina, ingresos extra, recibos y gastos registrados. Tus preferencias de idioma, tema, país y color se conservarán.",
    delDataPrompt: "Escribe BORRAR para confirmar:",
    rstSetTitle: "Restaurar Ajustes",
    rstSetDesc: "Esto devolverá el idioma, país predeterminado, tema, color de acento y paneles contraídos a sus valores iniciales. Todos tus presupuestos y registros de nómina permanecerán intactos.",
    roomModTitle: "Sala Compartida",
    roomModIntro: "Genera un código identificador de sala y un enlace local para coordinar un presupuesto en pareja o familia compartiendo tus respaldos JSON o plantillas HTML.",
    roomActiveLbl: "Sala Activa (Local)",
    roomStatusDetail: "Identificador guardado en este navegador",
    btnCopyRoomLink: "Copiar Enlace", btnLeaveRoom: "Salir de Sala",
    roomStep1Lbl: "1. Crear nueva sala", btnCreateRoom: "Generar Código de Sala",
    roomStep2Lbl: "2. Unirse con un código", btnJoinRoom: "Unirse",
    shareModTitle: "Compartir NoxBudget en Blanco",
    shareModDesc: "Descarga una copia limpia de NoxBudget.html completamente en $0.00, sin tus datos personales, lista para enviar a un amigo o familiar.",
    btnDownloadTemplate: "Descargar Plantilla Limpia (.html)",
    installModTitle: "Instalar NoxBudget como App",
    installNowBtn: "Instalar NoxBudget ahora",
    installAlreadyTxt: "NoxBudget ya está instalada en este dispositivo.",
    installSuccessToast: "NoxBudget instalada correctamente",
    installAndroidTxt: "Android (Opera / Chrome): Toca el menú ⋮ y selecciona \"Añadir a pantalla de inicio\" o \"Instalar aplicación\".",
    installIosTxt: "iPhone (Safari): Toca el botón Compartir abajo y elige \"Añadir a pantalla de inicio\".",
    impModTitle: "Vista Previa de Importación (Excel / CSV)",
    impTargetModeLbl: "Destino de los datos",
    impTargetPerSheet: "1 corte por cada pestaña",
    impTargetNew: "Unir todo en un nuevo corte",
    impTargetActive: "Agregar al corte activo",
    impCutTitleLbl: "Nombre del corte",
    impCutDateLbl: "Fecha del corte",
    impSheetsTitle: "Pestañas detectadas (elige cuáles cargar)",
    impSheetsAll: "Todas",
    impSheetsNone: "Ninguna",
    impThBudgeted: "Proy. / Presup.",
    impThReal: "Real / Banco",
    impBulkIncome: "Visibles → Ingreso",
    impBulkExpense: "Visibles → Gasto",
    impBulkSkip: "Omitir visibles",
    impConfirmBtn: "Cargar Seleccionados",
    cancel: "Cancelar",
    cat_fixed: "Gastos Fijos", cat_variable: "Gastos Variables", cat_debt: "Deudas y Créditos", cat_savings: "Ahorros e Inversión",
    onbTitle: "Bienvenido a NoxBudget",
    onbSub: "Antes de empezar, elige tu idioma, país fiscal y moneda predeterminada.",
    onbLangLbl: "Idioma preferido",
    onbCountryLbl: "País de reglas fiscales",
    onbCountryPh: "— Selecciona tu país —",
    onbCurrencyLbl: "Moneda por defecto",
    onbCurrencyPh: "— Selecciona tu moneda —",
    onbHint: "Podrás cambiar estas preferencias en cualquier momento desde Configuración.",
    onbStartBtn: "Comenzar a usar NoxBudget",
    onbUnselected: "Sin configurar"
  },
  en: {
    sideSub: "Finance & Payroll",
    navSecMain: "Navigation",
    navSecTools: "Tools",
    sub: "Your money, payroll and budgets in one place",
    navHome: "Home", navBudget: "Budget", navHistory: "History by Date", navAnnual: "Annual Report",
    navRoom: "Shared Room", navTour: "Interactive Tour", navInstall: "Install App", navSettings: "Settings / Configuración",
    saved: "Saved locally", saving: "Saving locally...", localSaved: "Saved locally",
    homeLatest: "Most Recent Budget", homeOpenBtn: "Open Full Budget", homeNewBtn: "New Period",
    homeRoomBtn: "Shared Room", homeImportBtn: "Import Backup / Excel",
    homeLblReal: "Actual Funds", homeLblFree: "Free Balance", homeRingSub: "Spent",
    homeDistTitle: "Current Period Breakdown",
    homeEmptyTitle: "No budgets yet",
    homeEmptyDesc: "Create your first dated budget to calculate your income, track expenses, and view your summary here.",
    homeFirstBtn: "Create First Budget",
    budEmptyTitle: "No active budget",
    budEmptyDesc: "Create a new period to start tracking your income, tax rules, and expenses.",
    lblActivePeriod: "Active Budget", btnNewCut: "New",
    lblPeriodTitle: "Period Name", phPeriodTitle: "e.g. Main Paycheck",
    lblPeriodDate: "Period Date",
    secPayrollTitle: "Income, Tax Rules & Extras Calculator",
    lblSyncChk: "Sync Net Pay", btnAddPerson: "Person",
    subRegionTitle: "Period Country & Currency",
    regionOverrideHint: "Automatically inherits your country and currency from Settings. Change here only if this specific period uses another country or currency.",
    lblCountryRule: "Tax Rule Country (This Period)",
    lblBudgetCurr: "Currency (This Period)",
    lblFxRate: "Base Currency Rate (1 Period = X Base)",
    secExtraTitle: "Extra Income / Balances / Reimbursements",
    btnAddExtra: "Add",
    secExtraSub: "Previous bank balance, repaid debts, or bonuses",
    kpiProjLbl: "Projected Funds", kpiProjSub: "Expected payroll + est. extra",
    kpiRealLbl: "Actual Funds (Bank)", kpiRealSubDefault: "Received deposit + extras",
    kpiSpentLbl: "Actual Spend",
    kpiFreeLbl: "Free Balance", kpiFreeSub: "vs. Actual Funds",
    secSplitTitle: "Expense Responsibility Split",
    secSplitSub: "Divide shared expenses based on active earners' income",
    optBaseBud: "Based on Budgeted", optBaseReal: "Based on Actual Spent",
    btnSplitProp: "Proportional to Income", btnSplitEq: "50% / 50%", btnSplitCust: "Custom %",
    tabAll: "All", tabFixed: "1. Fixed", tabVar: "2. Variable", tabDebt: "3. Debt", tabSav: "4. Savings",
    btnExpAll: "Expand", btnColAll: "Collapse",
    resSecTitle: "Category Results & Progress",
    resSecSub: "Dual ring view: Projected / Plan (outer) vs. Actual Spend (inner)",
    donutCenterLbl: "Spent",
    donutOuterLbl: "Outer: Plan / Proj.",
    donutInnerLbl: "Inner: Actual",
    donutLegendColHdr: "Actual / Projected",
    donutNoEntries: "No entries yet",
    donutOverTag: "Over plan",
    sumProjFunds: "Projected Funds",
    sumProjSub: "Expected paycheck + est. extra",
    sumActFunds: "Actual Funds",
    sumVsProj: "vs. projected",
    sumBudgeted: "Budgeted",
    sumBudgetedSub: "Planned category allocations",
    sumActSpend: "Actual Spend",
    sumActSpendSub: "Recorded / committed",
    sumRemPlan: "Remaining vs. Plan",
    sumRemPlanSub: "Budgeted − Actual Spend",
    sumFreeBal: "Free Balance",
    sumFreeBalSub: "Actual Funds − Actual Spend",
    sumSavRate: "Savings Rate",
    sumSavRateEmpty: "No actual funds yet",
    sumVarStatus: "Variance / Status",
    statusUnderPlan: "Under Plan",
    statusOnPlan: "On Plan",
    statusOverPlan: "Over Plan",
    statusNoPlan: "No Plan",
    subTabOverview: "Overview & Funds",
    subTabExpenses: "Expenses & Split",
    subTabInsights: "Insights",
    stickyActFunds: "Actual",
    stickyActSpend: "Spent",
    stickyFreeBal: "Free",
    insightsNotesTitle: "Quick Comparison Notes",
    insightsNotesSub: "Live takeaway comparing this period against plan and actual funds",
    summaryGridCaption: "Spend and variance metrics reflect entries from Expenses & Split.",
    histTitle: "History by Date", btnHistAnnual: "Full Report", btnHistNew: "New Period",
    phHistSearch: "Search by date, month (e.g. December) or name...",
    optSortDate: "Date", optSortName: "Name", optSortAmount: "Amount", lblHistDetails: "Details",
    histEmptyTitle: "No budgets recorded yet",
    histEmptyDesc: "Once you create your first dated budget it will appear listed here.",
    histSelect: "Select", histCancel: "Cancel", histSelectAll: "Select all", histDeselectAll: "Deselect all",
    histDeleteSel: "Delete selected",
    emptyEarners: "No people added to this budget yet",
    btnEmptyAddPerson: "Add Person",
    setModTitle: "Settings",
    setModSub: "General preferences, appearance, and backups",
    setBackApp: "Back",
    setBackCats: "Settings",
    setCatRegionTitle: "Region & Language",
    setCatAppearanceTitle: "Appearance & Theme",
    setCatFilesTitle: "Files & Backups",
    setCatFilesSub: "Import Excel/CSV/JSON, export backups, or blank template",
    setCatSystemTitle: "System & Data",
    setCatSystemSub: "Restore settings or wipe financial records",
    setGrpRegion: "Default Country & Currency",
    setRegionDesc: "All new budgets automatically inherit this tax country and currency (you can override individual periods anytime).",
    lblDefaultCountry: "Default Country", lblDefaultCurrency: "Default Currency",
    setGrpLang: "Language / Idioma",
    setGrpTheme: "Appearance Theme",
    setThemeDesc: "Automatically saved on this device with balanced high-contrast surfaces and text.",
    btnThemeLight: "Original Light", btnThemeCream: "Warm Cream", btnThemeDark: "Dark", btnThemeMidnight: "Midnight",
    setGrpAccent: "Accent Color (10 options)",
    setGrpData: "Files & Backup Center",
    setDataHelperTxt: "Import previous NoxBudget backups (.json) or Excel & CSV spreadsheets (.xlsx, .xls, .csv) with row preview, export your records, or share a blank copy.",
    btnImpJson: "Import (.xlsx / .xls / .csv / .json)", btnExpJson: "JSON Backup",
    btnExpCsv: "Export for Excel (CSV)", btnShareClean: "Blank Template (.html)",
    setGrpReset: "Reset & Data Cleanup",
    setResetDesc: "Restores language, default country, theme, and accent color to defaults without touching your budgets.",
    setDangerDesc: "Permanently deletes all your budgets, income records, and expenses stored in this browser.",
    btnResetSettings: "Reset Settings", btnDeleteData: "Delete All Data",
    delPeriodTitle: "Delete Period",
    delPeriodWarnTitle: "Confirm period deletion?",
    delPeriodWarnDesc: "This will permanently delete the active budget period along with all its items, purchases, and recorded income.",
    btnConfirmDelPeriod: "Delete Period",
    delDataTitle: "Delete All Data",
    delDataWarnTitle: "Warning: This action cannot be undone",
    delDataWarnDesc: "All dated budgets, payroll calculations, extra income, paystubs, and expense records will be permanently deleted. Your language, theme, default country, and color preferences will be preserved.",
    delDataPrompt: "Type DELETE to confirm:",
    rstSetTitle: "Reset Settings",
    rstSetDesc: "This will restore language, default country, theme, accent color, and collapsed panels to their defaults. All your budgets and payroll records will remain untouched.",
    roomModTitle: "Shared Room",
    roomModIntro: "Generate a local room code and identifier link to coordinate a joint budget with a partner or family by sharing JSON backups or HTML templates.",
    roomActiveLbl: "Active Room (Local)",
    roomStatusDetail: "Room identifier saved in this browser",
    btnCopyRoomLink: "Copy Link", btnLeaveRoom: "Leave Room",
    roomStep1Lbl: "1. Create new room", btnCreateRoom: "Generate Room Code",
    roomStep2Lbl: "2. Join with a code", btnJoinRoom: "Join",
    shareModTitle: "Share Blank NoxBudget",
    shareModDesc: "Download a clean copy of NoxBudget.html completely at $0.00, with no personal data, ready to send to a friend or family member.",
    btnDownloadTemplate: "Download Blank Template (.html)",
    installModTitle: "Install NoxBudget as App",
    installNowBtn: "Install NoxBudget now",
    installAlreadyTxt: "NoxBudget is already installed on this device.",
    installSuccessToast: "NoxBudget installed successfully",
    installAndroidTxt: "Android (Opera / Chrome): Tap the ⋮ menu and select \"Add to Home screen\" or \"Install app\".",
    installIosTxt: "iPhone (Safari): Tap the Share button below and choose \"Add to Home Screen\".",
    impModTitle: "Import Preview (Excel / CSV)",
    impTargetModeLbl: "Destination",
    impTargetPerSheet: "Each sheet as a separate period",
    impTargetNew: "Combine all into one new period",
    impTargetActive: "Append to active period",
    impCutTitleLbl: "Period name",
    impCutDateLbl: "Period date",
    impSheetsTitle: "Detected sheets (choose which to load)",
    impSheetsAll: "All",
    impSheetsNone: "None",
    impThBudgeted: "Proj. / Budget",
    impThReal: "Actual / Bank",
    impBulkIncome: "Visible → Income",
    impBulkExpense: "Visible → Expense",
    impBulkSkip: "Skip visible",
    impConfirmBtn: "Load Selected",
    cancel: "Cancel",
    cat_fixed: "Fixed Expenses", cat_variable: "Variable Expenses", cat_debt: "Debt & Credit", cat_savings: "Savings & Investing",
    onbTitle: "Welcome to NoxBudget",
    onbSub: "Before getting started, choose your language, tax country, and default currency.",
    onbLangLbl: "Preferred Language",
    onbCountryLbl: "Tax Rule Country",
    onbCountryPh: "— Select your country —",
    onbCurrencyLbl: "Default Currency",
    onbCurrencyPh: "— Select your currency —",
    onbHint: "You can update these preferences anytime from Settings.",
    onbStartBtn: "Start using NoxBudget",
    onbUnselected: "Not set"
  }
};

export const TOUR_STEPS = {
  es: [
    {
      id: "menu-periods-backups",
      view: "budget",
      prepare: "sidebar",
      selectors: ["#appSidebar", "#tourCardPeriod"],
      title: "1. Menú, Cortes y Respaldos",
      desc: "Desde el menú lateral de NoxBudget navegas entre Inicio, Presupuesto, Registro y Reporte Anual, cambias de corte, exportas o importas respaldos (JSON/Excel/CSV), ajustas tema o moneda e instalas la app (PWA). Al hacer scroll aparece un botón flotante arriba a la izquierda para reabrirlo."
    },
    {
      id: "payroll-calculator",
      view: "budget",
      prepare: "payroll",
      selectors: ["#tourCardPayroll"],
      title: "2. Calculadora de Nómina",
      desc: "Añade personas y configura horas (en decimal como 42.5 o en formato HH:MM), tarifa por hora o salario fijo, propinas y bonos (fijos o por unidad), W-4, impuestos estimados y el campo de Ingreso Real."
    },
    {
      id: "extra-income-funds",
      view: "budget",
      prepare: "extra",
      selectors: ["#tourCardKpis", "#tourCardExtra"],
      title: "3. Ingresos Extra y Fondos Disponibles",
      desc: "Registra ingresos extra o saldos previos arriba y marca si ya entraron al banco. Aquí comparas Fondos Proyectados (lo esperado total) frente a Fondos Reales (Banco) ya disponibles."
    },
    {
      id: "categories-headers-summary",
      view: "budget",
      prepare: "category-header",
      selectors: ['[data-block-card="fixed"] .block-head', "#tourCardBlocks"],
      title: "4. Categorías, Cabeceras y Resumen",
      desc: "Organiza tu presupuesto en Gastos Fijos, Variables, Deudas y Ahorros. Cada cabecera incluye el botón + Gasto y el recuadro resumen a la derecha (Gastado / Presupuestado) que actualiza en tiempo real cuánto llevas ejecutado frente al total de la sección."
    },
    {
      id: "collapse-controls",
      view: "budget",
      prepare: "collapse-controls",
      selectors: ['[data-block-card="fixed"] [data-action="toggle-cat-cards"]', '[data-block-card="fixed"] .block-head .chev-btn', "#tourCardBlocks"],
      title: "5. Controles de Contraer / Expandir",
      desc: "Tienes tres niveles de orden visual: la flecha junto al título pliega toda la categoría, «Contraer gastos / Expandir gastos» compacta todas sus tarjetas a la vez y la flecha superior izquierda de cada tarjeta pliega un gasto individual."
    },
    {
      id: "expense-card-summary",
      view: "budget",
      prepare: "expense-card",
      selectors: ['[data-block-card="fixed"] [data-item-card]', '[data-item-card]', '[data-block-card="fixed"]'],
      title: "6. Tarjetas de Gasto y Resumen Individual",
      desc: "En cada partida marcas el checkbox de pagado, editas el nombre, defines Presupuestado y Real, asignas un Responsable y ves el recuadro resumen individual junto al responsable (y en la barra superior al contraer) para medir su avance frente al plan."
    },
    {
      id: "pin-frequency",
      view: "budget",
      prepare: "pin-panel",
      selectors: ["[data-pin-panel]", "[data-pin-btn]", "[data-item-card]"],
      title: "7. Botón de Fijado / Pin y Frecuencia",
      desc: "Toca el botón de Pin junto al nombre para abrir «Frecuencia de Pin» justo debajo: elige «Cada corte» para copiarlo en cada presupuesto nuevo, «Mensual el día X» para controlar fechas de vencimiento y reservas, o «Desfijar»."
    },
    {
      id: "itemized-purchases",
      view: "budget",
      prepare: "purchases",
      selectors: ['[data-purchases-collapse]:not(.is-collapsed)', ".expense-purchases-section", '[data-action="add-purchase"]', "#tourCardBlocks"],
      title: "8. Compras Individuales dentro de un Gasto",
      desc: "Usa + Compra para registrar varios recibos o compras dentro de una misma partida (como supermercado o gasolina). Puedes desplegar o contraer «Compras Registradas» y su suma alimenta automáticamente el campo Real (Auto)."
    },
    {
      id: "savings-and-fab",
      view: "budget",
      prepare: "savings-and-fab",
      selectors: ['[data-block-card="savings"]', "#tourCardBlocks"],
      secondarySelectors: ["#fabAddBtn"],
      hudPosition: "top",
      title: "9. Ahorros y Acceso Rápido (+)",
      desc: "En Ahorros diferencias entre «Aporte» (dinero que apartas) y «Retiro / Gasto desde ahorro» (uso de ahorro previo sin inflar tus gastos ordinarios). Además, al bajar aparece el botón flotante (+) abajo a la derecha para añadir gastos rápido a cualquier categoría."
    },
    {
      id: "final-chart-summary",
      view: "budget",
      prepare: "results",
      selectors: ["#tourCardResults", "#finalMetricsStrip"],
      hudPosition: "top",
      title: "10. Gráfica y Resumen Final",
      desc: "Al final revisas el avance por categoría, la gráfica circular con el monto Restante y las 3 filas de cierre de NoxBudget: Total Presupuestado, Total Gastado, Restante, Variación vs. Plan, Tasa de Ahorro y Balance Libre."
    }
  ],
  en: [
    {
      id: "menu-periods-backups",
      view: "budget",
      prepare: "sidebar",
      selectors: ["#appSidebar", "#tourCardPeriod"],
      title: "1. Menu, Periods & Backups",
      desc: "Use the NoxBudget sidebar to switch between Home, Budget, History, and Annual Report, create or switch cuts, import/export backups (JSON/Excel/CSV), adjust theme or currency, and install the PWA. When scrolling, a top-left floating button lets you reopen it anytime."
    },
    {
      id: "payroll-calculator",
      view: "budget",
      prepare: "payroll",
      selectors: ["#tourCardPayroll"],
      title: "2. Payroll Calculator",
      desc: "Add earners and set hours (decimal like 42.5 or HH:MM), hourly rate or fixed salary, tips & bonuses (fixed or per-unit), W-4 tax withholding rules, and your Actual Income field."
    },
    {
      id: "extra-income-funds",
      view: "budget",
      prepare: "extra",
      selectors: ["#tourCardKpis", "#tourCardExtra"],
      title: "3. Extra Income & Available Funds",
      desc: "Log extra income or prior balances above and mark whether they are already in the bank. Here you compare total Projected Funds against Actual Funds (Bank) currently available."
    },
    {
      id: "categories-headers-summary",
      view: "budget",
      prepare: "category-header",
      selectors: ['[data-block-card="fixed"] .block-head', "#tourCardBlocks"],
      title: "4. Categories, Headers & Summary Badge",
      desc: "Organize spending across Fixed, Variable, Debt, and Savings. Each header includes + Expense and the right-aligned summary badge (Spent / Budgeted) updating real spending against the category budget in real time."
    },
    {
      id: "collapse-controls",
      view: "budget",
      prepare: "collapse-controls",
      selectors: ['[data-block-card="fixed"] [data-action="toggle-cat-cards"]', '[data-block-card="fixed"] .block-head .chev-btn', "#tourCardBlocks"],
      title: "5. Collapse & Expand Controls",
      desc: "Three clean folding levels: the chevron beside the title folds the entire category, «Collapse expenses / Expand expenses» compacts all cards in that section, and the top-left chevron on each card collapses an individual item."
    },
    {
      id: "expense-card-summary",
      view: "budget",
      prepare: "expense-card",
      selectors: ['[data-block-card="fixed"] [data-item-card]', '[data-item-card]', '[data-block-card="fixed"]'],
      title: "6. Expense Cards & Item Summary",
      desc: "On every card you check off paid items, name the expense, set Budgeted and Actual amounts, assign an Owner, and track the item summary badge beside Owner (also shown when collapsed) against its planned budget."
    },
    {
      id: "pin-frequency",
      view: "budget",
      prepare: "pin-panel",
      selectors: ["[data-pin-panel]", "[data-pin-btn]", "[data-item-card]"],
      title: "7. Recurring Pin & Frequency",
      desc: "Tap the Pin button beside the expense name to open «Recurring Pin» right below it: pick «Every period» to copy it into new cuts, «Monthly on day X» to track due dates and reserves, or «Unpin»."
    },
    {
      id: "itemized-purchases",
      view: "budget",
      prepare: "purchases",
      selectors: ['[data-purchases-collapse]:not(.is-collapsed)', ".expense-purchases-section", '[data-action="add-purchase"]', "#tourCardBlocks"],
      title: "8. Itemized Purchases inside an Expense",
      desc: "Tap + Purchase to log multiple receipts inside a single item (such as groceries or gas). Expand or collapse «Itemized Purchases» anytime and their total automatically fills Actual (Auto)."
    },
    {
      id: "savings-and-fab",
      view: "budget",
      prepare: "savings-and-fab",
      selectors: ['[data-block-card="savings"]', "#tourCardBlocks"],
      secondarySelectors: ["#fabAddBtn"],
      hudPosition: "top",
      title: "9. Savings Flow & Quick-Add (+)",
      desc: "In Savings, separate «Deposit to savings» from «Withdrawal / Spend» (using existing savings without inflating ordinary period spending). As you scroll down, the bottom-right (+) button lets you quick-add expenses to any category."
    },
    {
      id: "final-chart-summary",
      view: "budget",
      prepare: "results",
      selectors: ["#tourCardResults", "#finalMetricsStrip"],
      hudPosition: "top",
      title: "10. Final Chart & Summary",
      desc: "Review category progress bars, the donut chart including Remaining budget, and the 3 NoxBudget closing rows: Total Budgeted, Total Spent, Remaining, Plan Variance, Savings Rate, and Free Balance."
    }
  ]
};

export function resolveTourTargetSelector(selectors, existsFn) {
  if (!Array.isArray(selectors) || typeof existsFn !== "function") return null;
  for (let i = 0; i < selectors.length; i++) {
    const sel = selectors[i];
    if (typeof sel === "string" && sel.trim() && existsFn(sel)) {
      return sel;
    }
  }
  return null;
}

export function getTourStepConfig(lang, stepIndex) {
  const steps = TOUR_STEPS[lang === "en" ? "en" : "es"] || TOUR_STEPS.es;
  const total = steps.length;
  const clamped = total > 0 ? Math.max(0, Math.min(total - 1, Math.floor(Number(stepIndex) || 0))) : 0;
  return {
    step: steps[clamped] || null,
    index: clamped,
    total,
    isFirst: clamped === 0,
    isLast: total > 0 && clamped === total - 1
  };
}

export function trKey(k, lang) {
  const l = lang === "en" ? "en" : "es";
  return (I18N[l] && I18N[l][k]) || k;
}

export function num(v) {
  if (typeof v === "number") return isFinite(v) ? v : 0;
  let raw = String(v == null ? "" : v).trim();
  if (!raw) return 0;
  // Strip currency word prefixes followed by whitespace (e.g. "Bs. 32,11", "S/. 10,50")
  raw = raw.replace(/^[A-Za-z]{1,4}[./]{1,2}\s+/, "");
  const stripped = raw.replace(/^[^0-9.,+-]+/, "").replace(/[^0-9.,]+$/, "");
  if (!stripped) return 0;
  const neg = stripped.startsWith("-");
  let s = stripped.replace(/[^0-9.,]/g, "");
  if (!s) return 0;

  const lastComma = s.lastIndexOf(",");
  const lastDot = s.lastIndexOf(".");

  if (lastComma !== -1 && lastDot !== -1) {
    // Both separators present: whichever appears last is the decimal separator.
    if (lastComma > lastDot) {
      s = s.replace(/\./g, "").replace(",", ".");
    } else {
      s = s.replace(/,/g, "");
    }
  } else if (lastComma !== -1) {
    const commaCount = (s.match(/,/g) || []).length;
    const decPart = s.slice(lastComma + 1);
    const isStrictThousands = commaCount >= 2
      ? /^\d{1,3}(,\d{3})+$/.test(s)
      : /^[1-9]\d{0,2},\d{3}$/.test(s);
    if (isStrictThousands) {
      s = s.replace(/,/g, "");
    } else if (commaCount === 1) {
      s = s.replace(",", ".");
    } else {
      const intPart = s.slice(0, lastComma).replace(/,/g, "");
      s = `${intPart}.${decPart}`;
    }
  } else if (lastDot !== -1) {
    const dotCount = (s.match(/\./g) || []).length;
    if (dotCount >= 2) {
      if (/^\d{1,3}(\.\d{3})+$/.test(s)) {
        s = s.replace(/\./g, "");
      } else {
        const intPart = s.slice(0, lastDot).replace(/\./g, "");
        s = `${intPart}.${s.slice(lastDot + 1)}`;
      }
    }
  }

  const n = parseFloat(neg ? `-${s}` : s);
  return isFinite(n) ? n : 0;
}

/**
 * Parses worked hours written either as decimal (e.g. "42.60") or HH:MM / HH:MM:SS (e.g. "42:36").
 */
export function parseHours(v) {
  if (typeof v === "number") return isFinite(v) && v > 0 ? v : 0;
  const s = String(v || "").trim();
  if (!s) return 0;
  if (s.includes(":")) {
    const parts = s.split(":");
    const h = Math.max(0, num(parts[0]));
    const m = Math.max(0, num(parts[1]));
    const sec = parts.length > 2 ? Math.max(0, num(parts[2])) : 0;
    return h + (m / 60) + (sec / 3600);
  }
  const n = num(s);
  return n > 0 ? n : 0;
}

export function esc(s) {
  return String(s == null ? "" : s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/**
 * Returns local calendar date as YYYY-MM-DD (never UTC-shifted).
 */
export function getLocalTodayISO(dateObj = new Date()) {
  const year = dateObj.getFullYear();
  const month = String(dateObj.getMonth() + 1).padStart(2, "0");
  const day = String(dateObj.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function formatNaturalDate(isoDate, style, lang = "es") {
  if (!isoDate) return lang === "en" ? "No date" : "Sin fecha";
  const m = String(isoDate).trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return String(isoDate);
  const year = m[1];
  const monthIdx = parseInt(m[2], 10) - 1;
  const dayNum = parseInt(m[3], 10);
  const dayPad = m[3];
  const monthPad = m[2];
  const isEn = lang === "en";

  if (style === "short") {
    const monthsShortEs = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];
    const monthsShortEn = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    if (isEn) return `${monthsShortEn[monthIdx] || monthPad} ${dayNum}, ${year}`;
    return `${dayNum} ${monthsShortEs[monthIdx] || monthPad} ${year}`;
  }
  return isEn ? `${monthPad}/${dayPad}/${year}` : `${dayPad}/${monthPad}/${year}`;
}

export function formatMonthLabel(ymKey, lang = "es") {
  if (!ymKey || ymKey === "sin-fecha") return lang === "en" ? "Undated" : "Sin fecha";
  const parts = ymKey.split("-");
  const y = parts[0] || "";
  const m = parseInt(parts[1], 10) || 1;
  const monthsEs = ["Enero", "Febrero", "Marzo", "Abril", "Mayo", "Junio", "Julio", "Agosto", "Septiembre", "Octubre", "Noviembre", "Diciembre"];
  const monthsEn = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
  const mName = (lang === "en" ? monthsEn[m - 1] : monthsEs[m - 1]) || ymKey;
  return `${mName} ${y}`;
}

export function getCountryName(code, lang = "es") {
  if (!code) return "";
  const isEn = lang === "en";
  if (code === "INTL") return isEn ? "International / Custom" : "Internacional / Personalizado";
  const found = ALL_WORLD_COUNTRIES.find((c) => c[0] === code);
  if (found) return isEn ? found[2] : found[1];
  const pin = PINNED_COUNTRIES.find((c) => c.code === code);
  if (pin) return isEn ? pin.en : pin.es;
  return code;
}

export function getCountryDefaultCurrency(code) {
  const found = ALL_WORLD_COUNTRIES.find((c) => c[0] === code);
  return found ? found[3] : "USD";
}

export function effectiveCountry(p, defaultCountry = "US") {
  if (p && p.countryRule) return p.countryRule;
  return defaultCountry || "US";
}

export function effectiveCurrency(p, defaultCurrency = "USD") {
  if (p && p.currency) return p.currency;
  return defaultCurrency || "USD";
}

export function currInfo(p, defaultCurrency = "USD") {
  const code = effectiveCurrency(p, defaultCurrency);
  return (code && CURRENCIES[code]) ? CURRENCIES[code] : { sym: "$", code: code || "USD" };
}

export function money(val, p, defaultCurrency = "USD") {
  const c = currInfo(p, defaultCurrency);
  return c.sym + num(val).toFixed(2);
}

export function baseMoney(val, defaultCurrency = "USD") {
  const baseCode = defaultCurrency || "USD";
  const c = CURRENCIES[baseCode] || { sym: "$", code: baseCode };
  return c.sym + num(val).toFixed(2);
}

export function toBaseCurrency(amount, p, defaultCurrency = "USD") {
  const val = num(amount);
  const effCurr = effectiveCurrency(p, defaultCurrency);
  const baseCurr = defaultCurrency || "USD";
  if (effCurr === baseCurr) {
    return { val, converted: true, missingFx: false };
  }
  const fx = num(p && p.fxRate);
  if (fx > 0) {
    return { val: val * fx, converted: true, missingFx: false };
  }
  return { val, converted: false, missingFx: true };
}
