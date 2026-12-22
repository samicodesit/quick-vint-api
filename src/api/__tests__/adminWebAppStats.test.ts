import { beforeEach, describe, expect, it, vi } from "vitest";
const { from } = vi.hoisted(() => ({ from: vi.fn() }));
vi.mock("../../../utils/supabaseClient", () => ({ supabase: { from } }));
vi.mock("resend", () => ({
  Resend: vi.fn(function () {
    return {};
  }),
}));
import handler from "../../../api/admin/index";
const now = new Date("2026-10-12T12:00:00Z");
const event = (
  id: string,
  name: string,
  user: string | null,
  day: string,
  context: any = {},
) => ({
  id,
  endpoint: `/event/${name}`,
  user_id: user,
  created_at: `${day}T10:00:00Z`,
  response_status: 204,
  full_request_body: {
    event: name,
    source: "mobile_web",
    transportEventId: id,
    context,
  },
});
function query(data: any[], error: any = null) {
  const q: any = {};
  for (const method of ["select", "gte", "lte", "order", "or", "in", "eq"])
    q[method] = vi.fn(() => q);
  q.range = vi.fn((start, end) => {
    q.start = start;
    q.end = end;
    return q;
  });
  q.then = (resolve: any, reject: any) =>
    Promise.resolve({
      data: data.slice(q.start || 0, (q.end ?? data.length) + 1),
      error,
    }).then(resolve, reject);
  return q;
}
const res = () => {
  const r: any = {
    statusCode: 200,
    status: vi.fn((s) => {
      r.statusCode = s;
      return r;
    }),
    json: vi.fn((b) => {
      r.body = b;
      return r;
    }),
  };
  return r;
};
async function request(auth = "Bearer secret", days = "7", scope = "") {
  const r = res();
  await handler(
    {
      method: "GET",
      headers: { authorization: auth },
      query: { action: "web-app-stats", days, scope },
    } as any,
    r,
  );
  return r;
}
describe("web app admin endpoint", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(now);
    process.env.ADMIN_SECRET = "secret";
  });
  it("requires admin auth before querying", async () => {
    expect((await request("Bearer wrong")).statusCode).toBe(401);
    expect(from).not.toHaveBeenCalled();
  });
  it("keeps activity independent of historical homepage experiments and Stripe", async () => {
    vi.setSystemTime(new Date("2026-12-22T13:00:00Z"));
    const logs = query([
      {
        id: "a",
        source: "mobile_web",
        event: "web_app_view",
        context: { webSessionId: "s" },
        created_at: "2026-12-21T12:00:00Z",
      },
    ]);
    from.mockReturnValueOnce(logs);
    const result = await request("Bearer secret", "7", "activity");
    expect(result.body.totals.visits).toBe(1);
    expect(result.body.homepageExperiment).toBeUndefined();
    expect(logs.gte).toHaveBeenCalledWith(
      "created_at",
      "2026-12-16T00:00:00.000Z",
    );
    expect(logs.or.mock.calls[0][0]).not.toMatch(
      /extension|hero_exposure|stripe_webhook/,
    );
    expect(from).toHaveBeenCalledTimes(1);
  });
  it("reports the observed homepage cohort through the authenticated endpoint", async () => {
    const exposure = {
      ...event("ex", "home_hero_exposure", null, "2026-10-12", {
        analyticsClientId: "c1",
        heroExperiment: "mobile-entry-v1",
        heroVariant: "b",
      }),
      full_request_body: {
        source: "website",
        event: "home_hero_exposure",
        context: {
          analyticsClientId: "c1",
          heroExperiment: "mobile-entry-v1",
          heroVariant: "b",
        },
      },
    };
    const logs = [
      exposure,
      {
        id: "gen",
        endpoint: "/api/generate",
        user_id: "user",
        response_status: 200,
        created_at: "2026-10-12T11:00:00Z",
        full_request_body: {
          client: "mobile_web",
          analyticsClientId: "c1",
          requestId: "r1",
        },
      },
    ];
    const logQuery = query(logs);
    from.mockImplementation((table) =>
      table === "api_logs" ? logQuery : query([]),
    );
    const r = await request();
    expect(r.statusCode).toBe(200);
    expect(r.body.homepageExperiment.arms[1]).toMatchObject({
      exposed: 1,
      generated: 1,
      mature: 0,
      conversionRate: null,
    });
    expect(logQuery.or.mock.calls[0][0]).toContain(
      "heroExperiment.eq.mobile-entry-v1",
    );
  });
  it("separates sessions, new signups, retries, copies and returning generators", async () => {
    const logs = [
      event("v1", "web_app_view", null, "2026-10-10", {
        webSessionId: "s1",
        analyticsClientId: "c1",
        source: "home_hero",
      }),
      event("v2", "web_app_view", null, "2026-10-10", {
        webSessionId: "s1",
        analyticsClientId: "c1",
      }),
      {
        ...event("a1", "auth_complete", "new", "2026-10-10", {
          analyticsClientId: "c1",
        }),
        created_at: "2026-10-10T10:10:00Z",
      },
      event("a2", "session_restored", "old", "2026-10-10", {
        analyticsClientId: "c2",
      }),
      event("copy1", "copy", "new", "2026-10-10", { field: "title" }),
      event("checkout1", "checkout_start", "new", "2026-10-10", {
        tier: "starter",
      }),
      event("portal-legacy", "checkout_start", "new", "2026-10-10", {
        target: "manage",
      }),
      event("portal-new", "billing_portal_start", "new", "2026-10-10", {
        target: "manage",
      }),
      event("copy1", "copy", "new", "2026-10-10", { field: "title" }),
      {
        id: "g1",
        user_id: "new",
        endpoint: "/api/generate",
        created_at: "2026-10-10T11:00:00Z",
        response_status: 200,
        full_request_body: { client: "mobile_web", requestId: "r1" },
      },
      {
        id: "g2",
        user_id: "new",
        endpoint: "/api/generate",
        created_at: "2026-10-11T11:00:00Z",
        response_status: 200,
        full_request_body: { client: "mobile_web", requestId: "r2" },
      },
      {
        id: "retry",
        user_id: "new",
        endpoint: "/api/generate",
        created_at: "2026-10-11T11:01:00Z",
        response_status: 200,
        full_request_body: { client: "mobile_web", requestId: "r2" },
      },
      {
        id: "ext",
        user_id: "old",
        endpoint: "/api/generate",
        created_at: "2026-10-11T11:00:00Z",
        response_status: 200,
        full_request_body: {},
      },
      event("internal", "auth_complete", "internal", "2026-10-10"),
      event("false", "generation_success", "old", "2026-10-10"),
    ];
    from.mockImplementation((table) =>
      query(
        table === "api_logs"
          ? logs
          : [
              {
                id: "new",
                created_at: "2026-10-10T10:05:00Z",
                subscription_status: "active",
                subscription_tier: "starter",
              },
              {
                id: "old",
                created_at: "2026-01-01T00:00:00Z",
                subscription_status: "free",
                subscription_tier: "free",
              },
              { id: "internal", email: "samicodesit@gmail.com" },
            ],
      ),
    );
    const response = await request();
    expect(response.statusCode).toBe(200);
    expect(response.body.available).toBe(true);
    expect(response.body.totals).toMatchObject({
      visits: 1,
      signedInUsers: 2,
      newSignups: 1,
      activatedUsers: 1,
      generations: 2,
      copies: 1,
      returningGenerators: 1,
      currentPaidUsers: 1,
      checkoutStarts: 1,
    });
    expect(
      response.body.daily.reduce((n: number, d: any) => n + d.generations, 0),
    ).toBe(2);
  });
  it("reports unavailable rather than fabricated zeroes on database failure", async () => {
    from.mockImplementation(() => query([], { message: "unavailable" }));
    const r = await request();
    expect(r.statusCode).toBe(503);
    expect(r.body.available).toBe(false);
    expect(r.body.totals).toBeUndefined();
  });
  it("counts committed results recovered after response loss once on the operation day", async () => {
    const logs = [
      {
        id: "pending",
        user_id: "user",
        endpoint: "/api/generate",
        created_at: "2026-10-10T11:00:00.000Z",
        response_status: 503,
        full_request_body: {
          client: "mobile_web",
          requestId: "r",
          generationCommitted: true,
          generationStartedAt: "2026-10-10T10:59:00.000Z",
        },
      },
      {
        id: "recovered",
        user_id: "user",
        endpoint: "/api/generation-result",
        created_at: "2026-10-11T11:00:00.000Z",
        response_status: 200,
        full_request_body: {
          client: "mobile_web",
          requestId: "r",
          generationCommitted: true,
          generationStartedAt: "2026-10-10T10:59:00.000Z",
        },
      },
    ];
    from.mockImplementation((table) => query(table === "api_logs" ? logs : []));
    const r = await request();
    expect(r.body.totals).toMatchObject({
      generations: 1,
      activatedUsers: 1,
      returningGenerators: 0,
      failedGenerations: 0,
    });
    expect(
      r.body.daily.find((d: any) => d.date === "2026-10-10").generations,
    ).toBe(1);
    expect(
      r.body.daily.find((d: any) => d.date === "2026-10-11").generations,
    ).toBe(0);
  });
  it("places delayed browser events on their occurrence day rather than receipt day", async () => {
    const copy = event("delayed", "copy", "user", "2026-10-12", {
      field: "title",
    });
    const delayed = {
      ...copy,
      full_request_body: {
        ...copy.full_request_body,
        occurredAt: "2026-10-10T11:00:00.000Z",
      },
    };
    from.mockImplementation((table) =>
      query(table === "api_logs" ? [delayed] : []),
    );
    const r = await request();
    expect(r.body.daily.find((d: any) => d.date === "2026-10-10").copies).toBe(
      1,
    );
    expect(r.body.daily.find((d: any) => d.date === "2026-10-12").copies).toBe(
      0,
    );
  });
});

it("reads first paid and repeat seller outcomes from projected activity and signed billing evidence", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-17T12:00:00Z"));
  vi.stubEnv("ADMIN_SECRET", "secret");
  vi.stubEnv("PUBLIC_HOME_REDESIGN_TEST", "1");
  try {
    const exposure = {
      id: "ex",
      endpoint: "/event/home_hero_exposure",
      created_at: "2026-12-09T08:00:00Z",
      response_status: 204,
      source: "website",
      context: {
        analyticsClientId: "client",
        heroExperiment: "landing-redesign-v1",
        heroVariant: "b",
      },
    };
    const generated = {
      id: "draft",
      endpoint: "/api/generate",
      created_at: "2026-12-09T14:00:00Z",
      user_id: "seller",
      client: "extension",
      generationCommitted: true,
      requestId: "r1",
      analyticsClientId: "client",
      response_status: 200,
    };
    const activity = query([
      exposure,
      generated,
      {
        ...generated,
        id: "draft2",
        requestId: "r2",
        created_at: "2026-12-11T14:00:00Z",
      },
    ]);
    const payment = query([
      {
        stripe_customer_id: "cus_seller",
        stripe_event_created_at: "2026-12-10T14:00:00Z",
        event_type: "checkout.session.completed",
        live: true,
        payment_status: "paid",
        amount_total: 599,
        purchase_type: "credit_pack",
      },
    ]);
    from.mockImplementation((table: string) => {
      if (table === "api_logs") return activity;
      if (table === "billing_events") return payment;
      if (table === "profiles")
        return query([
          {
            id: "seller",
            created_at: "2026-12-09T09:00:00Z",
            stripe_customer_id: "cus_seller",
          },
        ]);
      throw new Error(table);
    });
    const result = await request();
    expect(result.statusCode).toBe(200);
    expect(result.body.homepageExperiment.arms[1]).toMatchObject({
      firstChromeDrafts: 1,
      firstPackPayments: 1,
      firstSubscriptionPayments: 0,
      paidReturningSellers: 1,
    });
    expect(activity.select.mock.calls[0][0]).not.toMatch(
      /(?:^|,)full_request_body(?:,|$)/,
    );
    expect(payment.in).toHaveBeenCalledWith("stripe_customer_id", [
      "cus_seller",
    ]);
  } finally {
    vi.unstubAllEnvs();
    vi.useRealTimers();
  }
});

it("credits completed first web drafts to the same browser's last app click before signup", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-17T12:00:00Z"));
  vi.stubEnv("ADMIN_SECRET", "secret");
  vi.stubEnv("PUBLIC_HOME_REDESIGN_TEST", "1");
  try {
    const english = "/blog/why-are-my-vinted-items-not-selling";
    const french = "/fr/blog/pourquoi-mes-articles-vinted-ne-se-vendent-pas";
    const dutch = "/nl/blog/waarom-verkopen-mijn-vinted-items-niet";
    const click = (browser: string, page: string, time: string) => ({
      id: browser + page + time,
      endpoint: "/event/web_app_click",
      created_at: time,
      occurredAt: time,
      response_status: 204,
      event: "web_app_click",
      source: "website",
      page,
      context: { analyticsClientId: browser },
    });
    const generate = (user: string, browser: string, time: string) => ({
      id: user + time,
      user_id: user,
      endpoint: "/api/generate",
      response_status: 200,
      created_at: time,
      generationStartedAt: time,
      generationCommitted: true,
      client: "mobile_web",
      requestId: user + time,
      analyticsClientId: browser,
    });
    const activity = query([
      click("browser-a", french, "2026-12-12T08:00:00Z"),
      click("browser-a", english + "/", "2026-12-12T09:00:00Z"),
      click("browser-a", english, "2026-12-12T09:05:00Z"),
      click("browser-a", french, "2026-12-12T11:00:00Z"),
      generate("new", "browser-a", "2026-12-12T12:00:00Z"),
      generate("new", "browser-a", "2026-12-13T12:00:00Z"),
      click("browser-b", french, "2026-12-12T09:00:00Z"),
      click("browser-b", "/", "2026-12-12T09:30:00Z"),
      generate("homepage", "browser-b", "2026-12-12T12:00:00Z"),
      click("browser-c", french, "2026-12-12T09:00:00Z"),
      generate("existing", "browser-c", "2026-12-12T12:00:00Z"),
      click("browser-d", french, "2026-12-12T09:00:00Z"),
      generate("other-device", "different-browser", "2026-12-12T12:00:00Z"),
      click("browser-e", french, "2026-12-12T09:00:00Z"),
      {
        ...generate("extension-first", "other-browser", "2026-12-12T11:00:00Z"),
        client: "extension",
      },
      generate("extension-first", "browser-e", "2026-12-12T12:00:00Z"),
      click("browser-f", french, "2026-12-12T09:00:00Z"),
      {
        ...generate("uncommitted", "browser-f", "2026-12-12T12:00:00Z"),
        generationCommitted: false,
      },
      click("browser-g", french, "2026-12-08T09:00:00Z"),
      generate("late", "browser-g", "2026-12-17T11:00:00Z"),
      {
        ...click("browser-nl", "", "2026-12-12T09:00:00Z"),
        page: null,
        context: {
          analyticsClientId: "browser-nl",
          source: "blog_items_not_selling_nl",
        },
      },
      generate("retained", "browser-nl", "2026-12-12T12:00:00Z"),
      {
        ...click("browser-shared", "", "2026-12-12T09:00:00Z"),
        page: null,
        context: {
          analyticsClientId: "browser-shared",
          source: "blog_end_en",
        },
      },
      generate("shared", "browser-shared", "2026-12-12T12:00:00Z"),
    ]);
    from.mockImplementation((table: string) => {
      if (table === "api_logs") return activity;
      if (table === "profiles")
        return query(
          [
            "new",
            "homepage",
            "existing",
            "other-device",
            "extension-first",
            "uncommitted",
            "late",
            "retained",
            "shared",
          ].map((id) => ({
            id,
            created_at:
              id === "existing"
                ? "2026-10-12T10:00:00Z"
                : id === "late"
                  ? "2026-12-08T10:00:00Z"
                  : "2026-12-12T10:00:00Z",
          })),
        );
      throw new Error(table);
    });

    const result = await request("Bearer secret", "30");

    expect(result.statusCode).toBe(200);
    expect(activity.select.mock.calls[0][0]).toContain(
      "page:full_request_body->page",
    );
    expect(result.body.blogDrafts).toEqual([
      { path: english, clickedBrowsers: 1, firstDrafts: 1 },
      { path: dutch, clickedBrowsers: 1, firstDrafts: 1 },
      { path: french, clickedBrowsers: 7, firstDrafts: 0 },
    ]);
    expect(result.body.homepageExperiment.arms[0].firstWebDrafts).toBe(0);
    expect(result.body.homepageExperiment.arms[1].firstWebDrafts).toBe(0);
  } finally {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  }
});
