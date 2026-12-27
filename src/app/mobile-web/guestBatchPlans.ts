import { mountSellerPlans } from "../../data/sellerPlans.js";
import { batchEntryCopy, type BatchOffer } from "./batchEntryCopy";
import { createPaywallDialog } from "./paywall";
import { getUiLocale, uiText } from "./ui";
import { showFeedbackGift } from "./feedbackGift";
import { getBillingCopy } from "../../utils/billingDisplay";
import { getBrowserSession } from "./auth";
import { trackMobileEvent } from "./analytics";
import {
  startGuestPack,
  readGuestPack,
  invalidateGuestExpress,
} from "./guestWallet";
import { mountGuestExpress } from "./guestExpress";
import { pendingPhotoFirst } from "./photoFirstStorage";
import "../../styles/guest-checkout.css";

type Choice = NonNullable<BatchOffer["selection"]>;
type Item = { id: string; receipt: string; signIn: () => void };

export function mountGuestBatchPlans(
  host: HTMLElement,
  guest?: Item,
  initial?: Choice,
  signIn?: () => void,
) {
  const { dialog, find } = createPaywallDialog(
    host.parentElement ?? document.body,
  );
  const locale = getUiLocale(),
    copy = batchEntryCopy();
  const heading = find("h2"),
    list = find("[data-paywall-options]"),
    status = find("[data-paywall-status]");
  find("[data-paywall-copy]").hidden = true;
  dialog.classList.add("guest-checkout");
  const email = document.createElement("input");
  email.className = "guest-email";
  email.type = "email";
  email.autocomplete = "email";
  email.autocapitalize = "off";
  email.maxLength = 254;
  email.required = true;
  email.pattern = ".+@.+\\..+";
  email.placeholder = uiText("Email address");
  email.setAttribute("aria-label", email.placeholder);
  email.setAttribute("data-ph-no-capture", "");
  email.onkeydown = (event) => {
    if (event.key === "Enter" && !event.isComposing) {
      event.preventDefault();
      find(".al-buy").click();
    }
  };
  let previous: HTMLElement | null = null,
    overflow = "",
    busy = false;
  let active: Choice | undefined;
  const step = (entryPoint: string, count?: number) => {
    if (guest)
      void trackMobileEvent("first_draft_step", {
        entryPoint,
        workspaceItemId: guest.id,
        method: active?.mode,
        count,
      });
  };
  let clearExpress: (() => void) | undefined;
  const setBusy = (value: boolean) => {
    busy = value;
    email.readOnly = value;
    find("button").toggleAttribute("disabled", value);
  };
  const showExpress = () => {
    invalidateGuestExpress();
    clearExpress?.();
    clearExpress = undefined;
    if (active?.mode !== "once" || !dialog.open || busy || readGuestPack())
      return;
    clearExpress = mountGuestExpress(
      dialog,
      { ...active, itemId: guest?.id, draftReceipt: guest?.receipt },
      setBusy,
      () => busy,
    );
  };
  let disposeGift: (() => void) | undefined;
  const close = () => {
    if (!dialog.open) return;
    invalidateGuestExpress();
    clearExpress?.();
    clearExpress = undefined;
    dialog.close();
    document.body.style.overflow = overflow;
    if (previous?.isConnected) previous.focus({ preventScroll: true });
  };
  const dismiss = () => {
    if (busy || !dialog.open) return;
    step("plans_close");
    close();
    if (guest)
      disposeGift = showFeedbackGift(
        host.parentElement ?? document.body,
        guest,
      );
    else window.location.replace("/app");
  };
  find("button").onclick = () => void dismiss();
  dialog.oncancel = (e) => {
    e.preventDefault();
    void dismiss();
  };
  dialog.onclick = (e) => {
    if (e.target !== dialog) return;
    const box = dialog.getBoundingClientRect();
    if (
      e.clientX < box.left ||
      e.clientX > box.right ||
      e.clientY < box.top ||
      e.clientY > box.bottom
    )
      void dismiss();
  };
  const login = document.createElement("button");
  login.type = "button";
  login.className = "guest-login";
  login.textContent = uiText("Sign in");
  login.onclick = () => {
    if (busy) return;
    close();
    if (guest) guest.signIn();
    else if (active && signIn) {
      const url = new URL(location.href);
      url.searchParams.set("plans", active.mode === "once" ? "credits" : "1");
      url.searchParams.set("selection", active.id);
      url.searchParams.set("interval", active.mode);
      history.replaceState(history.state, "", url);
      signIn();
    }
  };
  find(".mobile-paywall-body").append(login);
  list.addEventListener("seller-selection", (event) => {
    active = (event as CustomEvent<Choice>).detail;
    login.hidden = !guest;
    email.hidden = email.disabled = active.mode === "once";
    status.hidden = true;
    showExpress();
  });
  const fail = (message: string) => {
    status.textContent = message;
    status.hidden = false;
    status.scrollIntoView({ block: "nearest" });
  };
  mountSellerPlans(
    list,
    locale,
    initial?.mode ?? "once",
    async (id, interval) => {
      if (!dialog.open || busy) return;
      if (interval !== "once" && !email.reportValidity()) {
        step("email_invalid");
        return;
      }
      step("checkout_click");
      const address = interval === "once" ? undefined : email.value;
      setBusy(true);
      status.hidden = true;
      try {
        if (await getBrowserSession()) {
          window.location.reload();
          return;
        }
        if (guest) {
          const current = await pendingPhotoFirst();
          if (
            current?.id !== guest.id ||
            current.result?.receipt !== guest.receipt ||
            current.auth ||
            current.owner
          )
            throw Error();
        }
        const url = await startGuestPack({
          id,
          mode: interval,
          email: address,
          itemId: guest?.id,
          draftReceipt: guest?.receipt,
        });
        if (dialog.open) {
          step("checkout_redirect");
          window.location.assign(url);
        }
      } catch (error) {
        if (!dialog.open) return;
        const reason = (error as { code?: string })?.code;
        if (reason === "already_paid") {
          window.location.reload();
          return;
        }
        if (reason === "purchase_exists" && signIn) login.hidden = false;
        step("checkout_failed");
        fail(
          reason === "purchase_exists" || reason === "checkout_pending"
            ? uiText("Check your balance before paying again.")
            : getBillingCopy(locale).checkoutError,
        );
      } finally {
        setBusy(false);
      }
    },
  );
  find(".al-benefits").remove();
  find(".al-wallet").before(email);
  if (initial?.id === "pro" || initial?.id === "credits_30")
    list
      .querySelector<HTMLButtonElement>('.al-row[value="' + initial.id + '"]')
      ?.click();
  return {
    show(count: number, confirmSelection = false) {
      if (dialog.open || !dialog.isConnected) return;

      // Pricing already showed the full picker. Keep only the selected
      // subscription, its renewal terms and the email needed for the check.
      if (confirmSelection && !guest && active && active.mode !== "once") {
        const selected = list.querySelector('.al-row[aria-pressed="true"]');
        if (selected) {
          const summary = document.createElement("div");
          summary.className = "al-row guest-summary";
          summary.append(...selected.childNodes);
          find(".al-intervals").remove();
          find(".al-items").replaceWith(summary);
          find(".al-rules").remove();
        }
      }
      find(".mobile-paywall-brand").textContent = count
        ? copy.continueBatch
        : "AutoLister";
      heading.textContent = count
        ? copy.remaining(count)
        : confirmSelection
          ? uiText("Email address")
          : uiText("Choose a plan");
      previous =
        document.activeElement instanceof HTMLElement
          ? document.activeElement
          : null;
      overflow = document.body.style.overflow;
      document.body.style.overflow = "hidden";
      dialog.showModal();
      step("plans_open", count);
      heading.focus({ preventScroll: true });
      showExpress();
    },
    dispose() {
      close();
      disposeGift?.();
      dialog.remove();
    },
  };
}
