import { beforeEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  api: vi.fn(),
  session: vi.fn(),
  upload: vi.fn(),
  cleanup: vi.fn(),
}));
vi.mock("../api", () => ({ fetchMobileJson: mocks.api }));
vi.mock("../auth", () => ({ getBrowserSession: mocks.session }));
vi.mock("../uploadClient", () => ({
  createMobileUploadSession: () => ({
    sessionId: "upload",
    uploaderId: "sender",
  }),
  uploadPreparedPhotos: mocks.upload,
  cleanupUploadSession: mocks.cleanup,
}));
import { canAddModelPhotos, createDraftClient } from "../draftClient";
import { LocalDraftStore } from "../localDraftStore";
import {
  DEFAULT_DRAFT_SETTINGS,
  sourcePhotoSignature,
} from "../draftContracts";
import { captureMobileFirstTouch } from "../analytics";
const id = () => crypto.randomUUID();
it.each([false, true])(
  "retains AI referral through photo completion, attachment failure=%s",
  async (attachmentFails) => {
    const stored = new Map<string, string>();
    const storage = {
      getItem: (key: string) => stored.get(key) || null,
      setItem: (key: string, value: string) => stored.set(key, value),
    };
    const track = vi.fn(async () => ({ queued: true }));
    vi.stubGlobal("window", { localStorage: storage, sessionStorage: storage });
    vi.stubGlobal("AutoListerWebsiteTelemetry", { track });
    captureMobileFirstTouch({
      href: "https://autolister.app/ai-model-photos?utm_source=chatgpt.com",
      storage,
    });
    captureMobileFirstTouch({
      href: "https://autolister.app/app?ref=model_feature_en",
      storage,
    });
    const jobId = id();
    const ready = {
      status: "ready",
      photos: [
        { url: "https://photos.example/front.jpg" },
        { url: "https://photos.example/back.jpg" },
      ],
    };
    mocks.api.mockImplementation(async (path: string) =>
      path === "/api/generate"
        ? {
            title: "Dress",
            description: "Details",
            modelPhotos: { jobId, status: "queued" },
          }
        : ready,
    );
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(new Blob(["jpeg"], { type: "image/jpeg" }), {
            headers: { "Content-Type": "image/jpeg" },
          }),
      ),
    );
    const fault = attachmentFails
      ? vi
          .spyOn(LocalDraftStore.prototype, "attachModelPhotos")
          .mockRejectedValueOnce(new Error("storage_limit"))
      : null;
    try {
      const draft = await item();
      await client.executeDraftAttempt(draft, {
        operationId: id(),
        inputVersion: draft.input_version,
      });
      await vi.waitFor(async () => {
        const current = await client.draftAction("detail", {
          draftId: draft.id,
        });
        expect(current.modelPhotos?.status).toBe(
          attachmentFails ? "attachment_failed" : "attached",
        );
      });
      const current = await client.draftAction("detail", { draftId: draft.id });
      expect(current.title).toBe("Dress");
      client.observeDraft(current);
      client.observeDraft(current);
      const completed = track.mock.calls.filter(
        ([event]: any[]) => event === "model_photos_attached",
      );
      expect(completed).toHaveLength(attachmentFails ? 0 : 1);
      if (!attachmentFails)
        expect(completed[0]).toMatchObject([
          "model_photos_attached",
          {
            expectedAccountId: "owner",
            utm: { utm_source: "chatgpt.com", utm_medium: "referral" },
            context: {
              operationId: jobId,
              imageCount: 2,
              source: "model_feature_en",
            },
          },
        ]);
      expect(
        current.photos.filter((p: any) => p.origin === "model"),
      ).toHaveLength(attachmentFails ? 0 : 2);
    } finally {
      fault?.mockRestore();
      client.dispose();
      vi.unstubAllGlobals();
    }
  },
);
let client: ReturnType<typeof createDraftClient>;
beforeEach(async () => {
  const { IDBFactory, IDBKeyRange } = await import("fake-indexeddb");
  vi.stubGlobal("indexedDB", new IDBFactory());
  vi.stubGlobal("IDBKeyRange", IDBKeyRange);
  vi.clearAllMocks();
  mocks.session.mockResolvedValue({
    user: { id: "owner" },
    access_token: "token",
  });
  mocks.upload.mockResolvedValue(["signed-photo"]);
  mocks.cleanup.mockResolvedValue(undefined);
  mocks.api.mockResolvedValue({ title: "Dress", description: "Details" });
  client = createDraftClient("owner");
});
async function item() {
  const draft = await client.draftAction("create", {
    id: id(),
    settings: {
      ...DEFAULT_DRAFT_SETTINGS,
      tone: "friendly",
      useHashtags: true,
      includeSellerNote: true,
      descriptionFooterText: "Ships tomorrow",
    },
  });
  await client.uploadDraftPhoto(
    new File(["jpeg"], "photo.jpg", { type: "image/jpeg" }),
    { photoId: id(), importId: id(), draftId: draft.id },
  );
  return client.draftAction("detail", { draftId: draft.id });
}
it("retries only the photo job and retires Retry if photos are disabled", async () => {
  const jobId = id();
  const draft = await item();
  const detail = () => client.draftAction("detail", { draftId: draft.id });
  let retries = 0;
  mocks.api.mockImplementation(async (path: string, init?: RequestInit) => {
    if (path === "/api/generate")
      return {
        title: "Jacket",
        description: "Original",
        modelPhotos: { jobId, status: "queued" },
      };
    if (init?.method === "POST") {
      retries++;
      throw Object.assign(new Error("unavailable"), {
        status: retries === 1 ? 503 : 404,
      });
    }
    return { status: "failed", canRetry: true, eligible: true, photos: [] };
  });
  try {
    await client.executeDraftAttempt(draft, {
      operationId: id(),
      inputVersion: draft.input_version,
    });
    await vi.waitFor(async () =>
      expect((await detail()).modelPhotos?.canRetry).toBe(true),
    );
    await Promise.all([
      client.retryModelPhotos(draft.id),
      client.retryModelPhotos(draft.id),
    ]);
    expect(retries).toBe(1);
    expect((await detail()).modelPhotos?.canRetry).toBe(true);
    await client.retryModelPhotos(draft.id);
    await client.retryModelPhotos(draft.id);
    const current = await detail();
    expect(current.modelPhotos).toMatchObject({
      jobId,
      status: "cancelled",
      canRetry: false,
    });
    expect(current.title).toBe("Jacket");
    expect(current.photos.map((p) => p.id)).toEqual(
      draft.photos.map((p) => p.id),
    );
    expect(retries).toBe(2);
    expect(
      mocks.api.mock.calls.filter(([url]) => url === "/api/generate"),
    ).toHaveLength(1);
  } finally {
    client.dispose();
  }
});
it("keeps a good photo usable after partial failure and retries only the missing photo", async () => {
  const jobId = id();
  let state: any = {
    status: "failed",
    eligible: true,
    canRetry: true,
    photos: [{ slot: "secondary", url: "https://photos.example/back.jpg" }],
  };
  mocks.api.mockImplementation(async (path: string) =>
    path === "/api/generate"
      ? {
          title: "Dress",
          description: "Details",
          modelPhotos: { jobId, status: "queued" },
        }
      : state,
  );
  const download = vi.fn(
    async () =>
      new Response(new Blob(["jpeg"], { type: "image/jpeg" }), {
        headers: { "Content-Type": "image/jpeg" },
      }),
  );
  vi.stubGlobal("fetch", download);
  try {
    let draft = await item();
    await client.executeDraftAttempt(draft, {
      operationId: id(),
      inputVersion: draft.input_version,
    });
    await vi.waitFor(async () => {
      draft = await client.draftAction("detail", { draftId: draft.id });
      expect(draft.modelPhotos?.receivedSlots).toEqual(["secondary"]);
      expect(draft.modelPhotos?.status).toBe("failed");
    });
    expect(draft.photos[0].modelSlot).toBe("secondary");
    await client.draftAction("removePhoto", { photoId: draft.photos[0].id });
    state = {
      status: "ready",
      eligible: true,
      photos: [
        { slot: "primary", url: "https://photos.example/front.jpg" },
        ...state.photos,
      ],
    };
    await client.retryModelPhotos(draft.id);
    await vi.waitFor(async () =>
      expect(
        (await client.draftAction("detail", { draftId: draft.id })).modelPhotos
          ?.attached,
      ).toBe(true),
    );
    draft = await client.draftAction("detail", { draftId: draft.id });
    expect(
      draft.photos.filter((p) => p.origin === "model").map((p) => p.modelSlot),
    ).toEqual(["primary"]);
    expect(download).toHaveBeenCalledTimes(2);
    expect(
      mocks.api.mock.calls.filter(
        ([, init]) => init?.body && JSON.parse(init.body).action === "retry",
      ),
    ).toHaveLength(1);
  } finally {
    client.dispose();
    vi.unstubAllGlobals();
  }
});

it("discards a downloaded partial photo when access is revoked before attachment", async () => {
  const jobId = id();
  let revoked = false;
  mocks.api.mockImplementation(async (path: string) => {
    if (path === "/api/generate")
      return {
        title: "Dress",
        description: "Details",
        modelPhotos: { jobId, status: "queued" },
      };
    if (revoked) throw Object.assign(new Error("forbidden"), { status: 403 });
    return {
      status: "generating",
      eligible: true,
      photos: [{ slot: "primary", url: "https://photos.example/front.jpg" }],
    };
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      revoked = true;
      return new Response(new Blob(["jpeg"], { type: "image/jpeg" }), {
        headers: { "Content-Type": "image/jpeg" },
      });
    }),
  );
  try {
    const draft = await item();
    await client.executeDraftAttempt(draft, {
      operationId: id(),
      inputVersion: draft.input_version,
    });
    await vi.waitFor(async () =>
      expect(
        (await client.draftAction("detail", { draftId: draft.id })).modelPhotos
          ?.status,
      ).toBe("cancelled"),
    );
    expect(
      (await client.draftAction("detail", { draftId: draft.id })).photos,
    ).toHaveLength(1);
  } finally {
    client.dispose();
    vi.unstubAllGlobals();
  }
});
it("sends bounded edit evidence only after saved changes, and cancels pending work on disposal", async () => {
  let draft = await item();
  const operationId = id();
  await client.executeDraftAttempt(draft, {
    operationId,
    inputVersion: draft.input_version,
  });
  draft = await client.draftAction("detail", { draftId: draft.id });
  const settle = async () => {
    for (let n = 0; n < 20; n++)
      await new Promise<void>((resolve) => setImmediate(resolve));
  };
  const events = () =>
    mocks.api.mock.calls.filter(([path]) => path === "/api/events/track");
  client.observeDraft(draft);
  client.observeDraft(draft);
  await settle();
  expect(events()).toHaveLength(1);
  expect(JSON.parse(events()[0][1].body).events[0]).toMatchObject({
    event: "generation_output_visible",
    context: { generationAttemptId: operationId, mode: "saved_draft" },
  });
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    for (let n = 0; n < 8; n++)
      draft = await client.draftAction("save", {
        draftId: draft.id,
        expectedVersion: draft.version,
        title: "Dress size " + n,
      });
    expect(events()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(20000);
    await settle();
    expect(events()).toHaveLength(2);
    expect(JSON.parse(events()[1][1].body).events[0]).toMatchObject({
      event: "generation_output_edited",
      context: {
        generatedTitle: "Dress",
        finalTitle: "Dress size 7",
        editSequence: 1,
      },
    });
    expect(events()[1][2]).toMatchObject({
      expectedUserId: "owner",
      retryOn401: false,
    });
    draft = await client.draftAction("save", {
      draftId: draft.id,
      expectedVersion: draft.version,
      title: "Dress final",
    });
    client.flushDraftEdits(draft.id);
    await settle();
    expect(events()).toHaveLength(3);
    draft = await client.draftAction("save", {
      draftId: draft.id,
      expectedVersion: draft.version,
      title: "Never send after logout",
    });
    client.dispose();
    await vi.advanceTimersByTimeAsync(20000);
    await settle();
    expect(events()).toHaveLength(3);
  } finally {
    vi.useRealTimers();
  }
});

it("excludes already attached model photos from projected Back costs until the source changes", async () => {
  const draft = await item();
  draft.modelPhotos = {
    jobId: id(),
    sourceSignature: sourcePhotoSignature(draft.photos),
    status: "attached",
    attached: true,
  };
  expect(canAddModelPhotos(draft)).toBe(false);
  draft.photos[0].revision = 2;
  expect(canAddModelPhotos(draft)).toBe(true);
});
it.each(["first", "later"] as const)(
  "sends paid batch Back only when explicitly selected on the %s item",
  async (position) => {
    client.dispose();
    client = createDraftClient("owner", { includeBack: () => true });
    const draft = await item();
    const attempt = { operationId: id(), inputVersion: draft.input_version };
    await client.executeDraftAttempt(draft, attempt, position);
    expect(JSON.parse(mocks.api.mock.calls[0][1].body)).toMatchObject({
      generationMode: "batch",
      batchPosition: position,
      includeBackPhoto: true,
    });
    await client.executeDraftAttempt(draft, attempt, position);
    expect(mocks.api).toHaveBeenCalledTimes(1);
  },
);
it.each(["first", "later", undefined] as const)(
  "sends the stable batch position %s with all settings and saves locally",
  async (batchPosition) => {
    const draft = await item();
    const attempt = { operationId: id(), inputVersion: draft.input_version };
    await client.executeDraftAttempt(draft, attempt, batchPosition);
    const [path, init, options] = mocks.api.mock.calls[0];
    expect(path).toBe("/api/generate");
    expect(init.headers["X-Autolister-Request-Id"]).toBe(attempt.operationId);
    expect(JSON.parse(init.body)).toMatchObject({
      imageUrls: ["signed-photo"],
      generationMode: batchPosition ? "batch" : "manual",
      tone: "friendly",
      useHashtags: true,
      descriptionFooterText: "Ships tomorrow",
    });
    if (batchPosition)
      expect(JSON.parse(init.body).batchPosition).toBe(batchPosition);
    else expect(JSON.parse(init.body)).not.toHaveProperty("batchPosition");
    expect(JSON.parse(init.body)).not.toHaveProperty("draftId");
    expect(JSON.parse(init.body)).not.toHaveProperty("includeBackPhoto");
    expect(options.expectedUserId).toBe("owner");
    expect(
      (await client.draftAction("detail", { draftId: draft.id })).description,
    ).toBe("Details");
    await client.executeDraftAttempt(draft, attempt, batchPosition);
    expect(mocks.api).toHaveBeenCalledTimes(1);
  },
);
it("recovers a lost response after reload using a read-only request, without calling generation again", async () => {
  const draft = await item();
  const attempt = { operationId: id(), inputVersion: draft.input_version };
  mocks.api.mockRejectedValueOnce({ code: "network_error", status: 0 });
  await expect(
    client.executeDraftAttempt(draft, attempt),
  ).rejects.toMatchObject({ code: "network_error" });
  client.dispose();
  client = createDraftClient("owner");
  mocks.api.mockResolvedValueOnce({
    state: "succeeded",
    result: { title: "Recovered", description: "Saved result" },
  });
  const current = await client.draftAction("detail", { draftId: draft.id });
  await client.executeDraftAttempt(current, attempt, undefined, {
    tone: false,
    extras: false,
  });
  expect(mocks.api.mock.calls[1][0]).toBe(
    `/api/generation-result?requestId=${attempt.operationId}`,
  );
  expect(mocks.api.mock.calls[1][1].method).toBe("GET");
  expect(mocks.upload).toHaveBeenCalledTimes(1);
  expect(
    (await client.draftAction("detail", { draftId: draft.id })).title,
  ).toBe("Recovered");
});
it("recovers a sent batch without tab state, using only the owner's saved result", async () => {
  const draft = await item();
  const operationId = id();
  mocks.api.mockRejectedValueOnce({ code: "network_error", status: 0 });
  await expect(
    client.executeDraftAttempt(
      draft,
      {
        operationId,
        inputVersion: draft.input_version,
      },
      "later",
    ),
  ).rejects.toMatchObject({ code: "network_error" });
  client.dispose();
  client = createDraftClient("owner");
  const other = createDraftClient("another");
  expect(await other.restoreBatchResult()).toBeUndefined();
  other.dispose();
  mocks.api.mockResolvedValueOnce({ state: "pending" });
  expect(await client.restoreBatchResult()).toBeUndefined();
  mocks.api.mockResolvedValueOnce({
    state: "succeeded",
    result: { title: "Recovered", description: "Saved result" },
  });
  expect(await client.restoreBatchResult()).toMatchObject({
    id: draft.id,
    operation_id: operationId,
    title: "Recovered",
  });
  expect(await client.restoreBatchResult()).toBeUndefined();
  expect(mocks.api).toHaveBeenCalledTimes(3);
  for (const [path, init, options] of mocks.api.mock.calls.slice(1)) {
    expect(path).toBe(`/api/generation-result?requestId=${operationId}`);
    expect(init.method).toBe("GET");
    expect(options.expectedUserId).toBe("owner");
  }
  expect(mocks.upload).toHaveBeenCalledTimes(1);
});
it("blocks pending and different operations and rejects changed input", async () => {
  const draft = await item();
  await expect(
    client.executeDraftAttempt(draft, { operationId: id(), inputVersion: 0 }),
  ).rejects.toMatchObject({ code: "draft_conflict" });
  const attempt = { operationId: id(), inputVersion: draft.input_version };
  mocks.api.mockRejectedValueOnce({ code: "network_error" });
  await expect(
    client.executeDraftAttempt(draft, attempt),
  ).rejects.toBeDefined();
  await expect(
    client.executeDraftAttempt(draft, { ...attempt, operationId: id() }),
  ).rejects.toMatchObject({ code: "draft_conflict" });
  mocks.api.mockResolvedValueOnce({ state: "pending" });
  await expect(
    client.executeDraftAttempt(draft, attempt),
  ).rejects.toMatchObject({ code: "generation_commit_pending" });
  expect(mocks.upload).toHaveBeenCalledTimes(1);
});
it("never regenerates an expired or missing old operation automatically", async () => {
  const draft = await item();
  const attempt = { operationId: id(), inputVersion: draft.input_version };
  const store = new LocalDraftStore("owner");
  const saved = await store.beginAttempt(draft.id, attempt, false);
  await store.updateAttempt({ ...saved, sentAt: Date.now() - 86400000 });
  mocks.api.mockResolvedValueOnce({ state: "missing" });
  await expect(
    client.executeDraftAttempt(draft, attempt),
  ).rejects.toMatchObject({ code: "generation_retry" });
  expect(mocks.upload).not.toHaveBeenCalled();
  expect(mocks.api.mock.calls[0][1].method).toBe("GET");
});
it("does not send another account's photos after the account changes", async () => {
  const draft = await item();
  mocks.session.mockResolvedValue({
    user: { id: "different-owner" },
    access_token: "other-token",
  });
  await expect(
    client.executeDraftAttempt(draft, {
      operationId: id(),
      inputVersion: draft.input_version,
    }),
  ).rejects.toMatchObject({ code: "account_changed" });
  expect(mocks.api).not.toHaveBeenCalled();
  expect(mocks.upload).not.toHaveBeenCalled();
});

it("retains a successful result through a failed local save without sending generation again", async () => {
  const draft = await item();
  const fault = vi
    .spyOn(LocalDraftStore.prototype, "finishAttempt")
    .mockRejectedValueOnce(
      Object.assign(new Error("Storage full"), { code: "storage_limit" }),
    );
  await expect(
    client.executeDraftAttempt(draft, {
      operationId: id(),
      inputVersion: draft.input_version,
    }),
  ).rejects.toMatchObject({ code: "storage_limit" });
  fault.mockRestore();
  const recovered = await client.draftAction("recover", { draftId: draft.id });
  expect(recovered.operation_state).toBe("succeeded");
  expect(recovered.title).toBe("Dress");
  expect(mocks.api).toHaveBeenCalledTimes(1);
});
