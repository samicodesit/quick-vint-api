import { loadStripe } from "@stripe/stripe-js/pure";
import { getBillingCopy } from "../../utils/billingDisplay";
import { getUiLocale } from "./ui";
import { cancelGuestPack, prepareGuestExpress } from "./guestWallet";
import { trackMobileEvent } from "./analytics";

export function mountGuestExpress(
  dialog: HTMLDialogElement,
  choice: {
    id: string;
    mode: "monthly" | "annual" | "once";
    itemId?: string;
    draftReceipt?: string;
  },
  setBusy: (busy: boolean) => void,
  busy: () => boolean,
) {
  const key = window.__AUTOLISTER_MOBILE_WEB_CONFIG__?.guestWalletKey;
  const slot = dialog.querySelector<HTMLElement>(".al-wallet");
  const pay = dialog.querySelector<HTMLButtonElement>(".al-buy");
  const status = dialog.querySelector<HTMLElement>("[data-paywall-status]");
  // The recurring path checks for an existing subscription before charging.
  if (
    !key?.startsWith("pk_") ||
    choice.mode !== "once" ||
    !window.isSecureContext ||
    !slot ||
    !pay ||
    !status
  )
    return () => {};
  const copy = getBillingCopy(getUiLocale());
  const original = pay.textContent;
  const label = pay.getAttribute("aria-label");
  let disposed = false,
    confirming = false,
    opened = false;
  let destroy = () => {};
  const valid = () => !disposed && dialog.open && slot.isConnected;
  const clear = () => {
    if (disposed) return;
    disposed = true;
    clearTimeout(timer);
    destroy();
    slot.replaceChildren();
    slot.hidden = true;
    if (opened && pay.textContent === copy.otherPayment) {
      pay.textContent = original;
      if (label) pay.setAttribute("aria-label", label);
      else pay.removeAttribute("aria-label");
    }
  };
  async function mount() {
    if (!valid() || busy()) return;
    const stripe = await loadStripe(key!);
    if (!stripe || !valid() || busy()) return;
    const purchase = await prepareGuestExpress(choice);
    if (!valid() || busy()) return;
    const checkout = stripe.initCheckoutElementsSdk({
      clientSecret: purchase.clientSecret,
    });
    const loaded = await checkout.loadActions();
    if (loaded.type !== "success" || !valid() || busy()) return;
    const express = checkout.createExpressCheckoutElement({
      buttonHeight: 48,
      layout: { maxRows: 1, maxColumns: 2 },
      paymentMethodOrder: undefined,
      buttonTheme: { applePay: "black", googlePay: "black" },
      buttonType: { applePay: "plain", googlePay: "plain" },
      paymentMethods: {
        applePay: "always",
        googlePay: "always",
        link: "never",
      },
    });
    destroy = () => express.destroy();
    express.on("ready", ({ availablePaymentMethods: wallets }) => {
      if (!valid() || busy() || (!wallets?.applePay && !wallets?.googlePay))
        return clear();
      // Keep Pay in the same position while availability is being resolved.
      opened = true;
      slot!.hidden = false;
      pay!.textContent = copy.otherPayment;
      pay!.setAttribute("aria-label", copy.otherPayment);
    });
    express.on("loaderror", () => {
      if (!confirming) clear();
    });
    express.on("confirm", async (event) => {
      if (!valid() || busy() || confirming) {
        event.paymentFailed();
        return;
      }
      const buttons = [
        ...dialog.querySelectorAll<HTMLButtonElement>("button:not(:disabled)"),
      ];
      confirming = true;
      const step = (entryPoint: string) => {
        if (choice.itemId)
          void trackMobileEvent("first_draft_step", {
            entryPoint,
            workspaceItemId: choice.itemId,
            method: "wallet",
          });
      };
      step("checkout_click");
      setBusy(true);
      buttons.forEach((b) => (b.disabled = true));
      let active = false;
      const back =
        "/app?checkout=success&guest_pack=" +
        encodeURIComponent(purchase.requestId);
      try {
        await purchase.activate();
        active = true;
        if (!valid()) throw Error();
        const result = await loaded.actions.confirm({
          expressCheckoutConfirmEvent: event,
          ...(event.billingDetails?.email
            ? { email: event.billingDetails.email }
            : {}),
          redirect: "if_required",
        });
        if (result.type === "error") throw Error();
        window.location.assign(back);
      } catch {
        event.paymentFailed();
        if (active && !(await cancelGuestPack().catch(() => false))) {
          // An ambiguous confirmation must be reconciled before a second sale.
          window.location.assign(back);
          return;
        }
        if (valid()) {
          step("checkout_failed");
          status!.textContent = copy.checkoutError;
          status!.hidden = false;
          buttons.forEach((b) => (b.disabled = false));
          setBusy(false);
          clear();
        }
      }
    });
    express.mount(slot!);
  }
  // Hosted checkout is immediately usable, even if Stripe.js is blocked.
  const timer = setTimeout(() => void mount().catch(clear), 350);
  return clear;
}
