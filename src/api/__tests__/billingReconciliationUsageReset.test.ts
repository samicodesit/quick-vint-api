import { beforeEach, describe, expect, it, vi } from "vitest";

type Handler = (req: any, res: any) => Promise<unknown>;

const subscriptionsListMock = vi.fn();
const invoicesListMock = vi.fn();
const rpcMock = vi.fn();
const profileFilterMock = vi.fn();
let profileStatus = "active";
let profileTier = "starter";
const staleProfile = {
  id: "profile_stale",
  email: "stale@example.test",
  subscription_status: "free",
  subscription_tier: "free",
  stripe_customer_id: "cus_stale",
  stripe_subscription_id: null as string | null,
};
let firstProfile: typeof staleProfile | undefined;
const billingEventInsert = vi.fn(async (_events: { event_type: string }[]) => ({
  data: null,
  error: null,
}));

vi.mock("stripe", () => {
  function StripeMock(this: any) {
    this.subscriptions = { list: subscriptionsListMock };
    this.invoices = { list: invoicesListMock };
  }

  return { default: StripeMock };
});

vi.mock("../../../utils/supabaseClient", () => ({
  supabase: {
    from: vi.fn((table: string) => {
      if (table === "profiles") {
        const query = {
          select: vi.fn(() => query),
          or: profileFilterMock.mockImplementation(() => query),
          limit: vi.fn(async () => ({
            data: [
              ...(firstProfile ? [firstProfile] : []),
              {
                id: "profile_123",
                email: "seller@example.com",
                subscription_status: profileStatus,
                subscription_tier: profileTier,
                stripe_customer_id: "cus_123",
                stripe_subscription_id: "sub_current",
              },
            ],
            error: null,
          })),
        };
        return query;
      }

      return {
        insert: billingEventInsert,
      };
    }),
    rpc: rpcMock,
  },
}));

function createResponse() {
  const res = {
    statusCode: 200,
    body: undefined as any,
    status: vi.fn((code: number) => {
      res.statusCode = code;
      return res;
    }),
    json: vi.fn((body: unknown) => {
      res.body = body;
      return res;
    }),
  };
  return res;
}

describe("billing reconciliation usage reset", () => {
  beforeEach(() => {
    process.env.STRIPE_SECRET_KEY = "sk_test";
    process.env.CRON_SECRET = "cron_test";
    profileStatus = "active";
    profileTier = "starter";
    firstProfile = undefined;
    vi.clearAllMocks();
    subscriptionsListMock.mockResolvedValue({
      data: [
        {
          id: "sub_current",
          status: "active",
          cancel_at_period_end: false,
        },
      ],
    });
    invoicesListMock.mockResolvedValue({
      data: [
        {
          id: "in_latest_paid",
          status: "paid",
          amount_remaining: 0,
          currency: "eur",
          parent: {
            subscription_details: { subscription: "sub_current" },
          },
          lines: {
            data: [
              {
                parent: {
                  subscription_item_details: { proration: false },
                },
                period: { start: 1785542400, end: 1788220800 },
              },
            ],
          },
        },
      ],
    });
    rpcMock.mockResolvedValue({
      data: { reset: true, reason: "new_paid_period" },
      error: null,
    });
  });

  it("heals a missed paid-period webhook through the same atomic RPC", async () => {
    const module = await import("../../../api/cron/billing-reconciliation.js");
    const handler = module.default as unknown as Handler;
    const res = createResponse();

    await handler(
      { headers: { authorization: "Bearer cron_test" } },
      res as any,
    );

    expect(res.statusCode).toBe(200);
    expect(rpcMock).toHaveBeenCalledWith(
      "reset_monthly_usage_for_paid_invoice",
      {
        p_user_id: "profile_123",
        p_stripe_subscription_id: "sub_current",
        p_stripe_invoice_id: "in_latest_paid",
        p_period_end: "2026-09-01T00:00:00.000Z",
      },
    );
    expect(res.body).toMatchObject({
      ok: true,
      checked: 1,
      usageResets: 1,
      usageResetErrors: 0,
    });
    expect(profileFilterMock).toHaveBeenCalledWith(
      "stripe_customer_id.not.is.null,subscription_tier.neq.free,subscription_status.in.(active,trialing,past_due,unpaid,canceling)",
    );
  });

  it("records a stale free customer and still repairs the following paid account", async () => {
    firstProfile = staleProfile;
    subscriptionsListMock.mockRejectedValueOnce(
      Object.assign(new Error("No such customer"), {
        code: "resource_missing",
        param: "customer",
      }),
    );
    const { default: handler } =
      await import("../../../api/cron/billing-reconciliation.js");
    const res = createResponse();

    await (handler as unknown as Handler)(
      { headers: { authorization: "Bearer cron_test" } },
      res,
    );

    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({
      checked: 2,
      mismatches: expect.any(Number),
      usageResets: 1,
      stripeLookupErrors: 0,
      mismatchDetails: expect.arrayContaining([
        expect.objectContaining({
          user_id: "profile_stale",
          reasons: ["stripe_customer_not_found"],
        }),
      ]),
    });
    expect(billingEventInsert).toHaveBeenCalledWith([
      expect.objectContaining({
        user_id: "profile_stale",
        event_type: "billing.reconciliation_mismatch",
      }),
    ]);
    expect(rpcMock).toHaveBeenCalledTimes(1);
    expect(rpcMock).toHaveBeenCalledWith(
      "reset_monthly_usage_for_paid_invoice",
      expect.objectContaining({ p_user_id: "profile_123" }),
    );
  });

  it.each([
    [
      "missing customer on a paid profile",
      "resource_missing",
      "customer",
      true,
    ],
    ["missing unrelated Stripe resource", "resource_missing", "price", false],
    ["Stripe connection error", undefined, undefined, false],
  ])(
    "reports %s while continuing with other profiles",
    async (_name, code, param, paid) => {
      firstProfile = paid
        ? {
            ...staleProfile,
            subscription_tier: "starter",
            subscription_status: "active",
            stripe_subscription_id: "sub_missing",
          }
        : staleProfile;
      invoicesListMock.mockRejectedValueOnce(
        Object.assign(new Error("Stripe lookup failed"), { code, param }),
      );
      const { default: handler } =
        await import("../../../api/cron/billing-reconciliation.js");
      const res = createResponse();

      await (handler as unknown as Handler)(
        { headers: { authorization: "Bearer cron_test" } },
        res,
      );

      expect(res.statusCode).toBe(500);
      expect(res.body).toMatchObject({
        ok: false,
        checked: 2,
        usageResets: 1,
        stripeLookupErrors: 1,
      });
      expect(rpcMock).toHaveBeenCalledTimes(1);
      expect(rpcMock).toHaveBeenCalledWith(
        "reset_monthly_usage_for_paid_invoice",
        expect.objectContaining({ p_user_id: "profile_123" }),
      );
    },
  );

  it("does not replay an older paid invoice while the current renewal is past due", async () => {
    profileStatus = "past_due";
    subscriptionsListMock.mockResolvedValue({
      data: [
        {
          id: "sub_current",
          status: "past_due",
          cancel_at_period_end: false,
        },
      ],
    });
    const module = await import("../../../api/cron/billing-reconciliation.js");
    const handler = module.default as unknown as Handler;
    const res = createResponse();

    await handler(
      { headers: { authorization: "Bearer cron_test" } },
      res as any,
    );

    expect(res.statusCode).toBe(200);
    expect(rpcMock).not.toHaveBeenCalled();
    expect(res.body).toMatchObject({
      ok: true,
      usageResets: 0,
      usageResetErrors: 0,
    });
  });

  it("repairs a recovered past-due profile when Stripe is active", async () => {
    profileStatus = "past_due";
    const module = await import("../../../api/cron/billing-reconciliation.js");
    const handler = module.default as unknown as Handler;
    const res = createResponse();

    await handler(
      { headers: { authorization: "Bearer cron_test" } },
      res as any,
    );

    expect(rpcMock).toHaveBeenCalledWith(
      "reset_monthly_usage_for_paid_invoice",
      expect.objectContaining({ p_stripe_subscription_id: "sub_current" }),
    );
  });

  it("skips newer paid invoices for a replaced subscription", async () => {
    invoicesListMock.mockResolvedValue({
      data: [
        {
          id: "in_old_subscription",
          status: "paid",
          parent: {
            subscription_details: { subscription: "sub_old" },
          },
          lines: {
            data: [
              {
                parent: {
                  subscription_item_details: { proration: false },
                },
                period: { start: 1788220800, end: 1790812800 },
              },
            ],
          },
        },
        {
          id: "in_current_subscription",
          status: "paid",
          parent: {
            subscription_details: { subscription: "sub_current" },
          },
          lines: {
            data: [
              {
                parent: {
                  subscription_item_details: { proration: false },
                },
                period: { start: 1785542400, end: 1788220800 },
              },
            ],
          },
        },
      ],
    });
    const module = await import("../../../api/cron/billing-reconciliation.js");
    const handler = module.default as unknown as Handler;
    const res = createResponse();

    await handler(
      { headers: { authorization: "Bearer cron_test" } },
      res as any,
    );

    expect(rpcMock).toHaveBeenCalledWith(
      "reset_monthly_usage_for_paid_invoice",
      expect.objectContaining({
        p_stripe_subscription_id: "sub_current",
        p_stripe_invoice_id: "in_current_subscription",
      }),
    );
  });

  it("returns 500 when a usage repair fails so the failure stays visible", async () => {
    rpcMock.mockResolvedValue({
      data: null,
      error: { message: "database unavailable" },
    });
    const module = await import("../../../api/cron/billing-reconciliation.js");
    const handler = module.default as unknown as Handler;
    const res = createResponse();

    await handler(
      { headers: { authorization: "Bearer cron_test" } },
      res as any,
    );

    expect(res.statusCode).toBe(500);
    expect(res.body).toMatchObject({
      ok: false,
      usageResetErrors: 1,
    });
  });

  it.each([
    { case: "Stripe confirms collection is off", paused: true },
    { case: "automatic collection is on", autoAdvance: true, paused: false },
    { case: "a retry is scheduled", retry: 1796112000, paused: false },
    {
      case: "collection status is missing",
      autoAdvance: undefined,
      paused: false,
    },
    { case: "retry status is missing", retry: undefined, paused: false },
    {
      case: "subscription is unpaid rather than canceled",
      status: "unpaid",
      paused: false,
    },
    { case: "subscription is unknown", status: null, paused: false },
    { case: "invoice list is incomplete", moreInvoices: true, paused: false },
    {
      case: "subscription list is incomplete",
      moreSubscriptions: true,
      paused: false,
    },
    {
      case: "another bill may still be collected",
      stillCollecting: true,
      paused: true,
    },
  ])("reports an open invoice when $case", async (testCase) => {
    const {
      status,
      autoAdvance,
      retry,
      moreInvoices,
      moreSubscriptions,
      stillCollecting,
    } = {
      status: "canceled",
      autoAdvance: false,
      retry: null,
      moreInvoices: false,
      moreSubscriptions: false,
      stillCollecting: false,
      ...testCase,
    };
    profileStatus = "canceled";
    profileTier = "free";
    subscriptionsListMock.mockResolvedValue({
      has_more: moreSubscriptions,
      data: status ? [{ id: "sub_current", status }] : [],
    });
    const invoice = {
      id: "in_open",
      status: "open",
      amount_remaining: 399,
      currency: "eur",
      auto_advance: autoAdvance,
      next_payment_attempt: retry,
      parent: { subscription_details: { subscription: "sub_current" } },
    };
    invoicesListMock.mockResolvedValue({
      has_more: moreInvoices,
      data: stillCollecting
        ? [invoice, { ...invoice, id: "in_collecting", auto_advance: true }]
        : [invoice],
    });

    const { default: handler } =
      await import("../../../api/cron/billing-reconciliation.js");
    const res = createResponse();
    await (handler as unknown as Handler)(
      { headers: { authorization: "Bearer cron_test" } },
      res,
    );

    const alert = !testCase.paused || stillCollecting;
    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({
      pausedOpenInvoices: testCase.paused ? 1 : 0,
      mismatches: alert ? 1 : 0,
    });
    expect(
      billingEventInsert.mock.calls.map(([events]) => events[0].event_type),
    ).toEqual([
      ...(testCase.paused
        ? ["billing.reconciliation_paused_open_invoices"]
        : []),
      ...(alert ? ["billing.reconciliation_mismatch"] : []),
    ]);
    expect(rpcMock).not.toHaveBeenCalled();
  });
});
