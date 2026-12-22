import { beforeEach, expect, it, vi } from "vitest";
import handler from "../../../api/user/batch-capacity";

const db = vi.hoisted(() => ({
  profile: {} as Record<string, unknown>,
  brake: false,
  ownsPurchase: false,
}));

vi.mock("../../../utils/guestCheckout", () => ({
  localGuestCheckoutEnabled: () => true,
}));

// Keep the real rate limiter, subscription rules and credit projection.
vi.mock("../../../utils/supabaseClient", () => ({
  supabase: {
    auth: {
      getUser: async (token: string) => ({
        data: { user: { id: "seller", is_anonymous: token === "device" } },
        error: null,
      }),
    },
    from(table: string) {
      if (table === "guest_checkouts") {
        return {
          select() {
            return this;
          },
          eq() {
            return this;
          },
          not() {
            return this;
          },
          is() {
            return this;
          },
          maybeSingle: async () => ({
            data: db.ownsPurchase ? { device_owner: "seller" } : null,
          }),
        };
      }
      const data =
        table === "profiles"
          ? db.profile
          : table === "system_settings"
            ? { value: String(db.brake) }
            : {};
      return {
        select() {
          return this;
        },
        eq() {
          return this;
        },
        single: async () => ({ data }),
      };
    },
    rpc: async () => ({ data: 0 }),
  },
}));

beforeEach(() => {
  db.profile = { subscription_status: "free", subscription_tier: "free" };
  db.brake = false;
  db.ownsPurchase = false;
});

async function capacity(profile = {}, auth = "Bearer test") {
  Object.assign(db.profile, profile);
  const res: any = {
    setHeader: vi.fn(),
    getHeader: vi.fn(),
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(body: unknown) {
      this.body = body;
      return this;
    },
  };
  await handler(
    {
      method: "GET",
      headers: {
        authorization: auth,
        "x-autolister-extension-version": "1.4.59",
      },
    } as any,
    res,
  );
  const denied = !auth || (auth === "Bearer device" && !db.ownsPurchase);
  expect(res.statusCode).toBe(denied ? 401 : 200);
  return res.body;
}

it("requires authentication before revealing capacity", async () => {
  expect(await capacity({}, "")).not.toHaveProperty("requiresPaidBatch");
});

it("keeps the free single listing available and gates batch before and after use", async () => {
  expect(await capacity()).toMatchObject({
    requiresPaidBatch: true,
    allowed: true,
    available: 1,
  });
  expect(await capacity({ free_lifetime_generations_used: 1 })).toMatchObject({
    requiresPaidBatch: true,
    allowed: false,
    available: 0,
    reason: "free_lifetime_limit",
  });
});

it("preserves the regular batch flow through the last of five existing trial listings", async () => {
  for (const [used, available] of [
    [0, 5],
    [1, 4],
    [2, 3],
    [4, 1],
    [5, 0],
  ]) {
    expect(
      await capacity({
        free_trial_limit: 5,
        free_lifetime_generations_used: used,
      }),
    ).toMatchObject({
      requiresPaidBatch: false,
      allowed: available > 0,
      available,
      limits: { freeLifetime: 5 },
    });
  }
});

it("retains paid pack access after a subscription ends until the last credit is spent", async () => {
  const former = {
    subscription_status: "canceled",
    subscription_tier: "pro",
    free_lifetime_generations_used: 1,
  };
  expect(await capacity({ ...former, pack_credits: 1 })).toMatchObject({
    requiresPaidBatch: false,
    tier: "free",
    available: 1,
  });
  expect(await capacity({ ...former, pack_credits: 0 })).toMatchObject({
    requiresPaidBatch: true,
    tier: "free",
    available: 0,
  });
});

it.each([
  ["active", "starter", false],
  ["trialing", "pro", false],
  ["canceling", "business", true],
  ["active", "unlimited_annual", true],
] as const)(
  "retains %s %s access even at its monthly limit",
  async (subscription_status, subscription_tier, is_legacy_plan) => {
    const profile = { subscription_status, subscription_tier, is_legacy_plan };
    expect(await capacity(profile)).toMatchObject({
      requiresPaidBatch: false,
      allowed: true,
    });
    expect(
      await capacity({ ...profile, api_calls_this_month: 10000 }),
    ).toMatchObject({
      requiresPaidBatch: false,
      allowed: false,
      reason: "monthly_limit",
    });
  },
);

it("preserves pause, payment recovery and service errors instead of showing an upgrade", async () => {
  expect(await capacity({ account_status: "paused" })).toMatchObject({
    requiresPaidBatch: false,
    allowed: false,
    reason: "account_paused",
  });
  expect(
    await capacity({ account_status: "active", subscription_status: "unpaid" }),
  ).toMatchObject({
    requiresPaidBatch: false,
    allowed: false,
    reason: "payment_required",
  });
  db.brake = true;
  expect(await capacity({ subscription_status: "free" })).toMatchObject({
    requiresPaidBatch: false,
    allowed: false,
    reason: "service_unavailable",
  });
});

it("allows the paying browser to resume only while it owns the purchase", async () => {
  const guest = {
    free_trial_limit: 1,
    free_lifetime_generations_used: 1,
    pack_credits: 10,
  };
  expect(await capacity(guest, "Bearer device")).not.toHaveProperty(
    "available",
  );
  db.ownsPurchase = true;
  expect(await capacity(guest, "Bearer device")).toMatchObject({
    allowed: true,
    requiresPaidBatch: false,
    available: 10,
  });
  db.ownsPurchase = false;
  expect(await capacity(guest, "Bearer device")).not.toHaveProperty(
    "available",
  );
});
