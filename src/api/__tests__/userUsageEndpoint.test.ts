import { beforeEach, describe, expect, it, vi } from "vitest";

const pauseMock = vi.hoisted(() => vi.fn());
vi.mock("../../../utils/duplicateIpAutoPause", () => ({
  detectAndPauseDuplicateIpAccount: pauseMock,
}));
vi.mock("../../../utils/apiLogger", () => ({
  ApiLogger: { extractRequestMetadata: () => ({ ipAddress: "1.2.3.4" }) },
}));
const getUserMock = vi.fn();
const rpcMock = vi.fn();
const fromMock = vi.fn();
const selectMock = vi.fn();
const eqMock = vi.fn();
const historyLimit = vi.fn();
const historyEq = vi.fn();
const historyOr = vi.fn();
const singleMock = vi.fn();
const upsertMock = vi.fn();
const getGenerationCapacityMock = vi.fn();
const getGenerationMinuteRemainingMock = vi.fn();

vi.mock("cors", () => ({
  default: vi.fn(
    () => (_req: unknown, _res: unknown, callback: (err?: unknown) => void) =>
      callback(),
  ),
}));

vi.mock("../../../utils/supabaseClient", () => ({
  supabase: {
    auth: {
      getUser: getUserMock,
    },
    from: fromMock,
    rpc: rpcMock,
  },
}));

vi.mock("../../../utils/rateLimiter", () => ({
  RateLimiter: {
    getGenerationCapacity: getGenerationCapacityMock,
    getGenerationMinuteRemaining: getGenerationMinuteRemainingMock,
  },
}));

function createResponse() {
  const response = {
    statusCode: 200,
    body: undefined as unknown,
    headers: {} as Record<string, unknown>,
    setHeader: vi.fn((name: string, value: unknown) => {
      response.headers[name.toLowerCase()] = value;
      return response;
    }),
    status: vi.fn((code: number) => {
      response.statusCode = code;
      return response;
    }),
    json: vi.fn((body: unknown) => {
      response.body = body;
      return response;
    }),
    end: vi.fn(() => response),
  };

  return response;
}

const now = new Date("2026-09-23T12:34:30.000Z");

const freeProfile = {
  id: "user-1",
  api_calls_this_month: 0,
  subscription_status: "free",
  subscription_tier: "free",
  current_period_end: null,
  is_legacy_plan: false,
  free_lifetime_generations_used: 0,
  pack_credits: 0,
  custom_daily_limit: null,
  custom_monthly_limit: null,
  custom_limit_expires_at: null,
  account_status: "active",
  abuse_reason: null,
};

const freeCapacity = {
  allowed: true,
  available: 5,
  tier: "free",
  limits: { daily: null, monthly: 8, freeLifetime: 5, burstPerMinute: 3 },
  remaining: { day: null, month: 8, freeLifetime: 5, packCredits: 0 },
};

function setupProfileQuery(
  data: Record<string, unknown> | null,
  error: { code?: string; message?: string } | null = null,
) {
  selectMock.mockReturnThis();
  eqMock.mockReturnThis();

  singleMock.mockResolvedValue({ data, error });
  upsertMock.mockResolvedValue({ data: null, error: null });
  const historyQuery = {
    select: vi.fn().mockReturnThis(),
    eq: historyEq.mockReturnThis(),
    or: historyOr.mockReturnThis(),
    limit: historyLimit,
  };
  fromMock.mockImplementation((table: string) =>
    table === "api_logs"
      ? historyQuery
      : {
          select: selectMock,
          eq: eqMock,
          single: singleMock,
          upsert: upsertMock,
        },
  );
}

async function loadProjection() {
  return import("../../../utils/userUsage.js");
}

async function invokeHandler(
  profile: Record<string, unknown> | null,
  profileError: { code?: string; message?: string } | null = null,
  headers: Record<string, string> = {},
) {
  setupProfileQuery(profile, profileError);
  const handler = (await import("../../../api/user/usage.js")).default as any;
  const response = createResponse();
  await handler(
    {
      method: "GET",
      headers: { authorization: "Bearer access-token", ...headers },
    } as any,
    response as any,
  );
  return response;
}

describe("authenticated mobile usage endpoint", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    pauseMock.mockResolvedValue({ paused: false });
    process.env.MOBILE_WEB_APP_ENABLED = "true";
    getUserMock.mockResolvedValue({
      data: { user: { id: "user-1", email: "user@example.com" } },
      error: null,
    });
    getGenerationCapacityMock.mockResolvedValue(freeCapacity);
    getGenerationMinuteRemainingMock.mockResolvedValue(2);
    historyLimit.mockResolvedValue({ data: [], error: null });
    setupProfileQuery(freeProfile);
  });

  it("returns the disabled response while the mobile usage rollout is disabled", async () => {
    process.env.MOBILE_WEB_APP_ENABLED = "false";

    const response = await invokeHandler(freeProfile);

    expect(response.statusCode).toBe(404);
    expect(response.body).toEqual({
      error: "Mobile web app unavailable.",
      code: "mobile_web_disabled",
    });
    expect(getUserMock).not.toHaveBeenCalled();
  });

  it.each([
    ["true", "FR", true],
    ["true", "GB", true],
    ["true", "US", true],
    ["true", "", true],
    ["false", "FR", undefined],
    ["", "US", undefined],
  ])(
    "sets coffee experiment eligibility from the flag alone when enabled=%s and country=%s",
    async (enabled, country, eligible) => {
      vi.stubEnv("PAYWALL_COFFEE_EXPERIMENT_ENABLED", enabled);
      try {
        const response = await invokeHandler(
          freeProfile,
          null,
          country ? { "x-vercel-ip-country": country } : {},
        );
        expect(response.statusCode).toBe(200);
        expect(response.body).not.toHaveProperty("country");
        expect(response.body).not.toHaveProperty("countryCode");
        if (eligible)
          expect(response.body).toMatchObject({
            paywallCoffeeExperimentEligible: true,
          });
        else
          expect(response.body).not.toHaveProperty(
            "paywallCoffeeExperimentEligible",
          );
      } finally {
        vi.unstubAllEnvs();
      }
    },
  );

  it("suppresses the feedback offer across devices without sending the timestamp or response", async () => {
    const profile = { ...freeProfile, web_feedback_seen_at: now.toISOString() };
    const response = await invokeHandler(profile);
    expect(response.statusCode).toBe(200);
    expect(response.body).toHaveProperty("webFeedbackSeen", true);
    expect(response.body).not.toHaveProperty("web_feedback_seen_at");
  });

  it("returns a newly detected pause on the first usage response", async () => {
    pauseMock.mockResolvedValue({
      paused: true,
      reason: "duplicate_ip_signup",
    });
    const response = await invokeHandler(freeProfile);
    expect(response.statusCode).toBe(200);
    expect(response.body).toMatchObject({
      blockedReason: "account_paused",
      canGenerate: false,
      plan: { status: "paused" },
    });
    expect(pauseMock).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: "user-1",
        email: "user@example.com",
        ipAddress: "1.2.3.4",
      }),
    );
  });

  it.each([
    [undefined, "production"],
    ["sandbox", "production"],
  ])(
    "keeps the web payment hold unchanged with store mode %s on %s",
    async (mode, backend) => {
      vi.stubEnv("NATIVE_STORE_MODE", mode);
      vi.stubEnv("VERCEL_ENV", backend);
      try {
        const expired = "2020-01-01T00:00:00Z";
        const response = await invokeHandler({
          ...freeProfile,
          subscription_status: "active",
          subscription_tier: "pro",
          seller_interval: "monthly",
          current_period_end: expired,
          paid_access_expires_at: expired,
          pack_credits: 5,
        });
        expect(response.statusCode).toBe(200);
        expect(response.body).toMatchObject({
          canGenerate: false,
          blockedReason: "payment_required",
        });
        expect(rpcMock).not.toHaveBeenCalled();
        expect(singleMock).toHaveBeenCalledTimes(1);
      } finally {
        vi.unstubAllEnvs();
      }
    },
  );

  it("keeps a payment hold when the optional expiry RPC is unavailable", async () => {
    vi.stubEnv("NATIVE_STORE_MODE", "production");
    try {
      const expired = "2020-01-01T00:00:00Z";
      rpcMock.mockResolvedValueOnce({
        data: null,
        error: { code: "PGRST202" },
      });
      const response = await invokeHandler({
        ...freeProfile,
        subscription_status: "active",
        subscription_tier: "pro",
        seller_interval: "monthly",
        current_period_end: expired,
        paid_access_expires_at: expired,
        pack_credits: 5,
      });
      expect(rpcMock).toHaveBeenCalledWith("expire_native_plan", {
        p_owner: "user-1",
        p_mode: "production",
      });
      expect(response.body).toMatchObject({
        canGenerate: false,
        blockedReason: "payment_required",
      });
      expect(singleMock).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllEnvs();
    }
  });
  it.each([
    { rows: [], expected: false },
    { rows: [{ id: "successful-text-request" }], expected: true },
    { rows: null, expected: false },
  ])(
    "returns draft history without affecting allowance ($expected)",
    async ({ rows, expected }) => {
      historyLimit.mockResolvedValue({
        data: rows,
        error: rows ? null : { message: "Unavailable" },
      });
      const response = await invokeHandler(freeProfile);
      expect(response.statusCode).toBe(200);
      expect(response.body).toHaveProperty("hasCompletedDraft", expected);
      expect(historyEq).toHaveBeenCalledWith("user_id", "user-1");
      expect(historyEq).toHaveBeenCalledWith("endpoint", "/api/generate");
      expect(historyEq).toHaveBeenCalledWith("response_status", 200);
      expect(historyOr).toHaveBeenCalledWith(
        "full_request_body->>generationCommitted.eq.true,and(generated_title.not.is.null,generated_description.not.is.null)",
      );
      expect(historyLimit).toHaveBeenCalledWith(1);
    },
  );

  it.each([0, 1])(
    "keeps listing generation locked while distinguishing personal from shared trial usage (%i used)",
    async (used) => {
      getGenerationCapacityMock.mockResolvedValue({
        ...freeCapacity,
        allowed: false,
        available: 0,
        reason: "free_lifetime_limit",
        limits: { ...freeCapacity.limits, freeLifetime: 1 },
        remaining: { ...freeCapacity.remaining, freeLifetime: 0 },
      });
      const response = await invokeHandler({
        ...freeProfile,
        free_trial_limit: 1,
        free_lifetime_generations_used: used,
      });
      expect(response.body).toMatchObject({
        canGenerate: false,
        blockedReason: "free_lifetime_limit",
        remaining: { generations: 0, freeLifetime: 0, packCredits: 0 },
      });
      expect(response.body).toHaveProperty("hasCompletedDraft", false);
      if (used)
        expect(response.body).toHaveProperty("allowModelAfterTrial", true);
      else expect(response.body).not.toHaveProperty("allowModelAfterTrial");
    },
  );

  it("projects native generation capacity and UTC reset boundaries", async () => {
    const { buildUsageResponse } = await loadProjection();
    const response = buildUsageResponse(freeProfile, freeCapacity, 3, now);

    expect(response).toMatchObject({
      plan: { tier: "free", status: "free", isPaid: false },
      limits: {
        freeLifetime: 5,
        daily: null,
        monthly: null,
        burstPerMinute: 3,
        packCredits: 0,
      },
      remaining: {
        generations: 5,
        freeLifetime: 5,
        daily: null,
        monthly: null,
        minute: 3,
        packCredits: 0,
      },
      resetsAt: {
        minute: "2026-09-23T12:35:00.000Z",
        daily: null,
        monthly: null,
        subscriptionPeriodEnd: null,
      },
      pricing: {
        currency: "EUR",
        tiers: {
          starter: { monthly: 3.99 },
          pro: { monthly: 11.99 },
        },
        creditPack: { credits: 10, price: 2.99 },
        creditPacks: [
          { id: "credits_10", credits: 10, price: 2.99 },
          { id: "credits_30", credits: 30, price: 6.99 },
        ],
      },
    });
    expect(JSON.stringify(response)).not.toContain("stripe_customer_id");
  });

  it("exposes the authoritative denial reason without turning burst limits into trial exhaustion", async () => {
    const { buildUsageResponse } = await loadProjection();
    expect(
      buildUsageResponse(
        freeProfile,
        {
          ...freeCapacity,
          allowed: false,
          available: 0,
          reason: "burst_limit",
          nextTier: "starter",
        },
        0,
        now,
      ),
    ).toMatchObject({
      blockedReason: "burst_limit",
      nextTier: "starter",
      canGenerate: false,
    });
    expect(
      buildUsageResponse(
        { ...freeProfile, account_status: "paused" },
        freeCapacity,
        3,
        now,
      ),
    ).toMatchObject({ blockedReason: "account_paused", canGenerate: false });
  });

  it("maps paused, inactive, and payment-required account states", async () => {
    const { buildUsageResponse } = await loadProjection();
    const paidProfile = {
      ...freeProfile,
      subscription_status: "active",
      subscription_tier: "pro",
      current_period_end: "2026-10-01T00:00:00.000Z",
      account_status: "active",
    };
    const paidCapacity = {
      ...freeCapacity,
      allowed: true,
      available: 10,
      tier: "pro",
      limits: { daily: 10, monthly: 50, burstPerMinute: 20 },
      remaining: { day: 4, month: 40, packCredits: 0 },
    };

    expect(
      buildUsageResponse(
        { ...freeProfile, account_status: "paused" },
        { ...freeCapacity, allowed: false },
        3,
        now,
      ),
    ).toMatchObject({
      plan: { status: "paused" },
      canGenerate: false,
    });

    expect(
      buildUsageResponse(
        { ...paidProfile, account_status: "inactive" },
        paidCapacity,
        20,
        now,
      ),
    ).toMatchObject({
      plan: { status: "inactive", tier: "pro", isPaid: true },
      canGenerate: false,
    });

    expect(
      buildUsageResponse(
        { ...paidProfile, subscription_status: "past_due" },
        {
          ...paidCapacity,
          allowed: false,
          reason: "payment_required",
          message: "Payment failed. Update payment to continue.",
        },
        20,
        now,
      ),
    ).toMatchObject({
      plan: { status: "payment_required", tier: "pro", isPaid: true },
      canGenerate: false,
    });
  });

  it("returns a read-only 404 for a missing profile and never upserts", async () => {
    const response = await invokeHandler(null, { code: "PGRST116" });

    expect(response.statusCode).toBe(404);
    expect(response.body).toEqual({
      error: "Usage account was not found.",
      code: "profile_not_found",
    });
    expect(upsertMock).not.toHaveBeenCalled();
  });

  it("uses the public minute fallback only when capacity omits minute", async () => {
    getGenerationCapacityMock.mockResolvedValue({
      ...freeCapacity,
      limits: { daily: 10, monthly: 50, burstPerMinute: 3 },
      remaining: { day: 4, month: 40, packCredits: 0 },
    });
    getGenerationMinuteRemainingMock.mockResolvedValue(2);

    const response = await invokeHandler(freeProfile);

    expect(response.statusCode).toBe(200);
    expect((response.body as any).remaining.minute).toBe(2);
    expect(getGenerationMinuteRemainingMock).toHaveBeenCalledWith("user-1", 3);
  });

  it("reports null minute remaining when the fallback read fails", async () => {
    getGenerationCapacityMock.mockResolvedValue({
      ...freeCapacity,
      limits: { daily: 10, monthly: 50, burstPerMinute: 3 },
      remaining: { day: 4, month: 40, packCredits: 0 },
    });
    getGenerationMinuteRemainingMock.mockResolvedValue(null);

    const response = await invokeHandler(freeProfile);

    expect(response.statusCode).toBe(200);
    expect((response.body as any).remaining.minute).toBeNull();
  });

  it("preserves a null minute read instead of guessing the full burst", async () => {
    getGenerationCapacityMock.mockResolvedValue({
      ...freeCapacity,
      remaining: { ...freeCapacity.remaining, minute: null },
    });

    const response = await invokeHandler(freeProfile);

    expect(response.statusCode).toBe(200);
    expect((response.body as any).remaining.minute).toBeNull();
    expect(getGenerationMinuteRemainingMock).not.toHaveBeenCalled();
  });

  it("fails closed when account status is missing", async () => {
    const { buildUsageResponse } = await loadProjection();

    expect(
      buildUsageResponse(
        { ...freeProfile, account_status: null },
        freeCapacity,
        2,
        now,
      ),
    ).toMatchObject({
      plan: { status: "inactive" },
      canGenerate: false,
    });
  });

  it("uses a capacity minute value without a second limiter read", async () => {
    getGenerationCapacityMock.mockResolvedValue({
      ...freeCapacity,
      remaining: { ...freeCapacity.remaining, minute: 1 },
    });

    const response = await invokeHandler(freeProfile);

    expect(response.statusCode).toBe(200);
    expect((response.body as any).remaining.minute).toBe(1);
    expect(getGenerationMinuteRemainingMock).not.toHaveBeenCalled();
  });

  it("uses UTC day and month boundaries for applicable paid limits", async () => {
    const { getUtcResetBoundary } = await loadProjection();

    expect(
      getUtcResetBoundary(new Date("2026-09-30T23:59:30.000Z"), "day"),
    ).toBe("2026-10-01T00:00:00.000Z");
    expect(
      getUtcResetBoundary(new Date("2026-09-30T23:59:30.000Z"), "month"),
    ).toBe("2026-10-01T00:00:00.000Z");

    const { buildUsageResponse } = await loadProjection();
    const paidProfile = {
      ...freeProfile,
      subscription_status: "active",
      subscription_tier: "pro",
      current_period_end: "2026-10-01T00:00:00.000Z",
    };
    const paidCapacity = {
      ...freeCapacity,
      tier: "pro",
      limits: { daily: 10, monthly: 50, burstPerMinute: 20 },
      remaining: { day: 4, month: 40, packCredits: 0, minute: 20 },
    };

    expect(
      buildUsageResponse(paidProfile, paidCapacity, 20, now).resetsAt,
    ).toEqual({
      minute: "2026-09-23T12:35:00.000Z",
      daily: "2026-09-24T00:00:00.000Z",
      monthly: "2026-10-01T00:00:00.000Z",
      subscriptionPeriodEnd: "2026-10-01T00:00:00.000Z",
    });
  });

  it("sets private no-store caching and rejects non-GET requests", async () => {
    const handler = (await import("../../../api/user/usage.js")).default as any;
    const response = createResponse();

    await handler({ method: "POST", headers: {} } as any, response as any);

    expect(response.statusCode).toBe(405);
    expect(response.headers.allow).toBe("GET");
    expect(response.body).toEqual({ error: "Method Not Allowed" });

    const getResponse = await invokeHandler(freeProfile);
    expect(getResponse.headers["cache-control"]).toBe("private, no-store");
  });
});
