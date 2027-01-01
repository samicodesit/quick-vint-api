import { beforeEach, describe, expect, it, vi } from "vitest";
import { createPricingOfferToken } from "../../../utils/pricingOfferToken";

type CheckoutHandler = (req: any, res: any) => Promise<unknown>;

const customerRetrieveMock = vi.fn();
const customerCreateMock = vi.fn();
const customerListMock = vi.fn();
const subscriptionRetrieveMock = vi.fn();
const subscriptionListMock = vi.fn();
const promotionCodeListMock = vi.fn();
const portalCreateMock = vi.fn();
const checkoutCreateMock = vi.fn();
const profileUpdateMock = vi.fn();
const profileEqMock = vi.fn();
const reportCriticalEndpointFailureMock = vi.fn();
const selectResponse = {
  data: null as unknown,
  error: null as unknown,
};

function createQueryBuilder() {
  const builder = {
    select: vi.fn(() => builder),
    update: (values: unknown) => {
      profileUpdateMock(values);
      return builder;
    },
    eq: (column: string, value: unknown) => {
      profileEqMock(column, value);
      return builder;
    },
    ilike: vi.fn(() => builder),
    single: vi.fn(async () => selectResponse),
    maybeSingle: vi.fn(async () => selectResponse),
  };

  return builder;
}

vi.mock("stripe", () => {
  function StripeMock(this: any) {
    this.customers = {
      retrieve: customerRetrieveMock,
      list: customerListMock,
      create: customerCreateMock,
    };
    this.subscriptions = {
      retrieve: subscriptionRetrieveMock,
      list: subscriptionListMock,
    };
    this.billingPortal = {
      sessions: {
        create: portalCreateMock,
      },
    };
    this.promotionCodes = {
      list: promotionCodeListMock,
    };
    this.checkout = {
      sessions: {
        create: checkoutCreateMock,
      },
    };
  }

  return { default: StripeMock };
});

vi.mock("../../../utils/supabaseClient", () => ({
  supabase: {
    from: vi.fn(() => createQueryBuilder()),
  },
}));

vi.mock("../../../utils/checkoutCors", () => ({
  handleCheckoutCors: vi.fn(async () => true),
}));

vi.mock("../../../utils/criticalEndpointAlert", () => ({
  reportCriticalEndpointFailure: reportCriticalEndpointFailureMock,
}));

function createResponse() {
  const res = {
    statusCode: 200,
    body: undefined as unknown,
    setHeader: vi.fn(),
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

describe("create checkout", () => {
  beforeEach(() => {
    process.env.STRIPE_SECRET_KEY = "sk_test";
    process.env.STRIPE_PORTAL_RETURN_URL = "https://autolister.app/pricing";
    process.env.PRICING_OFFER_TOKEN_SECRET = "test-offer-secret";
    selectResponse.data = null;
    selectResponse.error = null;
    vi.clearAllMocks();
    customerListMock.mockResolvedValue({ data: [] });
    customerCreateMock.mockResolvedValue({ id: "cus_new" });
    subscriptionListMock.mockResolvedValue({ data: [] });
    promotionCodeListMock.mockResolvedValue({
      data: [{ id: "promo_listfaster20" }],
    });
    checkoutCreateMock.mockResolvedValue({
      url: "https://checkout.stripe.com/session/test",
    });
  });

  it("creates a normal pricing checkout with promotion codes allowed but no forced coupon", async () => {
    selectResponse.data = {
      id: "profile_123",
      stripe_customer_id: "cus_existing",
      stripe_subscription_id: null,
      subscription_status: "free",
      subscription_tier: "free",
    };
    customerRetrieveMock.mockResolvedValue({ id: "cus_existing" });

    const checkoutModule =
      await import("../../../api/stripe/create-checkout.js");
    const handler = checkoutModule.default as unknown as CheckoutHandler;
    const req = {
      method: "POST",
      body: {
        email: "customer@example.com",
        tier: "starter",
        source: "pricing_page",
        timeZone: "America/Chicago",
      },
    };
    const res = createResponse();

    await handler(req as any, res as any);

    expect(res.statusCode).toBe(200);
    expect(
      checkoutCreateMock.mock.calls[0][0].subscription_data.metadata,
    ).toEqual({ checkout_time_zone: "America/Chicago" });
    expect(promotionCodeListMock).not.toHaveBeenCalled();
    expect(checkoutCreateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        customer: "cus_existing",
        allow_promotion_codes: true,
      }),
    );
    expect(checkoutCreateMock.mock.calls[0][0]).not.toHaveProperty("discounts");
  });

  it("does not apply the uninstall coupon to a normal pricing checkout", async () => {
    selectResponse.data = {
      id: "profile_123",
      stripe_customer_id: "cus_existing",
      stripe_subscription_id: null,
      subscription_status: "free",
      subscription_tier: "free",
    };
    customerRetrieveMock.mockResolvedValue({ id: "cus_existing" });

    const checkoutModule =
      await import("../../../api/stripe/create-checkout.js");
    const handler = checkoutModule.default as unknown as CheckoutHandler;
    const req = {
      method: "POST",
      body: {
        email: "customer@example.com",
        tier: "starter",
        source: "pricing_page",
        couponCode: "LISTFASTER20",
      },
    };
    const res = createResponse();

    await handler(req as any, res as any);

    expect(res.statusCode).toBe(200);
    expect(promotionCodeListMock).not.toHaveBeenCalled();
    expect(checkoutCreateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        allow_promotion_codes: true,
      }),
    );
    expect(checkoutCreateMock.mock.calls[0][0]).not.toHaveProperty("discounts");
  });

  it.each(["deleted", "missing", "temporarily unavailable"])(
    "handles a %s stored customer in extension subscription checkout",
    async (state) => {
      selectResponse.data = {
        id: "profile_123",
        stripe_customer_id: "cus_stale",
        stripe_subscription_id: null,
        subscription_status: "free",
        subscription_tier: "free",
      };
      if (state === "deleted") {
        customerRetrieveMock.mockResolvedValueOnce({
          id: "cus_stale",
          deleted: true,
        });
      } else {
        customerRetrieveMock.mockRejectedValueOnce(
          state === "missing"
            ? Object.assign(new Error("No such customer"), {
                code: "resource_missing",
              })
            : new Error("Stripe unavailable"),
        );
      }

      const { default: handler } =
        await import("../../../api/stripe/create-checkout.js");
      const res = createResponse();
      await (handler as unknown as CheckoutHandler)(
        {
          method: "POST",
          body: {
            email: "customer@example.com",
            tier: "starter",
            source: "extension_paywall",
          },
        },
        res,
      );

      expect(subscriptionListMock).not.toHaveBeenCalled();
      if (state === "temporarily unavailable") {
        expect(res.statusCode).toBe(500);
        expect(customerListMock).not.toHaveBeenCalled();
        expect(customerCreateMock).not.toHaveBeenCalled();
        expect(checkoutCreateMock).not.toHaveBeenCalled();
      } else {
        expect(res.statusCode).toBe(200);
        expect(customerCreateMock).toHaveBeenCalledTimes(1);
        expect(checkoutCreateMock).toHaveBeenCalledWith(
          expect.objectContaining({ customer: "cus_new" }),
        );
      }
    },
  );

  it("applies a valid pricing offer coupon to checkout", async () => {
    const offerToken = createPricingOfferToken({
      email: "customer@example.com",
      targetTier: "pro",
      couponCode: "LISTFASTER20",
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    });
    selectResponse.data = {
      id: "profile_123",
      stripe_customer_id: "cus_existing",
      stripe_subscription_id: null,
      subscription_status: "free",
      subscription_tier: "free",
    };
    customerRetrieveMock.mockResolvedValue({ id: "cus_existing" });

    const checkoutModule =
      await import("../../../api/stripe/create-checkout.js");
    const handler = checkoutModule.default as unknown as CheckoutHandler;
    const req = {
      method: "POST",
      body: {
        email: "customer@example.com",
        tier: "pro",
        source: "pricing_offer",
        offerToken,
      },
    };
    const res = createResponse();

    await handler(req as any, res as any);

    expect(res.statusCode).toBe(200);
    expect(promotionCodeListMock).toHaveBeenCalledWith({
      code: "LISTFASTER20",
      active: true,
      limit: 1,
    });
    expect(checkoutCreateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        discounts: [{ promotion_code: "promo_listfaster20" }],
      }),
    );
    expect(checkoutCreateMock.mock.calls[0][0]).not.toHaveProperty(
      "allow_promotion_codes",
    );
  });

  it.each([799, 999])(
    "checks the extension Pro total %i before returning a payment link",
    async (total) => {
      const email = "customer@example.com";
      const offerToken = createPricingOfferToken({
        email,
        targetTier: "pro",
        couponCode: "LISTFASTER20",
        expiresAt: new Date(Date.now() + 60000).toISOString(),
      });
      promotionCodeListMock.mockResolvedValue({
        data: [
          { id: "promo_test", coupon: { duration: "once", percent_off: 20 } },
        ],
      });
      checkoutCreateMock.mockResolvedValue({
        url: "https://checkout.stripe.com/session/test",
        currency: "eur",
        amount_subtotal: 999,
        amount_total: total,
        total_details: { amount_discount: 999 - total },
      });
      const { default: handler } =
        await import("../../../api/stripe/create-checkout.js");
      const res = createResponse();
      await (handler as unknown as CheckoutHandler)(
        {
          method: "POST",
          body: { email, tier: "pro", source: "extension_paywall", offerToken },
        } as any,
        res as any,
      );
      expect(checkoutCreateMock).toHaveBeenCalledWith(
        expect.objectContaining({
          discounts: [{ promotion_code: "promo_test" }],
        }),
      );
      if (total === 799) expect(res.body).toHaveProperty("url");
      else expect(res.body).not.toHaveProperty("url");
    },
  );
  it("opens checkout from an uninstall user id and applies the winback coupon", async () => {
    selectResponse.data = {
      id: "123e4567-e89b-42d3-a456-426614174000",
      email: "customer@example.com",
      stripe_customer_id: "cus_existing",
      stripe_subscription_id: null,
      subscription_status: "free",
      subscription_tier: "free",
    };
    customerRetrieveMock.mockResolvedValue({ id: "cus_existing" });

    const checkoutModule =
      await import("../../../api/stripe/create-checkout.js");
    const handler = checkoutModule.default as unknown as CheckoutHandler;
    const req = {
      method: "POST",
      body: {
        userId: "123e4567-e89b-42d3-a456-426614174000",
        tier: "starter",
        source: "uninstall_page",
        couponCode: "LISTFASTER20",
      },
    };
    const res = createResponse();

    await handler(req as any, res as any);

    expect(res.statusCode).toBe(200);
    expect(promotionCodeListMock).toHaveBeenCalledWith({
      code: "LISTFASTER20",
      active: true,
      limit: 1,
    });
    expect(checkoutCreateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        customer: "cus_existing",
        discounts: [{ promotion_code: "promo_listfaster20" }],
      }),
    );
  });

  it("rejects uninstall checkout without a resolvable user id before creating Stripe work", async () => {
    const checkoutModule =
      await import("../../../api/stripe/create-checkout.js");
    const handler = checkoutModule.default as unknown as CheckoutHandler;
    const req = {
      method: "POST",
      body: {
        userId: "not-a-user-id",
        tier: "starter",
        source: "uninstall_page",
        couponCode: "LISTFASTER20",
      },
    };
    const res = createResponse();

    await handler(req as any, res as any);

    expect(res.statusCode).toBe(400);
    expect(res.body).toEqual({ error: "A valid email is required." });
    expect(promotionCodeListMock).not.toHaveBeenCalled();
    expect(customerCreateMock).not.toHaveBeenCalled();
    expect(checkoutCreateMock).not.toHaveBeenCalled();
  });

  it("sends legacy active subscribers to Stripe sign-in without creating a billing session", async () => {
    selectResponse.data = {
      stripe_customer_id: "cus_existing",
      stripe_subscription_id: "sub_existing",
      subscription_status: "active",
      subscription_tier: "starter",
    };
    customerRetrieveMock.mockResolvedValue({ id: "cus_existing" });
    subscriptionRetrieveMock.mockResolvedValue({
      id: "sub_existing",
      status: "active",
      customer: "cus_existing",
    });
    portalCreateMock.mockResolvedValue({
      url: "https://billing.stripe.com/session/test",
    });

    const checkoutModule =
      await import("../../../api/stripe/create-checkout.js");
    const handler = checkoutModule.default as unknown as CheckoutHandler;
    const req = {
      method: "POST",
      body: {
        email: "customer@example.com",
        tier: "pro",
        source: "pricing_page",
      },
    };
    const res = createResponse();

    await handler(req as any, res as any);

    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({
      url: "https://billing.stripe.com/p/login/eVqfZj3so5PE3lwcmdenS00",
      mode: "portal",
      reason: "existing_active_subscription",
    });
    expect(portalCreateMock).not.toHaveBeenCalled();
    expect(profileUpdateMock).not.toHaveBeenCalled();
    expect(checkoutCreateMock).not.toHaveBeenCalled();
  });

  it("uses Stripe as the source of truth when Supabase says free but the customer has an active subscription", async () => {
    selectResponse.data = {
      id: "profile_123",
      stripe_customer_id: "cus_existing",
      stripe_subscription_id: null,
      subscription_status: "free",
      subscription_tier: "free",
    };
    customerRetrieveMock.mockResolvedValue({ id: "cus_existing" });
    subscriptionListMock.mockResolvedValue({
      data: [
        {
          id: "sub_live",
          status: "active",
          customer: "cus_existing",
        },
      ],
    });
    subscriptionRetrieveMock.mockResolvedValue({
      id: "sub_live",
      status: "active",
      customer: "cus_existing",
    });
    portalCreateMock.mockResolvedValue({
      url: "https://billing.stripe.com/session/test",
    });

    const checkoutModule =
      await import("../../../api/stripe/create-checkout.js");
    const handler = checkoutModule.default as unknown as CheckoutHandler;
    const req = {
      method: "POST",
      body: {
        email: "customer@example.com",
        tier: "pro",
        source: "pricing_page",
      },
    };
    const res = createResponse();

    await handler(req as any, res as any);

    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({
      url: "https://billing.stripe.com/p/login/eVqfZj3so5PE3lwcmdenS00",
      mode: "portal",
      reason: "existing_active_subscription",
    });
    expect(portalCreateMock).not.toHaveBeenCalled();
    expect(profileUpdateMock).not.toHaveBeenCalled();
    expect(checkoutCreateMock).not.toHaveBeenCalled();
  });

  it("recovers an existing Stripe subscription by email when Supabase has no customer id", async () => {
    selectResponse.data = {
      stripe_customer_id: null,
      stripe_subscription_id: null,
      subscription_status: "free",
      subscription_tier: "free",
    };
    customerListMock.mockResolvedValue({
      data: [{ id: "cus_found", email: "customer@example.com" }],
    });
    subscriptionListMock.mockResolvedValue({
      data: [
        {
          id: "sub_found",
          status: "active",
          customer: "cus_found",
        },
      ],
    });
    subscriptionRetrieveMock.mockResolvedValue({
      id: "sub_found",
      status: "active",
      customer: "cus_found",
    });
    portalCreateMock.mockResolvedValue({
      url: "https://billing.stripe.com/session/test",
    });

    const checkoutModule =
      await import("../../../api/stripe/create-checkout.js");
    const handler = checkoutModule.default as unknown as CheckoutHandler;
    const req = {
      method: "POST",
      body: {
        email: "customer@example.com",
        tier: "pro",
        source: "pricing_page",
      },
    };
    const res = createResponse();

    await handler(req as any, res as any);

    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({
      url: "https://billing.stripe.com/p/login/eVqfZj3so5PE3lwcmdenS00",
      mode: "portal",
      reason: "existing_active_subscription",
    });
    expect(portalCreateMock).not.toHaveBeenCalled();
    expect(profileUpdateMock).not.toHaveBeenCalled();
    expect(checkoutCreateMock).not.toHaveBeenCalled();
  });

  it("logs a critical failure when subscription checkout creation fails", async () => {
    selectResponse.data = {
      id: "profile_123",
      stripe_customer_id: "cus_existing",
      stripe_subscription_id: null,
      subscription_status: "free",
      subscription_tier: "free",
    };
    customerRetrieveMock.mockResolvedValue({ id: "cus_existing" });
    checkoutCreateMock.mockRejectedValue(new Error("Stripe unavailable"));

    const checkoutModule =
      await import("../../../api/stripe/create-checkout.js");
    const handler = checkoutModule.default as unknown as CheckoutHandler;
    const req = {
      method: "POST",
      body: {
        email: "customer@example.com",
        tier: "pro",
        source: "pricing_page",
      },
    };
    const res = createResponse();

    await handler(req as any, res as any);

    expect(res.statusCode).toBe(500);
    expect(reportCriticalEndpointFailureMock).toHaveBeenCalledWith({
      error: expect.objectContaining({ message: "Stripe unavailable" }),
      endpoint: "/api/stripe/create-checkout",
      status: 500,
      userId: "profile_123",
      details: {
        tier: "pro",
        source: "pricing_page",
        error: "Stripe unavailable",
        errorName: "Error",
      },
    });
  });

  it("uses a literal normalized email lookup and links the new Stripe customer by profile ID", async () => {
    selectResponse.data = { id: "profile_exact", stripe_customer_id: null };
    customerCreateMock.mockResolvedValue({ id: "cus_new" });
    const { default: handler } =
      await import("../../../api/stripe/create-checkout.js");
    const res = createResponse();
    await (handler as unknown as CheckoutHandler)(
      { method: "POST", body: { email: "Test_User@example.com", tier: "pro" } },
      res,
    );
    expect(res.statusCode).toBe(200);
    expect(profileEqMock).toHaveBeenCalledWith(
      "email",
      "test_user@example.com",
    );
    expect(profileEqMock).toHaveBeenCalledWith("id", "profile_exact");
    expect(profileUpdateMock).toHaveBeenCalledWith({
      stripe_customer_id: "cus_new",
    });
  });

  it("stops legacy checkout when the exact profile lookup fails", async () => {
    selectResponse.error = { code: "57014", message: "lookup timed out" };
    const { default: handler } =
      await import("../../../api/stripe/create-checkout.js");
    const res = createResponse();
    await (handler as unknown as CheckoutHandler)(
      { method: "POST", body: { email: "test_user@example.com", tier: "pro" } },
      res,
    );
    expect(res.statusCode).toBe(500);
    expect(customerCreateMock).not.toHaveBeenCalled();
    expect(checkoutCreateMock).not.toHaveBeenCalled();
  });
});
