import { beforeEach, expect, it, vi } from "vitest";
import { isPhotoFirstEntryEligible } from "../photoFirstFlags";
import {
  addPendingPhotos,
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
