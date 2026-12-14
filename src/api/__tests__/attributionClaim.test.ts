import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getUser: vi.fn(),
  from: vi.fn(),
  insert: vi.fn(),
}));

vi.mock("../../../utils/supabaseClient", () => ({
  supabase: {
    auth: { getUser: mocks.getUser },
    from: mocks.from,
  },
}));

import handler, {
  buildAttributionClaimUpdate,
} from "../../../api/attribution/claim";

function createResponse() {
  return {
    statusCode: 200,
    body: null as unknown,
    headers: new Map<string, string>(),
    setHeader(name: string, value: string) {
      this.headers.set(name, value);
    },
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(body: unknown) {
      this.body = body;
      return this;
    },
    end() {
      return this;
    },
  };
}

describe("attribution claim payload", () => {
  it("uses the authenticated owner and never accepts a client user id", () => {
    expect(
      buildAttributionClaimUpdate(
        "authenticated-user",
        {
          userId: "attacker-user",
          source: "tiktok",
          medium: "organic_social",
          campaign: "profile",
          capturedAt: "2026-09-22T10:00:00.000Z",
        },
        "2026-09-22T10:05:00.000Z",
      ),
    ).toEqual({
      user_id: "authenticated-user",
      source: "tiktok",
      medium: "organic_social",
      campaign: "profile",
      content: null,
      captured_at: "2026-09-22T10:00:00.000Z",
      referrer_host: null,
      claimed_at: "2026-09-22T10:05:00.000Z",
    });
  });

  it("rejects an invalid claim before database persistence", () => {
    expect(() =>
      buildAttributionClaimUpdate(
        "authenticated-user",
        {
          source: "tiktok",
          medium: "not-a-medium",
          capturedAt: "2026-09-22T10:00:00.000Z",
        },
        "2026-09-22T10:05:00.000Z",
      ),
    ).toThrow("invalid_attribution");
  });
});

describe("attribution claim endpoint", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getUser.mockResolvedValue({
      data: { user: { id: "authenticated-user" } },
      error: null,
    });
    mocks.insert.mockResolvedValue({ error: null });
    mocks.from.mockReturnValue({ insert: mocks.insert });
  });

  const google = {
    source: "google",
    medium: "search",
    referrerHost: "www.google.com",
    capturedAt: new Date().toISOString(),
    landingPageId: 2,
    landing_path: "/private",
    locale: "xx",
  };
  it("only resolves approved numeric ids for untagged search referrals", () => {
    expect(buildAttributionClaimUpdate("owner", google)).toMatchObject({
      landing_path: "/it/vinted-photo-to-listing",
    });
    for (const override of [
      { landingPageId: 0 },
      { landingPageId: 1.5 },
      { landingPageId: 999 },
      { landingPageId: "2" },
      { landingPageId: undefined },
      { source: "direct" },
      { referrerHost: "google.com.example.org" },
      { campaign: "tag" },
      { content: "tag" },
      { medium: "email" },
    ]) {
      expect(
        buildAttributionClaimUpdate("owner", { ...google, ...override }),
      ).not.toHaveProperty("landing_path");
    }
  });
  it.each([
    ["PGRST204", "missing landing_path", 2],
    ["42703", "column landing_path does not exist", 2],
    ["PGRST204", "missing source", 1],
    ["23505", "duplicate", 1],
    ["500", "timeout", 1],
  ] as const)(
    "preserves legacy claims only on explicit missing column errors %s %s",
    async (code, message, count) => {
      mocks.insert.mockResolvedValueOnce({ error: { code, message } });
      const res = createResponse();
      await handler(
        {
          method: "POST",
          headers: { authorization: "Bearer token" },
          body: { attribution: google },
        } as any,
        res as any,
      );
      expect(mocks.insert).toHaveBeenCalledTimes(count);
      const { landing_path, ...original } = mocks.insert.mock.calls[0][0];
      expect(landing_path).toBe("/it/vinted-photo-to-listing");
      if (count === 2) expect(mocks.insert.mock.calls[1][0]).toEqual(original);
      expect(res.statusCode).toBe(count === 2 || code === "23505" ? 200 : 500);
    },
  );

  it.each(["tiktok", "x", "newsletter", "unknown"])(
    "persists %s attribution for the bearer owner and ignores a client user id",
    async (source) => {
      const req = {
        method: "POST",
        headers: { authorization: "Bearer access-token" },
        body: {
          attribution: {
            userId: "attacker-user",
            source,
            medium: "organic_social",
            campaign: "profile",
            capturedAt: new Date().toISOString(),
          },
        },
        query: {},
      } as any;
      const res = createResponse();

      await handler(req, res as any);

      expect(res.statusCode).toBe(200);
      expect(res.body).toEqual({ ok: true, alreadyAttributed: false });
      expect(mocks.getUser).toHaveBeenCalledWith("access-token");
      expect(mocks.insert).toHaveBeenCalledWith(
        expect.objectContaining({
          user_id: "authenticated-user",
          source,
        }),
      );
      expect(mocks.insert.mock.calls[0][0].user_id).not.toBe("attacker-user");
    },
  );

  it("rejects unauthenticated claims before persistence", async () => {
    const req = {
      method: "POST",
      headers: {},
      body: { attribution: { source: "tiktok" } },
      query: {},
    } as any;
    const res = createResponse();

    await handler(req, res as any);

    expect(res.statusCode).toBe(401);
    expect(mocks.insert).not.toHaveBeenCalled();
  });

  it("rejects malformed attribution before persistence", async () => {
    const req = {
      method: "POST",
      headers: { authorization: "Bearer access-token" },
      body: {
        attribution: {
          source: "https://evil.example/?email=secret",
          medium: "javascript",
          capturedAt: "not-a-date",
        },
      },
      query: {},
    } as any;
    const res = createResponse();

    await handler(req, res as any);

    expect(res.statusCode).toBe(400);
    expect(res.body).toEqual({ error: "invalid_attribution" });
    expect(mocks.insert).not.toHaveBeenCalled();
  });

  it("treats a duplicate first-touch claim as an idempotent success", async () => {
    mocks.insert.mockResolvedValue({ error: { code: "23505" } });
    const req = {
      method: "POST",
      headers: { authorization: "Bearer access-token" },
      body: {
        attribution: {
          source: "tiktok",
          medium: "organic_social",
          capturedAt: new Date().toISOString(),
        },
      },
      query: {},
    } as any;
    const res = createResponse();

    await handler(req, res as any);

    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ ok: true, alreadyAttributed: true });
  });
});
