import { getBrowserSession } from "./auth";
import { sourcePhotos, type Draft } from "./draftContracts";
import {
  cleanupUploadSession,
  createMobileUploadSession,
  uploadPreparedPhotos,
} from "./uploadClient";
import { uiText } from "./ui";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  // A cancelled picker or failed preflight can finish before the uploader starts listening.
  void promise.catch(() => undefined);
  return { promise, resolve, reject };
}

/** One picker submission. Only an explicit single-item generation uses this receipt. */
export function quickPhotoTransfer(
  userId: string,
  draftId: string,
  ids: string[],
  authorize: () => Promise<boolean>,
) {
  // V2 signs URLs for one hour. Leave room for admission and provider image reads.
  const usableUntil = Date.now() + 55 * 60 * 1000;
  const controller = new AbortController();
  const slots = ids.map(() => ({
    file: deferred<File>(),
    saved: deferred<void>(),
  }));
  const stopped = () => new Error(uiText("The request was cancelled."));
  let claimed = false;
  const ready = (async () => {
    if (!(await authorize()) || controller.signal.aborted) throw stopped();
    const account = await getBrowserSession();
    if (account?.user.id !== userId || controller.signal.aborted)
      throw stopped();
    const session = {
      ...createMobileUploadSession(account.access_token),
      userId,
    };
    const imageUrls = await uploadPreparedPhotos(
      session,
      slots.map((s) => s.file.promise),
      controller.signal,
    );
    return { session, imageUrls };
  })();
  void ready.catch(() => undefined);
  return {
    draftId,
    ready,
    prepared(index: number, file: File) {
      slots[index].file.resolve(file);
    },
    previousSaved(index: number) {
      return slots[index - 1]?.saved.promise;
    },
    saved(index: number) {
      slots[index].saved.resolve();
    },
    async claim(draft: Draft, owner: string) {
      const result = await ready;
      if (Date.now() >= usableUntil)
        throw new Error(
          uiText(
            "This attempt did not finish. Review the item and generate again.",
          ),
        );
      const photos = sourcePhotos(draft.photos);
      if (
        claimed ||
        controller.signal.aborted ||
        owner !== userId ||
        draft.id !== draftId ||
        photos.length !== ids.length ||
        photos.some(
          (p, i) =>
            p.id !== ids[i] || (p.revision || 0) !== 0 || p.status !== "ready",
        )
      ) {
        throw new Error(uiText("This item's photos changed."));
      }
      claimed = true;
      return result;
    },
    cancel() {
      if (claimed || controller.signal.aborted) return;
      controller.abort();
      for (const slot of slots) slot.file.reject(stopped());
      void ready
        .then(({ session }) => cleanupUploadSession(session, "cancelled"))
        .catch(() => undefined);
    },
  };
}
export type QuickPhotoTransfer = ReturnType<typeof quickPhotoTransfer>;
