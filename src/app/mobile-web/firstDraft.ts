import { trackMobileEvent } from "./analytics";
import { copyListingField } from "./billing";
import { validDraftId } from "./draftContracts";
import type { FirstDraft, PendingPhoto } from "./photoFirstStorage";
import { getUiLocale, uiText, uiFormat } from "./ui";

function encode(photo: PendingPhoto) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1]);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(photo.blob);
  });
}

export async function tryFirstDraft(
  photos: PendingPhoto[],
  signal: AbortSignal,
): Promise<FirstDraft | null> {
  const language = getUiLocale();
  if (photos.reduce((sum, p) => sum + p.blob.size, 0) > 2399900) return null;
  void trackMobileEvent("first_draft_step", { entryPoint: "requested" });
  const data = await Promise.all(photos.map(encode));
  const response = await fetch("/api/first-draft", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ photos: data, language }),
    cache: "no-store",
    credentials:
      window.__AUTOLISTER_MOBILE_WEB_CONFIG__?.protectedPreview &&
      location.hostname.endsWith(".vercel.app")
        ? "same-origin"
        : "omit",
    signal,
    redirect: "error",
  });
  if (!response.ok) return null;
  const { title, description, receipt, front } = await response.json();
  if (
    typeof title !== "string" ||
    !title.trim() ||
    title.length > 200 ||
    typeof description !== "string" ||
    !description.trim() ||
    description.length > 2400 ||
    !validDraftId(receipt)
  )
    return null;
  const verified =
    typeof front === "string" &&
    front.length <= 2700000 &&
    front.length % 4 === 0 &&
    front.startsWith("/9j/") &&
    /^[a-zA-Z0-9+/]+={0,2}$/.test(front);
  return {
    title,
    description,
    receipt,
    language,
    ...(verified ? { front } : {}),
  };
}

export function mountFirstDraft(
  section: HTMLElement,
  result: FirstDraft,
  proceed: (next: boolean) => void,
  discard: () => void,
) {
  const article = document.createElement("article");
  article.className = "first-draft-result";
  article.innerHTML = `
 <div class="first-draft-heading"><img alt=""><h1 tabindex="-1"></h1></div>
 <div data-first-field="title"><div><h2></h2><button type="button" class="mobile-text-button"></button></div><p dir="auto"></p></div>
 <div data-first-field="description"><div><h2></h2><button type="button" class="mobile-text-button"></button></div><p dir="auto"></p></div>
 <div class="first-draft-actions">
 <button class="mobile-primary-button" type="button" data-first-next></button>
 <button class="mobile-text-button" type="button" data-first-save></button>
 </div>
 <button class="mobile-text-button" type="button" data-first-delete></button>`;
  const heading = article.querySelector("h1")!;
  heading.textContent = uiText("Ready to copy");
  const image = article.querySelector("img")!;
  image.src = section.querySelector<HTMLImageElement>(
    ".photo-first-photos img",
  )!.src;
  if (result.front) {
    const link = document.createElement("a");
    link.href = "data:image/jpeg;base64," + result.front;
    link.download = "autolister-front.jpg";
    const photo = document.createElement("img");
    photo.alt = uiText("AI model photo");
    photo.src = link.href;
    photo.style.cssText =
      "width:92px;height:138px;border-radius:10px;object-fit:cover";
    link.style.cssText =
      "display:flex;align-items:center;gap:12px;padding:4px 0 16px";
    link.append(photo, uiText("Download"));
    heading.parentElement!.after(link);
  }
  for (const field of ["title", "description"] as const) {
    const block = article.querySelector('[data-first-field="' + field + '"]')!;
    const copy = block.querySelector("button")!;
    const text = block.querySelector("p")!;
    text.textContent = result[field];
    block.querySelector("h2")!.textContent =
      field === "title" ? uiText("Title") : uiText("Description");
    copy.setAttribute(
      "aria-label",
      field === "title" ? uiText("Copy title") : uiText("Copy description"),
    );
    copy.setAttribute("aria-live", "polite");
    copy.textContent = uiText("Copy");
    copy.onclick = async () => {
      if (await copyListingField(field, result[field])) {
        copy.textContent = uiText("Copied");
        copy.dispatchEvent(
          new CustomEvent("mobile-copy-complete", { bubbles: true }),
        );
        void trackMobileEvent("first_draft_step", { entryPoint: "copied" });
        setTimeout(() => (copy.textContent = uiText("Copy")), 2200);
      } else {
        const range = document.createRange();
        range.selectNodeContents(text);
        window.getSelection()?.removeAllRanges();
        window.getSelection()?.addRange(range);
        copy.textContent = uiText("Could not copy. Try again.");
      }
    };
  }
  function bind(selector: string, label: string, callback: () => void) {
    const button = article.querySelector<HTMLButtonElement>(selector)!;
    button.textContent = label;
    button.onclick = callback;
  }
  bind("[data-first-next]", uiText("Add next item"), () => proceed(true));
  bind("[data-first-save]", uiText("Save draft"), () => proceed(false));
  bind("[data-first-delete]", uiText("Delete"), () => {
    if (
      confirm(
        uiFormat("Delete “{0}” and {1} photos? This cannot be undone.", [
          result.title,
          section.querySelectorAll(".photo-first-photos img").length,
        ]),
      )
    )
      discard();
  });
  section.append(article);
  section.dataset.showFirstDraft = "";
  heading.focus({ preventScroll: true });
  if (heading.getBoundingClientRect().top < 0)
    heading.scrollIntoView({ block: "start" });
  return article;
}
