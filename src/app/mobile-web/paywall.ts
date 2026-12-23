import { sellerWallet } from "./sellerWallet";
import { startGuestPack, canTopUpGuestPack } from "./guestWallet";
import { showFeedbackGift } from "./feedbackGift";
import { batchEntryCopy, type BatchOffer } from "./batchEntryCopy";
import { mountSellerPlans } from "../../data/sellerPlans.js";

import { getUiLocale, localizeUiFragment, uiText } from "./ui";
import { getMobilePaywall } from "./paywallPolicy";
import {
  openMobilePortal,
  startMobileCheckout,
  startMobileCreditCheckout,
  rememberMobileBillingReturn,
  type MobileBillingTier,
} from "./billing";
import { trackMobileEvent } from "./analytics";
import type { MobileUsage } from "./generationClient";
import {
  getCreditPackConfig,
  type CreditPackId,
} from "../../../utils/tierConfig";
import { getBillingCopy } from "../../utils/billingDisplay";

type Interval = "monthly" | "annual" | "once";
const support =
  "mailto:support@autolister.app?subject=AutoLister%20AI%20account%20review";
export type MobilePaywallEntryPoint =
  | "profile_menu"
  | "feature_lock"
  | "plans_link"
  | "generation_limit"
  | "unknown";

export function createPaywallDialog(root: HTMLElement) {
  const dialog = document.createElement("dialog");
  dialog.className = "mobile-paywall two-plans";
  dialog.setAttribute("aria-labelledby", "mobile-paywall-title");
  dialog.innerHTML = `<div class="mobile-paywall-heading"><img src="/home-listings/arch.svg" width="40" height="40" alt="" /><div><span class="mobile-paywall-brand">AutoLister AI</span><h2 id="mobile-paywall-title" tabindex="-1" autofocus></h2></div><button type="button" aria-label="Close paid options">×</button></div><div class="mobile-paywall-body"><p data-paywall-copy></p><div data-paywall-options role="group" aria-label="Paid options"></div><p role="status" data-paywall-status hidden></p><a data-paywall-support href="${support}" hidden>Contact support</a></div>`;
  localizeUiFragment(dialog);
  root.append(dialog);
  const find = (selector: string) =>
    dialog.querySelector<HTMLElement>(selector)!;
  find("button").setAttribute(
    "aria-label",
    getBillingCopy(getUiLocale()).closePaywall,
  );
  return { dialog, find };
}

export function mountMobilePaywall(
  root: HTMLElement,
  options: {
    userId: () => string | undefined;
    anonymous?: () => boolean;
    signInForBilling?: (route: "1" | "credits") => Promise<void>;
    flush: () => Promise<void>;
  },
) {
  const locale = getUiLocale();
  const billingCopy = getBillingCopy(locale);
  const { dialog, find } = createPaywallDialog(root);
  let previous: HTMLElement | null = null;
  let overflow = "";
  let busy = false;
  let confirming = false;
  let offerOwner: string | undefined;
  let disposeGift: (() => void) | undefined;

  let disposed = false;
  let revision = 0;
  let paywallContext: {
    reason: string;
    entryPoint: MobilePaywallEntryPoint;
    method: "two_plans_v1";
  } = {
    reason: "paid_options",
    entryPoint: "unknown",
    method: "two_plans_v1",
  };
  const restore = () => {
    if (dialog.open) return;
    document.body.style.overflow = overflow;
    previous?.focus({ preventScroll: true });
  };
  const clearWallet = options.anonymous?.()
    ? () => {}
    : sellerWallet(
        dialog,
        locale,
        options,
        () => busy,
        (value) => {
          confirming = busy = value;
        },
      );
  const close = () => {
    if (!dialog.open || (confirming && !disposed)) return;
    const offer =
      !disposed && !busy && offerOwner && offerOwner === options.userId()
        ? offerOwner
        : undefined;
    offerOwner = undefined;
    busy = false;
    clearWallet();
    revision++;

    dialog.close();
    restore();
    if (offer) disposeGift = showFeedbackGift(root, { owner: offer });
  };
  const checkout = async (
    tier: MobileBillingTier | CreditPackId | "manage",
    option: HTMLButtonElement,
    interval: Interval = "monthly",
  ) => {
    if (busy || disposed || !dialog.open) return;
    const userId = options.userId();
    if (!userId) return;
    const attempt = revision;
    const active = () =>
      !disposed &&
      dialog.open &&
      revision === attempt &&
      options.userId() === userId;
    const controls = dialog.querySelectorAll<HTMLButtonElement>(
      "[data-paywall-options] button",
    );
    busy = true;
    controls.forEach((control) => (control.disabled = true));
    option.setAttribute("aria-busy", "true");
    const status = find("[data-paywall-status]");
    status.hidden = true;
    try {
      await options.flush();
      if (!active()) return;
      const pack = getCreditPackConfig(tier);
      if (options.anonymous?.()) {
        if (
          !pack ||
          (pack.id !== "credits_10" && pack.id !== "credits_30") ||
          !canTopUpGuestPack(userId)
        )
          throw Error();
        const url = await startGuestPack({ id: pack.id, owner: userId });
        if (active()) {
          rememberMobileBillingReturn(userId);
          window.location.assign(url);
        }
        return;
      }
      const session =
        tier === "manage"
          ? await openMobilePortal(userId)
          : pack
            ? await startMobileCreditCheckout(pack.id, userId, paywallContext)
            : await startMobileCheckout(
                tier as MobileBillingTier,
                userId,
                paywallContext,
                undefined,
                interval === "annual" ? "annual" : "monthly",
              );
      if (active()) {
        rememberMobileBillingReturn(userId);
        window.location.assign(session.url);
      }
    } catch {
      if (active()) {
        status.textContent = billingCopy.checkoutError;
        status.hidden = false;
        status.scrollIntoView({ block: "nearest" });
      }
    } finally {
      if (revision === attempt) busy = false;
      if (!disposed && revision === attempt) {
        option.removeAttribute("aria-busy");
        controls.forEach(
          (control) =>
            (control.disabled = control.dataset.pricePending === "true"),
        );
        if (active() && !status.hidden) option.focus({ preventScroll: true });
      }
    }
  };
  find("button").addEventListener("click", close);
  dialog.addEventListener("click", (event) => {
    const box = dialog.getBoundingClientRect();
    if (
      event.target === dialog &&
      (event.clientX < box.left ||
        event.clientX > box.right ||
        event.clientY < box.top ||
        event.clientY > box.bottom)
    )
      close();
  });
  dialog.addEventListener("cancel", (event) => {
    event.preventDefault();
    close();
  });
  return {
    show(
      usage: MobileUsage,
      requested?: string,
      entryPoint: MobilePaywallEntryPoint = "unknown",
      batch?: BatchOffer,
    ): boolean {
      if (batch?.selection && batch.selection.mode !== "once")
        requested = "plans";
      const policy = getMobilePaywall(usage, requested, locale);
      if (!policy || disposed || busy) return false;
      clearWallet();
      const reason =
        usage.blockedReason === "payment_required" ||
        usage.plan?.status === "payment_required"
          ? "payment_required"
          : requested || usage.blockedReason || "paid_options";
      const needsLogin =
        options.anonymous?.() &&
        (policy.options.includes("manage") ||
          usage.plan?.isPaid ||
          requested === "plans" ||
          !canTopUpGuestPack(options.userId() || ""));
      const manage = policy.options.includes("manage") || needsLogin;
      offerOwner =
        !options.anonymous?.() &&
        !manage &&
        !policy.support &&
        !usage.webFeedbackSeen &&
        !["account_paused", "account_inactive", "payment_required"].includes(
          usage.blockedReason || "",
        ) &&
        !["paused", "inactive", "payment_required"].includes(
          usage.plan?.status || "",
        )
          ? options.userId()
          : undefined;
      const paid = usage.plan?.isPaid === true;
      const packs = reason === "credits" || (paid && !manage);
      ++revision;
      paywallContext = { reason, entryPoint, method: "two_plans_v1" };
      const heading = find("h2");
      heading.textContent = needsLogin
        ? requested === "credits"
          ? billingCopy.buyCredits
          : uiText("Manage plan")
        : manage || policy.support
          ? policy.title
          : batch
            ? batchEntryCopy().remaining(batch.remaining)
            : packs
              ? billingCopy.buyCredits
              : billingCopy.sellerTitle;
      find(".mobile-paywall-brand").textContent =
        batch && !manage && !policy.support
          ? uiText("Continue batch")
          : manage
            ? "AutoLister AI"
            : billingCopy.sellers.replace(
                "{count}",
                new Intl.NumberFormat(locale === "cz" ? "cs" : locale).format(
                  2300,
                ),
              );
      find("[data-paywall-copy]").hidden =
        !policy.message || (!policy.support && !manage);
      find("[data-paywall-copy]").textContent = policy.message;
      find("[data-paywall-support]").hidden = !policy.support;
      find("[data-paywall-status]").hidden = true;
      const list = find("[data-paywall-options]");
      if (manage) {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "mobile-primary-button";
        button.textContent = needsLogin
          ? uiText("Sign in to continue")
          : policy.portalAction || uiText("Manage plan");
        button.onclick = () => {
          if (!needsLogin) return void checkout("manage", button);
          button.disabled = true;
          void options
            .signInForBilling?.(requested === "credits" ? "credits" : "1")
            .catch(() => {
              const status = find("[data-paywall-status]");
              status.textContent = uiText(
                "Could not open billing. Please try again.",
              );
              status.hidden = false;
            })
            .finally(() => {
              button.disabled = false;
            });
        };
        list.replaceChildren(button);
      } else {
        mountSellerPlans(
          list,
          locale,
          paid || options.anonymous?.()
            ? "packs"
            : packs
              ? "once"
              : batch
                ? (batch.selection?.mode ?? "once")
                : "monthly",
          (id, mode, button) => checkout(id, button, mode),
        );
        if (batch?.selection && !policy.support) {
          const { id, mode } = batch.selection;
          if (
            (mode === "once" && id === "credits_30") ||
            (!paid && mode !== "once" && id === "pro")
          )
            list
              .querySelector<HTMLButtonElement>(`.al-row[value="${id}"]`)
              ?.click();
        } else if (entryPoint === "plans_link") {
          const params = new URLSearchParams(location.search);
          if (!packs && params.get("interval") === "annual")
            list.querySelector<HTMLButtonElement>('[value="annual"]')?.click();
          const selection = params.get("selection");
          if (selection === (packs ? "credits_30" : "pro"))
            list
              .querySelector<HTMLButtonElement>(`[value="${selection}"]`)
              ?.click();
        }
      }
      if (!dialog.open) {
        previous =
          document.activeElement instanceof HTMLElement
            ? document.activeElement
            : null;
        overflow = document.body.style.overflow;
        document.body.style.overflow = "hidden";
        dialog.showModal();
        heading.focus({ preventScroll: true });
        void trackMobileEvent("web_paywall_view", {
          ...paywallContext,
          tier: usage.plan?.tier,
        });
      }
      return true;
    },
    dispose() {
      disposeGift?.();
      clearWallet();
      disposed = true;
      if (dialog.open) close();

      dialog.remove();
    },
  };
}
