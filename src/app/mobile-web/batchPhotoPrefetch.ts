import { getBrowserSession } from "./auth";
import { sourcePhotos, type Draft } from "./draftContracts";
import type { LocalDraftStore } from "./localDraftStore";
import {
  cleanupUploadSession,
  createMobileUploadSession,
  uploadPreparedPhotos,
} from "./uploadClient";

export async function savedPhotoFiles(
  store: Pick<LocalDraftStore, "photoFiles">,
  draft: Draft,
) {
  const blobs = await store.photoFiles(
    sourcePhotos(draft.photos).map((photo) => photo.id),
  );
  return blobs.map(
    (blob, index) =>
      new File([blob], `photo-${index}.jpg`, { type: "image/jpeg" }),
  );
}

function orderedSources(draft: Draft) {
  return JSON.stringify(
    sourcePhotos(draft.photos).map((photo) => [photo.id, photo.revision || 0]),
  );
}

/** Holds one temporary upload for the next item of an explicitly confirmed batch. */
export function createBatchPhotoPrefetch(
  userId: string,
  store: Pick<LocalDraftStore, "action" | "photoFiles">,
) {
  async function prepare(draftId: string, signal: AbortSignal) {
    const draft: Draft = await store.action("detail", { draftId });
    const photos = sourcePhotos(draft.photos);
    if (
      signal.aborted ||
      draft.state !== "draft" ||
      ["running", "pending"].includes(draft.operation_state) ||
      !photos.length ||
      photos.some((photo) => photo.status !== "ready")
    )
      return;
    const signature = orderedSources(draft);
    const files = await savedPhotoFiles(store, draft);
    // Local drafts can be edited in another tab while IndexedDB reads the blobs.
    // Validate the captured bytes still belong to this approved item before transfer.
    const latest: Draft = await store.action("detail", { draftId });
    if (
      signal.aborted ||
      latest.state !== "draft" ||
      ["running", "pending"].includes(latest.operation_state) ||
      latest.input_version !== draft.input_version ||
      orderedSources(latest) !== signature
    )
      return;
    const account = await getBrowserSession();
    if (account?.user.id !== userId || signal.aborted) return;
    const session = {
      ...createMobileUploadSession(account.access_token),
      userId,
    };
    const imageUrls = await uploadPreparedPhotos(session, files, signal);
    return {
      session,
      imageUrls,
      sources: orderedSources(draft),
      inputVersion: draft.input_version,
    };
  }

  let slot:
    | {
        draftId: string;
        createdAt: number;
        controller: AbortController;
        ready: ReturnType<typeof prepare>;
      }
    | undefined;

  function cancel() {
    const old = slot;
    if (!old) return;
    slot = undefined;
    old.controller.abort();
    void old.ready
      .then(
        (result) => result && cleanupUploadSession(result.session, "cancelled"),
      )
      .catch(() => undefined);
  }

  return {
    cancel,
    start(draftId: string) {
      if (slot?.draftId === draftId) return;
      cancel();
      const controller = new AbortController();
      // Failed prefetch leaves the normal upload and its retry rules available.
      const ready = prepare(draftId, controller.signal).catch(() => undefined);
      slot = { draftId, createdAt: Date.now(), controller, ready };
    },
    async claim(draft: Draft) {
      const current = slot;
      if (!current || current.draftId !== draft.id) return;
      const result = await current.ready;
      if (slot !== current) return;
      // The signed photo URLs expire one hour after signing.
      if (
        !result ||
        Date.now() - current.createdAt >= 55 * 60 * 1000 ||
        result.inputVersion !== draft.input_version ||
        result.sources !== orderedSources(draft)
      ) {
        cancel();
        return;
      }
      slot = undefined;
      return result;
    },
  };
}
