import { mountSellerPlans } from "../../data/sellerPlans.js";
import { batchEntryCopy, type BatchOffer } from "./batchEntryCopy";
import { createPaywallDialog } from "./paywall";
import { getUiLocale } from "./ui";
import { showFeedbackGift } from "./feedbackGift";

export function mountGuestBatchPlans(
  host: HTMLElement,
  onContinue: (selection?: BatchOffer["selection"]) => Promise<void>,
  guest: { receipt: string; signIn: () => void },
) {
  let disposeGift: (() => void) | undefined;
  const { dialog, find } = createPaywallDialog(
    host.parentElement ?? document.body,
  );
  const copy = batchEntryCopy();
  const heading = find("h2");
  const list = find("[data-paywall-options]");
  find("[data-paywall-copy]").hidden = true;
  find(".mobile-paywall-brand").textContent = copy.continueBatch;
  let previous: HTMLElement | null = null;
  let overflow = "";
  const close = () => {
    if (!dialog.open) return;
    dialog.close();
    document.body.style.overflow = overflow;
    if (previous?.isConnected) previous.focus({ preventScroll: true });
  };
  const dismiss = () => {
    if (!dialog.open) return;
    close();
    disposeGift = showFeedbackGift(host.parentElement ?? document.body, guest);
  };
  find("button").onclick = dismiss;
  dialog.oncancel = (event) => {
    event.preventDefault();
    dismiss();
  };
  dialog.onclick = (event) => {
    if (event.target !== dialog) return;
    const box = dialog.getBoundingClientRect();
    if (
      event.clientX < box.left ||
      event.clientX > box.right ||
      event.clientY < box.top ||
      event.clientY > box.bottom
    )
      dismiss();
  };
  // Sign-in checks for existing credits before offering a paid checkout.
  list.addEventListener("seller-selection", () => {
    const next = find(".al-buy");
    next.textContent = copy.signIn;
    next.removeAttribute("aria-label");
  });
  mountSellerPlans(list, getUiLocale(), "once", async (id, mode) => {
    if (!dialog.open) return;
    close();
    await onContinue({ id, mode });
  });
  return {
    show(remaining: number) {
      if (dialog.open || !dialog.isConnected) return;
      heading.textContent = copy.remaining(remaining);
      previous =
        document.activeElement instanceof HTMLElement
          ? document.activeElement
          : null;
      overflow = document.body.style.overflow;
      document.body.style.overflow = "hidden";
      dialog.showModal();
      heading.focus({ preventScroll: true });
    },
    dispose() {
      disposeGift?.();
      close();
      dialog.remove();
    },
  };
}
