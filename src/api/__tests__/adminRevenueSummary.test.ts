import { describe, expect, it, vi } from "vitest";
import handler, {
  buildStripeRevenueSummaryFromSubscriptions,
} from "../../../api/admin/index";

const { from } = vi.hoisted(() => {
  process.env.STRIPE_SECRET_KEY = "";
  return { from: vi.fn() };
});
vi.mock("../../../utils/supabaseClient", () => ({
  supabase: { from },
}));

vi.mock("resend", () => ({
  Resend: vi.fn(
    class {
      emails = { send: vi.fn() };
    },
  ),
}));

describe("admin revenue summary", () => {
  it("loads only monthly AI costs and subscription totals without fetching user lists", async () => {
    process.env.ADMIN_SECRET = "secret";
    const day = new Date().toISOString().slice(0, 8) + "01";
    const columns: string[] = [];
    from.mockImplementation(() => {
      let draft = false;
      const query = {
        select(fields: string) {
          columns.push(fields);
          return query;
        },
        eq(_: string, value: string) {
          draft = value === "/api/generate";
          return query;
        },
        in() {
          return query;
        },
        gte() {
          return query;
        },
        order() {
          return query;
        },
        range() {
          return {
            data: draft
              ? [
                  {
                    created_at: day + "T01:00:00Z",
                    openai_model: "gpt-5.4-mini",
                    openai_prompt_tokens: 1000,
                    openai_completion_tokens: 100,
                  },
                ]
              : [],
          };
        },
      };
      return query;
    });
    const res = { status: vi.fn().mockReturnThis(), json: vi.fn() };
    await handler(
      {
        method: "GET",
        query: { action: "usage-stats", today_start: day, today_end: day },
        headers: { authorization: "Bearer secret" },
      } as any,
      res as any,
    );
    expect(res.status).toHaveBeenCalledWith(200);
    expect(from.mock.calls.map(([table]) => table)).toEqual([
      "api_logs",
      "listing_photo_attempts",
      "user_model_attempts",
      "api_logs",
      "profiles",
    ]);
    expect(columns.join(" ")).not.toMatch(/user_id|email/);
    const body = res.json.mock.calls[0][0];
    expect(Object.keys(body).sort()).toEqual([
      "draftCostUncertainty",
      "nonDraftAiCostSummary",
      "openaiCostSummary",
      "revenueSummary",
    ]);
    const costs = body.openaiCostSummary;
    expect(costs.totalCostUsd).toBeGreaterThan(0);
    expect(costs.daily[0]).toEqual({ date: day, cost_usd: costs.totalCostUsd });
    expect(costs.modelBreakdown[0].cost_usd).toBe(costs.totalCostUsd);
    expect(costs.topUsers).toBeUndefined();
  });

  it("uses actual Stripe subscription item prices for MRR", () => {
    process.env.STRIPE_CUSTOM_BUSINESS_PRICE_IDS =
      "price_custom_business_34_99";

    const profileEstimate = {
      estimatedMrrEur: 355.56,
      activePaidUsers: 44,
      currency: "EUR",
      source: "profile_plan_list_price",
      byTier: [],
    };

    const summary = buildStripeRevenueSummaryFromSubscriptions(
      [
        {
          id: "sub_monthly_custom",
          status: "active",
          items: {
            data: [
              {
                quantity: 1,
                price: {
                  id: "price_custom_business_34_99",
                  currency: "eur",
                  unit_amount: 3499,
                  recurring: { interval: "month", interval_count: 1 },
                },
              },
            ],
          },
        },
        {
          id: "sub_annual",
          status: "active",
          items: {
            data: [
              {
                quantity: 1,
                price: {
                  id: "price_annual_pro",
                  currency: "eur",
                  unit_amount: 11988,
                  recurring: { interval: "year", interval_count: 1 },
                },
              },
            ],
          },
        },
      ],
      profileEstimate,
    );

    expect(summary.source).toBe("stripe_subscription_items");
    expect(summary.estimatedMrrEur).toBeCloseTo(44.98, 2);
    expect(summary.activePaidUsers).toBe(2);
    expect(summary.profileEstimateMrrEur).toBe(355.56);
    expect(summary.byTier).toEqual([
      { tier: "business", count: 1, monthlyRevenueEur: 34.99 },
      { tier: "unknown", count: 1, monthlyRevenueEur: 9.99 },
    ]);
  });
});
