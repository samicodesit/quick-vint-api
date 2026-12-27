import { getAppEntryBilling, consumeGuestBuy } from "./appEntryReturn";
import {
  readGuestPack,
  rememberGuestReturn,
  cancelGuestPack,
  settleGuestPack,
  finishGuestPack,
  recoverWebPacks,
  guestCheckoutEmail,
  clearGuestReceipt,
  startGuestPack,
} from "./guestWallet";
import {
  isPhotoFirstEntryEligible,
  photoFirstIntentInTab,
  photoFirstPendingHint,
} from "./photoFirstFlags";
import { getUiLocale, initializeUiLocale, uiFormat, uiText } from "./ui";
import { trackResultEdits, sendResultEdit } from "./resultEditTracking";
import { mountDraftWorkspace } from "./draftWorkspace";
import { mountUserModels } from "./userModels";
import { applyPreAuthStyle } from "./styleOnboardingState";
import { validDraftId, type DraftSettings } from "./draftContracts";
import { mountMobilePaywall, type MobilePaywallEntryPoint } from "./paywall";
import type { BatchOffer } from "./batchEntryCopy";
import { getBillingCopy } from "../../utils/billingDisplay";
import { mountExtensionSuggestion } from "./extensionSuggestion";
import { getMobilePaywall } from "./paywallPolicy";
import { initializeMobileTelemetry } from "./telemetry";
import { activateMobileSheet } from "./sheet";
import { animateSurface } from "./surfaceMotion";
import {
  getBrowserSession,
  magicLinkErrorMessage,
  requestMagicLink,
  signInWithGoogle,
  signOutBrowser,
  verifyEmailOtp,
} from "./auth.js";
import { fetchMobileJson, MobileApiError } from "./api.js";
import {
  createMobileGenerationRequestId,
  generateListing,
  loadUsage,
  type MobileGenerationInput,
  type MobileGenerationResult,
  type MobileUsage,
} from "./generationClient.js";
import {
  readFormattingPreferences,
  persistFormattingPreferences,
  type FormattingPreferences,
} from "./formatting.js";
import {
  resolveMobileLanguagePreferences,
  type MobileLanguagePreferences,
} from "./language.js";
import {
  cleanupUploadSession,
  createMobileUploadSession,
  uploadSelectedPhotos,
  type MobileUploadSession,
  type MobileUploadProgress,
  type UploadedMobilePhoto,
} from "./uploadClient.js";
import { revokeMobilePreview } from "./imagePreparation.js";
import {
  copyListingField,
  openMobilePortal,
  refreshAfterCheckout,
  type RefreshAfterCheckoutOptions,
  restoreMobileBillingReturn,
} from "./billing.js";
import {
  captureMobileFirstTouch,
  claimFirstTouchAfterAuth,
  trackMobileEvent,
  trackMobileAuthComplete,
  trackMobileSessionRestored,
} from "./analytics.js";
import {
  detectUserCountryAndGetVintedUrl,
  getSafeVintedCreateListingUrl,
  VINTED_DOMAINS,
} from "../../../utils/vintedRedirect.js";

export type MobileGenerationState =
  | { status: "idle" }
  | { status: "uploading"; completed: number; total: number }
  | { status: "generating" }
  | { status: "success"; result: MobileGenerationResult }
  | { status: "quota"; message: string }
  | { status: "error"; message: string; retryable: boolean };

interface SelectedPhoto {
  id: string;
  file: File;
  previewUrl: string;
}

interface MobileAppRoot extends HTMLElement {
  __mobileWebCleanup?: () => void;
}

const GENERATION_RETRY_STATUSES = new Set([500, 502, 503, 504]);

function uuid(): string {
  const randomUuid = globalThis.crypto?.randomUUID;
  if (randomUuid) return randomUuid.call(globalThis.crypto);
  return `${Date.now().toString(16)}-${Math.random().toString(16).slice(2)}`;
}

function asElement<T extends Element>(
  root: ParentNode,
  selector: string,
): T | null {
  return root.querySelector<T>(selector);
}

function text(root: ParentNode, selector: string, value: string): void {
  const element = asElement<HTMLElement>(root, selector);
  if (element) element.textContent = value;
}

function setGenerateButtonLabel(root: ParentNode, label: string): void {
  const button = asElement<HTMLButtonElement>(
    root,
    '[data-mobile-web="generate"]',
  );
  if (!button) return;
  const labelElement = button.querySelector<HTMLElement>(
    ".mobile-generate-button-label",
  );
  if (labelElement) {
    labelElement.textContent = label;
  } else {
    button.textContent = label;
  }
}

function setHidden(root: ParentNode, selector: string, hidden: boolean): void {
  const elements =
    typeof root.querySelectorAll === "function"
      ? Array.from(root.querySelectorAll<HTMLElement>(selector))
      : [];
  if (elements.length) {
    elements.forEach((element) => {
      element.hidden = hidden;
    });
    return;
  }
  const element = asElement<HTMLElement>(root, selector);
  if (element) element.hidden = hidden;
}

export function renderMobileAuthStep(
  root: ParentNode,
  email: string | null,
): void {
  const draftSignIn = Boolean(
    asElement(root, '[data-mobile-web="auth-card"][data-photo-first-auth]'),
  );
  setHidden(root, '[data-mobile-web="auth-choices"]', email !== null);
  setHidden(root, '[data-mobile-web="auth-trust"]', email !== null);
  setHidden(root, '[data-mobile-web="otp-form"]', email === null);
  setHidden(root, '[data-mobile-web="auth-legal"]', email !== null);
  text(
    root,
    "#mobile-auth-title",
    email === null
      ? uiText(
          draftSignIn
            ? asElement(root, "[data-guest-ready]")
              ? "Sign in to continue"
              : "Sign in to create your draft"
            : "Sign in",
        )
      : uiText("Check your email"),
  );
  text(
    root,
    '[data-mobile-web="email-form"] button',
    uiText(draftSignIn ? "Continue with email" : "Continue"),
  );
  text(
    root,
    ".mobile-auth-divider span",
    uiText(draftSignIn ? "or" : "or use email"),
  );
  text(root, '[data-mobile-web="auth-email"]', email || "");
}

export type MobileLanguageKind = "title" | "description";

export function closeMobileLanguageMenus(root: ParentNode): void {
  root
    .querySelectorAll<HTMLElement>("[data-mobile-language-menu]")
    .forEach((menu) => {
      menu.hidden = true;
      const kind = menu.dataset.mobileLanguageMenu;
      if (kind === "title" || kind === "description") {
        asElement<HTMLButtonElement>(
          root,
          `[data-mobile-language-trigger="${kind}"]`,
        )?.setAttribute("aria-expanded", "false");
      }
    });
}

export function toggleMobileLanguageMenu(
  root: ParentNode,
  kind: MobileLanguageKind,
): void {
  const menu = asElement<HTMLElement>(
    root,
    `[data-mobile-language-menu="${kind}"]`,
  );
  const trigger = asElement<HTMLButtonElement>(
    root,
    `[data-mobile-language-trigger="${kind}"]`,
  );
  if (!menu || !trigger) return;

  const shouldOpen = menu.hidden;
  closeMobileLanguageMenus(root);
  if (!shouldOpen) return;

  menu.hidden = false;
  trigger.setAttribute("aria-expanded", "true");
}

const accountSheets = new WeakMap<HTMLElement, () => void>();
const closingAccounts = new WeakMap<HTMLElement, object>();
export function toggleMobileProfileMenu(root: ParentNode): void {
  const menu = asElement<HTMLElement>(root, '[data-mobile-web="profile-menu"]');
  const trigger = asElement<HTMLButtonElement>(
    root,
    '[data-mobile-web="profile-menu-trigger"]',
  );
  if (!menu || !trigger) return;
  if (closingAccounts.has(menu)) {
    closingAccounts.delete(menu);
    trigger.setAttribute("aria-expanded", "true");
    animateSurface(menu, "enter");
    return;
  }
  if (!menu.hidden) {
    closeMobileProfileMenu(root);
    return;
  }
  const nextOpen = true;
  accountSheets.get(menu)?.();
  accountSheets.delete(menu);
  menu.hidden = !nextOpen;
  trigger.setAttribute("aria-expanded", String(nextOpen));
  if (nextOpen)
    accountSheets.set(
      menu,
      activateMobileSheet(menu, () => {
        closeMobileProfileMenu(root);
        trigger.focus();
      }),
    );
  if (!menu.classList?.contains("is-mobile-sheet"))
    animateSurface(menu, "enter");
}

function closeMobileProfileMenu(root: ParentNode, animated = true): void {
  const menu = asElement<HTMLElement>(root, '[data-mobile-web="profile-menu"]');
  const trigger = asElement<HTMLButtonElement>(
    root,
    '[data-mobile-web="profile-menu-trigger"]',
  );
  if (menu) {
    if (menu.hidden || (animated && closingAccounts.has(menu))) return;
    const token = {};
    closingAccounts.set(menu, token);
    const finish = () => {
      if (closingAccounts.get(menu) !== token) return;
      accountSheets.get(menu)?.();
      accountSheets.delete(menu);
      menu.hidden = true;
      closingAccounts.delete(menu);
      trigger?.setAttribute("aria-expanded", "false");
      trigger?.focus?.({ preventScroll: true });
    };
    if (!animated)
      menu.getAnimations?.().forEach((animation) => animation.cancel());
    const motion = animated ? animateSurface(menu, "exit") : null;
    if (motion) {
      void motion.then(finish);
    } else finish();
  }
}

type CheckoutReturnStatus = "success" | "cancel" | "manage";

function readCheckoutReturnStatus(): CheckoutReturnStatus | null {
  if (typeof window === "undefined") return null;
  const value = new URL(window.location.href).searchParams.get("checkout");
  return value === "success" || value === "cancel" || value === "manage"
    ? value
    : null;
}

function clearCheckoutReturnParams(): void {
  if (typeof window === "undefined") return;
  const url = new URL(window.location.href);
  url.searchParams.delete("checkout");
  url.searchParams.delete("guest_pack");
  url.searchParams.delete("session_id");
  window.history.replaceState(
    {},
    "",
    `${url.pathname}${url.search}${url.hash}`,
  );
}

function getMobileVintedDestination(): {
  countryCode: string;
  url: string;
} {
  try {
    const detectedUrl = new URL(detectUserCountryAndGetVintedUrl());
    const match = Object.entries(VINTED_DOMAINS).find(
      ([, domain]) => `www.${domain}` === detectedUrl.hostname,
    );
    const countryCode = match?.[0] && match[0] !== "DEFAULT" ? match[0] : "US";
    return {
      countryCode,
      url: getSafeVintedCreateListingUrl(countryCode),
    };
  } catch {
    return {
      countryCode: "US",
      url: getSafeVintedCreateListingUrl("US"),
    };
  }
}

function setBillingControls(root: ParentNode, usage: MobileUsage | null): void {
  setHidden(root, '[data-mobile-web="buy-credits"]', !usage);
  const tier = usage?.plan?.tier;
  const isPaid =
    usage?.plan?.isPaid === true ||
    (typeof tier === "string" && tier !== "free");
  const showUpgrade = Boolean(usage) && !isPaid;
  setHidden(root, '[data-mobile-web="upgrade"]', !showUpgrade);
  setHidden(root, '[data-mobile-web="manage-billing"]', !isPaid);
}

function getStorage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

function safeLanguagePreferences(): MobileLanguagePreferences {
  const storage = getStorage();
  const adapter = {
    getItem: (key: string) => storage?.getItem(key) ?? null,
    setItem: (key: string, value: string) => storage?.setItem(key, value),
  };
  return resolveMobileLanguagePreferences({
    storage: adapter,
    hostname: typeof window === "undefined" ? "" : window.location.hostname,
    navigatorLanguages:
      getUiLocale() === "el"
        ? [
            "el",
            ...(typeof navigator === "undefined" ? [] : navigator.languages),
          ]
        : typeof navigator === "undefined"
          ? []
          : navigator.languages,
    navigatorLanguage:
      typeof navigator === "undefined" ? undefined : navigator.language,
  });
}

function safeFormattingPreferences(): FormattingPreferences {
  const storage = getStorage();
  return readFormattingPreferences({
    getItem: (key: string) => storage?.getItem(key) ?? null,
    setItem: () => undefined,
  });
}

export interface MobileUsageQuotaRow {
  used: number | null;
  remaining: number | null;
  limit: number | null;
  resetAt: string | null;
  unlimited: boolean;
}

export interface MobileFreeQuota {
  used: number | null;
  remaining: number | null;
  limit: number | null;
}

export interface MobileUsageSummary {
  tier: "free" | "paid";
  headline: string;
  credits: number;
  free: MobileFreeQuota | null;
  daily: MobileUsageQuotaRow | null;
  monthly: MobileUsageQuotaRow | null;
}

function numericValue(
  record: Record<string, unknown> | undefined,
  key: string,
): number | null {
  const value = record?.[key];
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function quotaRow(
  remaining: Record<string, unknown> | undefined,
  limits: Record<string, unknown> | undefined,
  resetsAt: Record<string, unknown> | undefined,
  key: "daily" | "monthly",
): MobileUsageQuotaRow {
  const limit = numericValue(limits, key);
  const aliases = key === "daily" ? ["daily", "day"] : ["monthly", "month"];
  const value = aliases.reduce<number | null>(
    (found, alias) => found ?? numericValue(remaining, alias),
    null,
  );
  return {
    used:
      limit !== null && value !== null
        ? Math.max(0, Math.min(limit, limit - value))
        : null,
    remaining: value,
    limit,
    resetAt: typeof resetsAt?.[key] === "string" ? resetsAt[key] : null,
    unlimited: limit === null,
  };
}

export function getMobileUsageSummary(usage: MobileUsage): MobileUsageSummary {
  const remaining = usage.remaining;
  const limits = usage.limits;
  const resetsAt = usage.resetsAt;
  const isFree =
    usage.plan?.isPaid !== true &&
    (usage.plan?.tier === undefined || usage.plan.tier === "free");
  const freeRemaining = numericValue(remaining, "freeLifetime");
  const freeLimit = numericValue(limits, "freeLifetime");
  const credits = Math.max(0, numericValue(remaining, "packCredits") ?? 0);
  const free: MobileFreeQuota | null = isFree
    ? {
        used:
          freeLimit !== null && freeRemaining !== null
            ? Math.max(0, Math.min(freeLimit, freeLimit - freeRemaining))
            : null,
        remaining: freeRemaining,
        limit: freeLimit,
      }
    : null;

  return {
    tier: isFree ? "free" : "paid",
    headline: isFree
      ? usage.canGenerate === false
        ? uiText("Limit reached")
        : freeRemaining !== null && freeLimit !== null
          ? uiFormat("{0} of {1} listings remaining", [
              freeRemaining,
              freeLimit,
            ])
          : freeRemaining !== null
            ? uiFormat("{0} listings remaining", [freeRemaining])
            : uiText("Free plan")
      : uiText("Usage"),
    credits,
    free,
    daily: isFree ? null : quotaRow(remaining, limits, resetsAt, "daily"),
    monthly: isFree ? null : quotaRow(remaining, limits, resetsAt, "monthly"),
  };
}

export function getMobileUsageDisplay(usage: MobileUsage): string {
  return getMobileUsageSummary(usage).headline;
}

function formatQuotaValue(
  row:
    | Pick<MobileUsageQuotaRow, "used" | "remaining" | "limit" | "unlimited">
    | MobileFreeQuota,
  kind: "daily" | "monthly",
): string {
  if ("unlimited" in row && row.unlimited)
    return kind === "daily" ? uiText("No daily cap") : uiText("No monthly cap");
  if (row.used === null || row.limit === null) return uiText("Unavailable");
  return `${row.used} / ${row.limit}`;
}

function setUsageProgress(
  root: ParentNode,
  kind: "daily" | "monthly",
  row: MobileUsageQuotaRow,
): void {
  text(
    root,
    `[data-mobile-web="usage-${kind}-value"]`,
    formatQuotaValue(row, kind),
  );
  const track = asElement<HTMLElement>(
    root,
    `[data-mobile-web="usage-${kind}-track"]`,
  );
  const fill = asElement<HTMLElement>(
    root,
    `[data-mobile-web="usage-${kind}-progress"]`,
  );
  if (!track || !fill) return;
  const progress =
    row.limit !== null && row.limit > 0 && row.used !== null
      ? Math.max(0, Math.min(100, (row.used / row.limit) * 100))
      : 0;
  track.hidden = row.unlimited || row.limit === null || row.used === null;
  fill.style.width = `${progress}%`;
}

export function renderMobileUsage(root: ParentNode, usage: MobileUsage): void {
  const summary = getMobileUsageSummary(usage);
  text(
    root,
    '[data-mobile-web="account-plan"]',
    usage.plan?.tier && usage.plan.tier !== "free"
      ? usage.plan.tier[0].toUpperCase() + usage.plan.tier.slice(1)
      : uiText("Free plan"),
  );
  setHidden(root, '[data-mobile-web="usage-headline"]', true);
  text(
    root,
    '[data-mobile-web="usage-free-value"]',
    summary.free ? formatQuotaValue(summary.free, "daily") : "",
  );
  setHidden(root, '[data-mobile-web="usage-free"]', summary.tier !== "free");
  setHidden(root, '[data-mobile-web="usage-paid"]', summary.tier !== "paid");
  const dailyCell = asElement<HTMLElement>(
    root,
    '[data-mobile-web="usage-daily-value"]',
  )?.parentElement;
  if (dailyCell)
    dailyCell.hidden = summary.tier !== "paid" || !!summary.daily?.unlimited;
  setHidden(root, '[data-mobile-web="usage-credits"]', summary.credits <= 0);
  text(root, '[data-mobile-web="usage-credits-value"]', `${summary.credits}`);
  const usageCard = asElement<HTMLElement>(root, '[data-mobile-web="usage"]');
  if (usageCard) {
    usageCard.dataset.columns =
      summary.tier === "free"
        ? summary.credits > 0
          ? "2"
          : "1"
        : String(
            1 + Number(!summary.daily?.unlimited) + Number(summary.credits > 0),
          );
    usageCard.dataset.tier = summary.tier;
  }
  if (summary.daily) setUsageProgress(root, "daily", summary.daily);
  if (summary.monthly) setUsageProgress(root, "monthly", summary.monthly);
}

export function clearMobileUsage(root: ParentNode): void {
  text(root, '[data-mobile-web="usage-headline"]', uiText("Usage unavailable"));
  setHidden(root, '[data-mobile-web="usage-headline"]', false);
  setHidden(root, '[data-mobile-web="usage-free"]', true);
  setHidden(root, '[data-mobile-web="usage-paid"]', true);
  setHidden(root, '[data-mobile-web="usage-credits"]', true);
  const usageCard = asElement<HTMLElement>(root, '[data-mobile-web="usage"]');
  if (usageCard) {
    delete usageCard.dataset.columns;
    delete usageCard.dataset.tier;
  }
  for (const kind of ["daily", "monthly"] as const) {
    text(root, `[data-mobile-web="usage-${kind}-value"]`, "");
    const track = asElement<HTMLElement>(
      root,
      `[data-mobile-web="usage-${kind}-track"]`,
    );
    const fill = asElement<HTMLElement>(
      root,
      `[data-mobile-web="usage-${kind}-progress"]`,
    );
    if (track) track.hidden = true;
    if (fill) fill.style.width = "0%";
  }
}

export type MobileResultField = "title" | "description";

export interface MobileCopyState {
  title: boolean;
  description: boolean;
}

export function getMobileCopyAnalyticsContext(
  field: MobileResultField,
  copied: boolean,
): { field: MobileResultField; resultStatus: "success" | "failed" } {
  return {
    field,
    resultStatus: copied ? "success" : "failed",
  };
}

export function resetMobileCopyStateOnEdit(
  field: MobileResultField,
  state: MobileCopyState,
): MobileCopyState {
  return {
    ...state,
    [field]: false,
  };
}

export function canReuseMobileGenerationUpload(
  selectedPhotoIds: string[],
  uploadedPhotoIds: string[],
  uploadedPhotoCount: number,
): boolean {
  return (
    uploadedPhotoCount > 0 &&
    selectedPhotoIds.length === uploadedPhotoIds.length &&
    selectedPhotoIds.every((id, index) => uploadedPhotoIds[index] === id)
  );
}

export function revokeMobileUploadedPreviews(
  photos: UploadedMobilePhoto[],
): void {
  photos.forEach((photo) => revokeMobilePreview(photo.previewUrl));
}

function requiresSignIn(code: string): boolean {
  return code === "session_required" || code === "account_changed";
}

function errorDetails(error: unknown): {
  status: number;
  message: string;
  retryable: boolean;
  code: string;
} {
  if (error instanceof MobileApiError) {
    return {
      status: error.status,
      message: error.message,
      retryable: error.retryable,
      code: error.code,
    };
  }
  if (error && typeof error === "object") {
    const record = error as Record<string, unknown>;
    return {
      status: typeof record.status === "number" ? record.status : 0,
      message:
        typeof record.message === "string"
          ? record.message
          : uiText("Something went wrong. Please try again."),
      retryable: record.retryable === true,
      code: typeof record.code === "string" ? record.code : "unknown_error",
    };
  }
  return {
    status: 0,
    message: uiText("Something went wrong. Please try again."),
    retryable: true,
    code: "unknown_error",
  };
}

function progressCopy(state: MobileGenerationState): [string, string] {
  if (state.status === "uploading")
    return [
      uiText("Preparing your photos"),
      uiFormat("Securely uploading {0} of {1} photos", [
        state.completed,
        state.total,
      ]),
    ];
  if (state.status === "generating")
    return [uiText("Writing item description…"), ""];
  return [
    uiText("Preparing your listing"),
    uiText("Your photos are being securely prepared."),
  ];
}

function setGenerationState(
  root: ParentNode,
  state: MobileGenerationState,
  options: { canGenerate?: boolean; hasPhotos?: boolean } = {},
): void {
  const shell = asElement<HTMLElement>(root, '[data-mobile-web="workspace"]');
  if (shell) shell.dataset.state = state.status;
  const progress = asElement<HTMLElement>(
    root,
    '[data-mobile-web="generation-progress"]',
  );
  if (progress)
    progress.hidden =
      state.status !== "uploading" && state.status !== "generating";
  const generateButton = asElement<HTMLButtonElement>(
    root,
    '[data-mobile-web="generate"]',
  );
  const buttonState = getMobileGenerateButtonState({
    status: state.status,
    canGenerate: options.canGenerate !== false,
    hasPhotos: options.hasPhotos !== false,
  });
  if (generateButton) generateButton.disabled = buttonState.disabled;
  const editingDisabled =
    state.status === "uploading" || state.status === "generating";
  root
    .querySelectorAll<HTMLInputElement>(
      '[data-mobile-web="camera-input"], [data-mobile-web="gallery-input"]',
    )
    .forEach((input) => {
      input.disabled = editingDisabled;
    });
  root
    .querySelectorAll<HTMLButtonElement>(
      '[data-mobile-web="add-photo"], [data-photo-remove]',
    )
    .forEach((button) => {
      button.disabled = editingDisabled;
    });
  const [title, copy] = progressCopy(state);
  text(root, '[data-mobile-web="generation-progress-title"]', title);
  text(root, '[data-mobile-web="generation-progress-copy"]', copy);
  setHidden(root, '[data-mobile-web="generation-progress-copy"]', !copy);
  if (state.status === "uploading" || state.status === "generating") {
    text(root, '[data-mobile-web="generation-status"]', "");
  } else if (state.status === "error" || state.status === "quota") {
    text(root, '[data-mobile-web="generation-status"]', state.message);
  } else {
    text(root, '[data-mobile-web="generation-status"]', "");
  }
  text(root, '[data-mobile-web="generation-helper"]', buttonState.helper);
}

export interface MobilePhotoLayoutState {
  hasPhotos: boolean;
  showEmptyState: boolean;
  showPhotoRail: boolean;
  countLabel: string;
}

export function getMobilePhotoLayoutState(
  count: number,
): MobilePhotoLayoutState {
  const photoCount = Math.max(0, Math.floor(count));
  return {
    hasPhotos: photoCount > 0,
    showEmptyState: photoCount === 0,
    showPhotoRail: photoCount > 0,
    countLabel:
      photoCount > 0
        ? uiFormat("{0} photo{1} selected", [
            photoCount,
            photoCount === 1 ? "" : "s",
          ])
        : uiText("No photos yet"),
  };
}

export interface MobileGenerateButtonInput {
  status: MobileGenerationState["status"];
  canGenerate: boolean;
  hasPhotos: boolean;
}

export interface MobileGenerateButtonState {
  disabled: boolean;
  helper: string;
}

export function getMobileGenerateButtonState(
  input: MobileGenerateButtonInput,
): MobileGenerateButtonState {
  const disabled =
    input.status === "uploading" ||
    input.status === "generating" ||
    input.status === "quota" ||
    !input.canGenerate ||
    !input.hasPhotos;
  return {
    disabled,
    helper:
      !input.hasPhotos && input.status === "idle"
        ? uiText("Add at least one photo to continue")
        : "",
  };
}

export function renderPhotos(root: ParentNode, photos: SelectedPhoto[]): void {
  const list = asElement<HTMLElement>(root, '[data-mobile-web="photo-list"]');
  if (!list) return;
  const layout = getMobilePhotoLayoutState(photos.length);
  const emptyState = asElement<HTMLElement>(
    root,
    '[data-mobile-web="photo-empty-state"]',
  );
  if (emptyState) emptyState.hidden = !layout.showEmptyState;
  list.hidden = !layout.showPhotoRail;
  list.querySelectorAll("[data-photo-id]").forEach((item) => item.remove());
  const addButton = list.querySelector('[data-mobile-web="add-photo"]');
  photos.forEach((photo, index) => {
    const tile = document.createElement("div");
    tile.className = "photo-tile";
    tile.dataset.photoId = photo.id;
    tile.setAttribute("role", "listitem");
    const image = document.createElement("img");
    image.src = photo.previewUrl;
    image.alt = uiFormat("Selected photo {0}", [index + 1]);
    image.loading = "lazy";
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "photo-remove";
    remove.dataset.photoRemove = photo.id;
    remove.setAttribute(
      "aria-label",
      uiFormat("Remove photo {0}", [index + 1]),
    );
    remove.textContent = "×";
    tile.append(image, remove);
    if (addButton) list.insertBefore(tile, addButton);
    else list.append(tile);
  });
  text(root, '[data-mobile-web="photo-count"]', layout.countLabel);
  const generateButton = asElement<HTMLButtonElement>(
    root,
    '[data-mobile-web="generate"]',
  );
  if (generateButton && photos.length === 0) generateButton.disabled = true;
}

function updateLanguageControls(
  root: ParentNode,
  languages: MobileLanguagePreferences,
): void {
  const labels = {
    title: languages.titleLanguageCode,
    description: languages.descriptionLanguageCode,
  } as const;
  for (const [kind, code] of Object.entries(labels)) {
    const trigger = asElement<HTMLButtonElement>(
      root,
      `[data-mobile-language-trigger="${kind}"]`,
    );
    const label = asElement<HTMLElement>(
      root,
      `[data-mobile-language-label="${kind}"]`,
    );
    const options = root.querySelectorAll<HTMLElement>(
      `[data-mobile-language-option="${kind}"]`,
    );
    const selected = Array.from(options).find(
      (option) => option.dataset.value === code,
    );
    if (trigger) trigger.dataset.value = code;
    if (label && selected)
      label.textContent = selected.textContent?.trim() ?? code;
    options.forEach((option) => {
      const isSelected = option.dataset.value === code;
      option.classList.toggle("is-selected", isSelected);
      option.setAttribute("aria-selected", String(isSelected));
    });
  }
}

function persistLanguage(
  kind: "title" | "description",
  code: string,
): MobileLanguagePreferences {
  const storage = getStorage();
  const current = safeLanguagePreferences();
  if (storage)
    storage.setItem(
      kind === "title"
        ? "selectedTitleLanguage"
        : "selectedDescriptionLanguage",
      code,
    );
  return {
    ...current,
    [kind === "title" ? "titleLanguageCode" : "descriptionLanguageCode"]: code,
  };
}

function updateFormattingControls(
  root: ParentNode,
  formatting: FormattingPreferences,
): void {
  root
    .querySelectorAll<HTMLElement>('[data-mobile-format-option="length"]')
    .forEach((item) => {
      const selected = item.dataset.value === formatting.descriptionLength;
      item.classList.toggle("is-selected", selected);
      item.setAttribute("aria-pressed", String(selected));
    });
  root
    .querySelectorAll<HTMLElement>('[data-mobile-format-option="shape"]')
    .forEach((item) => {
      const selected =
        (item.dataset.value === "bullets") === formatting.useBulletPoints;
      item.classList.toggle("is-selected", selected);
      item.setAttribute("aria-pressed", String(selected));
    });
  text(
    root,
    "[data-mobile-format-summary]",
    `${formatting.descriptionLength === "long" ? uiText("Long") : uiText("Short")} · ${formatting.useBulletPoints ? uiText("Bullet points") : uiText("Paragraphs")}`,
  );
}

function showAuth(root: ParentNode): void {
  closeMobileProfileMenu(root, false);
  renderMobileAuthStep(root, null);
  setHidden(root, '[data-mobile-web="auth-card"]', false);
  setHidden(root, '[data-mobile-web="direct-sign-in"]', true);
  setHidden(root, '[data-mobile-web="app-view"]', true);
  setHidden(root, '[data-mobile-web="state-card"]', true);
  setHidden(root, '[data-mobile-web="profile-menu-root"]', true);
  setHidden(root, '[data-mobile-web="sign-out"]', true);
  setHidden(root, '[data-mobile-web="usage"]', true);
  setHidden(root, '[data-mobile-web="upgrade"]', true);
  setHidden(root, '[data-mobile-web="manage-billing"]', true);
}

function showApp(root: ParentNode): void {
  closeMobileProfileMenu(root, false);
  setHidden(root, '[data-mobile-web="auth-card"]', true);
  setHidden(root, '[data-mobile-web="direct-sign-in"]', true);
  setHidden(root, '[data-mobile-web="app-view"]', false);
  setHidden(root, '[data-mobile-web="state-card"]', true);
  setHidden(root, '[data-mobile-web="profile-menu-root"]', false);
  setHidden(root, '[data-mobile-web="sign-out"]', false);
  setHidden(root, '[data-mobile-web="usage"]', false);
}

function showState(
  root: ParentNode,
  title: string,
  copy: string,
  action?: string,
): void {
  closeMobileProfileMenu(root, false);
  setHidden(root, '[data-mobile-web="auth-card"]', true);
  setHidden(root, '[data-mobile-web="app-view"]', true);
  setHidden(root, '[data-mobile-web="state-card"]', false);
  setHidden(root, '[data-mobile-web="profile-menu-root"]', true);
  text(root, '[data-mobile-web="state-title"]', title);
  text(root, '[data-mobile-web="state-copy"]', copy);
  setHidden(root, '[data-mobile-web="state-copy"]', !copy);
  const button = asElement<HTMLButtonElement>(
    root,
    '[data-mobile-web="state-action"]',
  );
  if (button) {
    button.hidden = !action;
    button.textContent = action ?? "";
  }
}

export function mountMobileWebApp(
  root: MobileAppRoot = document.body as MobileAppRoot,
): () => void {
  const rootWithMatches = root as MobileAppRoot & {
    matches?: (selector: string) => boolean;
  };
  const shell =
    (typeof rootWithMatches.matches === "function" &&
      rootWithMatches.matches('[data-mobile-web="workspace"]') &&
      root) ||
    asElement<HTMLElement>(root, '[data-mobile-web="workspace"]');
  if (!shell) return () => undefined;
  initializeUiLocale(shell);
  let disposed = false;
  let session: Awaited<ReturnType<typeof getBrowserSession>> = null;
  const userModels = mountUserModels(
    root,
    () => session?.user.id,
    async (interactive) => {
      const owner = session?.user.id;
      const usage = await refreshUsage();
      if (!owner || disposed || session?.user.id !== owner || !usage)
        return false;
      if (
        usage.blockedReason === "free_lifetime_limit" &&
        usage.allowModelAfterTrial === true
      )
        return true;
      if (usage.canGenerate === false) {
        if (interactive)
          showPaywall(usage, usage.blockedReason || undefined, "feature_lock");
        return false;
      }
      return true;
    },
  );
  let photos: SelectedPhoto[] = [];
  let uploadSession: MobileUploadSession | null = null;
  let uploadedPhotos: UploadedMobilePhoto[] = [];
  let uploadedPhotoIds: string[] = [];
  let activeController: AbortController | null = null;
  let requestId: string | undefined;
  let resultEdits: ReturnType<typeof trackResultEdits> | undefined;
  let exposeResult: (() => void) | undefined;
  let canGenerate: boolean | null = null;
  let cancellationRequested = false;
  let language = safeLanguagePreferences();
  let formatting = safeFormattingPreferences();
  let state: MobileGenerationState = { status: "idle" };
  const listeners: Array<() => void> = [];
  if (typeof document !== "undefined" && document.documentElement) {
    const html = document.documentElement;
    const previousModality = html.dataset.mobileWebFocus;
    const pointerFocus = () => {
      if (html.dataset.mobileWebFocus !== "pointer")
        html.dataset.mobileWebFocus = "pointer";
    };
    const keyboardFocus = () => {
      if (html.dataset.mobileWebFocus !== "keyboard")
        html.dataset.mobileWebFocus = "keyboard";
    };
    pointerFocus();
    document.addEventListener("pointerdown", pointerFocus, true);
    document.addEventListener("keydown", keyboardFocus, true);
    listeners.push(() => {
      document.removeEventListener("pointerdown", pointerFocus, true);
      document.removeEventListener("keydown", keyboardFocus, true);
      if (previousModality) html.dataset.mobileWebFocus = previousModality;
      else delete html.dataset.mobileWebFocus;
    });
  }
  listeners.push(() => closeMobileProfileMenu(root, false));
  let copiedTitle = false;
  let copiedDescription = false;
  let disposePhotoFirst: (() => void) | undefined;
  let disposeAuthPreview: (() => void) | undefined;
  let authScreen = 0;
  const clearAuthPreview = () => {
    authScreen++;
    asElement(root, "[data-guest-ready]")?.removeAttribute("data-guest-ready");
    disposeAuthPreview?.();
    disposeAuthPreview = undefined;
    asElement(root, '[data-mobile-web="auth-card"]')?.removeAttribute(
      "data-photo-first-auth",
    );
  };
  const openAuth = (preview = false, ready = false) => {
    clearAuthPreview();
    const draftSignIn = preview && photoFirstIntentInTab();
    if (draftSignIn)
      asElement(root, '[data-mobile-web="auth-card"]')?.setAttribute(
        "data-photo-first-auth",
        "",
      );
    if (ready)
      asElement(root, '[data-mobile-web="auth-card"]')?.setAttribute(
        "data-guest-ready",
        "",
      );
    showAuth(root);
    if (!draftSignIn) return;
    const screen = authScreen;
    void import("./photoFirstAuthPreview.js")
      .then(({ mountPhotoFirstAuthPreview }) => {
        if (!disposed && screen === authScreen)
          disposeAuthPreview = mountPhotoFirstAuthPreview(root);
      })
      .catch(() => undefined);
  };
  const openApp = () => {
    clearAuthPreview();
    const email = guestCheckoutEmail(session);
    text(root, '[data-mobile-web="account-email"]', email ?? "");
    setHidden(root, '[data-mobile-web="account-email"]', !email);
    showApp(root);
  };
  const showPhotoFirstSignIn = (
    source: "header" | "generate" | "save" | "next",
  ) => {
    disposePhotoFirst?.();
    disposePhotoFirst = undefined;
    openAuth(source !== "header", source === "save" || source === "next");
    if (source !== "header")
      void trackMobileEvent("photo_first_auth_gate", {
        entryPoint:
          source === "generate"
            ? "generate_draft"
            : source === "save"
              ? "save_draft"
              : "next_item",
      });
    const title = asElement<HTMLElement>(root, "#mobile-auth-title");
    title?.setAttribute("tabindex", "-1");
    title?.focus();
  };
  listeners.push(() => disposePhotoFirst?.(), clearAuthPreview);
  const preparePhotoFirstAuth = async (
    kind: "email" | "google",
    email?: string,
  ) => {
    const { setPhotoFirstAuth } = await import("./photoFirstStorage.js");
    await setPhotoFirstAuth(kind, email);
  };
  let checkoutReturnHandled = false;
  let draftWorkspace: ReturnType<typeof mountDraftWorkspace> | undefined;
  let latestUsage: MobileUsage | null = null;
  let paywall: ReturnType<typeof mountMobilePaywall> | undefined;
  const extensionSuggestion = mountExtensionSuggestion(
    root,
    () => session?.user.id,
    () => session?.user.email,
  );
  const suggestExtension = () => {
    void extensionSuggestion.suggest();
  };
  root.addEventListener("mobile-copy-complete", suggestExtension);
  listeners.push(() => {
    root.removeEventListener("mobile-copy-complete", suggestExtension);
    extensionSuggestion.dispose();
  });
  listeners.push(() => paywall?.dispose());
  const manageIntent = "autolister:guest-manage:v1";
  const signInForBilling = async (route: "1" | "credits", manage = false) => {
    const owner = session?.user.id;
    if (!owner || !session?.user.is_anonymous) return;
    await draftWorkspace?.flush();
    if (disposed || owner !== session?.user.id) return;
    if (
      draftWorkspace?.hasUnsaved() &&
      !window.confirm(
        uiText(
          "Leave this workspace? Unsaved edits and unfinished photos may be lost. Saved drafts will stay in this browser.",
        ),
      )
    )
      return;
    if (manage && guestCheckoutEmail(session)) {
      try {
        sessionStorage.setItem(
          manageIntent,
          JSON.stringify({ owner, expires: Date.now() + 60000 }),
        );
      } catch {
        // Billing remains available without the optional prefill.
      }
    }
    window.location.assign("/app?signin=1&plans=" + route);
  };
  const showPaywall = (
    usage: MobileUsage,
    requested: string | undefined,
    entryPoint: MobilePaywallEntryPoint,
    batch?: BatchOffer,
  ) => {
    if (draftWorkspace?.checkingPayment) return false;
    if (!getMobilePaywall(usage, requested)) return false;
    extensionSuggestion.close();
    paywall ??= mountMobilePaywall(root, {
      userId: () => session?.user.id,
      anonymous: () => session?.user.is_anonymous === true,
      signInForBilling,
      flush: async () => {
        await draftWorkspace?.flush();
      },
    });
    closeMobileProfileMenu(root, false);
    draftWorkspace?.closeOverlays();
    return paywall.show(usage, requested, entryPoint, batch);
  };
  async function claimFirstDraft(owner: string, receipt: string) {
    const result = await fetchMobileJson<{ claimed: boolean }>(
      "/api/first-draft",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          receipt,
          ...(!session?.user.is_anonymous ? { webFeedback: true } : {}),
        }),
        signal: AbortSignal.timeout(8000),
      },
      { expectedUserId: owner },
    );
    // False means the receipt already settled or expired.
    if (typeof result?.claimed !== "boolean")
      throw new Error("first_draft_unavailable");
  }

  async function retryFirstDraft(owner: string) {
    const key = "autolister:pending-first-draft:" + owner;
    const storage = getStorage();
    let raw: string | null;
    try {
      raw = storage?.getItem(key) ?? null;
    } catch {
      return true;
    }
    if (!raw) return true;
    try {
      const { receipt, expires } = JSON.parse(raw);
      if (validDraftId(receipt) && expires > Date.now())
        await claimFirstDraft(owner, receipt);
      if (storage?.getItem(key) === raw) storage.removeItem(key);
      return true;
    } catch {
      return false;
    }
  }

  const openDraftWorkspace = () => {
    if (
      draftWorkspace ||
      !session ||
      !window.__AUTOLISTER_MOBILE_WEB_CONFIG__?.draftsEnabled
    )
      return;
    const workspace = asElement<HTMLElement>(root, "[data-draft-workspace]");
    if (!workspace) return;
    const storage = getStorage();
    let chosenStyle: DraftSettings | undefined;
    try {
      chosenStyle = storage
        ? (applyPreAuthStyle(storage, session.user.id) ?? undefined)
        : undefined;
    } catch {
      showState(
        root,
        uiText("Your style is still saved"),
        uiText("We could not apply it to this account. Please try again."),
        uiText("Try again"),
      );
      return;
    }
    const initialSettings: DraftSettings = {
      titleLanguageCode: language.titleLanguageCode,
      descriptionLanguageCode: language.descriptionLanguageCode,
      ...formatting,
      useHashtags: true,
      useEmojis: true,
      ...chosenStyle,
    };
    shell.dataset.draftsEnabled = "true";
    const owner = session.user.id;
    const batchEntry = window.location.hash === "#batch";
    if (batchEntry) {
      // Use the workspace's normal history restoration for this explicit entry.
      window.history.replaceState(
        { ...window.history.state, draftWorkspace: { owner, bulk: true } },
        "",
        window.location.pathname + window.location.search,
      );
    }
    draftWorkspace = mountDraftWorkspace(workspace, {
      ...(!batchEntry && photoFirstPendingHint()
        ? {
            importFirstItem: async (settings: DraftSettings) => {
              const { importPhotoFirstDraft } =
                await import("./photoFirstStorage.js");
              if (disposed || session?.user.id !== owner) return null;
              const imported = await importPhotoFirstDraft(
                owner,
                settings,
                async (receipt) => {
                  try {
                    await claimFirstDraft(owner, receipt);
                  } catch (error) {
                    if (disposed || session?.user.id !== owner) throw error;
                    await claimFirstDraft(owner, receipt);
                  }
                },
              );
              if (
                imported &&
                !imported.batch?.continue &&
                !disposed &&
                session?.user.id === owner
              )
                void refreshUsage();
              if (
                imported &&
                paidItem === imported.draftId &&
                !disposed &&
                session?.user.id === owner
              ) {
                if (imported.batch?.continue) imported.batch.paidHere = true;
                paidItem = undefined;
                finishGuestPack(owner);
              }
              return imported;
            },
          }
        : {}),
      userId: session.user.id,
      onModelSetup: () => userModels.openSetup(owner),
      onUsageChange: () => refreshUsage(),
      onGenerationBlocked: (usage, code, batch) =>
        usage ? showPaywall(usage, code, "generation_limit", batch) : false,
      onGetMoreDrafts: () => {
        if (latestUsage && !showPaywall(latestUsage, undefined, "plans_link"))
          showPaywall(latestUsage, "plans", "plans_link");
      },
      onViewPlans: () => {
        if (latestUsage) showPaywall(latestUsage, "feature", "feature_lock");
      },
      defaultSettings: initialSettings,
      resetBatchSettings: Boolean(chosenStyle),
      startWithNewItem: true,
    });
    if (latestUsage) draftWorkspace.updateUsage(latestUsage);
    void userModels.refresh(session.user.id);
  };
  const checkoutReturnStatus = readCheckoutReturnStatus();
  let paidItem: string | undefined;
  const guestReturn = new URLSearchParams(window.location.search).get(
    "guest_pack",
  );
  const vintedDestination = getMobileVintedDestination();

  const bind = (
    element: EventTarget | null,
    event: string,
    handler: EventListener,
  ): void => {
    if (!element) return;
    element.addEventListener(event, handler);
    listeners.push(() => element.removeEventListener(event, handler));
  };

  const applyGenerationState = (): void => {
    setGenerationState(root, state, {
      canGenerate: canGenerate !== false,
      hasPhotos: photos.length > 0,
    });
  };

  const refreshUsage = async (
    afterCheckout = false,
    batch?: RefreshAfterCheckoutOptions["batch"],
  ): Promise<MobileUsage | null> => {
    if (disposed) return null;
    const owner = session?.user.id;
    try {
      const settled = !owner || (await retryFirstDraft(owner));
      if (disposed || session?.user.id !== owner) return null;
      const usage = afterCheckout
        ? await refreshAfterCheckout({ expectedUserId: owner, batch })
        : await loadUsage();
      if (disposed || session?.user.id !== owner || batch?.signal.aborted)
        return null;
      if (
        !settled &&
        usage.plan?.tier === "free" &&
        usage.limits?.freeLifetime === 1 &&
        usage.remaining?.freeLifetime === 1 &&
        !usage.remaining.packCredits
      ) {
        usage.canGenerate = false;
        usage.blockedReason = "service_unavailable";
      }
      canGenerate = usage.canGenerate !== false;
      latestUsage = usage;
      draftWorkspace?.updateUsage(usage);
      renderMobileUsage(root, usage);
      setBillingControls(root, usage);
      if (usage.canGenerate === false) {
        state = {
          status: "quota",
          message: uiText("You have reached your current generation limit."),
        };
      } else if (state.status === "quota") {
        state = { status: "idle" };
      }
      applyGenerationState();
      const url = new URL(window.location.href);
      const billing = getAppEntryBilling(url.searchParams);
      if (billing && showPaywall(usage, billing, "plans_link")) {
        url.searchParams.delete("plans");
        url.searchParams.delete("interval");
        url.searchParams.delete("selection");
        window.history.replaceState(
          {},
          "",
          url.pathname + url.search + url.hash,
        );
      }
      return usage;
    } catch (error) {
      if (disposed || session?.user.id !== owner || batch?.signal.aborted)
        return null;
      if (requiresSignIn(errorDetails(error).code)) {
        userModels.reset();
        session = null;
        activeController?.abort();
        await cleanupServerSession("cancelled");
        clearPreviews();
        draftWorkspace?.dispose();
        draftWorkspace = undefined;
        openAuth();
      } else {
        clearMobileUsage(root);
        setBillingControls(root, null);
      }
      return null;
    }
  };

  const clearPreviews = (): void => {
    photos.forEach((photo) => URL.revokeObjectURL(photo.previewUrl));
    photos = [];
    renderPhotos(root, photos);
    applyGenerationState();
  };

  const clearUploadedPhotos = (): void => {
    revokeMobileUploadedPreviews(uploadedPhotos);
    uploadedPhotos = [];
    uploadedPhotoIds = [];
  };

  const cleanupServerSession = async (
    phase: "cancelled" | "post-generation",
  ): Promise<void> => {
    const current = uploadSession;
    uploadSession = null;
    clearUploadedPhotos();
    if (current)
      await cleanupUploadSession(current, phase).catch(() => undefined);
  };

  const renderResult = (result: MobileGenerationResult): void => {
    const resultSection = asElement<HTMLElement>(
      root,
      '[data-mobile-web="listing-result"]',
    );
    if (!resultSection) return;
    const titleInput = asElement<HTMLInputElement>(
      root,
      '[data-mobile-web="result-title"]',
    );
    const descriptionInput = asElement<HTMLTextAreaElement>(
      root,
      '[data-mobile-web="result-description"]',
    );
    if (titleInput) titleInput.value = result.title;
    if (descriptionInput) descriptionInput.value = result.description;
    copiedTitle = false;
    copiedDescription = false;
    text(root, '[data-mobile-web="copy-title-status"]', "");
    text(root, '[data-mobile-web="copy-description-status"]', "");
    setHidden(root, '[data-mobile-web="result-done"]', true);
    const vintedAction = asElement<HTMLAnchorElement>(
      root,
      '[data-mobile-web="vinted-action"]',
    );
    if (vintedAction) {
      vintedAction.href = vintedDestination.url;
      vintedAction.dataset.countryCode = vintedDestination.countryCode;
    }
    resultSection.hidden = false;
  };

  const updateResultCompletion = (): void => {
    const complete = copiedTitle && copiedDescription;
    setHidden(root, '[data-mobile-web="result-done"]', !complete);
    if (complete)
      text(
        root,
        '[data-mobile-web="result-done"]',
        uiText("Both fields copied. Open Vinted when you are ready."),
      );
  };

  const runGeneration = async (): Promise<void> => {
    if (
      disposed ||
      !session ||
      photos.length === 0 ||
      canGenerate === false ||
      state.status === "uploading" ||
      state.status === "generating"
    )
      return;
    activeController?.abort();
    activeController = new AbortController();
    cancellationRequested = false;
    const selectedPhotoIds = photos.map((photo) => photo.id);
    const reuseUpload = Boolean(
      requestId &&
      uploadSession &&
      canReuseMobileGenerationUpload(
        selectedPhotoIds,
        uploadedPhotoIds,
        uploadedPhotos.length,
      ),
    );
    state = { status: "uploading", completed: 0, total: photos.length };
    applyGenerationState();
    let generationStarted = false;
    try {
      if (!reuseUpload) {
        if (uploadSession) await cleanupServerSession("cancelled");
        requestId = createMobileGenerationRequestId();
        uploadSession = createMobileUploadSession(session.access_token);
        uploadedPhotoIds = [];
        uploadedPhotos = await uploadSelectedPhotos(
          uploadSession,
          photos.map((photo) => photo.file),
          activeController.signal,
          (progress: MobileUploadProgress) => {
            if (disposed || cancellationRequested) return;
            state = { status: "uploading", ...progress };
            applyGenerationState();
          },
        );
        uploadedPhotoIds = selectedPhotoIds;
        void trackMobileEvent("upload_complete", {
          imageCount: photos.length,
        });
      }
      if (disposed || cancellationRequested) return;
      state = { status: "generating" };
      applyGenerationState();
      const owner = session.user.id;
      const input: MobileGenerationInput = {
        expectedUserId: owner,
        imageUrls: uploadedPhotos.map((photo) => photo.url),
        titleLanguageCode: language.titleLanguageCode,
        descriptionLanguageCode: language.descriptionLanguageCode,
        descriptionLength: formatting.descriptionLength,
        useBulletPoints: formatting.useBulletPoints,
        requestId,
        signal: activeController.signal,
      };
      generationStarted = true;
      const attempt = requestId;
      const result = await generateListing(input);
      if (disposed || cancellationRequested || session?.user.id !== owner)
        return;
      requestId = undefined;
      state = { status: "success", result };
      applyGenerationState();
      renderResult(result);
      resultEdits?.close("new_generation");
      resultEdits =
        attempt && session?.user.id === owner
          ? trackResultEdits(result, attempt, (context) => {
              if (session?.user.id !== owner) return;
              void sendResultEdit(owner, context).catch(() => {});
            })
          : undefined;
      exposeResult = () => {
        if (
          !resultEdits ||
          !attempt ||
          session?.user.id !== owner ||
          document.visibilityState !== "visible"
        )
          return;
        const ready = (["title", "description"] as const).every((field) => {
          const node = asElement<HTMLInputElement | HTMLTextAreaElement>(
            root,
            `[data-mobile-web="result-${field}"]`,
          );
          return (
            node &&
            !node.matches(":disabled") &&
            !node.readOnly &&
            node.value === result[field] &&
            node.getClientRects().length &&
            (!node.checkVisibility ||
              node.checkVisibility({ visibilityProperty: true }))
          );
        });
        if (ready && resultEdits.expose()) {
          exposeResult = undefined;
          void sendResultEdit(
            owner,
            {
              generationAttemptId: attempt,
              generationRequestId: attempt,
              mode: "mobile_result",
            },
            "generation_output_visible",
          ).catch(() => {});
        }
      };
      exposeResult();
      void trackMobileEvent("generation_success", {
        generationAttemptId: resultEdits ? attempt : undefined,
        imageCount: photos.length,
        titleLanguageCode: language.titleLanguageCode,
        descriptionLanguageCode: language.descriptionLanguageCode,
        descriptionLength: formatting.descriptionLength,
        useBulletPoints: formatting.useBulletPoints,
        count: result.description.length,
      });
      await cleanupServerSession("post-generation");
      clearPreviews();
      await refreshUsage();
    } catch (error) {
      const details = errorDetails(error);
      if (disposed) return;
      if (requiresSignIn(details.code)) {
        userModels.reset();
        session = null;
        await cleanupServerSession("cancelled");
        clearPreviews();
        state = { status: "idle" };
        openAuth();
        return;
      }
      const cancelled = cancellationRequested || details.code === "aborted";
      if (!cancelled) {
        void trackMobileEvent("generation_error", {
          status: details.status,
          errorCode: details.code,
          retryable: details.retryable,
        });
      }
      if (cancelled) {
        await cleanupServerSession("cancelled");
        requestId = undefined;
        clearPreviews();
        state = {
          status: "error",
          message: uiText("Photo generation was cancelled."),
          retryable: false,
        };
        applyGenerationState();
        return;
      }
      const retryableGenerationError =
        generationStarted &&
        (GENERATION_RETRY_STATUSES.has(details.status) ||
          (details.status === 0 && details.retryable) ||
          (details.status === 429 &&
            ["burst_limit", "service_unavailable"].includes(details.code)));
      if (!retryableGenerationError) {
        await cleanupServerSession("cancelled");
        requestId = undefined;
      }
      const usage =
        details.status === 403 || details.status === 429
          ? await refreshUsage()
          : null;
      const isQuota =
        (details.status === 403 || details.status === 429) &&
        usage?.canGenerate === false;
      state = isQuota
        ? { status: "quota", message: details.message }
        : {
            status: "error",
            message: details.message,
            retryable: retryableGenerationError,
          };
      applyGenerationState();
    } finally {
      activeController = null;
      if (!disposed) {
        applyGenerationState();
        const button = asElement<HTMLButtonElement>(
          root,
          '[data-mobile-web="generate"]',
        );
        if (button) {
          setGenerateButtonLabel(
            root,
            state.status === "error" && state.retryable
              ? uiText("Try again")
              : uiText("Generate listing"),
          );
        }
      }
    }
  };

  const acceptFiles = (event: Event): void => {
    if (state.status === "uploading" || state.status === "generating") return;
    const input = event.currentTarget as HTMLInputElement;
    const files = Array.from(input.files ?? []);
    if (!files.length) return;
    photos.push(
      ...files.map((file) => ({
        id: uuid(),
        file,
        previewUrl: URL.createObjectURL(file),
      })),
    );
    input.value = "";
    renderPhotos(root, photos);
    applyGenerationState();
  };

  bind(
    asElement(root, '[data-mobile-web="camera-input"]'),
    "change",
    acceptFiles,
  );
  bind(
    asElement(root, '[data-mobile-web="gallery-input"]'),
    "change",
    acceptFiles,
  );
  bind(asElement(root, '[data-mobile-web="add-photo"]'), "click", () => {
    if (state.status === "uploading" || state.status === "generating") return;
    asElement<HTMLInputElement>(
      root,
      '[data-mobile-web="gallery-input"]',
    )?.click();
  });
  bind(
    asElement(root, '[data-mobile-web="photo-empty-state"]'),
    "click",
    () => {
      if (state.status === "uploading" || state.status === "generating") return;
      asElement<HTMLInputElement>(
        root,
        '[data-mobile-web="gallery-input"]',
      )?.click();
    },
  );
  bind(asElement(root, '[data-mobile-web="photo-list"]'), "click", (event) => {
    if (state.status === "uploading" || state.status === "generating") return;
    const target = event.target as HTMLElement;
    const id = target.closest<HTMLElement>("[data-photo-remove]")?.dataset
      .photoRemove;
    if (!id) return;
    const photo = photos.find((item) => item.id === id);
    if (photo) URL.revokeObjectURL(photo.previewUrl);
    photos = photos.filter((item) => item.id !== id);
    renderPhotos(root, photos);
    applyGenerationState();
  });
  bind(
    asElement(root, '[data-mobile-web="generate"]'),
    "click",
    () => void runGeneration(),
  );
  bind(
    asElement(root, '[data-mobile-web="cancel-generation"]'),
    "click",
    () => {
      cancellationRequested = true;
      activeController?.abort();
    },
  );
  bind(asElement(root, '[data-mobile-web="new-item"]'), "click", () => {
    resultEdits?.close("new_item");
    setHidden(root, '[data-mobile-web="listing-result"]', true);
    copiedTitle = false;
    copiedDescription = false;
    state = { status: "idle" };
    applyGenerationState();
    requestId = undefined;
    renderPhotos(root, photos);
  });
  const copyResultField = async (field: MobileResultField): Promise<void> => {
    const selector =
      field === "title"
        ? '[data-mobile-web="result-title"]'
        : '[data-mobile-web="result-description"]';
    const statusSelector =
      field === "title"
        ? '[data-mobile-web="copy-title-status"]'
        : '[data-mobile-web="copy-description-status"]';
    const input = asElement<HTMLInputElement | HTMLTextAreaElement>(
      root,
      selector,
    );
    if (!input) return;
    const copied = await copyListingField(field, input.value);
    if (disposed) return;
    text(
      root,
      statusSelector,
      copied ? uiText("Copied ✓") : uiText("Could not copy. Try again."),
    );
    void trackMobileEvent("copy", getMobileCopyAnalyticsContext(field, copied));
    if (!copied) return;
    suggestExtension();
    if (field === "title") copiedTitle = true;
    else copiedDescription = true;
    if (typeof navigator !== "undefined") navigator.vibrate?.(20);
    updateResultCompletion();
  };
  bind(
    asElement(root, '[data-mobile-web="copy-title"]'),
    "click",
    () => void copyResultField("title"),
  );
  bind(
    asElement(root, '[data-mobile-web="copy-description"]'),
    "click",
    () => void copyResultField("description"),
  );
  const markResultEdited = (field: MobileResultField): void => {
    const nextState = resetMobileCopyStateOnEdit(field, {
      title: copiedTitle,
      description: copiedDescription,
    });
    copiedTitle = nextState.title;
    copiedDescription = nextState.description;
    text(
      root,
      field === "title"
        ? '[data-mobile-web="copy-title-status"]'
        : '[data-mobile-web="copy-description-status"]',
      "",
    );
    updateResultCompletion();
  };
  for (const field of ["title", "description"] as const) {
    const node = asElement<HTMLInputElement | HTMLTextAreaElement>(
      root,
      `[data-mobile-web="result-${field}"]`,
    );
    bind(node, "input", (event) => {
      if (node && event.isTrusted) resultEdits?.edit(field, node.value);
      markResultEdited(field);
    });
    bind(node, "focusout", () => resultEdits?.flush("focusout"));
  }
  bind(document, "visibilitychange", () => {
    if (document.visibilityState === "hidden") resultEdits?.flush("hidden");
    else exposeResult?.();
  });
  bind(window, "pagehide", () => resultEdits?.close("pagehide"));
  const vintedAction = asElement<HTMLAnchorElement>(
    root,
    '[data-mobile-web="vinted-action"]',
  );
  if (vintedAction) {
    vintedAction.href = vintedDestination.url;
    vintedAction.dataset.countryCode = vintedDestination.countryCode;
  }
  bind(vintedAction, "click", () => {
    void trackMobileEvent("vinted_click", {
      countryCode: vintedDestination.countryCode,
    });
  });
  const profileMenuRoot = asElement<HTMLElement>(
    root,
    '[data-mobile-web="profile-menu-root"]',
  );
  const profileMenuTrigger = asElement<HTMLButtonElement>(
    root,
    '[data-mobile-web="profile-menu-trigger"]',
  );
  bind(profileMenuTrigger, "click", () => toggleMobileProfileMenu(root));
  bind(asElement(root, '[data-mobile-web="close-account"]'), "click", () => {
    closeMobileProfileMenu(root);
    profileMenuTrigger?.focus();
  });
  bind(document, "keydown", (event) => {
    if (
      (event as KeyboardEvent).key === "Escape" &&
      asElement<HTMLElement>(root, '[data-mobile-web="profile-menu"]')
        ?.hidden === false
    ) {
      closeMobileProfileMenu(root);
      profileMenuTrigger?.focus();
    }
  });
  if (typeof document !== "undefined" && profileMenuRoot) {
    bind(document, "click", (event) => {
      if (!profileMenuRoot.contains(event.target as Node))
        closeMobileProfileMenu(root);
    });
  }
  bind(asElement(root, '[data-mobile-web="upgrade"]'), "click", (event) => {
    event.preventDefault();
    if (latestUsage) showPaywall(latestUsage, "plans", "profile_menu");
  });
  const buyCredits = asElement<HTMLElement>(
    root,
    '[data-mobile-web="buy-credits"]',
  );
  if (buyCredits)
    buyCredits.textContent = getBillingCopy(
      navigator.language || "en",
    ).buyCredits;
  bind(buyCredits, "click", () => {
    if (latestUsage) showPaywall(latestUsage, "credits", "profile_menu");
  });
  bind(
    asElement(root, '[data-mobile-web="manage-billing"]'),
    "click",
    (event) => {
      const button = event.currentTarget as HTMLButtonElement;
      const label = button.textContent;
      button.disabled = true;
      button.setAttribute("aria-busy", "true");
      button.textContent = uiText("Opening billing…");
      void (
        session?.user.is_anonymous
          ? signInForBilling("1", true)
          : openMobilePortal().then(({ url }) => window.location.assign(url))
      )
        .catch(() => {
          if (!disposed)
            text(
              root,
              shell.dataset.draftsEnabled === "true"
                ? '[data-mobile-web="account-status"]'
                : '[data-mobile-web="generation-status"]',
              uiText("Could not open billing. Please try again."),
            );
        })
        .finally(() => {
          if (!disposed) {
            button.textContent = label;
            button.removeAttribute("aria-busy");
            button.disabled = false;
          }
        });
    },
  );
  bind(
    asElement(root, '[data-mobile-web="google-sign-in"]'),
    "click",
    () =>
      void (
        !switchingCheckoutAccount && photoFirstIntentInTab()
          ? preparePhotoFirstAuth("google").then(() => signInWithGoogle())
          : signInWithGoogle()
      ).catch(() =>
        disposed
          ? undefined
          : authStatus(
              uiText("Could not open Google sign-in. Try again."),
              true,
            ),
      ),
  );
  const authStatus = (message: string, error = false) => {
    text(root, '[data-mobile-web="auth-status"]', message);
    const status = asElement<HTMLElement>(
      root,
      '[data-mobile-web="auth-status"]',
    );
    if (status) status.dataset.tone = error ? "error" : "neutral";
  };
  const resendCode = asElement<HTMLButtonElement>(
    root,
    '[data-mobile-web="resend-code"]',
  );
  const codeInput = asElement<HTMLInputElement>(root, "#mobile-otp");
  const codeForm = asElement<HTMLFormElement>(
    root,
    '[data-mobile-web="otp-form"]',
  );
  const verifyCode = asElement<HTMLButtonElement>(
    root,
    '[data-mobile-web="verify-code"]',
  );
  const changeEmail = asElement<HTMLButtonElement>(
    root,
    '[data-mobile-web="change-email"]',
  );
  let emailPending = false;
  let switchingCheckoutAccount = false;
  let verificationPending = false;
  const codeSlots = Array.from(
    root.querySelectorAll<HTMLElement>("[data-otp-slot]"),
  );
  const syncCodeSlots = () => {
    if (!codeInput || !codeSlots.length) return;
    const focused = codeInput.ownerDocument.activeElement === codeInput;
    const start = codeInput.selectionStart ?? codeInput.value.length;
    const end = codeInput.selectionEnd ?? start;
    codeSlots.forEach((slot, index) => {
      const digit = codeInput.value[index] || "";
      if (slot.textContent !== digit) slot.textContent = digit;
      slot.dataset.active = String(focused && index === Math.min(start, 5));
      slot.dataset.selected = String(focused && index >= start && index < end);
    });
  };
  const codeStatus = (message: string, error = false, invalid = error) => {
    const status = asElement<HTMLElement>(
      root,
      '[data-mobile-web="otp-status"]',
    );
    if (status) {
      status.textContent = message;
      status.dataset.tone = error ? "error" : "neutral";
    }
    if (codeInput) codeInput.setAttribute("aria-invalid", String(invalid));
  };
  const setCodeBusy = (busy: boolean) => {
    if (codeInput) codeInput.readOnly = busy;
    for (const button of [verifyCode, resendCode, changeEmail]) {
      if (button) button.disabled = busy;
    }
    verifyCode?.setAttribute("aria-busy", String(busy));
  };
  bind(resendCode, "click", () => {
    asElement<HTMLFormElement>(
      root,
      '[data-mobile-web="email-form"]',
    )?.requestSubmit();
  });
  bind(
    asElement<HTMLFormElement>(root, '[data-mobile-web="email-form"]'),
    "submit",
    (event) => {
      event.preventDefault();
      if (emailPending || verificationPending) return;
      emailPending = true;
      const form = event.currentTarget as HTMLFormElement;
      const email =
        (new FormData(form).get("email") as string | null)?.trim() ?? "";
      const submit = form.querySelector<HTMLButtonElement>(
        'button[type="submit"]',
      );
      if (submit) submit.disabled = true;
      setCodeBusy(true);
      authStatus("");
      void (
        !switchingCheckoutAccount && photoFirstIntentInTab()
          ? preparePhotoFirstAuth("email", email).then(() =>
              requestMagicLink(email),
            )
          : requestMagicLink(email)
      )
        .then(() => {
          if (disposed) return;
          renderMobileAuthStep(root, email);
          const input = asElement<HTMLInputElement>(root, "#mobile-otp");
          if (input) input.value = "";
          codeStatus("");
          authStatus("");
          emailPending = false;
          setCodeBusy(false);
          asElement<HTMLInputElement>(root, "#mobile-otp")?.focus();
          syncCodeSlots();
        })
        .catch((error) => {
          if (disposed) return;
          if (codeForm && !codeForm.hidden)
            codeStatus(magicLinkErrorMessage(error), true, false);
          else authStatus(magicLinkErrorMessage(error), true);
        })
        .finally(() => {
          if (submit && !disposed) submit.disabled = false;
          emailPending = false;
          if (!disposed) setCodeBusy(false);
        });
    },
  );
  bind(asElement(root, '[data-mobile-web="change-email"]'), "click", () => {
    if (emailPending || verificationPending) return;
    renderMobileAuthStep(root, null);
    authStatus("");
    codeStatus("");
    const input = asElement<HTMLInputElement>(root, "#mobile-otp");
    if (input) input.value = "";
    syncCodeSlots();
    asElement<HTMLInputElement>(root, "#mobile-email")?.focus();
  });
  const updateCodeInput = () => {
    if (!codeInput || verificationPending || emailPending) return;
    codeInput.value = codeInput.value.replace(/\D/g, "").slice(0, 6);
    codeStatus("");
    syncCodeSlots();
  };
  bind(codeInput, "input", updateCodeInput);
  bind(codeInput, "change", updateCodeInput);
  for (const event of ["focus", "blur", "keyup", "select"])
    bind(codeInput, event, syncCodeSlots);
  bind(codeInput, "click", (event) => {
    if (!codeInput || !codeSlots.length || codeInput.readOnly) return;
    // Preserve native drag selections; a click on a slot selects its digit for replacement.
    if (codeInput.selectionStart === codeInput.selectionEnd) {
      const x = (event as MouseEvent).clientX;
      let index = codeSlots.findIndex(
        (slot) => x <= slot.getBoundingClientRect().right,
      );
      if (index < 0) index = 5;
      const start = Math.min(index, codeInput.value.length);
      codeInput.setSelectionRange(
        start,
        Math.min(start + 1, codeInput.value.length),
      );
    }
    syncCodeSlots();
  });
  bind(document, "selectionchange", () => {
    if (document.activeElement === codeInput) syncCodeSlots();
  });
  bind(codeForm, "submit", (event) => {
    event.preventDefault();
    if (!codeInput || emailPending || verificationPending) return;
    codeInput.value = codeInput.value.replace(/\D/g, "").slice(0, 6);
    syncCodeSlots();
    if (!/^[0-9]{6}$/.test(codeInput.value)) {
      codeStatus(uiText("Enter the 6-digit code."), true);
      codeInput.focus();
      return;
    }
    verificationPending = true;
    setCodeBusy(true);
    codeStatus(uiText("Checking code…"));
    const email =
      asElement<HTMLInputElement>(root, "#mobile-email")?.value ?? "";
    void verifyEmailOtp(email, codeInput.value)
      .then(async (nextSession) => {
        if (disposed) return;
        if (switchingCheckoutAccount) {
          void trackMobileAuthComplete(nextSession.user.id, "email");
          window.location.replace("/app");
          return;
        }
        if (photoFirstIntentInTab()) {
          try {
            const { claimPhotoFirstSignIn } =
              await import("./photoFirstStorage.js");
            await claimPhotoFirstSignIn(nextSession.user, "email");
          } catch {}
        }
        if (disposed) return;
        if (session?.user.id !== nextSession?.user.id)
          resultEdits?.close("account_changed");
        session = nextSession;
        await recoverWebPacks(nextSession).catch(() => false);
        if (disposed || session?.user.id !== nextSession.user.id) return;
        void claimFirstTouchAfterAuth(session);
        void trackMobileAuthComplete(session.user.id, "email");
        openApp();
        openDraftWorkspace();
        void refreshUsage();
      })
      .catch((error) => {
        if (disposed) return;
        const status = errorDetails(error).status;
        const unavailable =
          status === 0 || (status !== undefined && status >= 500);
        codeStatus(
          uiText(
            unavailable
              ? "Could not verify the code. Try again."
              : "That code could not be verified. Try again or request a new code.",
          ),
          true,
          !unavailable,
        );
        setCodeBusy(false);
        codeInput.focus();
      })
      .finally(() => {
        verificationPending = false;
        if (!disposed) setCodeBusy(false);
      });
  });
  bind(asElement(root, '[data-mobile-web="sign-out"]'), "click", () => {
    if (
      draftWorkspace?.hasUnsaved() &&
      !window.confirm(
        uiText(
          "Leave this workspace? Unsaved edits and unfinished photos may be lost. Saved drafts will stay in this browser.",
        ),
      )
    )
      return;
    const button = asElement<HTMLButtonElement>(
      root,
      '[data-mobile-web="sign-out"]',
    );
    if (!button || button.disabled) return;
    button.disabled = true;
    const status = asElement(root, '[data-mobile-web="account-status"]');
    if (status) status.textContent = "";
    resultEdits?.close("account_changed");
    void signOutBrowser()
      .then(() => {
        if (disposed) return;
        draftWorkspace?.dispose(true);
        draftWorkspace = undefined;
        cancellationRequested = true;
        activeController?.abort();
        userModels.reset();
        if (session?.user.is_anonymous) clearGuestReceipt(session.user.id);
        text(root, '[data-mobile-web="account-email"]', "");
        session = null;
        void cleanupServerSession("cancelled");
        clearPreviews();
        openAuth();
      })
      .catch(() => {
        if (!disposed && status)
          status.textContent = uiText("Could not sign out. Try again.");
      })
      .finally(() => {
        if (!disposed) button.disabled = false;
      });
  });
  bind(asElement(root, '[data-mobile-web="state-action"]'), "click", () => {
    if (retrySessionRestore) {
      void start();
      return;
    }
    if (session) {
      openApp();
      openDraftWorkspace();
    } else openAuth();
  });

  const listingControls = asElement<HTMLElement>(
    root,
    "[data-mobile-listing-controls]",
  );
  bind(listingControls, "click", (event) => {
    const target = (event.target as HTMLElement).closest<HTMLElement>(
      "[data-mobile-language-trigger], [data-mobile-language-option], [data-mobile-format-option], [data-mobile-format-sheet-trigger], [data-mobile-format-done]",
    );
    if (!target) {
      closeMobileLanguageMenus(root);
      return;
    }
    const languageTriggerKind = target.dataset.mobileLanguageTrigger as
      | MobileLanguageKind
      | undefined;
    if (languageTriggerKind) {
      toggleMobileLanguageMenu(root, languageTriggerKind);
      return;
    }
    const languageKind = target.dataset.mobileLanguageOption as
      | MobileLanguageKind
      | undefined;
    if (languageKind && target.dataset.value) {
      language = persistLanguage(languageKind, target.dataset.value);
      updateLanguageControls(root, language);
      closeMobileLanguageMenus(root);
      return;
    }
    const formatKind = target.dataset.mobileFormatOption;
    if (formatKind === "length" && target.dataset.value)
      formatting = {
        ...formatting,
        descriptionLength: target.dataset.value === "short" ? "short" : "long",
      };
    if (formatKind === "shape")
      formatting = {
        ...formatting,
        useBulletPoints: target.dataset.value === "bullets",
      };
    if (formatKind) {
      const storage = getStorage();
      if (storage)
        persistFormattingPreferences(
          {
            getItem: (key: string) => storage.getItem(key),
            setItem: (key: string, value: string) =>
              storage.setItem(key, value),
          },
          formatting,
        );
      updateFormattingControls(root, formatting);
    }
    if (target.dataset.mobileFormatSheetTrigger) {
      closeMobileLanguageMenus(root);
      setHidden(root, "[data-mobile-format-sheet]", false);
    }
    if (target.dataset.mobileFormatDone) {
      setHidden(root, "[data-mobile-format-sheet]", true);
      closeMobileLanguageMenus(root);
    }
  });
  if (typeof document !== "undefined" && listingControls) {
    bind(document, "click", (event) => {
      if (!listingControls.contains(event.target as Node))
        closeMobileLanguageMenus(root);
    });
  }
  bind(listingControls, "keydown", (event) => {
    if ((event as KeyboardEvent).key === "Escape") {
      closeMobileLanguageMenus(root);
      setHidden(root, "[data-mobile-format-sheet]", true);
    }
  });

  updateLanguageControls(root, language);
  updateFormattingControls(root, formatting);
  renderPhotos(root, photos);
  applyGenerationState();

  initializeMobileTelemetry();
  let retrySessionRestore = false;
  let starting = false;
  let eligibleForPhotoFirst: boolean | undefined;
  let guestTimer: ReturnType<typeof setTimeout> | undefined;
  let pricingBuy: ReturnType<typeof consumeGuestBuy> = null;
  let guestChecks = 0;
  let topUpPaid = false;
  listeners.push(() => clearTimeout(guestTimer));
  const start = async (): Promise<void> => {
    if (disposed || starting) return;
    starting = true;
    clearTimeout(guestTimer);
    try {
      if (eligibleForPhotoFirst === undefined) {
        const url = new URL(window.location.href);
        if (url.searchParams.has("buy")) {
          pricingBuy = consumeGuestBuy(url);
          window.history.replaceState(
            window.history.state,
            "",
            url.pathname + url.search + url.hash,
          );
        }
        captureMobileFirstTouch();
        eligibleForPhotoFirst = Boolean(
          !checkoutReturnStatus &&
          window.__AUTOLISTER_MOBILE_WEB_CONFIG__?.draftsEnabled &&
          isPhotoFirstEntryEligible(new URL(window.location.href)),
        );
        void trackMobileEvent("web_app_view", { target: "app_open" });
        if (guestReturn && checkoutReturnStatus === "success")
          rememberGuestReturn(guestReturn);
        if (checkoutReturnStatus) clearCheckoutReturnParams();
      }
      const buy = pricingBuy;
      try {
        session = await getBrowserSession();
        const order = readGuestPack();
        pricingBuy = null;
        if (
          session?.user.is_anonymous &&
          !order &&
          !checkoutReturnStatus &&
          new URLSearchParams(location.search).get("signin") === "1"
        ) {
          try {
            const intent = sessionStorage.getItem(manageIntent);
            sessionStorage.removeItem(manageIntent);
            if (intent) {
              const { owner, expires } = JSON.parse(intent);
              const input = asElement<HTMLInputElement>(root, "#mobile-email");
              if (
                owner === session.user.id &&
                expires > Date.now() &&
                input &&
                !input.value
              )
                input.value = guestCheckoutEmail(session) ?? "";
            }
          } catch {
            // Never require browser storage to sign in.
          }
          session = null;
          openAuth();
          return;
        }
        if (
          !session &&
          !order &&
          buy?.mode === "once" &&
          !photoFirstIntentInTab()
        ) {
          showState(root, uiText("Opening billing…"), "");
          try {
            const url = await startGuestPack(buy);
            if (!disposed) window.location.replace(url);
            return;
          } catch {
            if (disposed) return;
            // A failed handoff returns to the selected plan. Retrying is
            // deliberate and uses the same server request and device proof.
            session = await getBrowserSession();
          }
        }
        const memberReturn =
          session &&
          !session.user.is_anonymous &&
          session.user.email_confirmed_at &&
          order?.returning
            ? { requestId: order.requestId, owner: session.user.id }
            : undefined;
        if (order && (!session || session.user.is_anonymous || memberReturn)) {
          const returning =
            guestReturn === order.requestId || !!order.returning;
          if (returning) showState(root, uiText("Checking payment…"), "");
          const canceled =
            returning &&
            checkoutReturnStatus === "cancel" &&
            (await cancelGuestPack());
          const outcome = canceled
            ? { status: "expired" as const }
            : await settleGuestPack(memberReturn);
          if (disposed) return;
          if (order.itemId && (canceled || outcome.status === "paid"))
            void trackMobileEvent("first_draft_step", {
              entryPoint: canceled ? "checkout_cancel" : "payment_verified",
              workspaceItemId: order.itemId,
              method: order.mode,
            });
          if (outcome.status === "paid") {
            session = outcome.session;
            if (outcome.itemId) {
              const { acceptPaidItem } = await import("./photoFirstStorage.js");
              if (await acceptPaidItem(outcome.itemId, session.user.id))
                paidItem = outcome.itemId;
            }
            topUpPaid = !!order.owner;
            // Keep the paid handoff across an interrupted IndexedDB import.
            if (!paidItem) finishGuestPack(session.user.id);
          } else if (
            outcome.status === "pending" &&
            (returning || checkoutReturnStatus === "success")
          ) {
            retrySessionRestore = true;
            if (guestChecks < 7) {
              guestTimer = setTimeout(
                () => void start(),
                Math.min(8000, 1000 * 2 ** guestChecks++),
              );
              showState(root, uiText("Checking payment…"), "");
            } else {
              showState(
                root,
                uiText("Checking payment…"),
                uiText("Check your balance before paying again."),
                uiText("Try again"),
              );
            }
            return;
          } else if (!session) eligibleForPhotoFirst = true;
        } else if (guestReturn && !session) {
          // A different browser cannot redeem a paid guest purchase by URL.
          openAuth();
          return;
        }
        retrySessionRestore = false;
      } catch (error) {
        if (disposed) return;
        if ((error as { code?: string })?.code === "email_mismatch") {
          // Keep the current account and private photos intact until the
          // buyer signs in under the address on the server-side receipt.
          retrySessionRestore = false;
          switchingCheckoutAccount = true;
          session = null;
          openAuth();
          text(
            root,
            '[data-mobile-web="auth-trust"] span',
            uiText("Use the email you paid with."),
          );
          return;
        }
        retrySessionRestore = true;
        showState(
          root,
          uiText("Could not connect to AutoLister"),
          "",
          uiText("Try again"),
        );
        return;
      }
      if (disposed) return;
      if (!session) {
        const params = new URLSearchParams(window.location.search);
        const billing = getAppEntryBilling(params);
        if (billing && !photoFirstIntentInTab()) {
          const { mountGuestBatchPlans } = await import("./guestBatchPlans.js");
          if (disposed) return;
          setHidden(root, '[data-mobile-web="state-card"]', true);
          const packs = billing === "credits";
          const plans = mountGuestBatchPlans(
            asElement<HTMLElement>(root, '[data-mobile-web="auth-card"]') ??
              shell,
            undefined,
            {
              mode: packs
                ? "once"
                : params.get("interval") === "annual"
                  ? "annual"
                  : "monthly",
              id: packs
                ? params.get("selection") === "credits_30"
                  ? "credits_30"
                  : "credits_10"
                : params.get("selection") === "pro"
                  ? "pro"
                  : "starter",
            },
            () => openAuth(),
          );
          plans.show(0, !!buy && buy.mode !== "once");
          listeners.push(() => plans.dispose());
          return;
        }
        const authCard = asElement<HTMLElement>(
          root,
          '[data-mobile-web="auth-card"]',
        );
        const headerSignIn = asElement<HTMLButtonElement>(
          root,
          '[data-mobile-web="direct-sign-in"]',
        );
        if (
          eligibleForPhotoFirst &&
          authCard &&
          headerSignIn &&
          !photoFirstIntentInTab()
        ) {
          try {
            const { mountPhotoFirstEntry } =
              await import("./photoFirstEntry.js");
            if (disposed) return;
            const cleanup = await mountPhotoFirstEntry(
              authCard,
              headerSignIn,
              showPhotoFirstSignIn,
            );
            if (disposed) cleanup();
            else disposePhotoFirst = cleanup;
            return;
          } catch {
            if (disposed) return;
          }
        }
        openAuth(eligibleForPhotoFirst);
        return;
      }
      void claimFirstTouchAfterAuth(session);
      void trackMobileSessionRestored(session.user.id);
      openApp();
      const restored = session;
      const recovery =
        !guestReturn && !restored.user.is_anonymous
          ? recoverWebPacks(restored, true).catch(() => false)
          : undefined;
      const restoredCheckout =
        (checkoutReturnStatus || topUpPaid) &&
        restoreMobileBillingReturn(session.user.id);
      openDraftWorkspace();
      if ((checkoutReturnStatus || topUpPaid) && !checkoutReturnHandled) {
        checkoutReturnHandled = true;
        void trackMobileEvent("checkout_return", {
          status: topUpPaid ? "success" : checkoutReturnStatus!,
        });
        const ownerWorkspace = draftWorkspace;
        const success = topUpPaid || checkoutReturnStatus === "success";
        const batch =
          restoredCheckout && success
            ? ownerWorkspace?.beginPaymentCheck()
            : undefined;
        const usage = await refreshUsage(success, batch);
        if (
          restoredCheckout &&
          ownerWorkspace === draftWorkspace &&
          !batch?.signal.aborted
        )
          ownerWorkspace?.checkoutReturned(success ? usage : null);
      } else {
        await refreshUsage();
      }
      if (
        recovery &&
        (await recovery) &&
        !disposed &&
        session?.user.id === restored.user.id
      )
        await refreshUsage();
    } catch {
      if (disposed) return;
      showState(
        root,
        uiText("We could not restore your session"),
        uiText("Please sign in again to continue."),
        uiText("Sign in"),
      );
    } finally {
      starting = false;
    }
  };
  if (typeof window.addEventListener === "function")
    bind(window, "online", () => {
      if (retrySessionRestore) void start();
    });
  void start();

  const cleanup = (): void => {
    if (disposed) return;
    resultEdits?.close("unmount");
    disposed = true;
    userModels.dispose();
    draftWorkspace?.dispose();
    cancellationRequested = true;
    activeController?.abort();
    void cleanupServerSession("cancelled");
    clearPreviews();
    listeners.forEach((remove) => remove());
  };
  root.__mobileWebCleanup = cleanup;
  return cleanup;
}

export function getMobileWebCleanup(
  root: MobileAppRoot,
): (() => void) | undefined {
  return root.__mobileWebCleanup;
}
