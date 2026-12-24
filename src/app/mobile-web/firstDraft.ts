import { trackMobileEvent } from "./analytics";
import { guestModelToken } from "./guestModelApi";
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

function validFront(front: unknown) {
  const verified =
    typeof front === "string" &&
    front.length <= 2700000 &&
    front.length % 4 === 0 &&
    front.startsWith("/9j/") &&
    /^[a-zA-Z0-9+/]+={0,2}$/.test(front);
  return verified ? front : undefined;
}

// Both records may arrive together, or a Unicode character may span chunks.
export async function readFirstResponse(response: Response) {
  if (
    !response.body ||
    !response.headers.get("content-type")?.startsWith("application/x-ndjson")
  ) {
    return { value: await response.json(), photo: undefined };
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  async function record(max: number) {
    for (;;) {
      const end = buffer.indexOf("\n");
      if (end > max || (end < 0 && buffer.length > max))
        throw Error("Oversized draft response");
      if (end >= 0) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 1);
        return JSON.parse(line);
      }
      const { value, done } = await reader.read();
      if (done) throw Error("Incomplete draft response");
      buffer += decoder.decode(value, { stream: true });
    }
  }
  const close = () => void reader.cancel().catch(() => {});
  try {
    const value = await record(32000);
    const photo = record(2700100)
      .then((row) => validFront(row.front))
      .catch(() => undefined)
      .finally(close);
    return { value, photo };
  } catch (error) {
    close();
    throw error;
  }
}

export async function tryFirstDraft(
  photos: PendingPhoto[],
  signal: AbortSignal,
  workspaceItemId: string,
  mode: "single" | "batch",
  includeFront: boolean,
) {
  const language = getUiLocale();
  if (photos.reduce((sum, p) => sum + p.blob.size, 0) > 2399900) return null;
  void trackMobileEvent("first_draft_step", {
    entryPoint: "requested",
    workspaceItemId,
    mode,
  });
  const data = await Promise.all(photos.map(encode));
  const modelToken =
    includeFront && mode === "single"
      ? guestModelToken(workspaceItemId)
      : undefined;
  includeFront = !!modelToken;
  const response = await fetch("/api/first-draft", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Autolister-Trial": workspaceItemId,
      ...(modelToken ? { "X-Autolister-Model": modelToken } : {}),
      ...(includeFront &&
      typeof ReadableStream !== "undefined" &&
      "body" in Response.prototype
        ? { Accept: "application/x-ndjson" }
        : {}),
    },
    body: JSON.stringify({
      photos: data,
      language,
      ...(includeFront ? { includeFront: true } : {}),
    }),
    cache: "no-store",
    credentials:
      window.__AUTOLISTER_MOBILE_WEB_CONFIG__?.protectedPreview &&
      location.hostname.endsWith(".vercel.app")
        ? "same-origin"
        : "omit",
    signal,
    redirect: "error",
  });
  if (!response.ok) {
    if (response.status === 429)
      void trackMobileEvent("first_draft_step", {
        entryPoint: "limit",
        workspaceItemId,
      });
    return null;
  }
  const { value, photo } = await readFirstResponse(response);
  const { title, description, receipt, front } = value;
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
  const draft: FirstDraft = {
    title,
    description,
    receipt,
    language,
    ...(includeFront && validFront(front) ? { front } : {}),
  };
  return { draft, photo: includeFront ? photo : undefined };
}

export function updateFirstPhoto(
  article: HTMLElement,
  front?: string,
  pending = false,
) {
  const slot = article.querySelector<HTMLElement>("[data-first-photo]")!;
  slot.replaceChildren();
  slot.hidden = !front && !pending;
  if (pending) {
    const label = document.createElement("span");
    label.textContent = uiText("Preparing model photo…");
    slot.append(label);
  }
  if (front) {
    const link = document.createElement("a");
    link.href = "data:image/jpeg;base64," + front;
    link.download = "autolister-front.jpg";
    const photo = document.createElement("img");
    photo.alt = uiText("AI model photo");
    photo.src = link.href;
    link.append(photo, uiText("Download"));
    slot.append(link);
  }
}

export function mountFirstDraft(
  section: HTMLElement,
  result: FirstDraft,
  proceed: (next: boolean) => void,
  discard: () => void,
  workspaceItemId: string,
) {
  const article = document.createElement("article");
  article.className = "first-draft-result";
  article.innerHTML = `
 <div class="first-draft-heading"><img alt=""><h1 tabindex="-1"></h1></div>
 <div data-first-photo role="status" hidden></div>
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
  updateFirstPhoto(article, result.front);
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
        void trackMobileEvent("first_draft_step", {
          entryPoint: "copied",
          workspaceItemId,
          field,
        });
        setTimeout(() => (copy.textContent = uiText("Copy")), 2200);
      } else {
        void trackMobileEvent("first_draft_step", {
          entryPoint: "copy_failed",
          workspaceItemId,
          field,
        });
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
