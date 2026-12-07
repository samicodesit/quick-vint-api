import { describe, expect, it, vi } from "vitest";
vi.mock("../../../utils/supabaseClient", () => ({ supabase: {} }));
import { classifyHomepagePayment } from "../../../utils/homepageRedesignPayments";

const row = {
  stripe_event_created_at: "2026-12-07T10:00:00Z",
  event_type: "invoice.payment_succeeded",
  stripe_subscription_id: "sub_1",
  status: "paid",
  live: true,
  amount_paid: 399,
  amount_total: null,
  payment_status: null,
  purchase_type: null,
};

describe("homepage payment evidence", () => {
  it("uses a positive live subscription payment, not a Stripe activation, zero invoice or out-of-band marker", () => {
    expect(classifyHomepagePayment(row, "account")?.kind).toBe("subscription");
    for (const changes of [
      { event_type: "invoice.paid" },
      { amount_paid: 0 },
      { live: false },
      { stripe_subscription_id: null },
    ])
      expect(
        classifyHomepagePayment({ ...row, ...changes }, "account"),
      ).toBeNull();
  });

  it("counts completed and asynchronous credit packs only once payment is positive and paid", () => {
    const pack = {
      ...row,
      stripe_subscription_id: null,
      status: "complete",
      purchase_type: "credit_pack",
      amount_total: 599,
      payment_status: "paid",
      event_type: "checkout.session.async_payment_succeeded",
    };
    expect(classifyHomepagePayment(pack, "account")?.kind).toBe("pack");
    expect(
      classifyHomepagePayment(
        { ...pack, event_type: "checkout.session.completed" },
        "account",
      )?.kind,
    ).toBe("pack");
    expect(
      classifyHomepagePayment({ ...pack, payment_status: "unpaid" }, "account"),
    ).toBeNull();
    expect(
      classifyHomepagePayment({ ...pack, purchase_type: null }, "account"),
    ).toBeNull();
    expect(
      classifyHomepagePayment({ ...pack, amount_total: 0 }, "account"),
    ).toBeNull();
  });
});
