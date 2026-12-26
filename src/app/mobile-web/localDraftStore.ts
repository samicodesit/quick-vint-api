import { uiText } from "./ui";
import {
  DEFAULT_DRAFT_SETTINGS,
  DRAFT_LIMITS,
  normalizeDraftSettings,
  validateDraftAction,
  type Draft,
  type DraftSettings,
  type DraftTextVariants,
  type DraftLibrary,
  type DraftPhoto,
  validDraftId,
  sourcePhotos,
  sourcePhotoSignature,
  type DraftModelPhotos,
} from "./draftContracts";
import type { MobileGenerationResult } from "./generationClient";

type EditEvidence = {
  operationId: string;
  generatedAt: number;
  requestedAt?: number;
  original: { title: string; description: string };
  alternatives?: Partial<Record<"title" | "description", string>>;
  previous: { title: string; description: string };
  sequence: number;
  exposed: boolean;
  batch: boolean;
  guest?: boolean;
};
function editBaseline(
  operationId: string,
  { title, description }: { title: string; description: string },
  batch: boolean,
): EditEvidence {
  return {
    operationId,
    generatedAt: Date.now(),
    original: { title, description },
    previous: { title, description },
    sequence: 0,
    exposed: false,
    batch,
  };
}
type Row = Omit<Draft, "photos"> & {
  created_at: string;
  editEvidence?: EditEvidence;
};
function sinceGenerate(requestedAt: number | undefined, at: number) {
  const ms = requestedAt === undefined ? NaN : at - requestedAt;
  return Number.isSafeInteger(ms) && ms >= 0 && ms <= 7 * 86400000
    ? { elapsedMs: ms }
    : {};
}

function validateLocalTextVariants(
  action: string,
  value: unknown,
): asserts value is DraftTextVariants {
  if (
    action !== "save" ||
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.entries(value).some(
      ([field, variant]) =>
        !["title", "description"].includes(field) ||
        !variant ||
        typeof variant.text !== "string" ||
        variant.text.length > (field === "title" ? 200 : 10000) ||
        typeof variant.switched !== "boolean" ||
        (variant.longer !== undefined && typeof variant.longer !== "boolean"),
    )
  )
    throw new Error("Invalid draft text variants.");
}

export interface LocalDraftAttempt {
  draftId: string;
  operationId: string;
  inputVersion: number;
  batch: boolean;
  createdAt: number;
  sentAt?: number;
  requestedAt?: number;
  upload?: { sessionId: string; uploaderId: string };
}
// WebKit can reject Blob/File writes, even for newly created JPEGs. Existing
// databases can still contain Blob values for both the edit and its original.
type PhotoData = { blob: ArrayBuffer; type: string };
type StoredPhoto = {
  id: string;
  blob: ArrayBuffer | Blob;
  type?: string;
  original?: ArrayBuffer | Blob;
  originalType?: string;
};
async function photoData(file: Blob): Promise<PhotoData> {
  try {
    const blob = await file.arrayBuffer();
    if (blob.byteLength !== file.size) throw new Error("short read");
    return { blob, type: file.type };
  } catch (error) {
    throw storageError(error);
  }
}
async function preparePhotos(files: Blob[]) {
  // Detach one file at a time before opening the atomic write transaction.
  const prepared = new Map<Blob, PhotoData>();
  for (const file of files)
    if (!prepared.has(file)) prepared.set(file, await photoData(file));
  return prepared;
}
type Snapshot = {
  draftCount: number;
  drafts: Map<string, Row>;
  photos: Map<string, DraftPhoto>;
  attempts: Map<string, LocalDraftAttempt>;
  tx: IDBTransaction;
  blob?: StoredPhoto;
};
type Scope = {
  blobId?: string;
  draftIds?: string[];
  itemPhotos?: string;
  photoId?: string;
  noPhotos?: boolean;
  attemptId?: string;
  page?: { state: "draft" | "done"; cursor?: string };
};
type PhotoRow = DraftPhoto & { group_key: string };

export function localDraftError(code: string, message: string, status = 409) {
  return Object.assign(new Error(message), { code, status });
}
const conflict = () =>
  localDraftError(
    "draft_conflict",
    uiText("This item changed in another tab. Reload its saved version."),
  );
const busy = (draft: Row) =>
  draft.operation_state === "running" || draft.operation_state === "pending";

type GuestText = { title: string; description: string; receipt: string };
function newRow(id: string, settings: DraftSettings, now: string): Row {
  return {
    id,
    title: "",
    description: "",
    settings: normalizeDraftSettings(settings),
    state: "draft",
    version: 1,
    input_version: 1,
    operation_id: null,
    operation_state: "idle",
    created_at: now,
    updated_at: now,
  };
}
function setGuestText(row: Row, result: GuestText, batch = false) {
  if (
    !validDraftId(result.receipt) ||
    !result.title.trim() ||
    result.title.length > 200 ||
    !result.description.trim() ||
    result.description.length > 2400
  )
    throw conflict();
  row.title = result.title;
  row.description = result.description;
  row.operation_id = row.id;
  row.operation_state = "succeeded";
  row.editEvidence = { ...editBaseline(row.id, result, batch), guest: true };
}
function editable(draft: Row) {
  if (busy(draft))
    throw localDraftError(
      "generation_in_progress",
      uiText("Check this item's generation result before making changes."),
    );
}
function storageError(error: unknown) {
  if (
    error instanceof Error &&
    "code" in error &&
    typeof error.code === "string"
  )
    return error;
  const full = error instanceof Error && error.name === "QuotaExceededError";
  return localDraftError(
    full ? "storage_limit" : "local_storage_unavailable",
    full
      ? uiText(
          "This browser's storage is full. Delete unused items or photos, then try again.",
        )
      : uiText(
          "This browser could not save your drafts. Allow site storage and try again.",
        ),
    503,
  );
}
function request<T>(value: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    value.onsuccess = () => resolve(value.result);
    value.onerror = () => reject(value.error);
  });
}
function pageRows(index: IDBIndex, range: IDBKeyRange): Promise<Row[]> {
  return new Promise((resolve, reject) => {
    const rows: Row[] = [];
    const read = index.openCursor(range, "prev");
    read.onerror = () => reject(read.error);
    read.onsuccess = () => {
      const cursor = read.result;
      if (!cursor || rows.length === 31) {
        resolve(rows);
        return;
      }
      rows.push(cursor.value);
      cursor.continue();
    };
  });
}

/** Metadata transactions never read all image blobs. URLs live only in this workspace. */
export class LocalDraftStore {
  private connection?: Promise<IDBDatabase>;
  private disposed = false;
  private urls = new Map<string, string>();
  private urlRevisions = new Map<string, number>();
  constructor(readonly userId: string) {
    if (!userId)
      throw localDraftError(
        "local_storage_unavailable",
        uiText("Sign in to open your drafts."),
      );
  }
  private open() {
    if (this.disposed) return Promise.reject(storageError(new Error("closed")));
    if (!this.connection) {
      this.connection = new Promise<IDBDatabase>((resolve, reject) => {
        let blocked = false;
        if (!globalThis.indexedDB)
          return reject(storageError(new Error("unavailable")));
        const opening = indexedDB.open(
          `autolister:drafts:v1:${this.userId}`,
          2,
        );
        opening.onupgradeneeded = () => {
          const db = opening.result;
          for (const store of ["drafts", "photos", "blobs", "attempts"])
            if (!db.objectStoreNames.contains(store))
              db.createObjectStore(store, {
                keyPath: store === "attempts" ? "draftId" : "id",
              });
          const drafts = opening.transaction!.objectStore("drafts");
          if (!drafts.indexNames.contains("library"))
            drafts.createIndex("library", ["state", "created_at", "id"]);
          const photos = opening.transaction!.objectStore("photos");
          if (!photos.indexNames.contains("group")) {
            photos.createIndex("group", "group_key");
            const cursor = photos.openCursor();
            cursor.onsuccess = () => {
              const row = cursor.result;
              if (row) {
                row.update({
                  ...row.value,
                  group_key: row.value.draft_id || "",
                });
                row.continue();
              }
            };
          }
        };
        opening.onerror = () => reject(storageError(opening.error));
        opening.onblocked = () => {
          blocked = true;
          reject(
            localDraftError(
              "local_storage_unavailable",
              uiText(
                "Close other AutoLister tabs, then reload to open your drafts.",
              ),
              503,
            ),
          );
        };
        opening.onsuccess = () => {
          const db = opening.result;
          if (this.disposed || blocked) {
            db.close();
            reject(storageError(new Error("closed")));
            return;
          }
          db.onversionchange = () => {
            db.close();
            this.connection = undefined;
          };
          resolve(db);
        };
      }).catch((error) => {
        this.connection = undefined;
        throw error;
      });
    }
    return this.connection;
  }
  private async transact<T>(
    mode: IDBTransactionMode,
    operation: (data: Snapshot) => T,
    scope: Scope = {},
  ): Promise<T> {
    try {
      const db = await this.open();
      const tx = db.transaction(
        scope.noPhotos && !scope.blobId
          ? ["drafts", "attempts"]
          : ["drafts", "photos", "blobs", "attempts"],
        mode,
      );
      const finished = new Promise<void>((resolve, reject) => {
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(tx.error || new Error("transaction aborted"));
        tx.onerror = () => {}; // onabort owns the failed transaction.
      });
      // Attach the rejection handler immediately, including when validation aborts.
      void finished.catch(() => {});
      try {
        const draftStore = tx.objectStore("drafts");
        const photosStore = () => tx.objectStore("photos");
        let owner: Row | undefined;
        const singlePhoto = scope.photoId
          ? request<PhotoRow | undefined>(photosStore().get(scope.photoId))
          : undefined;
        const photoRows = scope.noPhotos
          ? Promise.resolve([])
          : singlePhoto
            ? singlePhoto.then((row) => (row ? [row] : []))
            : scope.itemPhotos
              ? request<PhotoRow[]>(
                  photosStore().index("group").getAll(scope.itemPhotos),
                )
              : request<PhotoRow[]>(photosStore().getAll());
        const draftRows = async (): Promise<Row[]> => {
          if (singlePhoto) {
            const photo = await singlePhoto;
            owner = photo?.draft_id
              ? await request<Row | undefined>(draftStore.get(photo.draft_id))
              : undefined;
            return owner ? [owner] : [];
          }
          if (scope.page) {
            const { state, cursor } = scope.page;
            const last = cursor
              ? await request<Row | undefined>(draftStore.get(cursor))
              : undefined;
            if (cursor && (!last || last.state !== state))
              throw localDraftError(
                "invalid_cursor",
                uiText("Reload your drafts."),
              );
            return pageRows(
              draftStore.index("library"),
              IDBKeyRange.bound(
                [state, "", ""],
                last
                  ? [state, last.created_at, last.id]
                  : [state, "\uffff", "\uffff"],
                false,
                !!last,
              ),
            );
          }
          if (scope.draftIds)
            return (
              await Promise.all(
                scope.draftIds.map((id) =>
                  request<Row | undefined>(draftStore.get(id)),
                ),
              )
            ).filter((row): row is Row => !!row);
          return request<Row[]>(draftStore.getAll());
        };
        const [drafts, photos, attempts, draftCount, blob] = await Promise.all([
          draftRows(),
          photoRows,
          scope.attemptId
            ? request<LocalDraftAttempt | undefined>(
                tx.objectStore("attempts").get(scope.attemptId),
              ).then((row) => (row ? [row] : []))
            : Promise.resolve([]),
          request(draftStore.count()),
          scope.blobId
            ? request<StoredPhoto | undefined>(
                tx.objectStore("blobs").get(scope.blobId),
              )
            : Promise.resolve(undefined),
        ]);
        const result = operation({
          draftCount,
          drafts: new Map(drafts.map((d) => [d.id, d])),
          photos: new Map(photos.map(({ group_key: _, ...p }) => [p.id, p])),
          attempts: new Map(attempts.map((a) => [a.draftId, a])),
          tx,
          blob,
        });
        await finished;
        if (!scope.noPhotos && !scope.itemPhotos && !scope.photoId) {
          const live = new Set(photos.map((p) => p.id));
          for (const [id, url] of this.urls)
            if (!live.has(id)) {
              URL.revokeObjectURL(url);
              this.urls.delete(id);
              this.urlRevisions.delete(id);
            }
        }
        return result;
      } catch (error) {
        try {
          tx.abort();
        } catch {}
        throw error;
      }
    } catch (error) {
      throw storageError(error);
    }
  }
  private row(data: Snapshot, id: string) {
    const row = data.drafts.get(id);
    if (!row)
      throw localDraftError(
        "draft_not_found",
        uiText("This item is no longer saved in this browser."),
        404,
      );
    return row;
  }
  private saveRow(data: Snapshot, row: Row, inputChanged = false) {
    row.version++;
    if (inputChanged) row.input_version++;
    row.updated_at = new Date().toISOString();
    data.tx.objectStore("drafts").put(row);
  }
  private putPhoto(data: Snapshot, photo: DraftPhoto) {
    data.tx
      .objectStore("photos")
      .put({ ...photo, group_key: photo.draft_id || "" });
  }
  private view(data: Snapshot, row: Row): Draft {
    const { created_at: _, editEvidence: _evidence, ...draft } = row;
    return {
      ...draft,
      photos: [...data.photos.values()]
        .filter((p) => p.draft_id === row.id)
        .sort(
          (a, b) =>
            a.position - b.position ||
            a.created_at.localeCompare(b.created_at) ||
            a.id.localeCompare(b.id),
        ),
    };
  }
  private async hydrate<T extends Draft | DraftLibrary>(value: T): Promise<T> {
    const photos =
      "drafts" in value
        ? [...value.drafts.flatMap((d) => d.photos), ...value.imports]
        : value.photos;
    const missing = photos.filter((p) => {
      if (
        this.urls.has(p.id) &&
        this.urlRevisions.get(p.id) === (p.revision || 0)
      )
        return false;
      const oldUrl = this.urls.get(p.id);
      if (oldUrl) URL.revokeObjectURL(oldUrl);
      this.urls.delete(p.id);
      this.urlRevisions.delete(p.id);
      return true;
    });
    if (missing.length) {
      const files = await this.photoFiles(missing.map((p) => p.id));
      if (this.disposed) return value;
      missing.forEach((p, index) => {
        if (!this.urls.has(p.id)) {
          this.urls.set(p.id, URL.createObjectURL(files[index]));
          this.urlRevisions.set(p.id, p.revision || 0);
        }
      });
    }
    photos.forEach((p) => {
      p.url = this.urls.get(p.id);
    });
    return value;
  }
  async photoFiles(ids: string[]): Promise<Blob[]> {
    try {
      const db = await this.open();
      const tx = db.transaction("blobs", "readonly");
      return await Promise.all(
        ids.map(async (id) => {
          const row = await request<StoredPhoto | undefined>(
            tx.objectStore("blobs").get(id),
          );
          if (!row?.blob)
            throw localDraftError(
              "photo_not_found",
              uiText("This photo is no longer saved in this browser."),
              404,
            );
          return row.blob instanceof Blob
            ? row.blob
            : new Blob([row.blob], { type: row.type || "image/jpeg" });
        }),
      );
    } catch (error) {
      throw storageError(error);
    }
  }
  async list(
    state: "draft" | "done" = "draft",
    cursor?: string,
  ): Promise<DraftLibrary> {
    const data = await this.transact(
      "readonly",
      (data) => {
        const rows = [...data.drafts.values()]
          .filter((d) => d.state === state)
          .sort(
            (a, b) =>
              b.created_at.localeCompare(a.created_at) ||
              b.id.localeCompare(a.id),
          );
        return {
          drafts: rows.slice(0, 30).map((d) => this.view(data, d)),
          imports: [...data.photos.values()]
            .filter((p) => !p.draft_id)
            .sort(
              (a, b) =>
                a.created_at.localeCompare(b.created_at) ||
                a.import_id.localeCompare(b.import_id) ||
                a.position - b.position,
            ),
          nextCursor: rows.length > 30 ? rows[29].id : null,
        };
      },
      { page: { state, cursor } },
    );
    return this.hydrate(data);
  }
  async action(
    action: string,
    raw: Record<string, unknown> = {},
  ): Promise<Draft> {
    const { textVariants, ...draftFields } = raw;
    const input = validateDraftAction(action, draftFields);
    if (textVariants !== undefined)
      validateLocalTextVariants(action, textVariants);
    const removed: string[] = [];
    const result = await this.transact(
      action === "detail" ? "readonly" : "readwrite",
      (data) => {
        if (action === "create") {
          const id = input.id || crypto.randomUUID();
          const existing = data.drafts.get(id);
          if (existing) return this.view(data, existing);
          if (data.draftCount >= DRAFT_LIMITS.drafts)
            throw localDraftError(
              "draft_limit",
              uiText(
                "You have 500 saved items. Delete unused items to make space.",
              ),
            );
          const photoIds: string[] = input.photoIds || [];
          const photos = photoIds.map((id) => data.photos.get(id));
          if (photos.some((p) => !p || p.draft_id))
            throw localDraftError(
              "photo_not_found",
              uiText("Choose photos that have not been grouped yet."),
            );
          const row = newRow(
            id,
            input.settings || DEFAULT_DRAFT_SETTINGS,
            new Date().toISOString(),
          );
          data.drafts.set(id, row);
          data.tx.objectStore("drafts").add(row);
          photos.forEach((photo, position) => {
            photo!.draft_id = id;
            photo!.position = position;
            this.putPhoto(data, photo!);
          });
          return this.view(data, row);
        }
        if (action === "removePhoto") {
          const photo = data.photos.get(input.photoId);
          if (!photo)
            throw localDraftError(
              "photo_not_found",
              uiText("This photo is no longer available."),
              404,
            );
          if (photo.draft_id) {
            const row = this.row(data, photo.draft_id);
            editable(row);
            this.saveRow(data, row, true);
          }
          data.tx.objectStore("photos").delete(photo.id);
          data.tx.objectStore("blobs").delete(photo.id);
          removed.push(photo.id);
          return { deleted: true } as unknown as Draft;
        }
        const row = this.row(data, input.draftId);
        if (action === "detail") return this.view(data, row);
        if (input.expectedVersion !== row.version) throw conflict();
        if (action === "delete") {
          for (const p of data.photos.values())
            if (p.draft_id === row.id) {
              data.tx.objectStore("photos").delete(p.id);
              data.tx.objectStore("blobs").delete(p.id);
              removed.push(p.id);
            }
          data.tx.objectStore("drafts").delete(row.id);
          data.tx.objectStore("attempts").delete(row.id);
          return { deleted: true } as unknown as Draft;
        }
        editable(row);
        if (action === "save") {
          const changed =
            input.settings !== undefined &&
            JSON.stringify(normalizeDraftSettings(input.settings)) !==
              JSON.stringify(normalizeDraftSettings(row.settings));
          for (const key of ["title", "description", "state"] as const)
            if (input[key] !== undefined) row[key] = input[key];
          if (textVariants !== undefined) row.textVariants = textVariants;
          if (input.settings !== undefined)
            row.settings = normalizeDraftSettings(input.settings);
          this.saveRow(data, row, changed);
        } else if (action === "group") {
          const ids: string[] = input.photoIds;
          const photos = ids.map((id) => data.photos.get(id));
          if (photos.some((p) => !p))
            throw localDraftError(
              "photo_not_found",
              uiText("One of these photos is no longer available."),
            );
          if (
            photos.some(
              (p) => p?.origin === "model" && p.draft_id !== row.id,
            ) ||
            sourcePhotos(photos as DraftPhoto[]).length > DRAFT_LIMITS.photos
          )
            throw localDraftError(
              "photo_limit",
              uiText("Choose this item's original photos."),
            );
          const sources = new Set(
            photos.map((p) => p!.draft_id).filter((id) => id && id !== row.id),
          );
          for (const id of sources) {
            if (!data.drafts.has(id!)) throw conflict();
            const source = this.row(data, id!);
            editable(source);
            if (input.sourceVersions?.[id!] !== source.version)
              throw conflict();
            this.saveRow(data, source, true);
          }
          for (const p of data.photos.values())
            if (p.draft_id === row.id && !ids.includes(p.id)) {
              if (p.origin === "model") {
                data.tx.objectStore("photos").delete(p.id);
                data.tx.objectStore("blobs").delete(p.id);
                data.photos.delete(p.id);
                removed.push(p.id);
                continue;
              }
              p.draft_id = null;
              this.putPhoto(data, p);
            }
          photos.forEach((p, position) => {
            p!.draft_id = row.id;
            p!.position = position;
            this.putPhoto(data, p!);
          });
          this.saveRow(data, row, true);
        } else
          throw localDraftError(
            "invalid_draft_request",
            uiText("This draft action is not available."),
            400,
          );
        return this.view(data, row);
      },
      action === "removePhoto"
        ? { photoId: input.photoId }
        : action === "create"
          ? { draftIds: input.id ? [input.id] : [] }
          : action === "group"
            ? {
                draftIds: [
                  input.draftId,
                  ...Object.keys(input.sourceVersions || {}),
                ],
              }
            : { draftIds: [input.draftId], itemPhotos: input.draftId },
    );
    for (const id of removed) {
      const url = this.urls.get(id);
      if (url) URL.revokeObjectURL(url);
      this.urls.delete(id);
      this.urlRevisions.delete(id);
    }
    return "photos" in result ? this.hydrate(result) : result;
  }
  async upload(
    blob: Blob,
    input: { photoId: string; importId: string; draftId?: string },
    pick?: { at: string; index: number },
  ): Promise<DraftPhoto> {
    validateDraftAction("grant", { ...input, bytes: blob.size });
    if (blob.type !== "image/jpeg")
      throw localDraftError(
        "photo_size",
        uiText("Choose a prepared JPEG photo."),
      );
    const prepared = await photoData(blob);
    const photo = await this.transact(
      "readwrite",
      (data) => {
        const existing = data.photos.get(input.photoId);
        if (existing) {
          if (
            existing.import_id !== input.importId ||
            existing.draft_id !== (input.draftId || null) ||
            existing.bytes !== blob.size
          )
            throw conflict();
          return existing;
        }
        if (
          [...data.photos.values()].reduce(
            (bytes, p) => bytes + p.bytes + (p.original_bytes || 0),
            0,
          ) +
            blob.size >
          DRAFT_LIMITS.storageBytes
        )
          throw localDraftError(
            "storage_limit",
            uiText(
              "Saved photos have reached 512 MB in this browser. Delete unused photos to make space.",
            ),
          );
        if (
          [...data.photos.values()].filter(
            (p) => p.import_id === input.importId,
          ).length >= DRAFT_LIMITS.importPhotos
        )
          throw localDraftError(
            "import_limit",
            uiText("One import can have up to 100 photos."),
          );
        // Parallel JPEG preparation can finish out of order. Ungrouped photos
        // share their selection time and keep their original picker position.
        let position = pick?.index ?? 0;
        if (input.draftId) {
          const row = this.row(data, input.draftId);
          editable(row);
          const photos = [...data.photos.values()].filter(
            (p) => p.draft_id === row.id,
          );
          if (sourcePhotos(photos).length >= DRAFT_LIMITS.photos)
            throw localDraftError(
              "photo_limit",
              uiText("One item can have up to 10 photos."),
            );
          position = Math.max(-1, ...photos.map((p) => p.position)) + 1;
          this.saveRow(data, row, true);
        }
        const photo: DraftPhoto = {
          id: input.photoId,
          import_id: input.importId,
          draft_id: input.draftId || null,
          position,
          bytes: blob.size,
          status: "ready",
          created_at: (!input.draftId && pick?.at) || new Date().toISOString(),
        };
        data.tx
          .objectStore("photos")
          .add({ ...photo, group_key: photo.draft_id || "" });
        data.tx.objectStore("blobs").add({ id: photo.id, ...prepared });
        return photo;
      },
      { draftIds: input.draftId ? [input.draftId] : [] },
    );
    const view = await this.hydrate({
      drafts: [],
      imports: [photo],
      nextCursor: null,
    });
    return view.imports[0];
  }
  /** Preserve one original JPEG and atomically replace only its owned photo. */
  async editPhoto(
    input: { draftId: string; photoId: string; revision: number },
    replacement: Blob | null,
  ): Promise<Draft> {
    if (
      !validDraftId(input.draftId) ||
      !validDraftId(input.photoId) ||
      !Number.isSafeInteger(input.revision) ||
      input.revision < 0
    )
      throw localDraftError(
        "invalid_draft_request",
        uiText("Reopen this photo and try again."),
        400,
      );
    if (
      replacement &&
      (replacement.type !== "image/jpeg" ||
        !replacement.size ||
        replacement.size > DRAFT_LIMITS.uploadBytes)
    )
      throw localDraftError(
        "photo_size",
        uiText("Choose a JPEG photo smaller than 4 MB."),
        400,
      );
    const edited = replacement && (await photoData(replacement));
    const save = (legacy?: { photo: DraftPhoto; data: PhotoData }) =>
      this.transact(
        "readwrite",
        (data) => {
          const photo = data.photos.get(input.photoId);
          if (
            !photo ||
            photo.draft_id !== input.draftId ||
            photo.status !== "ready" ||
            !data.blob?.blob
          )
            throw localDraftError(
              "photo_not_found",
              uiText(
                "This photo moved or is no longer saved. Reopen the item.",
              ),
              404,
            );
          const row = this.row(data, input.draftId);
          editable(row);
          if ((photo.revision || 0) !== input.revision) throw conflict();
          if (!replacement && !data.blob.original) return this.view(data, row);
          const source = data.blob.original || data.blob.blob;
          let original: PhotoData;
          if (source instanceof Blob) {
            // Finish this transaction before reading legacy Blob bytes. On the
            // second pass recheck ownership, revision and the original selection.
            if (!legacy) return { photo, file: source };
            if (
              legacy.photo.import_id !== photo.import_id ||
              legacy.photo.created_at !== photo.created_at ||
              legacy.data.blob.byteLength !== source.size
            )
              throw conflict();
            original = legacy.data;
          } else {
            original = {
              blob: source,
              type:
                (data.blob.original
                  ? data.blob.originalType
                  : data.blob.type) || "image/jpeg",
            };
          }
          const current = edited || original;
          const originalBytes = edited ? original.blob.byteLength : 0;
          const usedBytes = [...data.photos.values()].reduce(
            (sum, p) => sum + p.bytes + (p.original_bytes || 0),
            0,
          );
          if (
            usedBytes -
              photo.bytes -
              (photo.original_bytes || 0) +
              current.blob.byteLength +
              originalBytes >
            DRAFT_LIMITS.storageBytes
          )
            throw localDraftError(
              "storage_limit",
              uiText(
                "This browser's photo storage is full. Delete unused photos and try again.",
              ),
            );
          data.tx.objectStore("blobs").put({
            id: photo.id,
            ...current,
            ...(edited
              ? { original: original.blob, originalType: original.type }
              : {}),
          });
          photo.bytes = current.blob.byteLength;
          photo.revision = (photo.revision || 0) + 1;
          if (originalBytes) photo.original_bytes = originalBytes;
          else delete photo.original_bytes;
          this.putPhoto(data, photo);
          this.saveRow(data, row, true);
          return this.view(data, row);
        },
        { draftIds: [input.draftId], blobId: input.photoId },
      );
    let result = await save();
    if ("file" in result) {
      result = await save({
        photo: result.photo,
        data: await photoData(result.file),
      });
      if ("file" in result) throw conflict();
    }
    return this.hydrate(result);
  }
  async beginAttempt(
    draftId: string,
    attempt: Pick<
      LocalDraftAttempt,
      "operationId" | "inputVersion" | "requestedAt"
    >,
    batch: boolean,
  ) {
    return this.transact(
      "readwrite",
      (data) => {
        const row = this.row(data, draftId);
        if (row.operation_id === attempt.operationId) {
          const saved = data.attempts.get(draftId);
          if (!saved || saved.inputVersion !== attempt.inputVersion)
            throw conflict();
          return saved;
        }
        editable(row);
        if (row.input_version !== attempt.inputVersion) throw conflict();
        if (
          ![...data.photos.values()].some(
            (p) => p.draft_id === draftId && p.origin !== "model",
          )
        )
          throw localDraftError(
            "photos_not_ready",
            uiText("Add a photo before generating."),
          );
        const saved: LocalDraftAttempt = {
          draftId,
          ...attempt,
          batch,
          createdAt: Date.now(),
        };
        row.operation_id = attempt.operationId;
        delete row.editEvidence;
        row.operation_state = "running";
        this.saveRow(data, row, true);
        data.tx.objectStore("attempts").put(saved);
        return saved;
      },
      { draftIds: [draftId], itemPhotos: draftId, attemptId: draftId },
    );
  }
  async attempt(draftId: string) {
    return this.transact("readonly", (data) => data.attempts.get(draftId), {
      draftIds: [],
      noPhotos: true,
      attemptId: draftId,
    });
  }
  // The tab's sessionStorage can disappear while the device still holds
  // the exact operation. Only inspect the newest sent, unfinished batch.
  async interruptedBatch() {
    const db = await this.open();
    const rows = await request<LocalDraftAttempt[]>(
      db.transaction("attempts").objectStore("attempts").getAll(),
    );
    return rows
      .filter(
        (row) =>
          row.batch &&
          row.sentAt &&
          Date.now() - row.sentAt < 86400000 &&
          validDraftId(row.operationId),
      )
      .sort((a, b) => b.createdAt - a.createdAt)[0];
  }
  async updateAttempt(attempt: LocalDraftAttempt) {
    await this.transact(
      "readwrite",
      (data) => {
        const row = this.row(data, attempt.draftId);
        if (row.operation_id !== attempt.operationId || !busy(row))
          throw conflict();
        data.tx.objectStore("attempts").put(attempt);
      },
      { draftIds: [attempt.draftId], noPhotos: true },
    );
  }
  /** Detach all photos before the transaction. Never expose a partial batch. */
  async importGuestBatch(
    groups: { id: string; photos: { id: string; blob: Blob }[] }[],
    settings: DraftSettings,
    result?: GuestText & { language: string; front?: Blob },
  ) {
    const ids = groups.map(({ id }) => id);
    const importId = ids[0];
    if (
      !groups.length ||
      groups.length > DRAFT_LIMITS.batch ||
      groups.some(
        ({ id, photos }) =>
          !validDraftId(id) ||
          !photos.length ||
          photos.length > DRAFT_LIMITS.photos,
      )
    )
      throw conflict();
    const photos = groups.flatMap((group) => group.photos);
    const blobs = photos.map(({ blob }) => blob);
    if (result?.front) blobs.push(result.front);
    if (
      photos.length > DRAFT_LIMITS.importPhotos ||
      photos.some(({ id }) => !validDraftId(id)) ||
      blobs.some(
        (blob) =>
          blob.type !== "image/jpeg" ||
          !blob.size ||
          blob.size > DRAFT_LIMITS.uploadBytes,
      )
    )
      throw conflict();

    const prepared = await preparePhotos(blobs);
    await this.transact(
      "readwrite",
      (data) => {
        if (data.drafts.size) {
          // A tab may have committed the batch before the temporary record was
          // cleared. Only resume an exact, untouched import. Never append to it.
          groups.forEach((group, index) => {
            const row = this.row(data, group.id);
            const first = index === 0 && result;
            const saved = this.view(data, row).photos;
            const sources = sourcePhotos(saved);
            if (
              row.version !== 1 ||
              row.state !== "draft" ||
              row.operation_state !== (first ? "succeeded" : "idle") ||
              saved.length !==
                group.photos.length + (first && first.front ? 1 : 0) ||
              (first &&
                (row.operation_id !== importId ||
                  row.title !== first.title ||
                  row.description !== first.description ||
                  (first.front && row.modelPhotos?.jobId !== first.receipt))) ||
              sources.length !== group.photos.length ||
              sources.some(
                (photo, i) =>
                  photo.import_id !== importId ||
                  photo.id !== group.photos[i].id ||
                  photo.bytes !== group.photos[i].blob.size,
              )
            )
              throw conflict();
          });
          return;
        }
        if (data.draftCount + groups.length > DRAFT_LIMITS.drafts)
          throw localDraftError(
            "draft_limit",
            uiText(
              "You have 500 saved items. Delete unused items to make space.",
            ),
          );
        const used = [...data.photos.values()].reduce(
          (sum, p) => sum + p.bytes + (p.original_bytes || 0),
          0,
        );
        if (
          used + blobs.reduce((sum, blob) => sum + blob.size, 0) >
          DRAFT_LIMITS.storageBytes
        )
          throw localDraftError(
            "storage_limit",
            uiText("This browser's storage is full."),
          );

        const add = (photo: DraftPhoto, blob: Blob) => {
          data.tx
            .objectStore("photos")
            .add({ ...photo, group_key: photo.draft_id });
          data.tx
            .objectStore("blobs")
            .add({ id: photo.id, ...prepared.get(blob)! });
        };
        const timestamp = Date.now();
        groups.forEach((group, index) => {
          // The library shows newest first, including on a later reload.
          const now = new Date(timestamp - index).toISOString();
          const first = index === 0 ? result : undefined;
          const row = newRow(
            group.id,
            first
              ? {
                  ...settings,
                  titleLanguageCode: first.language,
                  descriptionLanguageCode: first.language,
                }
              : settings,
            now,
          );
          const sources = group.photos.map(
            ({ id, blob }, i): DraftPhoto => ({
              id,
              draft_id: group.id,
              import_id: importId,
              position: i + (first?.front ? 1 : 0),
              bytes: blob.size,
              status: "ready",
              created_at: now,
            }),
          );
          sources.forEach((photo, i) => add(photo, group.photos[i].blob));
          if (first) setGuestText(row, first, true);
          if (first?.front) {
            const jobId = first.receipt;
            row.modelPhotos = {
              jobId,
              status: "attached",
              attached: true,
              eligible: true,
              receivedSlots: ["primary"],
              sourceSignature: sourcePhotoSignature(sources),
            };
            add(
              {
                id: crypto.randomUUID(),
                draft_id: group.id,
                import_id: jobId,
                position: 0,
                bytes: first.front.size,
                status: "ready",
                created_at: now,
                origin: "model",
                modelJobId: jobId,
                modelSlot: "primary",
              },
              first.front,
            );
          }
          data.tx.objectStore("drafts").add(row);
        });
      },
      { draftIds: ids },
    );
  }
  // Save text only after all photos have been detached from temporary storage.
  // Concurrent auth tabs must never overwrite edits or start a second request.
  async importGuestText(id: string, result: GuestText & { front?: string }) {
    await this.transact(
      "readwrite",
      (data) => {
        const row = this.row(data, id);
        if (row.operation_state !== "idle" || row.title || row.description)
          return;
        setGuestText(row, result);
        if (result.front)
          row.modelPhotos = {
            jobId: result.receipt,
            status: "adding",
            eligible: true,
            sourceSignature: sourcePhotoSignature(
              [...data.photos.values()].filter((p) => p.draft_id === id),
            ),
          };
        this.saveRow(data, row);
      },
      { draftIds: [id], noPhotos: !result.front },
    );
  }
  async finishAttempt(
    draftId: string,
    operationId: string,
    state: "pending" | "failed" | "succeeded",
    result?: MobileGenerationResult,
  ) {
    await this.transact(
      "readwrite",
      (data) => {
        const row = this.row(data, draftId);
        if (row.operation_id !== operationId) throw conflict();
        if (row.operation_state === "succeeded") return;
        if (result) {
          if (
            !result.title.trim() ||
            result.title.length > 200 ||
            !result.description.trim() ||
            result.description.length > 10000
          )
            throw localDraftError(
              "invalid_result",
              uiText("The generated text could not be saved."),
            );
          row.title = result.title;
          row.description = result.description;
          const variants: DraftTextVariants = {};
          if (
            result.shortTitle &&
            result.shortTitle.length < result.title.length
          )
            variants.title = { text: result.shortTitle, switched: false };
          const longer = Boolean(
            result.shortDescription &&
            result.description === result.shortDescription,
          );
          const alternative = longer
            ? result.longDescription
            : result.shortDescription;
          if (
            alternative &&
            (longer
              ? alternative.length > result.description.length
              : alternative.length < result.description.length)
          ) {
            variants.description = {
              text: alternative,
              switched: false,
              longer,
            };
          }
          row.textVariants = Object.keys(variants).length
            ? variants
            : undefined;

          if (result.modelPhotos) {
            const signature = sourcePhotoSignature(
              [...data.photos.values()].filter((p) => p.draft_id === draftId),
            );
            if (
              row.modelPhotos?.jobId !== result.modelPhotos.jobId ||
              row.modelPhotos.sourceSignature !== signature
            )
              row.modelPhotos = {
                ...result.modelPhotos,
                sourceSignature: signature,
              };
          }
          if (state === "succeeded")
            row.editEvidence = {
              ...editBaseline(
                operationId,
                result,
                data.attempts.get(draftId)?.batch || false,
              ),
              requestedAt: data.attempts.get(draftId)?.requestedAt,
              alternatives: {
                title: variants.title?.text,
                description: variants.description?.text,
              },
            };
        }
        row.operation_state = state;
        this.saveRow(data, row);
        if (state !== "pending")
          data.tx.objectStore("attempts").delete(draftId);
      },
      { draftIds: [draftId], itemPhotos: draftId, attemptId: draftId },
    );
  }
  async updateModelPhotos(
    draftId: string,
    jobId: string,
    patch: Partial<DraftModelPhotos>,
  ) {
    await this.transact(
      "readwrite",
      (data) => {
        const row = this.row(data, draftId);
        if (row.modelPhotos?.jobId !== jobId || row.state !== "draft") return;
        // Progress is independent of text revisions and must not conflict with typing.
        row.modelPhotos = {
          ...row.modelPhotos,
          status: patch.status || row.modelPhotos.status,
          ...(patch.eligible !== undefined ? { eligible: patch.eligible } : {}),
          ...(patch.canRetry !== undefined ? { canRetry: patch.canRetry } : {}),
        };
        data.tx.objectStore("drafts").put(row);
      },
      { draftIds: [draftId], noPhotos: true },
    );
  }
  async copyContext(
    draft: Draft,
    field: "title" | "description",
    text: string,
  ) {
    const copiedAt = Date.now();
    return this.transact(
      "readonly",
      (data) => {
        const row = data.drafts.get(draft.id);
        const evidence = row?.editEvidence;
        if (
          !evidence ||
          draft.operation_state !== "succeeded" ||
          evidence.operationId !== draft.operation_id ||
          Date.now() - evidence.generatedAt > 7 * 86400000
        )
          return { resultStatus: "unknown" };
        const alternate = evidence.alternatives?.[field];
        const resultStatus =
          text === evidence.original[field]
            ? "generated"
            : text === alternate
              ? "alternate"
              : !evidence.alternatives && draft.textVariants?.[field]
                ? "unknown"
                : "edited";
        return {
          operationId: evidence.operationId,
          resultStatus,
          ...sinceGenerate(evidence.requestedAt, copiedAt),
        };
      },
      { draftIds: [draft.id], noPhotos: true },
    );
  }
  /** Atomic across tabs/reopens. Claims are best effort, never retried with private text. */
  async claimEditObservation(
    draftId: string,
    kind: "visible" | "idle" | "leave",
  ) {
    const observedAt = Date.now();
    return this.transact(
      "readwrite",
      (data) => {
        const row = this.row(data, draftId);
        const evidence = row.editEvidence;
        if (
          !evidence ||
          evidence.operationId !== row.operation_id ||
          row.operation_state !== "succeeded"
        )
          return null;
        if (Date.now() - evidence.generatedAt > 7 * 86400000) {
          delete row.editEvidence;
          data.tx.objectStore("drafts").put(row);
          return null;
        }
        const context: Record<string, unknown> = {
          generationAttemptId: evidence.operationId,
          generationRequestId: evidence.operationId,
          mode:
            (evidence.guest ? "guest_saved_draft" : "saved_draft") +
            (evidence.batch ? "_batch" : ""),
          titleLanguageCode: row.settings.titleLanguageCode,
          descriptionLanguageCode: row.settings.descriptionLanguageCode,
        };
        if (kind === "visible") {
          if (evidence.exposed) return null;
          evidence.exposed = true;
          Object.assign(
            context,
            sinceGenerate(evidence.requestedAt, observedAt),
          );
        } else {
          // Variant switches have their own event. Compare edits in the original text slots.
          const current = {
            title: row.textVariants?.title?.switched
              ? row.textVariants.title.text
              : row.title,
            description: row.textVariants?.description?.switched
              ? row.textVariants.description.text
              : row.description,
          };
          if (
            !evidence.exposed ||
            evidence.sequence >= (kind === "leave" ? 3 : 2) ||
            (current.title === evidence.previous.title &&
              current.description === evidence.previous.description)
          )
            return null;
          Object.assign(context, {
            editSequence: ++evidence.sequence,
            editSnapshotReason: kind,
            editDelayMs: Math.max(0, Date.now() - evidence.generatedAt),
            summaryLimit: 3,
          });
          for (const field of ["title", "description"] as const) {
            const original = evidence.original[field];
            const changed = current[field] !== original;
            context[field + "Changed"] = changed;
            context[field + "LengthDelta"] =
              current[field].length - original.length;
            if (
              changed &&
              original.length <= 6000 &&
              current[field].length <= 6000
            ) {
              const name = field === "title" ? "Title" : "Description";
              context["generated" + name] = original;
              context["final" + name] = current[field];
            }
          }
          evidence.previous = current;
        }
        data.tx.objectStore("drafts").put(row);
        return context;
      },
      { draftIds: [draftId], noPhotos: true },
    );
  }
  async attachModelPhotos(
    draftId: string,
    jobId: string,
    images: Blob[] | { slot: "primary" | "secondary"; blob: Blob }[],
    frontOnly = false,
  ) {
    const slots = ["primary", "secondary"] as const;
    const legacy = images.every((image) => image instanceof Blob);
    const entries = images.map((image, index) =>
      image instanceof Blob ? { slot: slots[index], blob: image } : image,
    );
    if (
      !entries.length ||
      entries.length > 2 ||
      (legacy && entries.length !== 2) ||
      new Set(entries.map((entry) => entry.slot)).size !== entries.length ||
      entries.some(
        ({ slot, blob: b }) =>
          !slots.includes(slot) ||
          !(b instanceof Blob) ||
          b.type !== "image/jpeg" ||
          !b.size ||
          b.size > DRAFT_LIMITS.uploadBytes,
      )
    )
      throw localDraftError(
        "invalid_model_photos",
        uiText("Couldn’t add model photos."),
      );
    const prepared = await preparePhotos(entries.map((entry) => entry.blob));
    await this.transact(
      "readwrite",
      (data) => {
        const row = this.row(data, draftId);
        if (row.modelPhotos?.jobId !== jobId || row.state !== "draft")
          throw localDraftError(
            "photo_source_changed",
            uiText("This item changed."),
          );
        if (row.modelPhotos.attached) return;
        const existing = [...data.photos.values()].filter(
          (p) => p.draft_id === draftId,
        );
        if (sourcePhotoSignature(existing) !== row.modelPhotos.sourceSignature)
          throw localDraftError(
            "photo_source_changed",
            uiText("This item's photos changed."),
          );
        const current = existing.filter(
          (p) => p.origin === "model" && p.modelJobId === jobId,
        );
        const received = new Set(
          row.modelPhotos.receivedSlots ||
            current.flatMap((p) => (p.modelSlot ? [p.modelSlot] : [])),
        );
        const additions = entries.filter((entry) => !received.has(entry.slot));
        if (!additions.length) return;
        const obsolete = existing.filter(
          (p) => p.origin === "model" && p.modelJobId !== jobId,
        );
        const total = [...data.photos.values()]
          .filter((p) => !obsolete.some((old) => old.id === p.id))
          .reduce((sum, p) => sum + p.bytes + (p.original_bytes || 0), 0);
        if (
          total + additions.reduce((sum, entry) => sum + entry.blob.size, 0) >
          DRAFT_LIMITS.storageBytes
        )
          throw localDraftError(
            "storage_limit",
            uiText("This browser's storage is full."),
          );
        obsolete.forEach((p) => {
          data.tx.objectStore("photos").delete(p.id);
          data.tx.objectStore("blobs").delete(p.id);
        });
        additions.forEach(({ blob, slot }) => {
          const photo: DraftPhoto = {
            id: crypto.randomUUID(),
            import_id: jobId,
            draft_id: draftId,
            position: slots.indexOf(slot),
            bytes: blob.size,
            status: "ready",
            origin: "model",
            modelJobId: jobId,
            modelSlot: slot,
            created_at: new Date().toISOString(),
          };
          this.putPhoto(data, photo);
          data.tx
            .objectStore("blobs")
            .put({ id: photo.id, ...prepared.get(blob)! });
          current.push(photo);
          received.add(slot);
        });
        [
          ...current.sort(
            (a, b) => slots.indexOf(a.modelSlot!) - slots.indexOf(b.modelSlot!),
          ),
          ...sourcePhotos(existing).sort((a, b) => a.position - b.position),
        ].forEach((p, position) => {
          p.position = position;
          this.putPhoto(data, p);
        });
        const attached = frontOnly
          ? received.has("primary")
          : slots.every((slot) => received.has(slot));
        row.modelPhotos = {
          ...row.modelPhotos,
          status: attached ? "attached" : row.modelPhotos.status,
          attached,
          receivedSlots: slots.filter((slot) => received.has(slot)),
        };
        // No text or input revision changes: source images and editable text are untouched.
        data.tx.objectStore("drafts").put(row);
      },
      { draftIds: [draftId] },
    );
  }
  dispose() {
    this.disposed = true;
    void this.connection?.then((db) => db.close()).catch(() => {});
    this.urls.forEach((url) => URL.revokeObjectURL(url));
    this.urls.clear();
    this.urlRevisions.clear();
  }
}
