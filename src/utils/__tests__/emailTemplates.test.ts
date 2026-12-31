import { describe, expect, it } from "vitest";
import {
  BRAND,
  TEMPLATES,
  getPaidWelcomeTemplate,
  getTemplateIndex,
  wrapDirectReplyLayout,
  wrapTemplateLayout,
  el,
} from "../../../utils/emailTemplates";

describe("email templates", () => {
  it.each(Object.keys(TEMPLATES))(
    "brands %s and preserves its footer policy",
    (key) => {
      const template = TEMPLATES[key];
      const html = wrapTemplateLayout(
        template,
        template.body,
        "https://autolister.app/api/unsubscribe?token=test&source=mail",
      );
      expect(
        html.match(
          /src="https:\/\/autolister\.app\/home-listings\/arch-128\.png"/g,
        ),
      ).toHaveLength(1);
      expect(html).toContain(">AutoLister</td>");
      expect(html).toContain("#111315");
      expect(html).not.toMatch(/#(?:764ba2|4f46e5|c58af9|6d42c7|e9d5ff)/i);
      if (template.layout === "direct") {
        expect(html).not.toContain("Unsubscribe");
      } else {
        expect(html).toContain(
          'href="https://autolister.app/api/unsubscribe?token=test&amp;source=mail"',
        );
        expect(html).toContain(">Unsubscribe</a>");
      }
    },
  );

  it("keeps dynamic link and preview values as text", () => {
    const button = el.button(
      "Get <started>",
      "https://autolister.app/?x=1&y=2",
    );
    const html = wrapDirectReplyLayout(button, "Check <this> & that");
    expect(html).toContain(">Check &lt;this&gt; &amp; that</div>");
    expect(html).toContain('href="https://autolister.app/?x=1&amp;y=2"');
    expect(html).toContain(">Get &lt;started&gt;</a>");
  });

  it("omits an unknown statement name and shows an explicitly supplied one", () => {
    const billing = { policyVersion: "2026-10-28" };
    expect(getPaidWelcomeTemplate("pro", { billing }).body).not.toContain(
      "On your statement:",
    );
    expect(
      getPaidWelcomeTemplate("pro", {
        billing: { ...billing, statementDescriptor: "SAMISOFT" },
      }).body,
    ).toContain("On your statement: SAMISOFT");
  });
  it("keeps new confirmations useful first and preserves concise dated billing and withdrawal terms", () => {
    const template = getPaidWelcomeTemplate("pro", {
      billing: {
        policyVersion: "2026-10-28",
        initialCharge: { amountMinor: 999, currency: "eur" },
        recurringBase: { amountMinor: 999, currency: "eur" },
        discountDescription: "No introductory discount.",
        nextRenewalAt: "2026-11-28T12:00:00Z",
      },
    });
    expect(template.subject).toBe("Welcome to AutoLister Pro");
    expect(template.body.indexOf("25 listings per day")).toBeLessThan(
      template.body.indexOf("Amount paid"),
    );
    expect(template.body).toContain("Subscription details");
    expect(template.body).toContain("Next renewal");
    expect(template.body).toContain("€9.99/month");
    expect(template.body).toContain(`href="${BRAND.billingPortalUrl}"`);
    expect(template.body).toContain("Manage or cancel");
    expect(template.body).toContain("attached");
    expect(template.body).toContain('href="mailto:support@autolister.app"');
    expect(template.body).not.toContain("Model withdrawal form");
    for (const phrase of [
      "No introductory discount",
      "Base subscription price",
      "when this confirmation was prepared",
      "I'm here to help",
      "upgrade options",
    ])
      expect(template.body).not.toContain(phrase);
  });
  it("shows genuine discounts and conversion qualifications only when relevant", () => {
    const template = getPaidWelcomeTemplate("pro", {
      billing: {
        policyVersion: "2026-10-28",
        initialCharge: { amountMinor: 704, currency: "gbp" },
        recurringBase: { amountMinor: 999, currency: "eur" },
        discountDescription: "20% off the first invoice.",
        nextRenewalAt: "2026-11-28T12:00:00Z",
      },
    });
    expect(template.body).toContain("£7.04");
    expect(template.body).toContain("20% off the first invoice.");
    expect(template.body).toContain("before discounts");
    expect(template.body).toContain("exchange rate");
  });
  it("does not invite an already-canceled subscriber to start using an active plan", () => {
    const template = getPaidWelcomeTemplate("pro", {
      billing: {
        policyVersion: "2026-10-28",
        renewalStopped: true,
        accessEndsAt: "2026-10-28T12:00:00Z",
      },
    });
    expect(template.subject).toBe("Your AutoLister Pro subscription details");
    expect(template.body).not.toContain("click Generate");
    expect(template.body).not.toContain("plan is active");
    expect(template.body).toContain("Renewal stopped");
    expect(template.body).toContain(
      "Plan purchased: 25 listings per day and 250 per month",
    );
  });
  it("renders concise tier-specific paid welcome emails", () => {
    expect(getTemplateIndex().map((template) => template.key)).toContain(
      "starter_welcome_v1",
    );

    const starter = getPaidWelcomeTemplate("starter", {
      billing: {
        amountMinor: 399,
        currency: "eur",
        nextRenewalAt: "2026-10-13T00:00:00.000Z",
        statementDescriptor: "AUTOLISTER AI",
      },
    });
    expect(starter.subject).toBe("Your AutoLister Starter plan is active");
    expect(starter.body).toContain("10 listings per day and 75 per month");
    expect(starter.body).toContain("€3.99/month");
    expect(starter.body).toContain("Next renewal: 13 Oct 2026");
    expect(starter.body).toContain("On your card statement: AUTOLISTER AI");
    expect(starter.body).toContain(`href="${BRAND.billingPortalUrl}"`);
    expect(starter.body).toContain(
      `href="mailto:${BRAND.supportEmail}?subject=AutoLister%20AI%20style%20help"`,
    );
    expect(starter.body).not.toContain("everything still editable");
    expect(starter.body).not.toContain("reusable seller notes");
    expect(starter.body).toContain("upgrade options");

    const pro = getPaidWelcomeTemplate("pro");
    expect(pro.subject).toBe("Your AutoLister Pro plan is active");
    expect(pro.body).toContain("25 listings per day and 250 per month");
    expect(pro.body).toContain("Manage your subscription");
    expect(pro.body).toContain("upgrade options");

    expect(getTemplateIndex().map((template) => template.key)).toContain(
      "business_welcome_v1",
    );
    const business = getPaidWelcomeTemplate("business", {
      billing: {
        amountMinor: 1999,
        currency: "eur",
        nextRenewalAt: "2026-10-13T00:00:00.000Z",
        statementDescriptor: "AUTOLISTER AI",
      },
    });
    expect(business.subject).toBe("Your AutoLister Business plan is active");
    expect(business.body).toContain("Your Business plan is active.");
    expect(business.body).toContain("60 listings per day and 600 per month");
    expect(business.body).toContain("Want listings to sound like your shop?");
    expect(business.body).toContain(
      "Email me an example or the details you want included.",
    );
    expect(business.body).toContain(
      "Need higher limits? Tell me about how many listings you make.",
    );
    expect(business.body).toContain("Founder, AutoLister");
    expect(business.body).toContain("€19.99/month");
    expect(business.body).toContain("Next renewal: 13 Oct 2026");
    expect(business.body).toContain("Manage your subscription");
    expect(business.body).not.toContain("upgrade options");
    expect(business.body).not.toContain("reusable seller notes");
    expect(business.body).not.toContain("everything still editable");
    expect(business.body).not.toContain("Welcome to AutoLister AI Business.");
    expect(business.body).not.toContain("background-color: #111827");
    expect(business.body).not.toContain("Manage subscription</a>");
    expect(business.body).toContain("Manage your subscription</a>");
  });

  it("uses legacy paid limits and omits uncertain billing claims", () => {
    const legacy = getPaidWelcomeTemplate("business", { isLegacyPlan: true });

    expect(legacy.body).toContain("75 listings per day and 1,500 per month");
    expect(legacy.body).not.toContain("60 listings per day and 600 per month");
    expect(legacy.body).not.toContain("Next renewal:");
    expect(legacy.body).not.toContain("undefined");
    expect(legacy.body).not.toContain("€19.99/month");
  });

  it("keeps static paid template entries aligned with the dynamic renderer", () => {
    expect(TEMPLATES.starter_welcome_v1).toBeDefined();
    expect(TEMPLATES.pro_welcome_v1).toBeDefined();
    expect(TEMPLATES.business_welcome_v1).toBeDefined();
    expect(TEMPLATES.business_welcome_v1.body).toContain(
      "Manage your subscription",
    );
  });

  it("does not reintroduce verbose onboarding copy", () => {
    const body = getPaidWelcomeTemplate("business").body;
    expect(body).not.toContain("What to do first");
    expect(body).not.toContain("Open AutoLister AI");
    expect(body).not.toContain("everything still editable");
  });

  it("adds dark-mode contrast styles to direct paid welcome emails", () => {
    const template = getPaidWelcomeTemplate("business");
    const html = wrapDirectReplyLayout(template.body, template.preheader);

    expect(html).toContain("@media (prefers-color-scheme: dark)");
    expect(html).toContain(".autolister-direct-brand");
    expect(html).toContain(".autolister-direct-link");
    expect(html).toContain("color: #a9d8bd !important");
  });

  it("labels isolated admin preview billing as sample data", () => {
    const preview = getPaidWelcomeTemplate("business", {
      billing: {
        amountMinor: 1999,
        currency: "eur",
        nextRenewalAt: "2026-10-13T00:00:00.000Z",
        statementDescriptor: "AUTOLISTER AI",
        sample: true,
      },
    });

    expect(preview.body).toContain("Billing (SAMPLE)");
    expect(preview.body).toContain("€19.99/month (SAMPLE)");
    expect(preview.body).toContain("Next renewal: 13 Oct 2026 (SAMPLE)");
  });

  it("does not claim generic limits for a custom Business plan without entitlements", () => {
    const custom = getPaidWelcomeTemplate("business", {
      isCustomPlan: true,
    });

    expect(custom.body).toContain("Your custom Business limits are active");
    expect(custom.body).not.toContain("60 listings per day and 600 per month");
  });

  it("renders the actual limits granted to a custom Business plan", () => {
    const custom = getPaidWelcomeTemplate("business", {
      isCustomPlan: true,
      limits: { daily: 100, monthly: 1000 },
    });

    expect(custom.body).toContain("100 listings per day and 1,000 per month");
    expect(custom.body).not.toContain("60 listings per day and 600 per month");
  });
});
