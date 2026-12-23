import {
  quickPhotoTransfer,
  type QuickPhotoTransfer,
} from "./quickPhotoTransfer";
import { getBillingCopy } from "../../utils/billingDisplay";
import type { BatchOffer } from "./batchEntryCopy";
import type { ImportedPhotoFirstDraft } from "./photoFirstStorage";
import { getUiLocale, uiFormat, uiText } from "./ui";
import {
  canAddModelPhotos,
  createDraftClient,
  type DraftAttempt,
} from "./draftClient";
import { isPhoneOrTablet } from "../../utils/clientDevice";
import {
  DEFAULT_DRAFT_SETTINGS,
  DRAFT_LIMITS,
  type Draft,
  type DraftTextField,
  type DraftLibrary,
  type DraftPhoto,
  type DraftSettings,
  validDraftId,
  normalizeDraftSettings,
  permittedDraftSettings,
  validateDraftSettings,
  sourcePhotos,
} from "./draftContracts";
import {
  batchInheritingItems,
  sameSettings,
  settingsExtras,
  settingsLanguages,
  settingInputValue,
  syncSettingsControls,
} from "./draftSettings";
import {
  DraftAutosave,
  DraftQueue,
  draftQueueStorage,
  draftBatchPlan,
  draftGenerationAllowance,
} from "./draftWorkflow";
import { prepareMobileImage } from "./imagePreparation";
import { copyListingField } from "./billing";
import type { MobileUsage } from "./generationClient";
import { trackMobileEvent } from "./analytics";
import { generationOutcome } from "./generationOutcome";
import { MobileUploadError } from "./uploadClient";
import {
  createDraftGenerationProgress,
  measureDraftStages,
  DRAFT_GENERATION_PREPARING,
  DRAFT_GENERATION_WAITING,
} from "./draftGenerationProgress";
import { activateMobileSheet } from "./sheet";
import { mountDraftSelects } from "./draftSelect";
import { animateSurface } from "./surfaceMotion";
import { mountPhoneEntry } from "./phoneEntry";
import { mountDraftUsageMeter } from "./draftUsageMeter";

interface Upload {
  id: string;
  importId: string;
  pick?: { at: string; index: number };
  draftId?: string;
  file: File;
  prepared?: File;
  quick?: { transfer: QuickPhotoTransfer; index: number };
  preview?: string;
  state: "waiting" | "uploading" | "error";
  error?: string;
}
export function mountDraftWorkspace(
  root: HTMLElement,
  options: {
    userId: string;
    onUsageChange: () => Promise<MobileUsage | null>;
    onGenerationBlocked?: (
      usage: MobileUsage | null,
      code?: string,
      batch?: BatchOffer,
    ) => boolean;
    onGetMoreDrafts?: () => void;
    onViewPlans?: () => void;
    defaultSettings?: DraftSettings;
    resetBatchSettings?: boolean;
    startWithNewItem?: boolean;
    onModelSetup?: () => Promise<void>;
    importFirstItem?: (
      settings: DraftSettings,
    ) => Promise<ImportedPhotoFirstDraft | null>;
  },
) {
  const backOption = root.querySelector<HTMLElement>("[data-back-option]");
  const backInput = backOption?.querySelector("input");
  const modelControls = root.querySelector<HTMLElement>("[data-draft-model]");
  const modelCopy = getBillingCopy(getUiLocale());
  const wantsBack = (id: string) =>
    !!backInput?.checked &&
    backInput.dataset.item === id &&
    !backOption?.hidden;
  function updateCreditHint() {
    if (!backInput || !backOption || !modelControls) return;
    const button = action("generate");
    const busy = button.getAttribute("aria-busy") === "true";
    const insufficient = allowance !== null && allowance < 2;
    if (backOption.hidden || (!busy && (insufficient || allowance === null)))
      backInput.checked = false;
    backInput.disabled =
      busy ||
      queue.running ||
      insufficient ||
      allowance === null ||
      backOption.hidden;
    backOption.title = insufficient ? modelCopy.backLocked : modelCopy.backHint;
    backInput.setAttribute("aria-description", backOption.title);
    backOption.querySelector("strong")!.textContent = modelCopy.backLabel;
    backOption.querySelector("small")!.textContent = insufficient
      ? modelCopy.backNeeds
      : modelCopy.backCost;
    modelControls.toggleAttribute("data-empty-balance", allowance === 0);
    const cost = button.querySelector<HTMLElement>("[data-draft-cost]")!;
    cost.hidden = busy;
    cost.textContent =
      "· " + (backInput.checked ? modelCopy.costTwo : modelCopy.costOne);
  }
  const client = createDraftClient(options.userId, {
    includeBack: (id) =>
      queue.batchPosition(id) === undefined
        ? wantsBack(id)
        : queue.backIds.has(id),
  });
  const usageMeter = mountDraftUsageMeter(root, options.userId, () => {
    trackWorkspaceAction("usage_meter_get_more");
    options.onGetMoreDrafts?.();
  });
  const photoUI = () => (window as any).AutoListerPhotoUI;
  client.onModelPhotosChange(() => {
    void (async () => {
      if (disposed) return;
      if (selected) {
        const latest = await client
          .draftAction("detail", { draftId: selected.value.id })
          .catch(() => null);
        if (latest && !disposed && selected?.value.id === latest.id) {
          // Update only independent photo state. Never replace text being typed.
          selected.value.modelPhotos = latest.modelPhotos;
          selected.value.photos = latest.photos;
          upsert(latest);
          renderEditor();
        }
      }
      if (!disposed) await reload();
    })().catch(() => {});
  });
  const { draftAction, executeDraftAttempt, listDrafts, uploadDraftPhoto } =
    client;
  const find = <T extends HTMLElement = HTMLElement>(selector: string) =>
    root.querySelector<T>(selector)!;
  const action = (name: string) =>
    find<HTMLButtonElement>(`[data-draft-action="${name}"]`);
  const hide = (selector: string, hidden: boolean) => {
    find(selector).hidden = hidden;
  };
  let library: DraftLibrary = { drafts: [], imports: [], nextCursor: null };
  let tab: "draft" | "done" = "draft";
  let selected: DraftAutosave | null = null;
  let batchSettingsItem: DraftAutosave | null = null;
  let disposed = false;
  let loading = true;
  let initializing = true;
  let initialMotionFrame = 0;
  let libraryLoad = 0;
  let selectionIntent = 0;
  let libraryPages = 1;
  let importing = false;
  let processing = false;
  let uploadRun: Promise<void> | undefined;
  let bulk = false;
  let composing = false;
  let reviewIds: string[] = [];
  // Browser history owns the displayed review scope, never the live run order.
  let queueReviewIds: string[] = [];
  let groupIds: string[] = [];
  let openedFromGrouping = false;
  let restoringHistory = false;
  let railSignature = "";
  const poolThumbnails = new Map<
    string,
    { signature: string; node: HTMLElement }
  >();
  let photoEditor: { close: () => void } | undefined;
  let openingPhotoEditor = false;
  const nativePhotoPicker = isPhoneOrTablet(navigator);
  root.dataset.nativePhotoPicker = String(nativePhotoPicker);
  let conflict = false;
  let saveTimer: ReturnType<typeof setTimeout> | undefined;
  let scrollY = 0;
  let generationCount = 0;
  let requestedAt: number | undefined;
  let editExposureFrame = 0;
  let observedEditor: { id: string; operationId: string | null } | undefined;
  let startingGenerationId: string | null = null;
  let generationMessage = "";
  let allowance: number | null = null;
  let batchUsage: MobileUsage | null = null;
  let creditWait: AbortController | undefined;
  let generationAvailable = false;
  const defaultsKey = `autolister:listing-defaults:${options.userId}`;
  const freshDefaults = {
    ...DEFAULT_DRAFT_SETTINGS,
    useHashtags: true,
    useEmojis: true,
    ...options.defaultSettings,
  };
  let defaultSettings = normalizeDraftSettings(freshDefaults);
  try {
    const saved = localStorage.getItem(defaultsKey);
    if (saved) defaultSettings = normalizeDraftSettings(JSON.parse(saved));
  } catch {}
  const batchSettingsKey = `autolister:batch-settings:${options.userId}`;
  const loadDefaults = () => {
    try {
      return normalizeDraftSettings(
        JSON.parse(localStorage.getItem(defaultsKey) || "null"),
      );
    } catch {
      return normalizeDraftSettings(freshDefaults);
    }
  };
  let newItemSettings = loadDefaults();
  let globalSettings = loadDefaults();
  try {
    const saved = sessionStorage.getItem(batchSettingsKey);
    if (saved && !options.resetBatchSettings)
      defaultSettings = normalizeDraftSettings(JSON.parse(saved));
    else
      sessionStorage.setItem(batchSettingsKey, JSON.stringify(defaultSettings));
  } catch {}
  let settingsAccess = { tone: true, extras: true };
  let preparationDraftId: string | undefined;
  let selectionMode = false;
  const chosen = new Set<string>();
  const chosenPhotos = new Set<string>();
  const uploads: Upload[] = [];
  let quickTransfer: QuickPhotoTransfer | undefined;
  let queuedTransfer: QuickPhotoTransfer | undefined;
  const cancelQuickImport = () => {
    quickTransfer?.cancel();
    quickTransfer = undefined;
  };
  const nextPhotoActions = new Map<string, string>();
  const attempts = new Map<string, DraftAttempt>();
  const batchVersions = new Map<string, number>();
  const listeners: Array<() => void> = [];
  let descriptionSizeKey = "";
  function trackWorkspaceAction(
    target:
      | "add_next_shown"
      | "add_next_item"
      | "next_item_photos_saved"
      | "mark_as_listed"
      | "usage_meter_shown"
      | "usage_meter_get_more",
    workspaceItemId?: string,
    operationId?: string,
  ) {
    void trackMobileEvent(
      "web_draft_workspace_action",
      { target, workspaceItemId, operationId },
      options.userId,
    );
  }
  const meter = find("[data-draft-free-meter]");
  const nextButton = action("add-next");
  const inViewport = new Set<Element>();
  const shownNextItems = new Set<string>();
  let meterSeen = false;
  function checkWorkspaceImpressions() {
    if (disposed || document.hidden || document.querySelector("dialog[open]"))
      return;
    if (!meterSeen && inViewport.has(meter) && meter.getClientRects().length) {
      meterSeen = true;
      trackWorkspaceAction("usage_meter_shown");
    }
    const id = selected?.value.id;
    if (
      id &&
      !nextButton.disabled &&
      inViewport.has(nextButton) &&
      nextButton.getClientRects().length &&
      !shownNextItems.has(id)
    ) {
      shownNextItems.add(id);
      trackWorkspaceAction("add_next_shown", id);
    }
  }
  if (typeof IntersectionObserver !== "undefined") {
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting && entry.intersectionRatio >= 0.5)
            inViewport.add(entry.target);
          else inViewport.delete(entry.target);
        }
        checkWorkspaceImpressions();
      },
      { threshold: 0.5 },
    );
    observer.observe(meter);
    observer.observe(nextButton);
    document.addEventListener("close", checkWorkspaceImpressions, true);
    listeners.push(() => {
      document.removeEventListener("close", checkWorkspaceImpressions, true);
      observer.disconnect();
    });
  }
  const resizeDescription = () => {
    const field = find<HTMLTextAreaElement>("#draft-description");
    if (!field.offsetParent) return;
    const key = `${field.clientWidth}:${field.value}`;
    if (key === descriptionSizeKey) return;
    descriptionSizeKey = key;
    field.style.height = "auto";
    field.style.height = `${Math.max(120, field.scrollHeight + 2)}px`;
  };
  let photoViewportFrame = 0;
  const workspaceHeader = root
    .closest(".mobile-workspace-shell")
    ?.querySelector<HTMLElement>(".mobile-workspace-header");
  const generationFooter = find("[data-draft-generation-actions]");

  const schedulePhotoViewport = () => {
    cancelAnimationFrame(photoViewportFrame);
    photoViewportFrame = requestAnimationFrame(() => {
      if (workspaceHeader) {
        const headerHeight = `${Math.ceil(workspaceHeader.getBoundingClientRect().height)}px`;
        if (
          root.style.getPropertyValue("--draft-header-height") !== headerHeight
        )
          root.style.setProperty("--draft-header-height", headerHeight);
      }
      resizeDescription();
      const rail = find("[data-draft-item-photos]");
      const preparingOnMobile =
        find("[data-draft-editor]").classList.contains("is-preparing") &&
        window.matchMedia("(max-width: 767px)").matches;
      const footerHeight = preparingOnMobile
        ? Math.ceil(generationFooter.getBoundingClientRect().height)
        : 0;
      const footerSize = footerHeight ? `${footerHeight}px` : "";
      if (
        root.style.getPropertyValue("--draft-generation-footer-height") !==
        footerSize
      )
        root.style.setProperty("--draft-generation-footer-height", footerSize);
      if (
        !preparingOnMobile ||
        !window.matchMedia("(min-height: 540px)").matches
      ) {
        rail.style.removeProperty("--draft-photo-viewport-height");
        return;
      }
      const height = Math.max(
        96,
        (window.visualViewport?.height || window.innerHeight) -
          rail.getBoundingClientRect().top -
          footerHeight -
          8,
      );
      const value = `${Math.floor(height)}px`;
      if (
        rail.style.getPropertyValue("--draft-photo-viewport-height") !== value
      )
        rail.style.setProperty("--draft-photo-viewport-height", value);
    });
  };
  const photoViewportObserver = new ResizeObserver(schedulePhotoViewport);
  photoViewportObserver.observe(root);
  photoViewportObserver.observe(generationFooter);
  if (workspaceHeader) photoViewportObserver.observe(workspaceHeader);
  window.addEventListener("resize", schedulePhotoViewport);
  window.visualViewport?.addEventListener("resize", schedulePhotoViewport);
  listeners.push(() => {
    root.style.removeProperty("--draft-header-height");
    root.style.removeProperty("--draft-generation-footer-height");
    cancelAnimationFrame(photoViewportFrame);
    photoViewportObserver.disconnect();
    window.removeEventListener("resize", schedulePhotoViewport);
    window.visualViewport?.removeEventListener("resize", schedulePhotoViewport);
  });
  const phoneEntry = mountPhoneEntry(root, addFiles);
  const updatePhoneEntry = () =>
    phoneEntry.update(
      bulk && !library.imports.length && !groupIds.length && !uploads.length
        ? "batch"
        : !bulk &&
            (composing ||
              (selected &&
                !photoCount(selected.value) &&
                !selected.value.title &&
                !selected.value.description))
          ? "single"
          : null,
    );
  listeners.push(() => phoneEntry.dispose());
  listeners.push(mountDraftSelects(root));
  const globalTrigger = root
    .closest('[data-mobile-web="workspace"]')
    ?.querySelector<HTMLButtonElement>("[data-draft-global-trigger]");
  const globalDetails = find<HTMLDetailsElement>(
    "[data-draft-global-settings]",
  );
  const restorePopoverFocus = (details: HTMLDetailsElement) => {
    if (batchSettingsItem && details.classList.contains("draft-settings")) {
      root
        .querySelector<HTMLButtonElement>(
          `[data-focus-key="group-settings-${batchSettingsItem.value.id}"]`,
        )
        ?.focus({ preventScroll: true });
      return;
    }
    (details.classList.contains("draft-settings")
      ? globalTrigger
      : details.querySelector<HTMLElement>("summary")
    )?.focus({ preventScroll: true });
  };
  if (globalTrigger) {
    globalTrigger.hidden = false;
    const discoveryKey = `autolister:settings-opened:${options.userId}`;
    try {
      if (!localStorage.getItem(discoveryKey))
        globalTrigger.dataset.settingsUnseen = "true";
    } catch {
      globalTrigger.dataset.settingsUnseen = "true";
    }
    const openGlobal = () => {
      const details =
        batchSettingsItem || selected
          ? find<HTMLDetailsElement>("[data-draft-editor-settings]")
          : bulk &&
              (library.imports.length || groupIds.length || uploads.length)
            ? find<HTMLDetailsElement>(".draft-batch-settings")
            : globalDetails;
      openPopover(details);
      delete globalTrigger.dataset.settingsUnseen;
      try {
        localStorage.setItem(discoveryKey, "true");
      } catch {}
    };
    globalTrigger.addEventListener("click", openGlobal);
    listeners.push(() => {
      globalTrigger.removeEventListener("click", openGlobal);
      globalTrigger.hidden = true;
      delete globalTrigger.dataset.settingsUnseen;
      globalTrigger.setAttribute("aria-expanded", "false");
    });
  }
  let previousView = "";
  const queuePanel = find("[data-draft-queue]");
  let paymentCheck: AbortController | undefined;
  const queueAnchor = document.createComment("Batch progress home");
  queuePanel.before(queueAnchor);
  function positionQueuePanel() {
    updateQueueVisibility();
    const reviewing = Boolean(
      selected?.value.title || selected?.value.description,
    );
    const reviewSlot = find("[data-draft-editor-progress]");
    const target = paymentCheck
      ? root
      : bulk
        ? find("[data-draft-group-generation]")
        : selected && reviewing
          ? reviewSlot
          : selected || composing
            ? find("[data-draft-generation-actions]")
            : root;
    if (target === root) {
      if (queuePanel.parentElement !== root) queueAnchor.after(queuePanel);
    } else if (queuePanel.parentElement !== target) target.append(queuePanel);
    reviewSlot.hidden = target !== reviewSlot || queuePanel.hidden;
    renderGenerationMessage();
  }
  listeners.push(() => {
    queueAnchor.after(queuePanel);
    queueAnchor.remove();
  });
  const stateMotion = new MutationObserver(() => {
    const view = root.classList.contains("has-import")
      ? "grouping"
      : root.dataset.view || "library";
    const next = `${view}:${tab}:${selected?.value.id || ""}`;
    if (next === previousView) return;
    previousView = next;
    if (initializing) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const selector =
      view === "library"
        ? ".draft-library-title, .draft-item-open"
        : view === "grouping"
          ? ".draft-heading, .draft-mode, [data-draft-pool] > .draft-photo > img"
          : "#draft-editor-title, .draft-preparation > img, .draft-text-panel";
    root.querySelectorAll<HTMLElement>(selector).forEach((el) => {
      if (!el.getClientRects().length) return;
      el.getAnimations().forEach((animation) => animation.cancel());
      el.animate(
        el.classList.contains("draft-text-panel")
          ? [{ opacity: 0.35 }, { opacity: 1 }]
          : [
              { opacity: 0.35, translate: "0 6px" },
              { opacity: 1, translate: "0 0" },
            ],
        { duration: 220, easing: "cubic-bezier(.2,0,0,1)" },
      );
    });
  });
  stateMotion.observe(root, {
    attributes: true,
    attributeFilter: ["class", "data-view"],
  });
  listeners.push(() => {
    stateMotion.disconnect();
    cancelAnimationFrame(initialMotionFrame);
  });
  const sheets = new Map<HTMLDetailsElement, () => void>();
  const closingPopovers = new Set<HTMLDetailsElement>();
  const closingTokens = new WeakMap<HTMLDetailsElement, object>();
  const closePopover = (
    details: HTMLDetailsElement,
    animated = true,
    restoreFocus = true,
  ) => {
    if (details.classList.contains("draft-add-menu")) animated = false;
    if (!details.open || (animated && closingPopovers.has(details))) return;
    if (!animated) {
      details
        .querySelector(".draft-popover-panel")
        ?.getAnimations()
        .forEach((animation) => animation.cancel());
      closingPopovers.delete(details);
    }
    if (
      restoreFocus &&
      batchSettingsItem?.dirty &&
      details.classList.contains("draft-settings")
    ) {
      closingPopovers.add(details);
      void flush()
        .then(() => {
          closingPopovers.delete(details);
          closePopover(details, animated, restoreFocus);
        })
        .catch((error) => {
          closingPopovers.delete(details);
          const status = find("[data-draft-item-save-status]");
          status.hidden = false;
          status.textContent =
            error instanceof Error
              ? error.message
              : uiText("Could not save settings. Try again.");
          action("retry-item-settings").hidden = false;
        });
      return;
    }
    const token = {};
    closingTokens.set(details, token);
    const finish = () => {
      if (closingTokens.get(details) !== token) return;
      closingTokens.delete(details);
      sheets.get(details)?.();
      sheets.delete(details);
      details.open = false;
      closingPopovers.delete(details);
      if (details.classList.contains("draft-settings"))
        globalTrigger?.setAttribute("aria-expanded", "false");
      if (restoreFocus) restorePopoverFocus(details);
      if (restoreFocus && details.classList.contains("draft-settings"))
        batchSettingsItem = null;
    };
    const panel = details.querySelector<HTMLElement>(".draft-popover-panel");
    const motion = animated && panel ? animateSurface(panel, "exit") : null;
    if (motion) {
      closingPopovers.add(details);
      void motion.then(finish);
    } else finish();
  };
  const closeContainedPopovers = (container: HTMLElement) => {
    container
      .querySelectorAll<HTMLDetailsElement>("[data-draft-popover][open]")
      .forEach((details) => closePopover(details, false));
  };
  const positionPhotoPopover = (details: HTMLDetailsElement) => {
    const panel = details.querySelector<HTMLElement>(".draft-popover-panel");
    if (!details.classList.contains("draft-photo-options")) return;
    details.dataset.align = "start";
    if (panel && panel.getBoundingClientRect().right > window.innerWidth - 16)
      details.dataset.align = "end";
  };
  const handledPopoverToggles = new WeakSet<HTMLDetailsElement>();
  const togglePopover = (event: Event, animate = true) => {
    const details = event.target;
    if (
      !(details instanceof HTMLDetailsElement) ||
      !details.hasAttribute("data-draft-popover")
    )
      return;
    if (handledPopoverToggles.has(details)) {
      handledPopoverToggles.delete(details);
      return;
    }
    const wasSheet = details.querySelector(".is-mobile-sheet") !== null;
    sheets.get(details)?.();
    sheets.delete(details);
    if (!details.open) {
      if (details.classList.contains("draft-settings"))
        globalTrigger?.setAttribute(
          "aria-expanded",
          String(Boolean(root.querySelector(".draft-settings[open]"))),
        );
      if (wasSheet) restorePopoverFocus(details);
      return;
    }
    if (details.hasAttribute("data-draft-global-settings")) {
      globalTrigger?.setAttribute("aria-expanded", "true");
      globalSettings = loadDefaults();
      renderGlobalSettings();
      hide("[data-draft-global-save-status]", true);
      label("save-global-defaults", uiText("Save defaults"));
    }
    root
      .querySelectorAll<HTMLDetailsElement>("[data-draft-popover][open]")
      .forEach((other) => {
        if (other !== details) closePopover(other, false);
      });
    const panel = details.querySelector<HTMLElement>(".draft-popover-panel");
    if (!panel) return;
    if (details.classList.contains("draft-settings")) {
      globalTrigger?.setAttribute("aria-expanded", "true");
      globalTrigger?.setAttribute("aria-controls", panel.id);
      panel
        .querySelectorAll<HTMLElement>('[data-draft-action="settings-item"]')
        .forEach((button) => (button.hidden = !selected && !batchSettingsItem));
      panel
        .querySelectorAll<HTMLElement>('[data-draft-action="settings-batch"]')
        .forEach((button) => (button.hidden = !bulk));
      panel
        .querySelector(".draft-settings-scope")
        ?.classList.toggle(
          "is-single-scope",
          !selected && !batchSettingsItem && !bulk,
        );
    }
    if (details.classList.contains("draft-add-menu")) return;
    const summary = details.querySelector("summary");
    const name =
      panel.querySelector("h3")?.textContent?.trim() ||
      summary?.getAttribute("aria-label") ||
      summary?.textContent?.trim() ||
      uiText("Photo options");
    panel.setAttribute("aria-label", name);
    if (!panel.querySelector("h3")) {
      const heading = document.createElement("h3");
      heading.textContent = name;
      panel.prepend(heading);
    }
    positionPhotoPopover(details);
    sheets.set(
      details,
      activateMobileSheet(
        panel,
        () => closePopover(details),
        details.classList.contains("draft-settings"),
        animate,
      ),
    );
  };
  function openPopover(details: HTMLDetailsElement, animate = true) {
    if (details.open) return;
    details.open = true;
    // Native toggle is queued. Set up motion and containment before the first paint.
    togglePopover({ target: details } as unknown as Event, animate);
    handledPopoverToggles.add(details);
  }
  root.addEventListener("toggle", togglePopover, true);
  const positionOpenPopovers = () =>
    root
      .querySelectorAll<HTMLDetailsElement>("[data-draft-popover][open]")
      .forEach(positionPhotoPopover);
  window.addEventListener("resize", positionOpenPopovers);
  listeners.push(() => {
    root.removeEventListener("toggle", togglePopover, true);
    window.removeEventListener("resize", positionOpenPopovers);
    sheets.forEach((cleanup, details) => {
      closingTokens.delete(details);
      closingPopovers.delete(details);
      cleanup();
    });
    sheets.clear();
  });
  const activeActions = new Set<string>();
  let nextItemAction: string | undefined;
  const beginNavigation = () => {
    cancelQuickImport();
    nextItemAction = undefined;
    restoringHistory = false;
    return ++selectionIntent;
  };
  const key = (id: string) => `autolister:draft:${options.userId}:${id}`;
  const queueKey = `autolister:draft-queue:${options.userId}`;
  const queueStorage = draftQueueStorage(queueKey);
  const groupsKey = `autolister:draft-groups:${options.userId}`;
  try {
    const ids = JSON.parse(sessionStorage.getItem(groupsKey) || "[]");
    if (Array.isArray(ids)) groupIds = ids.filter(validDraftId).slice(0, 100);
  } catch {}
  const icon = (name: string) =>
    find<HTMLTemplateElement>(
      `[data-draft-icon="${name}"]`,
    ).content.firstElementChild!.cloneNode(true);
  const statusLabel = (
    el: HTMLElement,
    text: string,
    presentation: "working" | "ready" | "idle" = "idle",
  ) => {
    if (el.textContent === text && el.dataset.presentation === presentation)
      return;
    el.textContent = text;
    el.classList.add("draft-inline-status");
    el.dataset.presentation = presentation;
    if (presentation === "working") el.prepend(icon("loading"));
  };
  const label = (name: string, value: string) => {
    const el = action(name);
    const span = el.querySelector("[data-draft-label]");
    if (span) span.textContent = value;
    else el.textContent = value;
  };
  const preserveFocus = (container: HTMLElement) => {
    const focused = document.activeElement as HTMLElement | null;
    const focusKey = container.contains(focused)
      ? focused?.dataset.focusKey
      : undefined;
    const openPhotos = Array.from(
      container.querySelectorAll<HTMLDetailsElement>("details[open]"),
    ).map((el) => el.dataset.photoOptions);
    return () => {
      for (const id of openPhotos)
        if (id) {
          const menu = container.querySelector<HTMLDetailsElement>(
            `[data-photo-options="${id}"]`,
          );
          if (menu) openPopover(menu);
        }
      if (focusKey)
        container
          .querySelector<HTMLElement>(`[data-focus-key="${focusKey}"]`)
          ?.focus({ preventScroll: true });
    };
  };
  function rememberView(push = false) {
    if (disposed || restoringHistory) return;
    history[push ? "pushState" : "replaceState"](
      {
        ...history.state,
        draftWorkspace: {
          owner: options.userId,
          draftId: selected?.value.id,
          composing,
          ...(composing && nextItemAction ? { nextItemAction } : {}),
          bulk,
          tab,
          scrollY,
          reviewIds,
          openedFromGrouping,
          libraryPages,
        },
      },
      "",
      location.href,
    );
  }
  function rememberGroups() {
    try {
      sessionStorage.setItem(groupsKey, JSON.stringify(groupIds));
    } catch {}
  }
  const tell = (message: string, error = false) => {
    if (disposed) return;
    if (conflict && error) message = "";
    const el = find("[data-draft-message]");
    el.textContent = message;
    el.hidden = !message;
    el.classList.toggle("is-error", error);
  };
  async function confirmDelete(message: string, photo?: DraftPhoto) {
    const dialog = find<HTMLDialogElement>("[data-draft-delete-dialog]");
    if (dialog.open) return false;
    root
      .querySelectorAll<HTMLDetailsElement>("[data-draft-popover][open]")
      .forEach((details) => closePopover(details, false));
    find("#draft-delete-copy").textContent = message;
    const cover = find<HTMLImageElement>("[data-draft-delete-cover]");
    const url = photo
      ? photo.url
      : selected?.value.photos.find((p) => p.url)?.url;
    cover.alt = photo ? uiText("Photo to delete") : uiText("Item to delete");
    cover.hidden = !url;
    if (url) cover.src = url;
    else cover.removeAttribute("src");
    dialog.returnValue = "cancel";
    const closed = new Promise<boolean>((resolve) =>
      dialog.addEventListener(
        "close",
        () => resolve(!disposed && dialog.returnValue === "confirm"),
        { once: true },
      ),
    );
    dialog.showModal();
    dialog.querySelector<HTMLButtonElement>('[value="cancel"]')!.focus();
    return closed;
  }
  const recovery = (draft: Draft) => {
    try {
      return JSON.parse(sessionStorage.getItem(key(draft.id)) || "null");
    } catch {
      return null;
    }
  };
  const remember = (saved = false) => {
    if (!selected) return;
    try {
      const d = selected.value;
      if (selected.dirty)
        sessionStorage.setItem(
          key(d.id),
          JSON.stringify({
            baseVersion: selected.savedVersion,
            title: d.title,
            description: d.description,
            textVariants: d.textVariants,
            settings: d.settings,
            state: d.state,
          }),
        );
      else if (saved) sessionStorage.removeItem(key(d.id));
    } catch {
      /* beforeunload still protects edits if storage is unavailable. */
    }
  };
  const bind = (target: EventTarget, type: string, fn: EventListener) => {
    target.addEventListener(type, fn);
    listeners.push(() => target.removeEventListener(type, fn));
  };
  if (backInput && modelControls) {
    bind(backInput, "change", updateCreditHint);
    bind(modelControls, "modelstate", () => {
      if (disposed) return;
      if (selected) renderEditor();
      if (bulk) renderGroups();
      if (selectionMode) renderSelection();
    });
  }
  root
    .querySelectorAll<HTMLElement>("[data-batch-back]")
    .forEach((choice) =>
      bind(choice, "change", () =>
        choice.dataset.batchBack === "groups"
          ? renderGroups()
          : renderSelection(),
      ),
    );
  const button = (label: string, click: () => void, className = "") => {
    const el = document.createElement("button");
    el.type = "button";
    el.textContent = label;
    el.className = className;
    el.addEventListener("click", click);
    return el;
  };
  const run = (fn: () => Promise<unknown>) => {
    void fn().catch((error) => {
      tell(
        error instanceof Error
          ? error.message
          : uiText("Your work could not be saved. Try again."),
        true,
      );
      if ((error as { status?: number }).status === 401) queue.pause();
    });
  };
  const generating = (draft: Draft) =>
    draft.operation_state === "running" ||
    draft.operation_state === "pending" ||
    queue.active === draft.id;
  const savedCurrentOperation = (draft: Draft) =>
    draft.operation_state === "succeeded" &&
    draft.operation_id === attempts.get(draft.id)?.operationId;
  // The single-item queue can still be refreshing the allowance after the result is saved.
  const reviewingSavedSingle = (draft: Draft) =>
    generationCount === 1 &&
    queue.active === draft.id &&
    savedCurrentOperation(draft);
  const outputFailed = (draft: Draft) =>
    !generating(draft) &&
    !queue.remaining.includes(draft.id) &&
    (queue.failed.has(draft.id) || draft.operation_state === "failed");
  bind(root, "mobile-paywall-request", () => options.onViewPlans?.());
  bind(root, "click", (event) => {
    const link = (event.target as HTMLElement).closest<HTMLAnchorElement>(
      "a[data-draft-plan-lock]",
    );
    if (
      !link ||
      (event as MouseEvent).ctrlKey ||
      (event as MouseEvent).metaKey ||
      (event as MouseEvent).shiftKey ||
      (event as MouseEvent).altKey
    )
      return;
    event.preventDefault();
    options.onViewPlans?.();
  });
  const photoCount = (draft: Draft) =>
    new Set([
      ...sourcePhotos(draft.photos).map((p) => p.id),
      ...uploads.filter((p) => p.draftId === draft.id).map((p) => p.id),
    ]).size;
  const busy = (draft?: Draft) =>
    Boolean(
      draft &&
      (generating(draft) ||
        queue.remaining.includes(draft.id) ||
        uploads.some((p) => p.draftId === draft.id && p.state !== "error")),
    );
  const isCompletedTextDraft = (draft: Draft) =>
    draft.operation_state === "succeeded" &&
    Boolean(draft.title && draft.description);
  const upsert = (draft: Draft) => {
    if (isCompletedTextDraft(draft)) usageMeter.rememberCompletedDraft();
    const index = library.drafts.findIndex((d) => d.id === draft.id);
    if (draft.state === tab) {
      if (index < 0) library.drafts.unshift(draft);
      else library.drafts[index] = draft;
    } else if (index >= 0) library.drafts.splice(index, 1);
  };
  function forgetDeletedDraft(id: string) {
    nextPhotoActions.delete(id);
    const inRun = queueReviewIds.includes(id);
    queue.remaining = queue.remaining.filter((item) => item !== id);
    queue.completed = queue.completed.filter((item) => item !== id);
    queue.failed.delete(id);
    attempts.delete(id);
    queueReviewIds = queueReviewIds.filter((item) => item !== id);
    reviewIds = reviewIds.filter((item) => item !== id);
    chosen.delete(id);
    groupIds = groupIds.filter((item) => item !== id);
    if (inRun) generationCount = Math.max(0, generationCount - 1);
    rememberGroups();
    renderQueue();
  }
  const saveStatus = (status: "saving" | "saved" | "error") => {
    if (disposed) return;
    find("[data-draft-save-status]").textContent =
      status === "saving"
        ? uiText("Saving…")
        : status === "saved"
          ? uiText("Saved")
          : uiText("Not saved");
    action("save").hidden = status !== "error" || conflict;
    find("[data-draft-save-status]").dataset.status = status;
    if (status === "saved" && selected) {
      remember();
      upsert(selected.value);
      renderLibrary();
      renderEditor();
      tell("");
    }
  };
  const makeAutosave = (draft: Draft) => {
    find("[data-draft-save-status]").textContent = uiText("Saved");
    find("[data-draft-save-status]").dataset.status = "saved";
    action("save").hidden = true;
    return new DraftAutosave(
      draft,
      async (input) => {
        try {
          return await draftAction("save", input);
        } catch (error) {
          if ((error as { code?: string }).code === "draft_conflict") {
            conflict = true;
            hide("[data-draft-conflict]", false);
          }
          remember();
          throw error;
        }
      },
      saveStatus,
    );
  };
  async function flush() {
    clearTimeout(saveTimer);
    if (conflict)
      throw new Error(
        uiText("Choose which version of this draft to keep before continuing."),
      );
    const snapshot = batchSettingsItem || selected;
    if (snapshot?.dirty) validateDraftSettings(snapshot.value.settings);
    const hadEdits = snapshot?.dirty;
    await snapshot?.flush();
    if (selected === snapshot) remember(Boolean(hadEdits));
  }
  function renderLibrary() {
    if (disposed) return;
    find(".draft-library-title").textContent =
      tab === "done" ? uiText("Listed items") : uiText("Your drafts");
    const items = find("[data-draft-items]");
    items.setAttribute("aria-busy", String(loading));
    const selectedId = selected?.value.id;
    // The library is hidden in these views. Back navigation renders the latest data.
    if (selected || composing || bulk) {
      renderSelection();
      return;
    }
    if (loading && items.children.length) {
      root
        .querySelectorAll<HTMLButtonElement>("[data-draft-tab]")
        .forEach((el) =>
          el.setAttribute("aria-pressed", String(el.dataset.draftTab === tab)),
        );
      return;
    }
    const restoreFocus = preserveFocus(items);
    items.replaceChildren();
    items.setAttribute("aria-busy", String(loading));
    if (!library.drafts.length) {
      const p = document.createElement("div");
      p.className = "draft-empty";
      p.append(icon("images"));
      const heading = document.createElement("h2");
      heading.textContent = loading
        ? uiText("Loading your drafts…")
        : !action("reload").hidden
          ? uiText("Drafts unavailable")
          : tab === "done"
            ? uiText("Items you mark as listed will appear here.")
            : uiText("Prepare your first item");
      p.append(heading);
      if (tab === "draft" && !loading && action("reload").hidden)
        p.append(
          button(
            uiText("Add item"),
            () => run(async () => handlers.new()),
            "draft-primary",
          ),
        );
      items.append(p);
    }
    for (const [index, draft] of library.drafts.entries()) {
      const row = document.createElement("div");
      row.className = `draft-item${selectedId === draft.id ? " is-selected" : ""}`;
      const ready =
        draft.photos.length > 0 &&
        draft.photos.every((p) => p.status === "ready") &&
        !busy(draft);
      const check = document.createElement("input");
      check.type = "checkbox";
      check.hidden = !selectionMode;
      check.checked = chosen.has(draft.id);
      check.dataset.focusKey = `select-${draft.id}`;
      check.disabled = busy(draft) || queue.running;
      check.setAttribute(
        "aria-label",
        uiFormat("Select {0}", [
          draft.title || uiFormat("item {0}", [index + 1]),
        ]),
      );
      check.addEventListener("change", () => {
        check.checked ? chosen.add(draft.id) : chosen.delete(draft.id);
        renderSelection();
      });
      const open = button("", () => {
        if (selectionMode) check.click();
        else run(() => openDraft(draft.id));
      });
      open.className = "draft-item-open";
      open.dataset.focusKey = `open-${draft.id}`;
      open.setAttribute(
        "aria-current",
        selectedId === draft.id ? "true" : "false",
      );
      const cover = draft.photos.find((p) => p.url);
      if (cover?.url) {
        const img = document.createElement("img");
        img.src = cover.url;
        img.alt = "";
        img.loading = "lazy";
        open.append(img);
      } else {
        const placeholder = document.createElement("span");
        placeholder.className = "draft-item-placeholder";
        placeholder.append(icon("images"));
        open.append(placeholder);
      }
      const text = document.createElement("span");
      const title = document.createElement("strong");
      title.textContent =
        draft.title ||
        (draft.photos.length
          ? uiText("Untitled item")
          : uiText("Untitled draft"));
      const detail = document.createElement("span");
      detail.className = "draft-item-detail";
      detail.dataset.state =
        draft.state === "done"
          ? "ready"
          : outputFailed(draft)
            ? "error"
            : busy(draft)
              ? "working"
              : draft.description
                ? "ready"
                : "draft";
      detail.textContent =
        draft.state === "done"
          ? uiText("Listed")
          : queue.active === draft.id
            ? uiText("Preparing item")
            : queue.remaining.includes(draft.id)
              ? queue.paused || !queue.running
                ? uiText("Paused")
                : uiText("Waiting…")
              : outputFailed(draft)
                ? uiText("Needs attention")
                : draft.operation_state === "running" ||
                    draft.operation_state === "pending"
                  ? uiText("Check result")
                  : draft.description
                    ? draft.modelPhotos?.eligible &&
                      photoUI()?.statusKey(draft.modelPhotos)
                      ? photoUI().text(photoUI().statusKey(draft.modelPhotos))
                      : uiText("Ready to copy")
                    : draft.photos.length
                      ? uiFormat("{0} photo{1} · {2}", [
                          draft.photos.length,
                          draft.photos.length === 1 ? "" : "s",
                          ready
                            ? uiText("Ready to generate")
                            : uiText("Uploading"),
                        ])
                      : uiText("No photos yet");
      statusLabel(
        detail,
        detail.textContent || "",
        queue.active === draft.id ||
          (!queue.remaining.includes(draft.id) && busy(draft))
          ? "working"
          : "idle",
      );
      text.append(title, detail);
      open.append(text);
      row.append(check, open);
      items.append(row);
    }
    action("more").hidden = !library.nextCursor;
    root
      .querySelectorAll<HTMLButtonElement>("[data-draft-tab]")
      .forEach((el) =>
        el.setAttribute("aria-pressed", String(el.dataset.draftTab === tab)),
      );
    renderSelection();
    restoreFocus();
  }
  type BatchScope = "groups" | "selected";
  function batchItems(scope: BatchScope) {
    const ids = scope === "groups" ? groupIds : [...chosen];
    return ids
      .map((id) => library.drafts.find((d) => d.id === id))
      .filter(
        (d): d is Draft =>
          !!d &&
          (scope !== "groups" || !d.description) &&
          !!d.photos.length &&
          d.photos.every((p) => p.status === "ready") &&
          !busy(d),
      );
  }
  function renderBatchChoice(scope: BatchScope) {
    const items = batchItems(scope).slice(0, DRAFT_LIMITS.batch);
    const choice = find(`[data-batch-back="${scope}"]`);
    const input = choice.querySelector("input")!;
    const eligible = items.filter(canAddModelPhotos);
    choice.hidden =
      !eligible.length ||
      !backOption ||
      backOption.hidden ||
      queue.running ||
      (scope === "selected" && !selectionMode);
    const insufficient = allowance !== null && allowance < 2;
    input.disabled = choice.hidden || allowance === null || insufficient;
    if (input.disabled) input.checked = false;
    choice.title = insufficient
      ? modelCopy.backLocked
      : modelCopy.backHint +
        " " +
        uiText("Only generated back photos cost extra.");
    input.setAttribute("aria-description", choice.title);
    choice.querySelector("strong")!.textContent = modelCopy.backLabel;
    choice.querySelector("small")!.textContent = insufficient
      ? modelCopy.backNeeds
      : uiText("+1 credit per item");
    const ids = items.map((item) => item.id);
    const backs = new Set(input.checked ? eligible.map((item) => item.id) : []);
    const total = ids.length + backs.size;
    const costLabel = backs.size
      ? uiFormat("Up to {0} credits", [total])
      : total === 1
        ? modelCopy.costOne
        : total === 2
          ? modelCopy.costTwo
          : modelCopy.creditCount.replace("{credits}", String(total));
    return { ids, backs, total, costLabel };
  }
  function renderSelection() {
    root.classList.toggle("is-selecting", selectionMode);
    label("selection", selectionMode ? uiText("Cancel") : uiText("Select"));
    action("selection").setAttribute("aria-pressed", String(selectionMode));
    action("selection").hidden = tab === "done" || !library.drafts.length;
    hide("[data-draft-batch-actions]", !selectionMode);
    const { ids: eligible, costLabel } = renderBatchChoice("selected");
    const runSize = eligible.length;
    action("delete-selected").hidden = !chosen.size;
    action("delete-selected").disabled = queue.running || processing;
    root
      .querySelectorAll<HTMLInputElement>(".draft-item > input")
      .forEach((check) => {
        const open =
          check.parentElement?.querySelector<HTMLButtonElement>(
            ".draft-item-open",
          );
        if (open) {
          open.disabled = selectionMode && check.disabled;
          if (selectionMode)
            open.setAttribute("aria-pressed", String(check.checked));
          else open.removeAttribute("aria-pressed");
        }
      });
    find("[data-draft-selected-count]").textContent = chosen.size
      ? uiFormat("{0} selected", [chosen.size])
      : "";
    const cost = find("[data-selection-cost]");
    cost.hidden = !runSize;
    cost.textContent = runSize ? costLabel : "";
    action("generate-selected").hidden = !eligible.length;
    label(
      "generate-selected",
      chosen.size
        ? uiFormat("Generate {0} draft{1}", [runSize, runSize === 1 ? "" : "s"])
        : uiText("Generate drafts"),
    );
    action("generate-selected").disabled =
      !eligible.length || queue.running || processing;
    action("select-ready").disabled = queue.running;
    action("select-ready").hidden = chosen.size > 0;
  }
  function thumbnail(photo: DraftPhoto, selectable: boolean) {
    const wrap = document.createElement("div");
    wrap.className = "draft-photo";
    if (photo.url) {
      const img = document.createElement("img");
      img.src = photo.url;
      img.alt = uiText("Item photo");
      wrap.append(img);
    } else {
      const p = document.createElement("span");
      p.textContent = uiText("Upload incomplete");
      wrap.append(p);
    }
    if (selectable) {
      const label = document.createElement("label");
      label.className = "draft-photo-select";
      const check = document.createElement("input");
      check.type = "checkbox";
      check.checked = chosenPhotos.has(photo.id);
      check.dataset.draftPhotoId = photo.id;
      check.dataset.focusKey = `photo-${photo.id}`;
      check.disabled = photo.status !== "ready";
      check.setAttribute(
        "aria-label",
        uiFormat("Select photo {0}", [library.imports.indexOf(photo) + 1]),
      );
      check.addEventListener("change", () => {
        check.checked
          ? chosenPhotos.add(photo.id)
          : chosenPhotos.delete(photo.id);
        renderPoolSelection();
      });
      label.append(check);
      wrap.append(label);
    }
    return wrap;
  }
  function renderDefaults() {
    syncSettingsControls(
      root,
      "default",
      defaultSettings,
      processing,
      settingsAccess,
    );
    find("[data-draft-default-summary]").textContent =
      `${defaultSettings.descriptionLength === "short" ? uiText("Short") : uiText("Long")} · ${defaultSettings.useBulletPoints ? uiText("Bullets") : uiText("Paragraphs")}`;
  }
  function renderGlobalSettings() {
    syncSettingsControls(root, "global", globalSettings, false, settingsAccess);
  }
  function persistDefaults(settings: DraftSettings) {
    validateDraftSettings(settings);
    localStorage.setItem(defaultsKey, JSON.stringify(settings));
    globalSettings = normalizeDraftSettings(settings);
    if (composing) newItemSettings = globalSettings;
    if (
      !groupIds.length &&
      !library.imports.length &&
      !uploads.some((p) => !p.draftId)
    ) {
      defaultSettings = globalSettings;
      try {
        sessionStorage.setItem(
          batchSettingsKey,
          JSON.stringify(defaultSettings),
        );
      } catch {
        // Persistent defaults are already saved, even if session storage is unavailable.
      }
      renderDefaults();
    }
    renderGlobalSettings();
    renderEditor();
  }
  async function changeBatchSettings(next: DraftSettings) {
    validateDraftSettings(next);
    const previous = defaultSettings;
    const inherited = batchInheritingItems(
      library.drafts,
      groupIds,
      defaultSettings,
    );
    defaultSettings = normalizeDraftSettings(next);
    processing = true;
    const saveStatus = find("[data-draft-batch-save-status]");
    saveStatus.hidden = false;
    saveStatus.classList.remove("draft-settings-error");
    saveStatus.textContent = uiText("Saving…");
    renderPool();
    try {
      for (const draft of inherited) {
        const saved = await draftAction("save", {
          draftId: draft.id,
          expectedVersion: draft.version,
          settings: defaultSettings,
        });
        upsert(saved);
      }
      try {
        sessionStorage.setItem(
          batchSettingsKey,
          JSON.stringify(defaultSettings),
        );
      } catch {}
      saveStatus.textContent = uiText("Saved");
      tell("");
    } catch {
      defaultSettings = previous;
      saveStatus.classList.add("draft-settings-error");
      saveStatus.textContent = uiText(
        "Not saved. Change this setting again to retry.",
      );
      saveStatus.scrollIntoView({ block: "nearest" });
      throw new Error(
        uiText(
          "Batch settings could not be saved for every item. Change this setting again to retry. Each item's last saved choices are safe.",
        ),
      );
    } finally {
      processing = false;
      renderPool();
      if (uploads.some((photo) => photo.state === "waiting"))
        void processUploads();
    }
  }
  function batchHasStarted() {
    return groupIds.some(
      (id) =>
        queue.active === id ||
        queue.remaining.includes(id) ||
        queue.completed.includes(id) ||
        queue.failed.has(id) ||
        library.drafts.some(
          (draft) => draft.id === id && Boolean(draft.description),
        ),
    );
  }
  function renderGroups() {
    const started = batchHasStarted();
    const importer = find("[data-draft-import]");
    importer.classList.toggle("has-started", started);
    hide(
      "[data-draft-grouping-complete]",
      !importer.classList.contains("is-complete") || started,
    );
    hide(
      "[data-draft-grouping-instruction]",
      importer.classList.contains("is-complete"),
    );
    if (started) hide("[data-draft-import-controls]", false);
    const groups = groupIds
      .map((id) => library.drafts.find((d) => d.id === id))
      .filter((d): d is Draft => Boolean(d));
    hide(
      "[data-draft-groups]",
      !groups.length &&
        !library.imports.length &&
        !uploads.some((photo) => !photo.draftId),
    );
    find("[data-draft-groups] h2").textContent = groups.length
      ? uiFormat("Items ({0})", [groups.length])
      : uiText("Your items");
    find("[data-draft-import]").classList.toggle(
      "has-groups",
      Boolean(groups.length),
    );
    const container = find("[data-draft-created-groups]");
    const restoreFocus = preserveFocus(container);
    container.replaceChildren();
    for (const draft of groups) {
      const row = document.createElement("article");
      row.className = "draft-group-row";
      const card = button("", () => run(() => openDraft(draft.id)));
      card.className = "draft-group-card";
      card.dataset.focusKey = `group-${draft.id}`;
      if (draft.photos[0]?.url) {
        const img = document.createElement("img");
        img.src = draft.photos[0].url;
        img.alt = "";
        card.append(img);
      }
      const text = document.createElement("span");
      const title = document.createElement("strong");
      title.textContent =
        draft.title || uiFormat("Item {0}", [groups.indexOf(draft) + 1]);
      const status = document.createElement("small");
      status.textContent = outputFailed(draft)
        ? uiText("Needs attention")
        : queue.remaining.includes(draft.id)
          ? queue.paused
            ? uiText("Paused")
            : uiText("Waiting")
          : busy(draft)
            ? uiText("Preparing…")
            : draft.modelPhotos?.eligible &&
                photoUI()?.statusKey(draft.modelPhotos)
              ? photoUI().text(photoUI().statusKey(draft.modelPhotos))
              : draft.description
                ? uiText("Ready to copy")
                : uiFormat("{0} photo{1} · {2}", [
                    draft.photos.length,
                    draft.photos.length === 1 ? "" : "s",
                    sameSettings(draft.settings, defaultSettings)
                      ? uiText("Uses batch settings")
                      : uiText("Custom settings"),
                  ]);
      statusLabel(
        status,
        status.textContent || "",
        !queue.remaining.includes(draft.id) && busy(draft)
          ? "working"
          : draft.description && !busy(draft) && !outputFailed(draft)
            ? "ready"
            : "idle",
      );
      text.append(title, status);
      card.append(text);
      const settings = button("", () =>
        run(async () => {
          const current = await draftAction("detail", { draftId: draft.id });
          batchSettingsItem = new DraftAutosave(
            current,
            (input) => draftAction("save", input),
            (status) => {
              if (disposed || !batchSettingsItem) return;
              const message = find("[data-draft-item-save-status]");
              message.hidden = false;
              message.textContent =
                status === "saving"
                  ? uiText("Saving…")
                  : status === "saved"
                    ? uiText("Saved")
                    : uiText("Could not save settings. Try again.");
              action("retry-item-settings").hidden = status !== "error";
              if (status === "saved") {
                upsert(batchSettingsItem.value);
                renderGroups();
              }
            },
          );
          renderEditor();
          find<HTMLDetailsElement>("[data-draft-editor-settings]").hidden =
            false;
          openPopover(find<HTMLDetailsElement>("[data-draft-editor-settings]"));
        }),
      );
      settings.append(icon("settings"));
      settings.dataset.focusKey = `group-settings-${draft.id}`;
      settings.title = uiText("Listing settings");
      settings.className = "draft-text-button draft-group-settings";
      settings.setAttribute(
        "aria-label",
        uiFormat("Settings for {0}", [title.textContent]),
      );
      settings.disabled = busy(draft);
      const remove = button(
        "",
        () =>
          run(async () => {
            remove.disabled = true;
            try {
              const empty = await draftAction("group", {
                draftId: draft.id,
                expectedVersion: draft.version,
                photoIds: [],
                sourceVersions: {},
              });
              groupIds = groupIds.filter((id) => id !== draft.id);
              rememberGroups();
              if (!empty.title && !empty.description) {
                await draftAction("delete", {
                  draftId: empty.id,
                  expectedVersion: empty.version,
                });
                forgetDeletedDraft(empty.id);
              }
              await reload();
              renderPool();
            } catch (error) {
              await reload();
              renderPool();
              throw error;
            }
          }),
        "draft-text-button draft-group-remove",
      );
      remove.append(icon("remove"));
      remove.setAttribute(
        "aria-label",
        uiFormat("Remove {0} from batch", [title.textContent]),
      );
      remove.title = uiText("Remove item. Return photos to the pool.");
      remove.disabled = busy(draft);
      remove.style.visibility = draft.description ? "hidden" : "visible";
      remove.disabled ||= Boolean(draft.description);
      if (outputFailed(draft) || (draft.description && !busy(draft))) {
        const review = button(
          outputFailed(draft) ? uiText("Open") : uiText("Review"),
          () => run(() => openDraft(draft.id)),
          "draft-text-button draft-group-review",
        );
        review.dataset.focusKey = `group-review-${draft.id}`;
        review.setAttribute(
          "aria-label",
          `${review.textContent} ${title.textContent}`,
        );
        row.append(remove, card, review);
      } else row.append(remove, card, settings);
      container.append(row);
    }
    const { ids, costLabel } = renderBatchChoice("groups");
    const eligibleCount = ids.length;
    const eligible = eligibleCount > 0;
    find("[data-draft-grouping-complete] p").textContent = queue.running
      ? uiText("Drafts are being prepared.")
      : queue.remaining.length
        ? uiText("Resume to finish preparing your drafts.")
        : eligible
          ? uiText("Ready to generate.")
          : uiText("Your drafts are saved and ready to review.");
    action("generate-groups").disabled =
      queue.running || processing || !eligible;
    label(
      "generate-groups",
      uiFormat("Generate {0} draft{1}", [
        eligibleCount,
        eligibleCount === 1 ? "" : "s",
      ]),
    );
    const unassigned = library.imports.length
      ? uiFormat(". {0} unassigned photos stay saved.", [
          library.imports.length,
        ])
      : "";
    find("[data-draft-batch-cost]").textContent = eligible
      ? costLabel + unassigned
      : "";
    action("generate-groups").hidden =
      (!eligible && !queue.running) ||
      queue.remaining.some((id) => groupIds.includes(id));
    const status = !groups.length
      ? uiText("Group photos to create an item.")
      : groups.every((d) => Boolean(d.description))
        ? uiText("All drafts are ready to review and copy.")
        : uiText("Open an item to review its photos and finish preparing it.");
    find("[data-draft-groups-status]").textContent = status;
    hide("[data-draft-groups-status]", eligible || !queuePanel.hidden);
    restoreFocus();
  }
  function renderPool() {
    if (disposed) return;
    updatePhoneEntry();
    renderDefaults();
    positionQueuePanel();
    root.classList.toggle("has-import", bulk);
    hide("[data-draft-import]", !bulk);
    find("[data-draft-heading]").textContent = bulk
      ? library.imports.length || groupIds.length
        ? uiText("Prepare several items")
        : uiText("Add several items")
      : tab === "done"
        ? uiText("Listed")
        : uiText("Drafts");
    find("[data-draft-heading]").classList.toggle("draft-sr-only", !bulk);
    find(".draft-heading").hidden = !bulk;
    hide("[data-draft-library-actions]", bulk);
    action("close-import").hidden = !bulk;
    const hasPhotos = Boolean(
      library.imports.length || uploads.some((p) => !p.draftId),
    );
    hide("[data-draft-import] > .draft-mode", hasPhotos || groupIds.length > 0);
    const complete = !hasPhotos && groupIds.length > 0;
    if (bulk && complete)
      find("[data-draft-heading]").textContent = uiText("Your batch");
    find("[data-draft-import]").classList.toggle("is-complete", complete);
    find("[data-draft-import]").classList.toggle(
      "is-empty",
      !hasPhotos && !complete,
    );
    const startedBatch = batchHasStarted();
    hide("[data-draft-grouping-complete]", !complete || startedBatch);
    find("[data-draft-grouping-instruction]").textContent = complete
      ? uiText("All photos grouped. Generate each item automatically.")
      : uiText("Select photos of the same item.");
    hide("[data-draft-bulk-entry]", hasPhotos || groupIds.length > 0);
    hide("[data-draft-import-controls]", !hasPhotos && !startedBatch);
    hide(
      "[data-draft-import-summary]",
      bulk ||
        Boolean(selected) ||
        composing ||
        tab === "done" ||
        (!library.imports.length && !uploads.some((p) => !p.draftId)),
    );
    find("[data-draft-import-summary-copy]").textContent = uiFormat(
      "{0} photos waiting to be grouped",
      [library.imports.filter((p) => p.status === "ready").length],
    );
    const focused = (document.activeElement as HTMLInputElement | null)?.dataset
      .draftPhotoId;
    const pool = find("[data-draft-pool]");
    const restoreFocus = preserveFocus(pool);
    closeContainedPopovers(pool);
    const nodes: HTMLElement[] = [];
    const keys = new Set<string>();
    const cached = (
      key: string,
      signature: string,
      create: () => HTMLElement,
    ) => {
      keys.add(key);
      const previous = poolThumbnails.get(key);
      const node = previous?.signature === signature ? previous.node : create();
      poolThumbnails.set(key, { signature, node });
      nodes.push(node);
    };
    for (const photo of library.imports) {
      if (uploads.some((p) => p.id === photo.id)) continue;
      cached(
        `photo:${photo.id}`,
        JSON.stringify([photo, library.imports.indexOf(photo)]),
        () => {
          const wrap = thumbnail(photo, true);
          const menu = document.createElement("details");
          menu.className = "draft-photo-options";
          const summary = document.createElement("summary");
          summary.append(icon("more"));
          summary.dataset.focusKey = `options-${photo.id}`;
          summary.setAttribute("aria-label", uiText("Photo options"));
          menu.dataset.draftPopover = "";
          menu.dataset.photoOptions = photo.id;
          const panel = document.createElement("div");
          panel.className = "draft-popover-panel";
          menu.append(summary, panel);
          panel.append(
            button(uiText("Close"), () => closePopover(menu), "draft-close"),
            button(
              uiText("Delete"),
              () =>
                run(async () => {
                  if (
                    !(await confirmDelete(
                      uiText("Delete this saved photo? This cannot be undone."),
                      photo,
                    ))
                  )
                    return;
                  await draftAction("removePhoto", { photoId: photo.id });
                  chosenPhotos.delete(photo.id);
                  await reload();
                }),
              "draft-photo-delete",
            ),
          );
          wrap.append(menu);
          return wrap;
        },
      );
    }
    for (const upload of uploads.filter((p) => !p.draftId))
      cached(
        `upload:${upload.id}`,
        JSON.stringify([upload.state, upload.preview, upload.error]),
        () => uploadThumbnail(upload),
      );
    for (const key of poolThumbnails.keys())
      if (!keys.has(key)) poolThumbnails.delete(key);
    const wanted = new Set(nodes);
    for (const child of Array.from(pool.children))
      if (!wanted.has(child as HTMLElement)) child.remove();
    let next = pool.firstChild;
    for (const node of nodes) {
      if (node === next) next = next.nextSibling;
      else pool.insertBefore(node, next);
    }
    if (focused)
      pool
        .querySelector<HTMLInputElement>(`[data-draft-photo-id="${focused}"]`)
        ?.focus({ preventScroll: true });
    renderPoolSelection();
    restoreFocus();
    renderGroups();
  }
  function renderPoolSelection() {
    find("[data-draft-pool]")
      .querySelectorAll<HTMLInputElement>("[data-draft-photo-id]")
      .forEach((input) => {
        input.checked = chosenPhotos.has(input.dataset.draftPhotoId!);
      });
    hide("[data-draft-import-footer]", !chosenPhotos.size);
    find("[data-draft-photo-count]").textContent = uiFormat(
      "{0} photo{1} selected",
      [chosenPhotos.size, chosenPhotos.size === 1 ? "" : "s"],
    );
    action("individual").hidden = chosenPhotos.size < 2;
    action("group").disabled =
      !chosenPhotos.size ||
      chosenPhotos.size > DRAFT_LIMITS.photos ||
      importing ||
      processing;
    action("individual").disabled =
      !chosenPhotos.size || importing || processing;
    const status =
      chosenPhotos.size > DRAFT_LIMITS.photos
        ? uiText(
            "Choose up to 10 photos for one item, or make each selected photo a separate item.",
          )
        : processing
          ? uiText("Uploading photos… You can group the photos that are ready.")
          : "";
    find("[data-draft-import-status]").textContent = status;
    hide("[data-draft-import-status]", !status);
  }
  function uploadThumbnail(upload: Upload) {
    const wrap = document.createElement("div");
    wrap.className = "draft-photo draft-upload";
    wrap.dataset.state = upload.state;
    if (upload.preview) {
      const img = document.createElement("img");
      img.src = upload.preview;
      img.alt = uiText("Photo being uploaded");
      img.addEventListener("error", () => img.remove(), { once: true });
      wrap.append(img);
    }
    const text = document.createElement("span");
    statusLabel(
      text,
      upload.state === "error"
        ? upload.error || uiText("Upload failed")
        : upload.state === "waiting"
          ? uiText("Waiting…")
          : uiText("Uploading…"),
      upload.state === "uploading" ? "working" : "idle",
    );
    wrap.append(text);
    if (upload.state === "error") {
      wrap.append(
        button(uiText("Retry photo"), () =>
          run(async () => {
            await flush();
            upload.state = "waiting";
            void processUploads();
          }),
        ),
      );
      wrap.append(
        button(uiText("Remove"), () =>
          run(async () => {
            await draftAction("removePhoto", { photoId: upload.id }).catch(
              (e) => {
                if ((e as { status?: number }).status !== 404) throw e;
              },
            );
            removeUpload(upload);
            await reloadSelected();
            await reload();
          }),
        ),
      );
    }
    return wrap;
  }
  function removeUpload(upload: Upload) {
    if (upload.preview) URL.revokeObjectURL(upload.preview);
    const i = uploads.indexOf(upload);
    if (i >= 0) uploads.splice(i, 1);
  }
  function renderEditor() {
    if (disposed) return;
    cancelAnimationFrame(editExposureFrame);
    editExposureFrame = requestAnimationFrame(() => {
      if (disposed) return;
      checkWorkspaceImpressions();
      const draft = selected?.value;
      if (
        observedEditor &&
        (observedEditor.id !== draft?.id ||
          observedEditor.operationId !== draft?.operation_id)
      ) {
        client.flushDraftEdits(observedEditor.id);
        observedEditor = undefined;
      }
      const fields = ["title", "description"].map((name) =>
        find<HTMLInputElement | HTMLTextAreaElement>(
          `[data-draft-field="${name}"]`,
        ),
      );
      if (
        !draft ||
        document.hidden ||
        root.hidden ||
        fields.some(
          (el) => el.disabled || el.readOnly || !el.getClientRects().length,
        )
      )
        return;
      observedEditor = { id: draft.id, operationId: draft.operation_id };
      client.observeDraft(draft);
    });
    schedulePhotoViewport();
    if (batchSettingsItem) {
      const draft = batchSettingsItem.value;
      syncSettingsControls(
        root,
        "field",
        draft.settings,
        busy(draft),
        settingsAccess,
      );
      find("[data-draft-settings-context]").textContent = uiFormat(
        "This item · {0}",
        [draft.title || uiFormat("Item {0}", [groupIds.indexOf(draft.id) + 1])],
      );
      find("[data-draft-settings-summary]").textContent = "";
      hide("[data-draft-regenerate-notice]", true);
      action("regenerate").hidden = true;
      return;
    }
    updatePhoneEntry();
    const draft = selected?.value;
    positionQueuePanel();
    label(
      "back",
      openedFromGrouping ? uiText("Back to batch") : uiText("Back to drafts"),
    );
    hide("[data-draft-editor]", !draft && !composing);
    hide("[data-draft-editor-empty]", true);
    root.classList.toggle("has-editor", Boolean(draft) || composing);
    root.dataset.view = bulk
      ? "grouping"
      : draft?.title || draft?.description
        ? "review"
        : composing || draft
          ? "preparation"
          : "library";
    if (!draft) {
      find("[data-draft-editor]").classList.remove("is-preparing");
      if (composing) {
        find("#draft-editor-title").textContent = uiText("Add item");
        find("#draft-editor-title").classList.remove("draft-sr-only");
        find("[data-draft-editor]").classList.add("is-empty");
        find("[data-draft-editor]").classList.remove("has-text");
        find("[data-draft-editor]").classList.remove("is-manual");
        find("[data-draft-save-status]").textContent = "";
        closeContainedPopovers(find("[data-draft-item-photos]"));
        find("[data-draft-item-photos]").replaceChildren();
        find("[data-draft-photo-notice]").replaceChildren();
        hide("[data-draft-photo-notice]", true);
        railSignature = "";
        hide("[data-draft-upload-intro]", false);
        hide("[data-draft-editor-cover]", true);
        hide("[data-draft-upload-actions]", true);
        hide("[data-draft-entry-help]", true);
        for (const selector of [
          "[data-draft-copy-fields]",
          "[data-draft-generation-actions]",
          "[data-draft-editor-footer]",
          "[data-draft-conflict]",
          "[data-draft-recovery]",
          "[data-draft-operation-status]",
          ".draft-item-menu",
          "[data-draft-position]",
        ])
          hide(selector, true);
        hide("[data-draft-editor-settings]", true);
        syncSettingsControls(
          root,
          "field",
          newItemSettings,
          false,
          settingsAccess,
        );
        find("[data-draft-editor-summary]").textContent =
          `${newItemSettings.descriptionLength === "short" ? uiText("Short") : uiText("Long")} · ${newItemSettings.useBulletPoints ? uiText("Bullet points") : uiText("Paragraphs")}`;
        find("[data-draft-settings-summary]").textContent =
          `${settingsLanguages(newItemSettings)}\n${settingsExtras(permittedDraftSettings(newItemSettings, settingsAccess))}`;
        find("[data-draft-settings-context]").textContent =
          uiText("For this new item");
        hide("[data-draft-regenerate-notice]", true);
        action("regenerate").hidden = true;
        hide(".draft-entry-mode", false);
        for (const name of ["previous", "next", "check", "save"])
          action(name).hidden = true;
        root
          .querySelectorAll<HTMLInputElement>(
            '[data-draft-input="item"],[data-draft-input="camera"]',
          )
          .forEach((el) => {
            el.disabled = false;
          });
      }
      return;
    }
    if (preparationDraftId !== draft.id) {
      root
        .querySelectorAll<HTMLDetailsElement>("[data-draft-popover][open]")
        .forEach((details) => closePopover(details, false));
      railSignature = "";
    }
    preparationDraftId = draft.id;
    const hasText = Boolean(draft.title || draft.description);
    const failedOutput = outputFailed(draft);
    const hasPhotos = Boolean(photoCount(draft));
    const preparingGeneration =
      queue.active === draft.id || startingGenerationId === draft.id;
    find("[data-draft-editor]").classList.toggle(
      "is-preparing",
      hasPhotos && !hasText && draft.state !== "done",
    );
    hide("[data-draft-entry-help]", true);
    find("[data-draft-editor]").classList.toggle(
      "is-manual",
      !hasPhotos && hasText,
    );
    find("[data-draft-editor]").classList.toggle("is-editing", hasText);
    find("[data-draft-editor]").classList.toggle("has-text", hasText);
    hide("[data-draft-upload-intro]", hasPhotos || hasText);
    hide(
      "[data-draft-generation-actions]",
      (!hasPhotos || hasText || draft.state === "done") &&
        (queuePanel.hidden ||
          queuePanel.parentElement !== find("[data-draft-generation-actions]")),
    );
    hide(
      "[data-draft-upload-actions]",
      !hasPhotos || hasText || draft.state === "done" || preparingGeneration,
    );
    hide("[data-draft-editor-settings]", false);
    hide(".draft-entry-mode", hasPhotos || hasText || draft.state === "done");
    hide("[data-draft-regenerate-notice]", !hasText);
    hide("[data-draft-copy-fields]", !hasText);
    hide("[data-draft-editor-footer]", !hasText && draft.state !== "done");
    hide(".draft-item-menu", false);
    find("[data-draft-editor]").classList.toggle(
      "is-empty",
      !hasPhotos && !hasText,
    );
    find("[data-draft-preparation-label]").textContent = draft.photos.length
      ? uiFormat("Photos · {0}", [draft.photos.length])
      : uiText("Photos");
    find("[data-draft-settings-summary]").textContent =
      `${settingsLanguages(draft.settings)}\n${settingsExtras(permittedDraftSettings(draft.settings, settingsAccess))}`;
    find("[data-draft-editor-summary]").textContent =
      `${draft.settings.descriptionLength === "short" ? uiText("Short") : uiText("Long")} · ${draft.settings.useBulletPoints ? uiText("Bullet points") : uiText("Paragraphs")}`;
    find("[data-draft-settings-context]").textContent = uiFormat(
      "This item{0}",
      [draft.title ? ` · ${draft.title}` : ""],
    );
    const locked = busy(draft) || startingGenerationId === draft.id;
    const textReady = reviewingSavedSingle(draft);
    const generationPending =
      preparingGeneration ||
      generating(draft) ||
      queue.remaining.includes(draft.id);
    const outputPreparing = generationPending && !textReady;
    const order = reviewOrder();
    const index = order.indexOf(draft.id);
    const editorTitle = outputPreparing
      ? uiText("Preparing item")
      : failedOutput
        ? uiText("Needs attention")
        : hasText
          ? uiText("Review and copy")
          : draft.state === "done"
            ? uiText("Listed item")
            : uiText("Prepare item");
    statusLabel(find("#draft-editor-title"), editorTitle);
    find("#draft-editor-title").classList.remove("draft-sr-only");
    const cover = find<HTMLImageElement>("[data-draft-editor-cover]");
    const coverUrl =
      draft.photos.find((p) => p.url)?.url ||
      uploads.find((p) => p.draftId === draft.id && p.preview)?.preview;
    cover.hidden = !coverUrl;
    if (coverUrl) cover.src = coverUrl;
    else cover.removeAttribute("src");
    find("[data-draft-position]").textContent =
      index >= 0 ? `${index + 1} / ${order.length}` : "";
    const showPagination =
      order.length > 1 && (hasText || draft.state === "done");
    hide("[data-draft-position]", !showPagination);
    action("previous").hidden = !showPagination;
    action("next").hidden = !showPagination;
    const batchReview = generationCount > 1 && reviewIds.includes(draft.id);
    action("next").setAttribute(
      "aria-label",
      batchReview ? uiText("Next ready item") : uiText("Next"),
    );
    action("next").querySelector("span")!.textContent = batchReview
      ? uiText("Next ready")
      : uiText("Next");
    action("previous").disabled = !reviewTarget(-1);
    action("next").disabled = !reviewTarget(1);
    action("next").title =
      batchReview && !reviewTarget(1) && queue.running
        ? uiText("The next item is still preparing.")
        : "";
    for (const name of ["title", "description"] as const) {
      const el = find<HTMLInputElement | HTMLTextAreaElement>(
        `[data-draft-field="${name}"]`,
      );
      if (el.value !== draft[name]) el.value = draft[name];
      el.hidden = !hasText;
      if (name === "description" && !el.hidden) {
        resizeDescription();
      }
      const readable = find(`[data-draft-read="${name}"]`);
      readable.textContent = draft[name];
      readable.hidden = hasText;
      el.disabled = locked && !textReady;
      const variant = draft.textVariants?.[name];
      const toggle = action(`variant-${name}`);
      toggle.hidden = !variant || outputPreparing;
      toggle.disabled = (locked && !textReady) || conflict;
      if (variant) {
        const variantLabel = variant.switched
          ? uiText("Undo")
          : name === "title"
            ? uiText("Make it shorter?")
            : variant.longer
              ? uiText("Make it longer")
              : uiText("Make it shorter!");
        label(`variant-${name}`, variantLabel);
        toggle.setAttribute(
          "aria-label",
          `${variantLabel} ${name === "title" ? uiText("Title") : uiText("Description")}`,
        );
        toggle
          .querySelector("[data-draft-variant-undo]")
          ?.toggleAttribute("hidden", !variant.switched);
        toggle
          .querySelector("[data-draft-variant-emoji]")
          ?.toggleAttribute(
            "hidden",
            variant.switched || Boolean(variant.longer),
          );
      }
      action(`copy-${name}`).disabled = outputPreparing || !draft[name];
      action(`copy-${name}`).setAttribute(
        "aria-label",
        `${failedOutput ? uiText("Copy previous") : uiText("Copy")}: ${name === "title" ? uiText("Title") : uiText("Description")}`,
      );
      label(
        `copy-${name}`,
        failedOutput ? uiText("Copy previous") : uiText("Copy"),
      );
    }
    syncSettingsControls(root, "field", draft.settings, locked, settingsAccess);
    const cannotAddPhotos =
      generationPending || photoCount(draft) >= DRAFT_LIMITS.photos;
    root
      .querySelectorAll<HTMLInputElement>(
        '[data-draft-input="item"], [data-draft-input="camera"]',
      )
      .forEach((el) => {
        el.disabled = cannotAddPhotos;
      });
    const photoSource = find<HTMLElement>(".draft-photo-source > summary");
    photoSource.setAttribute("aria-disabled", String(cannotAddPhotos));
    photoSource.title = cannotAddPhotos
      ? uiText("Remove a photo to add another")
      : uiText("Add photos");
    const singleGenerating = preparingGeneration || generating(draft);
    label(
      "generate",
      singleGenerating
        ? preparingGeneration
          ? activeGenerationMessage()
          : uiText(DRAFT_GENERATION_WAITING)
        : failedOutput
          ? uiText("Retry generation")
          : uiText("Generate draft"),
    );
    action("generate").setAttribute("aria-busy", String(singleGenerating));
    renderGenerationMessage();
    find("[data-draft-generate-play]").toggleAttribute(
      "hidden",
      singleGenerating,
    );
    find("[data-draft-generate-loader]").toggleAttribute(
      "hidden",
      !singleGenerating,
    );
    const hasPendingPhotos = uploads.some(
      (photo) => photo.draftId === draft.id && photo.state !== "error",
    );
    const invalidSettings = !find<HTMLTextAreaElement>(
      '[data-draft-field="descriptionFooterText"]',
    ).validity.valid;
    const readyPhotos =
      draft.photos.length > 0 &&
      draft.photos.every((p) => p.status === "ready");
    if (backInput && backInput.dataset.item !== draft.id) {
      backInput.dataset.item = draft.id;
      backInput.checked = false;
    }
    if (backInput) {
      if (modelControls)
        modelControls.inert = !!singleGenerating || queue.running || hasText;
      if (hasText) backInput.checked = false;
      updateCreditHint();
    }
    action("generate").disabled =
      modelControls?.getAttribute("aria-busy") === "true" ||
      modelControls?.hasAttribute("data-creating") ||
      modelControls?.hasAttribute("data-checking") ||
      singleGenerating ||
      queue.running ||
      queue.remaining.includes(draft.id) ||
      !(readyPhotos || hasPendingPhotos) ||
      invalidSettings;
    action("generate").toggleAttribute("data-ready-glow", generationAvailable);
    action("regenerate").disabled =
      action("generate").disabled || processing || locked || !readyPhotos;
    action("regenerate").hidden = !hasText || draft.state === "done";
    const addNext = action("add-next");
    addNext.hidden =
      !hasText ||
      draft.state !== "draft" ||
      draft.operation_state !== "succeeded" ||
      batchReview ||
      failedOutput;
    addNext.disabled = locked || conflict;
    const done = action("done");
    done.classList.toggle("draft-primary", addNext.hidden);
    done.classList.toggle("draft-text-button", !addNext.hidden);
    done.disabled = failedOutput ? action("generate").disabled : locked;
    action("done")
      .querySelector("svg")
      ?.replaceWith(icon(failedOutput ? "rotate" : "check"));
    label(
      "done",
      failedOutput
        ? uiText("Retry · 1 generation")
        : selected?.savedState === "done"
          ? uiText("Move to drafts")
          : uiText("Mark as listed"),
    );
    action("check").hidden = !(
      draft.operation_state === "running" || draft.operation_state === "pending"
    );
    find("[data-draft-operation-status]").textContent =
      (failedOutput
        ? queue.failed.get(draft.id) || uiText("Generation failed.")
        : "") ||
      (queue.remaining.includes(draft.id)
        ? uiText("Waiting for its turn. The previous text will be replaced.")
        : "") ||
      (draft.operation_state === "running" ||
      draft.operation_state === "pending"
        ? uiText(
            "Your generation is still being saved. Check its result before trying again.",
          )
        : "");
    hide(
      "[data-draft-operation-status]",
      !find("[data-draft-operation-status]").textContent,
    );
    find("[data-draft-generate-help]").textContent = locked
      ? uiText(
          "You can review another draft while this item is being prepared.",
        )
      : "";
    hide("[data-draft-generate-help]", true);
    hide("[data-draft-conflict]", !conflict);
    const rail = find("[data-draft-item-photos]");
    const targets = library.drafts.filter(
      (d) =>
        d.id !== draft.id && !busy(d) && sourcePhotos(d.photos).length < 10,
    );
    const signature = JSON.stringify([
      draft.id,
      draft.photos,
      draft.modelPhotos,
      locked,
      uploads
        .filter((p) => p.draftId === draft.id)
        .map((p) => [p.id, p.state, p.preview, p.error]),
      targets.map((d) => [d.id, d.title]),
    ]);
    if (railSignature === signature) return;
    const photoScroll = railSignature
      ? { top: rail.scrollTop, left: rail.scrollLeft }
      : { top: 0, left: 0 };
    railSignature = signature;
    const restoreFocus = preserveFocus(rail);
    closeContainedPopovers(rail);
    rail.replaceChildren();
    const photoNotice = find("[data-draft-photo-notice]");
    photoNotice.replaceChildren();
    photoNotice.hidden = true;
    let pendingPhotos: HTMLElement | null = null;
    if (draft.modelPhotos && draft.state === "draft" && photoUI()) {
      const progress = document.createElement("div");
      photoUI().render(progress, draft.modelPhotos, () =>
        client.retryModelPhotos(draft.id),
      );
      if (
        ["preparing", "generating", "adding", "queued"].includes(
          draft.modelPhotos.status,
        )
      ) {
        const message = progress.querySelector(".mp-message");
        if (message) {
          const notice = document.createElement("div");
          notice.className = "mp-progress";
          notice.append(message);
          photoNotice.append(notice);
          photoNotice.hidden = progress.hidden;
        }
        pendingPhotos = progress;
      } else {
        photoNotice.append(progress);
        photoNotice.hidden = progress.hidden;
      }
    }
    for (const photo of draft.photos) {
      if (pendingPhotos && photo.origin !== "model") {
        rail.append(pendingPhotos);
        pendingPhotos = null;
      }
      if (uploads.some((p) => p.id === photo.id)) continue;
      const wrap = thumbnail(photo, false);
      const controls = document.createElement("div");
      controls.className = "draft-photo-controls";
      if (photo.url) {
        controls.append(
          button(uiText("Save photo (JPEG)"), () =>
            run(async () => {
              const url = URL.createObjectURL(
                await client.readDraftPhoto(photo.id),
              );
              const link = document.createElement("a");
              link.href = url;
              link.download = `autolister-${photo.position + 1}.jpg`;
              link.click();
              setTimeout(() => URL.revokeObjectURL(url), 1000);
            }),
          ),
        );
        const help = document.createElement("p");
        help.className = "draft-photo-download-help";
        help.textContent = uiText(
          "Prepared JPEG. Keep your originals for full quality.",
        );
        controls.append(help);
      }
      if (!locked) {
        if (photo.status === "ready") {
          controls.prepend(
            button(uiText("Edit photo"), () =>
              run(async () => {
                if (photoEditor || openingPhotoEditor) return;
                openingPhotoEditor = true;
                const menu = controls.closest<HTMLDetailsElement>("details");
                const trigger =
                  controls.querySelector<HTMLButtonElement>("button")!;
                trigger.disabled = true;
                trigger.textContent = uiText("Opening…");
                try {
                  await flush();
                  const [editor, blob] = await Promise.all([
                    import("./photoEditor.js"),
                    client.readDraftPhoto(photo.id),
                  ]);
                  if (
                    disposed ||
                    selected?.value.id !== draft.id ||
                    !menu?.open
                  )
                    return;
                  closeContainedPopovers(rail);
                  photoEditor = editor.openPhotoEditor({
                    photo: blob,
                    icon,
                    onSave: async (replacement) => {
                      if (disposed || selected?.value.id !== draft.id)
                        throw new Error(
                          uiText("Reopen this item to edit its photo."),
                        );
                      await flush();
                      await client.editDraftPhoto(
                        {
                          draftId: draft.id,
                          photoId: photo.id,
                          revision: photo.revision || 0,
                        },
                        replacement,
                      );
                      await reloadSelected();
                      await reload();
                    },
                    onClose: () => {
                      photoEditor = undefined;
                      root
                        .querySelector<HTMLElement>(
                          `[data-focus-key="options-${photo.id}"]`,
                        )
                        ?.focus({ preventScroll: true });
                    },
                  });
                } finally {
                  openingPhotoEditor = false;
                  trigger.disabled = false;
                  trigger.textContent = uiText("Edit photo");
                }
              }),
            ),
          );
          if (photo.original_bytes)
            controls.append(
              button(uiText("Restore original"), () =>
                run(async () => {
                  await flush();
                  await client.editDraftPhoto(
                    {
                      draftId: draft.id,
                      photoId: photo.id,
                      revision: photo.revision || 0,
                    },
                    null,
                  );
                  closeContainedPopovers(rail);
                  await reloadSelected();
                  await reload();
                  root
                    .querySelector<HTMLElement>(
                      `[data-focus-key="options-${photo.id}"]`,
                    )
                    ?.focus({ preventScroll: true });
                }),
              ),
            );
        }
        if (photo.position > 0 && photo.status === "ready")
          controls.append(
            button(uiText("Use as cover"), () =>
              run(() =>
                regroup([
                  photo.id,
                  ...draft.photos
                    .filter((p) => p.id !== photo.id)
                    .map((p) => p.id),
                ]),
              ),
            ),
          );
        if (photo.origin !== "model")
          controls.append(
            button(uiText("Ungroup"), () =>
              run(() =>
                regroup(
                  draft.photos
                    .filter((p) => p.id !== photo.id)
                    .map((p) => p.id),
                ),
              ),
            ),
          );
        controls.append(
          button(uiText("Delete photo"), () =>
            run(async () => {
              if (
                !(await confirmDelete(
                  uiFormat(
                    "Delete photo {0}? Your other photos and text will stay saved.",
                    [photo.position + 1],
                  ),
                  photo,
                ))
              )
                return;
              await flush();
              await draftAction("removePhoto", { photoId: photo.id });
              await reloadSelected();
              await reload();
            }),
          ),
        );
        if (targets.length && photo.origin !== "model") {
          const move = document.createElement("select");
          move.setAttribute("aria-label", uiText("Move photo to another item"));
          move.append(new Option(uiText("Move to item…"), ""));
          for (const [i, d] of targets.entries())
            move.append(
              new Option(d.title || uiFormat("Item {0}", [i + 1]), d.id),
            );
          move.addEventListener("change", () =>
            run(async () => {
              if (!move.value) return;
              await flush();
              const target = await draftAction("detail", {
                draftId: move.value,
              });
              await draftAction("group", {
                draftId: target.id,
                expectedVersion: target.version,
                photoIds: [...target.photos.map((p) => p.id), photo.id],
                sourceVersions: { [draft.id]: selected!.value.version },
              });
              await reloadSelected();
              await reload();
            }),
          );
          controls.append(move);
        }
      }
      if (!locked) {
        const menu = document.createElement("details");
        menu.className = "draft-photo-options";
        const summary = document.createElement("summary");
        summary.append(icon("more"));
        summary.setAttribute(
          "aria-label",
          uiFormat("Photo {0} options", [photo.position + 1]),
        );
        summary.dataset.focusKey = `options-${photo.id}`;
        menu.dataset.photoOptions = photo.id;
        menu.dataset.draftPopover = "";
        const panel = document.createElement("div");
        panel.className = "draft-popover-panel";
        panel.append(
          button(uiText("Close"), () => closePopover(menu), "draft-close"),
          controls,
        );
        controls
          .querySelectorAll<HTMLElement>("button,select")
          .forEach((el, i) => {
            el.dataset.focusKey = `control-${photo.id}-${i}`;
          });
        menu.append(summary, panel);
        wrap.append(menu);
      }
      rail.append(wrap);
    }
    for (const upload of uploads.filter((p) => p.draftId === draft.id))
      rail.append(uploadThumbnail(upload));
    restoreFocus();
    rail.scrollTop = photoScroll.top;
    rail.scrollLeft = photoScroll.left;
  }
  async function reloadSelected() {
    if (!selected || disposed) return;
    if (selected.dirty) return;
    const snapshot = selected;
    const id = selected.value.id;
    const draft = await draftAction("detail", { draftId: id });
    if (
      disposed ||
      selected !== snapshot ||
      selected.dirty ||
      draft.version < selected.value.version
    )
      return;
    selected = makeAutosave(draft);
    upsert(draft);
    renderEditor();
    renderLibrary();
  }
  async function reload(more = false) {
    if (disposed) return;
    const request = ++libraryLoad;
    const requestedTab = tab;
    loading = true;
    action("reload").hidden = true;
    renderLibrary();
    try {
      const data = await listDrafts(
        tab,
        more ? library.nextCursor || undefined : undefined,
      );
      if (!more) {
        for (let page = 1; page < libraryPages && data.nextCursor; page++) {
          const next = await listDrafts(requestedTab, data.nextCursor);
          if (disposed || request !== libraryLoad || requestedTab !== tab)
            return;
          data.drafts.push(...next.drafts);
          data.nextCursor = next.nextCursor;
        }
      } else libraryPages++;
      if (disposed || request !== libraryLoad || requestedTab !== tab) return;
      if (data.drafts.some(isCompletedTextDraft))
        usageMeter.rememberCompletedDraft();
      library = {
        ...data,
        drafts: more
          ? [
              ...library.drafts,
              ...data.drafts.filter(
                (d) => !library.drafts.some((old) => old.id === d.id),
              ),
            ]
          : data.drafts,
      };
      for (const id of chosen)
        if (!library.drafts.some((d) => d.id === id)) chosen.delete(id);
      for (const id of chosenPhotos)
        if (!library.imports.some((p) => p.id === id && p.status === "ready"))
          chosenPhotos.delete(id);
      if (groupIds.length && tab === "draft") {
        for (const id of groupIds.filter(
          (id) => !library.drafts.some((d) => d.id === id),
        )) {
          try {
            const group = await draftAction("detail", { draftId: id });
            if (disposed || request !== libraryLoad || requestedTab !== tab)
              return;
            if (group.state === "draft") upsert(group);
            else {
              groupIds = groupIds.filter((groupId) => groupId !== id);
              rememberGroups();
            }
          } catch (error) {
            if ((error as { status?: number }).status !== 404) throw error;
            groupIds = groupIds.filter((groupId) => groupId !== id);
            rememberGroups();
          }
        }
      }
    } catch (error) {
      action("reload").hidden = false;
      throw error;
    } finally {
      loading = false;
      renderLibrary();
      renderPool();
    }
  }
  async function openDraft(
    id: string,
    focus = true,
    push = true,
    intent = beginNavigation(),
  ) {
    if (!selected && !restoringHistory) {
      scrollY = window.scrollY;
      rememberView();
    }
    await flush();
    if (disposed || intent !== selectionIntent) return;
    let draft = await draftAction("detail", { draftId: id });
    if (disposed || intent !== selectionIntent) return;
    if (selected?.dirty) await flush();
    if (disposed || intent !== selectionIntent) return;
    if (selected?.value.id === id && selected.value.version > draft.version)
      draft = selected.value;
    if (bulk) openedFromGrouping = true;
    bulk = false;
    composing = false;
    selected = makeAutosave(draft);
    if (!restoringHistory && queueReviewIds.includes(id))
      reviewIds = [...queueReviewIds];
    conflict = false;
    upsert(draft);
    renderEditor();
    renderLibrary();
    renderPool();
    rememberView(push);
    hide("[data-draft-recovery]", !recovery(draft));
    if (focus) {
      find("#draft-editor-title").tabIndex = -1;
      find("#draft-editor-title").focus({ preventScroll: true });
      if (matchMedia("(max-width: 767px)").matches)
        root.scrollIntoView({ block: "start" });
    }
  }
  async function newDraft(photoIds: string[] = []) {
    validateDraftSettings(newItemSettings);
    const intent = beginNavigation();
    await flush();
    if (disposed || intent !== selectionIntent) return;
    bulk = false;
    composing = false;
    renderPool();
    if (tab !== "draft") {
      tab = "draft";
      await reload();
      if (disposed || intent !== selectionIntent) return;
    }
    const unstarted =
      !photoIds.length &&
      library.drafts.find(
        (draft) =>
          !draft.title &&
          !draft.description &&
          !draft.photos.length &&
          !busy(draft) &&
          !uploads.some((upload) => upload.draftId === draft.id) &&
          !recovery(draft),
      );
    if (unstarted) {
      await openDraft(unstarted.id, true, false, intent);
      return unstarted;
    }
    const draft = await draftAction("create", {
      id: crypto.randomUUID(),
      settings: newItemSettings,
      photoIds,
    });
    upsert(draft);
    if (disposed || intent !== selectionIntent) return draft;
    chosenPhotos.clear();
    await openDraft(draft.id, true, false, intent);
    await reload();
    return draft;
  }
  async function regroup(photoIds: string[]) {
    await flush();
    const d = selected!.value;
    await draftAction("group", {
      draftId: d.id,
      expectedVersion: d.version,
      photoIds,
      sourceVersions: {},
    });
    await reloadSelected();
    await reload();
  }
  async function addFiles(files: File[], bulkInput: boolean) {
    if (!files.length) return;
    if (files.length > (bulkInput ? 100 : 10))
      throw new Error(
        bulkInput
          ? uiText("Choose up to 100 photos per import.")
          : uiText("Choose up to 10 photos for one item."),
      );
    await flush();
    const fromComposer = !bulkInput && composing;
    const actionId = fromComposer ? nextItemAction : undefined;
    if (actionId) {
      nextItemAction = undefined;
      rememberView();
    }
    const draft = bulkInput ? undefined : selected?.value || (await newDraft());
    if (!bulkInput && !draft) return;
    const draftId = draft?.id;
    if (
      draftId &&
      (generating(draft!) ||
        startingGenerationId === draftId ||
        photoCount(draft!) + files.length > 10)
    )
      throw new Error(
        uiText(
          "One item can have up to 10 photos. Wait for uploads or choose fewer photos.",
        ),
      );
    if (draftId && fromComposer) {
      if (actionId) nextPhotoActions.set(draftId, actionId);
      else nextPhotoActions.delete(draftId);
    }
    const importId = crypto.randomUUID();
    const pickedAt = new Date().toISOString();
    const photoIds = files.map(() => crypto.randomUUID());
    cancelQuickImport();
    const transfer =
      draft &&
      draft.id === selected?.value.id &&
      !photoCount(draft) &&
      (allowance === null || generationAvailable)
        ? quickPhotoTransfer(
            options.userId,
            draft.id,
            photoIds,
            async () => !disposed && selected?.value.id === draft.id,
          )
        : undefined;
    if (transfer) quickTransfer = transfer;
    files.forEach((file, index) =>
      uploads.push({
        id: photoIds[index],
        ...(transfer ? { quick: { transfer, index } } : {}),
        ...(bulkInput ? { pick: { at: pickedAt, index } } : {}),
        importId,
        draftId,
        file,
        preview: URL.createObjectURL(file),
        state: "waiting",
      }),
    );
    if (bulkInput) bulk = true;
    renderPool();
    renderEditor();
    await processUploads();
  }
  function processUploads() {
    if (uploadRun || processing || disposed) return uploadRun;
    const saving = saveUploads();
    uploadRun = saving;
    const finish = () => {
      uploadRun = undefined;
      if (uploads.some((p) => p.state === "waiting")) void processUploads();
    };
    void saving.then(finish, finish);
    return saving;
  }
  async function saveUploads() {
    processing = true;
    renderSelection();
    const importResults = new Map<
      string,
      { completed: number; failed: number }
    >();
    const worker = async () => {
      while (!disposed) {
        const upload = uploads.find((p) => p.state === "waiting");
        if (!upload) break;
        upload.state = "uploading";
        const result = importResults.get(upload.importId) || {
          completed: 0,
          failed: 0,
        };
        importResults.set(upload.importId, result);
        renderPool();
        renderEditor();
        let saved = false;
        try {
          if (!upload.prepared) {
            const prepared = await prepareMobileImage(upload.file);
            upload.prepared = prepared.file;
            if (upload.preview) URL.revokeObjectURL(upload.preview);
            upload.preview = prepared.previewUrl;
            renderPool();
            renderEditor();
          }
          if (disposed) break;
          if (upload.quick) {
            upload.quick.transfer.prepared(upload.quick.index, upload.prepared);
            await upload.quick.transfer.previousSaved(upload.quick.index);
          }
          if (disposed) break;
          await uploadDraftPhoto(
            upload.prepared,
            {
              photoId: upload.id,
              importId: upload.importId,
              ...(upload.draftId ? { draftId: upload.draftId } : {}),
            },
            upload.pick,
          );
          result.completed++;
          saved = true;
          upload.quick?.transfer.saved(upload.quick.index);
          if (upload.draftId && !disposed) {
            const actionId = nextPhotoActions.get(upload.draftId);
            if (actionId) {
              nextPhotoActions.delete(upload.draftId);
              trackWorkspaceAction(
                "next_item_photos_saved",
                upload.draftId,
                actionId,
              );
            }
          }
          removeUpload(upload);
          await reload();
          await reloadSelected();
        } catch (error) {
          if (!saved) result.failed++;
          if (upload.quick && !saved) upload.quick.transfer.cancel();
          upload.state = "error";
          upload.error =
            error instanceof Error ? error.message : uiText("Upload failed");
          renderPool();
          renderEditor();
        } finally {
          upload.quick?.transfer.saved(upload.quick.index);
        }
      }
    };
    try {
      await Promise.all([worker(), worker(), worker()]);
    } finally {
      if (!disposed)
        for (const [importId, result] of importResults) {
          void trackMobileEvent(
            "upload_complete",
            {
              operationId: importId,
              phase: "local_import",
              imageCount: result.completed,
              totalCount: result.completed + result.failed,
              failedPhotoCount: result.failed,
              resultStatus: result.failed
                ? result.completed
                  ? "partial"
                  : "failed"
                : "completed",
              target: "draft_workspace",
            },
            options.userId,
          );
        }
      await reloadSelected().catch(() => undefined);
      processing = false;
      renderPool();
      renderEditor();
      renderSelection();
    }
  }
  function activeGenerationMessage() {
    return generationMessage || uiText(DRAFT_GENERATION_PREPARING);
  }
  function renderGenerationMessage() {
    if (disposed) return;
    const draft = selected?.value;
    const message = activeGenerationMessage();
    const editorIsPreparing =
      draft &&
      !draft.title &&
      !draft.description &&
      (queue.active === draft.id || startingGenerationId === draft.id);
    if (editorIsPreparing) label("generate", message);
    const copy = find("[data-draft-queue-copy]");
    const queueMessage = queue.active ? message : "";
    if (copy.textContent !== queueMessage) copy.textContent = queueMessage;
    copy.hidden = !queueMessage;
    const status = find("[data-draft-generation-status]");
    const announcement = paymentCheck
      ? uiText("Checking payment…")
      : queuePanel.hidden
        ? editorIsPreparing
          ? message
          : ""
        : queueMessage;
    if (status.textContent !== announcement) status.textContent = announcement;
  }
  const generationProgress = createDraftGenerationProgress((message) => {
    if (disposed) return;
    const localized = message ? uiText(message) : "";
    if (generationMessage === localized) return;
    generationMessage = localized;
    renderGenerationMessage();
  });
  const creditBlocks = ["free_lifetime_limit", "daily_limit", "monthly_limit"];
  let guestPlan: BatchOffer["selection"];
  function batchCredits(usage: MobileUsage | null) {
    if (
      usage?.canGenerate === false &&
      creditBlocks.includes(usage.blockedReason || "")
    )
      return 0;
    return draftGenerationAllowance(usage);
  }
  async function canStartBatchItem(id: string) {
    if (disposed || queue.paused) return false;
    if (attempts.has(id)) return true;
    const needed = queue.backIds.has(id) ? 2 : 1;
    // At a credit boundary only, wait for the already-running photo jobs and
    // recheck the account. A refunded Back may cover the next item.
    const withBack = queue.completed.filter((item) => queue.backIds.has(item));
    while (withBack.length && batchCredits(batchUsage) < needed) {
      const pending = client.pendingPhotos(withBack);
      if (!pending.length) {
        batchUsage = await options.onUsageChange();
        if (disposed || queue.paused) return false;
        break;
      }
      const wait = new AbortController();
      creditWait = wait;
      await Promise.race([
        ...pending,
        new Promise<void>((resolve) =>
          wait.signal.addEventListener("abort", () => resolve(), {
            once: true,
          }),
        ),
      ]);
      creditWait = undefined;
      if (disposed || queue.paused) return false;
      batchUsage = await options.onUsageChange();
      if (disposed || queue.paused) return false;
    }
    if (batchCredits(batchUsage) >= needed) return true;
    queue.waitingForCredits = true;
    const selection = guestPlan;
    guestPlan = undefined;
    if (
      !options.onGenerationBlocked?.(
        batchUsage,
        batchUsage?.canGenerate ? "credits" : undefined,
        {
          remaining: queue.remaining.length,
          selection,
        },
      )
    )
      options.onGetMoreDrafts?.();
    return false;
  }
  async function generateQueuedDraft(id: string, nextAllowedId?: string) {
    const staged = queuedTransfer?.draftId === id ? queuedTransfer : undefined;
    if (disposed) return;
    const current = await draftAction("detail", { draftId: id });
    if (
      !attempts.has(id) &&
      batchVersions.has(id) &&
      batchVersions.get(id) !== current.version
    ) {
      queue.pause();
      throw new Error(
        uiText("This item changed in another tab. Reload its saved version."),
      );
    }
    if (
      !attempts.has(id) &&
      (current.operation_state === "running" ||
        current.operation_state === "pending")
    ) {
      const recovered = await draftAction("recover", { draftId: id });
      upsert(recovered);
      if (recovered.operation_state !== "succeeded")
        throw Object.assign(
          new Error(
            uiText(
              "This item is still being saved. Check its result before retrying.",
            ),
          ),
          { code: "generation_commit_pending" },
        );
    } else {
      let attempt = attempts.get(id);
      if (!attempt) {
        attempt = {
          operationId: crypto.randomUUID(),
          inputVersion: current.input_version,
          requestedAt,
        };
        attempts.set(id, attempt);
        renderQueue();
      }
      const timing = measureDraftStages();
      let diagnostics = {};
      try {
        await executeDraftAttempt(
          current,
          attempt,
          queue.batchPosition(id),
          settingsAccess,
          (phase) => {
            generationProgress.setPhase(phase);
            if (
              phase === "generating" &&
              nextAllowedId &&
              !attempts.has(nextAllowedId) &&
              !queue.paused &&
              queue.remaining[0] === nextAllowedId
            )
              client.batchPhotoPrefetch.start(nextAllowedId);
          },
          staged,
          timing.mark,
        ).finally(() => {
          diagnostics = timing.finish();
        });
        void trackMobileEvent("generation_success", {
          ...diagnostics,
          target: "draft_workspace",
          operationId: attempt.operationId,
          imageCount: current.photos.length,
          method: generationCount > 1 ? "batch" : "single",
          count: generationCount,
        });
      } catch (error) {
        const recovered = await draftAction("recover", { draftId: id }).catch(
          () => null,
        );
        if (disposed) return;
        if (recovered) {
          upsert(recovered);
          if (selected?.value.id === id && !selected.dirty) {
            selected = makeAutosave(recovered);
            renderEditor();
          }
        }
        const blockedUsage = await options.onUsageChange();
        batchUsage = blockedUsage;
        const blockCode = (error as { code?: string }).code;
        void trackMobileEvent(
          generationOutcome(blockCode, attempt.operationId, recovered),
          {
            target: "draft_workspace",
            operationId: attempt.operationId,
            errorCode: blockCode || "generation_failed",
            ...diagnostics,
            ...(error instanceof MobileUploadError ? error.diagnostics : {}),
            method: generationCount > 1 ? "batch" : "single",
            count: generationCount,
          },
        );
        if (
          queue.batchPosition(id) &&
          creditBlocks.includes(blockCode || "") &&
          recovered?.operation_state === "failed" &&
          recovered.operation_id === attempt.operationId
        ) {
          // A confirmed refusal is safe to retry after checkout. Ambiguous
          // operations must still go through normal result recovery.
          attempts.delete(id);
          batchVersions.set(id, recovered.version);
          queue.waitingForCredits = true;
        }
        if (
          blockCode &&
          [
            "free_lifetime_limit",
            "daily_limit",
            "monthly_limit",
            "account_paused",
            "payment_required",
          ].includes(blockCode)
        )
          options.onGenerationBlocked?.(
            blockedUsage,
            blockCode,
            queue.waitingForCredits
              ? { remaining: queue.remaining.length + 1 }
              : undefined,
          );
        if (
          recovered?.operation_state !== "succeeded" ||
          recovered.operation_id !== attempt.operationId
        ) {
          if (
            !recovered ||
            recovered.operation_state === "running" ||
            recovered.operation_state === "pending"
          )
            throw Object.assign(
              new Error(
                uiText(
                  "This item's outcome is still being checked. Use Check saved result before trying again.",
                ),
              ),
              {
                code: "generation_commit_pending",
                status: (error as { status?: number }).status || 503,
              },
            );
          throw error;
        }
      }
    }
    const generated = await draftAction("detail", { draftId: id });
    if (disposed) return;
    upsert(generated);
    if (selected?.value.id === id && !selected.dirty) {
      selected = makeAutosave(generated);
      renderEditor();
    }
    batchUsage = await options.onUsageChange();
  }
  const queue = new DraftQueue(
    generateQueuedDraft,
    renderQueue,
    canStartBatchItem,
  );
  function updateQueueVisibility() {
    const keepCompletedProgress =
      generationCount > 1 &&
      queue.completed.length > 0 &&
      ((Boolean(selected) && reviewIds.includes(selected!.value.id)) ||
        (bulk && groupIds.some((id) => queue.completed.includes(id))));
    const draft = selected?.value;
    const editorOwnsSingle =
      generationCount === 1 &&
      draft &&
      (draft.id === queue.active || draft.id === startingGenerationId);
    const resultIsSaved = draft && savedCurrentOperation(draft);
    hide(
      "[data-draft-queue]",
      (editorOwnsSingle &&
        ((!draft.title && !draft.description) || resultIsSaved)) ||
        (!queue.active &&
          !queue.remaining.length &&
          !queue.failed.size &&
          !keepCompletedProgress),
    );
  }
  function renderQueue() {
    if (disposed) return;
    if (queue.paused || !queue.running) client.batchPhotoPrefetch.cancel();
    if (!queue.active) generationProgress.clear();
    else if (startingGenerationId === queue.active) startingGenerationId = null;
    queuePanel.dataset.running = String(queue.running);
    if (bulk) find("[data-draft-heading]").textContent = uiText("Your batch");
    try {
      if (queue.running || queue.remaining.length || queue.failed.size)
        queueStorage.write(
          JSON.stringify({
            expires: Date.now() + 30 * 60 * 1000,
            remaining: queue.active
              ? [queue.active, ...queue.remaining]
              : queue.remaining,
            completed: queue.completed,
            failed: [...queue.failed],
            attempts: [...attempts],
            backIds: [...queue.backIds],
            waitingForCredits: queue.waitingForCredits,
            batchVersions: [...batchVersions],
            total: generationCount,
            firstBatchItemId: queue.firstBatchItemId,
            reviewIds: queueReviewIds,
          }),
          queue.running &&
            !queue.waitingForCredits &&
            !queue.failed.size &&
            generationCount > 1 &&
            Boolean(queue.active || queue.remaining.length),
          !queue.running &&
            !queue.waitingForCredits &&
            generationCount > 1 &&
            queue.remaining.length > 0,
        );
      else queueStorage.write(null, false);
    } catch {}
    updateQueueVisibility();
    const photosPending = library.drafts.some(
      (d) =>
        queue.completed.includes(d.id) &&
        d.modelPhotos &&
        !d.modelPhotos.attached &&
        ![
          "skipped",
          "cancelled",
          "failed",
          "attachment_failed",
          "connection_failed",
        ].includes(d.modelPhotos.status),
    );
    // Include drafts finished before checkout without queuing or charging them again.
    const alreadyReady =
      bulk &&
      queueReviewIds.length > 0 &&
      queueReviewIds.every((id) => groupIds.includes(id))
        ? library.drafts.filter(
            (draft) =>
              groupIds.includes(draft.id) &&
              !queueReviewIds.includes(draft.id) &&
              draft.description,
          ).length
        : 0;
    const ready = queue.completed.length + alreadyReady;
    const total = generationCount + alreadyReady;
    const queueTitle =
      photosPending && !queue.running && !queue.remaining.length
        ? photoUI()?.text("Text ready · Model photos pending") ||
          uiText("Text ready · Model photos pending")
        : queue.running
          ? uiFormat("{0} of {1} ready{2}", [
              ready,
              total,
              queue.paused ? ` · ${uiText("Pausing…")}` : "",
            ])
          : queue.remaining.length
            ? uiFormat("Paused · {0} of {1} ready", [ready, total])
            : uiFormat("{0} of {1} ready{2}", [
                ready,
                total,
                queue.failed.size
                  ? uiFormat(" · {0} failed", [queue.failed.size])
                  : "",
              ]);
    statusLabel(
      find("[data-draft-queue-title]"),
      paymentCheck ? uiText("Checking payment…") : queueTitle,
      queue.running || paymentCheck ? "working" : "idle",
    );
    renderGenerationMessage();
    action("pause").hidden = !paymentCheck && (!queue.running || queue.paused);
    action("resume").hidden =
      !!paymentCheck || queue.running || !queue.remaining.length;
    const rows = find("[data-draft-queue-items]");
    rows.hidden = !!paymentCheck;
    rows.replaceChildren();
    const ids = [
      ...new Set([
        ...queue.completed,
        ...(queue.active ? [queue.active] : []),
        ...queue.remaining,
        ...queue.failed.keys(),
      ]),
    ];
    for (const id of ids) {
      const draft = library.drafts.find((d) => d.id === id);
      const row = document.createElement("div");
      row.className = "draft-queue-row";
      const cover = document.createElement("img");
      cover.alt = "";
      cover.className = "draft-queue-cover";
      const url = draft?.photos.find((p) => p.url)?.url;
      if (url) cover.src = url;
      else cover.hidden = true;
      const name = document.createElement("span");
      name.textContent =
        draft?.title || uiFormat("Item {0}", [ids.indexOf(id) + 1]);
      const status = document.createElement("span");
      status.className = "draft-queue-item-status";
      const state = queue.failed.has(id)
        ? "needs-attention"
        : queue.completed.includes(id)
          ? "ready"
          : queue.active === id
            ? "generating"
            : "waiting";
      status.textContent = uiText(
        {
          "needs-attention": "Needs attention",
          ready: "Ready",
          generating: "Preparing item",
          waiting: "Waiting",
        }[state],
      );
      status.prepend(
        icon(
          {
            "needs-attention": "warning",
            ready: "check",
            generating: "loading",
            waiting: "waiting",
          }[state],
        ),
      );
      row.dataset.status = state;
      row.append(cover, name, status);
      if (queue.completed.includes(id) || queue.failed.has(id)) {
        const review = button(
          queue.failed.has(id) ? uiText("Open") : uiText("Review"),
          () => run(() => openDraft(id)),
          "draft-text-button",
        );
        review.setAttribute(
          "aria-label",
          `${review.textContent} ${name.textContent}`,
        );
        row.append(review);
      }
      rows.append(row);
    }
    renderLibrary();
    renderEditor();
    if (bulk) renderGroups();
  }
  try {
    const saved = queueStorage.read();
    if (
      saved &&
      Array.isArray(saved.remaining) &&
      saved.remaining.length <= 20 &&
      saved.remaining.every(validDraftId) &&
      Array.isArray(saved.completed) &&
      saved.completed.length <= 20 &&
      saved.completed.every(validDraftId) &&
      Number.isSafeInteger(saved.total) &&
      saved.total <= 20 &&
      saved.total > 0
    ) {
      queue.remaining = [...new Set<string>(saved.remaining)];
      queue.completed = [...new Set<string>(saved.completed)];
      queue.paused = true;
      if (validDraftId(saved.firstBatchItemId))
        queue.firstBatchItemId = saved.firstBatchItemId;
      else if (saved.total > 1 || saved.firstBatchItemId === null)
        queue.firstBatchItemId = null;
      generationCount = saved.total;
      if (queue.firstBatchItemId !== undefined) {
        if (Array.isArray(saved.backIds))
          queue.backIds = new Set(
            saved.backIds.filter(validDraftId).slice(0, 20),
          );
        if (Array.isArray(saved.batchVersions))
          for (const pair of saved.batchVersions.slice(0, 20))
            if (
              Array.isArray(pair) &&
              validDraftId(pair[0]) &&
              Number.isSafeInteger(pair[1])
            )
              batchVersions.set(pair[0], pair[1]);
        queue.waitingForCredits = saved.waitingForCredits === true;
      }
      if (Array.isArray(saved.attempts))
        for (const [id, attempt] of saved.attempts.slice(0, 20))
          if (
            validDraftId(id) &&
            attempt &&
            validDraftId(attempt.operationId) &&
            Number.isSafeInteger(attempt.inputVersion) &&
            attempt.inputVersion > 0
          )
            attempts.set(id, attempt);
      if (Array.isArray(saved.failed))
        for (const entry of saved.failed.slice(0, 20))
          if (
            Array.isArray(entry) &&
            validDraftId(entry[0]) &&
            typeof entry[1] === "string"
          )
            queue.failed.set(entry[0], entry[1].slice(0, 300));
      queueReviewIds = [
        ...new Set<string>([
          ...(Array.isArray(saved.reviewIds)
            ? saved.reviewIds.filter(validDraftId).slice(0, 20)
            : []),
          ...queue.completed,
          ...queue.remaining,
          ...queue.failed.keys(),
        ]),
      ].slice(0, 20);
      reviewIds = [...queueReviewIds];
      renderQueue();
    }
  } catch {}
  async function startGeneration(
    selection: string[] | BatchScope,
    checkedUsage?: MobileUsage | null,
    transfer?: QuickPhotoTransfer,
    clickedAt = Date.now(),
    stillSelected?: () => boolean,
  ) {
    if (disposed || (stillSelected && !stillSelected())) return;
    if (paymentCheck) return;
    const batch =
      typeof selection === "string" ? renderBatchChoice(selection) : null;
    const ids = typeof selection === "string" ? batch!.ids : selection;
    if (processing)
      throw new Error(
        uiText("Wait for your settings and photos to finish saving."),
      );
    if (bulk)
      validateDraftSettings({
        ...defaultSettings,
        descriptionFooterText: find<HTMLTextAreaElement>(
          '[data-draft-default="descriptionFooterText"]',
        ).value,
      });
    root
      .querySelectorAll<HTMLDetailsElement>("[data-draft-popover][open]")
      .forEach((details) => closePopover(details, false));
    await flush();
    if (disposed || (stillSelected && !stillSelected())) return;
    if (
      queue.remaining.length &&
      !window.confirm(
        uiText(
          "Replace the paused batch with this selection? Its remaining items will stay saved as drafts.",
        ),
      )
    )
      return;
    if (!ids.length)
      throw new Error(uiText("Select at least one item to generate."));
    const usage =
      checkedUsage === undefined ? await options.onUsageChange() : checkedUsage;
    if (
      usage?.canGenerate === false &&
      (!batch || !creditBlocks.includes(usage.blockedReason || "")) &&
      options.onGenerationBlocked?.(usage)
    )
      return;
    const available = batch
      ? batchCredits(usage)
      : draftGenerationAllowance(usage);
    if (!batch && ids.length === 1 && wantsBack(ids[0]) && available < 2) {
      options.onGetMoreDrafts?.();
      return;
    }
    const total = batch?.total ?? ids.length;
    if (
      ids.some((id) => {
        const d = library.drafts.find((item) => item.id === id);
        return Boolean(d?.title || d?.description);
      }) &&
      !window.confirm(
        uiFormat(
          "Replace the current title and description for {0}? This uses {1} generation{2}.",
          [
            ids.length === 1
              ? uiText("this item")
              : uiFormat("{0} items", [ids.length]),
            total,
            total === 1 ? "" : "s",
          ],
        ),
      )
    )
      return;
    if (disposed || (stillSelected && !stillSelected())) return;
    requestedAt = clickedAt;
    generationCount = ids.length;
    void trackMobileEvent("web_generation_run", {
      method: ids.length > 1 ? "batch" : "single",
      count: ids.length,
      target: "draft_workspace",
    });
    reviewIds = [...ids];
    queueReviewIds = [...ids];
    rememberView();
    attempts.clear();
    batchUsage = usage;
    batchVersions.clear();
    if (batch) {
      for (const draft of library.drafts) {
        if (ids.includes(draft.id)) batchVersions.set(draft.id, draft.version);
      }
    }
    chosen.clear();
    tell("");
    queuedTransfer = transfer;
    try {
      const pending = queue.start(ids, batch?.backs);
      renderEditor();
      await pending;
    } finally {
      if (queuedTransfer === transfer) queuedTransfer = undefined;
      renderEditor();
    }
  }
  async function resolveConflict(keep: boolean) {
    if (!selected) return;
    const snapshot = selected;
    const saved = await draftAction("detail", { draftId: snapshot.value.id });
    if (disposed || selected !== snapshot) return;
    const edits = selected.value;
    if (
      keep &&
      (saved.operation_state === "running" ||
        saved.operation_state === "pending")
    )
      throw new Error(
        uiText(
          "Wait for this item's generation to finish before saving your edits.",
        ),
      );
    selected = makeAutosave(saved);
    conflict = false;
    if (keep) {
      selected.edit({
        title: edits.title,
        description: edits.description,
        textVariants: edits.textVariants,
        settings: edits.settings,
        state: edits.state,
      });
      await flush();
    } else {
      try {
        sessionStorage.removeItem(key(saved.id));
      } catch {}
    }
    renderEditor();
    renderLibrary();
    tell("");
  }
  function openSettingsScope(selector: string) {
    root
      .querySelectorAll<HTMLDetailsElement>(".draft-settings[open]")
      .forEach((details) => closePopover(details, false, false));
    const details = find<HTMLDetailsElement>(selector);
    details.hidden = false;
    openPopover(details, false);
    details
      .querySelector<HTMLButtonElement>(
        '.draft-settings-scope [aria-pressed="true"]',
      )
      ?.focus({ preventScroll: true });
  }
  function addNextItem() {
    if (!selected) return;
    const sourceId = selected.value.id;
    const actionId = crypto.randomUUID();
    trackWorkspaceAction("add_next_item", sourceId, actionId);
    if (window.matchMedia("(min-width: 768px)").matches)
      return openNewItem(actionId);

    // Keep the tap's user activation and leave the current draft intact on cancel.
    // Its own photo input may be disabled when the item already has ten photos.
    const picker = find<HTMLInputElement>("[data-next-item-photos]");
    const intent = selectionIntent;
    picker.onchange = () => {
      const files = Array.from(picker.files || []);
      picker.value = "";
      if (
        files.length &&
        !disposed &&
        intent === selectionIntent &&
        selected?.value.id === sourceId
      )
        run(() => openNewItem(actionId, files));
    };
    picker.click();
  }
  async function openNewItem(actionId?: string, files?: File[]) {
    const intent = beginNavigation();
    await flush();
    if (disposed || intent !== selectionIntent) return;
    if (!selected) scrollY = window.scrollY;
    rememberView();
    selected = null;
    newItemSettings = loadDefaults();
    bulk = false;
    composing = true;
    nextItemAction = actionId;
    openedFromGrouping = false;
    conflict = false;
    tell("");
    renderEditor();
    renderPool();
    rememberView(true);
    if (files) return addFiles(files, false);
    find("#draft-editor-title").tabIndex = -1;
    find("#draft-editor-title").focus();
  }
  const handlers: Record<string, () => Promise<unknown> | void> = {
    "settings-item": () => {
      if (selected || batchSettingsItem)
        openSettingsScope("[data-draft-editor-settings]");
    },
    "settings-batch": () => {
      if (bulk) openSettingsScope(".draft-batch-settings");
    },
    "settings-defaults": () =>
      openSettingsScope("[data-draft-global-settings]"),
    "choose-item": () =>
      find<HTMLInputElement>('[data-draft-input="item"]').click(),
    "choose-camera": () =>
      find<HTMLInputElement>('[data-draft-input="camera"]').click(),
    "choose-bulk": () =>
      find<HTMLInputElement>('[data-draft-input="bulk"]').click(),
    "add-bulk-photos": () => handlers["choose-bulk"](),
    "add-next": addNextItem,
    new: () => openNewItem(),
    selection: () => {
      selectionMode = !selectionMode;
      if (!selectionMode) chosen.clear();
      renderLibrary();
    },
    bulk: async () => {
      const intent = beginNavigation();
      await flush();
      if (disposed || intent !== selectionIntent) return;
      if (!selected) scrollY = window.scrollY;
      rememberView();
      selected = null;
      composing = false;
      openedFromGrouping = false;
      renderEditor();
      if (tab !== "draft") {
        tab = "draft";
        await reload();
        if (disposed || intent !== selectionIntent) return;
      }
      bulk = true;
      renderPool();
      rememberView(true);
      root.scrollIntoView({
        block: "start",
        behavior: matchMedia("(prefers-reduced-motion: reduce)").matches
          ? "auto"
          : "smooth",
      });
    },
    "close-import": () => {
      beginNavigation();
      bulk = false;
      renderLibrary();
      renderPool();
      rememberView();
      action("bulk").focus();
    },
    reload: async () => {
      await reload();
      tell("");
    },
    more: () => reload(true),
    group: async () => {
      validateDraftSettings({
        ...defaultSettings,
        descriptionFooterText: find<HTMLTextAreaElement>(
          '[data-draft-default="descriptionFooterText"]',
        ).value,
      });
      await flush();
      importing = true;
      renderPool();
      try {
        const created = await draftAction("create", {
          id: crypto.randomUUID(),
          settings: defaultSettings,
          photoIds: [...chosenPhotos],
        });
        groupIds.push(created.id);
        rememberGroups();
        chosenPhotos.clear();
        await reload();
      } finally {
        importing = false;
        renderPool();
      }
    },
    individual: async () => {
      validateDraftSettings({
        ...defaultSettings,
        descriptionFooterText: find<HTMLTextAreaElement>(
          '[data-draft-default="descriptionFooterText"]',
        ).value,
      });
      if (
        !window.confirm(
          uiFormat("Create {0} separate items, one photo per item?", [
            chosenPhotos.size,
          ]),
        )
      )
        return;
      await flush();
      importing = true;
      renderPool();
      try {
        for (const id of [...chosenPhotos]) {
          const created = await draftAction("create", {
            id: crypto.randomUUID(),
            settings: defaultSettings,
            photoIds: [id],
          });
          groupIds.push(created.id);
          rememberGroups();
          chosenPhotos.delete(id);
        }
      } finally {
        importing = false;
        await reload();
        renderPool();
      }
    },
    back: async () => {
      const intent = beginNavigation();
      await flush();
      if (disposed || intent !== selectionIntent) return;
      selected = null;
      composing = false;
      bulk = openedFromGrouping;
      openedFromGrouping = false;
      tell("");
      renderEditor();
      renderLibrary();
      renderPool();
      rememberView();
      window.scrollTo({ top: scrollY });
    },
    previous: () => navigate(-1),
    next: () => navigate(1),
    save: () =>
      selected && selected.value.state !== selected.savedState
        ? handlers.done()
        : flush(),
    "load-saved": () => resolveConflict(false),
    "keep-edits": () => resolveConflict(true),
    restore: async () => {
      if (!selected) return;
      const saved = recovery(selected.value);
      if (!saved) return;
      const baseVersion =
        Number.isSafeInteger(saved.baseVersion) && saved.baseVersion > 0
          ? saved.baseVersion
          : 0;
      selected.restore(
        {
          title: saved.title,
          description: saved.description,
          ...(saved.textVariants ? { textVariants: saved.textVariants } : {}),
          settings: saved.settings,
          state: saved.state,
        },
        baseVersion,
      );
      find("[data-draft-save-status]").textContent = uiText("Unsaved edits");
      find("[data-draft-save-status]").dataset.status = "pending";
      remember();
      renderEditor();
      hide("[data-draft-recovery]", true);
      if (baseVersion !== selected.value.version) {
        conflict = true;
        hide("[data-draft-conflict]", false);
        return;
      }
      await flush();
    },
    "discard-recovery": () => {
      if (selected)
        try {
          sessionStorage.removeItem(key(selected.value.id));
        } catch {}
      hide("[data-draft-recovery]", true);
    },
    "select-ready": () => {
      selectionMode = true;
      chosen.clear();
      for (const d of library.drafts.filter(
        (d) =>
          d.photos.length &&
          d.photos.every((p) => p.status === "ready") &&
          !busy(d),
      ))
        chosen.add(d.id);
      renderLibrary();
    },
    "generate-selected": () => startGeneration("selected"),
    "delete-selected": async () => {
      const items = library.drafts.filter((d) => chosen.has(d.id));
      if (
        !items.length ||
        !(await confirmDelete(
          uiFormat(
            "Delete {0} item{1} and their {2} photos? This cannot be undone.",
            [
              items.length,
              items.length === 1 ? "" : "s",
              items.reduce((count, d) => count + d.photos.length, 0),
            ],
          ),
        ))
      )
        return;
      try {
        for (const draft of items) {
          await draftAction("delete", {
            draftId: draft.id,
            expectedVersion: draft.version,
          });
          forgetDeletedDraft(draft.id);
          try {
            sessionStorage.removeItem(key(draft.id));
          } catch {}
        }
      } finally {
        rememberGroups();
        await reload();
        renderPool();
      }
    },
    generate: async () => {
      if (!selected || startingGenerationId || queue.running) return;
      const draftId = selected.value.id;
      const clickedAt = Date.now();
      const intent = selectionIntent;
      const stillSelected = () =>
        !disposed &&
        intent === selectionIntent &&
        selected?.value.id === draftId;
      const pending = uploads.filter(
        (photo) => photo.draftId === draftId && photo.state !== "error",
      );
      const transfer =
        !queue.remaining.length &&
        quickTransfer?.draftId === draftId &&
        !quickTransfer.cancelled
          ? quickTransfer
          : undefined;
      startingGenerationId = draftId;
      renderEditor();
      try {
        const usage = options.onUsageChange();
        void usage.catch(() => undefined);
        while (uploadRun) await uploadRun;
        if (
          !stillSelected() ||
          pending.some((photo) => photo.state === "error")
        )
          return;
        await startGeneration(
          [draftId],
          await usage,
          transfer,
          clickedAt,
          stillSelected,
        );
      } finally {
        if (transfer === quickTransfer) cancelQuickImport();
        if (startingGenerationId === draftId) startingGenerationId = null;
        renderEditor();
      }
    },
    regenerate: () =>
      selected ? startGeneration([selected.value.id]) : undefined,
    "save-defaults": async () => {
      const settings = normalizeDraftSettings(
        batchSettingsItem?.value.settings ||
          selected?.value.settings ||
          newItemSettings,
      );
      validateDraftSettings(settings);
      persistDefaults(settings);
      const status = find("[data-draft-default-save-status]");
      status.hidden = false;
      status.textContent = uiText(
        "Saved for new items on this device. Existing items keep their settings.",
      );
    },
    "retry-item-settings": () => flush(),
    "save-global-defaults": async () => {
      const status = find("[data-draft-global-save-status]");
      status.hidden = false;
      try {
        persistDefaults(normalizeDraftSettings(globalSettings));
        status.classList.remove("draft-settings-error");
        status.textContent = uiText("Defaults saved");
        label("save-global-defaults", uiText("Defaults saved"));
      } catch {
        status.classList.add("draft-settings-error");
        status.textContent = uiText("Could not save defaults. Try again.");
      }
    },
    "generate-groups": () => startGeneration("groups"),
    pause: () => {
      if (paymentCheck) {
        paymentCheck.abort();
        paymentCheck = undefined;
        queue.waitingForCredits = false;
        void options.onUsageChange();
      }
      queue.pause();
      creditWait?.abort();
    },
    resume: async () => {
      if (paymentCheck) return;
      await flush();
      const usage = await options.onUsageChange();
      const batch = queue.firstBatchItemId !== undefined;
      if (
        usage?.canGenerate === false &&
        (!batch || !creditBlocks.includes(usage.blockedReason || "")) &&
        options.onGenerationBlocked?.(usage)
      )
        return;
      if (batch) batchCredits(usage);
      else draftGenerationAllowance(usage);
      batchUsage = usage;
      tell("");
      await queue.resume();
    },
    check: async () => {
      await flush();
      if (!selected) return;
      const d = await draftAction("recover", { draftId: selected.value.id });
      selected = makeAutosave(d);
      upsert(d);
      if (savedCurrentOperation(d)) queue.acceptSavedResult(d.id);
      else if (d.operation_state === "failed") queue.failed.delete(d.id);
      renderEditor();
      renderLibrary();
      if (d.operation_state === "failed")
        tell(
          uiText(
            "No saved result is available for that attempt. Check your usage before generating again.",
          ),
        );
      await options.onUsageChange();
    },
    done: async () => {
      if (!selected || busy(selected.value)) return;
      if (outputFailed(selected.value)) {
        if (!action("generate").disabled)
          await startGeneration([selected.value.id]);
        return;
      }
      const intent = beginNavigation();
      const snapshot = selected;
      const target = selected.savedState === "done" ? "draft" : "done";
      const order = reviewOrder();
      const candidates =
        target === "done"
          ? order.slice(order.indexOf(selected.value.id) + 1)
          : [];
      selected.edit({ state: target });
      remember();
      await flush();
      if (!disposed && target === "done" && snapshot.savedState === "done")
        trackWorkspaceAction("mark_as_listed", snapshot.value.id);
      if (disposed || intent !== selectionIntent || selected !== snapshot)
        return;
      if (target === "done")
        reviewIds = reviewIds.filter((id) => id !== snapshot.value.id);
      selected = null;
      await reload();
      if (disposed || intent !== selectionIntent) return;
      renderEditor();
      for (const id of candidates) {
        let draft = library.drafts.find((d) => d.id === id);
        if (!draft) {
          try {
            draft = await draftAction("detail", { draftId: id });
          } catch (error) {
            if ((error as { status?: number }).status !== 404) throw error;
          }
        }
        if (disposed || intent !== selectionIntent) return;
        if (
          draft?.state === "draft" &&
          (draft.title || draft.description) &&
          !busy(draft) &&
          !outputFailed(draft)
        ) {
          await openDraft(id, true, false, intent);
          return;
        }
      }
      openedFromGrouping = false;
      renderPool();
      rememberView();
      window.scrollTo({ top: scrollY });
    },
    delete: async () => {
      if (!selected) return;
      if (
        !(await confirmDelete(
          uiFormat("Delete “{0}” and its {1} photos? This cannot be undone.", [
            selected.value.title || uiText("Untitled item"),
            selected.value.photos.length,
          ]),
        ))
      )
        return;
      await flush();
      const d = selected!.value;
      await draftAction("delete", {
        draftId: d.id,
        expectedVersion: d.version,
      });
      try {
        sessionStorage.removeItem(key(d.id));
      } catch {}
      selected = null;
      forgetDeletedDraft(d.id);
      await reload();
      renderEditor();
      rememberView();
    },
    "variant-title": () => switchTextVariant("title"),
    "variant-description": () => switchTextVariant("description"),
    "copy-title": () => copy("title"),
    "copy-description": () => copy("description"),
  };
  function switchTextVariant(field: DraftTextField) {
    if (!selected || conflict) return;
    const draft = selected.value;
    const variant = draft.textVariants?.[field];
    if (!variant || (busy(draft) && !reviewingSavedSingle(draft))) return;
    selected.edit({
      [field]: variant.text,
      textVariants: {
        ...draft.textVariants,
        [field]: {
          ...variant,
          text: draft[field],
          switched: !variant.switched,
        },
      },
    });
    renderEditor();
    scheduleSave();
    void trackMobileEvent(
      "web_draft_text_variant",
      {
        field,
        ...(draft.operation_state === "succeeded" && {
          operationId: draft.operation_id,
        }),
        method: variant.switched
          ? "undo"
          : variant.longer
            ? "longer"
            : "shorter",
      },
      options.userId,
    );
  }
  function reviewOrder() {
    const ids = library.drafts.map((d) => d.id);
    return selected && reviewIds.includes(selected.value.id) ? reviewIds : ids;
  }
  function reviewTarget(delta: number): string | undefined {
    if (!selected) return;
    const order = reviewOrder();
    const index = order.indexOf(selected.value.id);
    if (index < 0) return;
    const batchReview =
      generationCount > 1 && reviewIds.includes(selected.value.id);
    const candidates =
      delta > 0 ? order.slice(index + 1) : order.slice(0, index).reverse();
    return candidates.find((id) => {
      const draft = library.drafts.find((item) => item.id === id);
      return (
        draft &&
        (!batchReview || Boolean(draft.title || draft.description)) &&
        !busy(draft) &&
        !outputFailed(draft)
      );
    });
  }
  async function navigate(delta: number) {
    if (!selected) return;
    const next = reviewTarget(delta);
    if (next) await openDraft(next, true, false);
  }
  async function copy(field: "title" | "description") {
    if (
      !selected ||
      (generating(selected.value) && !reviewingSavedSingle(selected.value)) ||
      queue.remaining.includes(selected.value.id)
    )
      return;
    const el = find<HTMLInputElement | HTMLTextAreaElement>(
      `[data-draft-field="${field}"]`,
    );
    const draft = selected.value;
    const copied = el.value;
    if (await copyListingField(field, copied)) {
      void client.trackCopy(draft, field, copied);
      label(`copy-${field}`, uiText("Copied"));
      action(`copy-${field}`).querySelector("svg")!.replaceWith(icon("check"));
      find("[data-draft-copy-status]").textContent = uiFormat("{0} copied.", [
        field === "title" ? uiText("Title") : uiText("Description"),
      ]);
      if (!disposed && !outputFailed(draft) && selected?.value.id === draft.id)
        root.dispatchEvent(
          new CustomEvent("mobile-copy-complete", { bubbles: true }),
        );
      setTimeout(() => {
        if (!disposed) {
          label(
            `copy-${field}`,
            selected && outputFailed(selected.value)
              ? uiText("Copy previous")
              : uiText("Copy"),
          );
          action(`copy-${field}`)
            .querySelector("svg")!
            .replaceWith(icon("copy"));
        }
      }, 1800);
    } else {
      if (selected) {
        renderEditor();
      }
      el.focus();
      el.select();
      tell(
        uiFormat(
          "Copy was blocked. The {0} is selected. Use your browser or keyboard to copy it.",
          [field === "title" ? uiText("Title") : uiText("Description")],
        ),
        true,
      );
    }
  }
  bind(root, "click", (event) => {
    const target = event.target as HTMLElement;
    const summary = target.closest("summary");
    const owner = summary?.parentElement;
    if (owner?.classList.contains("draft-photo-source")) {
      if (summary?.getAttribute("aria-disabled") === "true") {
        event.preventDefault();
        return;
      }
      if (
        nativePhotoPicker ||
        window.matchMedia("(min-width: 768px)").matches
      ) {
        event.preventDefault();
        handlers["choose-item"]();
        return;
      }
    }
    if (
      owner instanceof HTMLDetailsElement &&
      owner.hasAttribute("data-draft-popover")
    ) {
      event.preventDefault();
      if (owner.open) closePopover(owner);
      else openPopover(owner);
      return;
    }
    if (target.closest("[data-draft-close]")) {
      const details = target.closest<HTMLDetailsElement>("details");
      if (details) closePopover(details);
      return;
    }
    const el = (event.target as HTMLElement).closest<HTMLButtonElement>(
      "[data-draft-action]",
    );
    const name = el?.dataset.draftAction;
    if (!el || el.disabled || !name || activeActions.has(name)) return;
    if (name.startsWith("settings-")) event.stopPropagation();
    if (
      name.startsWith("settings-") &&
      el.getAttribute("aria-pressed") === "true"
    )
      return;
    if (
      el.closest(".draft-mode") &&
      ((name === "new" && !bulk) || (name === "bulk" && bulk))
    )
      return;
    const handler = handlers[name];
    const addMenu = el.closest<HTMLDetailsElement>(".draft-add-menu");
    if (addMenu) closePopover(addMenu, false);
    if (handler)
      run(async () => {
        activeActions.add(name);
        el.disabled = true;
        try {
          await handler();
        } finally {
          activeActions.delete(name);
          if (!disposed) {
            el.disabled = false;
            renderSelection();
          }
        }
      });
  });
  bind(root, "change", (event) => {
    const el = event.target as
      | HTMLInputElement
      | HTMLSelectElement
      | HTMLTextAreaElement;
    if (el.matches("[data-draft-tab]")) return;
    if (el.hasAttribute("data-draft-global")) {
      globalSettings = {
        ...globalSettings,
        [el.getAttribute("data-draft-global")!]: settingInputValue(el),
      };
      hide("[data-draft-global-save-status]", true);
      label("save-global-defaults", uiText("Save defaults"));
      renderGlobalSettings();
      return;
    }
    if (el instanceof HTMLInputElement && el.dataset.draftInput) {
      const files = Array.from(el.files || []);
      el.value = "";
      run(() => addFiles(files, el.dataset.draftInput === "bulk"));
    }
    if (
      el.dataset.draftField &&
      !["title", "description"].includes(el.dataset.draftField)
    ) {
      const name = el.dataset.draftField;
      if (el instanceof HTMLInputElement && el.type === "radio" && !el.checked)
        return;
      const settings = {
        ...DEFAULT_DRAFT_SETTINGS,
        ...(batchSettingsItem?.value.settings ||
          selected?.value.settings ||
          newItemSettings),
        [name]: settingInputValue(el),
      };
      if (batchSettingsItem) batchSettingsItem.edit({ settings });
      else if (selected) selected.edit({ settings });
      else newItemSettings = settings;
      hide("[data-draft-default-save-status]", true);
      renderEditor();
      if (selected || batchSettingsItem) scheduleSave();
    }
    if (el.dataset.draftDefault) {
      const name = el.dataset.draftDefault;
      if (el instanceof HTMLInputElement && el.type === "radio" && !el.checked)
        return;
      const settings = { ...defaultSettings, [name]: settingInputValue(el) };
      run(() => changeBatchSettings(settings));
    }
  });
  bind(root, "input", (event) => {
    const el = event.target as HTMLInputElement;
    if (el.getAttribute("data-draft-global") === "descriptionFooterText") {
      globalSettings = { ...globalSettings, descriptionFooterText: el.value };
      hide("[data-draft-global-save-status]", true);
      label("save-global-defaults", uiText("Save defaults"));
      renderGlobalSettings();
      return;
    }
    if (el.dataset.draftField === "descriptionFooterText") {
      const settings = {
        ...DEFAULT_DRAFT_SETTINGS,
        ...(batchSettingsItem?.value.settings ||
          selected?.value.settings ||
          newItemSettings),
        descriptionFooterText: el.value,
      };
      if (batchSettingsItem) batchSettingsItem.edit({ settings });
      else if (selected) selected.edit({ settings });
      else newItemSettings = settings;
      renderEditor();
      if (selected || batchSettingsItem) scheduleSave();
      return;
    }
    if (el.dataset.draftDefault === "descriptionFooterText") {
      syncSettingsControls(
        root,
        "default",
        { ...defaultSettings, descriptionFooterText: el.value },
        false,
        settingsAccess,
      );
      return;
    }
    if (
      selected &&
      ["title", "description"].includes(el.dataset.draftField || "")
    ) {
      selected.edit({ [el.dataset.draftField!]: el.value });
      const hasText = Boolean(
        selected.value.title || selected.value.description,
      );
      hide(
        "[data-draft-editor-footer]",
        !hasText && selected.value.state !== "done",
      );
      if (el instanceof HTMLTextAreaElement) {
        resizeDescription();
      }
      scheduleSave();
      action(`copy-${el.dataset.draftField}`).disabled = !el.value;
    }
  });
  function scheduleSave() {
    if (!batchSettingsItem) remember();
    find("[data-draft-save-status]").textContent = uiText("Unsaved edits");
    find("[data-draft-save-status]").dataset.status = "pending";
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => run(() => flush()), 650);
  }
  bind(root, "focusout", (event) => {
    if (
      (event.target as HTMLElement).matches("[data-draft-field]") &&
      (selected?.dirty || batchSettingsItem?.dirty)
    )
      run(() => flush());
  });
  const showLibrary = async (nextTab: "draft" | "done") => {
    const intent = beginNavigation();
    await flush();
    if (disposed || intent !== selectionIntent) return;
    tab = nextTab;
    libraryPages = 1;
    chosen.clear();
    selectionMode = false;
    selected = null;
    composing = false;
    bulk = false;
    openedFromGrouping = false;
    await reload();
    if (disposed || intent !== selectionIntent) return;
    renderEditor();
    rememberView();
  };
  root
    .querySelectorAll<HTMLButtonElement>("[data-draft-tab]")
    .forEach((el) =>
      bind(el, "click", () =>
        run(() => showLibrary(el.dataset.draftTab as "draft" | "done")),
      ),
    );
  const brandLink = root
    .closest('[data-mobile-web="workspace"]')
    ?.querySelector<HTMLAnchorElement>(".mobile-workspace-brand");
  if (brandLink)
    bind(brandLink, "click", (event) => {
      const click = event as MouseEvent;
      if (
        click.button !== 0 ||
        click.ctrlKey ||
        click.metaKey ||
        click.shiftKey ||
        click.altKey
      )
        return;
      click.preventDefault();
      run(async () => {
        await showLibrary("draft");
        if (!disposed) window.scrollTo({ top: 0 });
      });
    });
  bind(root, "dragover", (event) => {
    if ((event as DragEvent).dataTransfer?.types.includes("Files")) {
      event.preventDefault();
      root.classList.add("is-dragging");
    }
  });
  bind(root, "dragleave", (event) => {
    if (!root.contains((event as DragEvent).relatedTarget as Node))
      root.classList.remove("is-dragging");
  });
  bind(root, "drop", (event) => {
    event.preventDefault();
    root.classList.remove("is-dragging");
    const files = Array.from((event as DragEvent).dataTransfer?.files || []);
    run(() => addFiles(files, bulk || (!selected && !composing)));
  });
  const pendingEdits = () =>
    Boolean(
      selected?.dirty ||
      batchSettingsItem?.dirty ||
      processing ||
      queue.running,
    );
  const hasUnsaved = () => pendingEdits() || !!queue.remaining.length;
  bind(window, "beforeunload", (event) => {
    if (
      pendingEdits() ||
      (queue.remaining.length && !queue.waitingForCredits)
    ) {
      remember();
      event.preventDefault();
      (event as BeforeUnloadEvent).returnValue = "";
    }
  });
  bind(document, "visibilitychange", () => {
    if (document.hidden) {
      const id = selected?.value.id;
      if (selected?.dirty)
        run(async () => {
          await flush();
          if (id) client.flushDraftEdits(id);
        });
      else if (id) client.flushDraftEdits(id);
    } else renderEditor();
  });
  bind(document, "keydown", (event) => {
    if ((event as KeyboardEvent).key !== "Escape") return;
    root
      .querySelectorAll<HTMLDetailsElement>("[data-draft-popover][open]")
      .forEach((el) => {
        closePopover(el);
      });
  });
  bind(document, "click", (event) => {
    if ((event.target as HTMLElement).closest("[data-draft-global-trigger]"))
      return;
    root
      .querySelectorAll<HTMLDetailsElement>("[data-draft-popover][open]")
      .forEach((el) => {
        // A subview can remove its clicked button while returning to settings.
        // The original event path still identifies that as an inside click.
        if (!event.composedPath().includes(el)) closePopover(el);
      });
  });
  async function restoreView(state: unknown) {
    const intent = beginNavigation();
    const value = state as {
      owner?: string;
      draftId?: string;
      composing?: boolean;
      nextItemAction?: string;
      bulk?: boolean;
      tab?: string;
      scrollY?: number;
      reviewIds?: string[];
      openedFromGrouping?: boolean;
      libraryPages?: number;
    } | null;
    if (value?.owner !== options.userId) {
      rememberView();
      return;
    }
    restoringHistory = true;
    try {
      await flush();
      if (disposed || intent !== selectionIntent) return;
      selected = null;
      composing = value.composing === true;
      nextItemAction =
        composing && validDraftId(value.nextItemAction)
          ? value.nextItemAction
          : undefined;
      bulk = value.bulk === true;
      tab = value.tab === "done" ? "done" : "draft";
      libraryPages =
        Number.isSafeInteger(value.libraryPages) && value.libraryPages! > 0
          ? value.libraryPages!
          : 1;
      scrollY = typeof value.scrollY === "number" ? value.scrollY : 0;
      reviewIds = Array.isArray(value.reviewIds)
        ? value.reviewIds.filter(validDraftId).slice(0, 20)
        : [];
      openedFromGrouping = value.openedFromGrouping === true;
      await reload();
      if (disposed || intent !== selectionIntent) return;
      if (value.draftId && validDraftId(value.draftId)) {
        try {
          await openDraft(value.draftId, false, false, intent);
        } catch (error) {
          if ((error as { status?: number }).status !== 404) throw error;
          selected = null;
          composing = false;
          openedFromGrouping = false;
        }
      }
      if (disposed || intent !== selectionIntent) return;
      renderEditor();
      renderPool();
      if (!selected && !composing && !bulk) window.scrollTo({ top: scrollY });
    } finally {
      if (intent === selectionIntent) {
        restoringHistory = false;
        rememberView();
      }
    }
  }
  bind(window, "popstate", () =>
    run(() => restoreView(history.state?.draftWorkspace)),
  );
  renderEditor();
  renderLibrary();
  renderPool();
  renderDefaults();
  renderGlobalSettings();
  const initialView = history.state?.draftWorkspace;
  // Restore the requested screen before exposing it, rather than flashing the library.
  root.hidden = initialView?.owner === options.userId;
  async function initializeWorkspace() {
    try {
      const firstItem = options.importFirstItem
        ? await options
            .importFirstItem(loadDefaults())
            .catch((error: unknown) => {
              tell(
                error instanceof Error
                  ? error.message
                  : uiText("Could not open this item."),
                true,
              );
              return null;
            })
        : null;
      if (disposed) return;
      if (firstItem?.batch) {
        const batch = firstItem.batch;
        const usage = batch.continue ? await options.onUsageChange() : null;
        if (disposed) return;
        if (queue.remaining.length || queue.failed.size || queue.running) {
          // Leave an earlier queue in place. The incoming items are in the library.
          await reload();
          await openDraft(firstItem.draftId);
        } else {
          groupIds = batch.ids;
          rememberGroups();
          await restoreView({ owner: options.userId, bulk: true });
          if (disposed) return;
          root.hidden = false;
          const pending = batchItems("groups");
          // A paid return for this exact device and item can continue the
          // untouched remainder. Mere sign-in never spends existing credits.
          if (
            batch.continue &&
            batch.completedFirst &&
            bulk &&
            !selected &&
            (usage?.canGenerate === false ||
              (batch.paidHere &&
                usage?.canGenerate === true &&
                (Number(usage.remaining?.packCredits) > 0 ||
                  usage.plan?.isPaid === true))) &&
            pending.length === batch.ids.length - 1 &&
            pending.every(
              (draft, index) =>
                draft.id === batch.ids[index + 1] &&
                draft.version === 1 &&
                !draft.title,
            )
          ) {
            guestPlan = batch.selection;
            try {
              await startGeneration("groups", usage);
            } finally {
              guestPlan = undefined;
            }
          }
        }
      } else if (firstItem) {
        await reload();
        await openDraft(firstItem.draftId);
        if (
          firstItem.nextItem &&
          !disposed &&
          selected?.value.id === firstItem.draftId
        ) {
          const actionId = crypto.randomUUID();
          trackWorkspaceAction("add_next_item", firstItem.draftId, actionId);
          await openNewItem(actionId);
        }
        if (
          firstItem.setupModel &&
          !disposed &&
          selected?.value.id === firstItem.draftId
        ) {
          root.hidden = false;
          await options.onModelSetup?.();
        } else if (
          firstItem.autoGenerate &&
          selected?.value.id === firstItem.draftId &&
          !disposed
        ) {
          root.hidden = false;
          await handlers.generate();
        }
      } else if (initialView?.owner === options.userId)
        await restoreView(initialView);
      else {
        await reload();
        if (
          options.startWithNewItem &&
          !library.drafts.length &&
          !library.imports.length &&
          !disposed
        )
          await handlers.new();
        rememberView();
      }
      if (window.opener && location.hash === "#import-chatgpt-item") {
        const { listenForChatItem } = await import("./chatItemImport.js");
        if (!disposed)
          listeners.push(
            listenForChatItem(
              options.userId,
              async () => {
                const usage = await options.onUsageChange();
                if (!usage)
                  throw new Error(
                    uiText("Sign in to AutoLister to open this draft."),
                  );
                return permittedDraftSettings(loadDefaults(), settingsAccess);
              },
              async (id) => {
                await reload();
                await openDraft(id);
              },
              (message) => {
                run(async () => {
                  throw new Error(message);
                });
              },
            ),
          );
      }
    } finally {
      if (!disposed) {
        root.hidden = false;
        schedulePhotoViewport();
        initialMotionFrame = requestAnimationFrame(() => {
          initializing = false;
        });
      }
    }
  }
  async function restoreInterruptedBatch() {
    if (disposed || queue.running || paymentCheck || queue.waitingForCredits)
      return;
    const id = [queue.remaining[0], ...queue.failed.keys()].find(
      (item) => item && attempts.has(item),
    );
    const expected =
      id && queue.firstBatchItemId !== undefined
        ? { id, operationId: attempts.get(id)!.operationId }
        : undefined;
    if (generationCount && !expected) return;
    const draft = await client.restoreBatchResult(expected);
    if (!draft || disposed || queue.running || paymentCheck) return;
    upsert(draft);
    if (selected?.value.id === draft.id && !selected.dirty)
      selected = makeAutosave(draft);
    if (savedCurrentOperation(draft)) queue.acceptSavedResult(draft.id);
    else renderQueue();
  }
  const initialized = initializeWorkspace();
  void initialized.then(restoreInterruptedBatch).catch(() => {
    // Keep manual result checking available if the read failed.
  });
  run(() => initialized);
  return {
    get checkingPayment() {
      return !!paymentCheck;
    },
    beginPaymentCheck() {
      const next = queue.remaining[0];
      if (!next || !queue.waitingForCredits || queue.running) return;
      paymentCheck = new AbortController();
      renderQueue();
      return {
        credits: queue.backIds.has(next) ? 2 : 1,
        signal: paymentCheck.signal,
      };
    },
    checkoutReturned(usage: MobileUsage | null) {
      run(async () => {
        const check = paymentCheck;
        try {
          await initialized;
          if (
            disposed ||
            !queue.waitingForCredits ||
            !check ||
            check.signal.aborted ||
            pendingEdits() ||
            !queue.remaining.length
          )
            return;
          if (
            usage?.canGenerate !== true ||
            !draftBatchPlan(
              queue.remaining,
              queue.backIds,
              draftGenerationAllowance(usage),
            ).count
          ) {
            tell(uiText("Check your balance before paying again."));
            return;
          }
          // A checkout URL alone is never permission to regenerate an edited
          // draft or an item already finished in a different tab.
          for (const id of queue.remaining) {
            const current = await draftAction("detail", { draftId: id });
            if (
              disposed ||
              check.signal.aborted ||
              batchVersions.get(id) !== current.version ||
              current.state !== "draft" ||
              attempts.has(id)
            )
              return;
          }
          if (pendingEdits()) return;
        } finally {
          if (!disposed && !check?.signal.aborted && queue.waitingForCredits) {
            paymentCheck = undefined;
            queue.waitingForCredits = false;
            renderQueue();
          }
        }
        batchUsage = usage;
        requestedAt = Date.now();
        await queue.resume();
      });
    },
    closeOverlays() {
      root
        .querySelectorAll<HTMLDetailsElement>("[data-draft-popover][open]")
        .forEach((details) => closePopover(details, false));
    },
    updateUsage(usage: MobileUsage) {
      usageMeter.updateUsage(usage);
      const tier = usage.plan?.tier || "free";
      const active =
        !usage.plan?.status ||
        ["active", "trialing"].includes(usage.plan.status);
      settingsAccess = {
        tone: active && ["pro", "business"].includes(tier),
        extras: !active || tier !== "basic",
      };
      const value = usage.remaining?.generations;
      allowance =
        typeof value === "number" && Number.isFinite(value) ? value : null;
      find("[data-draft-allowance]").textContent =
        allowance === null
          ? ""
          : uiFormat("{0} generation{1} left", [
              allowance,
              allowance === 1 ? "" : "s",
            ]);
      generationAvailable = usage.canGenerate !== false && (allowance ?? 0) > 0;
      renderSelection();
      if (bulk) renderGroups();
      renderEditor();
      renderDefaults();
      renderGlobalSettings();
    },
    hasUnsaved,
    async flush() {
      await flush();
      if (selected) client.flushDraftEdits(selected.value.id);
    },
    dispose(clearRecovery = false) {
      paymentCheck?.abort();
      usageMeter.dispose();
      remember();
      photoEditor?.close();
      const dialog = find<HTMLDialogElement>("[data-draft-delete-dialog]");
      if (dialog.open) dialog.close("cancel");
      disposed = true;
      generationProgress.clear();
      find("[data-draft-generation-status]").textContent = "";
      cancelAnimationFrame(editExposureFrame);
      cancelQuickImport();
      client.dispose();
      creditWait?.abort();
      queue.pause();
      clearTimeout(saveTimer);
      listeners.forEach((remove) => remove());
      poolThumbnails.clear();
      uploads.forEach((p) => {
        if (p.preview) URL.revokeObjectURL(p.preview);
      });
      root.hidden = true;
      find("#draft-editor-title").textContent = uiText("New draft");
      find<HTMLImageElement>("[data-draft-editor-cover]").removeAttribute(
        "src",
      );
      find("[data-draft-operation-status]").textContent = "";
      for (const name of ["title", "description"])
        find<HTMLInputElement>(`[data-draft-field="${name}"]`).value = "";
      for (const selector of [
        "[data-draft-items]",
        "[data-draft-pool]",
        "[data-draft-item-photos]",
        "[data-draft-photo-notice]",
        "[data-draft-created-groups]",
      ])
        find(selector).replaceChildren();
      if (clearRecovery)
        try {
          queueStorage.clear();
          sessionStorage.removeItem(groupsKey);
          sessionStorage.removeItem(batchSettingsKey);
          for (let i = sessionStorage.length - 1; i >= 0; i--) {
            const name = sessionStorage.key(i);
            if (name?.startsWith(`autolister:draft:${options.userId}:`))
              sessionStorage.removeItem(name);
          }
        } catch {}
    },
  };
}
