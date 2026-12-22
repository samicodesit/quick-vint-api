import { trackMobileEvent } from "./analytics";
import { getUiLocale, localizeUiFragment, uiText } from "./ui";
import { fetchMobileJson } from "./api";
import { isPhoneOrTablet } from "../../utils/clientDevice";
import {
  extensionInstalled,
  extensionStoreUrl,
} from "../../utils/siteExtension";

const week = 7 * 86400000;

export function canSuggestExtension(until: number, now = Date.now()) {
  return Number.isFinite(until) && until <= now;
}

export function desktopChrome(userAgent: string, width: number) {
  return (
    width >= 768 &&
    /Chrome\//.test(userAgent) &&
    !/Android|iPhone|iPad|Mobile|Edg\/|OPR\//.test(userAgent)
  );
}

export function mountExtensionSuggestion(
  root: HTMLElement,
  userId: () => string | undefined,
  userEmail: () => string | undefined = () => undefined,
) {
  let notice: HTMLDialogElement | undefined;
  let visibility: MutationObserver | undefined;
  let busy = false;
  let disposed = false;
  let previous: HTMLElement | null = null;
  let shownFor: string | undefined;
  let generation = 0;
  const key = (id: string) => `autolister.mobile.extension-suggestion.${id}`;
  const close = () => {
    generation++;
    if (!notice) return;
    if (shownFor) {
      try {
        localStorage.setItem(key(shownFor), String(Date.now() + week));
      } catch {}
    }
    visibility?.disconnect();
    visibility = undefined;
    const restoreFocus = notice.contains(document.activeElement);
    notice.close();
    notice.remove();
    notice = undefined;
    if (
      restoreFocus &&
      previous?.isConnected &&
      previous.getClientRects().length
    )
      previous.focus({ preventScroll: true });
    previous = null;
  };
  const visibleResult = () =>
    Array.from(
      root.querySelectorAll<HTMLElement>(
        '.first-draft-result, [data-draft-copy-fields], [data-mobile-web="listing-result"]',
      ),
    ).find((el) => el.getClientRects().length > 0);
  const audience = (host: HTMLElement | undefined) =>
    host?.matches(".first-draft-result") ? "guest" : userId();
  const eligible = (id: string, nativeCopy: boolean) => {
    try {
      return (
        canSuggestExtension(
          Math.max(
            Number(localStorage.getItem(key(id)) || 0),
            Number(localStorage.getItem(key("guest")) || 0),
          ),
        ) &&
        !document.hidden &&
        !document.querySelector(
          'dialog[open], [aria-modal="true"], details[data-draft-popover][open], [data-mobile-web="profile-menu"]:not([hidden])',
        ) &&
        !(
          !nativeCopy &&
          document.activeElement instanceof HTMLElement &&
          document.activeElement.matches(
            'input, textarea, [contenteditable="true"]',
          )
        )
      );
    } catch {
      return false;
    }
  };
  async function suggest(nativeCopy = false) {
    const host = visibleResult();
    const id = audience(host);
    const ticket = generation;
    if (!id || !host || notice || disposed || busy || !eligible(id, nativeCopy))
      return;
    busy = true;
    try {
      // Allow the Copied state to paint while the installation probe runs.
      const [installed] = await Promise.all([
        extensionInstalled(),
        new Promise((resolve) => setTimeout(resolve, 300)),
      ]);
      if (
        installed ||
        disposed ||
        generation !== ticket ||
        audience(host) !== id ||
        host !== visibleResult() ||
        !eligible(id, nativeCopy)
      )
        return;
      // Suppress immediately so another tab or a navigation cannot repeat it.
      try {
        localStorage.setItem(key(id), String(Date.now() + week));
      } catch {
        return;
      }
      previous =
        document.activeElement instanceof HTMLElement
          ? document.activeElement
          : null;
      shownFor = id;
      const phone = isPhoneOrTablet(navigator) || innerWidth < 768;
      const desktop = !phone && desktopChrome(navigator.userAgent, innerWidth);
      const url = `${extensionStoreUrl}?utm_source=mobile_web&utm_medium=app&utm_campaign=extension_suggestion`;
      const dialog = document.createElement("dialog");
      notice = dialog;
      dialog.className = "mobile-extension-suggestion";
      dialog.setAttribute("aria-labelledby", "extension-suggestion-title");
      dialog.setAttribute("aria-describedby", "extension-suggestion-info");
      dialog.innerHTML = `
        <img src="/home-listings/arch.svg" width="48" height="48" alt="">
        <h2 tabindex="-1" autofocus id="extension-suggestion-title">Skip the copy and paste</h2>
        <p id="extension-suggestion-info"></p>
        <a href="${url}" target="_blank" rel="noopener noreferrer">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><circle cx="12" cy="12" r="10"/><circle cx="12" cy="12" r="4"/><path d="M12 8h9M8.5 14 4 6.2M15.5 14 11 22"/></svg>
          <span></span>
        </a>
        <button type="button" class="suggest-later">Not now</button>
        <button type="button" class="suggest-close" aria-label="Close"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M6 18 18 6"/></svg></button>`;
      localizeUiFragment(dialog);
      dialog.querySelector("p")!.textContent = desktop
        ? uiText(
            "AutoLister fills in titles and descriptions directly on Vinted.",
          )
        : uiText(
            "On your computer, our Chrome extension fills in titles and descriptions directly on Vinted.",
          );
      const link = dialog.querySelector("a")!;
      const label = link.querySelector("span")!;
      label.textContent = desktop
        ? uiText("Install Chrome extension")
        : uiText("View extension");
      const later = dialog.querySelector<HTMLButtonElement>(".suggest-later")!;
      const dismiss =
        dialog.querySelector<HTMLButtonElement>(".suggest-close")!;
      later.addEventListener("click", close);
      dismiss.addEventListener("click", close);
      if (phone) {
        const accountEmail = id === "guest" ? undefined : userEmail();
        if (accountEmail || id === "guest") {
          const form = document.createElement("form");
          form.className = "suggest-email";
          const destination = document.createElement("input");
          destination.type = "email";
          destination.autocomplete = "email";
          destination.inputMode = "email";
          destination.required = true;
          destination.maxLength = 254;
          destination.placeholder = uiText("Email address");
          destination.setAttribute("aria-label", destination.placeholder);
          if (accountEmail) {
            const address = document.createElement("small");
            address.textContent = accountEmail;
            form.append(address);
          } else {
            form.append(destination);
          }
          const send = document.createElement("button");
          send.type = "submit";
          send.textContent = uiText("Email me the link");
          const status = document.createElement("div");
          status.setAttribute("role", "status");
          form.append(send, status);
          link.before(form);
          link.hidden = true;
          form.addEventListener("submit", async (event) => {
            event.preventDefault();
            if (send.disabled || notice !== dialog) return;
            send.disabled = true;
            destination.readOnly = true;
            send.setAttribute("aria-busy", "true");
            status.textContent = "";
            const timeout = new AbortController();
            const timer = setTimeout(() => timeout.abort(), 12000);
            try {
              const payload: {
                locale: string;
                receipt?: string;
                email?: string;
              } = {
                locale: getUiLocale(),
              };
              if (id === "guest") {
                const { pendingPhotoFirst } =
                  await import("./photoFirstStorage.js");
                const receipt = (await pendingPhotoFirst())?.result?.receipt;
                if (!receipt || notice !== dialog)
                  throw new Error("Missing draft");
                payload.receipt = receipt;
                payload.email = destination.value.trim();
              }
              const result = await fetchMobileJson<{ sent: boolean }>(
                "/api/email/extension-link",
                {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify(payload),
                  signal: timeout.signal,
                  redirect: "error",
                },
                { expectedUserId: id === "guest" ? undefined : id },
              );
              if (!result?.sent) throw new Error("Link unavailable");
              if (notice !== dialog) return;
              const heading = dialog.querySelector("h2")!;
              heading.textContent = uiText("Email sent.");
              dialog.querySelector("p")!.textContent = uiText(
                "Open this email on your computer to install AutoLister in Chrome.",
              );
              form.remove();
              link.hidden = true;
              later.textContent = uiText("Done");
              heading.focus({ preventScroll: true });
            } catch {
              if (notice !== dialog) return;
              destination.readOnly = false;
              send.disabled = false;
              send.removeAttribute("aria-busy");
              status.textContent = uiText(
                "Could not send the link. Try again.",
              );
              link.hidden = false;
            } finally {
              clearTimeout(timer);
            }
          });
        }
      }
      dialog.addEventListener("keydown", (event) => {
        if (event.key !== "Tab") return;
        const first = dialog.querySelector<HTMLElement>(
          'input, button[type="submit"]:enabled, a:not([hidden]), .suggest-later',
        )!;
        if (
          event.shiftKey &&
          (event.target === first ||
            event.target === dialog.querySelector("h2"))
        ) {
          event.preventDefault();
          dismiss.focus();
        } else if (!event.shiftKey && event.target === dismiss) {
          event.preventDefault();
          first.focus();
        }
      });
      dialog.addEventListener("cancel", (event) => {
        event.preventDefault();
        close();
      });
      dialog.addEventListener("click", (event) => {
        if (event.target !== dialog) return;
        const rect = dialog.getBoundingClientRect();
        if (
          event.clientX < rect.left ||
          event.clientX > rect.right ||
          event.clientY < rect.top ||
          event.clientY > rect.bottom
        )
          close();
      });
      link.addEventListener("click", () => {
        void trackMobileEvent("chrome_store_click", {
          target: "extension_suggestion",
        });
        close();
      });
      root.append(dialog);
      dialog.showModal();
      // The workspace reuses its result elements for the next listing.
      visibility = new MutationObserver(() => {
        if (!notice?.isConnected || !host.getClientRects().length) close();
      });
      for (let el: HTMLElement | null = host; el; el = el.parentElement) {
        visibility.observe(el, {
          childList: true,
          attributes: true,
          attributeFilter: ["hidden"],
        });
        if (el === root) break;
      }
    } finally {
      busy = false;
    }
  }

  // Browser Copy / Ctrl+C on selected listing text. Never read or replace
  // the clipboard, or react to copies from unrelated fields.
  const nativeCopy = (event: ClipboardEvent) => {
    if (!event.isTrusted || !visibleResult()) return;
    const target = event.target;
    const field =
      target instanceof HTMLInputElement ||
      target instanceof HTMLTextAreaElement;
    if (field) {
      if (
        !target.matches(
          '[data-draft-field="title"],[data-draft-field="description"],[data-mobile-web="result-title"],[data-mobile-web="result-description"]',
        ) ||
        target.selectionStart === target.selectionEnd ||
        !visibleResult()?.contains(target)
      )
        return;
    } else {
      const selection = document.getSelection();
      const anchor = selection?.anchorNode;
      const start = (
        anchor instanceof Element ? anchor : anchor?.parentElement
      )?.closest("[data-first-field] p, [data-draft-read]");
      if (
        !start ||
        !selection ||
        selection.isCollapsed ||
        !visibleResult()?.contains(start) ||
        !start.contains(selection?.focusNode ?? null)
      )
        return;
    }
    queueMicrotask(() => {
      if (!event.defaultPrevented) void suggest(true);
    });
  };
  // Selected paragraph text can dispatch copy on the document body.
  document.addEventListener("copy", nativeCopy);
  return {
    suggest,
    close,
    dispose() {
      document.removeEventListener("copy", nativeCopy);
      disposed = true;
      close();
    },
  };
}
