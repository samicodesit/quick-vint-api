import { DRAFT_LIMITS, type DraftSettings } from "./draftContracts";
import { LocalDraftStore } from "./localDraftStore";
import {
  photoFirstIntentInTab,
  photoFirstPendingHint,
  setPhotoFirstPendingHint,
} from "./photoFirstFlags";
import { uiText } from "./ui";

const PENDING_DB = "autolister:photo-first:v1";
const GOOGLE_TICKET = "autolister:photo-first:google:v1";
const LIFETIME = 24 * 60 * 60 * 1000;
export type PendingPhoto = { id: string; blob: Blob };
export type FirstDraft = {
  front?: string;
  title: string;
  description: string;
  receipt: string;
  language: string;
};
type PendingItem = {
  result?: FirstDraft;
  nextItem?: boolean;
  setupModel?: boolean;
  id: string;
  expiresAt: number;
  photos: PendingPhoto[];
  armed?: boolean;
  owner?: string;
  auth?: { kind: "google"; ticket: string } | { kind: "email"; email: string };
};

async function updatePending(
  change: (current: PendingItem | null) => PendingItem | null = (current) =>
    current,
): Promise<PendingItem | null> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(PENDING_DB, 1);
    request.onupgradeneeded = () => request.result.createObjectStore("pending");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  try {
    return await new Promise((resolve, reject) => {
      const transaction = db.transaction("pending", "readwrite");
      const store = transaction.objectStore("pending");
      const read = store.get("item");
      let next: PendingItem | null = null;
      let error: unknown;
      let finished = false;
      read.onsuccess = () => {
        const saved = read.result as PendingItem | undefined;
        try {
          const current = saved && saved.expiresAt > Date.now() ? saved : null;
          next = change(current);
          if (next && next !== saved && next.photos.length) {
            // Metadata updates replace this record too. Keep the transaction
            // atomic while detaching its photos from the old blob files.
            let photos: PendingPhoto[] | undefined;
            let failure: { cause: unknown } | undefined;
            const keepAlive = () => {
              if (finished) return;
              try {
                if (failure) throw failure.cause;
                if (photos) {
                  next = { ...next!, photos };
                  // IndexedDB writes must run inside a request's active task.
                  store.put(next, "item");
                } else store.get("copy-in-progress").onsuccess = keepAlive;
              } catch (cause) {
                error = cause;
                transaction.abort();
              }
            };
            keepAlive();
            void (async () => {
              const copied: PendingPhoto[] = [];
              for (const photo of next!.photos)
                copied.push({
                  id: photo.id,
                  blob: await copyPhoto(photo.blob),
                });
              photos = copied;
            })().catch((cause) => {
              failure = { cause };
            });
          } else if (next && next !== saved) store.put(next, "item");
          else if (!next && saved) store.delete("item");
        } catch (cause) {
          error = cause;
          transaction.abort();
        }
      };
      transaction.oncomplete = () => {
        finished = true;
        resolve(next);
      };
      transaction.onabort = () => {
        finished = true;
        reject(error ?? transaction.error);
      };
    });
  } finally {
    db.close();
  }
}

async function copyPhoto(blob: Blob): Promise<Blob> {
  return new Blob([await blob.arrayBuffer()], { type: blob.type });
}

export const pendingPhotoFirst = () => updatePending();

export async function pendingPhotoFirstAuthPhotos() {
  const id = photoFirstPendingHint();
  if (!id || !photoFirstIntentInTab()) return [];
  const item = await pendingPhotoFirst();
  if (
    !item ||
    item.id !== id ||
    !item.armed ||
    item.owner ||
    photoFirstPendingHint() !== id ||
    !photoFirstIntentInTab()
  )
    return [];
  return item.photos;
}

export async function addPendingPhotos(photos: PendingPhoto[]) {
  return (await updatePending((current) => {
    const item = current?.owner ? null : current;
    if (item?.result) throw new Error(uiText("This item changed."));
    const combined = [...(item?.photos || []), ...photos];
    if (combined.length > DRAFT_LIMITS.photos)
      throw new Error(uiText("Choose up to 10 photos for one item."));
    return {
      id: item?.id || crypto.randomUUID(),
      expiresAt: Date.now() + LIFETIME,
      photos: combined,
    };
  }))!;
}

export async function removePendingPhoto(itemId: string, photoId: string) {
  return updatePending((item) =>
    item?.id === itemId && !item.owner && !item.result
      ? {
          id: item.id,
          expiresAt: item.expiresAt,
          photos: item.photos.filter((photo) => photo.id !== photoId),
        }
      : item,
  );
}

export async function saveFirstDraft(
  id: string,
  photos: PendingPhoto[],
  result: FirstDraft,
) {
  const saved = await updatePending((item) => {
    if (
      !item ||
      item.owner ||
      item.armed ||
      item.result ||
      item.id !== id ||
      item.photos.length !== photos.length ||
      !photos.every((photo, i) => photo.id === item.photos[i].id)
    )
      throw new Error(uiText("This item changed."));
    return { ...item, result };
  });
  return saved!;
}

export async function discardFirstDraft(id: string) {
  return updatePending((item) =>
    item?.id === id && !item.owner && !item.armed ? null : item,
  );
}

export async function returnToFirstDraft() {
  const id = photoFirstPendingHint();
  if (!id || !photoFirstIntentInTab()) return false;
  const item = await updatePending((item) =>
    item?.id === id && item.result && !item.owner
      ? { ...item, armed: false, auth: undefined, nextItem: false }
      : item,
  );
  if (item?.id !== id || item.owner || !item.result || item.armed) return false;
  setPhotoFirstPendingHint(null);
  sessionStorage.removeItem(GOOGLE_TICKET);
  return true;
}

export async function beginPhotoFirstSignIn(
  id: string,
  nextItem = false,
  setupModel = false,
) {
  const saved = await updatePending((item) =>
    item?.id === id && item.photos.length && !item.owner
      ? { ...item, armed: true, auth: undefined, nextItem, setupModel }
      : item,
  );
  if (!saved?.armed || saved.id !== id || saved.owner)
    throw new Error(uiText("Add a photo before generating."));
  setPhotoFirstPendingHint(id);
}

export async function setPhotoFirstAuth(kind: "google" | "email", email = "") {
  const id = photoFirstPendingHint();
  if (!id || !photoFirstIntentInTab()) return;
  const ticket = kind === "google" ? crypto.randomUUID() : undefined;
  const auth = ticket
    ? { kind: "google" as const, ticket }
    : { kind: "email" as const, email: email.trim().toLowerCase() };
  const saved = await updatePending((item) =>
    item?.id === id && item.armed && !item.owner ? { ...item, auth } : item,
  );
  if (ticket && saved?.auth === auth)
    sessionStorage.setItem(GOOGLE_TICKET, ticket);
  else if (kind === "email") sessionStorage.removeItem(GOOGLE_TICKET);
}

export async function claimPhotoFirstSignIn(
  user: { id: string; email?: string },
  flow: "callback" | "email",
) {
  const id = photoFirstPendingHint();
  if (!id) return false;
  const ticket =
    flow === "callback" ? sessionStorage.getItem(GOOGLE_TICKET) : null;
  let claimed = false;
  await updatePending((item) => {
    if (!item || item.id !== id || !item.armed || item.owner || !item.auth)
      return item;
    const matches =
      item.auth.kind === "google"
        ? ticket === item.auth.ticket
        : item.auth.email === user.email?.trim().toLowerCase();
    if (!matches) return item;
    claimed = true;
    return { ...item, owner: user.id, auth: undefined };
  });
  if (ticket) sessionStorage.removeItem(GOOGLE_TICKET);
  return claimed;
}

export async function importPhotoFirstDraft(
  owner: string,
  settings: DraftSettings,
  claim?: (receipt: string) => Promise<void>,
) {
  const id = photoFirstPendingHint();
  if (!id) return null;
  const item = await pendingPhotoFirst();
  if (item?.id !== id || item.owner !== owner || !item.photos.length)
    return null;

  const store = new LocalDraftStore(owner);
  try {
    const result = item.result;
    if (result && claim) {
      try {
        await claim(result.receipt);
      } catch {
        // Preserve the receipt separately before clearing the local-only
        // import. If storage is full, the original pending item stays intact.
        localStorage.setItem(
          "autolister:pending-first-draft:" + owner,
          JSON.stringify({ receipt: result.receipt, expires: item.expiresAt }),
        );
      }
    }
    await store.action("create", {
      id,
      settings: result
        ? {
            ...settings,
            titleLanguageCode: result.language,
            descriptionLanguageCode: result.language,
          }
        : settings,
    });
    for (const photo of item.photos) {
      // Detach from the temporary database before its record is cleared.
      // WebKit can otherwise retain a reference to that database's blob file.
      await store.upload(await copyPhoto(photo.blob), {
        photoId: photo.id,
        importId: id,
        draftId: id,
      });
    }
    if (result) {
      await store.importGuestText(id, result);
      if (result.front) {
        const bytes = Uint8Array.from(atob(result.front), (ch) =>
          ch.charCodeAt(0),
        );
        await store.attachModelPhotos(
          id,
          result.receipt,
          [
            {
              slot: "primary",
              blob: new Blob([bytes], { type: "image/jpeg" }),
            },
          ],
          true,
        );
      }
    }
  } finally {
    store.dispose();
  }

  let autoGenerate = false;
  let setupModel = false;
  await updatePending((current) => {
    if (current?.id !== id || current.owner !== owner || !current.photos.length)
      return current;
    setupModel = !!current.setupModel && !current.result;
    autoGenerate = !current.result && !setupModel;
    return { id: current.id, owner, expiresAt: current.expiresAt, photos: [] };
  });
  try {
    if (photoFirstPendingHint() === id) setPhotoFirstPendingHint(null);
  } catch {}
  return {
    draftId: id,
    autoGenerate,
    ...(setupModel ? { setupModel: true } : {}),
    ...(item.result && item.nextItem ? { nextItem: true } : {}),
  };
}
