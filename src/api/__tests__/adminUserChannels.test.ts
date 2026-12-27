import { beforeEach, describe, expect, it, vi } from "vitest";

const { from, attributionQueries, webQueries } = vi.hoisted(() => ({
  from: vi.fn(),
  attributionQueries: [] as any[],
  webQueries: [] as any[],
}));
vi.mock("../../../utils/supabaseClient", () => ({ supabase: { from } }));
vi.mock("resend", () => ({
  Resend: vi.fn(function () {
    return {};
  }),
}));
import handler from "../../../api/admin/index";

function queryResult(result: unknown) {
  const query: any = {};
  for (const method of [
    "select",
    "range",
    "gte",
    "lt",
    "order",
    "in",
    "eq",
    "limit",
    "or",
    "not",
    "is",
    "neq",
  ])
    query[method] = vi.fn(() => query);
  query.then = (resolve: any, reject: any) =>
    Promise.resolve(result).then(resolve, reject);
  return query;
}

function response() {
  const res = {
    statusCode: 200,
    body: null as any,
    setHeader: vi.fn(),
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(body: any) {
      this.body = body;
      return this;
    },
  };
  return res;
}

const users = ["known", "referral", "campaign", "missing"].map((id) => ({
  id,
  email: id === "referral" ? "member@example.test" : null,
  created_at: "2026-10-01T10:00:00Z",
  subscription_tier: "free",
  api_calls_this_month: 5,
}));
function stubDatabase(
  attributions: unknown,
  webError: unknown = null,
  guestResult: unknown = { data: [], error: null },
  profiles: unknown[] = users,
) {
  const guestQuery = queryResult(guestResult);
  from.mockImplementation((table: string) => {
    if (table === "profiles")
      return queryResult({
        data: profiles,
        count: profiles.length,
        error: null,
      });
    if (table === "user_attributions") {
      const query = queryResult(attributions);
      attributionQueries.push(query);
      return query;
    }
    if (table === "api_logs") {
      const query = queryResult({
        data: users.map((u) => ({
          user_id: u.id,
          created_at: "2026-10-01T11:00:00Z",
        })),
        error: null,
      });
      query.select.mockImplementation((fields: string) => {
        if (fields === "user_id") {
          webQueries.push(query);
          query.then = (resolve: any) =>
            Promise.resolve({
              data: [{ user_id: "known" }],
              error: webError,
            }).then(resolve);
        }
        return query;
      });
      return query;
    }
    if (table === "guest_checkouts") return guestQuery;
    return queryResult({ data: [], error: null });
  });
  return guestQuery;
}

describe("admin user identity and channel data", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    attributionQueries.length = 0;
    webQueries.length = 0;
    process.env.ADMIN_SECRET = "secret";
  });

  it.each(["recent", "active", "at-risk"])(
    "joins saved evidence by user id for %s users",
    async (segment) => {
      stubDatabase({
        data: [
          {
            user_id: "campaign",
            source: "newsletter",
            referrer_host: null,
            campaign: "description_search_uk_nov2026",
            claimed_at: "2026-10-01T10:01:00Z",
          },
          { user_id: "known", source: "x", referrer_host: "t.co" },
          {
            user_id: "referral",
            source: "unknown",
            referrer_host: "seller-forum.example",
          },
        ],
        error: null,
      });
      const res = response();
      await handler(
        {
          method: "GET",
          headers: { authorization: "Bearer secret" },
          query: { action: "list-users", segment },
        } as any,
        res as any,
      );
      expect(res.statusCode).toBe(200);
      expect(
        res.body.users.find((u: any) => u.id === "campaign"),
      ).toMatchObject({
        acquisition_campaign: "description_search_uk_nov2026",
        acquisition_claimed_at: "2026-10-01T10:01:00Z",
      });
      expect(
        res.body.users.map((u: any) => [
          u.id,
          u.acquisition_source,
          u.acquisition_referrer_host,
        ]),
      ).toEqual([
        ["known", "x", "t.co"],
        ["referral", "unknown", "seller-forum.example"],
        ["campaign", "newsletter", null],
        ["missing", null, null],
      ]);
      expect(attributionQueries[0].in).toHaveBeenCalledWith("user_id", [
        "known",
        "referral",
        "campaign",
        "missing",
      ]);
    },
  );

  it("keeps Users available when attribution cannot be read", async () => {
    stubDatabase({
      data: null,
      error: { code: "PGRST205", message: "attribution unavailable" },
    });
    const res = response();
    await handler(
      {
        method: "GET",
        headers: { authorization: "Bearer secret" },
        query: { action: "list-users" },
      } as any,
      res as any,
    );
    expect(res.statusCode).toBe(200);
    expect(res.body.users).toHaveLength(4);
    expect(res.body.users[0]).toMatchObject({
      acquisition_source: null,
      acquisition_referrer_host: null,
      acquisition_status: "unavailable",
    });
  });

  it("shows a paid guest's checkout email separately from their account email", async () => {
    const guestQuery = stubDatabase({ data: [], error: null }, null, {
      data: [
        {
          device_owner: "known",
          claimed_by: "known",
          checkout_email: "guest@example.test",
        },
        {
          device_owner: "campaign",
          claimed_by: "referral",
          checkout_email: "member@example.test",
        },
        {
          device_owner: "missing",
          claimed_by: "missing",
          checkout_email: "member@example.test",
          billing_interval: "monthly",
        },
      ],
      error: null,
    });
    const res = response();
    await handler(
      {
        method: "GET",
        headers: { authorization: "Bearer secret" },
        query: { action: "list-users" },
      } as any,
      res as any,
    );
    expect(res.statusCode).toBe(200);
    expect(res.setHeader).toHaveBeenCalledWith(
      "Cache-Control",
      "private, no-store",
    );
    expect(guestQuery.in).toHaveBeenCalledWith("device_owner", [
      "known",
      "campaign",
      "missing",
    ]);
    expect(guestQuery.in).toHaveBeenCalledWith("claimed_by", ["referral"]);
    expect(guestQuery.eq).not.toHaveBeenCalledWith("billing_interval", "once");
    expect(guestQuery.not).toHaveBeenCalledWith("claimed_by", "is", null);
    expect(guestQuery.not).toHaveBeenCalledWith("paid_at", "is", null);
    expect(guestQuery.is).toHaveBeenCalledWith("released_at", null);
    expect(res.body.users).toMatchObject([
      {
        id: "known",
        email: null,
        guest_checkout_email: "guest@example.test",
        guest_purchase_status: "device",
        email_can_contact: false,
      },
      {
        id: "referral",
        email: "member@example.test",
        guest_checkout_email: null,
        guest_purchase_status: "linked",
      },
      {
        id: "campaign",
        guest_checkout_email: null,
        guest_purchase_status: "transferred",
      },
      {
        id: "missing",
        guest_checkout_email: "member@example.test",
        guest_purchase_status: "device",
        email_can_contact: false,
      },
    ]);
  });

  it("finds the device by checkout address without linking an unrelated signed-in account", async () => {
    const guestQuery = stubDatabase({ data: [], error: null }, null, {
      data: [
        {
          device_owner: "known",
          claimed_by: "known",
          checkout_email: "member@example.test",
        },
        {
          device_owner: "campaign",
          claimed_by: "outside-page",
          checkout_email: "member@example.test",
        },
      ],
      error: null,
    });
    const res = response();
    await handler(
      {
        method: "GET",
        headers: { authorization: "Bearer secret" },
        query: { action: "list-users", search: "Member@example.test" },
      } as any,
      res as any,
    );
    expect(res.statusCode).toBe(200);
    expect(guestQuery.eq).toHaveBeenCalledWith(
      "checkout_email",
      "member@example.test",
    );
    const index = from.mock.calls.findIndex(([table]) => table === "profiles");
    expect(from.mock.results[index].value.or).toHaveBeenCalledWith(
      'email.ilike."%Member@example.test%",id.in.(known)',
    );
    expect(res.body.users[1]).toMatchObject({
      id: "referral",
      email: "member@example.test",
      guest_purchase_status: null,
      guest_checkout_email: null,
    });
  });

  it("uses the paid seller allowance and keeps older daily caps", async () => {
    const paid = {
      ...users[0],
      subscription_tier: "pro",
      subscription_status: "active",
      api_calls_this_month: 10,
    };
    stubDatabase({ data: [], error: null }, null, undefined, [
      { ...paid, seller_interval: "monthly" },
      { ...paid, id: "annual", seller_interval: "annual" },
      { ...paid, id: "old", seller_interval: null },
      { ...users[1], free_trial_limit: 1, free_lifetime_generations_used: 1 },
    ]);
    const res = response();
    await handler(
      {
        method: "GET",
        headers: { authorization: "Bearer secret" },
        query: { action: "list-users" },
      } as any,
      res as any,
    );
    expect(res.statusCode).toBe(200);
    const index = from.mock.calls.findIndex(([table]) => table === "profiles");
    expect(from.mock.results[index].value.select.mock.calls[0][0]).toContain(
      "seller_interval",
    );
    expect(res.body.users).toMatchObject([
      {
        max_limits: { day: null, month: 250 },
        usage: { day: null, month: 10, month_remaining: 240 },
      },
      { max_limits: { day: null, month: 275 } },
      { max_limits: { day: 25, month: 250 } },
      {
        max_limits: { day: null, month: 1 },
        usage: { month_percent: 100, month_remaining: 0 },
      },
    ]);
  });

  it("keeps Users available when guest checkout details cannot be read", async () => {
    stubDatabase({ data: [], error: null }, null, {
      data: null,
      error: { code: "42501" },
    });
    const res = response();
    await handler(
      {
        method: "GET",
        headers: { authorization: "Bearer secret" },
        query: { action: "list-users" },
      } as any,
      res as any,
    );
    expect(res.statusCode).toBe(200);
    expect(res.body.users).toHaveLength(4);
    expect(
      res.body.users.every(
        (u: any) =>
          u.guest_checkout_email === null && u.guest_purchase_status === null,
      ),
    ).toBe(true);
  });

  it("requires admin authentication before reading channel evidence", async () => {
    const res = response();
    await handler(
      {
        method: "GET",
        headers: { authorization: "Bearer wrong" },
        query: { action: "list-users" },
      } as any,
      res as any,
    );
    expect(res.statusCode).toBe(401);
    expect(from).not.toHaveBeenCalled();
  });
  it("marks observed web-app use separately from the arrival channel without hiding other users", async () => {
    stubDatabase({
      data: [{ user_id: "known", source: "google", referrer_host: null }],
      error: null,
    });
    const res = response();
    await handler(
      {
        method: "GET",
        headers: { authorization: "Bearer secret" },
        query: { action: "list-users" },
      } as any,
      res as any,
    );
    expect(res.statusCode).toBe(200);
    expect(res.body.users).toHaveLength(4);
    expect(res.body.users.find((u: any) => u.id === "known")).toMatchObject({
      acquisition_source: "google",
      web_app_observed: true,
    });
    expect(
      res.body.users.find((u: any) => u.id === "missing").web_app_observed,
    ).toBe(false);
    expect(webQueries).toHaveLength(1);
    expect(webQueries[0].select).toHaveBeenCalledWith("user_id");
    expect(webQueries[0].in).toHaveBeenCalledWith(
      "user_id",
      users.map((user) => user.id),
    );
    expect(webQueries[0].or).toHaveBeenCalledWith(
      "full_request_body->>client.eq.mobile_web,full_request_body->>source.eq.mobile_web",
    );
    expect(webQueries[0].gte).toHaveBeenCalledWith(
      "created_at",
      expect.any(String),
    );
    expect(webQueries[0].limit).toHaveBeenCalledWith(5000);
  });
  it("keeps Users available without invented badges when web activity cannot be read", async () => {
    stubDatabase({ data: [], error: null }, { message: "Unavailable" });
    const res = response();
    await handler(
      {
        method: "GET",
        headers: { authorization: "Bearer secret" },
        query: { action: "list-users" },
      } as any,
      res as any,
    );
    expect(res.statusCode).toBe(200);
    expect(res.body.users).toHaveLength(4);
    expect(
      res.body.users.every((user: any) => user.web_app_observed === false),
    ).toBe(true);
  });
});
