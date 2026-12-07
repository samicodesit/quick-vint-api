import { beforeEach, expect, it, vi } from "vitest";
import type { Draft } from "../draftContracts";

const mocks = vi.hoisted(() => ({
  account: vi.fn(),
  send: vi.fn(),
  cleanup: vi.fn(),
}));
vi.mock("../auth", () => ({ getBrowserSession: mocks.account }));
vi.mock("../uploadClient", () => ({
  createMobileUploadSession: () => ({
    sessionId: "session",
    uploaderId: "sender",
  }),
  uploadPreparedPhotos: mocks.send,
  cleanupUploadSession: mocks.cleanup,
}));
import { quickPhotoTransfer } from "../quickPhotoTransfer";
const draft = {
  id: "draft",
  photos: [
    { id: "cover", position: 0, status: "ready" },
    { id: "back", position: 1, status: "ready" },
  ],
} as Draft;
const yes = async () => true;
beforeEach(() => {
  vi.resetAllMocks();
  mocks.account.mockResolvedValue({
    user: { id: "owner" },
    access_token: "fixture",
  });
  mocks.send.mockImplementation(async (_session, files) => {
    await Promise.all(files);
    return ["signed-cover", "signed-back"];
  });
  mocks.cleanup.mockResolvedValue(undefined);
});
it("keeps local saves in picker order even when the detail JPEG finishes first", async () => {
  const transfer = quickPhotoTransfer("owner", "draft", ["cover", "back"], yes);
  const cover = new File(["front"], "original-name.jpg", {
      type: "image/jpeg",
    }),
    back = new File(["back"], "private-name.jpg", { type: "image/jpeg" });
  let wroteDetail = false;
  const detailWrite = Promise.resolve(transfer.previousSaved(1)).then(() => {
    wroteDetail = true;
  });
  transfer.prepared(1, back);
  await vi.waitFor(() => expect(mocks.send).toHaveBeenCalledTimes(1));
  await expect(mocks.send.mock.calls[0][1][1]).resolves.toBe(back);
  expect(wroteDetail).toBe(false);
  transfer.prepared(0, cover);
  transfer.saved(0);
  await detailWrite;
  transfer.saved(1);
  await expect(transfer.claim(draft, "owner")).resolves.toMatchObject({
    imageUrls: ["signed-cover", "signed-back"],
  });
  transfer.cancel();
  expect(mocks.cleanup).not.toHaveBeenCalled();
});
it("skips network transfer if allowance is denied, the active user changed, or the picker was cancelled during preflight", async () => {
  for (const kind of ["allowance", "user", "cancel"]) {
    mocks.account.mockResolvedValue({
      user: { id: kind === "user" ? "other" : "owner" },
    });
    let allow!: (v: boolean) => void;
    const transfer = quickPhotoTransfer(
      "owner",
      "draft",
      ["cover", "back"],
      () => new Promise((r) => (allow = r)),
    );
    if (kind === "cancel") transfer.cancel();
    allow(kind !== "allowance");
    await expect(transfer.ready).rejects.toThrow();
    expect(mocks.send).not.toHaveBeenCalled();
  }
});
it.each(["reordered", "edited", "removed", "changed owner", "cancelled"])(
  "rejects a stale or cancelled receipt: %s",
  async (kind) => {
    const transfer = quickPhotoTransfer(
      "owner",
      "draft",
      ["cover", "back"],
      yes,
    );
    for (const i of [0, 1])
      transfer.prepared(
        i,
        new File(["fixture"], "photo.jpg", { type: "image/jpeg" }),
      );
    await transfer.ready;
    const photos = draft.photos.map((p) => ({ ...p }));
    if (kind === "reordered")
      photos.reverse().forEach((p, i) => {
        p.position = i;
      });
    if (kind === "edited") photos[0].revision = 1;
    if (kind === "removed") photos.pop();
    if (kind === "cancelled") transfer.cancel();
    await expect(
      transfer.claim(
        { ...draft, photos },
        kind === "changed owner" ? "other" : "owner",
      ),
    ).rejects.toThrow();
    transfer.cancel();
    await vi.waitFor(() => expect(mocks.cleanup).toHaveBeenCalledTimes(1));
  },
);

it("keeps a resumed tab from consuming an expired signed receipt", async () => {
  const started = Date.now();
  const clock = vi.spyOn(Date, "now").mockReturnValue(started);
  try {
    const transfer = quickPhotoTransfer(
      "owner",
      "draft",
      ["cover", "back"],
      yes,
    );
    for (const i of [0, 1])
      transfer.prepared(
        i,
        new File(["image"], "photo.jpg", { type: "image/jpeg" }),
      );
    await transfer.ready;
    clock.mockReturnValue(started + 55 * 60 * 1000);
    await expect(transfer.claim(draft, "owner")).rejects.toThrow();
    transfer.cancel();
    await Promise.resolve();
    expect(mocks.cleanup).toHaveBeenCalledOnce();
  } finally {
    clock.mockRestore();
  }
});
