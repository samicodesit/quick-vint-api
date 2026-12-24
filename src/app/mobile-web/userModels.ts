import { getBillingCopy } from "../../utils/billingDisplay";
import { clearGuestModel, pendingModelLink } from "./guestModelApi";
import { getUiLocale, uiText } from "./ui";
import { fetchMobileJson } from "./api";
import { getBrowserSession } from "./auth";
import { trackMobileEvent, trackModelButtonViewed } from "./analytics";
import { type ModelChoice } from "./userModelState";
declare global {
  interface Window {
    AutoListerModelUI?: {
      mount(container: HTMLElement, options: any): () => void;
      mirrorIcon: string;
      examples(): string;
      invitation(): string;
      t(key: string): string;
      locale(): string;
      entry(button: HTMLElement, state: any, attention: boolean): void;
      validPreferences(p: unknown): boolean;
    };
  }
}
export function mountUserModels(
  root: HTMLElement,
  getOwner: () => string | undefined,
  canSetup: (interactive: boolean) => Promise<boolean> = async () => true,
) {
  let activeCleanup: (() => void) | undefined,
    stopped = false,
    checking = false,
    loadedOwner: string | undefined;
  const interacted = new Set<string>();
  const exposed = new Set<string>();
  // Unsubmitted choices live only in this workspace session, never on the model.
  const setupDrafts = new Map<string, Partial<ModelChoice>>();
  function draftOptions(owner: string, initial?: ModelChoice) {
    if (initial && !setupDrafts.has(owner))
      setupDrafts.set(owner, { ...initial });
    return {
      initialPreferences: setupDrafts.get(owner),
      onPreferencesChange: (preferences: Partial<ModelChoice>) => {
        if (!stopped && getOwner() === owner)
          setupDrafts.set(owner, { ...preferences });
      },
    };
  }
  function tracker(owner: string | undefined, entryPoint: string) {
    return (event: string, context: Record<string, unknown> = {}) => {
      if (getOwner() !== owner) return;
      return trackMobileEvent(event, { entryPoint, ...context }, owner || null);
    };
  }
  const inline = root.querySelector<HTMLElement>("[data-draft-model]");
  const modelSwitch = inline?.querySelector<HTMLButtonElement>(
    "[data-model-switch]",
  );
  const detailsButton = inline?.querySelector<HTMLButtonElement>(
    "[data-model-details]",
  );
  const error = inline?.querySelector<HTMLElement>("[role=alert]");
  let modelPoll: ReturnType<typeof setTimeout> | undefined;
  let requestVersion = 0;
  let pollFailures = 0;
  function scheduleModelCheck(owner: string) {
    clearTimeout(modelPoll);
    if (
      !inline?.hasAttribute("data-creating") ||
      stopped ||
      owner !== getOwner()
    )
      return;
    modelPoll = setTimeout(async () => {
      if (
        activeCleanup ||
        stopped ||
        owner !== getOwner() ||
        inline.getAttribute("aria-busy") === "true"
      )
        return;
      try {
        await request(owner)();
      } catch {
        if (
          !stopped &&
          owner === getOwner() &&
          inline.hasAttribute("data-creating")
        ) {
          // A temporary outage must not silently switch a requested photo to text only.
          showError(uiText("Could not connect. Try again."));
          if (++pollFailures < 3) scheduleModelCheck(owner);
        }
      }
    }, 3500);
  }
  function updateModelControls(
    owner: string,
    state: {
      model?: { state: string; imageUrl?: string };
      enabled: boolean;
      listingPhotosAvailable?: boolean;
    },
  ) {
    if (!inline || !modelSwitch || !detailsButton || !enabled()) return;
    const c = getBillingCopy(getUiLocale());
    const ui = window.AutoListerModelUI!;
    const ready = state.model?.state === "ready";
    const creating =
      state.model?.state === "queued" || state.model?.state === "running";
    const on = ready && state.enabled && state.listingPhotosAvailable !== false;
    inline.hidden = state.listingPhotosAvailable === false;
    pollFailures = 0;
    inline.toggleAttribute("data-creating", creating && !inline.hidden);
    scheduleModelCheck(owner);
    const image = detailsButton.querySelector("img")!;
    const src = state.model?.imageUrl || "/images/user-model-female.webp";
    if (image.getAttribute("src") !== src) image.src = src;
    detailsButton.querySelector("strong")!.textContent = ui.t("Your model");
    const hint = detailsButton.querySelector("small")!;
    hint.textContent = !state.model
      ? c.modelSetup
      : creating
        ? ui.t("Creating your model…")
        : state.model.state === "failed"
          ? ui.t("Your model couldn’t be created.")
          : on
            ? c.modelIncluded
            : ui.t("View and manage");
    inline.toggleAttribute("data-unconfigured", !state.model);
    modelSwitch.setAttribute("aria-label", ui.t("Enable your model"));
    modelSwitch.setAttribute("aria-checked", String(on));
    modelSwitch.toggleAttribute("data-ready", ready);
    const back = inline.querySelector<HTMLElement>("[data-back-option]")!;
    back.hidden = !on;
    if (!on) back.querySelector("input")!.checked = false;
    if (error) error.hidden = true;
    inline.dispatchEvent(new Event("modelstate"));
  }
  function pending(value: boolean) {
    if (!inline || !modelSwitch || !detailsButton) return;
    inline.setAttribute("aria-busy", String(value));
    for (const button of [modelSwitch, detailsButton])
      button.setAttribute("aria-disabled", String(value));
    inline.dispatchEvent(new Event("modelstate"));
  }
  function showError(message = uiText("Could not save settings. Try again.")) {
    if (!error) return;
    error.hidden = false;
    error.textContent = message;
  }
  function updateEntries(owner: string, state: any) {
    if (getOwner() !== owner || !window.AutoListerModelUI) return;
    root
      .querySelectorAll<HTMLElement>("[data-user-model-open]")
      .forEach((button) => {
        if (button.hasAttribute("data-model-compact")) {
          const ui = window.AutoListerModelUI!;
          button.innerHTML =
            '<img class="um-toolbar-photo" src="/images/user-model-female.webp" width="28" height="36" alt="" decoding="async">' +
            "<span>" +
            ui.t("Your model") +
            "</span>" +
            (!state.model &&
            !interacted.has(owner) &&
            !localStorage.getItem("autolister.model-toolbar.seen." + owner)
              ? '<span class="um-entry-new">' + ui.t("New") + "</span>"
              : "");
          if (state.model?.imageUrl)
            button.querySelector("img")!.src = state.model.imageUrl;
          button.setAttribute("aria-label", ui.t("Your model"));
          button.title = ui.t("Your model");
          button.hidden = false;
          return;
        }
        window.AutoListerModelUI!.entry(
          button,
          state,
          !interacted.has(owner) &&
            ["unseen", "seen"].includes(state.invitationState),
        );
        button.hidden = false;
      });
    if (
      !interacted.has(owner) &&
      !exposed.has(owner) &&
      !document.hidden &&
      Array.from(
        root.querySelectorAll<HTMLElement>(
          "[data-user-model-open] .um-entry-new",
        ),
      ).some((el) => el.getClientRects().length)
    ) {
      exposed.add(owner);
      void trackModelButtonViewed(owner);
    }
  }
  function acknowledge(owner: string) {
    if (interacted.has(owner)) return;
    interacted.add(owner);
    localStorage.setItem("autolister.model-toolbar.seen." + owner, "1");
    root
      .querySelectorAll(".um-toolbar-entry .um-entry-new")
      .forEach((badge) => badge.remove());
    root.querySelectorAll(".um-discover").forEach((button) => {
      button.classList.remove("um-discover");
      button.querySelector(".um-entry-new")?.remove();
    });
    // Opening the preferences counts as interacting with the invitation on every client.
    void request(owner)("POST", { action: "dismiss" }).catch(() => {});
  }
  const enabled = () =>
    window.__AUTOLISTER_MOBILE_WEB_CONFIG__?.userModelsEnabled &&
    window.AutoListerModelUI;
  const request =
    (owner: string) =>
    async (method = "GET", body?: object) => {
      const version = ++requestVersion;
      const creating =
        method === "POST" &&
        body &&
        "action" in body &&
        (body.action === "create" || body.action === "retry");
      if (creating) {
        pending(true);
        if (inline && enabled())
          updateModelControls(owner, {
            enabled: false,
            model: { state: "queued" },
          });
      }
      try {
        const link = method === "GET" ? pendingModelLink(owner) : undefined;
        const result = await fetchMobileJson<any>(
          "/api/user/model",
          {
            method: link ? "POST" : method,
            ...(link
              ? {
                  headers: {
                    "Content-Type": "application/json",
                    "X-Autolister-Model": link,
                  },
                  body: JSON.stringify({ action: "linkGuest" }),
                  redirect: "error" as const,
                }
              : {}),
            ...(method === "GET" ? { signal: AbortSignal.timeout(10000) } : {}),
            ...(body
              ? {
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify(body),
                }
              : {}),
          },
          { expectedUserId: owner },
        );
        if (
          stopped ||
          getOwner() !== owner ||
          (await getBrowserSession())?.user.id !== owner
        ) {
          if (getOwner() === owner) close();
          throw new Error(uiText("Your account changed. Reopen your model."));
        }
        if (link && !result?.guestPending) clearGuestModel(link);
        if (version !== requestVersion) return result;
        if (result && "invitationState" in result) updateEntries(owner, result);
        if (result?.model?.state === "ready") setupDrafts.delete(owner);
        if (!stopped && typeof result?.enabled === "boolean")
          updateModelControls(owner, result);
        if (method === "PATCH" && typeof result?.enabled === "boolean")
          void tracker(
            owner,
            "settings",
          )(result.enabled ? "model_enabled" : "model_disabled");
        return result;
      } finally {
        if (creating && !stopped && getOwner() === owner) {
          pending(false);
          scheduleModelCheck(owner);
        }
      }
    };
  function close() {
    activeCleanup?.();
    activeCleanup = undefined;
  }
  function open(owner: string) {
    if (!enabled() || getOwner() !== owner) return;
    close();
    const dialog = document.createElement("dialog");
    dialog.className = "um-modal";
    dialog.setAttribute(
      "aria-label",
      window.AutoListerModelUI!.t("Your model"),
    );
    const view = document.createElement("div");
    dialog.append(view);
    document.body.append(dialog);
    let dispose = () => {};
    const end = () => {
      dispose();
      dialog.close();
      dialog.remove();
      if (activeCleanup === end) activeCleanup = undefined;
      scheduleModelCheck(owner);
    };
    activeCleanup = end;
    const leave = () => {
      end();
    };
    const form = () => {
      acknowledge(owner);
      dispose();
      dispose = window.AutoListerModelUI!.mount(view, {
        track: tracker(owner, "toolbar"),
        request: request(owner),
        ...draftOptions(owner),
        onClose: leave,
        onSkip: leave,
        backLabel: uiText("Close"),
      });
    };
    form();
    dialog.addEventListener("cancel", (e) => {
      e.preventDefault();
      leave();
    });
    dialog.showModal();
    dialog.focus({ preventScroll: true });
  }
  async function openSetup(owner: string, button?: HTMLElement) {
    if (
      stopped ||
      !enabled() ||
      getOwner() !== owner ||
      inline?.getAttribute("aria-busy") === "true"
    )
      return;
    pending(true);
    try {
      const state = await request(owner)();
      if (!state.model && !(await canSetup(true))) return;
      if (!stopped && getOwner() === owner) open(owner);
    } catch {
      if (
        !stopped &&
        getOwner() === owner &&
        (!button || inline?.contains(button))
      )
        showError(uiText("Could not connect. Try again."));
    } finally {
      if (!stopped && getOwner() === owner) pending(false);
    }
  }
  async function settings(event: Event) {
    const button = (event.target as HTMLElement).closest<HTMLElement>(
      "[data-user-model-open], [data-model-details], [data-model-switch]",
    );
    if (!button || !enabled()) return;
    event.preventDefault();
    event.stopPropagation();
    const owner = getOwner();
    if (!owner || inline?.getAttribute("aria-busy") === "true") return;
    if (button === modelSwitch && modelSwitch.hasAttribute("data-ready")) {
      pending(true);
      try {
        await request(owner)("PATCH", {
          enabled: modelSwitch.getAttribute("aria-checked") !== "true",
        });
      } catch {
        if (!stopped && getOwner() === owner) showError();
      } finally {
        if (!stopped && getOwner() === owner) pending(false);
      }
      return;
    }
    const panel = button.closest<HTMLElement>(".draft-popover-panel");
    if (!panel) return openSetup(owner, button);
    try {
      const state = await request(owner)();
      if (!state.model && !(await canSetup(true))) return;
      if (stopped || getOwner() !== owner) return;
    } catch {
      if (!stopped && getOwner() === owner && inline?.contains(button))
        showError();
      return;
    }
    acknowledge(owner);
    close();
    const view = document.createElement("section");
    view.className = "um-settings-view";
    panel.append(view);
    panel.classList.add("um-subview-active");
    let dispose = () => {};
    const details = panel.closest("details");
    const back = () => {
      dispose();
      panel.classList.remove("um-subview-active");
      view.remove();
      details?.removeEventListener("toggle", toggle);
      if (activeCleanup === back) activeCleanup = undefined;
      scheduleModelCheck(owner);
      button.focus();
    };
    const toggle = () => {
      if (!details?.open) back();
    };
    activeCleanup = back;
    details?.addEventListener("toggle", toggle);
    dispose = window.AutoListerModelUI!.mount(view, {
      ...draftOptions(owner),
      track: tracker(owner, "settings"),
      request: request(owner),
      onClose: back,
      backLabel: uiText("Settings"),
    });
  }
  root.addEventListener("click", settings);
  const accountChanged = () => {
    void getBrowserSession()
      .then((session) => {
        if (session?.user.id !== getOwner()) {
          close();
          setupDrafts.clear();
          loadedOwner = undefined;
        }
      })
      .catch(() => close());
  };
  function reconnect() {
    const owner = getOwner();
    if (owner && inline?.hasAttribute("data-creating")) {
      pollFailures = 0;
      scheduleModelCheck(owner);
    }
  }
  window.addEventListener("online", reconnect);
  window.addEventListener("storage", accountChanged);
  async function refresh(owner: string) {
    if (
      stopped ||
      !enabled() ||
      checking ||
      loadedOwner === owner ||
      getOwner() !== owner
    )
      return;
    // Entry is read-only. Model setup is opened only by an explicit button click.
    checking = true;
    inline?.setAttribute("data-checking", "");
    inline?.dispatchEvent(new Event("modelstate"));
    try {
      await request(owner)();
      if (stopped || getOwner() !== owner) return;
      loadedOwner = owner;
    } catch {
      /* Optional model settings must never block listing work. The button retries. */
    } finally {
      checking = false;
      inline?.removeAttribute("data-checking");
      if (!stopped) inline?.dispatchEvent(new Event("modelstate"));
    }
  }
  return {
    refresh,
    openSetup,
    reset() {
      ++requestVersion;
      clearTimeout(modelPoll);
      if (inline) {
        inline.removeAttribute("data-creating");
        inline.hidden = true;
        const img = inline.querySelector("img");
        if (img) img.src = "/images/user-model-female.webp";
        pending(false);
      }
      const back = root.querySelector<HTMLElement>("[data-back-option]");
      if (back) {
        back.hidden = true;
        back.querySelector("input")!.checked = false;
      }
      close();
      setupDrafts.clear();
      loadedOwner = undefined;
      root
        .querySelectorAll<HTMLElement>("[data-user-model-open]")
        .forEach((button) => {
          button.hidden = true;
        });
    },
    dispose() {
      stopped = true;
      clearTimeout(modelPoll);
      close();
      setupDrafts.clear();
      root.removeEventListener("click", settings);
      window.removeEventListener("online", reconnect);
      window.removeEventListener("storage", accountChanged);
    },
  };
}
