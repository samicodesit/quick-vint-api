import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const originalAllowedOrigins = process.env.VERCEL_APP_ALLOWED_ORIGINS;

const {
  authGetUserMock,
  fromMock,
  customerRetrieveMock,
  customerCreateMock,
  customerListMock,
  subscriptionRetrieveMock,
  subscriptionListMock,
  portalCreateMock,
  checkoutCreateMock,
  priceRetrieveMock,
  rawRequestMock,
  promotionCodeListMock,
  reportCriticalEndpointFailureMock,
  profileResponse,
  profileUpdateResponse,
  queryBuilders,
} = vi.hoisted(() => ({
  authGetUserMock: vi.fn(),
  fromMock: vi.fn(),
  customerRetrieveMock: vi.fn(),
  customerCreateMock: vi.fn(),
  customerListMock: vi.fn(),
  subscriptionRetrieveMock: vi.fn(),
  subscriptionListMock: vi.fn(),
  portalCreateMock: vi.fn(),
  checkoutCreateMock: vi.fn(),
  priceRetrieveMock: vi.fn(),
  rawRequestMock: vi.fn(),
  promotionCodeListMock: vi.fn(),
  reportCriticalEndpointFailureMock: vi.fn(),
  profileResponse: { data: null as unknown, error: null as unknown },
  profileUpdateResponse: { error: null as unknown },
  queryBuilders: [] as Array<Record<string, any>>,
}));

vi.mock("stripe", () => {
  function StripeMock(this: any) {
    this.prices = { retrieve: priceRetrieveMock };
    this.rawRequest = rawRequestMock;
    this.customers = {
      retrieve: customerRetrieveMock,
      create: customerCreateMock,
      list: customerListMock,
    };
    this.subscriptions = {
      retrieve: subscriptionRetrieveMock,
      list: subscriptionListMock,
    };
    this.billingPortal = { sessions: { create: portalCreateMock } };
    this.checkout = { sessions: { create: checkoutCreateMock } };
    this.promotionCodes = { list: promotionCodeListMock };
  }

  return { default: StripeMock };
});

vi.mock("../../../utils/supabaseClient", () => ({
  supabase: {
    auth: { getUser: authGetUserMock },
    from: fromMock,
  },
}));

vi.mock("../../../utils/checkoutCors", () => ({
  handleCheckoutCors: vi.fn(async () => true),
}));

vi.mock("../../../utils/criticalEndpointAlert", () => ({
  reportCriticalEndpointFailure: reportCriticalEndpointFailureMock,
}));

function createQueryBuilder() {
  const builder: Record<string, any> = {
    isUpdate: false,
    select: vi.fn(() => builder),
    update: vi.fn(() => {
      builder.isUpdate = true;
      return builder;
    }),
    eq: vi.fn(() => builder),
    ilike: vi.fn(() => builder),
    single: vi.fn(async () => profileResponse),
    maybeSingle: vi.fn(async () => profileResponse),
    then: (
      resolve: (value: unknown) => unknown,
      reject: (error: unknown) => unknown,
    ) =>
      Promise.resolve(
        builder.isUpdate ? profileUpdateResponse : profileResponse,
      ).then(resolve, reject),
  };
  queryBuilders.push(builder);
  return builder;
}

function createResponse() {
  const response = {
    statusCode: 200,
    body: undefined as unknown,
    setHeader: vi.fn(),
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

function mobileRequest(body: Record<string, unknown> = {}) {
  return {
    method: "POST",
    headers: {
      authorization: "Bearer token",
      "x-autolister-client": "mobile_web",
      origin: "https://autolister.app",
    },
    body: { tier: "starter", ...body },
  };
}

function extensionRequest(body: Record<string, unknown> = {}) {
  return {
    method: "POST",
    headers: {},
    body: { tier: "starter", ...body },
  };
}

describe("bearer-owned mobile Stripe billing", () => {
  it.each([
    [
      "mobile",
      "credits_20",
      "20",
      "AutoLister AI - 20 credits (one-time purchase)",
    ],
    [
      "mobile",
      "credits_50",
      "50",
      "AutoLister AI - 50 credits (one-time purchase)",
    ],
    [
      "mobile",
      "credits_100",
      "100",
      "AutoLister AI - 100 credits (one-time purchase)",
    ],
    [
      "extension",
      "credits_20",
      "20",
      "AutoLister AI - 20 credits (one-time purchase)",
    ],
    [
      "extension",
      "credits_50",
      "50",
      "AutoLister AI - 50 credits (one-time purchase)",
    ],
    [
      "extension",
      "credits_100",
      "100",
      "AutoLister AI - 100 credits (one-time purchase)",
    ],
  ])(
    "labels the %s payment for %s using the verified pack",
    async (client, packId, credits, description) => {
      const { default: handler } =
        await import("../../../api/stripe/create-credit-checkout.js");
      const body = {
        packId,
        email: "owner@example.com",
        credits: 9999,
        description: "Untrusted purchase label",
        source: "extension_popup",
      };
      const response = createResponse();
      await (handler as any)(
        (client === "mobile"
          ? mobileRequest(body)
          : extensionRequest(body)) as any,
        response as any,
      );
      expect(response.statusCode).toBe(200);
      const checkout = checkoutCreateMock.mock.calls[0][0];
      expect(checkout.payment_intent_data).toEqual({
        statement_descriptor_suffix: "AUTOLISTER",
        description,
        metadata: {
          purchase_type: "credit_pack",
          pack_id: packId,
          credits,
          profile_id: "bearer-user",
        },
      });
      expect(checkout.metadata).toEqual(
        expect.objectContaining({
          purchase_type: "credit_pack",
          pack_id: packId,
          credits,
          profile_id: "bearer-user",
          source: client === "mobile" ? "mobile_web" : "extension_popup",
        }),
      );
      expect(checkout.mode).toBe("payment");
    },
  );

  it.each([
    [undefined, "credits_20", 20, "price_1ThzPhP5rNq9hGDSVZZSnLqQ"],
    ["credits_50", "credits_50", 50, "price_1USy3OP5rNq9hGDSeMkhzX64"],
    ["credits_100", "credits_100", 100, "price_1USy40P5rNq9hGDS3O786Ald"],
  ])(
    "creates the selected credit pack %s for the bearer owner",
    async (packId, expectedId, credits, priceId) => {
      const { default: handler } =
        await import("../../../api/stripe/create-credit-checkout.js");
      const response = createResponse();
      await (handler as any)(
        mobileRequest({
          packId,
          email: "other@example.com",
          credits: 9999,
          priceId: "untrusted",
        }) as any,
        response as any,
      );
      expect(response.statusCode).toBe(200);
      expect(authGetUserMock).toHaveBeenCalledWith("token");
      expect(checkoutCreateMock).toHaveBeenCalledWith(
        expect.objectContaining({
          mode: "payment",
          branding_settings: { display_name: "AutoLister AI" },
          payment_intent_data: expect.objectContaining({
            statement_descriptor_suffix: "AUTOLISTER",
          }),
          line_items: [{ price: priceId, quantity: 1 }],
          success_url:
            "https://autolister.app/app?checkout=success&session_id={CHECKOUT_SESSION_ID}",
          metadata: expect.objectContaining({
            profile_id: "bearer-user",
            pack_id: expectedId,
            credits: String(credits),
          }),
        }),
      );
      expect(customerCreateMock.mock.calls[0][0].email).toBe(
        "owner@example.com",
      );
    },
  );

  it("rejects an unknown pack before creating a checkout", async () => {
    const { default: handler } =
      await import("../../../api/stripe/create-credit-checkout.js");
    const response = createResponse();
    await (handler as any)(
      mobileRequest({ packId: "credits_999" }) as any,
      response as any,
    );
    expect(response.statusCode).toBe(400);
    expect(checkoutCreateMock).not.toHaveBeenCalled();
  });

  it("requires a bearer token for mobile credit checkout even when email is supplied", async () => {
    const { default: handler } =
      await import("../../../api/stripe/create-credit-checkout.js");
    const request = mobileRequest({ email: "other@example.com" });
    delete (request.headers as any).authorization;
    const response = createResponse();
    await (handler as any)(request as any, response as any);
    expect(response.statusCode).toBe(401);
    expect(checkoutCreateMock).not.toHaveBeenCalled();
  });
  afterEach(() => {
    if (originalAllowedOrigins === undefined) {
      delete process.env.VERCEL_APP_ALLOWED_ORIGINS;
    } else {
      process.env.VERCEL_APP_ALLOWED_ORIGINS = originalAllowedOrigins;
    }
  });

  beforeEach(() => {
    process.env.STRIPE_SECRET_KEY = "sk_test";
    process.env.STRIPE_SUCCESS_URL = "https://autolister.app/success";
    process.env.STRIPE_CANCEL_URL = "https://autolister.app/cancel";
    process.env.STRIPE_PORTAL_RETURN_URL = "https://autolister.app/pricing";
    process.env.PRICING_OFFER_TOKEN_SECRET = "test-offer-secret";
    process.env.MOBILE_WEB_APP_ENABLED = "true";
    process.env.VERCEL_APP_ALLOWED_ORIGINS = "https://preview.autolister.app";

    profileResponse.data = {
      id: "bearer-user",
      email: "owner@example.com",
      stripe_customer_id: null,
      stripe_subscription_id: null,
      subscription_status: "free",
      subscription_tier: "free",
    };
    profileResponse.error = null;
    profileUpdateResponse.error = null;
    authGetUserMock.mockResolvedValue({
      data: {
        user: {
          id: "bearer-user",
          email: "owner@example.com",
          email_confirmed_at: "2026-06-01T00:00:00Z",
        },
      },
      error: null,
    });
    fromMock.mockImplementation(() => createQueryBuilder());
    customerRetrieveMock.mockImplementation(async (id) => ({
      id,
      email: "owner@example.com",
    }));
    customerCreateMock.mockResolvedValue({ id: "cus_mobile" });
    customerListMock.mockResolvedValue({ data: [] });
    subscriptionListMock.mockResolvedValue({ data: [] });
    subscriptionRetrieveMock.mockResolvedValue({
      id: "sub_owner",
      status: "active",
      customer: "cus_owner",
    });
    portalCreateMock.mockResolvedValue({
      url: "https://billing.stripe.com/session/test",
    });
    checkoutCreateMock.mockResolvedValue({
      url: "https://checkout.stripe.com/session/test",
    });
    promotionCodeListMock.mockResolvedValue({ data: [] });
    queryBuilders.length = 0;
    vi.clearAllMocks();
  });

  describe("recurring Stripe checkout with native subscriptions", () => {
    const email = "owner@example.com";
    const nativePlan = "a8057f96-9f35-45e2-a638-faf0186e71e3";
    const clients = [
      {
        name: "web",
        request: mobileRequest({ email: "other@example.com", userId: "other" }),
      },
      {
        name: "extension",
        request: extensionRequest({
          email: " Owner@EXAMPLE.com ",
          source: "extension_paywall",
        }),
      },
    ];
    const checkout = async (
      request: ReturnType<typeof extensionRequest> & {
        body: Record<string, unknown>;
      },
    ) => {
      const { default: handler } =
        await import("../../../api/stripe/create-checkout.js");
      const response = createResponse();
      await (handler as any)(request, response);
      return response;
    };
    beforeEach(() => {
      vi.stubEnv("NATIVE_STORE_MODE", "production");
      vi.stubEnv("NATIVE_STORE_SALES_ENABLED", "false");
      profileResponse.data = {
        ...(profileResponse.data as object),
        stripe_customer_id: "cus_existing",
        native_plan_id: nativePlan,
        subscription_status: "active",
        subscription_tier: "starter",
      };
    });
    afterEach(() => {
      vi.unstubAllEnvs();
    });

    it.each(clients)(
      "blocks $name before any Stripe call, even when new store sales are paused",
      async ({ name, request }) => {
        const response = await checkout(request);
        expect(response.statusCode).toBe(409);
        expect(response.body).toMatchObject({ code: "purchase_exists" });
        expect(JSON.stringify(response.body)).not.toContain(nativePlan);
        if (name === "web") {
          expect(queryBuilders[1].eq).toHaveBeenCalledWith("id", "bearer-user");
        } else {
          expect(queryBuilders[0].ilike).toHaveBeenCalledWith("email", email);
        }
        expect(customerRetrieveMock).not.toHaveBeenCalled();
        expect(customerListMock).not.toHaveBeenCalled();
        expect(customerCreateMock).not.toHaveBeenCalled();
        expect(portalCreateMock).not.toHaveBeenCalled();
        expect(checkoutCreateMock).not.toHaveBeenCalled();
      },
    );

    it.each(clients)(
      "blocks $name annual plans until cancellation is confirmed",
      async ({ request }) => {
        vi.stubEnv("NATIVE_STORE_SALES_ENABLED", "true");
        vi.stubEnv("NATIVE_STORE_MODE", undefined);
        profileResponse.data = {
          ...(profileResponse.data as object),
          subscription_status: "canceling",
        };
        const response = await checkout({
          ...request,
          body: { ...request.body, catalog: "seller_v2", interval: "annual" },
        });
        expect(response.statusCode).toBe(409);
        expect(priceRetrieveMock).not.toHaveBeenCalled();
        expect(checkoutCreateMock).not.toHaveBeenCalled();
      },
    );

    it.each(clients)(
      "keeps $name checkout unchanged with mobile enabled but billing disabled",
      async ({ request }) => {
        vi.stubEnv("NATIVE_STORE_MODE", undefined);
        vi.stubEnv("NATIVE_MOBILE_ENABLED", "true");
        const response = await checkout(request);
        expect(response.statusCode).toBe(200);
        expect(checkoutCreateMock).toHaveBeenCalledOnce();
        expect(fromMock).toHaveBeenCalledTimes(1);
        expect(queryBuilders[0].select).not.toHaveBeenCalledWith(
          expect.stringContaining("native_plan_id"),
        );
      },
    );

    it.each(clients)(
      "keeps $name Stripe subscriptions in the existing portal",
      async ({ request }) => {
        profileResponse.data = {
          ...(profileResponse.data as object),
          native_plan_id: null,
          stripe_subscription_id: "sub_owner",
          stripe_customer_id: "cus_owner",
        };
        const response = await checkout(request);
        expect(response.statusCode).toBe(200);
        expect(response.body).toMatchObject({ mode: "portal" });
        expect(checkoutCreateMock).not.toHaveBeenCalled();
      },
    );

    it.each(clients)(
      "allows $name checkout with no linked native plan",
      async ({ request }) => {
        vi.stubEnv("NATIVE_STORE_MODE", "sandbox");
        profileResponse.data = {
          ...(profileResponse.data as object),
          native_plan_id: null,
          subscription_status: "free",
          subscription_tier: "free",
        };
        const response = await checkout(request);
        expect(response.statusCode).toBe(200);
        expect(checkoutCreateMock).toHaveBeenCalledWith(
          expect.objectContaining({ mode: "subscription" }),
        );
      },
    );

    it("checks the resolved email when a legacy checkout supplies only a user ID", async () => {
      const userId = "30f29224-b057-47f6-a6e9-8a8d1c0210bd";
      const response = await checkout(extensionRequest({ userId }));
      expect(response.statusCode).toBe(409);
      expect(queryBuilders[0].eq).toHaveBeenCalledWith("id", userId);
      expect(queryBuilders[1].ilike).toHaveBeenCalledWith("email", email);
      expect(checkoutCreateMock).not.toHaveBeenCalled();
    });

    it("allows checkout for a new pricing-page email", async () => {
      profileResponse.data = null;
      const response = await checkout(
        extensionRequest({
          email: "New_Seller@example.com",
          source: "pricing_page",
        }),
      );
      expect(response.statusCode).toBe(200);
      expect(queryBuilders[0].ilike).toHaveBeenCalledWith(
        "email",
        "new\\_seller@example.com",
      );
      expect(checkoutCreateMock).toHaveBeenCalledOnce();
    });

    it("keeps the web pack available to a native subscriber without a plan query", async () => {
      vi.stubEnv("STRIPE_CREDIT_PACK_PRICE_ID", "price_credit_fixture");
      const response = await checkout(mobileRequest({ tier: "credit_pack" }));
      expect(response.statusCode).toBe(200);
      expect(checkoutCreateMock).toHaveBeenCalledWith(
        expect.objectContaining({ mode: "payment" }),
      );
      expect(fromMock).toHaveBeenCalledTimes(1);
    });

    it.each(clients)(
      "fails closed for $name lookup failures",
      async ({ name, request }) => {
        if (name === "web")
          fromMock.mockImplementationOnce(() => createQueryBuilder());
        fromMock.mockImplementationOnce(() => {
          const builder = createQueryBuilder();
          builder.single.mockRejectedValue(new Error("private diagnostic"));
          builder.maybeSingle.mockResolvedValue({
            data: null,
            error: { message: "private diagnostic" },
          });
          return builder;
        });
        const response = await checkout(request);
        expect(response.statusCode).toBe(503);
        expect(response.body).toMatchObject({ code: "service_unavailable" });
        expect(JSON.stringify(response.body)).not.toContain(
          "private diagnostic",
        );
        expect(checkoutCreateMock).not.toHaveBeenCalled();
        expect(customerCreateMock).not.toHaveBeenCalled();
      },
    );

    it.each(clients)(
      "preserves $name free checkout and Stripe management before billing migration",
      async ({ name, request }) => {
        for (const status of ["free", "active", "canceling", "stripe"]) {
          checkoutCreateMock.mockClear();
          if (name === "web")
            fromMock.mockImplementationOnce(() => createQueryBuilder());
          fromMock.mockImplementationOnce(() => {
            const builder = createQueryBuilder();
            const missing = {
              data: null,
              error: {
                code: "42703",
                message: "column profiles.native_plan_id does not exist",
              },
            };
            builder.single.mockResolvedValue(missing);
            builder.maybeSingle.mockResolvedValue(missing);
            return builder;
          });
          profileResponse.data = {
            id: "bearer-user",
            email,
            subscription_status: status === "stripe" ? "active" : status,
            subscription_tier: status === "free" ? "free" : "pro",
            stripe_subscription_id: status === "stripe" ? "sub_owner" : null,
            paid_access_expires_at: null,
            current_period_end: null,
            stripe_customer_id: "cus_existing",
          };
          const response = await checkout(request);
          expect(response.statusCode).toBe(
            status === "free" || status === "stripe" ? 200 : 503,
          );
          if (status === "stripe")
            expect(response.body).toMatchObject({ mode: "portal" });
          expect(checkoutCreateMock).toHaveBeenCalledTimes(
            status === "free" ? 1 : 0,
          );
        }
      },
    );

    it("refuses an inconclusive plan lookup", async () => {
      profileResponse.data = { id: "bearer-user", email };
      const response = await checkout(mobileRequest());
      expect(response.statusCode).toBe(503);
      expect(checkoutCreateMock).not.toHaveBeenCalled();
    });
  });

  it("uses the verified annual Pro price across both clients and express, and grants the selected pack", async () => {
    vi.stubEnv("STRIPE_SELLER_PRO_ANNUAL_PRICE_ID", "price_sell_annual");
    vi.stubEnv("STRIPE_SELLER_PACK_30_PRICE_ID", "price_sell_pack");
    vi.stubEnv("STRIPE_SELLER_EXPRESS", "true");
    try {
      priceRetrieveMock.mockImplementation(async (id: string) => ({
        active: true,
        currency: "eur",
        ...(id === "price_sell_annual"
          ? {
              unit_amount: 9999,
              type: "recurring",
              recurring: { interval: "year", interval_count: 1 },
            }
          : { unit_amount: 699, type: "one_time" }),
      }));
      const { default: handler } =
        await import("../../../api/stripe/create-checkout.js");
      const plan = { tier: "pro", interval: "annual", catalog: "seller_v2" };
      const expected = {
        line_items: [{ price: "price_sell_annual", quantity: 1 }],
        metadata: { billing_interval: "annual", seller_credits: "275" },
      };
      for (const request of [
        mobileRequest(plan),
        extensionRequest({
          ...plan,
          email: "owner@example.com",
          source: "extension_paywall",
        }),
      ]) {
        const res = createResponse();
        await (handler as any)(request, res);
        expect(res.statusCode).toBe(200);
        expect(checkoutCreateMock.mock.lastCall?.[0]).toMatchObject(expected);
      }
      expect(checkoutCreateMock).toHaveBeenCalledTimes(2);
      rawRequestMock.mockResolvedValueOnce({ client_secret: "fixture" });
      const express = createResponse();
      await (handler as any)(
        mobileRequest({ ...plan, express: true }),
        express,
      );
      expect(express.body).toEqual({ clientSecret: "fixture" });
      expect(rawRequestMock.mock.lastCall?.[2]).toMatchObject({
        ...expected,
        ui_mode: "elements",
      });
      const { default: credits } =
        await import("../../../api/stripe/create-credit-checkout.js");
      const missing = createResponse();
      await (credits as any)(mobileRequest({ catalog: "seller_v2" }), missing);
      expect(missing.statusCode).toBe(400);
      expect(checkoutCreateMock).toHaveBeenCalledTimes(2);
      const pack = createResponse();
      await (credits as any)(
        mobileRequest({
          packId: "credits_30",
          catalog: "seller_v2",
          credits: 900,
        }),
        pack,
      );
      expect(pack.statusCode).toBe(200);
      expect(checkoutCreateMock.mock.lastCall?.[0]).toMatchObject({
        line_items: [{ price: "price_sell_pack", quantity: 1 }],
        metadata: {
          credits: "30",
          pack_id: "credits_30",
          profile_id: "bearer-user",
        },
      });
    } finally {
      vi.unstubAllEnvs();
    }
  });
  it.each([
    [799, 200, true],
    [999, 0, false],
    [899, 100, false],
  ])(
    "checks Stripe's Pro offer total %i before returning checkout",
    async (total, discount, valid) => {
      const { createPricingOfferToken } =
        await import("../../../utils/pricingOfferToken.js");
      const { PRE_SELLER_TIERS: TIER_CONFIGS } =
        await import("../../../utils/tierConfig.js");
      const token = createPricingOfferToken({
        email: "owner@example.com",
        targetTier: "pro",
        couponCode: "LISTFASTER20",
        expiresAt: new Date(Date.now() + 60000).toISOString(),
      });
      promotionCodeListMock.mockResolvedValue({
        data: [
          {
            id: "promo_verified",
            coupon: { percent_off: 20, duration: "once" },
          },
        ],
      });
      checkoutCreateMock.mockResolvedValue({
        url: "https://checkout.stripe.com/session/offer",
        currency: "eur",
        amount_subtotal: 999,
        amount_total: total,
        total_details: { amount_discount: discount },
      });
      const { default: handler } =
        await import("../../../api/stripe/create-checkout.js");
      const res = createResponse();
      await (handler as any)(
        mobileRequest({ tier: "pro", offerToken: token }) as any,
        res as any,
      );
      expect(checkoutCreateMock).toHaveBeenCalledWith(
        expect.objectContaining({
          mode: "subscription",
          line_items: [{ price: TIER_CONFIGS.pro.stripe.priceId, quantity: 1 }],
          discounts: [{ promotion_code: "promo_verified" }],
        }),
      );
      if (valid)
        expect(res.body).toHaveProperty(
          "url",
          "https://checkout.stripe.com/session/offer",
        );
      else expect(res.body).not.toHaveProperty("url");
    },
  );

  it.each([
    { data: [] },
    {
      data: [
        { id: "promo_wrong", coupon: { percent_off: 20, duration: "forever" } },
      ],
    },
    {
      data: [
        { id: "promo_wrong", coupon: { percent_off: 10, duration: "once" } },
      ],
    },
  ])(
    "refuses unavailable or mismatched first-month discounts",
    async (promotion) => {
      const { createPricingOfferToken } =
        await import("../../../utils/pricingOfferToken.js");
      const offerToken = createPricingOfferToken({
        email: "owner@example.com",
        targetTier: "pro",
        couponCode: "LISTFASTER20",
        expiresAt: new Date(Date.now() + 60000).toISOString(),
      });
      promotionCodeListMock.mockResolvedValue(promotion);
      const { default: handler } =
        await import("../../../api/stripe/create-checkout.js");
      const response = createResponse();
      await (handler as any)(
        mobileRequest({ tier: "pro", offerToken }),
        response,
      );
      expect(response.statusCode).toBe(400);
      expect(checkoutCreateMock).not.toHaveBeenCalled();
    },
  );

  it("returns the disabled response before mobile billing ownership lookup", async () => {
    process.env.MOBILE_WEB_APP_ENABLED = "false";

    const checkoutModule =
      await import("../../../api/stripe/create-checkout.js");
    const checkoutResponse = createResponse();
    await (checkoutModule.default as any)(
      mobileRequest(),
      checkoutResponse as any,
    );

    expect(checkoutResponse.statusCode).toBe(404);
    expect(checkoutResponse.body).toEqual({
      error: "Mobile web app unavailable.",
      code: "mobile_web_disabled",
    });

    const portalModule = await import("../../../api/stripe/create-portal.js");
    const portalResponse = createResponse();
    await (portalModule.default as any)(mobileRequest(), portalResponse as any);

    expect(portalResponse.statusCode).toBe(404);
    expect(portalResponse.body).toEqual({
      error: "Mobile web app unavailable.",
      code: "mobile_web_disabled",
    });
    expect(authGetUserMock).not.toHaveBeenCalled();
    expect(customerRetrieveMock).not.toHaveBeenCalled();
    expect(portalCreateMock).not.toHaveBeenCalled();
    expect(checkoutCreateMock).not.toHaveBeenCalled();
  });

  it("resolves the bearer user before any email ownership input", async () => {
    const { resolveMobileBillingProfile } =
      await import("../../../utils/mobileCheckout.js");

    const profile = await resolveMobileBillingProfile({
      headers: { authorization: "Bearer token" },
    } as any);

    expect(authGetUserMock).toHaveBeenCalledWith("token");
    expect(fromMock).toHaveBeenCalledWith("profiles");
    expect(queryBuilders[0].select).toHaveBeenCalledWith(
      "id, email, stripe_customer_id, stripe_subscription_id, subscription_status, subscription_tier",
    );
    expect(queryBuilders[0].eq).toHaveBeenCalledWith("id", "bearer-user");
    expect(profile).toEqual({
      id: "bearer-user",
      email: "owner@example.com",
      hasVerifiedEmail: true,
      stripe_customer_id: null,
      stripe_subscription_id: null,
      subscription_status: "free",
      subscription_tier: "free",
    });
  });

  it("opens a one-time web credit checkout for the bearer owner, including active subscribers", async () => {
    process.env.STRIPE_CREDIT_PACK_PRICE_ID = "price_credit_fixture";
    profileResponse.data = {
      id: "bearer-user",
      email: "owner@example.com",
      stripe_customer_id: "cus_existing",
      stripe_subscription_id: "sub_owner",
      subscription_status: "active",
      subscription_tier: "business",
    };
    const { default: handler } =
      await import("../../../api/stripe/create-checkout.js");
    const response = createResponse();
    await (handler as any)(
      mobileRequest({
        tier: "credit_pack",
        email: "other@example.com",
        userId: "other-user",
      }) as any,
      response as any,
    );
    expect(response.statusCode).toBe(200);
    expect(checkoutCreateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        mode: "payment",
        branding_settings: { display_name: "AutoLister AI" },
        payment_intent_data: {
          statement_descriptor_suffix: "AUTOLISTER",
          description: "AutoLister AI - 20 credits (one-time purchase)",
          metadata: {
            purchase_type: "credit_pack",
            pack_id: "credits_20",
            credits: "20",
            profile_id: "bearer-user",
          },
        },
        customer: "cus_existing",
        line_items: [{ price: "price_credit_fixture", quantity: 1 }],
        success_url:
          "https://autolister.app/app?checkout=success&session_id={CHECKOUT_SESSION_ID}",
        cancel_url:
          "https://autolister.app/app?checkout=cancel&session_id={CHECKOUT_SESSION_ID}",
        metadata: expect.objectContaining({
          purchase_type: "credit_pack",
          profile_id: "bearer-user",
          credits: "20",
          source: "mobile_web",
        }),
      }),
    );
    expect(portalCreateMock).not.toHaveBeenCalled();
    const creditCheckout = checkoutCreateMock.mock.calls[0][0];
    expect(creditCheckout.consent_collection).toBeUndefined();
    expect(creditCheckout.custom_text).toBeUndefined();
    expect(creditCheckout.metadata.billing_policy_version).toBeUndefined();
  });

  it("uses fixed approved app checkout URLs and falls back from an unapproved origin", async () => {
    const { getMobileCheckoutUrls, getMobilePortalReturnUrl } =
      await import("../../../utils/mobileCheckout.js");

    expect(
      getMobileCheckoutUrls({
        origin: "https://autolister.app",
        status: "success",
      }),
    ).toBe(
      "https://autolister.app/app?checkout=success&session_id={CHECKOUT_SESSION_ID}",
    );
    expect(
      getMobileCheckoutUrls({
        origin: "https://preview.autolister.app",
        status: "cancel",
      }),
    ).toBe(
      "https://preview.autolister.app/app?checkout=cancel&session_id={CHECKOUT_SESSION_ID}",
    );
    expect(getMobilePortalReturnUrl("https://evil.example")).toBe(
      "https://autolister.app/app?checkout=manage",
    );
    expect(getMobilePortalReturnUrl("chrome-extension://test-extension")).toBe(
      "https://autolister.app/app?checkout=manage",
    );
  });

  it("keeps an admitted device token out of member billing even when a profile has a stale email", async ({
    onTestFinished,
  }) => {
    const direct = await import("../../../utils/directUser.js");
    const user = vi.spyOn(direct, "getDirectUser");
    onTestFinished(() => {
      user.mockRestore();
    });
    user.mockResolvedValue({
      data: {
        user: {
          id: "bearer-user",
          is_anonymous: true,
          aud: "authenticated",
          created_at: "2026-12-10",
          app_metadata: {},
          user_metadata: {},
        },
      },
      error: null,
    });
    for (const { default: handler } of [
      await import("../../../api/stripe/create-checkout.js"),
      await import("../../../api/stripe/create-credit-checkout.js"),
      await import("../../../api/stripe/create-portal.js"),
    ]) {
      const response = createResponse();
      await (handler as any)(
        mobileRequest({ packId: "credits_20", email: "owner@example.com" }),
        response,
      );
      expect(response.statusCode).toBe(401);
    }
    expect(fromMock).not.toHaveBeenCalled();
    expect(portalCreateMock).not.toHaveBeenCalled();
    expect(checkoutCreateMock).not.toHaveBeenCalled();
  });

  it.each(["active", "paused", "past_due", "unpaid"])(
    "never repairs a device-owned %s subscription by email or starts a duplicate during verified recovery",
    async (status) => {
      customerListMock.mockResolvedValue({
        data: [{ id: "cus_device", email: "owner@example.com" }],
      });
      const subscription = {
        id: "sub_device",
        status,
        customer: "cus_device",
        metadata: { guest_checkout_request: "direct_request" },
      };
      subscriptionListMock.mockResolvedValue({ data: [subscription] });
      subscriptionRetrieveMock.mockResolvedValue(subscription);
      for (const { default: handler } of [
        await import("../../../api/stripe/create-checkout.js"),
        await import("../../../api/stripe/create-portal.js"),
      ]) {
        const response = createResponse();
        await (handler as any)(mobileRequest(), response);
        expect(response.statusCode).toBe(200);
        expect(response.body).toMatchObject({
          url: "https://billing.stripe.com/p/login/eVqfZj3so5PE3lwcmdenS00",
        });
      }
      expect(queryBuilders.some((b) => b.isUpdate)).toBe(false);
      expect(portalCreateMock).not.toHaveBeenCalled();
      expect(checkoutCreateMock).not.toHaveBeenCalled();
      expect(customerCreateMock).not.toHaveBeenCalled();

      // The verified receipt transfer has now moved both IDs.
      profileResponse.data = {
        id: "bearer-user",
        email: "owner@example.com",
        stripe_customer_id: subscription.customer,
        stripe_subscription_id: subscription.id,
        subscription_tier: "starter",
        subscription_status: status,
      };
      const { default: portal } =
        await import("../../../api/stripe/create-portal.js");
      const response = createResponse();
      await (portal as any)(mobileRequest(), response);
      expect(response.statusCode).toBe(200);
      expect(portalCreateMock).toHaveBeenCalledWith(
        expect.objectContaining({ customer: subscription.customer }),
      );
    },
  );

  it("recovers an existing bearer Stripe subscription by authenticated profile email", async () => {
    customerListMock.mockResolvedValue({
      data: [{ id: "cus_recovered", email: "owner@example.com" }],
    });
    subscriptionListMock.mockResolvedValue({
      data: [
        { id: "sub_recovered", status: "active", customer: "cus_recovered" },
      ],
    });
    customerRetrieveMock.mockResolvedValue({
      id: "cus_recovered",
      email: "owner@example.com",
    });
    subscriptionRetrieveMock.mockResolvedValue({
      id: "sub_recovered",
      status: "active",
      customer: "cus_recovered",
    });

    const checkoutModule =
      await import("../../../api/stripe/create-checkout.js");
    const checkoutResponse = createResponse();
    await (checkoutModule.default as any)(
      mobileRequest({ email: "attacker@example.com" }) as any,
      checkoutResponse as any,
    );

    expect(checkoutResponse.statusCode).toBe(200);
    expect(checkoutResponse.body).toMatchObject({ mode: "portal" });
    expect(customerCreateMock).not.toHaveBeenCalled();
    expect(portalCreateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        customer: "cus_recovered",
        return_url: "https://autolister.app/app?checkout=manage",
        flow_data: {
          type: "subscription_update",
          subscription_update: { subscription: "sub_recovered" },
        },
      }),
    );
  });

  it("fails closed when authenticated email billing lookup is ambiguous", async () => {
    customerListMock.mockResolvedValue({
      data: [
        { id: "cus_one", email: "owner@example.com" },
        { id: "cus_two", email: "owner@example.com" },
      ],
    });
    customerRetrieveMock.mockImplementation(async (customerId: string) => ({
      id: customerId,
      email: "owner@example.com",
    }));
    subscriptionListMock.mockImplementation(async ({ customer }: any) => ({
      data: [{ id: `sub_${customer}`, status: "active", customer }],
    }));
    subscriptionRetrieveMock.mockImplementation(
      async (subscriptionId: string) => ({
        id: subscriptionId,
        status: "active",
        customer: subscriptionId.replace(/^sub_/, ""),
      }),
    );

    const checkoutModule =
      await import("../../../api/stripe/create-checkout.js");
    const response = createResponse();
    await (checkoutModule.default as any)(
      mobileRequest() as any,
      response as any,
    );

    expect(response.statusCode).toBe(500);
    expect(customerCreateMock).not.toHaveBeenCalled();
    expect(checkoutCreateMock).not.toHaveBeenCalled();
  });

  it("fails closed on a transient authenticated email billing lookup", async () => {
    customerListMock.mockRejectedValueOnce(new Error("Stripe timeout"));

    const checkoutModule =
      await import("../../../api/stripe/create-checkout.js");
    const response = createResponse();
    await (checkoutModule.default as any)(
      mobileRequest() as any,
      response as any,
    );

    expect(response.statusCode).toBe(500);
    expect(customerCreateMock).not.toHaveBeenCalled();
    expect(checkoutCreateMock).not.toHaveBeenCalled();
  });

  it("recovers an existing bearer portal subscription when the profile customer id is missing", async () => {
    customerListMock.mockResolvedValue({
      data: [{ id: "cus_recovered", email: "owner@example.com" }],
    });
    subscriptionListMock.mockResolvedValue({
      data: [
        { id: "sub_recovered", status: "active", customer: "cus_recovered" },
      ],
    });
    customerRetrieveMock.mockResolvedValue({
      id: "cus_recovered",
      email: "owner@example.com",
    });
    subscriptionRetrieveMock.mockResolvedValue({
      id: "sub_recovered",
      status: "active",
      customer: "cus_recovered",
    });

    const portalModule = await import("../../../api/stripe/create-portal.js");
    const response = createResponse();
    await (portalModule.default as any)(
      mobileRequest() as any,
      response as any,
    );

    expect(response.statusCode).toBe(200);
    expect(portalCreateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        customer: "cus_recovered",
        return_url: "https://autolister.app/app?checkout=manage",
        flow_data: {
          type: "subscription_update",
          subscription_update: { subscription: "sub_recovered" },
        },
      }),
    );
  });

  it("authenticates before legacy email resolution and ignores client ownership fields", async () => {
    const checkoutModule =
      await import("../../../api/stripe/create-checkout.js");
    const handler = checkoutModule.default as any;
    const response = createResponse();

    await handler(
      mobileRequest({
        email: "attacker@example.com",
        userId: "other-user",
        source: "auto_lister_extension",
        returnUrl: "https://evil.example/steal",
      }) as any,
      response as any,
    );

    expect(response.statusCode).toBe(200);
    expect(authGetUserMock).toHaveBeenCalledWith("token");
    expect(queryBuilders[0].eq).toHaveBeenCalledWith("id", "bearer-user");
    expect(queryBuilders[0].ilike).not.toHaveBeenCalledWith(
      "email",
      "attacker@example.com",
    );
    expect(customerCreateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        email: "owner@example.com",
        metadata: { source: "mobile_web" },
      }),
      expect.objectContaining({
        idempotencyKey: "mobile-web-customer:bearer-user",
      }),
    );
    expect(checkoutCreateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        consent_collection: { terms_of_service: "required" },
        branding_settings: { display_name: "AutoLister AI" },
        metadata: expect.objectContaining({
          source: "mobile_web",
          billing_policy_version: "2026-12-22",
        }),
        success_url:
          "https://autolister.app/app?checkout=success&session_id={CHECKOUT_SESSION_ID}",
        cancel_url:
          "https://autolister.app/app?checkout=cancel&session_id={CHECKOUT_SESSION_ID}",
      }),
    );
  });

  it("preserves a sanitized creator ref only in mobile checkout metadata", async () => {
    const checkoutModule =
      await import("../../../api/stripe/create-checkout.js");
    const handler = checkoutModule.default as any;
    const response = createResponse();

    await handler(
      mobileRequest({ utm: { ref: "Creator Name/2026" } }) as any,
      response as any,
    );

    expect(response.statusCode).toBe(200);
    expect(checkoutCreateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        metadata: expect.objectContaining({ ref: "creator-name-2026" }),
      }),
    );
  });

  it("sends active bearer subscribers to the app portal return", async () => {
    profileResponse.data = {
      id: "bearer-user",
      email: "owner@example.com",
      stripe_customer_id: "cus_owner",
      stripe_subscription_id: "sub_owner",
      subscription_status: "active",
      subscription_tier: "starter",
    };
    const checkoutModule =
      await import("../../../api/stripe/create-checkout.js");
    const handler = checkoutModule.default as any;
    const response = createResponse();

    await handler(mobileRequest({ tier: "pro" }) as any, response as any);

    expect(response.statusCode).toBe(200);
    expect(response.body).toEqual({
      url: "https://billing.stripe.com/session/test",
      mode: "portal",
      reason: "existing_active_subscription",
    });
    expect(portalCreateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        customer: "cus_owner",
        return_url: "https://autolister.app/app?checkout=manage",
        flow_data: {
          type: "subscription_update",
          subscription_update: { subscription: "sub_owner" },
        },
      }),
    );
    expect(checkoutCreateMock).not.toHaveBeenCalled();
  });

  it("fails closed on a transient checkout customer lookup error", async () => {
    profileResponse.data = {
      id: "bearer-user",
      email: "owner@example.com",
      stripe_customer_id: "cus_owner",
      stripe_subscription_id: "sub_owner",
      subscription_status: "active",
      subscription_tier: "starter",
    };
    customerRetrieveMock.mockRejectedValueOnce(new Error("Stripe timeout"));
    const checkoutModule =
      await import("../../../api/stripe/create-checkout.js");
    const handler = checkoutModule.default as any;
    const response = createResponse();

    await handler(mobileRequest({ tier: "pro" }) as any, response as any);

    expect(response.statusCode).toBe(500);
    expect(customerCreateMock).not.toHaveBeenCalled();
    expect(checkoutCreateMock).not.toHaveBeenCalled();
    expect(portalCreateMock).not.toHaveBeenCalled();
  });

  it.each([
    ["resource_missing", { code: "resource_missing" }],
    ["deleted customer", { id: "cus_owner", deleted: true }],
  ])(
    "recovers from a confirmed missing checkout customer: %s",
    async (_name, result) => {
      profileResponse.data = {
        id: "bearer-user",
        email: "owner@example.com",
        stripe_customer_id: "cus_owner",
        stripe_subscription_id: null,
        subscription_status: "free",
        subscription_tier: "free",
      };
      if ("code" in result) {
        customerRetrieveMock.mockRejectedValueOnce(result);
      } else {
        customerRetrieveMock.mockResolvedValueOnce(result);
      }
      const checkoutModule =
        await import("../../../api/stripe/create-checkout.js");
      const handler = checkoutModule.default as any;
      const response = createResponse();

      await handler(mobileRequest() as any, response as any);

      expect(response.statusCode).toBe(200);
      expect(customerCreateMock).toHaveBeenCalledWith(
        expect.objectContaining({ email: "owner@example.com" }),
        expect.objectContaining({
          idempotencyKey:
            "mobile-web-customer:bearer-user:replacement:cus_owner",
        }),
      );
      expect(checkoutCreateMock).toHaveBeenCalled();
    },
  );

  it("uses a distinct replacement key for a deleted stored customer", async () => {
    profileResponse.data = {
      id: "bearer-user",
      email: "owner@example.com",
      stripe_customer_id: "cus_deleted",
      stripe_subscription_id: null,
      subscription_status: "free",
      subscription_tier: "free",
    };
    customerRetrieveMock.mockResolvedValueOnce({
      id: "cus_deleted",
      deleted: true,
    });
    const checkoutModule =
      await import("../../../api/stripe/create-checkout.js");
    const handler = checkoutModule.default as any;
    const response = createResponse();

    await handler(mobileRequest() as any, response as any);

    expect(response.statusCode).toBe(200);
    expect(customerCreateMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        idempotencyKey:
          "mobile-web-customer:bearer-user:replacement:cus_deleted",
      }),
    );
    expect(customerCreateMock.mock.calls[0][1]).not.toEqual({
      idempotencyKey: "mobile-web-customer:bearer-user",
    });
  });

  it("uses a stable replacement key for a resource-missing stored customer", async () => {
    profileResponse.data = {
      id: "bearer-user",
      email: "owner@example.com",
      stripe_customer_id: "cus_missing",
      stripe_subscription_id: null,
      subscription_status: "free",
      subscription_tier: "free",
    };
    customerRetrieveMock.mockRejectedValueOnce({ code: "resource_missing" });
    const checkoutModule =
      await import("../../../api/stripe/create-checkout.js");
    const handler = checkoutModule.default as any;
    const response = createResponse();

    await handler(mobileRequest() as any, response as any);

    expect(response.statusCode).toBe(200);
    expect(customerCreateMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        idempotencyKey:
          "mobile-web-customer:bearer-user:replacement:cus_missing",
      }),
    );
  });

  it.each(["mobile", "extension"])(
    "brands %s subscriptions without payment-only parameters",
    async (client) => {
      const { default: handler } =
        await import("../../../api/stripe/create-checkout.js");
      const response = createResponse();
      await (handler as any)(
        client === "mobile"
          ? mobileRequest()
          : extensionRequest({ email: "owner@example.com" }),
        response,
      );
      expect(response.statusCode).toBe(200);
      const params = checkoutCreateMock.mock.calls[0][0];
      expect(params.mode).toBe("subscription");
      expect(params.branding_settings).toEqual({
        display_name: "AutoLister AI",
      });
      expect(params.payment_intent_data).toBeUndefined();
    },
  );

  it("brands extension credit payments without changing their pack or ownership", async () => {
    const { default: handler } =
      await import("../../../api/stripe/create-credit-checkout.js");
    const response = createResponse();
    await (handler as any)(
      extensionRequest({ email: "owner@example.com", packId: "credits_50" }),
      response,
    );
    expect(response.statusCode).toBe(200);
    expect(authGetUserMock).not.toHaveBeenCalled();
    expect(checkoutCreateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        mode: "payment",
        branding_settings: { display_name: "AutoLister AI" },
        payment_intent_data: expect.objectContaining({
          statement_descriptor_suffix: "AUTOLISTER",
        }),
        line_items: [{ price: "price_1USy3OP5rNq9hGDSeMkhzX64", quantity: 1 }],
        metadata: expect.objectContaining({
          profile_id: "bearer-user",
          pack_id: "credits_50",
          credits: "50",
        }),
      }),
    );
  });

  it("keeps extension checkout email ownership and metadata unchanged", async () => {
    process.env.MOBILE_WEB_APP_ENABLED = "false";
    profileResponse.data = {
      id: "extension-profile",
      stripe_customer_id: "cus_existing",
      stripe_subscription_id: null,
      subscription_status: "free",
      subscription_tier: "free",
    };
    const checkoutModule =
      await import("../../../api/stripe/create-checkout.js");
    const handler = checkoutModule.default as any;
    const response = createResponse();

    await handler(
      extensionRequest({
        email: "extension@example.com",
        source: "auto_lister_extension",
      }) as any,
      response as any,
    );

    expect(response.statusCode).toBe(200);
    expect(authGetUserMock).not.toHaveBeenCalled();
    expect(checkoutCreateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        metadata: expect.objectContaining({ source: "auto_lister_extension" }),
      }),
    );
    expect(
      checkoutCreateMock.mock.calls.at(-1)?.[0].metadata,
    ).not.toHaveProperty("ref");
  });

  it("lets existing extension clients open Stripe sign-in without linking a billing account by email", async () => {
    process.env.MOBILE_WEB_APP_ENABLED = "false";
    profileResponse.data = {
      id: "extension-profile",
      stripe_customer_id: "cus_existing",
      stripe_subscription_id: null,
      subscription_status: "active",
      subscription_tier: "pro",
    };

    const portalModule = await import("../../../api/stripe/create-portal.js");
    const handler = portalModule.default as any;
    const response = createResponse();

    await handler(
      {
        method: "POST",
        headers: {},
        body: { email: "extension@example.com" },
      } as any,
      response as any,
    );

    expect(response.statusCode).toBe(200);
    expect(response.body).toEqual({
      url: "https://billing.stripe.com/p/login/eVqfZj3so5PE3lwcmdenS00",
    });
    expect(fromMock).not.toHaveBeenCalled();
    expect(authGetUserMock).not.toHaveBeenCalled();
    expect(portalCreateMock).not.toHaveBeenCalled();
  });

  it("creates a bearer-owned portal session without trusting body email", async () => {
    profileResponse.data = {
      id: "bearer-user",
      email: "owner@example.com",
      stripe_customer_id: "cus_owner",
      stripe_subscription_id: "sub_owner",
      subscription_status: "active",
      subscription_tier: "starter",
    };
    const portalModule = await import("../../../api/stripe/create-portal.js");
    const handler = portalModule.default as any;
    const response = createResponse();

    await handler(
      {
        method: "POST",
        headers: {
          authorization: "Bearer token",
          "x-autolister-client": "mobile_web",
          origin: "https://autolister.app",
        },
        body: { email: "attacker@example.com" },
      } as any,
      response as any,
    );

    expect(response.statusCode).toBe(200);
    expect(subscriptionRetrieveMock).toHaveBeenCalledWith("sub_owner");
    expect(portalCreateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        customer: "cus_owner",
        return_url: "https://autolister.app/app?checkout=manage",
      }),
    );
    expect(queryBuilders[0].ilike).not.toHaveBeenCalledWith(
      "email",
      "attacker@example.com",
    );
  });

  it("opens billing for a verified extension session even with mobile web disabled", async () => {
    process.env.MOBILE_WEB_APP_ENABLED = "false";
    profileResponse.data = {
      id: "bearer-user",
      email: "owner@example.com",
      stripe_customer_id: "cus_owner",
      stripe_subscription_id: "sub_owner",
    };
    const { default: handler } =
      await import("../../../api/stripe/create-portal.js");
    const response = createResponse();
    await (handler as any)(
      {
        method: "POST",
        headers: { authorization: "Bearer token" },
        body: { email: "other@example.com" },
      },
      response,
    );
    expect(response.statusCode).toBe(200);
    expect(authGetUserMock).toHaveBeenCalled();
    expect(portalCreateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        customer: "cus_owner",
        return_url: "https://autolister.app/pricing",
      }),
    );
    expect(portalCreateMock.mock.calls[0][0]).not.toHaveProperty("flow_data");
  });

  it("uses Stripe sign-in when a stored customer belongs to a different billing email", async () => {
    profileResponse.data = {
      id: "bearer-user",
      email: "owner@example.com",
      stripe_customer_id: "cus_old",
      stripe_subscription_id: null,
    };
    customerRetrieveMock.mockResolvedValue({
      id: "cus_old",
      email: "other@example.com",
    });
    const { default: handler } =
      await import("../../../api/stripe/create-portal.js");
    const response = createResponse();
    await (handler as any)(
      {
        method: "POST",
        headers: {
          authorization: "Bearer token",
          "x-autolister-client": "mobile_web",
        },
      },
      response,
    );
    expect(response.body).toEqual({
      url: "https://billing.stripe.com/p/login/eVqfZj3so5PE3lwcmdenS00",
    });
    expect(portalCreateMock).not.toHaveBeenCalled();
  });

  it.each([null, "other@example.com"])(
    "requires a matching verified sign-in email for a private portal (%s)",
    async (email) => {
      authGetUserMock.mockResolvedValue({
        data: {
          user: {
            id: "bearer-user",
            email: email || "owner@example.com",
            email_confirmed_at: email && "2026-06-01T00:00:00Z",
          },
        },
        error: null,
      });
      profileResponse.data = {
        id: "bearer-user",
        email: "owner@example.com",
        stripe_customer_id: "cus_owner",
        stripe_subscription_id: "sub_owner",
      };
      const { default: handler } =
        await import("../../../api/stripe/create-portal.js");
      const response = createResponse();
      await (handler as any)(
        { method: "POST", headers: { authorization: "Bearer token" } },
        response,
      );
      expect(response.body).toEqual({
        url: "https://billing.stripe.com/p/login/eVqfZj3so5PE3lwcmdenS00",
      });
      expect(portalCreateMock).not.toHaveBeenCalled();
    },
  );

  it("fails closed on a transient portal customer lookup error", async () => {
    profileResponse.data = {
      id: "bearer-user",
      email: "owner@example.com",
      stripe_customer_id: "cus_owner",
      stripe_subscription_id: null,
      subscription_status: "free",
      subscription_tier: "free",
    };
    customerRetrieveMock.mockRejectedValueOnce(new Error("Stripe timeout"));
    const portalModule = await import("../../../api/stripe/create-portal.js");
    const handler = portalModule.default as any;
    const response = createResponse();

    await handler(mobileRequest() as any, response as any);

    expect(response.statusCode).toBe(500);
    expect(portalCreateMock).not.toHaveBeenCalled();
  });

  it.each([
    ["resource_missing", { code: "resource_missing" }],
    ["deleted customer", { id: "cus_owner", deleted: true }],
  ])(
    "does not trust a confirmed missing portal customer: %s",
    async (_name, result) => {
      profileResponse.data = {
        id: "bearer-user",
        email: "owner@example.com",
        stripe_customer_id: "cus_owner",
        stripe_subscription_id: null,
        subscription_status: "free",
        subscription_tier: "free",
      };
      if ("code" in result) {
        customerRetrieveMock.mockRejectedValueOnce(result);
      } else {
        customerRetrieveMock.mockResolvedValueOnce(result);
      }
      const portalModule = await import("../../../api/stripe/create-portal.js");
      const handler = portalModule.default as any;
      const response = createResponse();

      await handler(mobileRequest() as any, response as any);

      expect(response.statusCode).toBe(400);
      expect(portalCreateMock).not.toHaveBeenCalled();
    },
  );

  it("does not create checkout when linking a new customer fails", async () => {
    profileResponse.data = {
      id: "bearer-user",
      email: "owner@example.com",
      stripe_customer_id: null,
      stripe_subscription_id: null,
      subscription_status: "free",
      subscription_tier: "free",
    };
    profileUpdateResponse.error = { message: "database unavailable" };
    const checkoutModule =
      await import("../../../api/stripe/create-checkout.js");
    const handler = checkoutModule.default as any;
    const response = createResponse();

    await handler(mobileRequest() as any, response as any);

    expect(response.statusCode).toBe(500);
    expect(customerCreateMock).toHaveBeenCalledTimes(1);
    expect(checkoutCreateMock).not.toHaveBeenCalled();
  });

  it("retries an initial no-customer profile with the same idempotency key", async () => {
    profileResponse.data = {
      id: "bearer-user",
      email: "owner@example.com",
      stripe_customer_id: null,
      stripe_subscription_id: null,
      subscription_status: "free",
      subscription_tier: "free",
    };
    const customersByKey = new Map<string, { id: string }>();
    customerCreateMock.mockImplementation(
      async (_params: unknown, options: { idempotencyKey?: string } = {}) => {
        const key = options.idempotencyKey || "";
        const existing = customersByKey.get(key);
        if (existing) return existing;
        const customer = { id: `cus_retry_${customersByKey.size + 1}` };
        customersByKey.set(key, customer);
        return customer;
      },
    );
    profileUpdateResponse.error = { message: "database unavailable" };
    const checkoutModule =
      await import("../../../api/stripe/create-checkout.js");
    const handler = checkoutModule.default as any;
    const firstResponse = createResponse();

    await handler(mobileRequest() as any, firstResponse as any);

    profileUpdateResponse.error = null;
    const secondResponse = createResponse();
    await handler(mobileRequest() as any, secondResponse as any);

    expect(firstResponse.statusCode).toBe(500);
    expect(secondResponse.statusCode).toBe(200);
    expect(customerCreateMock).toHaveBeenCalledTimes(2);
    expect(customerCreateMock.mock.calls[0][1]).toEqual({
      idempotencyKey: "mobile-web-customer:bearer-user",
    });
    expect(customerCreateMock.mock.calls[1][1]).toEqual({
      idempotencyKey: "mobile-web-customer:bearer-user",
    });
    expect(checkoutCreateMock).toHaveBeenCalledTimes(1);
  });

  it("reuses one replacement key across persistence retries", async () => {
    profileResponse.data = {
      id: "bearer-user",
      email: "owner@example.com",
      stripe_customer_id: "cus_deleted",
      stripe_subscription_id: null,
      subscription_status: "free",
      subscription_tier: "free",
    };
    customerRetrieveMock.mockRejectedValue({ code: "resource_missing" });
    const customersByKey = new Map<string, { id: string }>();
    customerCreateMock.mockImplementation(
      async (_params: unknown, options: { idempotencyKey?: string } = {}) => {
        const key = options.idempotencyKey || "";
        const existing = customersByKey.get(key);
        if (existing) return existing;
        const customer = { id: `cus_replacement_${customersByKey.size + 1}` };
        customersByKey.set(key, customer);
        return customer;
      },
    );
    profileUpdateResponse.error = { message: "database unavailable" };
    const checkoutModule =
      await import("../../../api/stripe/create-checkout.js");
    const handler = checkoutModule.default as any;
    const firstResponse = createResponse();

    await handler(mobileRequest() as any, firstResponse as any);

    profileUpdateResponse.error = null;
    const secondResponse = createResponse();
    await handler(mobileRequest() as any, secondResponse as any);

    const expectedKey =
      "mobile-web-customer:bearer-user:replacement:cus_deleted";
    expect(firstResponse.statusCode).toBe(500);
    expect(secondResponse.statusCode).toBe(200);
    expect(customerCreateMock).toHaveBeenCalledTimes(2);
    expect(customerCreateMock.mock.calls[0][1]).toEqual({
      idempotencyKey: expectedKey,
    });
    expect(customerCreateMock.mock.calls[1][1]).toEqual({
      idempotencyKey: expectedKey,
    });
    expect(checkoutCreateMock).toHaveBeenCalledTimes(1);
  });

  it("advances the replacement key when a replacement customer is later deleted", async () => {
    profileResponse.data = {
      id: "bearer-user",
      email: "owner@example.com",
      stripe_customer_id: "cus_original",
      stripe_subscription_id: null,
      subscription_status: "free",
      subscription_tier: "free",
    };
    customerRetrieveMock.mockResolvedValueOnce({
      id: "cus_original",
      deleted: true,
    });
    customerCreateMock.mockResolvedValueOnce({ id: "cus_replacement" });
    const checkoutModule =
      await import("../../../api/stripe/create-checkout.js");
    const handler = checkoutModule.default as any;
    const firstResponse = createResponse();

    await handler(mobileRequest() as any, firstResponse as any);

    profileResponse.data = {
      id: "bearer-user",
      email: "owner@example.com",
      stripe_customer_id: "cus_replacement",
      stripe_subscription_id: null,
      subscription_status: "free",
      subscription_tier: "free",
    };
    customerRetrieveMock.mockResolvedValueOnce({
      id: "cus_replacement",
      deleted: true,
    });
    customerCreateMock.mockResolvedValueOnce({ id: "cus_replacement_2" });
    const secondResponse = createResponse();

    await handler(mobileRequest() as any, secondResponse as any);

    expect(firstResponse.statusCode).toBe(200);
    expect(secondResponse.statusCode).toBe(200);
    expect(customerCreateMock.mock.calls[0][1]).toEqual({
      idempotencyKey:
        "mobile-web-customer:bearer-user:replacement:cus_original",
    });
    expect(customerCreateMock.mock.calls[1][1]).toEqual({
      idempotencyKey:
        "mobile-web-customer:bearer-user:replacement:cus_replacement",
    });
    expect(customerCreateMock.mock.calls[0][1]).not.toEqual(
      customerCreateMock.mock.calls[1][1],
    );
  });
});
