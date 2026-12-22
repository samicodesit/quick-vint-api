import { describe, expect, it } from "vitest";
import { getMobilePaywall } from "../paywallPolicy";
import type { MobileUsage } from "../generationClient";

const usage = (tier: string, blockedReason: string): MobileUsage => ({
  plan: { tier },
  canGenerate: false,
  blockedReason,
});

describe("extension-compatible web paywall rules", () => {
  const subscriber = {
    plan: { tier: "starter", isPaid: true },
    canGenerate: true,
  };
  it("keeps plan links separate from pack links for subscribers", () => {
    expect(getMobilePaywall(subscriber, "plans")).toMatchObject({
      options: ["manage"],
      portalAction: "Manage plan",
    });
    expect(getMobilePaywall(subscriber, "credits")?.options).toContain(
      "credit_pack",
    );
    expect(getMobilePaywall({ canGenerate: true }, "plans")?.options).toContain(
      "pro",
    );
  });
  it.each(["plans", "credits"])(
    "prioritizes failed payment over %s links",
    (requested) => {
      expect(
        getMobilePaywall(
          {
            ...subscriber,
            canGenerate: false,
            blockedReason: "payment_required",
          },
          requested,
        ),
      ).toMatchObject({ options: ["manage"], portalAction: "Update payment" });
    },
  );
  it("localizes the whole paused-account message in Dutch", () => {
    const result = getMobilePaywall(
      usage("free", "account_paused"),
      undefined,
      "nl-NL",
    );
    expect(result?.title).toBe("Doorgaan met een betaalde optie");
    expect(result?.message).toContain("gratis proefperiode");
    expect(result?.trust).toContain("ondersteuning");
    expect(result?.support).toBe(true);
  });
  it("localizes payment recovery and paid quota messages in French", () => {
    expect(
      getMobilePaywall(usage("pro", "payment_required"), undefined, "fr-FR")
        ?.title,
    ).toBe("Mettre à jour votre paiement");
    expect(
      getMobilePaywall(usage("pro", "daily_limit"), undefined, "fr-FR")?.title,
    ).toBe("Limite quotidienne atteinte");
  });
  it("offers all paid plans and a one-time pack after the free trial", () => {
    expect(
      getMobilePaywall(usage("free", "free_lifetime_limit")),
    ).toMatchObject({
      title: "Your free listing is used",
      options: ["starter", "pro", "credit_pack"],
    });
  });
  it("uses the requested billing language for the free-limit explanation", () => {
    expect(
      getMobilePaywall(
        usage("free", "free_lifetime_limit"),
        undefined,
        "fr-FR",
      ),
    ).toMatchObject({
      title: "Annonce gratuite utilisée",
      message:
        "Choisissez un forfait ou achetez des crédits sans abonnement pour continuer.",
    });
    expect(
      getMobilePaywall(
        usage("free", "free_lifetime_limit"),
        undefined,
        "unknown",
      )?.title,
    ).toBe("Your free listing is used");
  });
  it.each(["daily_limit", "monthly_limit"])(
    "tailors %s to the current paid tier",
    (code) => {
      expect(getMobilePaywall(usage("starter", code))?.options).toEqual([
        "pro",
        "credit_pack",
      ]);
      expect(getMobilePaywall(usage("pro", code))?.options).toEqual([
        "credit_pack",
      ]);
      expect(getMobilePaywall(usage("business", code))?.options).toEqual([
        "credit_pack",
        "support",
      ]);
    },
  );
  it("keeps paid continuation and account review available for duplicate-trial pauses", () => {
    expect(getMobilePaywall(usage("free", "account_paused"))).toMatchObject({
      title: "Continue with a paid option",
      options: ["starter", "pro", "credit_pack"],
      support: true,
    });
  });
  it("routes a payment failure to existing billing instead of selling another subscription", () => {
    expect(
      getMobilePaywall(usage("free", "payment_required"))?.options,
    ).toEqual(["manage"]);
  });
  it("preserves the extension's Starter recommendation for legacy recurring free limits", () => {
    expect(
      getMobilePaywall({
        ...usage("free", "monthly_limit"),
        nextTier: "starter",
      })?.options,
    ).toEqual(["starter"]);
  });
  it.each([
    "burst_limit",
    "service_unavailable",
    "auth_required",
    "account_inactive",
    "generation_commit_pending",
    "unknown",
  ])("does not sell access for %s", (code) => {
    expect(getMobilePaywall(usage("free", code))).toBeNull();
  });
  it("does not infer exhausted quota from a zero minute allowance or missing reason", () => {
    expect(
      getMobilePaywall({
        plan: { tier: "free" },
        canGenerate: false,
        remaining: { minute: 0, generations: 0 },
      }),
    ).toBeNull();
    expect(
      getMobilePaywall({
        ...usage("free", "free_lifetime_limit"),
        canGenerate: true,
      }),
    ).toBeNull();
  });
  it("shows only plans that unlock paid tone controls", () => {
    expect(getMobilePaywall({ canGenerate: true }, "feature")?.options).toEqual(
      ["pro"],
    );
  });
});
