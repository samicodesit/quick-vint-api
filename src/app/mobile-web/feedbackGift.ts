import { fetchMobileJson } from "./api";
import "../../styles/feedback-gift.css";
import { getUiLocale, uiText } from "./ui";

type Audience = { owner: string } | { receipt: string; signIn: () => void };
const endpoint = "/api/user/web-feedback";
const seen = new Set<string>();
const key = (id: string) => "autolister.web.feedback.v1." + id;
function hasSeen(id: string) {
  if (seen.has(id)) return true;
  try {
    return localStorage.getItem(key(id)) === "1";
  } catch {
    return false;
  }
}
function mark(id: string) {
  seen.add(id);
  try {
    localStorage.setItem(key(id), "1");
  } catch {}
}

const present = `<svg class="gift-art" viewBox="0 0 260 111" aria-hidden="true">
<defs>
<linearGradient id="box-ink" x1="0" x2="1" y1="0" y2="1"><stop stop-color="#237254"/><stop offset="1" stop-color="#0c352c"/></linearGradient>
<linearGradient id="gold-fold"><stop stop-color="#eaa040"/><stop offset=".5" stop-color="#ffe8a0"/><stop offset="1" stop-color="#f2ad3e"/></linearGradient>
</defs>
<g class="gift-sparks">
<path fill="#f3a836" d="M56 19q1 8 9 10-8 1-9 10-1-9-9-10 8-2 9-10M207 58q1 6 8 8-7 1-8 8-1-7-8-8 7-2 8-8"/>
<path fill="#28785c" d="M183 9q1 5 6 6-5 1-6 7-1-6-6-7 5-1 6-6M74 66q1 6 7 7-6 1-7 7-1-6-7-7 6-1 7-7"/>
<g fill="none" stroke-width="4" stroke-linecap="round"><path stroke="#64bfa1" d="M24 60l7 3M85 16l2 5M221 26l-5 6"/><path stroke="#ee8160" d="M77 46l-6-3M191 85l-3 5M235 50l-5 1"/><path stroke="#edb845" d="M42 84q7-8 11 0M184 47q-1-8 7-9"/></g>
<circle fill="#e9936a" cx="30" cy="35" r="2.6"/><circle fill="#579f84" cx="223" cy="82" r="2.5"/>
</g>
<ellipse cx="130" cy="100" rx="38" ry="3" fill="#164833" opacity=".09"/>
<g class="gift-box"><g transform="rotate(-7 130 63)">
<rect x="94" y="46" width="72" height="51" rx="7" fill="url(#box-ink)"/>
<path fill="url(#gold-fold)" d="M123 49h14v48h-14z"/>
<path fill="#062c21" opacity=".4" d="M94 51h72v9H94z"/>
<path d="M130 38C125 22 107 7 102 21Q98 35 130 38Z" fill="#ffdd86" stroke="#e9a23c" stroke-width="3"/>
<path d="M130 38C135 22 153 7 158 21Q163 35 130 38Z" fill="#ffdc7f" stroke="#edac43" stroke-width="3"/>
<path d="M124 35Q104 33 105 24Q114 25 124 35M136 35Q156 33 155 24Q146 25 136 35" fill="#b97024"/>
<rect x="89" y="36" width="82" height="19" rx="5" fill="#287a5a"/>
<rect x="121" y="36" width="18" height="19" fill="url(#gold-fold)"/>
<rect x="123" y="30" width="14" height="9" rx="4" fill="url(#gold-fold)"/>
<g transform="rotate(18 148 67)"><path d="M131 44Q155 41 150 63" fill="none" stroke="#efcc77" stroke-width="1.5"/><rect x="139" y="58" width="22" height="23" rx="5" fill="#fffdf4"/><path transform="translate(139 59) scale(.68)" fill="#111315" fill-rule="evenodd" d="M15.05 3.74Q16 2.05 16.95 3.74L20.45 10.36L28.28 11.48Q30.05 11.74 28.8 13.04L23.18 18.83L25.03 27.5Q25.4 29.26 23.82 28.46L19.52 26.22L17.45 20.86H14.55L12.48 26.22L8.18 28.46Q6.6 29.26 6.97 27.5L8.82 18.83L3.2 13.04Q1.95 11.74 3.72 11.48L11.55 10.36ZM15.22 15.53L14.2 18.03H17.8L16.78 15.53Z"/></g>
</g></g></svg>`;

async function submit(audience: Audience, feedback: string) {
  const member = "owner" in audience;
  const init: RequestInit = {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      feedback,
      locale: getUiLocale(),
      ...(!member ? { receipt: audience.receipt } : {}),
    }),
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(10000),
  };
  if (member)
    return fetchMobileJson<{ status: string }>(endpoint, init, {
      expectedUserId: audience.owner,
    });
  const response = await fetch(endpoint, { ...init, credentials: "omit" });
  if (!response.ok) throw Error();
  return response.json() as Promise<{ status: string }>;
}
export function showFeedbackGift(root: HTMLElement, audience: Audience) {
  const member = "owner" in audience;
  const id = member ? audience.owner : "guest";
  if (
    !root.isConnected ||
    hasSeen(id) ||
    hasSeen("guest") ||
    document.querySelector("dialog[open]")
  )
    return;
  const previous = document.activeElement;
  const dialog = document.createElement("dialog");
  dialog.className = "feedback-gift";
  dialog.setAttribute("aria-labelledby", "feedback-title");
  dialog.setAttribute("aria-describedby", "feedback-terms");
  dialog.innerHTML = `<button type="button" class="gift-close" aria-label="${uiText("Close")}">×</button>${present}
 <h2 id="feedback-title" autofocus tabindex="-1">${uiText("5 free listings")}</h2>
 <form novalidate>
 <label for="feedback-text">${uiText("What’s one thing we could do better?")}</label>
 <textarea id="feedback-text" maxlength="600" dir="auto" required rows="3" aria-describedby="feedback-error" data-ph-no-capture></textarea>
 <div role="alert" id="feedback-error"></div>
 <button type="submit" class="gift-submit">${uiText("Send feedback")}</button>
 </form><p id="feedback-terms">${uiText("We’ll add 5 credits if we approve your feedback.")}</p>
 <button type="button" class="gift-skip">${uiText("No thanks")}</button>`;
  const heading = dialog.querySelector("h2")!;
  const form = dialog.querySelector("form")!;
  const send = form.querySelector("button")!;
  const input = form.querySelector("textarea")!;
  const error = form.querySelector<HTMLElement>("[role=alert]")!;
  const skip = dialog.querySelector<HTMLButtonElement>(".gift-skip")!;
  const note = dialog.querySelector("p")!;
  let busy = false,
    done = false;
  const close = (dismiss = true) => {
    if (!dialog.open) return;
    dialog.close();
    dialog.remove();
    if (previous instanceof HTMLElement && previous.isConnected)
      previous.focus({ preventScroll: true });
    if (dismiss && member && !busy && !done)
      void fetchMobileJson(
        endpoint,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ dismiss: true }),
          keepalive: true,
          signal: AbortSignal.timeout(6000),
        },
        { expectedUserId: audience.owner },
      ).catch(() => {});
  };
  dialog.querySelector<HTMLButtonElement>(".gift-close")!.onclick =
    skip.onclick = () => close();
  dialog.oncancel = (event) => {
    event.preventDefault();
    close();
  };
  dialog.onclick = (event) => {
    if (event.target !== dialog) return;
    const b = dialog.getBoundingClientRect();
    if (
      event.clientX < b.left ||
      event.clientX > b.right ||
      event.clientY < b.top ||
      event.clientY > b.bottom
    )
      close();
  };
  input.oninput = () => {
    error.textContent = "";
    input.removeAttribute("aria-invalid");
  };
  form.onsubmit = async (event) => {
    event.preventDefault();
    if (busy || done) return;
    const text = input.value.trim();
    if (
      text.length < 4 ||
      new Set(text.toLowerCase().match(/\p{L}/gu)).size < 3
    ) {
      error.textContent = uiText("Please add a little more detail.");
      input.setAttribute("aria-invalid", "true");
      return;
    }
    busy = true;
    send.disabled = true;
    input.readOnly = true;
    send.textContent = uiText("Sending…");
    try {
      const result = await submit(audience, text);
      if (!dialog.open) return;
      if (result?.status !== "submitted" && result?.status !== "already")
        throw Error();
      done = true;
      heading.textContent = uiText("Thanks for your feedback!");
      note.textContent = member
        ? result.status === "already"
          ? uiText("You’ve already sent feedback.")
          : uiText("We’ll review your suggestion.")
        : uiText("Sign in to receive your gift if approved.");
      form.hidden = true;
      skip.className = "gift-submit";
      skip.textContent = member ? uiText("Got it") : uiText("Sign in");
      skip.onclick = () => {
        close();
        if (!member) audience.signIn();
      };
      heading.focus({ preventScroll: true });
    } catch {
      error.textContent = uiText("Couldn’t send feedback. Try again.");
      busy = false;
      send.disabled = false;
      input.readOnly = false;
      send.textContent = uiText("Send feedback");
    }
  };
  root.append(dialog);
  dialog.showModal();
  mark(id);
  heading.focus({ preventScroll: true });
  return () => close(false);
}
