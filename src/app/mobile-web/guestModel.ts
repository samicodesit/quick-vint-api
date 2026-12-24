import { getBillingCopy } from "../../utils/billingDisplay";
import { getUiLocale, uiText } from "./ui";
import { trackMobileEvent } from "./analytics";
import type { ModelChoice } from "./userModelState";
import { guestModelRequest, hasGuestModel } from "./guestModelApi";

type GuestModelState = {
  enabled: boolean;
  listingPhotosAvailable?: boolean;
  model: { state: string; imageUrl?: string | null } | null;
};

export function mountGuestModel(
  row: HTMLElement,
  run: (task: () => Promise<void>) => Promise<void>,
) {
  const toggle = row.querySelector<HTMLButtonElement>('[role="switch"]')!;
  const preview = row.querySelector<HTMLButtonElement>("[data-guest-preview]")!;
  const label = toggle.querySelector<HTMLElement>("[data-guest-label]")!;
  const hint = toggle.querySelector("small")!;
  const resultButton = document.createElement("button");
  resultButton.type = "button";
  resultButton.className = "mobile-text-button guest-model-result";
  const copy = getBillingCopy(getUiLocale());
  const ui = window.AutoListerModelUI;
  const optional = uiText("AI model photo (optional)");
  let state: GuestModelState | undefined;
  let item = "";
  let choices: Partial<ModelChoice> | undefined;
  let disposed = false;
  let close: (() => void) | undefined;
  let poll: ReturnType<typeof setTimeout> | undefined;
  let version = 0;
  let failures = 0;
  const pending = () =>
    ["queued", "running"].includes(state?.model?.state || "");
  const ready = () => state?.model?.state === "ready";
  const enabled = () =>
    ready() && !!state?.enabled && state.listingPhotosAvailable !== false;
  function paint() {
    if (!ui || disposed) return;
    const image = ready() && state?.model?.imageUrl;
    preview.hidden = !image;
    preview.setAttribute("aria-label", ui.t("Your model"));
    toggle.querySelector("img")!.hidden = !!image;
    const portrait = preview.querySelector("img")!;
    if (image && portrait.getAttribute("src") !== image) portrait.src = image;
    const message = pending()
      ? ui.t("Creating your model…")
      : state?.model?.state === "failed"
        ? ui.t("Your model couldn’t be created.")
        : "";
    row.toggleAttribute("data-creating", pending());
    label.textContent = message || optional;
    hint.hidden = !!state?.model;
    hint.textContent = copy.modelSetup;
    toggle.setAttribute("aria-checked", String(enabled()));
    resultButton.textContent =
      message || (ready() ? ui.t("Your model") : copy.modelFree);
  }

  // The shared dialog polls while open. Only follow unfinished work here
  // after it closes, so a text-only draft is always available in the meantime.
  function schedule() {
    clearTimeout(poll);
    if (!disposed && !close && pending() && failures < 3)
      poll = setTimeout(() => void request().catch(() => {}), 3500);
  }
  async function request(method = "GET", body?: object) {
    const serial = ++version;
    try {
      const next = await guestModelRequest(item, method, body);
      if (!disposed && serial === version) {
        state = next;
        failures = 0;
        paint();
      }
      return next;
    } catch (error) {
      if (serial === version) failures++;
      throw error;
    } finally {
      if (serial === version) schedule();
    }
  }
  function open(trigger: HTMLButtonElement) {
    if (!ui || disposed || close) return;
    clearTimeout(poll);
    const dialog = document.createElement("dialog");
    dialog.className = "um-modal";
    dialog.setAttribute("aria-label", ui.t("Your model"));
    const view = document.createElement("div");
    dialog.append(view);
    document.body.append(dialog);
    const end = () => {
      unmount();
      dialog.close();
      dialog.remove();
      close = undefined;
      if (disposed) return;
      trigger.focus({ preventScroll: true });
      schedule();
    };
    close = end;
    const unmount = ui.mount(view, {
      previewHint: uiText(
        "Your model expires in 24 hours. Sign in here to keep it.",
      ),
      initialPreferences: choices,
      onPreferencesChange: (value: Partial<ModelChoice>) => {
        choices = value;
      },
      request,
      track: (event: string, context: Record<string, unknown> = {}) =>
        trackMobileEvent(
          event,
          { ...context, entryPoint: "photo_first" },
          null,
        ),
      onClose: end,
      onSkip: end,
      backLabel: uiText("Close"),
    });
    dialog.addEventListener("cancel", (event) => {
      event.preventDefault();
      end();
    });
    dialog.showModal();
    dialog.focus({ preventScroll: true });
  }
  preview.onclick = () => open(preview);
  resultButton.onclick = () => open(resultButton);
  toggle.onclick = () => {
    if (!ready()) return open(toggle);
    void run(async () => {
      try {
        await request("PATCH", { enabled: !enabled() });
      } catch {
        throw new Error(uiText("Could not connect. Try again."));
      }
    });
  };
  return {
    render(visible: boolean, id: string, article?: HTMLElement) {
      const changed = item !== id;
      if (changed) {
        item = id;
        version++;
        clearTimeout(poll);
        state = undefined;
        choices = undefined;
        failures = 0;
      }
      const config = window.__AUTOLISTER_MOBILE_WEB_CONFIG__;
      const available = !!(
        visible &&
        ui &&
        config?.firstDraftEnabled &&
        config.userModelsEnabled
      );
      row.hidden = !available || !!article;
      if (!available) return;
      if (article) {
        const footer = document.createElement("div");
        footer.className = "guest-model-footer";
        const remove = article.querySelector("[data-first-delete]")!;
        remove.before(footer);
        footer.append(resultButton, remove);
      }
      paint();
      if (!state && hasGuestModel(item)) void request().catch(() => {});
    },
    includePhoto: () => !row.hidden && enabled() && hasGuestModel(item),
    dispose() {
      disposed = true;
      clearTimeout(poll);
      close?.();
    },
  };
}
