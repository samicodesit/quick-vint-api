import "../../styles/photo-first-entry.css";
import { prepareMobileImage } from "./imagePreparation";
import { uiFormat, uiText } from "./ui";
import { DRAFT_LIMITS } from "./draftContracts";
import { batchEntryCopy } from "./batchEntryCopy";
import { mountGuestBatchPlans } from "./guestBatchPlans";
import { mountGuestModel } from "./guestModel";
import { hasGuestModel } from "./guestModelApi";
import { firstItemPhotos, mountPhotoFirstBatch } from "./photoFirstBatch";
import { trackMobileEvent } from "./analytics";
import { mountFirstDraft, tryFirstDraft, updateFirstPhoto } from "./firstDraft";
import {
  addPendingPhotos,
  beginPhotoFirstSignIn,
  pendingPhotoFirst,
  saveFirstDraft,
  saveFirstFront,
  discardFirstDraft,
  removePendingPhoto,
  replacePendingBatch,
  switchPendingMode,
  type PendingPhoto,
} from "./photoFirstStorage";

export async function mountPhotoFirstEntry(
  before: HTMLElement,
  signInButton: HTMLButtonElement,
  signIn: (source: "header" | "generate" | "save" | "next") => void,
) {
  const saved = await pendingPhotoFirst();
  const copy = batchEntryCopy();
  const section = document.createElement("section");
  section.className = "photo-first-entry";
  section.dataset.photoFirstEntry = "";
  section.setAttribute("aria-labelledby", "photo-first-title");
  section.innerHTML = `
    <h1 id="photo-first-title"></h1>
    <div class="photo-first-mode" role="group">
      <button type="button" data-photo-first-mode="single"></button>
      <button type="button" data-photo-first-mode="batch"></button>
    </div>
    <p class="photo-first-disclosure" hidden></p>
    <ul class="photo-first-photos" aria-label="${uiText("Item photos")}"></ul>
    <div class="photo-first-picker">
      <label class="photo-first-library">
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="m22 13-1.296-1.296a2.41 2.41 0 0 0-3.408 0L11 18M4 8H3a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-1"/>
          <rect x="6" y="2" width="16" height="16" rx="2"/>
          <circle cx="11" cy="7" r="1"/>
        </svg>
        <span data-photo-first-picker-label></span>
        <input type="file" accept="image/*" multiple>
      </label>
      <label class="photo-first-camera">
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3z"/>
          <circle cx="12" cy="13" r="3"/>
        </svg>
        <span data-photo-first-camera-label></span>
        <input type="file" accept="image/*" capture="environment">
      </label>
    </div>
    <p role="status" class="mobile-form-status" data-photo-first-status></p>
    <div class="photo-first-model" hidden>
      <button type="button" data-guest-preview hidden><img alt="" width="28" height="36"></button>
      <button type="button" role="switch" aria-checked="false">
        <img src="/images/user-model-female.webp" alt="" width="28" height="36">
        <span><span data-guest-label aria-live="polite"></span><small></small></span><i aria-hidden="true"></i>
      </button>
    </div>
    <button type="button" class="mobile-primary-button" data-photo-first-generate hidden></button>
  `;
  before.before(section);
  const find = <T extends HTMLElement = HTMLElement>(selector: string) =>
    section.querySelector<T>(selector)!;
  const generate = find<HTMLButtonElement>("[data-photo-first-generate]");
  const modes = find(".photo-first-mode");
  modes.setAttribute("aria-label", uiText("Processing mode"));
  const singleButton = find<HTMLButtonElement>(
    '[data-photo-first-mode="single"]',
  );
  const batchButton = find<HTMLButtonElement>(
    '[data-photo-first-mode="batch"]',
  );
  singleButton.textContent = copy.single;
  batchButton.textContent = copy.batch;
  const disclosure = find(".photo-first-disclosure");
  disclosure.textContent = copy.disclosure;
  const model = mountGuestModel(find(".photo-first-model"), run);
  const photos = find<HTMLUListElement>(".photo-first-photos");
  const status = find("[data-photo-first-status]");
  const inputs = section.querySelectorAll<HTMLInputElement>("input");
  find("#photo-first-title").textContent = uiText("Add photos");
  find("[data-photo-first-picker-label]").textContent = uiText("Choose photos");
  find("[data-photo-first-camera-label]").textContent = uiText("Take photo");
  generate.textContent = uiText("Generate draft");
  let item = saved?.owner || !saved?.photos.length ? null : saved;
  let batch = !!item?.batch;
  let busy = false;
  let disposed = false;
  const previews = new Map<string, string>();
  const preview = (photo: PendingPhoto) => {
    let url = previews.get(photo.id);
    if (!url) {
      url = URL.createObjectURL(photo.blob);
      previews.set(photo.id, url);
    }
    return url;
  };
  let request: AbortController | undefined;
  let article: HTMLElement | undefined;
  let photoPending: Promise<string | undefined> | undefined;
  let stopWatchingResult: (() => void) | undefined;
  let plans: ReturnType<typeof mountGuestBatchPlans> | undefined;
  let showPlans = false;
  const editor = mountPhotoFirstBatch(
    section,
    preview,
    (photos, groups) =>
      void run(async () => {
        item = await replacePendingBatch(item, photos, groups);
      }),
    (message) => (status.textContent = message),
  );
  const changeMode = (mode: "single" | "batch") => {
    if (busy || disposed || batch === (mode === "batch")) return;
    if (!item) {
      batch = mode === "batch";
      status.textContent = "";
      render();
      return;
    }
    void run(async () => {
      item = await switchPendingMode(item!, mode);
      batch = !!item.batch;
    });
  };
  singleButton.onclick = () => changeMode("single");
  batchButton.onclick = () => changeMode("batch");
  const proceed = (next: boolean) =>
    void run(async () => {
      if (!item || (!item.result && !item.batch)) return;
      if (item.batch && !item.result && !photos.hidden)
        throw new Error(copy.finishGrouping);
      await beginPhotoFirstSignIn(item.id, next);
      if (!disposed) signIn(next ? "next" : "save");
    });
  const discard = () =>
    void run(async () => {
      if (!item?.result) return;
      const saved = await discardFirstDraft(item.id);
      if (saved) throw new Error(uiText("This item changed."));
      void trackMobileEvent("first_draft_step", {
        entryPoint: "removed",
        workspaceItemId: item.id,
      });
      stopWatchingResult?.();
      request?.abort();
      photoPending = undefined;
      item = null;
      plans?.dispose();
      plans = undefined;
      article?.remove();
      article = undefined;
      delete section.dataset.showFirstDraft;
      section.setAttribute("aria-labelledby", "photo-first-title");
      find("#photo-first-title").tabIndex = -1;
      find("#photo-first-title").focus({ preventScroll: true });
    });

  function render() {
    if (disposed || article) return;
    const groups = item?.batch?.groups || [];
    modes.hidden =
      !!item?.result ||
      !!groups.length ||
      (item?.photos.length || 0) > DRAFT_LIMITS.photos;
    singleButton.setAttribute("aria-pressed", String(!batch));
    batchButton.setAttribute("aria-pressed", String(batch));
    disclosure.hidden = !batch || !!item?.result;
    const currentIds = new Set(item?.photos.map((photo) => photo.id));
    for (const [id, url] of previews) {
      if (currentIds.has(id)) continue;
      URL.revokeObjectURL(url);
      previews.delete(id);
    }
    photos.replaceChildren();
    editor.render(item);
    // mountFirstDraft reads the leading thumbnail as its cover.
    const shown = !item
      ? []
      : item.result
        ? firstItemPhotos(item)
        : batch
          ? []
          : item.photos;
    for (const photo of shown) {
      const row = document.createElement("li");
      const image = document.createElement("img");
      image.alt = uiText("Item photo");
      image.src = preview(photo);
      const remove = document.createElement("button");
      remove.type = "button";
      remove.setAttribute("aria-label", uiText("Remove photo"));
      const mark = document.createElement("span");
      mark.setAttribute("aria-hidden", "true");
      mark.textContent = "×";
      remove.append(mark);
      remove.addEventListener("click", () => {
        void run(async () => {
          if (!item) return;
          const next = await removePendingPhoto(item.id, photo.id);
          if (next?.owner || next?.batch || (next && next.id !== item.id))
            throw new Error(uiText("This item changed."));
          item = next?.photos.length ? next : null;
        });
      });
      row.append(image, remove);
      photos.append(row);
    }
    photos.hidden = !photos.childElementCount;
    if (item?.result) {
      const workspaceItemId = item.id;
      article = mountFirstDraft(
        section,
        item.result,
        proceed,
        discard,
        workspaceItemId,
      );
      if (photoPending) {
        const view = article;
        const receipt = item.result.receipt;
        updateFirstPhoto(view, undefined, true);
        const current = () =>
          !disposed &&
          article === view &&
          view.isConnected &&
          item?.result?.receipt === receipt;
        void photoPending.then(async (front) => {
          if (!current()) return;
          if (front) {
            const saved = await saveFirstFront(
              workspaceItemId,
              receipt,
              front,
            ).catch(() => false);
            if (!current()) return;
            if (!saved) front = undefined;
          }
          updateFirstPhoto(view, front);
          void trackMobileEvent("first_draft_step", {
            entryPoint: front ? "photo_ready" : "no_photo",
            workspaceItemId,
          });
        });
        photoPending = undefined;
      }
      const title = article.querySelector<HTMLElement>(
        '[data-first-field="title"] p',
      )!;
      if (typeof IntersectionObserver !== "undefined") {
        let watching = true;
        const check = () => {
          if (
            !watching ||
            document.hidden ||
            !title.isConnected ||
            document.querySelector("dialog[open]")
          )
            return;
          const box = title.getBoundingClientRect();
          if (!box.height || box.bottom <= 0 || box.top >= window.innerHeight)
            return;
          stopWatchingResult?.();
          void trackMobileEvent("first_draft_step", {
            entryPoint: "visible",
            workspaceItemId,
          });
        };
        const observer = new IntersectionObserver(check);
        observer.observe(title);
        document.addEventListener("visibilitychange", check);
        document.addEventListener("close", check, true);
        stopWatchingResult = () => {
          watching = false;
          observer.disconnect();
          document.removeEventListener("visibilitychange", check);
          document.removeEventListener("close", check, true);
        };
      }
      section.setAttribute("aria-labelledby", "first-result-title");
      article.querySelector("h1")!.id = "first-result-title";
      plans = mountGuestBatchPlans(section, {
        id: item.id,
        receipt: item.result.receipt,
        signIn: () => proceed(false),
      });
      if (!groups.length) {
        find<HTMLButtonElement>("[data-first-next]").onclick = () =>
          plans?.show(0);
      }
      if (groups.length === 1) {
        find("[data-first-next]").hidden = true;
        find("[data-first-save]").className = "mobile-primary-button";
      }
      if (groups.length > 1) {
        const remaining = groups.length - 1;
        const next = find<HTMLButtonElement>("[data-first-next]");
        next.textContent = copy.continueBatch;
        find("[data-first-save]").hidden = true;
        next.onclick = () => plans?.show(remaining);
        find<HTMLButtonElement>("[data-first-delete]").onclick = () => {
          if (
            item &&
            confirm(
              uiFormat(
                "Delete {0} items and {2} photos? This cannot be undone.",
                [groups.length, 0, item.photos.length],
              ),
            )
          )
            discard();
        };
        if (showPlans) {
          showPlans = false;
          plans.show(remaining);
        }
      }
    }
    model.render(!batch && !photos.hidden, item?.id || "", article);
    generate.hidden = !item || !!item.result || (batch && !photos.hidden);
    generate.textContent =
      groups.length > 1 ? uiText("Generate drafts") : uiText("Generate draft");
  }

  async function run(task: () => Promise<void>) {
    if (busy || disposed) return;
    busy = true;
    status.textContent = "";
    const focused = document.activeElement;
    const keyboard =
      focused instanceof HTMLElement && focused.matches(":focus-visible");
    const controls = Array.from(
      section.querySelectorAll<HTMLButtonElement | HTMLInputElement>(
        "button:enabled, input:enabled",
      ),
    );
    controls.push(signInButton);
    controls.forEach((control) => (control.disabled = true));
    try {
      await task();
    } catch (error) {
      const storageFailure =
        (error instanceof DOMException &&
          [
            "UnknownError",
            "QuotaExceededError",
            "DataCloneError",
            "SecurityError",
            "InvalidStateError",
          ].includes(error.name)) ||
        (error instanceof Error &&
          /object store|indexeddb|preparing blob/i.test(error.message));
      if (storageFailure) {
        void trackMobileEvent("first_draft_step", {
          entryPoint: "storage_failed",
          mode: batch ? "batch" : "single",
        });
        status.textContent =
          error.name === "QuotaExceededError"
            ? uiText(
                "This browser's storage is full. Delete unused items or photos, then try again.",
              )
            : uiText(
                "This browser could not save your drafts. Allow site storage and try again.",
              );
      } else {
        status.textContent =
          error instanceof Error && !(error instanceof DOMException)
            ? error.message
            : uiText("Could not prepare your photos. Try again.");
      }
    } finally {
      busy = false;
      if (!disposed) {
        controls.forEach((control) => (control.disabled = false));
        render();
        if (keyboard && document.activeElement === document.body) {
          const target =
            focused.isConnected &&
            focused.getClientRects().length &&
            !focused.matches(":disabled")
              ? focused
              : section.querySelector<HTMLElement>(".photo-first-select") ||
                (generate.hidden ? inputs[0] : generate);
          target.focus({ preventScroll: true });
        }
      }
    }
  }
  for (const input of inputs) {
    input.addEventListener("change", () => {
      const chosen = Array.from(input.files || []);
      input.value = "";
      if (!chosen.length) return;
      void run(async () => {
        const limit = batch ? DRAFT_LIMITS.importPhotos : DRAFT_LIMITS.photos;
        if (chosen.length + (item?.photos.length || 0) > limit)
          throw new Error(
            batch
              ? uiText("Choose up to 100 photos per import.")
              : uiText("Choose up to 10 photos for one item."),
          );
        const prepared: PendingPhoto[] = [];
        for (const original of chosen) {
          if (disposed) return;
          if (batch)
            status.textContent =
              uiText("Preparing your photos…") +
              " " +
              (prepared.length + 1) +
              "/" +
              chosen.length;
          const result = await prepareMobileImage(original);
          URL.revokeObjectURL(result.previewUrl);
          prepared.push({ id: crypto.randomUUID(), blob: result.file });
        }
        if (disposed) return;
        item = batch
          ? await replacePendingBatch(
              item,
              [...(item?.photos || []), ...prepared],
              item?.batch?.groups || [],
            )
          : await addPendingPhotos(prepared);
        status.textContent = "";
      });
    });
  }
  const openFromHeader = () => {
    if (item?.result || item?.batch) return proceed(false);
    if (!item || !hasGuestModel(item.id)) return signIn("header");
    const id = item.id;
    void run(async () => {
      await beginPhotoFirstSignIn(id, false, false, undefined, true);
      if (!disposed) signIn("header");
    });
  };
  signInButton.addEventListener("click", openFromHeader);
  generate.addEventListener("click", () => {
    void run(async () => {
      if (!item || item.result || generate.hidden) return;
      if (
        window.__AUTOLISTER_MOBILE_WEB_CONFIG__?.firstDraftEnabled &&
        !item.armed
      ) {
        generate.textContent = uiText("Writing item description…");
        generate.setAttribute("aria-busy", "true");
        request = new AbortController();
        const started = Date.now();
        const workspaceItemId = item.id;
        const controller = request;
        const timer = setTimeout(() => controller.abort(), 165000);
        const hidden = () => {
          if (!document.hidden) return;
          document.removeEventListener("visibilitychange", hidden);
          void trackMobileEvent("first_draft_step", {
            entryPoint: "hidden_pending",
            workspaceItemId,
            elapsedMs: Date.now() - started,
          });
        };
        document.addEventListener("visibilitychange", hidden);
        const result = await tryFirstDraft(
          firstItemPhotos(item),
          request.signal,
          workspaceItemId,
          item.batch ? "batch" : "single",
          model.includePhoto(),
        ).catch(() => null);
        document.removeEventListener("visibilitychange", hidden);
        if (result?.photo) void result.photo.finally(() => clearTimeout(timer));
        else clearTimeout(timer);
        generate.removeAttribute("aria-busy");
        generate.textContent = uiText("Generate draft");
        if (disposed) return;
        if (result) {
          item = await saveFirstDraft(
            item.id,
            item.photos,
            result.draft,
            item.batch?.groups,
          ).catch((error) => {
            void trackMobileEvent("first_draft_step", {
              entryPoint: "save_failed",
              workspaceItemId,
            });
            throw error;
          });
          photoPending = result.photo;
          showPlans = (item.batch?.groups.length || 0) > 1;
          void trackMobileEvent("first_draft_step", {
            entryPoint: "ready",
            workspaceItemId,
            elapsedMs: Date.now() - started,
          });
          return;
        }
        void trackMobileEvent("first_draft_step", {
          entryPoint: request.signal.aborted ? "aborted" : "fallback",
          workspaceItemId,
          elapsedMs: Date.now() - started,
        });
      }
      await beginPhotoFirstSignIn(item.id);
      if (!disposed) signIn("generate");
    });
  });
  render();
  signInButton.hidden = false;
  return () => {
    disposed = true;
    model.dispose();
    request?.abort();
    stopWatchingResult?.();
    plans?.dispose();
    signInButton.hidden = true;
    signInButton.disabled = false;
    signInButton.removeEventListener("click", openFromHeader);
    previews.forEach((url) => URL.revokeObjectURL(url));
    previews.clear();
    section.remove();
  };
}
