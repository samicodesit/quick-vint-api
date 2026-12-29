import { beforeEach, afterEach, describe, it, expect, vi } from "vitest";
import handler from "../../../api/mobile/model";
import { guestDigest } from "../../../utils/guestModels";
import { nativeModelToken, nativeSourceKey } from "../../../utils/nativeMobile";
import { stubSafety } from "./nativeSafetyFixture";

const m = vi.hoisted(() => ({
  auth: vi.fn(),
  rpc: vi.fn(),
  capacity: vi.fn(),
  account: vi.fn(),
  edit: vi.fn(),
  create: vi.fn(),
  admit: vi.fn(),
  access: vi.fn(),
  state: vi.fn(),
  mutate: vi.fn(),
  resume: vi.fn(),
  download: vi.fn(),
  sign: vi.fn(),
}));
vi.mock("../../../utils/supabaseClient", () => ({
  supabase: {
    auth: { getUser: m.auth },
    rpc: m.rpc,
    storage: {
      from: () => ({ download: m.download, createSignedUrl: m.sign }),
    },
    from: () => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({
            data: { id: "owner", account_status: "active" },
          }),
        }),
      }),
    }),
  },
}));
vi.mock("@vercel/functions", () => ({ waitUntil: vi.fn() }));
vi.mock("../../../utils/duplicateIpAutoPause", () => ({
  detectAndPauseDuplicateIpAccount: async () => ({ paused: false }),
}));
vi.mock("../../../utils/apiLogger", () => ({
  ApiLogger: { extractRequestMetadata: () => ({ ipAddress: "192.0.2.1" }) },
}));
vi.mock("../../../utils/rateLimiter", () => ({
  RateLimiter: { getGenerationCapacity: m.capacity },
}));
vi.mock("../../../utils/userModels", () => ({
  getUserModel: m.account,
  modelMutate: m.edit,
  createUserModel: m.create,
  processUserModel: vi.fn(),
  UserModelError: class extends Error {},
}));
vi.mock("../../../utils/userModelGeneration", () => ({
  MODEL_BUCKET: "models",
}));
vi.mock("../../../utils/listingPhotoJobs", () => ({
  admitPhotoOnly: m.admit,
  listingPhotosEnabled: () => true,
  validPhotoSource: (s: string) => s.startsWith("data:image/jpeg;base64,"),
  photoAccess: m.access,
  getListingPhotoJob: m.state,
  photoMutate: m.mutate,
  processListingPhotoJob: m.resume,
}));

const preferences = {
  gender: "female",
  hair: "brown",
  build: "average",
  skinTone: "tone_3",
  heightCm: 170,
};
const id = "43332ffc-5518-4528-9d22-b32bf2738ad8";
const photos = [
  Buffer.from([255, 216, 255, 1, 2, 3, 4, 5, 6, 7, 255, 217]).toString(
    "base64",
  ),
];
let paid: boolean;

beforeEach(() => {
  vi.resetAllMocks();
  stubSafety();
  paid = true;
  for (const key of [
    "USER_MODELS_ENABLED",
    "LISTING_MODEL_PHOTOS_ENABLED",
    "FREE_TRIAL_IP_QUOTA_ENABLED",
    "NATIVE_MOBILE_ENABLED",
  ])
    vi.stubEnv(key, "true");
  vi.stubEnv("MOBILE_WEB_APP_ENABLED", "false");
  vi.stubEnv("NATIVE_STORE_MODE", "sandbox");
  vi.stubEnv("VERCEL_ENV", "preview");
  vi.stubEnv("NATIVE_MOBILE_AUDIENCE", "public");
  vi.stubEnv("FREE_TRIAL_IP_HASH_KEY", "s".repeat(32));
  vi.stubEnv("NATIVE_FIRST_DRAFT_DAILY_CAP", "20");
  vi.stubEnv("NATIVE_PERSONAL_MODELS_ENABLED", "true");
  vi.stubEnv("VERCEL_APP_OPENAI_API_KEY", "fixture");
  m.auth.mockResolvedValue({
    data: {
      user: {
        id: "owner",
        is_anonymous: true,
        app_metadata: { native_mobile: true },
      },
    },
  });
  m.rpc.mockImplementation(
    async (name: string, { p_action }: { p_action: string }) => {
      if (name === "native_store_step" && p_action === "access")
        return { data: { paid } };
      if (name === "guest_model_step")
        return { data: p_action === "link" ? null : { state: "running" } };
      throw Error("Unexpected RPC");
    },
  );
  m.capacity.mockResolvedValue({ allowed: true });
  m.account.mockResolvedValue({ enabled: true, model: { state: "ready" } });
  m.admit.mockResolvedValue({ jobId: id, status: "queued" });
  m.access.mockResolvedValue(true);
  m.state.mockResolvedValue({
    jobId: id,
    status: "ready",
    photos: [{ slot: "primary", url: "https://photo.example/model.jpg" }],
  });
  m.resume.mockResolvedValue(undefined);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe.each(["ios", "android"])(
  "native model requests without Origin (%s)",
  (platform) => {
    async function call(body?: object, headers: Record<string, string> = {}) {
      const req = {
        method: body ? "POST" : "GET",
        body,
        query: body ? {} : { id },
        headers: {
          "content-type": "application/json",
          "x-autolister-client": platform,
          authorization: "Bearer token",
          "x-vercel-forwarded-for": "192.0.2.1",
          ...headers,
        },
      };
      const res = {
        statusCode: 200,
        body: undefined as unknown,
        setHeader: vi.fn(),
        status(code: number) {
          this.statusCode = code;
          return this;
        },
        json(value: unknown) {
          this.body = value;
          return this;
        },
      };
      await handler(req as never, res as never);
      expect(req.headers).toEqual(
        expect.not.objectContaining({ origin: expect.anything() }),
      );
      expect(res.setHeader).not.toHaveBeenCalledWith(
        "Access-Control-Allow-Origin",
        expect.anything(),
      );
      return res;
    }
    it("leaves web personal model capacity untouched until separately enabled", async () => {
      paid = false;
      vi.stubEnv("NATIVE_PERSONAL_MODELS_ENABLED", undefined);
      expect((await call({ action: "create", preferences })).statusCode).toBe(
        503,
      );
      expect(m.rpc).not.toHaveBeenCalledWith(
        "guest_model_step",
        expect.objectContaining({ p_action: "create" }),
      );
    });
    it("uses the owner key, even with a supplied web credential, and never admits an unpaid photo job", async () => {
      paid = false;
      for (const body of [
        { action: "get" },
        { action: "enable", enabled: true },
        { action: "create", preferences },
      ]) {
        expect(
          (await call(body, { "x-autolister-model": "a".repeat(64) }))
            .statusCode,
        ).toBe(202);
        expect(m.rpc).toHaveBeenLastCalledWith(
          "guest_model_step",
          expect.objectContaining({
            p_digest: guestDigest(nativeModelToken("owner")),
            p_action: body.action,
          }),
        );
      }
      expect((await call({ action: "photo", photos })).statusCode).toBe(401);
      expect((await call()).statusCode).toBe(401);
      expect(m.admit).not.toHaveBeenCalled();
      expect(m.create).not.toHaveBeenCalled();
    });
    it("delegates model controls to the entitled account and carries the guest model over", async () => {
      expect((await call({ action: "get" })).body).toMatchObject({
        model: { state: "ready" },
      });
      expect(m.rpc).toHaveBeenCalledWith("guest_model_step", {
        p_digest: guestDigest(nativeModelToken("owner")),
        p_action: "link",
        p_input: { owner: "owner" },
      });
      for (const body of [
        { action: "create", preferences },
        { action: "retry" },
        { action: "enable", enabled: false },
      ]) {
        expect((await call(body)).statusCode).toBe(200);
      }
      expect(m.create).toHaveBeenCalledWith("owner", preferences, true);
      expect(m.edit).toHaveBeenCalledWith("owner", "retry");
      expect(m.edit).toHaveBeenCalledWith("owner", "enable", {
        enabled: false,
      });
      expect(m.capacity).toHaveBeenCalledTimes(2);
    });
    it("blocks an unsafe second photo before a separate paid photo reservation", async () => {
      stubSafety(() => "photo2");
      const blocked = await call({
        action: "photo",
        photos: [...photos, ...photos],
      });
      expect(blocked.statusCode).toBe(422);
      expect(blocked.body).toEqual({ code: "unsafe_photo" });
      expect(m.admit).not.toHaveBeenCalled();
    });
    it("screens a recovered guest model before creating any signed URL", async () => {
      paid = false;
      m.rpc.mockImplementation(async (name: string) =>
        name === "native_store_step"
          ? { data: { paid } }
          : { data: { enabled: true, state: "ready", key: "old.jpg" } },
      );
      m.download.mockResolvedValue({ data: new Blob(["synthetic"]) });
      m.sign.mockResolvedValue({
        data: { signedUrl: "https://private/image.jpg" },
      });
      stubSafety(() => "photo1");
      expect((await call({ action: "get" })).body).toEqual({
        code: "unsafe_result",
      });
      expect(m.sign).not.toHaveBeenCalled();
    });
    it("creates, polls and controls only owned photo jobs using the existing handlers", async () => {
      expect((await call({ action: "photo", photos })).body).toEqual({
        jobId: id,
        status: "queued",
      });
      expect(m.admit).toHaveBeenCalledWith(
        "owner",
        ["data:image/jpeg;base64," + photos[0]],
        nativeSourceKey(photos),
        expect.any(String),
        false,
        true,
      );
      expect((await call()).body).toMatchObject({
        status: "ready",
        photos: [{ slot: "primary", url: expect.any(String) }],
      });
      expect(m.state).toHaveBeenLastCalledWith("owner", id, true);
      for (const action of [
        "resume",
        "retry",
        "attached",
        "attachment_failed",
        "cancel",
      ]) {
        expect((await call({ id, action })).statusCode).toBe(200);
        if (action !== "resume")
          expect(m.mutate).toHaveBeenLastCalledWith("owner", action, { id });
      }
      expect(m.resume).toHaveBeenCalledTimes(2);
      m.access.mockResolvedValue(false);
      expect((await call({ action: "retry", id })).statusCode).toBe(403);
      expect(m.resume).toHaveBeenCalledTimes(2);
    });
  },
);
