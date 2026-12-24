import { beforeEach, expect, it, vi } from "vitest";
import { LocalDraftStore } from "../localDraftStore";
import { DEFAULT_DRAFT_SETTINGS, DRAFT_LIMITS } from "../draftContracts";

let first: LocalDraftStore;
const id = () => crypto.randomUUID();
const jpeg = () =>
  new Blob([new Uint8Array([255, 216, 255, 217])], { type: "image/jpeg" });
beforeEach(async () => {
  const { IDBFactory, IDBKeyRange } = await import("fake-indexeddb");
  vi.stubGlobal("indexedDB", new IDBFactory());
  vi.stubGlobal("IDBKeyRange", IDBKeyRange);
  first = new LocalDraftStore("account-one");
});
const create = (store = first, photoIds: string[] = []) =>
  store.action("create", {
    id: id(),
    settings: DEFAULT_DRAFT_SETTINGS,
    photoIds,
  });
const photo = async (draftId?: string) => {
  const photoId = id();
  return first.upload(jpeg(), {
    photoId,
    importId: id(),
    ...(draftId ? { draftId } : {}),
  });
};

async function requirePhotoBytes(run: () => Promise<void>) {
  const { IDBObjectStore } = await import("fake-indexeddb");
  const guards = (["add", "put"] as const).map((method) => {
    const write = IDBObjectStore.prototype[method];
    return vi
      .spyOn(IDBObjectStore.prototype, method)
      .mockImplementation(function (
        this: InstanceType<typeof IDBObjectStore>,
        value,
        key,
      ) {
        if (this.name === "blobs") {
          if (value.blob instanceof Blob || value.original instanceof Blob)
            throw new DOMException(
              "Error preparing Blob/File data to be stored in object store",
              "UnknownError",
            );
          expect(value.blob).toBeInstanceOf(ArrayBuffer);
          expect(value.type).toBe("image/jpeg");
          if (value.original) {
            expect(value.original).toBeInstanceOf(ArrayBuffer);
            expect(value.originalType).toBe("image/jpeg");
          }
        }
        return write.call(this, value, key);
      });
  });
  try {
    await run();
  } finally {
    guards.forEach((guard) => guard.mockRestore());
  }
}

it("saves member and guest photos when IndexedDB rejects Blob writes and returns JPEGs in order", async () => {
  await requirePhotoBytes(async () => {
    const image = (label: string) => new Blob([label], { type: "image/jpeg" });
    const member = await create();
    const source = await first.upload(
      new File(["member"], "item.jpg", { type: "image/jpeg" }),
      {
        draftId: member.id,
        photoId: id(),
        importId: id(),
      },
    );
    const receipt = id();
    await first.importGuestText(member.id, {
      title: "Bag",
      description: "Leather",
      receipt,
      front: "pending",
    });
    await first.attachModelPhotos(
      member.id,
      receipt,
      [{ slot: "primary", blob: image("model") }],
      true,
    );
    const groups = [["front", "back"], ["coat"]].map((labels) => ({
      id: id(),
      photos: labels.map((label) => ({ id: id(), blob: image(label) })),
    }));
    const result = {
      title: "Shirt",
      description: "Cotton",
      receipt: id(),
      language: "en",
      front: image("cover"),
    };
    await first.importGuestBatch(groups, DEFAULT_DRAFT_SETTINGS, result);
    first.dispose();
    first = new LocalDraftStore("account-one");
    await first.importGuestBatch(groups, DEFAULT_DRAFT_SETTINGS, result);
    const drafts = await Promise.all(
      [member, ...groups].map(({ id }) =>
        first.action("detail", { draftId: id }),
      ),
    );
    expect(drafts[0].photos[1].id).toBe(source.id);
    const files = await first.photoFiles(
      drafts.flatMap((draft) => draft.photos.map((p) => p.id)),
    );
    expect(
      files.every((file) => file instanceof Blob && file.type === "image/jpeg"),
    ).toBe(true);
    expect(await Promise.all(files.map((file) => file.text()))).toEqual([
      "model",
      "member",
      "cover",
      "front",
      "back",
      "coat",
    ]);
  });
});

it("leaves no partial batch if a later image cannot be detached", async () => {
  const broken = jpeg();
  vi.spyOn(broken, "arrayBuffer").mockResolvedValue(new ArrayBuffer(0));
  const groups = [jpeg(), broken].map((blob) => ({
    id: id(),
    photos: [{ id: id(), blob }],
  }));
  await expect(
    first.importGuestBatch(groups, DEFAULT_DRAFT_SETTINGS),
  ).rejects.toMatchObject({
    code: "local_storage_unavailable",
  });
  expect(await first.list()).toMatchObject({ drafts: [], imports: [] });
  await expect(
    first.photoFiles([groups[0].photos[0].id]),
  ).rejects.toMatchObject({ code: "photo_not_found" });
});

it("keeps batch picker order across parallel saves, reload and explicit grouping", async () => {
  const ids = [id(), id(), id(), id()];
  const imports = [id(), id()];
  const times = ["2026-12-14T12:00:00.000Z", "2026-12-14T12:00:01.000Z"];
  for (const index of [2, 1, 3, 0]) {
    const batch = index < 3 ? 0 : 1;
    await first.upload(
      jpeg(),
      { photoId: ids[index], importId: imports[batch] },
      { at: times[batch], index: batch ? 0 : index },
    );
  }
  first.dispose();
  first = new LocalDraftStore("account-one");
  expect((await first.list()).imports.map((p) => p.id)).toEqual(ids);
  const grouped = await create(first, [ids[2], ids[0]]);
  expect(grouped.photos.map((p) => p.id)).toEqual([ids[2], ids[0]]);
  expect((await first.list()).imports.map((p) => p.id)).toEqual([
    ids[1],
    ids[3],
  ]);
});

it.each(["nl", "fr", "cs-CZ"])(
  "keeps edit evidence protocol keys and user text unchanged in %s",
  async (language) => {
    const previous = globalThis.navigator;
    vi.stubGlobal("navigator", { languages: [language], language });
    try {
      let draft = await create();
      await photo(draft.id);
      draft = await first.action("detail", { draftId: draft.id });
      const operationId = id();
      await first.beginAttempt(
        draft.id,
        { operationId, inputVersion: draft.input_version },
        false,
      );
      await first.finishAttempt(draft.id, operationId, "succeeded", {
        title: "Original user title",
        description: "Original user description",
      } as any);
      draft = await first.action("detail", { draftId: draft.id });
      await first.claimEditObservation(draft.id, "visible");
      draft = await first.action("save", {
        draftId: draft.id,
        expectedVersion: draft.version,
        title: "Your drafts",
      });
      expect(draft.title).toBe("Your drafts");
      const evidence = await first.claimEditObservation(draft.id, "idle");
      expect(evidence).toMatchObject({
        titleChanged: true,
        descriptionChanged: false,
        generatedTitle: "Original user title",
        finalTitle: "Your drafts",
      });
      expect(evidence).not.toHaveProperty("titleGewijzigd");
    } finally {
      first.dispose();
      vi.stubGlobal("navigator", previous);
    }
  },
);

it("attaches a generated pair atomically before ten originals and never reattaches a removed model photo", async () => {
  let draft = await create();
  for (let n = 0; n < 10; n++) await photo(draft.id);
  draft = await first.action("detail", { draftId: draft.id });
  const operationId = id(),
    jobId = id();
  await first.beginAttempt(
    draft.id,
    { operationId, inputVersion: draft.input_version },
    false,
  );
  await first.finishAttempt(draft.id, operationId, "succeeded", {
    title: "Saved text",
    description: "Saved description",
    modelPhotos: { jobId, status: "queued" },
  } as any);
  await first.attachModelPhotos(draft.id, jobId, [jpeg(), jpeg()]);
  draft = await first.action("detail", { draftId: draft.id });
  expect(draft.photos).toHaveLength(12);
  expect(draft.photos.slice(0, 2).every((p) => p.origin === "model")).toBe(
    true,
  );
  expect(draft.title).toBe("Saved text");
  expect(await first.claimEditObservation(draft.id, "visible")).toMatchObject({
    generationAttemptId: operationId,
    mode: "saved_draft",
  });
  await first.action("removePhoto", { photoId: draft.photos[0].id });
  await first.attachModelPhotos(draft.id, jobId, [jpeg(), jpeg()]);
  expect(
    (await first.action("detail", { draftId: draft.id })).photos,
  ).toHaveLength(11);
});
it("reports the exact copied variant and time without returning any draft text", async () => {
  let draft = await create();
  await photo(draft.id);
  draft = await first.action("detail", { draftId: draft.id });
  const operationId = id(),
    requestedAt = Date.now() - 4000;
  await first.beginAttempt(
    draft.id,
    { operationId, inputVersion: draft.input_version, requestedAt },
    false,
  );
  await first.finishAttempt(draft.id, operationId, "succeeded", {
    title: "Blue coat",
    shortTitle: "Coat",
    description: "Blue belted coat.",
    shortDescription: "Blue coat.",
    longDescription: "Blue belted coat.",
  } as any);
  draft = await first.action("detail", { draftId: draft.id });
  const visible = await first.claimEditObservation(draft.id, "visible");
  expect(visible?.elapsedMs).toBeGreaterThanOrEqual(4000);
  for (const [text, resultStatus] of [
    ["Blue belted coat.", "generated"],
    ["Blue coat.", "alternate"],
    ["My own copy", "edited"],
  ]) {
    expect(await first.copyContext(draft, "description", text)).toEqual({
      operationId,
      resultStatus,
      elapsedMs: expect.any(Number),
    });
  }
  expect(
    await first.copyContext({ ...draft, operation_id: id() }, "title", "Coat"),
  ).toEqual({ resultStatus: "unknown" });
});
it("attaches slots independently across tabs without resurrecting seller deletions", async () => {
  let draft = await create();
  await photo(draft.id);
  draft = await first.action("detail", { draftId: draft.id });
  const operationId = id(),
    jobId = id();
  await first.beginAttempt(
    draft.id,
    { operationId, inputVersion: draft.input_version },
    false,
  );
  await first.finishAttempt(draft.id, operationId, "succeeded", {
    title: "Saved text",
    description: "Saved description",
    modelPhotos: { jobId, status: "generating" },
  } as any);
  await first.attachModelPhotos(draft.id, jobId, [
    { slot: "secondary", blob: jpeg() },
  ]);
  draft = await first.action("detail", { draftId: draft.id });
  expect(draft.modelPhotos).toMatchObject({
    status: "generating",
    receivedSlots: ["secondary"],
    attached: false,
  });
  expect(draft.photos[0].modelSlot).toBe("secondary");
  const second = new LocalDraftStore("account-one");
  try {
    await first.action("removePhoto", { photoId: draft.photos[0].id });
    draft = await first.action("detail", { draftId: draft.id });
    await first.action("save", {
      draftId: draft.id,
      expectedVersion: draft.version,
      title: "Seller edited title",
    });
    await Promise.all(
      [first, second].map((store) =>
        store.attachModelPhotos(draft.id, jobId, [
          { slot: "primary", blob: jpeg() },
          { slot: "secondary", blob: jpeg() },
        ]),
      ),
    );
    draft = await second.action("detail", { draftId: draft.id });
    expect(draft.modelPhotos?.attached).toBe(true);
    expect(
      draft.photos.filter((p) => p.origin === "model").map((p) => p.modelSlot),
    ).toEqual(["primary"]);
    expect(draft.photos).toHaveLength(2);
    expect(draft.title).toBe("Seller edited title");
    expect(draft.description).toBe("Saved description");
  } finally {
    second.dispose();
  }
});

it("rejects stale photo attachments and never moves generated photos into the source pool", async () => {
  let draft = await create();
  await photo(draft.id);
  draft = await first.action("detail", { draftId: draft.id });
  const operationId = id(),
    jobId = id();
  await first.beginAttempt(
    draft.id,
    { operationId, inputVersion: draft.input_version },
    false,
  );
  await first.finishAttempt(draft.id, operationId, "succeeded", {
    title: "Text",
    description: "Description",
    modelPhotos: { jobId, status: "queued" },
  } as any);
  await photo(draft.id);
  await expect(
    first.attachModelPhotos(draft.id, jobId, [jpeg(), jpeg()]),
  ).rejects.toMatchObject({ code: "photo_source_changed" });
  const next = id();
  draft = await first.action("detail", { draftId: draft.id });
  await first.beginAttempt(
    draft.id,
    { operationId: next, inputVersion: draft.input_version },
    false,
  );
  await first.finishAttempt(draft.id, next, "succeeded", {
    title: "Text",
    description: "Description",
    modelPhotos: { jobId: id(), status: "queued" },
  } as any);
  draft = await first.action("detail", { draftId: draft.id });
  await first.attachModelPhotos(draft.id, draft.modelPhotos!.jobId, [
    jpeg(),
    jpeg(),
  ]);
  draft = await first.action("detail", { draftId: draft.id });
  await first.action("group", {
    draftId: draft.id,
    expectedVersion: draft.version,
    photoIds: draft.photos.filter((p) => p.origin !== "model").map((p) => p.id),
  });
  expect((await first.list()).imports.some((p) => p.origin === "model")).toBe(
    false,
  );
});

it("captures saved text across reopening, caps snapshots across tabs and preserves full undo", async () => {
  let draft = await create();
  await photo(draft.id);
  draft = await first.action("detail", { draftId: draft.id });
  const operationId = id();
  await first.beginAttempt(
    draft.id,
    { operationId, inputVersion: draft.input_version },
    true,
  );
  await first.finishAttempt(draft.id, operationId, "succeeded", {
    title: "Blue coat",
    description: "Wool coat",
  } as any);
  draft = await first.action("detail", { draftId: draft.id });
  expect(draft).not.toHaveProperty("editEvidence");
  expect(await first.claimEditObservation(draft.id, "idle")).toBeNull();
  expect(await first.claimEditObservation(draft.id, "visible")).toMatchObject({
    generationAttemptId: operationId,
    generationRequestId: operationId,
    mode: "saved_draft_batch",
  });
  const reopened = new LocalDraftStore("account-one");
  expect(await reopened.claimEditObservation(draft.id, "visible")).toBeNull();
  draft = await reopened.action("save", {
    draftId: draft.id,
    expectedVersion: draft.version,
    title: "Blue coat size M",
  });
  const claims = await Promise.all([
    first.claimEditObservation(draft.id, "idle"),
    reopened.claimEditObservation(draft.id, "idle"),
  ]);
  expect(claims.filter(Boolean)).toHaveLength(1);
  expect(claims.find(Boolean)).toMatchObject({
    editSequence: 1,
    titleChanged: true,
    generatedTitle: "Blue coat",
    finalTitle: "Blue coat size M",
    descriptionChanged: false,
  });
  await expect(
    reopened.action("save", {
      draftId: draft.id,
      expectedVersion: draft.version - 1,
      title: "wrong",
    }),
  ).rejects.toMatchObject({ code: "draft_conflict" });
  expect(await first.claimEditObservation(draft.id, "idle")).toBeNull();
  draft = await reopened.action("save", {
    draftId: draft.id,
    expectedVersion: draft.version,
    description: "Wool coat with pockets",
  });
  expect(await first.claimEditObservation(draft.id, "idle")).toMatchObject({
    editSequence: 2,
    descriptionChanged: true,
    generatedDescription: "Wool coat",
    finalDescription: "Wool coat with pockets",
  });
  draft = await reopened.action("save", {
    draftId: draft.id,
    expectedVersion: draft.version,
    title: "Blue coat",
    description: "Wool coat",
  });
  expect(await first.claimEditObservation(draft.id, "idle")).toBeNull();
  expect(await first.claimEditObservation(draft.id, "leave")).toMatchObject({
    editSequence: 3,
    titleChanged: false,
    descriptionChanged: false,
  });
  draft = await reopened.action("save", {
    draftId: draft.id,
    expectedVersion: draft.version,
    title: "Blue coat L",
  });
  expect(await reopened.claimEditObservation(draft.id, "leave")).toBeNull();
  await expect(
    new LocalDraftStore("someone-else").claimEditObservation(
      draft.id,
      "visible",
    ),
  ).rejects.toMatchObject({ code: "draft_not_found" });
  const next = id();
  await first.beginAttempt(
    draft.id,
    { operationId: next, inputVersion: draft.input_version },
    false,
  );
  await first.finishAttempt(draft.id, next, "succeeded", {
    title: "New output",
    description: "New details",
  } as any);
  expect(await first.claimEditObservation(draft.id, "visible")).toMatchObject({
    generationAttemptId: next,
    mode: "saved_draft",
  });
  reopened.dispose();
});

it("does not invent originals for old drafts or retain an expired baseline in a new snapshot", async () => {
  let draft = await create();
  draft = await first.action("save", {
    draftId: draft.id,
    expectedVersion: draft.version,
    title: "Manual or old text",
  });
  expect(await first.claimEditObservation(draft.id, "visible")).toBeNull();
  await photo(draft.id);
  draft = await first.action("detail", { draftId: draft.id });
  const operationId = id();
  await first.beginAttempt(
    draft.id,
    { operationId, inputVersion: draft.input_version },
    false,
  );
  await first.finishAttempt(draft.id, operationId, "succeeded", {
    title: "Generated",
    description: "Details",
  } as any);
  const now = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 8 * 86400000);
  try {
    expect(await first.claimEditObservation(draft.id, "visible")).toBeNull();
  } finally {
    now.mockRestore();
  }
  expect(await first.claimEditObservation(draft.id, "visible")).toBeNull();
});

it("edits only one photo and preserves its original, text, order and fresh preview across connections", async () => {
  let draft = await create();
  const a = await photo(draft.id);
  const b = await photo(draft.id);
  draft = await first.action("detail", { draftId: draft.id });
  await first.action("save", {
    draftId: draft.id,
    expectedVersion: draft.version,
    title: "Keep title",
    description: "Keep description",
  });
  const other = new LocalDraftStore("account-one");
  const before = await other.action("detail", { draftId: draft.id });
  const edited = new Blob(["edited jpeg"], { type: "image/jpeg" });
  const changed = await first.editPhoto(
    { draftId: draft.id, photoId: b.id, revision: 0 },
    edited,
  );
  expect(changed).toMatchObject({
    title: "Keep title",
    description: "Keep description",
    input_version: before.input_version + 1,
  });
  expect(changed.photos.map((p) => p.id)).toEqual([a.id, b.id]);
  expect(changed.photos[1]).toMatchObject({
    revision: 1,
    original_bytes: jpeg().size,
    bytes: edited.size,
  });
  const after = await other.action("detail", { draftId: draft.id });
  expect(after.photos[1].url).not.toBe(before.photos[1].url);
  expect(await (await other.photoFiles([b.id]))[0].text()).toBe("edited jpeg");
  await first.editPhoto(
    { draftId: draft.id, photoId: b.id, revision: 1 },
    new Blob(["second edit"], { type: "image/jpeg" }),
  );
  const restored = await other.editPhoto(
    { draftId: draft.id, photoId: b.id, revision: 2 },
    null,
  );
  expect(restored.photos[1].original_bytes).toBeUndefined();
  expect(await (await other.photoFiles([b.id]))[0].arrayBuffer()).toEqual(
    await jpeg().arrayBuffer(),
  );
  expect(restored.photos[1].revision).toBe(3);
});

it("serializes photo edits across tabs and rejects stale or generating writes", async () => {
  let draft = await create();
  const p = await photo(draft.id);
  const other = new LocalDraftStore("account-one");
  const input = { draftId: draft.id, photoId: p.id, revision: 0 };
  const edits = await Promise.allSettled([
    first.editPhoto(input, jpeg()),
    other.editPhoto(input, jpeg()),
  ]);
  expect(edits.filter((result) => result.status === "fulfilled")).toHaveLength(
    1,
  );
  expect(edits.find((result) => result.status === "rejected")).toMatchObject({
    reason: { code: "draft_conflict" },
  });
  draft = await first.action("detail", { draftId: draft.id });
  await first.beginAttempt(
    draft.id,
    { operationId: id(), inputVersion: draft.input_version },
    false,
  );
  await expect(
    first.editPhoto({ ...input, revision: 1 }, jpeg()),
  ).rejects.toMatchObject({ code: "generation_in_progress" });
  await expect(
    first.editPhoto({ ...input, revision: 1 }, null),
  ).rejects.toMatchObject({ code: "generation_in_progress" });
});

it("rejects moved, deleted and other-account photos instead of replacing another photo", async () => {
  const p = await photo();
  let a = await create(first, [p.id]);
  const b = await create();
  await first.action("group", {
    draftId: b.id,
    expectedVersion: b.version,
    photoIds: [p.id],
    sourceVersions: { [a.id]: a.version },
  });
  await expect(
    first.editPhoto({ draftId: a.id, photoId: p.id, revision: 0 }, jpeg()),
  ).rejects.toMatchObject({ code: "photo_not_found" });
  await expect(
    new LocalDraftStore("account-two").editPhoto(
      { draftId: b.id, photoId: p.id, revision: 0 },
      jpeg(),
    ),
  ).rejects.toMatchObject({ code: "photo_not_found" });
  await first.action("removePhoto", { photoId: p.id });
  await expect(
    first.editPhoto({ draftId: b.id, photoId: p.id, revision: 0 }, jpeg()),
  ).rejects.toMatchObject({ code: "photo_not_found" });
});

it("accounts for the original backup in the existing cap and rolls back a rejected edit", async () => {
  const draft = await create();
  const p = await photo(draft.id);
  const cap = vi.spyOn(DRAFT_LIMITS, "storageBytes", "get");
  cap.mockReturnValue(jpeg().size * 2 - 1);
  try {
    await expect(
      first.editPhoto(
        { draftId: draft.id, photoId: p.id, revision: 0 },
        jpeg(),
      ),
    ).rejects.toMatchObject({ code: "storage_limit" });
    const saved = await first.action("detail", { draftId: draft.id });
    expect(saved.photos[0].revision || 0).toBe(0);
    expect(await (await first.photoFiles([p.id]))[0].arrayBuffer()).toEqual(
      await jpeg().arrayBuffer(),
    );
  } finally {
    cap.mockRestore();
  }
});

it("persists JPEGs and edits across connections while isolating accounts", async () => {
  let draft = await create();
  const p = await photo(draft.id);
  draft = await first.action("detail", { draftId: draft.id });
  await first.action("save", {
    draftId: draft.id,
    expectedVersion: draft.version,
    title: "Dress",
    description: "Details",
  });
  first.dispose();
  const reopened = new LocalDraftStore("account-one");
  const saved = await reopened.action("detail", { draftId: draft.id });
  expect(saved.title).toBe("Dress");
  expect(saved.photos[0].url).toMatch(/^blob:/);
  expect(await (await reopened.photoFiles([p.id]))[0].arrayBuffer()).toEqual(
    await jpeg().arrayBuffer(),
  );
  expect((await new LocalDraftStore("account-two").list()).drafts).toEqual([]);
});

it("serializes conflicting saves from different tabs without losing the first edit", async () => {
  const draft = await create();
  const other = new LocalDraftStore("account-one");
  const input = { draftId: draft.id, expectedVersion: draft.version };
  const results = await Promise.allSettled([
    first.action("save", { ...input, title: "First" }),
    other.action("save", { ...input, title: "Second" }),
  ]);
  expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  expect(results.find((r) => r.status === "rejected")).toMatchObject({
    reason: { code: "draft_conflict" },
  });
});

it("groups and reorders photos atomically and checks source versions", async () => {
  const a = await photo();
  const b = await photo();
  const source = await create(first, [a.id, b.id]);
  const target = await create();
  await expect(
    first.action("group", {
      draftId: target.id,
      expectedVersion: target.version,
      photoIds: [b.id],
      sourceVersions: {},
    }),
  ).rejects.toMatchObject({ code: "draft_conflict" });
  expect(
    (await first.action("detail", { draftId: source.id })).photos,
  ).toHaveLength(2);
  await first.action("group", {
    draftId: target.id,
    expectedVersion: target.version,
    photoIds: [b.id],
    sourceVersions: { [source.id]: source.version },
  });
  expect(
    (await first.action("detail", { draftId: source.id })).photos.map(
      (p) => p.id,
    ),
  ).toEqual([a.id]);
  expect(
    (await first.action("detail", { draftId: target.id })).photos.map(
      (p) => p.id,
    ),
  ).toEqual([b.id]);
});

it("removes only the requested photo and releases all blobs when deleting an item", async () => {
  const draft = await create();
  const a = await photo(draft.id);
  const b = await photo(draft.id);
  const revoke = vi.spyOn(URL, "revokeObjectURL");
  await first.action("removePhoto", { photoId: b.id });
  const saved = await first.action("detail", { draftId: draft.id });
  expect(saved.photos.map((p) => p.id)).toEqual([a.id]);
  await expect(first.photoFiles([b.id])).rejects.toMatchObject({
    code: "photo_not_found",
  });
  await first.action("delete", {
    draftId: draft.id,
    expectedVersion: saved.version,
  });
  expect((await first.list()).drafts).toEqual([]);
  await expect(first.photoFiles([a.id])).rejects.toMatchObject({
    code: "photo_not_found",
  });
  expect(revoke).toHaveBeenCalledWith(b.url);
});

it("keeps the ten-photo limit and refuses edits during an uncertain generation", async () => {
  const draft = await create();
  for (let i = 0; i < 10; i++) await photo(draft.id);
  await expect(photo(draft.id)).rejects.toMatchObject({ code: "photo_limit" });
  const current = await first.action("detail", { draftId: draft.id });
  await first.beginAttempt(
    current.id,
    { operationId: id(), inputVersion: current.input_version },
    false,
  );
  await expect(
    first.action("save", {
      draftId: current.id,
      expectedVersion: current.version + 1,
      title: "Changed",
    }),
  ).rejects.toMatchObject({ code: "generation_in_progress" });
});

it("fails explicitly when durable browser storage is unavailable", async () => {
  vi.stubGlobal("indexedDB", undefined);
  await expect(new LocalDraftStore("account-one").list()).rejects.toMatchObject(
    { code: "local_storage_unavailable" },
  );
});

it("rolls back a failed storage write instead of acknowledging unsaved text", async () => {
  const draft = await create();
  const { IDBObjectStore } = await import("fake-indexeddb");
  const original = IDBObjectStore.prototype.put;
  const fault = vi
    .spyOn(IDBObjectStore.prototype, "put")
    .mockImplementation(function (
      this: InstanceType<typeof IDBObjectStore>,
      value,
      key,
    ) {
      if (value?.title === "Unsaved")
        throw new DOMException("Storage full", "QuotaExceededError");
      return original.call(this, value, key);
    });
  await expect(
    first.action("save", {
      draftId: draft.id,
      expectedVersion: draft.version,
      title: "Unsaved",
    }),
  ).rejects.toMatchObject({ code: "storage_limit" });
  fault.mockRestore();
  const saved = await first.action("detail", { draftId: draft.id });
  expect(saved.title).toBe("");
  expect(saved.version).toBe(draft.version);
});

it("allows only one generation claim across two tabs", async () => {
  const draft = await create();
  await photo(draft.id);
  const current = await first.action("detail", { draftId: draft.id });
  const second = new LocalDraftStore("account-one");
  const results = await Promise.allSettled([
    first.beginAttempt(
      draft.id,
      { operationId: id(), inputVersion: current.input_version },
      false,
    ),
    second.beginAttempt(
      draft.id,
      { operationId: id(), inputVersion: current.input_version },
      false,
    ),
  ]);
  expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  expect(results.find((r) => r.status === "rejected")).toMatchObject({
    reason: { code: "generation_in_progress" },
  });
});

it("pages the library and saves one item without scanning unrelated draft text", async () => {
  const { IDBObjectStore } = await import("fake-indexeddb");
  const original = IDBObjectStore.prototype.getAll;
  const guard = vi
    .spyOn(IDBObjectStore.prototype, "getAll")
    .mockImplementation(function (
      this: InstanceType<typeof IDBObjectStore>,
      ...args
    ) {
      if (this.name === "drafts")
        throw new Error("An item operation must not load every draft");
      return original.apply(this, args);
    });
  for (let i = 0; i < 35; i++) await create();
  const page = await first.list();
  expect(page.drafts).toHaveLength(30);
  const more = await first.list("draft", page.nextCursor!);
  expect(more.drafts).toHaveLength(5);
  expect(new Set([...page.drafts, ...more.drafts].map((d) => d.id)).size).toBe(
    35,
  );
  const draft = page.drafts[0];
  await first.action("save", {
    draftId: draft.id,
    expectedVersion: draft.version,
    description: "Details",
  });
  expect(
    (await first.action("detail", { draftId: draft.id })).description,
  ).toBe("Details");
  guard.mockRestore();
});

it("adds efficient indexes to older local storage without losing saved JPEGs", async () => {
  const draftId = id();
  const photoId = id();
  const now = new Date().toISOString();
  await new Promise<void>((resolve, reject) => {
    const opening = indexedDB.open("autolister:drafts:v1:account-one", 1);
    opening.onupgradeneeded = () => {
      for (const store of ["drafts", "photos", "blobs", "attempts"])
        opening.result.createObjectStore(store, {
          keyPath: store === "attempts" ? "draftId" : "id",
        });
      opening.transaction!.objectStore("drafts").add({
        id: draftId,
        title: "Saved",
        description: "Details",
        settings: DEFAULT_DRAFT_SETTINGS,
        state: "draft",
        version: 1,
        input_version: 1,
        operation_id: null,
        operation_state: "idle",
        created_at: now,
        updated_at: now,
      });
      opening.transaction!.objectStore("photos").add({
        id: photoId,
        import_id: id(),
        draft_id: draftId,
        position: 0,
        bytes: 4,
        status: "ready",
        created_at: now,
      });
      opening
        .transaction!.objectStore("blobs")
        .add({ id: photoId, blob: jpeg() });
    };
    opening.onerror = () => reject(opening.error);
    opening.onsuccess = () => {
      opening.result.close();
      resolve();
    };
  });
  const draft = await first.action("detail", { draftId });
  expect(draft.title).toBe("Saved");
  expect(draft.photos.map((p) => p.id)).toEqual([photoId]);
  expect((await first.list()).drafts[0].description).toBe("Details");
  await requirePhotoBytes(async () => {
    const input = { draftId, photoId, revision: 0 };
    const edit = new Blob(["new"], { type: "image/jpeg" });
    await first.editPhoto(input, edit);
    first.dispose();
    first = new LocalDraftStore("account-one");
    expect(await (await first.photoFiles([photoId]))[0].text()).toBe("new");
    await first.editPhoto({ ...input, revision: 1 }, null);
    const [restored] = await first.photoFiles([photoId]);
    expect(restored.type).toBe("image/jpeg");
    expect(await restored.arrayBuffer()).toEqual(await jpeg().arrayBuffer());
  });
});
