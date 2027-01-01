import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import handler from "../../../api/admin/index.js";

vi.hoisted(() => vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_example"));
const { retrieve, customer, from, audit, send } = vi.hoisted(() => ({
  retrieve: vi.fn(),
  customer: vi.fn(),
  from: vi.fn(),
  audit: vi.fn(),
  send: vi.fn(),
}));
vi.mock("stripe", () => ({
  default: class {
    subscriptions = { retrieve, list: async () => ({ data: [] }) };
    customers = { retrieve: customer, list: async () => ({ data: [] }) };
    invoices = { list: async () => ({ data: [] }) };
  },
}));
vi.mock("resend", () => ({
  Resend: class {
    emails = { send };
  },
}));
vi.mock("../../../utils/supabaseClient", () => ({ supabase: { from } }));
vi.mock("../../../utils/billingEvents", () => ({
  logAdminBillingAction: audit,
}));

describe("private billing preview of the renewal stopped notice", () => {
  const email = "customer@example.com";
  const subscription = {
    id: "sub_active",
    customer: "cus_owner",
    status: "active",
    cancel_at_period_end: false,
    items: { data: [{ current_period_end: 1801456429 }] },
    metadata: {},
  };
  beforeEach(() => {
    vi.stubEnv("ADMIN_SECRET", "test_admin");
    vi.clearAllMocks();
    retrieve.mockResolvedValue(subscription);
    customer.mockResolvedValue({
      email,
      id: "cus_owner",
      address: { country: "FI" },
    });
    from.mockImplementation((table: string) => {
      if (table !== "profiles") throw Error("No writes or new reads expected");
      return {
        select: () => ({
          ilike: () => ({
            limit: async () => ({
              data: [
                {
                  email,
                  id: "account",
                  stripe_customer_id: "cus_owner",
                  stripe_subscription_id: subscription.id,
                },
              ],
            }),
          }),
        }),
      };
    });
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });
  async function check(
    authorization = "Bearer test_admin",
    preview: string | null = subscription.id,
  ) {
    const res: any = {
      setHeader: vi.fn(),
      status: vi.fn().mockReturnThis(),
      json: vi.fn().mockReturnThis(),
    };
    await handler(
      {
        method: "GET",
        headers: { authorization, host: "localhost" },
        query: {
          action: "billing-inspect",
          email,
          ...(preview ? { preview_renewal_stop: preview } : {}),
        },
      } as any,
      res,
    );
    return {
      code: res.status.mock.calls[0][0],
      body: res.json.mock.calls[0][0],
      headers: res.setHeader,
    };
  }
  it("uses the same payload as the webhook with no queue, send, or address in the audit", async () => {
    const result = await check();
    expect(result.code).toBe(200);
    expect(result.headers).toHaveBeenCalledWith(
      "Cache-Control",
      "private, no-store",
    );
    const { cancellationNotice } =
      await import("../../../utils/billingNotices.js");
    const rendered = cancellationNotice(
      {
        type: "customer.subscription.updated",
        data: {
          object: { ...subscription, cancel_at_period_end: true },
          previous_attributes: { cancel_at_period_end: false },
        },
      } as any,
      email,
      { id: "cus_owner", email, address: { country: "FI" } } as any,
    );
    expect(result.body.renewal_stop_preview).toEqual(rendered?.payload);
    expect(result.body.renewal_stop_preview.html).toContain(
      "Your subscription will not renew. You’ll retain access until 1 February 2027 at 06:33 (Helsinki time).",
    );
    expect(result.body.renewal_stop_preview.html).not.toMatch(
      /refund|statutory rights/i,
    );
    expect(customer).toHaveBeenCalledWith("cus_owner", {
      expand: ["invoice_settings.default_payment_method"],
    });
    expect(retrieve).toHaveBeenCalledWith(subscription.id, {
      expand: ["default_payment_method"],
    });
    expect(send).not.toHaveBeenCalled();
    expect(from).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(audit.mock.calls)).not.toContain("Helsinki");
  });
  it("does not bypass authentication on localhost or preview an unrelated subscription", async () => {
    expect((await check("")).code).toBe(401);
    expect(from).not.toHaveBeenCalled();
    expect((await check(undefined, "sub_other")).code).toBe(409);
    expect(customer).not.toHaveBeenCalled();
    expect(retrieve).not.toHaveBeenCalledWith("sub_other", expect.anything());
  });
  it("leaves ordinary billing inspection unchanged", async () => {
    const result = await check(undefined, null);
    expect(result.code).toBe(200);
    expect(result.body).not.toHaveProperty("renewal_stop_preview");
    expect(customer).not.toHaveBeenCalled();
  });
  it("requires a matching Stripe customer address", async () => {
    customer.mockResolvedValue({
      id: "cus_owner",
      email: "another@example.com",
    });
    expect((await check()).code).toBe(409);
    expect(send).not.toHaveBeenCalled();
  });
  it("does not preview renewals which are already off", async () => {
    retrieve.mockResolvedValue({ ...subscription, cancel_at_period_end: true });
    expect((await check()).code).toBe(409);
  });
});
