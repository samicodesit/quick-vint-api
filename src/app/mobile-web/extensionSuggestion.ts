import { trackMobileEvent } from "./analytics";
import { localizeUiFragment } from "./ui";

const extensionId = "mommklhpammnlojjobejddmidmdcalcl";
const week = 7 * 86400000;

export function canSuggestExtension(
  userAgent: string,
  width: number,
  until: number,
  now = Date.now(),
) {
  return (
    width >= 768 &&
    /Chrome\//.test(userAgent) &&
    !/Android|iPhone|iPad|Mobile|Edg\/|OPR\//.test(userAgent) &&
    Number.isFinite(until) &&
    until <= now
  );
}

async function extensionInstalled(): Promise<boolean> {
  const runtime = (window as any).chrome?.runtime;
  if (!runtime?.sendMessage) return false;
  return new Promise((resolve) => {
    let timer: ReturnType<typeof setTimeout>;
    const finish = (value: boolean) => {
      clearTimeout(timer);
      resolve(value);
    };
    timer = setTimeout(() => finish(false), 900);
    try {
      runtime.sendMessage(
        extensionId,
        { type: "PING" },
        (response: unknown) => {
          finish(!runtime.lastError && Boolean(response));
        },
      );
    } catch {
      finish(false);
    }
  });
}

export function mountExtensionSuggestion(
  root: HTMLElement,
  userId: () => string | undefined,
) {
  let notice: HTMLElement | undefined;
  let visibility: MutationObserver | undefined;
  let busy = false;
  let disposed = false;
  let previous: HTMLElement | null = null;
  let shownFor: string | undefined;
  const key = (id: string) => `autolister.mobile.extension-suggestion.${id}`;
  const close = () => {
    if (!notice) return;
    if (shownFor) {
      try {
        localStorage.setItem(key(shownFor), String(Date.now() + week));
      } catch {}
    }
    visibility?.disconnect();
    visibility = undefined;
    const restoreFocus = notice.contains(document.activeElement);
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
        '[data-draft-copy-fields], [data-mobile-web="listing-result"]',
      ),
    ).find((el) => el.getClientRects().length > 0);
  const eligible = (id: string) => {
    try {
      return (
        canSuggestExtension(
          navigator.userAgent,
          window.innerWidth,
          Number(localStorage.getItem(key(id)) || 0),
        ) &&
        !document.hidden &&
        !document.querySelector(
          'dialog[open], [aria-modal="true"], details[data-draft-popover][open], [data-mobile-web="profile-menu"]:not([hidden])',
        ) &&
        !(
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
  return {
    async suggest() {
      const id = userId();
      const host = visibleResult();
      if (!id || !host || notice || disposed || busy || !eligible(id)) return;
      busy = true;
      try {
        if (
          (await extensionInstalled()) ||
          disposed ||
          userId() !== id ||
          host !== visibleResult() ||
          !eligible(id)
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
        notice = document.createElement("aside");
        notice.className = "mobile-extension-suggestion";
        notice.setAttribute(
          "aria-label",
          "Prefer to work directly inside Vinted?",
        );
        notice.innerHTML = `<a href="https://chromewebstore.google.com/detail/autolister-ai-vinted-desc/${extensionId}?utm_source=mobile_web&utm_medium=app&utm_campaign=extension_suggestion" target="_blank" rel="noopener noreferrer">Install Chrome extension</a><button type="button">Not now</button>`;
        localizeUiFragment(notice);
        notice.querySelector("button")!.addEventListener("click", close);
        notice.querySelector("a")!.addEventListener("click", () => {
          void trackMobileEvent("chrome_store_click", {
            target: "extension_suggestion",
          });
          close();
        });
        notice.addEventListener("keydown", (event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            close();
          }
        });
        host.append(notice);
        // The workspace reuses its result elements for the next listing.
        visibility = new MutationObserver(() => {
          if (!host.getClientRects().length) close();
        });
        for (let el: HTMLElement | null = host; el; el = el.parentElement) {
          visibility.observe(el, {
            attributes: true,
            attributeFilter: ["hidden"],
          });
          if (el === root) break;
        }
      } finally {
        busy = false;
      }
    },
    close,
    dispose() {
      disposed = true;
      close();
    },
  };
}
