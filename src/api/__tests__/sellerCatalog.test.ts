import { it, expect, vi, afterEach } from "vitest";
import {
  checkedSellerPrice,
  sellerSession,
} from "../../../utils/sellerCheckout";
import {
  getTierConfigForProfile,
  hasUnlimitedDailyLimit,
  identifySellerPrice,
  getTierByStripePriceId,
  getCreditPackConfig,
  PRE_SELLER_TIERS,
} from "../../../utils/tierConfig";
import catalog from "../../data/sellerPlans.json";
import { listingImageInput } from "../../../utils/listingImageInput";
import sharp from "sharp";
afterEach(() => vi.unstubAllEnvs());
for (const interval of ["monthly", "annual", "once"] as const) {
  for (const [tier, credits, cents] of catalog[interval]) {
    it(`maps ${interval} ${tier} to its validated price and promised allowance`, async () => {
      const priceId = "price_new_" + tier + "_" + interval;
      vi.stubEnv(
        interval === "once"
          ? "STRIPE_SELLER_PACK_" + credits + "_PRICE_ID"
          : "STRIPE_SELLER_" +
              String(tier).toUpperCase() +
              "_" +
              interval.toUpperCase() +
              "_PRICE_ID",
        priceId,
      );
      const price = {
        currency: "eur",
        active: true,
        type: interval === "once" ? "one_time" : "recurring",
        unit_amount: cents,
        recurring:
          interval === "once"
            ? null
            : {
                interval: interval === "annual" ? "year" : "month",
                interval_count: 1,
              },
      };
      const stripe: any = { prices: { retrieve: vi.fn(async () => price) } };
      expect(await checkedSellerPrice(stripe, String(tier), interval)).toBe(
        priceId,
      );
      if (interval === "once") {
        expect(getCreditPackConfig(tier)).toMatchObject({
          credits,
          priceEur: Number(cents) / 100,
        });
      } else {
        expect(identifySellerPrice(priceId)).toEqual({ tier, interval });
        expect(getTierByStripePriceId(priceId)?.limits.monthly).toBe(credits);
        const profile = {
          subscription_status: "active",
          subscription_tier: String(tier),
          seller_interval: interval,
        };
        expect(getTierConfigForProfile(profile, "current").limits.monthly).toBe(
          credits,
        );
        expect(hasUnlimitedDailyLimit(profile, "current")).toBe(true);
      }
      price.unit_amount = 1;
      await expect(
        checkedSellerPrice(stripe, String(tier), interval),
      ).rejects.toThrow("catalog");
    });
  }
}
it("keeps historical subscriptions, rates and packs intact", () => {
  const legacyStarter = PRE_SELLER_TIERS.starter.stripe.priceId;
  vi.stubEnv("STRIPE_SELLER_STARTER_ANNUAL_PRICE_ID", legacyStarter);
  expect(identifySellerPrice(legacyStarter)).toBeNull();
  expect(getTierByStripePriceId(legacyStarter)?.limits.monthly).toBe(75);
  for (const [tier, limit, price] of [
    ["starter", 75, 3.99],
    ["pro", 250, 9.99],
    ["business", 600, 19.99],
  ] as const) {
    const existing = getTierConfigForProfile(
      {
        subscription_tier: tier,
        subscription_status: "active",
        seller_interval: null,
      },
      "current",
    );
    expect(existing.limits.monthly).toBe(limit);
    expect(existing.monthlyPrice).toBe(price);
    expect(
      getTierByStripePriceId(PRE_SELLER_TIERS[tier].stripe.priceId),
    ).toEqual(existing);
  }
  expect(getCreditPackConfig("credits_50")?.credits).toBe(50);
});
it("does not accept an old price for a new plan", async () => {
  vi.stubEnv(
    "STRIPE_SELLER_STARTER_MONTHLY_PRICE_ID",
    PRE_SELLER_TIERS.starter.stripe.priceId,
  );
  await expect(
    checkedSellerPrice({} as any, "starter", "monthly"),
  ).rejects.toThrow("duplicate");
});
it("uses a separate Stripe Elements session without hosted-only parameters", async () => {
  vi.stubEnv("STRIPE_SELLER_EXPRESS", "true");
  const rawRequest = vi.fn().mockResolvedValue({ client_secret: "fixture" });
  await sellerSession(
    { rawRequest } as any,
    {
      mode: "subscription",
      customer: "cus_fixture",
      success_url: "https://example.test/ok",
      cancel_url: "https://example.test/cancel",
      line_items: [{ price: "price_fixture", quantity: 1 }],
      metadata: { tier: "starter" },
    },
    true,
  );
  const body = rawRequest.mock.calls[0][2];
  expect(body).toMatchObject({
    ui_mode: "elements",
    allowed_payment_method_types: ["card", "link"],
    customer: "cus_fixture",
    return_url: "https://example.test/ok",
    mode: "subscription",
    metadata: { tier: "starter" },
  });
  expect(body).not.toHaveProperty("payment_method_types");
  expect(body).not.toHaveProperty("success_url");
  expect(body).not.toHaveProperty("cancel_url");
});
it("keeps the aspect ratio and never enlarges inputs or fetches URLs", async () => {
  const b = await sharp({
    create: { width: 1600, height: 800, channels: 3, background: "red" },
  })
    .jpeg()
    .toBuffer();
  const data = await listingImageInput(
    "data:image/jpeg;base64," + b.toString("base64"),
    768,
  );
  expect(
    await sharp(Buffer.from(data.split(",")[1], "base64")).metadata(),
  ).toMatchObject({ width: 768, height: 384 });
  expect(await listingImageInput(data, 1024)).toBe(data);
  expect(await listingImageInput("https://example.invalid/x", 768)).toBe(
    "https://example.invalid/x",
  );
});
