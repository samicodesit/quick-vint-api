import { mountSellerPlans } from "../../data/sellerPlans.js";
import { batchEntryCopy, type BatchOffer } from "./batchEntryCopy";
import { createPaywallDialog } from "./paywall";
import { getUiLocale, uiText } from "./ui";
import { showFeedbackGift } from "./feedbackGift";
import { getBillingCopy } from "../../utils/billingDisplay";
import { getBrowserSession, requestMagicLink, verifyEmailOtp } from "./auth";
import { startGuestPack, readGuestPack, recoverWebPacks } from "./guestWallet";
import {
  beginPhotoFirstSignIn,
  claimPhotoFirstSignIn,
  setPhotoFirstAuth,
  returnToFirstDraft,
  pendingPhotoFirst,
} from "./photoFirstStorage";
import "../../styles/guest-checkout.css";

type Choice = NonNullable<BatchOffer["selection"]>;
type Item = { id: string; receipt: string; signIn: () => void };

export function mountGuestBatchPlans(
  host: HTMLElement,
  guest?: Item,
  initial?: Choice,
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
  const email = document.createElement("input"),
    code = document.createElement("input");
  email.type = "email";
  email.autocomplete = "email";
  email.maxLength = 254;
  email.autocapitalize = "off";
  code.type = "text";
  code.autocomplete = "one-time-code";
  code.inputMode = "numeric";
  code.maxLength = 6;
  code.pattern = "[0-9]{6}";
  for (const [field, label] of [
    [email, uiText("Email address")],
    [code, uiText("6-digit code")],
  ] as const) {
    field.required = true;
    field.placeholder = label;
    field.setAttribute("aria-label", label);
    field.setAttribute("data-ph-no-capture", "");
  }
  const fields = document.createElement("div");
  fields.className = "guest-buyer";
  const change = document.createElement("button");
  change.type = "button";
  change.textContent = uiText("Change email");
  const prompt = document.createElement("span");
  prompt.textContent = uiText("Check your email");
  const hint = document.createElement("div");
  hint.append(prompt, change);
  fields.append(email, hint, code);
  let previous: HTMLElement | null = null,
    overflow = "",
    active: Choice | undefined,
    checking = false,
    busy = false,
    armed = false,
    remaining = 0;
  let disposeGift: (() => void) | undefined;
  const close = () => {
    if (!dialog.open) return;
    dialog.close();
    document.body.style.overflow = overflow;
    if (previous?.isConnected) previous.focus({ preventScroll: true });
  };
  const undo = async () => {
    if (armed) {
      await returnToFirstDraft();
      armed = false;
    }
  };
  const dismiss = async () => {
    if (busy || !dialog.open) return;
    const offer = !checking;
    close();
    await undo().catch(() => {});
    if (guest && offer)
      disposeGift = showFeedbackGift(
        host.parentElement ?? document.body,
        guest,
      );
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
  const mode = (verify: boolean) => {
    checking = verify;
    code.value = "";
    email.hidden = verify;
    hint.hidden = code.hidden = !verify;
    status.hidden = true;
    const button = find(".al-buy");
    if (active?.mode !== "once") {
      button.textContent = uiText(
        verify ? "Verify code" : "Continue with email",
      );
      button.removeAttribute("aria-label");
    }
  };
  list.addEventListener("seller-selection", (event) => {
    active = (event as CustomEvent<Choice>).detail;
    mode(false);
  });
  change.onclick = (event) => {
    mode(false);
    if (event.detail === 0) email.focus({ preventScroll: true });
  };
  for (const input of [email, code])
    input.onkeydown = (e) => {
      if (e.key === "Enter" && !e.isComposing) {
        e.preventDefault();
        find(".al-buy").click();
      }
    };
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
      const address = email.value.trim().toLowerCase();
      if (checking ? !code.reportValidity() : !email.reportValidity()) return;
      busy = true;
      const closeButton = dialog.querySelector("button")!;
      closeButton.disabled = true;
      email.readOnly = code.readOnly = true;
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
            current.owner
          )
            throw Error();
        }
        if (interval === "once") {
          if (id !== "credits_10" && id !== "credits_30") throw Error();
          await undo();
          const url = await startGuestPack({
            id,
            email: address,
            itemId: guest?.id,
          });
          if (dialog.open) window.location.assign(url);
          return;
        }
        if (readGuestPack()) {
          fail(uiText("Check your balance before paying again."));
          return;
        }
        if (!checking) {
          if (guest) {
            await beginPhotoFirstSignIn(
              guest.id,
              !remaining,
              false,
              remaining
                ? { continue: true, selection: { id, mode: interval } }
                : undefined,
            );
            armed = true;
            await setPhotoFirstAuth("email", address);
          } else {
            const url = new URL(location.href);
            url.searchParams.set("plans", "1");
            url.searchParams.set("interval", interval);
            url.searchParams.set("selection", id);
            history.replaceState(history.state, "", url);
          }
          await requestMagicLink(address);
          if (!dialog.open) return;
          mode(true);
          heading.focus({ preventScroll: true });
          return;
        }
        const session = await verifyEmailOtp(address, code.value);
        if (!dialog.open || session.user.email?.toLowerCase() !== address)
          return;
        if (guest) await claimPhotoFirstSignIn(session.user, "email");
        await recoverWebPacks(session).catch(() => false);
        armed = false;
        // Signing in never charges or spends a seller's existing balance. The
        // member checkout restores the exact choice after checking entitlements.
        window.location.replace(
          remaining
            ? "/app"
            : "/app?plans=1&selection=" + id + "&interval=" + interval,
        );
      } catch (error) {
        if (!dialog.open) return;
        const reason = (error as { code?: string })?.code;
        if (reason === "already_paid") {
          window.location.reload();
          return;
        }
        fail(
          reason === "purchase_exists" || reason === "checkout_pending"
            ? uiText("Check your balance before paying again.")
            : interval === "once"
              ? getBillingCopy(locale).checkoutError
              : checking
                ? uiText(
                    "That code could not be verified. Try again or request a new code.",
                  )
                : uiText("Could not send a code. Try again."),
        );
      } finally {
        busy = false;
        closeButton.disabled = false;
        email.readOnly = code.readOnly = false;
      }
    },
  );
  find(".al-benefits").remove();
  find(".al-buy").before(fields);
  if (initial?.id === "pro" || initial?.id === "credits_30")
    list
      .querySelector<HTMLButtonElement>('.al-row[value="' + initial.id + '"]')
      ?.click();
  if (guest) {
    const login = document.createElement("button");
    login.type = "button";
    login.className = "guest-login";
    login.textContent = uiText("Sign in");
    login.onclick = () => {
      if (!busy) {
        close();
        guest.signIn();
      }
    };
    find(".mobile-paywall-body").append(login);
  }
  return {
    show(count: number) {
      if (dialog.open || !dialog.isConnected) return;
      remaining = count;
      find(".mobile-paywall-brand").textContent = count
        ? copy.continueBatch
        : "AutoLister";
      heading.textContent = count
        ? copy.remaining(count)
        : uiText("Choose a plan");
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
      close();
      disposeGift?.();
      dialog.remove();
    },
  };
}
