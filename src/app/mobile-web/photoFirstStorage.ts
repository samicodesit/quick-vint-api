import {
  DRAFT_LIMITS,
  validDraftId,
  type DraftSettings,
} from "./draftContracts";
import { LocalDraftStore } from "./localDraftStore";
import { bindGuestModel } from "./guestModelApi";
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
type Group = { id: string; photoIds: string[] };
type BatchIntent = {
  continue: boolean;
  selection?: { id: string; mode: "monthly" | "annual" | "once" };
};
export type ImportedPhotoFirstDraft = {
  draftId: string;
  autoGenerate: boolean;
  setupModel?: boolean;
  nextItem?: boolean;
  batch?: {
    ids: string[];
    completedFirst: boolean;
    paidHere?: boolean;
  } & BatchIntent;
};
export type PendingItem = {
  saveOnly?: boolean;
  batch?: { groups: Group[] } & Partial<BatchIntent>;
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

type StoredPhoto = { id: string; blob: ArrayBuffer; type: string };
type StoredItem = Omit<PendingItem, "photos"> & {
  photos: (StoredPhoto | PendingPhoto)[];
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
        const saved = read.result as StoredItem | undefined;
        try {
          // Keep the browser's Blob file store out of this transaction.
          // Older drafts still contain Blobs. Convert them on the next write.
          const bytes = new Map<Blob, StoredPhoto>();
          const current: PendingItem | null =
            saved && saved.expiresAt > Date.now()
              ? {
                  ...saved,
                  photos: saved.photos.map((photo) => {
                    if (!("type" in photo)) return photo;
                    const blob = new Blob([photo.blob], { type: photo.type });
                    bytes.set(blob, photo);
                    return { id: photo.id, blob };
                  }),
                }
              : null;
          next = change(current);
          if (next && next !== current && next.photos.length) {
            let photos: StoredPhoto[] | undefined;
            let failure: { cause: unknown } | undefined;
            const keepAlive = () => {
              if (finished) return;
              try {
                if (failure) throw failure.cause;
                if (photos) {
                  // IndexedDB writes must run inside a request's active task.
                  store.put({ ...next, photos }, "item");
                } else store.get("copy-in-progress").onsuccess = keepAlive;
              } catch (cause) {
                error = cause;
                transaction.abort();
              }
            };
            keepAlive();
            void (async () => {
              const copied: StoredPhoto[] = [];
              for (const photo of next!.photos) {
                const existing = bytes.get(photo.blob);
                copied.push(
                  existing ?? {
                    id: photo.id,
                    type: photo.blob.type,
                    blob: await photo.blob.arrayBuffer(),
                  },
                );
              }
              photos = copied;
            })().catch((cause) => {
              failure = { cause };
            });
          } else if (next && next !== current) store.put(next, "item");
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

export const pendingPhotoFirst = () => updatePending();

const changed = () => new Error(uiText("This item changed."));

function sameSelection(
  item: PendingItem,
  photos: PendingPhoto[],
  groups?: Group[],
) {
  const saved = item.batch?.groups;
  return (
    item.photos.length === photos.length &&
    photos.every(({ id }, index) => id === item.photos[index].id) &&
    saved?.length === groups?.length &&
    (!saved ||
      saved.every(({ id, photoIds }, index) => {
        const group = groups![index];
        return (
          id === group.id &&
          photoIds.length === group.photoIds.length &&
          photoIds.every((photoId, i) => photoId === group.photoIds[i])
        );
      }))
  );
}

function validateBatch(
  id: string,
  photos: PendingPhoto[],
  groups: Group[],
  complete = false,
) {
  if (
    !validDraftId(id) ||
    photos.length > DRAFT_LIMITS.importPhotos ||
    groups.length > DRAFT_LIMITS.batch ||
    (groups.length && groups[0].id !== id)
  )
    throw changed();
  const available = new Set<string>();
  const ids = new Set<string>();
  for (const photo of photos) {
    if (
      !validDraftId(photo.id) ||
      available.has(photo.id) ||
      photo.blob.type !== "image/jpeg" ||
      !photo.blob.size ||
      photo.blob.size > DRAFT_LIMITS.uploadBytes
    )
      throw changed();
    available.add(photo.id);
  }
  for (const group of groups) {
    if (
      !validDraftId(group.id) ||
      ids.has(group.id) ||
      !group.photoIds.length ||
      group.photoIds.length > DRAFT_LIMITS.photos ||
      !group.photoIds.every((photoId) => available.delete(photoId))
    )
      throw changed();
    ids.add(group.id);
  }
  if (complete && (!groups.length || available.size)) throw changed();
}

function checkEditable(
  current: PendingItem | null,
  previous: PendingItem | null,
) {
  if (!previous) {
    // A prior successful import leaves an empty owner marker.
    if (current && (current.photos.length || current.armed || current.result))
      throw changed();
    return;
  }
  if (
    !current ||
    current.owner ||
    current.armed ||
    current.result ||
    previous.owner ||
    previous.armed ||
    previous.result ||
    current.id !== previous.id ||
    current.expiresAt !== previous.expiresAt ||
    !sameSelection(current, previous.photos, previous.batch?.groups)
  )
    throw changed();
}

export async function replacePendingBatch(
  previous: PendingItem | null,
  photos: PendingPhoto[],
  groups: Group[],
) {
  return updatePending((current) => {
    checkEditable(current, previous);
    if (previous && !previous.batch) throw changed();
    const id = previous?.id ?? groups[0]?.id ?? crypto.randomUUID();
    validateBatch(id, photos, groups);
    if (!photos.length) return null;
    const originals = new Map(
      current?.photos.map((photo) => [photo.id, photo]),
    );
    return {
      id,
      expiresAt: Math.max(
        Date.now() + LIFETIME,
        (previous?.expiresAt ?? 0) + 1,
      ),
      photos: photos.map((photo) => originals.get(photo.id) ?? photo),
      batch: { groups },
    };
  });
}

export async function switchPendingMode(
  previous: PendingItem,
  mode: "single" | "batch",
) {
  const saved = await updatePending((current) => {
    checkEditable(current, previous);
    if (
      !current?.photos.length ||
      current.photos.length > DRAFT_LIMITS.photos ||
      current.batch?.groups.length ||
      !!current.batch === (mode === "batch")
    )
      throw changed();
    if (mode === "batch") validateBatch(current.id, current.photos, []);
    return {
      id: current.id,
      photos: current.photos,
      expiresAt: Math.max(Date.now() + LIFETIME, current.expiresAt + 1),
      ...(mode === "batch" ? { batch: { groups: [] } } : {}),
    };
  });
  return saved!;
}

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
    if (current?.batch || (current?.owner && current.photos.length))
      throw changed();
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
  return updatePending((item) => {
    if (!item) return null;
    if (item.id !== itemId || item.owner || item.result || item.batch)
      throw changed();
    const photos = item.photos.filter((photo) => photo.id !== photoId);
    return photos.length
      ? { id: item.id, expiresAt: item.expiresAt, photos }
      : null;
  });
}

export async function saveFirstDraft(
  id: string,
  photos: PendingPhoto[],
  result: FirstDraft,
  groups?: Group[],
) {
  const saved = await updatePending((item) => {
    if (
      !item ||
      item.owner ||
      item.armed ||
      item.result ||
      item.id !== id ||
      !sameSelection(item, photos, groups)
    )
      throw new Error(uiText("This item changed."));
    if (item.batch) validateBatch(id, item.photos, item.batch.groups, true);
    return { ...item, result };
  });
  return saved!;
}

export async function saveFirstFront(
  id: string,
  receipt: string,
  front: string,
) {
  const saved = await updatePending((item) => {
    if (
      !item ||
      item.owner ||
      item.armed ||
      item.auth ||
      item.id !== id ||
      item.result?.receipt !== receipt ||
      item.result.front
    )
      return item;
    return { ...item, result: { ...item.result, front } };
  });
  return (
    saved?.id === id &&
    saved.result?.receipt === receipt &&
    saved.result.front === front
  );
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
    item?.id === id && item.armed && !item.owner && photoFirstIntentInTab()
      ? {
          ...item,
          armed: false,
          auth: undefined,
          nextItem: false,
          setupModel: false,
          ...(item.batch ? { batch: { groups: item.batch.groups } } : {}),
        }
      : item,
  );
  if (
    item?.id !== id ||
    item.owner ||
    item.armed ||
    photoFirstPendingHint() !== id
  )
    return false;
  setPhotoFirstPendingHint(null);
  sessionStorage.removeItem(GOOGLE_TICKET);
  return true;
}

export async function beginPhotoFirstSignIn(
  id: string,
  nextItem = false,
  setupModel = false,
  batchIntent?: BatchIntent,
  saveOnly = false,
) {
  await updatePending((item) => {
    if (item?.id !== id || !item.photos.length || item.owner)
      throw new Error(uiText("Add a photo before generating."));
    if (batchIntent && !item.batch) throw changed();
    const armed = {
      ...item,
      armed: true,
      auth: undefined,
      nextItem,
      setupModel,
      saveOnly,
    };
    if (!item.batch) return armed;
    validateBatch(id, item.photos, item.batch.groups, true);
    return {
      ...armed,
      batch: {
        groups: item.batch.groups,
        continue: !!item.result && batchIntent?.continue === true,
        selection: batchIntent?.selection,
      },
    };
  });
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

// A device-bound payment can claim only the exact, completed first item.
export async function acceptPaidItem(id: string, owner: string) {
  const saved = await updatePending((item) => {
    if (
      !item ||
      item.id !== id ||
      !item.result ||
      !item.photos.length ||
      item.auth ||
      (item.owner && item.owner !== owner)
    )
      return item;
    return {
      ...item,
      owner,
      armed: true,
      nextItem: !item.batch,
      ...(item.batch
        ? { batch: { groups: item.batch.groups, continue: true } }
        : {}),
    };
  });
  if (saved?.id !== id || saved.owner !== owner || !saved.photos.length)
    return false;
  bindGuestModel(id, owner);
  setPhotoFirstPendingHint(id);
  return true;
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
  if (claimed) bindGuestModel(id, user.id);
  return claimed;
}

function frontPhoto(front: string) {
  const bytes = Uint8Array.from(atob(front), (ch) => ch.charCodeAt(0));
  return new Blob([bytes], { type: "image/jpeg" });
}

async function importPendingBatch(
  store: LocalDraftStore,
  item: PendingItem,
  settings: DraftSettings,
  claim?: (receipt: string) => Promise<void>,
) {
  const { id, photos, result, batch } = item;
  const owner = store.userId;
  if (!batch || !item.armed || item.owner !== owner) throw changed();
  validateBatch(id, photos, batch.groups, true);
  const originals = new Map(photos.map((photo) => [photo.id, photo.blob]));
  await store.importGuestBatch(
    batch.groups.map(({ id, photoIds }) => ({
      id,
      photos: photoIds.map((id) => ({ id, blob: originals.get(id)! })),
    })),
    settings,
    result && {
      ...result,
      front: result.front ? frontPhoto(result.front) : undefined,
    },
  );

  // Only the tab consuming this exact handoff can claim or continue. Persist
  // the receipt before clearing the pending copy in case the tab closes.
  const key = "autolister:pending-first-draft:" + owner;
  const retry =
    result &&
    JSON.stringify({ receipt: result.receipt, expires: item.expiresAt });
  let consumed = false;
  await updatePending((current) => {
    if (
      current?.id !== id ||
      current.owner !== owner ||
      !current.armed ||
      current.result?.receipt !== result?.receipt ||
      !sameSelection(current, photos, batch.groups)
    )
      return current;
    if (retry) {
      const saved = localStorage.getItem(key);
      if (saved && saved !== retry) throw changed();
      localStorage.setItem(key, retry);
    }
    consumed = true;
    return { id, owner, expiresAt: current.expiresAt, photos: [] };
  });
  if (!consumed) return null;
  try {
    if (photoFirstPendingHint() === id) setPhotoFirstPendingHint(null);
  } catch {}
  let settled = false;
  if (result && claim) {
    try {
      await claim(result.receipt);
      if (localStorage.getItem(key) === retry) localStorage.removeItem(key);
      settled = true;
    } catch {
      // The normal usage refresh retries the saved receipt. Never auto-start
      // generation or checkout when the first listing's charge is uncertain.
    }
  }
  const resume = settled && batch.continue === true && batch.groups.length > 1;
  return {
    draftId: id,
    autoGenerate: false,
    batch: {
      ids: batch.groups.map(({ id }) => id),
      completedFirst: !!result,
      continue: resume,
      ...(resume && batch.selection ? { selection: batch.selection } : {}),
    },
  };
}

export async function importPhotoFirstDraft(
  owner: string,
  settings: DraftSettings,
  claim?: (receipt: string) => Promise<void>,
): Promise<ImportedPhotoFirstDraft | null> {
  const id = photoFirstPendingHint();
  if (!id) return null;
  const item = await pendingPhotoFirst();
  if (item?.id !== id || item.owner !== owner || !item.photos.length)
    return null;

  const store = new LocalDraftStore(owner);
  try {
    if (item.batch)
      return await importPendingBatch(store, item, settings, claim);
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
      await store.upload(photo.blob, {
        photoId: photo.id,
        importId: id,
        draftId: id,
      });
    }
    if (result) {
      await store.importGuestText(id, result);
      if (result.front) {
        await store.attachModelPhotos(
          id,
          result.receipt,
          [
            {
              slot: "primary",
              blob: frontPhoto(result.front),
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
    autoGenerate = !current.result && !setupModel && !current.saveOnly;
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
