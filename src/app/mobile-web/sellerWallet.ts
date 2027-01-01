import { loadStripe } from "@stripe/stripe-js/pure";
import { checkoutTimeZone } from "../../utils/checkoutTimeZone";
import { uiText } from "./ui";
import { fetchMobileJson } from "./api";
import { rememberMobileBillingReturn } from "./billing";
import { getMobileUtmParameters, trackMobileEvent } from "./analytics";
import { getBillingCopy } from "../../utils/billingDisplay";

type Selection = { id: string; mode: "annual" | "monthly" | "once" };
export function sellerWallet(
  dialog: HTMLDialogElement,
  locale: string,
  options: { userId: () => string | undefined; flush: () => Promise<void> },
  busy: () => boolean,
  setBusy: (value: boolean) => void,
) {
  let clear = () => {};
  const copy = getBillingCopy(locale);
  const handle = (event: Event) => {
    clear();
    const key = window.__AUTOLISTER_MOBILE_WEB_CONFIG__?.stripePublishableKey;
    const owner = options.userId();
    const wallet = dialog.querySelector<HTMLElement>(".al-wallet");
    const fallback = dialog.querySelector<HTMLButtonElement>(".al-buy");
    const message = dialog.querySelector<HTMLElement>("[data-paywall-status]");
    if (
      !key ||
      !key.startsWith("pk_") ||
      !owner ||
      !wallet ||
      !fallback ||
      !message ||
      !window.isSecureContext
    )
      return;
    const { id, mode } = (event as CustomEvent<Selection>).detail;
    const once = mode === "once";
    let cancelled = false,
      confirming = false;
    let destroy = () => {};
    const valid = () =>
      !cancelled &&
      dialog.open &&
      options.userId() === owner &&
      wallet.isConnected;
    const original = fallback.textContent;
    const originalLabel = fallback.getAttribute("aria-label");
    const controls = dialog.querySelectorAll<HTMLButtonElement>("button");
    const lock = (value: boolean) =>
      controls.forEach((b) => (b.disabled = value));
    // Resolve the method before exposing a clickable price. A late wallet must
    // never replace a hosted payment button the seller can already tap.
    const controller = new AbortController();
    fallback.disabled = true;
    fallback.setAttribute("aria-busy", "true");
    fallback.dataset.walletPending = "true";
    fallback.textContent = "";
    const finish = () => {
      clearTimeout(deadline);
      if (!fallback.hasAttribute("data-wallet-pending")) return;
      delete fallback.dataset.walletPending;
      fallback.removeAttribute("aria-busy");
      fallback.disabled = false;
      if (!fallback.textContent) fallback.textContent = original;
    };
    const deadline = setTimeout(() => clear(), 4500);
    async function mount() {
      if (!valid() || busy()) return;
      const [stripe, session] = await Promise.all([
        loadStripe(key!),
        fetchMobileJson<{ clientSecret?: string }>(
          once
            ? "/api/stripe/create-credit-checkout"
            : "/api/stripe/create-checkout",
          {
            method: "POST",
            signal: controller.signal,
            headers: {
              "Content-Type": "application/json",
              "X-Autolister-Client": "mobile_web",
            },
            body: JSON.stringify({
              express: true,
              catalog: "seller_v2",
              source: "mobile_web",
              utm: getMobileUtmParameters(),
              ...(once
                ? { packId: id }
                : { tier: id, interval: mode, timeZone: checkoutTimeZone() }),
            }),
          },
          { expectedUserId: owner, retryOn401: true },
        ),
      ]);
      if (cancelled) return;
      if (!stripe || !valid() || busy() || !session.clientSecret)
        return clear();
      const checkout = stripe.initCheckoutElementsSdk({
        clientSecret: session.clientSecret,
      });
      const loaded = await checkout.loadActions();
      if (cancelled) return;
      if (!valid() || busy() || loaded.type !== "success") return clear();
      const element = checkout.createExpressCheckoutElement({
        buttonHeight: 48,
        buttonTheme: { applePay: "black", googlePay: "black" },
        buttonType: { applePay: "plain", googlePay: "plain" },
        layout: { maxColumns: 2, maxRows: 2 },
        paymentMethodOrder: undefined,
        paymentMethods: { applePay: "always", googlePay: "always" },
      });
      destroy = () => element.destroy();
      const slot = document.createElement("div");
      const consent = document.createElement("input");
      consent.type = "checkbox";
      if (!once) {
        const label = document.createElement("label");
        const text = document.createElement("span");
        const link = document.createElement("a");
        link.href = "/billing-terms/2026-12-22";
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        link.textContent = uiText("subscription terms", locale);
        const agreement = uiText(
          mode === "annual"
            ? "I agree to the {0}, immediate access and automatic yearly renewal until I cancel."
            : "I agree to the {0}, immediate access and automatic monthly renewal until I cancel.",
          locale,
        );
        const [before, after] = agreement.split("{0}");
        text.append(before, link, after);
        slot.inert = true;
        slot.style.opacity = "0.5";
        consent.onchange = () => {
          slot.inert = !consent.checked;
          slot.style.opacity = consent.checked ? "1" : "0.5";
        };
        label.append(consent, text);
        wallet!.append(label);
      }
      wallet!.append(slot);
      element.on("ready", ({ availablePaymentMethods }) => {
        if (!valid() || confirming) return;
        if (
          !availablePaymentMethods ||
          !Object.values(availablePaymentMethods).some(Boolean)
        )
          return clear();
        finish();
        wallet!.hidden = false;
        fallback!.textContent = copy.otherPayment;
        fallback!.setAttribute("aria-label", copy.otherPayment);
      });
      element.on("loaderror", () => {
        if (valid() && !confirming) clear();
      });
      element.on("confirm", async (event) => {
        if (!valid() || busy() || confirming || (!once && !consent.checked)) {
          event.paymentFailed();
          return;
        }
        confirming = true;
        setBusy(true);
        message!.hidden = true;
        lock(true);
        consent.disabled = true;
        try {
          await options.flush();
          if (!valid()) throw new Error("account_changed");
          rememberMobileBillingReturn(owner!);
          void trackMobileEvent("checkout_start", {
            checkoutKind: once ? "credits" : "subscription",
            method: "express",
            operationId: crypto.randomUUID(),
          });
          const result = await loaded.actions.confirm({
            expressCheckoutConfirmEvent: event,
          });
          if (result.type === "error") throw result.error;
        } catch {
          if (valid()) {
            message!.textContent = copy.checkoutError;
            message!.hidden = false;
          }
          event.paymentFailed();
        } finally {
          if (valid()) {
            lock(false);
            consent.disabled = false;
          }
          setBusy(false);
          confirming = false;
        }
      });
      element.mount(slot);
    }
    const timer = setTimeout(
      () =>
        void mount().catch(() => {
          if (valid() && !confirming) clear();
        }),
      120,
    );
    clear = () => {
      if (cancelled) return;
      cancelled = true;
      clearTimeout(timer);
      controller.abort();
      finish();
      destroy();
      wallet.hidden = true;
      wallet.replaceChildren();
      if (fallback.textContent === copy.otherPayment) {
        fallback.textContent = original;
        if (originalLabel) fallback.setAttribute("aria-label", originalLabel);
        else fallback.removeAttribute("aria-label");
      }
      if (confirming) lock(false);
    };
  };
  dialog.addEventListener("seller-selection", handle);
  return () => clear();
}
