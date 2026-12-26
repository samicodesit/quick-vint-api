import { beforeEach, expect, it, vi } from "vitest";
import { isPhotoFirstEntryEligible } from "../photoFirstFlags";
import {
  acceptPaidItem,
  replacePendingBatch,
  addPendingPhotos,
  saveFirstDraft,
  saveFirstFront,
  discardFirstDraft,
  returnToFirstDraft,
  beginPhotoFirstSignIn,
  claimPhotoFirstSignIn,
  importPhotoFirstDraft,
  pendingPhotoFirst,
  pendingPhotoFirstAuthPhotos,
  setPhotoFirstAuth,
} from "../photoFirstStorage";
import { DEFAULT_DRAFT_SETTINGS } from "../draftContracts";
import { LocalDraftStore } from "../localDraftStore";

const jpeg = () => ({
  id: crypto.randomUUID(),
  blob: new Blob(["jpeg"], { type: "image/jpeg" }),
});
beforeEach(async () => {
  const { IDBFactory, IDBKeyRange } = await import("fake-indexeddb");
  vi.stubGlobal("indexedDB", new IDBFactory());
  vi.stubGlobal("IDBKeyRange", IDBKeyRange);
  const makeStore = () => {
    const data = new Map<string, string>();
    return {
      getItem: (key: string) => data.get(key) ?? null,
      setItem: (key: string, value: string) => data.set(key, value),
      removeItem: (key: string) => data.delete(key),
    };
  };
  vi.stubGlobal("localStorage", makeStore());
  vi.stubGlobal("sessionStorage", makeStore());
});

it("delivers the text before the second record and preserves it when the stream breaks", async () => {
  const { readFirstResponse } = await import("../firstDraft.js");
  for (const broken of [true, false]) {
    let remote!: ReadableStreamDefaultController<Uint8Array>;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        remote = controller;
      },
    });
    const text = new TextEncoder().encode('{"title":"Été"}\n');
    remote.enqueue(text.slice(0, 11));
    remote.enqueue(text.slice(11));
    const { value, photo } = await readFirstResponse(
      new Response(stream, {
        headers: { "Content-Type": "application/x-ndjson; charset=utf-8" },
      }),
    );
    expect(value.title).toBe("Été");
    if (broken) remote.error(Error("disconnected"));
    else remote.enqueue(new TextEncoder().encode('{"front":"/9j/AAAA"}\n'));
    expect(await photo).toBe(broken ? undefined : "/9j/AAAA");
  }
  const old = await readFirstResponse(Response.json({ title: "Old client" }));
  expect(old.value.title).toBe("Old client");
});

it("never restores a deleted draft or attaches a delayed photo to another receipt", async () => {
  const item = (await addPendingPhotos([jpeg()]))!;
  const receipt = crypto.randomUUID();
  await saveFirstDraft(item.id, item.photos, {
    title: "Dress",
    description: "Blue",
    receipt,
    language: "en",
  });
  expect(await saveFirstFront(item.id, crypto.randomUUID(), "/9j/AAAA")).toBe(
    false,
  );
  expect(await saveFirstFront(item.id, receipt, "/9j/AAAA")).toBe(true);
  expect((await pendingPhotoFirst())?.result?.title).toBe("Dress");
  await discardFirstDraft(item.id);
  expect(await saveFirstFront(item.id, receipt, "/9j/AAAA")).toBe(false);
  expect(await pendingPhotoFirst()).toBeNull();
});

it("starts ordinary visits with photos even in a previously used browser", () => {
  vi.stubGlobal("window", { opener: null });
  localStorage.setItem("autolister:photo-first:known-account:v1", "1");
  const eligible = (suffix = "") =>
    isPhotoFirstEntryEligible(new URL("https://autolister.app/app" + suffix));
  expect(eligible()).toBe(true);
  for (const suffix of [
    "?signin=1",
    "?plans=1",
    "?checkout=1",
    "#import-chatgpt-item",
  ])
    expect(eligible(suffix)).toBe(false);
  sessionStorage.setItem("autolister.session-restored.v1", "1");
  expect(eligible()).toBe(false);
  vi.unstubAllGlobals();
});

it("hands off the exact paid 20-item batch once even when two tabs resume at once", async () => {
  const shots = Array.from({ length: 20 }, jpeg);
  const groups = shots.map(({ id }) => ({
    id: crypto.randomUUID(),
    photoIds: [id],
  }));
  const batch = await replacePendingBatch(null, shots, groups);
  const result = {
    title: "Blue jeans",
    description: "Straight leg",
    language: "en",
    receipt: crypto.randomUUID(),
  };
  await saveFirstDraft(batch!.id, shots, result, groups);
  expect(await acceptPaidItem("wrong", "paid-owner")).toBe(false);
  expect(await acceptPaidItem(batch!.id, "paid-owner")).toBe(true);
  expect(await acceptPaidItem(batch!.id, "another-owner")).toBe(false);
  const claim = vi.fn().mockResolvedValue(undefined);
  const attempts = await Promise.all(
    [0, 1].map(() =>
      importPhotoFirstDraft("paid-owner", DEFAULT_DRAFT_SETTINGS, claim),
    ),
  );
  expect(attempts.filter((v) => v?.batch?.continue)).toHaveLength(1);
  expect(attempts.find(Boolean)?.batch).toMatchObject({
    completedFirst: true,
    ids: groups.map((g) => g.id),
    continue: true,
  });
  expect(claim).toHaveBeenCalledOnce();
  expect(await acceptPaidItem(batch!.id, "paid-owner")).toBe(false);
  const store = new LocalDraftStore("paid-owner");
  try {
    const drafts = (await store.list()).drafts;
    expect(drafts).toHaveLength(20);
    expect(drafts.filter((d) => d.title)).toHaveLength(1);
    expect(drafts.find((d) => d.id === batch!.id)?.title).toBe("Blue jeans");
  } finally {
    store.dispose();
  }
});

it("only recaps the armed, unclaimed item in its originating tab", async () => {
  const shot = jpeg();
  const item = await addPendingPhotos([shot]);
  expect(await pendingPhotoFirstAuthPhotos()).toEqual([]);
  await beginPhotoFirstSignIn(item.id);
  expect((await pendingPhotoFirstAuthPhotos()).map(({ id }) => id)).toEqual([
    shot.id,
  ]);
  const ownSession = sessionStorage;
  vi.stubGlobal("sessionStorage", { getItem: () => null });
  expect(await pendingPhotoFirstAuthPhotos()).toEqual([]);
  vi.stubGlobal("sessionStorage", ownSession);
  await setPhotoFirstAuth("email", "mine@example.test");
  await claimPhotoFirstSignIn(
    { id: "mine", email: "mine@example.test" },
    "email",
  );
  expect(await pendingPhotoFirstAuthPhotos()).toEqual([]);
});

it("keeps the original upload and opens model setup once without spending the listing after sign-in", async () => {
  const shot = jpeg();
  const item = await addPendingPhotos([shot]);
  await beginPhotoFirstSignIn(item.id, false, true);
  await setPhotoFirstAuth("email", "owner@example.test");
  await claimPhotoFirstSignIn(
    { id: "owner", email: "owner@example.test" },
    "email",
  );
  const imported = await importPhotoFirstDraft("owner", DEFAULT_DRAFT_SETTINGS);
  expect(imported).toEqual({
    draftId: item.id,
    setupModel: true,
    autoGenerate: false,
  });
  expect(
    await importPhotoFirstDraft("owner", DEFAULT_DRAFT_SETTINGS),
  ).toBeNull();
  const store = new LocalDraftStore("owner");
  try {
    expect((await store.list()).drafts[0].photos[0].id).toBe(shot.id);
  } finally {
    store.dispose();
  }
});

it("links a guest model only to a matching verified draft handoff without spending a listing", async () => {
  const { pendingModelLink, guestModelToken } =
    await import("../guestModelApi.js");
  const item = await addPendingPhotos([jpeg()]);
  const token = "f".repeat(64);
  localStorage.setItem(
    "autolister:guest-model:v1",
    JSON.stringify({ token, item: item.id, expires: Date.now() + 60000 }),
  );
  expect(guestModelToken("different")).toBeUndefined();
  expect(pendingModelLink("unrelated")).toBeUndefined();
  await beginPhotoFirstSignIn(item.id, false, false, undefined, true);
  await setPhotoFirstAuth("email", "owner@example.test");
  expect(
    await claimPhotoFirstSignIn(
      { id: "unrelated", email: "other@example.test" },
      "email",
    ),
  ).toBe(false);
  expect(pendingModelLink("unrelated")).toBeUndefined();
  expect(
    await claimPhotoFirstSignIn(
      { id: "owner", email: "owner@example.test" },
      "email",
    ),
  ).toBe(true);
  expect(pendingModelLink("owner")).toBe(token);
  expect(guestModelToken(item.id)).toBeUndefined();
  expect(pendingModelLink("unrelated")).toBeUndefined();
  expect(
    await importPhotoFirstDraft("owner", DEFAULT_DRAFT_SETTINGS),
  ).toMatchObject({ autoGenerate: false });
});
it("binds an email handoff to the verified email and imports only once for that account", async () => {
  const first = jpeg();
  const second = jpeg();
  const item = await addPendingPhotos([first, second]);
  await beginPhotoFirstSignIn(item.id);
  await setPhotoFirstAuth("email", "SAME@example.test");
  expect(
    await claimPhotoFirstSignIn(
      { id: "wrong", email: "other@example.test" },
      "email",
    ),
  ).toBe(false);
  expect(
    await claimPhotoFirstSignIn(
      { id: "right", email: "same@example.test" },
      "email",
    ),
  ).toBe(true);
  expect(
    await claimPhotoFirstSignIn(
      { id: "wrong", email: "same@example.test" },
      "email",
    ),
  ).toBe(false);
  expect(await importPhotoFirstDraft("wrong", DEFAULT_DRAFT_SETTINGS)).toBe(
    null,
  );
  const imported = await Promise.all([
    importPhotoFirstDraft("right", DEFAULT_DRAFT_SETTINGS),
    importPhotoFirstDraft("right", DEFAULT_DRAFT_SETTINGS),
  ]);
  expect(imported.filter((result) => result?.autoGenerate)).toHaveLength(1);
  const library = await new LocalDraftStore("right").list();
  expect(library.drafts).toHaveLength(1);
  expect(library.drafts[0].id).toBe(item.id);
  expect(library.drafts[0].photos.map(({ id }) => id)).toEqual([
    first.id,
    second.id,
  ]);
  expect((await pendingPhotoFirst())?.photos).toEqual([]);
});

it("claims Google only from the tab that started the redirect", async () => {
  const item = await addPendingPhotos([jpeg()]);
  await beginPhotoFirstSignIn(item.id);
  await setPhotoFirstAuth("google");
  const originalTab = sessionStorage;
  vi.stubGlobal("sessionStorage", {
    getItem: () => null,
    removeItem: () => {},
  });
  expect(await claimPhotoFirstSignIn({ id: "unrelated" }, "callback")).toBe(
    false,
  );
  vi.stubGlobal("sessionStorage", originalTab);
  expect(await claimPhotoFirstSignIn({ id: "seller" }, "callback")).toBe(true);
  expect((await pendingPhotoFirst())?.owner).toBe("seller");
});

it("keeps the original selection when a photo cannot be read and resumes the same draft", async () => {
  const shots = [jpeg(), jpeg()];
  const item = await addPendingPhotos(shots);
  await beginPhotoFirstSignIn(item.id);
  await setPhotoFirstAuth("email", "seller@example.test");
  await claimPhotoFirstSignIn(
    { id: "seller", email: "seller@example.test" },
    "email",
  );

  const read = Blob.prototype.arrayBuffer;
  const reads = vi
    .spyOn(Blob.prototype, "arrayBuffer")
    .mockImplementationOnce(function (this: Blob) {
      return read.call(this);
    })
    .mockRejectedValueOnce(
      new Error("Selected photo is temporarily unreadable"),
    );
  try {
    await expect(
      importPhotoFirstDraft("seller", DEFAULT_DRAFT_SETTINGS),
    ).rejects.toThrow(
      "This browser could not save your drafts. Allow site storage and try again.",
    );
  } finally {
    reads.mockRestore();
  }
  expect((await pendingPhotoFirst())?.photos.map((photo) => photo.id)).toEqual(
    shots.map((photo) => photo.id),
  );
  expect(
    await importPhotoFirstDraft("another-account", DEFAULT_DRAFT_SETTINGS),
  ).toBe(null);

  const imported = await importPhotoFirstDraft(
    "seller",
    DEFAULT_DRAFT_SETTINGS,
  );
  expect(imported).toEqual({ draftId: item.id, autoGenerate: true });
  const store = new LocalDraftStore("seller");
  try {
    const library = await store.list();
    expect(library.drafts).toHaveLength(1);
    expect(library.drafts[0].photos.map((photo) => photo.id)).toEqual(
      shots.map((photo) => photo.id),
    );
    const files = await store.photoFiles(shots.map((photo) => photo.id));
    expect(await Promise.all(files.map((file) => file.text()))).toEqual([
      "jpeg",
      "jpeg",
    ]);
    expect((await pendingPhotoFirst())?.photos).toEqual([]);
  } finally {
    store.dispose();
  }
});

it("writes photo bytes even when the browser refuses Blob writes and preserves the order on reload", async () => {
  const { IDBObjectStore } = await import("fake-indexeddb");
  const original = IDBObjectStore.prototype.put;
  const writes = vi
    .spyOn(IDBObjectStore.prototype, "put")
    .mockImplementation(function (this: IDBObjectStore, value, key) {
      if (value.photos.some((p: { blob: unknown }) => p.blob instanceof Blob))
        throw new DOMException(
          "Error preparing Blob/File data to be stored in object store",
          "UnknownError",
        );
      return original.call(this, value, key);
    });
  try {
    const shots = [
      jpeg(),
      {
        id: crypto.randomUUID(),
        blob: new Blob(["second"], { type: "image/jpeg" }),
      },
    ];
    const item = await addPendingPhotos(shots);
    await beginPhotoFirstSignIn(item.id);
    const saved = await pendingPhotoFirstAuthPhotos();
    expect(await Promise.all(saved.map((p) => p.blob.text()))).toEqual([
      "jpeg",
      "second",
    ]);
    expect(saved.map((p) => p.blob.type)).toEqual(["image/jpeg", "image/jpeg"]);
    expect(writes).toHaveBeenCalledTimes(2);
  } finally {
    writes.mockRestore();
  }
});

it("does not partially arm sign-in when copying a legacy saved photo fails", async () => {
  const shot = jpeg();
  const item = await addPendingPhotos([shot]);
  // Model an item saved before portable byte storage.
  await new Promise<void>((resolve, reject) => {
    const db = indexedDB.open("autolister:photo-first:v1");
    db.onsuccess = () => {
      const tx = db.result.transaction("pending", "readwrite");
      tx.objectStore("pending").put(item, "item");
      tx.oncomplete = () => {
        db.result.close();
        resolve();
      };
      tx.onabort = () => reject(tx.error);
    };
    db.onerror = () => reject(db.error);
  });
  const reads = vi
    .spyOn(Blob.prototype, "arrayBuffer")
    .mockRejectedValueOnce(new Error("Selected photo could not be read"));
  try {
    await expect(beginPhotoFirstSignIn(item.id)).rejects.toThrow(
      "Selected photo could not be read",
    );
  } finally {
    reads.mockRestore();
  }
  const pending = await pendingPhotoFirst();
  expect(pending?.armed).toBeUndefined();
  expect(pending?.photos.map((photo) => photo.id)).toEqual([shot.id]);
  expect(await pending?.photos[0].blob.text()).toBe("jpeg");
  expect(await pendingPhotoFirstAuthPhotos()).toEqual([]);
  await beginPhotoFirstSignIn(item.id);
  expect(
    (await pendingPhotoFirstAuthPhotos()).map((photo) => photo.id),
  ).toEqual([shot.id]);
});

it("keeps selected photos when storage refuses the replacement record", async () => {
  const { IDBObjectStore } = await import("fake-indexeddb");
  const shot = jpeg();
  const item = await addPendingPhotos([shot]);
  const writes = vi
    .spyOn(IDBObjectStore.prototype, "put")
    .mockImplementationOnce(() => {
      throw new DOMException("Site storage is full", "QuotaExceededError");
    });
  try {
    await expect(beginPhotoFirstSignIn(item.id)).rejects.toThrow(
      "Site storage is full",
    );
  } finally {
    writes.mockRestore();
  }
  const pending = await pendingPhotoFirst();
  expect(pending?.armed).toBeUndefined();
  expect(pending?.photos.map((photo) => photo.id)).toEqual([shot.id]);
  expect(await pending?.photos[0].blob.text()).toBe("jpeg");
});

it("keeps a completed guest draft through Back and a verified next-item handoff", async () => {
  const photo = jpeg(),
    item = await addPendingPhotos([photo]);
  const result = {
    title: "Shirt",
    description: "Blue shirt",
    language: "en",
    receipt: crypto.randomUUID(),
  };
  await expect(saveFirstDraft(item.id, [jpeg()], result)).rejects.toThrow();
  await saveFirstDraft(item.id, [photo], result);
  await expect(addPendingPhotos([jpeg()])).rejects.toThrow();
  await beginPhotoFirstSignIn(item.id);
  expect(await returnToFirstDraft()).toBe(true);
  expect((await pendingPhotoFirst())?.result).toEqual(result);
  await beginPhotoFirstSignIn(item.id, true);
  await setPhotoFirstAuth("email", "owner@example.test");
  await claimPhotoFirstSignIn(
    { id: "mine", email: "owner@example.test" },
    "email",
  );
  const claim = vi.fn().mockResolvedValue(undefined);
  expect(
    await importPhotoFirstDraft("other", DEFAULT_DRAFT_SETTINGS, claim),
  ).toBeNull();
  expect(claim).not.toHaveBeenCalled();
  expect(
    await importPhotoFirstDraft("mine", DEFAULT_DRAFT_SETTINGS, claim),
  ).toEqual({ draftId: item.id, nextItem: true, autoGenerate: false });
  expect(claim).toHaveBeenCalledWith(result.receipt);
  const store = new LocalDraftStore("mine");
  const saved = (await store.list()).drafts[0];
  expect(saved.title).toBe("Shirt");
  expect(saved.description).toBe("Blue shirt");
  expect(saved.operation_id).not.toBe(result.receipt);
  expect(await store.claimEditObservation(saved.id, "visible")).toMatchObject({
    generationAttemptId: item.id,
    mode: "guest_saved_draft",
  });
  expect(await store.claimEditObservation(saved.id, "idle")).toBeNull();
  await store.action("save", {
    draftId: saved.id,
    expectedVersion: saved.version,
    title: "Blue linen shirt",
  });
  expect(await store.claimEditObservation(saved.id, "leave")).toMatchObject({
    generationAttemptId: item.id,
    mode: "guest_saved_draft",
    titleChanged: true,
    descriptionChanged: false,
    generatedTitle: "Shirt",
    finalTitle: "Blue linen shirt",
  });
  store.dispose();
  expect(
    await importPhotoFirstDraft("mine", DEFAULT_DRAFT_SETTINGS, claim),
  ).toBeNull();
  expect(claim).toHaveBeenCalledTimes(1);
});
