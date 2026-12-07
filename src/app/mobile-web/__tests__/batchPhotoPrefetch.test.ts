import { beforeEach, expect, it, vi } from "vitest";
import { createBatchPhotoPrefetch } from "../batchPhotoPrefetch";
import { DraftQueue } from "../draftWorkflow";
import type { Draft } from "../draftContracts";

const io = vi.hoisted(() => ({
  upload: vi.fn(),
  cleanup: vi.fn(),
  auth: vi.fn(),
}));
vi.mock("../auth", () => ({ getBrowserSession: io.auth }));
vi.mock("../uploadClient", () => ({
  createMobileUploadSession: () => ({
    sessionId: "batch-next",
    uploaderId: "worker",
  }),
  uploadPreparedPhotos: io.upload,
  cleanupUploadSession: io.cleanup,
}));
function setup() {
  const draft = {
    id: "b",
    state: "draft",
    operation_state: "idle",
    input_version: 5,
    photos: [
      { id: "cover", revision: 2, status: "ready" },
      { id: "model", origin: "model", status: "ready" },
      { id: "label", status: "ready" },
    ],
  } as Draft;
  const store = {
    action: vi.fn().mockResolvedValue(draft),
    photoFiles: vi
      .fn()
      .mockResolvedValue([new Blob(["cover"]), new Blob(["label"])]),
  };
  return { draft, store, prefetch: createBatchPhotoPrefetch("owner", store) };
}
beforeEach(() => {
  vi.resetAllMocks();
  io.auth.mockResolvedValue({ user: { id: "owner" }, access_token: "fixture" });
  io.upload.mockResolvedValue(["signed-cover", "signed-label"]);
  io.cleanup.mockResolvedValue(undefined);
});
it("hands off one ordered upload, excludes generated model photos and preserves the generation owner's cleanup", async () => {
  const { prefetch, draft, store } = setup();
  prefetch.start("b");
  prefetch.start("b");
  expect(await prefetch.claim({ ...draft, id: "different" })).toBeUndefined();
  expect(await prefetch.claim(draft)).toMatchObject({
    imageUrls: ["signed-cover", "signed-label"],
    session: { userId: "owner" },
  });
  expect(store.photoFiles).toHaveBeenCalledWith(["cover", "label"]);
  expect(io.upload).toHaveBeenCalledTimes(1);
  expect(await prefetch.claim(draft)).toBeUndefined();
  prefetch.cancel();
  expect(io.cleanup).not.toHaveBeenCalled();
});
it.each(["reordered", "edited", "settings", "expired"])(
  "discards a %s receipt and lets the ordinary uploader retry",
  async (reason) => {
    const { prefetch, draft } = setup();
    prefetch.start("b");
    await vi.waitFor(() => expect(io.upload).toHaveBeenCalledTimes(1));
    let current = { ...draft, photos: [...draft.photos] };
    if (reason === "reordered") current.photos.reverse();
    if (reason === "edited")
      current.photos[0] = { ...current.photos[0], revision: 3 };
    if (reason === "settings") current.input_version++;
    if (reason === "expired")
      vi.spyOn(Date, "now").mockReturnValue(Date.now() + 3600000);
    try {
      expect(await prefetch.claim(current)).toBeUndefined();
    } finally {
      vi.restoreAllMocks();
    }
    await vi.waitFor(() => expect(io.cleanup).toHaveBeenCalledOnce());
  },
);
it.each(["pending", "other owner", "upload failed"])(
  "ignores unused lookahead on %s",
  async (reason) => {
    const { prefetch, draft } = setup();
    if (reason === "pending") draft.operation_state = "pending";
    if (reason === "other owner")
      io.auth.mockResolvedValue({ user: { id: "someone-else" } });
    if (reason === "upload failed")
      io.upload.mockRejectedValue(new Error("network"));
    prefetch.start("b");
    expect(await prefetch.claim(draft)).toBeUndefined();
    expect(io.upload).toHaveBeenCalledTimes(reason === "upload failed" ? 1 : 0);
  },
);
it("aborts an in-flight upload on pause and cleans up a receipt that completes during cancellation", async () => {
  const { prefetch, draft } = setup();
  let resolve!: (urls: string[]) => void;
  io.upload.mockImplementation(() => new Promise((r) => (resolve = r)));
  prefetch.start("b");
  await vi.waitFor(() => expect(io.upload).toHaveBeenCalledOnce());
  const claim = prefetch.claim(draft);
  prefetch.cancel();
  expect(io.upload.mock.calls[0][2].aborted).toBe(true);
  resolve(["signed-cover", "signed-label"]);
  expect(await claim).toBeUndefined();
  await vi.waitFor(() => expect(io.cleanup).toHaveBeenCalledOnce());
});
it("offers only the next item within the confirmed resume allowance", async () => {
  const seen: (string | undefined)[] = [];
  const q = new DraftQueue(
    async (_id, next) => {
      seen.push(next);
    },
    () => {},
  );
  q.remaining = ["a", "b", "c"];
  await q.resume(1);
  expect(seen).toEqual([undefined]);
  expect(q.remaining).toEqual(["b", "c"]);
  await q.resume(2);
  expect(seen).toEqual([undefined, "c", undefined]);
});

it("keeps a replaced or moved photo local if another tab changes its ownership during the blob read", async () => {
  const { prefetch, draft, store } = setup();
  store.photoFiles.mockImplementation(async () => {
    store.action.mockResolvedValue({
      ...draft,
      input_version: draft.input_version + 1,
      photos: draft.photos.slice(1),
    });
    return [new Blob(["modified"])];
  });
  prefetch.start("b");
  expect(await prefetch.claim(draft)).toBeUndefined();
  expect(io.upload).not.toHaveBeenCalled();
});
