import { describe, expect, it } from "vitest";
import {
  getPricingDisplay,
  getPricingGuideCopy,
  getPricingTermsCopy,
  getPublicPricingDisplayMode,
} from "../pricingDisplay.js";

describe("public pricing display", () => {
  it("uses the localized lifetime allowance without changing the free quota", () => {
    const labels = {
      listingsPerDay: "/ Tag",
      listingsPerMonth: "/ Monat",
      noDailyLimit: "Kein Tageslimit",
      lifetimeListings: "Anzeigen insgesamt",
    };
    expect(getPricingDisplay("current", labels).limits).toMatchObject({
      freePrimaryValue: "1",
      freePrimaryLabel: " Anzeigen insgesamt",
    });
    expect(getPricingDisplay().limits.freePrimaryLabel).toBe(
      " lifetime listings",
    );
  });
  it("defaults to current display mode", () => {
    expect(getPublicPricingDisplayMode()).toBe("current");
    expect(getPricingDisplay().limits).toMatchObject({
      freePrimaryValue: "1",
      freeSecondaryText: null,
      starterDaily: "No Daily Limit",
      proMonthly: "250",
      businessDaily: "60",
    });
  });

  it("returns current display copy unless legacy is explicitly enabled", () => {
    expect(getPublicPricingDisplayMode("current")).toBe("current");
    expect(getPricingDisplay("current").limits).toMatchObject({
      freePrimaryValue: "1",
      freeSecondaryText: null,
      starterMonthly: "25",
      businessDaily: "60",
    });
    expect(getPricingDisplay("current").creditPack).toMatchObject({
      credits: 10,
      priceLabel: "€2.99",
    });
  });

  it("keeps legacy display available for explicit compatibility mode", () => {
    expect(getPublicPricingDisplayMode("legacy")).toBe("legacy");
    expect(getPricingDisplay("legacy").limits).toMatchObject({
      freePrimaryValue: "2",
      starterDaily: "15",
      proMonthly: "800",
      businessDaily: "No Daily Limit",
    });
  });

  it("shares terms and guide copy from the same mode decision", () => {
    expect(getPricingTermsCopy("legacy")).toMatchObject({
      free: "2 listings per day, 8 listings per month",
      business: "No daily limit, 1,500 per month",
    });
    expect(getPricingGuideCopy("current")).toMatchObject({
      freePricingCopy: "1 free listing",
      paidPricingCopy:
        "25 credits per month on Starter or 250 on Pro, with extra credits on annual plans",
    });
  });
});
