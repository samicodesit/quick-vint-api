import { it, expect, vi, beforeEach, afterEach } from "vitest";
import handler from "../../../api/guest-model";
import { guestDigest, guestPose } from "../../../utils/guestModels";
const mock = vi.hoisted(() => ({
  rpc: vi.fn(),
  sign: vi.fn(),
  download: vi.fn(),
  wait: vi.fn(),
  run: vi.fn(),
}));
vi.mock("../../../utils/supabaseClient", () => ({
  supabase: {
    rpc: mock.rpc,
    storage: {
      from: () => ({ createSignedUrl: mock.sign, download: mock.download }),
    },
  },
}));
vi.mock("@vercel/functions", () => ({ waitUntil: mock.wait }));
vi.mock("../../../utils/userModelGeneration", () => ({
  MODEL_BUCKET: "user-models",
  runModelOperation: mock.run,
  generateModelImage: vi.fn(),
  checkModelImage: vi.fn(),
  uploadModelImage: vi.fn(),
}));
const token = "f".repeat(64);
const preferences = {
  gender: "male",
  hair: "brown",
  build: "average",
  skinTone: "tone_5",
  heightCm: 176,
};
async function call(body: object, headers: object = {}) {
  const res = {
    statusCode: 0,
    setHeader() {},
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(value: any) {
      return { status: this.statusCode, value };
    },
  };
  return (await handler(
    {
      method: "POST",
      body,
      headers: {
        origin: "https://autolister.app",
        "x-vercel-forwarded-for": "192.0.2.1",
        "content-type": "application/json",
        "x-autolister-model": token,
        ...headers,
      },
    } as never,
    res as never,
  )) as any;
}
beforeEach(() => {
  vi.resetAllMocks();
  for (const key of [
    "MOBILE_WEB_APP_ENABLED",
    "USER_MODELS_ENABLED",
    "LISTING_MODEL_PHOTOS_ENABLED",
    "FREE_TRIAL_IP_QUOTA_ENABLED",
  ])
    vi.stubEnv(key, "true");
  vi.stubEnv("FREE_TRIAL_IP_HASH_KEY", "s".repeat(32));
  vi.stubEnv("FIRST_DRAFT_DAILY_CAP", "20");
  vi.stubEnv("VERCEL_APP_OPENAI_API_KEY", "fixture");
});
afterEach(() => {
  vi.unstubAllEnvs();
});
it("rejects supplied images, identities, missing proof and untrusted origins", async () => {
  const body = { action: "create", preferences };
  expect((await call(body, { origin: "https://example.com" })).status).toBe(
    403,
  );
  expect((await call(body, { "x-autolister-model": "" })).status).toBe(400);
  expect((await call({ ...body, owner: "other" })).status).toBe(400);
  expect(
    (await call({ ...body, preferences: { ...preferences, url: "example" } }))
      .status,
  ).toBe(400);
  expect((await call(body, { "x-vercel-forwarded-for": "" })).status).toBe(403);
  expect(mock.rpc).not.toHaveBeenCalled();
});
it("limits creation independently of free drafts and never sends the capability to storage", async () => {
  mock.rpc
    .mockResolvedValueOnce({ data: null })
    .mockResolvedValueOnce({ data: { state: "queued", operationId: "job" } });
  mock.run.mockResolvedValue(undefined);
  const body = { action: "create", preferences };
  expect((await call(body)).status).toBe(429);
  expect(mock.wait).not.toHaveBeenCalled();
  expect((await call(body)).status).toBe(202);
  expect(mock.rpc).toHaveBeenLastCalledWith(
    "guest_model_step",
    expect.objectContaining({
      p_digest: guestDigest(token),
      p_action: "create",
      p_input: expect.objectContaining({
        cap: 20,
        recipe: expect.objectContaining({ preferences }),
      }),
    }),
  );
  expect(JSON.stringify(mock.rpc.mock.calls)).not.toContain(token);
  expect(mock.wait).toHaveBeenCalledTimes(1);
});
it("previews only the private object and skips disabled models", async () => {
  mock.rpc.mockResolvedValue({
    data: { state: "ready", key: "private-key", enabled: false },
  });
  mock.sign.mockResolvedValue({ data: { signedUrl: "preview" } });
  expect((await call({ action: "get" })).value).toMatchObject({
    enabled: false,
    model: { imageUrl: "preview" },
  });
  expect(mock.sign).toHaveBeenCalledWith("private-key", 600);
  expect(await guestPose(token)).toBeUndefined();
  expect(mock.download).not.toHaveBeenCalled();
  mock.rpc.mockResolvedValue({
    data: { state: "ready", key: "private-key", enabled: true },
  });
  mock.download.mockResolvedValue({ data: new Blob(["jpeg"]) });
  expect(await guestPose(token)).toBe("data:image/jpeg;base64,anBlZw==");
});
