import { beforeEach, describe, it, expect, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  getUser: vi.fn(),
  get: vi.fn(),
  mutate: vi.fn(),
  create: vi.fn(),
  process: vi.fn(),
  wait: vi.fn(),
  profile: vi.fn(),
  pause: vi.fn(),
  capacity: vi.fn(),
  link: vi.fn(),
}));
vi.mock("../../../utils/supabaseClient", () => ({
  supabase: {
    auth: { getUser: mocks.getUser },
    from: () => ({
      select: () => ({ eq: () => ({ maybeSingle: mocks.profile }) }),
    }),
  },
}));
vi.mock("../../../utils/userModels", () => ({
  getUserModel: mocks.get,
  modelMutate: mocks.mutate,
  createUserModel: mocks.create,
  processUserModel: mocks.process,
  UserModelError: class extends Error {},
}));
vi.mock("../../../utils/guestModels", () => ({
  guestStep: mocks.link,
  guestDigest: (s: string) => (s === "secret" ? "digest" : undefined),
}));
vi.mock("@vercel/functions", () => ({ waitUntil: mocks.wait }));
vi.mock("../../../utils/duplicateIpAutoPause", () => ({
  detectAndPauseDuplicateIpAccount: mocks.pause,
}));
vi.mock("../../../utils/disposableDomains", () => ({
  isDisposableEmail: () => false,
}));
vi.mock("../../../utils/apiLogger", () => ({
  ApiLogger: { extractRequestMetadata: () => ({ ipAddress: "1.2.3.4" }) },
}));
vi.mock("../../../utils/rateLimiter", () => ({
  RateLimiter: { getGenerationCapacity: mocks.capacity },
}));
import handler from "../../../api/user/model";
const prefs = {
  gender: "female",
  hair: "brown",
  heightCm: 170,
  build: "average",
  skinTone: "tone_3",
};
function response() {
  const res: any = {
    statusCode: 200,
    headers: {},
    body: null,
    setHeader: (k: string, v: string) => {
      res.headers[k] = v;
    },
    status: (n: number) => {
      res.statusCode = n;
      return res;
    },
    json: (body: any) => {
      res.body = body;
      return res;
    },
    end: () => res,
  };
  return res;
}
async function call(
  method = "GET",
  body?: object,
  headers: object = { authorization: "Bearer valid" },
) {
  const res = response();
  await handler({ method, body, headers, query: {} } as any, res);
  return res;
}
beforeEach(() => {
  vi.clearAllMocks();
  mocks.create.mockReset();
  process.env.USER_MODELS_ENABLED = "true";
  mocks.getUser.mockResolvedValue({
    data: { user: { id: "owner", email: "owner@example.com" } },
    error: null,
  });
  mocks.get.mockResolvedValue({
    invitationState: "unseen",
    enabled: false,
    model: null,
  });
  mocks.process.mockResolvedValue(undefined);
  mocks.profile.mockResolvedValue({
    data: { id: "owner", account_status: "active" },
    error: null,
  });
  mocks.pause.mockResolvedValue({ paused: false });
  mocks.capacity.mockResolvedValue({ allowed: true, available: 5 });
});
describe("account-owned model endpoint", () => {
  it("links only to the authenticated owner without starting another job", async () => {
    const headers = {
      authorization: "Bearer valid",
      origin: "https://autolister.app",
      "x-autolister-model": "secret",
    };
    const body = { action: "linkGuest" };
    expect((await call("POST", body, headers)).statusCode).toBe(403);
    mocks.getUser.mockResolvedValue({
      data: { user: { id: "owner", email_confirmed_at: "2026-01-01" } },
    });
    expect(
      (await call("POST", { ...body, owner: "other" }, headers)).statusCode,
    ).toBe(400);
    expect(mocks.link).not.toHaveBeenCalled();
    mocks.link.mockResolvedValueOnce({ state: "running" });
    expect((await call("POST", body, headers)).body).toMatchObject({
      guestPending: true,
      model: { state: "running" },
    });
    expect(mocks.link).toHaveBeenCalledWith("digest", "link", {
      owner: "owner",
    });
    expect(mocks.create).not.toHaveBeenCalled();
    expect(mocks.process).not.toHaveBeenCalled();
  });
  it("requires auth and rejects supplied owners before mutation", async () => {
    expect((await call("GET", undefined, {})).statusCode).toBe(401);
    expect(
      (
        await call("POST", {
          action: "create",
          userId: "other",
          preferences: prefs,
        })
      ).statusCode,
    ).toBe(400);
    expect(mocks.create).not.toHaveBeenCalled();
    const res = await call();
    expect(res.statusCode).toBe(200);
    expect(mocks.get).toHaveBeenCalledWith("owner", false, false);
    expect(res.headers["Cache-Control"]).toContain("no-store");
  });
  it("validates CORS, preferences and mutable fields", async () => {
    expect(
      (
        await call("GET", undefined, {
          origin: "https://evil.test",
          authorization: "Bearer valid",
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (
        await call("POST", {
          action: "create",
          preferences: { ...prefs, heightCm: 0 },
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (await call("PATCH", { enabled: true, preferences: prefs })).statusCode,
    ).toBe(400);
    expect((await call("PATCH", { enabled: "true" })).statusCode).toBe(400);
  });
  it("starts background work with 202 and never takes listing credits", async () => {
    mocks.create.mockResolvedValue({ operation_id: "op", state: "queued" });
    mocks.get.mockResolvedValue({
      model: { operationId: "op", state: "queued" },
    });
    expect(
      (await call("POST", { action: "create", preferences: prefs })).statusCode,
    ).toBe(202);
    expect(mocks.create).toHaveBeenCalledWith("owner", prefs, false);
    expect(mocks.process).toHaveBeenCalledWith("owner", "op", false);
    expect(mocks.wait).toHaveBeenCalledOnce();
  });
  it("blocks paused creation and keeps toggles separate from image creation", async () => {
    mocks.pause.mockResolvedValue({ paused: true });
    expect(
      (await call("POST", { action: "create", preferences: prefs })).statusCode,
    ).toBe(403);
    expect(mocks.create).not.toHaveBeenCalled();
    expect((await call("PATCH", { enabled: false })).statusCode).toBe(200);
    expect(mocks.mutate).toHaveBeenCalledWith("owner", "enable", {
      enabled: false,
    });
  });
});

it.each([
  "https://autolister.app",
  "https://www.vinted.nl",
  "chrome-extension://" + "a".repeat(32),
])("blocks model setup before any work for %s", async (origin) => {
  mocks.pause.mockResolvedValue({
    paused: true,
    reason: "duplicate_ip_signup",
  });
  mocks.get.mockResolvedValue({
    model: { operationId: "op", state: "queued" },
  });
  for (const [method, body] of [
    ["GET", undefined],
    ["PATCH", { enabled: true }],
    ["POST", { action: "invite" }],
  ] as const) {
    const res = await call(method, body, {
      origin,
      authorization: "Bearer valid",
    });
    expect(res.statusCode).toBe(403);
    expect(res.body).toMatchObject({
      code: "account_paused",
      abuseReason: "duplicate_ip_signup",
    });
  }
  expect(mocks.mutate).not.toHaveBeenCalled();
  expect(mocks.process).not.toHaveBeenCalled();
});
it("does not resume queued work when disabling or dismissing", async () => {
  mocks.get.mockResolvedValue({
    model: { operationId: "op", state: "queued" },
  });
  await call("PATCH", { enabled: false });
  await call("POST", { action: "dismiss" });
  expect(mocks.process).not.toHaveBeenCalled();
});
it("blocks already paused and missing accounts before reading models", async () => {
  for (const data of [{ id: "owner", account_status: "paused" }, null]) {
    mocks.profile.mockResolvedValue({ data, error: null });
    expect((await call()).statusCode).toBe(403);
  }
  expect(mocks.get).not.toHaveBeenCalled();
});

function usedTrial(used: number, limit = 1, reason = "free_lifetime_limit") {
  mocks.profile.mockResolvedValue({
    data: {
      id: "owner",
      account_status: "active",
      subscription_status: "free",
      subscription_tier: "free",
      free_trial_limit: limit,
      free_lifetime_generations_used: used,
      pack_credits: 0,
    },
    error: null,
  });
  mocks.capacity.mockResolvedValue({
    allowed: false,
    available: 0,
    tier: "free",
    reason,
  });
}

it.each([1, 5])(
  "allows a saved model after the owner's %i free listings are spent",
  async (limit) => {
    usedTrial(limit, limit);
    mocks.create.mockResolvedValue({ operation_id: "op", state: "queued" });
    mocks.get.mockResolvedValue({
      model: { operationId: "op", state: "queued" },
    });
    const res = await call("POST", { action: "create", preferences: prefs });
    expect(res.statusCode).toBe(202);
    expect(mocks.create).toHaveBeenCalledWith("owner", prefs, false);
    expect(mocks.process).toHaveBeenCalledWith("owner", "op", false);
  },
);

it("keeps a failed model retry on the existing bounded operation path", async () => {
  usedTrial(1);
  mocks.mutate.mockResolvedValueOnce({ operation_id: "op", state: "queued" });
  const res = await call("POST", { action: "retry" });
  expect(res.statusCode).toBe(202);
  expect(mocks.mutate).toHaveBeenCalledWith("owner", "retry");
  expect(mocks.create).not.toHaveBeenCalled();
});

it.each([
  "payment_required",
  "service_unavailable",
  "burst_limit",
  "monthly_limit",
  "daily_limit",
])(
  "does not bypass %s for a seller who has spent their trial",
  async (reason) => {
    usedTrial(1, 1, reason);
    const res = await call("POST", { action: "create", preferences: prefs });
    expect(res.body.code).toBe(reason);
    expect(mocks.create).not.toHaveBeenCalled();
    expect(mocks.process).not.toHaveBeenCalled();
  },
);

it.each(["create", "retry"])(
  "blocks %s when only the shared allowance is exhausted",
  async (action) => {
    usedTrial(0);
    const res = await call("POST", {
      action,
      ...(action === "create" ? { preferences: prefs } : {}),
    });
    expect(res.statusCode).toBe(429);
    expect(res.body.code).toBe("free_lifetime_limit");
    expect(mocks.create).not.toHaveBeenCalled();
    expect(mocks.mutate).not.toHaveBeenCalled();
    expect(mocks.process).not.toHaveBeenCalled();
  },
);
it("does not check generation capacity for reading or dismissing a model", async () => {
  expect((await call()).statusCode).toBe(200);
  expect((await call("POST", { action: "dismiss" })).statusCode).toBe(200);
  expect(mocks.capacity).not.toHaveBeenCalled();
});
it("allows model creation when the capacity check includes available paid credits", async () => {
  mocks.profile.mockResolvedValue({
    data: {
      id: "owner",
      account_status: "active",
      subscription_status: "free",
      subscription_tier: "free",
      api_calls_this_month: 0,
      free_lifetime_generations_used: 5,
      pack_credits: 20,
    },
    error: null,
  });
  mocks.capacity.mockResolvedValue({ allowed: true, available: 20 });
  const res = await call("POST", { action: "create", preferences: prefs });
  expect(res.statusCode).toBe(200);
  expect(mocks.create).toHaveBeenCalledWith("owner", prefs, false);
  expect(mocks.capacity.mock.calls[0][1].pack_credits).toBe(20);
});
it("does not start model creation when capacity checking fails", async () => {
  mocks.capacity.mockRejectedValue(new Error("database unavailable"));
  const res = await call("POST", { action: "create", preferences: prefs });
  expect(res.statusCode).toBe(503);
  expect(mocks.create).not.toHaveBeenCalled();
  expect(mocks.process).not.toHaveBeenCalled();
});
