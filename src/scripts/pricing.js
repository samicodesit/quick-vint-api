import { checkoutTimeZone } from "../utils/checkoutTimeZone.ts";
import { localizedAppPath } from "../i18n/routing";
import { mountSellerPlans } from "../data/sellerPlans.js";
import { getBillingCopy } from "../utils/billingDisplay.ts";
import { normalizeSiteLocale } from "../i18n/site";
import { trackEvent } from "./analytics.js";
import {
  getPricingPlanAction,
  sellerBillingRoute,
  normalizePricingPlanTier,
} from "../utils/pricingPlanAction.ts";
import {
  hasPaidEntitlementStatus,
  isGenerationSuspendedForPayment,
} from "../utils/subscriptionStatus.ts";
import {
  clearInstallPlanIntent,
  readInstallPlanIntent,
  saveInstallPlanIntent,
} from "../utils/installPlanIntent.ts";

// Original Pricing Page Logic starts here
// API Base URL - Use current origin to avoid CORS issues
const API_BASE = window.location.origin;
const EXTENSION_ID = "mommklhpammnlojjobejddmidmdcalcl";
const EXTENSION_MESSAGE_TIMEOUT_MS = 900;
const SIGN_IN_REFRESH_INTERVAL_MS = 1500;
const SIGN_IN_REFRESH_TIMEOUT_MS = 5 * 60 * 1000;

const PRICING_MESSAGES = {
  el: {
    managePlan: "Διαχείριση συνδρομής",
    openingBilling: "Άνοιγμα χρέωσης…",
    openingSignIn: "Άνοιγμα AutoLister…",
    popupOpened: "Συνδέσου και μετά γύρνα εδώ.",
    manualSignIn: "Άνοιξε το AutoLister στο Chrome, συνδέσου και γύρνα εδώ.",
    signedIn: "Συνδέθηκες. Διάλεξε πρόγραμμα.",
  },
  en: {
    managePlan: "Manage plan",
    openingBilling: "Opening billing…",
    openingSignIn: "Opening AutoLister AI...",
    popupOpened: "Sign in, then return here.",
    manualSignIn: "Open AutoLister AI from Chrome, sign in, then return.",
    signedIn: "Signed in. Choose a plan.",
  },
  fr: {
    managePlan: "Gérer le forfait",
    openingBilling: "Ouverture de la facturation…",
    openingSignIn: "Ouverture d'AutoLister AI...",
    popupOpened: "Connectez-vous, puis revenez ici.",
    manualSignIn:
      "Ouvrez AutoLister AI dans Chrome, connectez-vous, puis revenez.",
    signedIn: "Connecté. Choisissez une offre.",
  },
  de: {
    managePlan: "Abo verwalten",
    openingBilling: "Abrechnung wird geöffnet…",
    openingSignIn: "AutoLister AI wird geöffnet...",
    popupOpened: "Einloggen, dann hierher zurückkehren.",
    manualSignIn:
      "AutoLister AI in Chrome öffnen, einloggen, dann zurückkehren.",
    signedIn: "Eingeloggt. Wähle einen Plan.",
  },
  nl: {
    managePlan: "Abonnement beheren",
    openingBilling: "Facturering openen…",
    openingSignIn: "AutoLister AI openen...",
    popupOpened: "Log in en kom daarna hier terug.",
    manualSignIn: "Open AutoLister AI in Chrome, log in en kom terug.",
    signedIn: "Ingelogd. Kies een plan.",
  },
  pl: {
    managePlan: "Zarządzaj planem",
    openingBilling: "Otwieranie rozliczeń…",
    openingSignIn: "Otwieranie AutoLister AI...",
    popupOpened: "Zaloguj się, potem wróć tutaj.",
    manualSignIn: "Otwórz AutoLister AI w Chrome, zaloguj się i wróć.",
    signedIn: "Zalogowano. Wybierz plan.",
  },
  es: {
    managePlan: "Gestionar plan",
    openingBilling: "Abriendo la facturación…",
    openingSignIn: "Abriendo AutoLister AI...",
    popupOpened: "Inicia sesión y vuelve aquí.",
    manualSignIn: "Abre AutoLister AI en Chrome, inicia sesión y vuelve.",
    signedIn: "Sesión iniciada. Elige un plan.",
  },
  it: {
    managePlan: "Gestisci abbonamento",
    openingBilling: "Apertura della fatturazione…",
    openingSignIn: "Apertura di AutoLister AI...",
    popupOpened: "Accedi, poi torna qui.",
    manualSignIn: "Apri AutoLister AI in Chrome, accedi e torna qui.",
    signedIn: "Accesso effettuato. Scegli un piano.",
  },
  pt: {
    managePlan: "Gerir plano",
    openingBilling: "A abrir a faturação…",
    openingSignIn: "A abrir o AutoLister AI...",
    popupOpened: "Inicie sessão e volte aqui.",
    manualSignIn: "Abra o AutoLister AI no Chrome, inicie sessão e volte.",
    signedIn: "Sessão iniciada. Escolha um plano.",
  },
};

// Current user state
let currentUser = null;
let currentProfile = null;
let hasExtension = false;
let isPricingStateLoading = true;
let pricingActionsBound = false;
const homePicker = document.documentElement.dataset?.homeRedesign === "b";
let currentPricingOffer = null;
let currentPricingOfferToken = null;
let signInRefreshTimer = null;
let pendingPricingSignIn = null;
let resumingCheckout = false;

// Plan configuration
const PLAN_CONFIG = {
  free: { name: "Free", price: 0 },
  unlimited_monthly: { name: "Starter", price: 3.99 }, // Legacy support
  starter: { name: "Starter", price: 3.99 },
  pro: { name: "Pro", price: 9.99 },
  business: { name: "Business", price: 19.99 },
};

function getUtmParams() {
  const params = new URLSearchParams(window.location.search);
  return [
    "utm_source",
    "utm_medium",
    "utm_campaign",
    "utm_content",
    "utm_term",
  ].reduce((utm, key) => {
    const value = params.get(key);
    if (value) utm[key] = value;
    return utm;
  }, {});
}

function usesChromeStore() {
  return document.documentElement.dataset?.homeEntryRoute === "extension";
}

async function openWebApp(mode) {
  const locale = normalizeSiteLocale(getPricingLocale());
  const params = new URLSearchParams({
    ...getUtmParams(),
    ref: "pricing_" + locale,
  });
  if (mode) params.set("plans", mode);
  const appPath = localizedAppPath(locale, "/app?" + params.toString());
  const queued = trackEvent("web_app_click", {
    context:
      mode === "credits"
        ? "pricing_credit_packs"
        : mode
          ? "pricing_plans"
          : "pricing_free",
  });
  // Match the site's CTA queue budget and never wait for network delivery.
  await Promise.race([
    Promise.resolve(queued),
    new Promise((resolve) => setTimeout(resolve, 16)),
  ]);
  window.location.assign(appPath);
}

function normalizeTier(tier) {
  return normalizePricingPlanTier(tier);
}

function normalizeCheckoutPlan(value) {
  const plan = normalizeTier(value);
  return ["starter", "pro", "business"].includes(plan) ? plan : null;
}

function getPricingLocale() {
  const lang = document.documentElement.lang || "en";
  return PRICING_MESSAGES[lang] ? lang : lang.split("-")[0] || "en";
}

function pricingMessage(key) {
  const locale = getPricingLocale();
  return (PRICING_MESSAGES[locale] || PRICING_MESSAGES.en)[key];
}

function sendExtensionMessage(
  message,
  timeoutMs = EXTENSION_MESSAGE_TIMEOUT_MS,
) {
  return new Promise((resolve) => {
    if (!window.chrome?.runtime?.sendMessage) {
      resolve(null);
      return;
    }

    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      resolve(value || null);
    };
    const timeout = setTimeout(() => finish(null), timeoutMs);

    try {
      chrome.runtime.sendMessage(EXTENSION_ID, message, (response) => {
        if (chrome.runtime.lastError) {
          finish(null);
          return;
        }
        finish(response);
      });
    } catch {
      finish(null);
      return;
    }
  });
}

function showStatusMessage(message, type = "info") {
  let messageBox = document.getElementById("pricing-status-message");
  if (!messageBox) {
    messageBox = document.createElement("div");
    messageBox.id = "pricing-status-message";
    messageBox.setAttribute("role", "status");
    messageBox.style.maxWidth = "760px";
    messageBox.style.margin = "0 auto 24px";
    messageBox.style.padding = "14px 18px";
    messageBox.style.borderRadius = "14px";
    messageBox.style.fontWeight = "700";
    messageBox.style.textAlign = "center";
    messageBox.style.boxShadow = "0 10px 24px rgba(15, 23, 42, 0.08)";

    const sellerTerms = document.querySelector?.(
      "[data-seller-plans] .al-terms",
    );
    const monthlyPanel = document.getElementById("billing-monthly");
    if (sellerTerms) {
      messageBox.style.margin = "0";
      sellerTerms.after(messageBox);
    } else if (monthlyPanel) {
      monthlyPanel.before(messageBox);
    } else {
      document.body.prepend(messageBox);
    }
  }

  const palette =
    type === "error"
      ? { background: "#fef2f2", border: "#fecaca", color: "#991b1b" }
      : type === "success"
        ? { background: "#ecfdf5", border: "#a7f3d0", color: "#065f46" }
        : { background: "#ebf3ee", border: "#d3ded7", color: "#1b4d3e" };

  messageBox.textContent = message;
  messageBox.style.background = palette.background;
  messageBox.style.border = `1px solid ${palette.border}`;
  if (type === "error") messageBox.scrollIntoView?.({ block: "nearest" });
  messageBox.style.color = palette.color;
}

function checkoutError() {
  return getBillingCopy(getPricingLocale()).checkoutError;
}

function openExternalWindow(loadingLabel) {
  try {
    const pendingWindow = window.open("about:blank", "_blank");
    const page = loadingLabel ? pendingWindow?.document : null;
    if (page?.body) {
      page.title = loadingLabel;
      page.body.style.cssText =
        "margin:0; min-height:100vh; display:grid; place-items:center; font:500 1rem system-ui,sans-serif; color-scheme:light dark";
      const message = page.createElement("p");
      message.setAttribute("role", "status");
      message.textContent = loadingLabel;
      page.body.append(message);
    }
    return pendingWindow;
  } catch {
    return null;
  }
}

function sendExternalWindowToUrl(pendingWindow, url) {
  if (pendingWindow && !pendingWindow.closed) {
    pendingWindow.location.href = url;
  } else {
    window.location.href = url;
  }
}

function closeExternalWindow(pendingWindow) {
  if (pendingWindow && !pendingWindow.closed) {
    pendingWindow.close();
  }
}

// Check if extension is installed
async function checkExtensionInstalled() {
  const response = await sendExtensionMessage({ type: "PING" });
  return response?.installed === true || response === true || Boolean(response);
}

// Get user data from extension
async function getUserFromExtension() {
  if (!hasExtension) return null;
  return sendExtensionMessage({ type: "GET_USER_PROFILE" }, 1200);
}

async function openExtensionSignInPopup() {
  if (!hasExtension) return false;
  const response = await sendExtensionMessage(
    { type: "OPEN_SIGNIN_POPUP" },
    1200,
  );
  return response?.ok === true;
}

function clearPendingPricingSignIn() {
  pendingPricingSignIn = null;
  if (signInRefreshTimer !== null) window.clearInterval(signInRefreshTimer);
  signInRefreshTimer = null;
}

async function refreshUserFromExtension() {
  const userData = await getUserFromExtension();
  const pending = pendingPricingSignIn;
  if (pending && Date.now() >= pending.expiresAt) clearPendingPricingSignIn();
  if (!userData) return;

  const userChanged =
    currentUser?.id !== userData.user?.id ||
    currentUser?.email !== userData.user?.email;
  const profileChanged =
    JSON.stringify(currentProfile) !== JSON.stringify(userData.profile);
  if (userChanged || profileChanged) {
    applyExtensionUserData(userData);
    updateButtonStates();
  }

  if (
    !pendingPricingSignIn ||
    signInRefreshTimer === null ||
    !currentUser?.email ||
    ((pendingPricingSignIn.plan || pendingPricingSignIn.packId) &&
      !currentProfile)
  )
    return;

  const { plan, packId } = pendingPricingSignIn;
  clearPendingPricingSignIn();
  if (
    !packId &&
    (!plan || getPricingPlanAction(currentProfile, plan) !== "checkout")
  ) {
    showStatusMessage(pricingMessage("signedIn"), "success");
    return;
  }

  resumingCheckout = true;
  try {
    if (packId) {
      await handleCreditPackSelection(packId, { sameWindow: true });
    } else {
      await handlePaidPlanSelection(plan, { sameWindow: true });
    }
  } finally {
    resumingCheckout = false;
  }
}

async function requestPricingSignIn(plan, packId = null) {
  clearPendingPricingSignIn();
  const pending = {
    plan: normalizeCheckoutPlan(plan),
    packId,
    expiresAt: Date.now() + SIGN_IN_REFRESH_TIMEOUT_MS,
  };
  pendingPricingSignIn = pending;
  showStatusMessage(pricingMessage("openingSignIn"), "info");
  trackEvent("pricing_signin_required", { plan });
  const popupOpened = await openExtensionSignInPopup();
  if (pendingPricingSignIn !== pending) return;
  showStatusMessage(
    popupOpened
      ? pricingMessage("popupOpened")
      : pricingMessage("manualSignIn"),
    "info",
  );
  signInRefreshTimer = window.setInterval(
    refreshUserFromExtension,
    SIGN_IN_REFRESH_INTERVAL_MS,
  );
}

// Utility functions for token handling
function decodeUserData(token) {
  try {
    const jsonString = atob(token);
    const data = JSON.parse(jsonString);

    // Validate token freshness (within 10 minutes)
    if (data.timestamp && Date.now() - data.timestamp > 10 * 60 * 1000) {
      console.warn("Token expired");
      return null;
    }

    // Validate required fields
    if (data.source !== "extension") {
      console.warn("Invalid token source");
      return null;
    }

    return data;
  } catch (e) {
    console.error("Failed to decode token:", e);
    return null;
  }
}

// The shared picker rewrites the Pay label on each selection. Preserve its
// localized amount for packs and restore it if the seller signs out.
function sellerRoute(once) {
  const status = currentUser?.email
    ? currentProfile?.subscription_status
    : null;
  return sellerBillingRoute(
    isGenerationSuspendedForPayment(status),
    hasPaidEntitlementStatus(status),
    once ? "credits" : "plans",
  );
}

function updateSellerAction(selectionChanged = false) {
  const subscribed = ["update", "manage"].includes(sellerRoute(false));
  document.querySelectorAll("[data-pricing-free]").forEach((link) => {
    link.hidden = subscribed;
  });
  document.querySelectorAll("[data-seller-plans]").forEach((host) => {
    host.inert = isPricingStateLoading;
    const submit = host.querySelector("[data-plan-submit]");
    if (!submit) return;
    if (selectionChanged || !submit.dataset.payText) {
      submit.dataset.payText = submit.textContent;
      submit.dataset.payLabel = submit.getAttribute("aria-label");
    }
    const route = sellerRoute(
      !!host.querySelector('[value="once"][aria-pressed="true"]'),
    );
    const action =
      route === "update"
        ? host.dataset.update
        : route === "manage"
          ? host.dataset.manage
          : null;
    submit.textContent = action || submit.dataset.payText;
    submit.setAttribute("aria-label", action || submit.dataset.payLabel);
  });
}

// Update button states based on user context
function updateButtonStates() {
  updateSellerAction();
  const buttons = {
    free: document.getElementById("btn-free"),
    starter: document.getElementById("btn-starter"),
    pro: document.getElementById("btn-pro"),
    business: document.getElementById("btn-business"),
  };

  const storedTier = normalizeTier(currentProfile?.subscription_tier || "free");
  const isActive = hasPaidEntitlementStatus(
    currentProfile?.subscription_status,
  );
  const currentTier = isActive ? storedTier : "free";

  Object.entries(buttons).forEach(([plan, button]) => {
    if (!button) return;

    const textSpan = button.querySelector(".btn-text");
    const statusSpan = button.querySelector(".btn-status");
    const baseLabel = button.dataset.baseLabel || textSpan.textContent;

    // Remove all state classes
    button.classList.remove(
      "state-download",
      "state-signin",
      "state-current",
      "state-disabled",
    );

    button.disabled = isPricingStateLoading;

    if (isPricingStateLoading) {
      textSpan.textContent = "Checking...";
      statusSpan.textContent = "";
      return;
    }

    if (!hasExtension) {
      textSpan.textContent =
        plan === "free" && usesChromeStore()
          ? button.dataset.installLabel
          : baseLabel;
      statusSpan.textContent = "";
      if (plan === "free") button.classList.add("state-download");
    } else if (!currentUser) {
      textSpan.textContent =
        plan === "free" ? baseLabel : "Sign in to continue";
      statusSpan.textContent = "";
      button.classList.add("state-signin");
    } else if (
      isActive &&
      (currentTier === plan ||
        (currentTier === "unlimited_monthly" && plan === "starter"))
    ) {
      textSpan.textContent = "Current Plan";
      statusSpan.textContent = "";
      button.classList.add("state-current");
    } else {
      if (plan === "free" && currentTier !== "free") {
        textSpan.textContent = "Downgrade";
        statusSpan.textContent = "";
        button.classList.add("state-disabled");
      } else if (plan === "free") {
        textSpan.textContent = "Current Plan";
        button.classList.add("state-current");
      } else {
        const planConfig = PLAN_CONFIG[plan];
        const currentPlanConfig = PLAN_CONFIG[currentTier] || PLAN_CONFIG.free;
        textSpan.textContent =
          planConfig.price > currentPlanConfig.price
            ? `Upgrade to ${planConfig.name}`
            : `Switch to ${planConfig.name}`;
        statusSpan.textContent = "";
      }
    }
  });
  document.querySelectorAll("[data-credit-pack]").forEach((button) => {
    button.disabled = isPricingStateLoading;
    const label = button.querySelector(".btn-text");
    label.textContent =
      !hasExtension && usesChromeStore()
        ? button.dataset.installLabel
        : button.dataset.baseLabel;
  });
}

function applyExtensionUserData(userData) {
  if (!userData) return false;

  hasExtension = true;
  currentUser = userData.user || null;
  currentProfile = userData.profile || null;
  return true;
}

async function applyPricingOfferToken(token) {
  try {
    const response = await fetch(
      `${API_BASE}/api/pricing/offer?token=${encodeURIComponent(token)}`,
    );
    const data = await response.json();

    if (!response.ok) {
      console.warn("Pricing offer token rejected:", data);
      return false;
    }

    hasExtension = true;
    currentUser = data.user || null;
    currentProfile = data.profile || null;
    currentPricingOffer = data.offer || null;
    currentPricingOfferToken = token;
    return Boolean(currentUser?.email && currentProfile);
  } catch (error) {
    console.error("Failed to apply pricing offer token:", error);
    return false;
  }
}

function bindPricingActions() {
  if (pricingActionsBound) return;
  pricingActionsBound = true;
  const host = document.querySelector?.("[data-seller-plans]");
  if (host) {
    const query = new URLSearchParams(homePicker ? "" : location.search);
    const once = query.get("billing") === "once";
    const annual = query.get("interval") === "annual";
    mountSellerPlans(
      host,
      host.dataset.locale,
      once ? "once" : annual ? "annual" : "monthly",
      async (id, mode) => {
        if (isPricingStateLoading) return;
        document.getElementById("pricing-status-message")?.remove();
        if (!currentUser?.email) {
          const params = new URLSearchParams({
            plans: mode === "once" ? "credits" : "1",
            selection: id,
            interval: mode,
          });
          // A copied URL must never open Checkout by itself.
          try {
            sessionStorage.setItem(
              "autolister:guest-buy:v1",
              JSON.stringify({ id, mode, at: Date.now() }),
            );
            params.set("buy", "1");
          } catch {
            // A restricted browser can still open the selected plan.
          }
          window.location.assign(
            localizedAppPath(
              normalizeSiteLocale(getPricingLocale()),
              "/app?" + params,
            ),
          );
        } else if (["update", "manage"].includes(sellerRoute(mode === "once")))
          await openCustomerPortal();
        else if (mode === "once")
          await handleCreditPackSelection(id, { sameWindow: true });
        else
          await handlePaidPlanSelection(id, {
            sameWindow: true,
            interval: mode,
          });
      },
    );
    if (!once && query.get("checkout_plan") === "pro")
      host.querySelector('[value="pro"]')?.click();
    // A newer choice on this page takes priority over a pre-install plan.
    host.addEventListener("seller-selection", () => {
      document.getElementById("pricing-status-message")?.remove();
      updateSellerAction(true);
      try {
        clearInstallPlanIntent(window.localStorage);
      } catch {
        // Storage may be disabled.
      }
    });
  }

  document
    .getElementById("btn-free")
    ?.addEventListener("click", () => handlePlanClick("free"));
  document
    .getElementById("btn-starter")
    ?.addEventListener("click", () => handlePlanClick("starter"));
  document
    .getElementById("btn-pro")
    ?.addEventListener("click", () => handlePlanClick("pro"));
  document
    .getElementById("btn-business")
    ?.addEventListener("click", () => handlePlanClick("business"));
  document.querySelectorAll("[data-credit-pack]").forEach((button) => {
    button.addEventListener("click", () =>
      handleCreditPackClick(button.dataset.creditPack, button),
    );
  });
  const tabs = Array.from(document.querySelectorAll("[data-billing-mode]"));
  function selectBillingMode(mode) {
    tabs.forEach((tab) => {
      const selected = tab.dataset.billingMode === mode;
      tab.setAttribute("aria-selected", String(selected));
      tab.tabIndex = selected ? 0 : -1;
    });
    document.querySelectorAll("[data-billing-panel]").forEach((panel) => {
      panel.hidden = panel.dataset.billingPanel !== mode;
    });
  }
  tabs.forEach((tab, index) => {
    tab.addEventListener("click", () =>
      selectBillingMode(tab.dataset.billingMode),
    );
    tab.addEventListener("keydown", (event) => {
      if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key))
        return;
      event.preventDefault();
      const next =
        event.key === "Home"
          ? tabs[0]
          : event.key === "End"
            ? tabs[tabs.length - 1]
            : tabs[(index + 1) % tabs.length];
      selectBillingMode(next.dataset.billingMode);
      next.focus();
    });
  });
  if (new URLSearchParams(window.location.search).get("billing") === "once")
    selectBillingMode("once");
}

// Older paid install buttons saved a monthly plan before opening the store.
// On return, select that row only. Checkout still requires a separate click.
function restoreInstallPlan() {
  if (homePicker) return;
  const host = document.querySelector?.("[data-seller-plans]");
  if (!host || !hasExtension || currentPricingOffer) return;
  const query = new URLSearchParams(window.location.search);
  if (
    query.has("checkout_plan") ||
    query.has("billing") ||
    query.has("interval")
  )
    return;
  try {
    const intent = readInstallPlanIntent(window.localStorage);
    if (intent?.plan === "starter" || intent?.plan === "pro")
      host.querySelector(`.al-row[value="${intent.plan}"]`)?.click();
  } catch {
    // Storage may be disabled.
  }
}

// Handle button clicks
async function handlePlanClick(planName) {
  if (resumingCheckout) return;
  if (currentUser?.email) clearPendingPricingSignIn();
  trackEvent("pricing_plan_click", {
    plan: planName,
    context: hasExtension
      ? currentUser
        ? "signed_in_extension"
        : "signed_out_extension"
      : "no_extension",
  });

  const button = document.getElementById(`btn-${planName}`);
  const textSpan = button.querySelector(".btn-text");
  const originalText = textSpan.textContent;
  const signedInAtClick = Boolean(currentUser?.email);

  // Show loading state
  button.disabled = true;
  textSpan.textContent = "Loading...";

  try {
    if (!hasExtension) {
      if (!usesChromeStore()) {
        await openWebApp(planName === "free" ? null : "1");
        return;
      }
      downloadExtension(planName);
      return;
    }

    if (!signedInAtClick) {
      await requestPricingSignIn(planName);
      return;
    }

    if (planName === "free") {
      // Already on free or trying to downgrade
      const currentTier = hasPaidEntitlementStatus(
        currentProfile?.subscription_status,
      )
        ? normalizeTier(currentProfile?.subscription_tier)
        : "free";
      if (currentTier === "free") {
        showStatusMessage("You are already on the Free plan.", "info");
        return;
      } else {
        // Redirect to customer portal to cancel
        await openCustomerPortal();
        return;
      }
    }

    // Handle paid plan selection
    const planAction = getPricingPlanAction(currentProfile, planName);

    if (planAction === "current_portal") {
      // Already on this plan - open customer portal
      await openCustomerPortal();
    } else if (planAction === "subscription_portal") {
      // Existing paid subscribers must update the current subscription, not
      // start a second Checkout subscription.
      await openCustomerPortal();
    } else {
      // Upgrade/switch plan
      await handlePaidPlanSelection(planName);
    }
  } catch (error) {
    console.error("Plan selection error:", error);
    showStatusMessage(
      "Something went wrong while selecting that plan. Please try again.",
      "error",
    );
  } finally {
    // Reset button state
    button.disabled = false;
    if (signedInAtClick === Boolean(currentUser?.email)) {
      textSpan.textContent = originalText;
    }
  }
}

// Handle paid plan selection (upgrade/switch)
function createCheckoutContext(checkoutKind, source = "pricing_page") {
  return {
    operationId: `checkout_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`,
    checkoutKind,
    source,
  };
}

async function handlePaidPlanSelection(planName, options = {}) {
  const pendingWindow = options.sameWindow ? null : openExternalWindow();
  const offerToken =
    !options.interval && currentPricingOffer?.targetTier === planName
      ? currentPricingOfferToken
      : null;
  // Only previously issued offers use the retired prices. Ordinary direct
  // links and sign-in resumptions must match the displayed seller catalog.
  const legacyOffer = offerToken || options.winback;
  const checkoutContext = createCheckoutContext(
    "subscription",
    offerToken ? "pricing_offer" : "pricing_page",
  );

  try {
    trackEvent("checkout_start", {
      plan: planName,
      context: checkoutContext,
    });
    const response = await fetch(`${API_BASE}/api/stripe/create-checkout`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        email: currentUser.email,
        tier: planName,
        timeZone: checkoutTimeZone(),
        ...(!legacyOffer
          ? { interval: options.interval || "monthly", catalog: "seller_v2" }
          : {}),
        source: offerToken ? "pricing_offer" : "pricing_page",
        utm: getUtmParams(),
        ...(offerToken ? { offerToken } : {}),
      }),
    });

    const data = await response.json();

    if (response.ok && data.url) {
      trackEvent("checkout_opened", {
        plan: planName,
        context: checkoutContext,
      });
      sendExternalWindowToUrl(pendingWindow, data.url);
    } else {
      trackEvent("checkout_failed", {
        plan: planName,
        context: {
          ...checkoutContext,
          stage: "checkout_requested",
          errorCode: "CHECKOUT_RESPONSE_ERROR",
          statusCode: response.status,
        },
      });
      closeExternalWindow(pendingWindow);
      console.error("Checkout error:", data);
      showStatusMessage(data.error || checkoutError(), "error");
    }
  } catch (error) {
    trackEvent("checkout_failed", {
      plan: planName,
      context: {
        ...checkoutContext,
        stage: "checkout_requested",
        errorCode: "CHECKOUT_REQUEST_ERROR",
        errorName: error?.name,
        message: error?.message,
      },
    });
    closeExternalWindow(pendingWindow);
    console.error("Checkout error:", error);
    showStatusMessage(checkoutError(), "error");
  }
}

async function handleCreditPackClick(
  packId = "credits_20",
  triggerButton = null,
) {
  if (resumingCheckout) return;
  if (currentUser?.email) clearPendingPricingSignIn();
  trackEvent("credit_pack_click", {
    context: hasExtension
      ? currentUser
        ? "signed_in_extension"
        : "signed_out_extension"
      : "no_extension",
  });

  const button = triggerButton || document.getElementById("btn-credit-pack");
  const textSpan = button?.querySelector(".btn-text");
  const originalText = textSpan?.textContent || "Buy credits";

  if (button) button.disabled = true;
  if (textSpan) textSpan.textContent = "Loading...";

  try {
    if (!hasExtension) {
      if (!usesChromeStore()) {
        await openWebApp("credits");
        return;
      }
      downloadExtension("credit_pack");
      return;
    }

    if (!currentUser?.email) {
      await requestPricingSignIn("credit_pack", packId);
      return;
    }

    await handleCreditPackSelection(packId);
  } finally {
    if (button) button.disabled = false;
    if (textSpan) textSpan.textContent = originalText;
  }
}

async function handleCreditPackSelection(packId, { sameWindow = false } = {}) {
  const pendingWindow = sameWindow ? null : openExternalWindow();
  const checkoutContext = createCheckoutContext("credits");
  try {
    trackEvent("checkout_start", {
      plan: "credit_pack",
      context: checkoutContext,
    });

    const response = await fetch(
      `${API_BASE}/api/stripe/create-credit-checkout`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          email: currentUser.email,
          packId,
          ...(packId === "credits_10" || packId === "credits_30"
            ? { catalog: "seller_v2" }
            : {}),
          source: "pricing_page",
          utm: getUtmParams(),
        }),
      },
    );

    const data = await response.json();

    if (response.ok && data.url) {
      trackEvent("checkout_opened", {
        plan: "credit_pack",
        context: checkoutContext,
      });
      sendExternalWindowToUrl(pendingWindow, data.url);
    } else {
      trackEvent("checkout_failed", {
        plan: "credit_pack",
        context: {
          ...checkoutContext,
          stage: "checkout_requested",
          errorCode: "CHECKOUT_RESPONSE_ERROR",
          statusCode: response.status,
        },
      });
      closeExternalWindow(pendingWindow);
      console.error("Credit checkout error:", data);
      showStatusMessage(data.error || checkoutError(), "error");
    }
  } catch (error) {
    trackEvent("checkout_failed", {
      plan: "credit_pack",
      context: {
        ...checkoutContext,
        stage: "checkout_requested",
        errorCode: "CHECKOUT_REQUEST_ERROR",
        errorName: error?.name,
        message: error?.message,
      },
    });
    closeExternalWindow(pendingWindow);
    console.error("Credit checkout error:", error);
    showStatusMessage(checkoutError(), "error");
  }
}

// Open customer portal for existing subscribers
async function openCustomerPortal() {
  const pendingWindow = openExternalWindow(pricingMessage("openingBilling"));
  const checkoutContext = createCheckoutContext("portal");

  try {
    trackEvent("billing_portal_start", { context: checkoutContext });
    const verifiedPortal = hasExtension
      ? await sendExtensionMessage(
          {
            type: "GET_BILLING_PORTAL",
            email: currentUser?.email,
            expectedUserId: currentUser?.id,
          },
          8500,
        )
      : null;
    let url = verifiedPortal?.url;
    if (!url) {
      const response = await fetch(`${API_BASE}/api/stripe/create-portal`, {
        method: "POST",
      });
      const data = await response.json();
      if (!response.ok || !data.url) {
        trackEvent("checkout_failed", {
          context: {
            ...checkoutContext,
            stage: "checkout_requested",
            errorCode: "CHECKOUT_RESPONSE_ERROR",
            statusCode: response.status,
          },
        });
        closeExternalWindow(pendingWindow);
        console.error("Portal error:", data);
        showStatusMessage(
          data.error ||
            "Unable to open your subscription portal. Please try again.",
          "error",
        );
        return;
      }
      url = data.url;
    }
    trackEvent("billing_portal_opened", { context: checkoutContext });
    sendExternalWindowToUrl(pendingWindow, url);
  } catch (error) {
    trackEvent("checkout_failed", {
      context: {
        ...checkoutContext,
        stage: "checkout_requested",
        errorCode: "CHECKOUT_REQUEST_ERROR",
        errorName: error?.name,
        message: error?.message,
      },
    });
    closeExternalWindow(pendingWindow);
    console.error("Portal error:", error);
    showStatusMessage(
      "Connection issue while opening your subscription portal. Please try again.",
      "error",
    );
  }
}

// Download extension
function downloadExtension(plan) {
  try {
    saveInstallPlanIntent(window.localStorage, plan, { utm: getUtmParams() });
  } catch {
    // The store link works even if browser storage is unavailable.
  }
  trackEvent("pricing_install_required", { plan });
  trackEvent("chrome_store_click", { context: "pricing_page" });
  window.open(
    "https://chromewebstore.google.com/detail/autolister-ai-vinted-desc/mommklhpammnlojjobejddmidmdcalcl?utm_source=autolister_site&utm_medium=website&utm_campaign=pricing_cta&utm_content=pricing_page",
    "_blank",
  );
}

// Initialize page
async function initializePage() {
  bindPricingActions();
  isPricingStateLoading = true;
  updateButtonStates();
  try {
    await initializeBillingContext();
  } finally {
    isPricingStateLoading = false;
    updateButtonStates();
    restoreInstallPlan();
  }
}

async function initializeBillingContext() {
  // Only the dedicated pricing route accepts offer links and checkout intents.
  if (homePicker) {
    if (usesChromeStore() && (await checkExtensionInstalled())) {
      hasExtension = true;
      applyExtensionUserData(await getUserFromExtension());
    }
    return;
  }
  // Check URL parameters first (they have priority if coming from extension)
  const urlParams = new URLSearchParams(window.location.search);
  const offerToken = urlParams.get("offer") || urlParams.get("offer_token");
  const token = urlParams.get("token");
  let hasTrustedExtensionContext = false;

  if (offerToken) {
    hasTrustedExtensionContext = await applyPricingOfferToken(offerToken);

    if (hasTrustedExtensionContext) {
      console.log("Initialized from pricing offer token:", {
        userPlan: currentProfile?.subscription_tier,
        offerPlan: currentPricingOffer?.targetTier,
      });
    }
  }

  if (!hasTrustedExtensionContext && token) {
    // New token-based approach
    const userData = decodeUserData(token);
    if (userData && userData.source === "extension") {
      hasExtension = true;
      hasTrustedExtensionContext = true;

      if (userData.signed_in && userData.email) {
        // Create user object from decoded token
        currentUser = { id: userData.id || null, email: userData.email };
        currentProfile = {
          subscription_tier: userData.plan,
          subscription_status:
            userData.subscription_status ||
            (userData.plan !== "free" ? "active" : "free"),
        };
      }

      console.log("Initialized from extension token:", {
        hasExtension,
        userPlan: userData.plan,
        isSignedIn: userData.signed_in,
      });
    } else {
      console.warn(
        "Invalid or expired token, falling back to extension detection",
      );
      // Fall through to extension detection
    }
  } else {
    // Legacy approach - check old-style URL parameters
    const isFromExtension = urlParams.get("source") === "extension";

    if (isFromExtension) {
      // Use URL parameters when coming from extension (legacy support)
      hasExtension = true;
      const isSignedIn = urlParams.get("signed_in") === "true";
      const userPlan = urlParams.get("plan") || "free";
      const userEmail = urlParams.get("email") || "";

      if (isSignedIn && userEmail) {
        // Create user object from URL params
        currentUser = { email: userEmail };
        currentProfile = {
          subscription_tier: userPlan,
          subscription_status: userPlan !== "free" ? "active" : "free",
        };
      }
      hasTrustedExtensionContext = true;

      console.log("Initialized from extension URL params (legacy):", {
        hasExtension,
        isSignedIn,
        userPlan,
      });
    }
  }

  // If no extension context found, fallback to extension detection for direct visits
  if (!hasTrustedExtensionContext && usesChromeStore()) {
    hasExtension = await checkExtensionInstalled();

    if (hasExtension) {
      // Get user data from extension
      const userData = await getUserFromExtension();
      applyExtensionUserData(userData);
    }
  }

  const offerPlan = currentPricingOffer?.targetTier;
  const requestedCheckoutPlan = normalizeCheckoutPlan(
    urlParams.get("checkout_plan"),
  );
  if (
    offerPlan &&
    currentUser?.email &&
    getPricingPlanAction(currentProfile, offerPlan) === "checkout"
  ) {
    await handlePaidPlanSelection(offerPlan, { sameWindow: true });
    return;
  }

  const winback = urlParams.get("utm_campaign") === "uninstall_offer";
  if (
    requestedCheckoutPlan &&
    (winback || requestedCheckoutPlan !== "business")
  ) {
    const requestedButton = document.getElementById(
      `btn-${requestedCheckoutPlan}`,
    );
    requestedButton?.scrollIntoView({ block: "center", behavior: "smooth" });

    if (
      currentUser?.email &&
      getPricingPlanAction(currentProfile, requestedCheckoutPlan) === "checkout"
    ) {
      await handlePaidPlanSelection(requestedCheckoutPlan, {
        sameWindow: true,
        winback,
        interval: urlParams.get("interval") === "annual" ? "annual" : "monthly",
      });
    }
  }
}

// Initialize on page load
if (homePicker) void initializePage();
else window.addEventListener("DOMContentLoaded", initializePage);

// Refresh user data when page gains focus (in case user signed in through extension)
window.addEventListener("focus", async () => {
  if (isPricingStateLoading) return;
  if (!hasExtension) {
    if (!usesChromeStore()) return;
    const extensionInstalled = await checkExtensionInstalled();
    if (!extensionInstalled) return;
    hasExtension = true;
    updateButtonStates();
    restoreInstallPlan();
  }

  await refreshUserFromExtension();
});
