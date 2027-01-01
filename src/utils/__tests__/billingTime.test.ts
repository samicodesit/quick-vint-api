import { describe, it, expect } from "vitest";
import {
  formatAccessEnd,
  subscriptionTimeZone,
} from "../../../utils/billingTime";

describe("access end in customer time", () => {
  const end = 1801456429;
  it("uses Helsinki winter time and follows daylight saving at the end instant", () => {
    const customer = { address: { country: "FI" } };
    expect(formatAccessEnd(end, customer)).toBe(
      "1 February 2027 at 06:33 (Helsinki time)",
    );
    expect(
      formatAccessEnd(Date.parse("2027-07-01T04:33:49Z") / 1000, customer),
    ).toBe("1 July 2027 at 07:33 (Helsinki time)");
  });
  it("uses the customer's zone over a checkout or address, with local date rollover", () => {
    expect(
      formatAccessEnd(
        end,
        {
          metadata: { time_zone: "America/Los_Angeles" },
          address: { country: "FI" },
        },
        { metadata: { checkout_time_zone: "Europe/Paris" } },
      ),
    ).toBe("31 January 2027 at 20:33 (Los Angeles time)");
    expect(
      formatAccessEnd(
        end,
        { address: { country: "US" } },
        { metadata: { checkout_time_zone: "America/New_York" } },
      ),
    ).toBe("31 January 2027 at 23:33 (New York time)");
  });
  it("handles fractional offsets, aliases, and a default payment address", () => {
    expect(
      formatAccessEnd(end, {
        invoice_settings: {
          default_payment_method: {
            billing_details: { address: { country: "IN" } },
          },
        },
      }),
    ).toBe("1 February 2027 at 10:03 (Kolkata time)");
    expect(
      formatAccessEnd(end, { metadata: { timezone: "Asia/Kathmandu" } }),
    ).toBe("1 February 2027 at 10:18 (Kathmandu time)");
  });
  it("allows explicit zones and uses the address when a hint is invalid", () => {
    expect(subscriptionTimeZone("Europe/Helsinki")).toEqual({
      subscription_data: {
        metadata: { checkout_time_zone: "Europe/Helsinki" },
      },
    });
    for (const bad of [
      "UTC+2",
      "<img>",
      null,
      {},
      "Not/A_City",
      "EST",
      "+02:00",
      " ".repeat(600),
    ]) {
      expect(subscriptionTimeZone(bad)).toEqual({});
    }
    expect(
      formatAccessEnd(end, {
        address: { country: "nl" },
        metadata: { timezone: "<script>" },
      }),
    ).toContain("05:33 (Amsterdam time)");
  });
  it("does not assume the first zone in countries with different offsets", () => {
    for (const country of ["US", "CA", "ES", "XX", "", "en-US"]) {
      expect(formatAccessEnd(end, { address: { country } })).toBe(
        "1 February 2027 at 04:33 UTC",
      );
    }
    expect(formatAccessEnd(end)).toBe("1 February 2027 at 04:33 UTC");
    expect(
      formatAccessEnd(end, { address: { country: "US", city: "New York" } }),
    ).toContain("23:33 (New York time)");
    expect(formatAccessEnd(end, { address: { country: "DE" } })).toContain(
      "05:33",
    );
    expect(
      formatAccessEnd(end, {
        address: { country: "ES", postal_code: "35001" },
      }),
    ).toContain("04:33 (Canary Islands time)");
    expect(
      formatAccessEnd(end, {
        address: { country: "ES", postal_code: "08001" },
      }),
    ).toContain("05:33 (Madrid time)");
    expect(
      formatAccessEnd(end, {
        address: { country: "PT", postal_code: "9500-123" },
      }),
    ).toContain("03:33 (Azores time)");
  });
  it("uses unambiguous state codes but never assigns a whole split state to one zone", () => {
    expect(
      formatAccessEnd(end, {
        address: { country: "US", state: "CA", city: "San Francisco" },
      }),
    ).toContain("31 January 2027 at 20:33 (Los Angeles time)");
    expect(
      formatAccessEnd(end, { address: { country: "US", state: "FL" } }),
    ).toContain("04:33 UTC");
    expect(
      formatAccessEnd(end, {
        address: { country: "US", state: "NC", city: "Denver" },
      }),
    ).toContain("23:33 (New York time)");
  });
  it("never substitutes a card country or an unrelated payment address", () => {
    expect(
      formatAccessEnd(
        end,
        { address: { country: "US" } },
        {
          default_payment_method: {
            billing_details: { address: { country: "FI" } },
          },
        },
      ),
    ).toContain("04:33 UTC");
    expect(
      formatAccessEnd(end, {}, { default_payment_method: "pm_1" }),
    ).toContain("04:33 UTC");
  });
});
