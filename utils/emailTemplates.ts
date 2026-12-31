import emailLayout from "./emailLayout.cjs";
import {
  LEGACY_TIER_CONFIGS,
  PRE_SELLER_TIERS as TIER_CONFIGS,
} from "./tierConfig";
import currentTerms from "../src/data/subscription-terms-2026-12-22.json";
import subscriptionTerms from "../src/data/subscription-terms-2026-10-28.json";
import subscriptionPolicy from "../src/data/subscription-policy-2026-10-28.json";

// ── Types ────────────────────────────────────────────────────────────

export interface EmailTemplate {
  /** Email subject line */
  subject: string;
  /** Hidden preheader text (shows in inbox previews) */
  preheader: string;
  /** Rendering style. Direct replies omit campaign footer/unsubscribe chrome. */
  layout?: "campaign" | "direct";
  /** Inner HTML content — inserted inside the layout wrapper */
  body: string;
  /** Exact attachment bytes, archived with the email before sending. */
  attachments?: Array<{
    filename: string;
    content: string;
    contentType: string;
  }>;
}

export type PaidWelcomeTier = "starter" | "pro" | "business";

export type PaidWelcomeBilling = {
  annual?: boolean;
  sellerCredits?: number;
  policyVersion?: string;
  renewalStopped?: boolean;
  accessEndsAt?: string | null;
  initialCharge?: { amountMinor: number; currency: string };
  recurringBase?: { amountMinor: number; currency: string };
  discountDescription?: string;
  amountMinor?: number | null;
  currency?: string | null;
  nextRenewalAt?: string | null;
  statementDescriptor?: string | null;
  sample?: boolean;
  source?: "checkout" | "invoice" | "price";
};

export type PaidWelcomeLimits = {
  daily: number;
  monthly: number;
};

export type PaidWelcomeOptions = {
  billing?: PaidWelcomeBilling;
  isLegacyPlan?: boolean | null;
  limits?: PaidWelcomeLimits | null;
  isCustomPlan?: boolean;
};

// ── Brand constants ──────────────────────────────────────────────────

const BRAND = {
  name: emailLayout.name,
  color: emailLayout.ink,
  link: emailLayout.link,
  url: emailLayout.url,
  from: "AutoLister AI <updates@autolister.app>",
  supportEmail: "support@autolister.app",
  billingPortalUrl:
    process.env.STRIPE_BILLING_PORTAL_URL ||
    "https://billing.stripe.com/p/login/eVqfZj3so5PE3lwcmdenS00",
  statementDescriptor: process.env.STRIPE_STATEMENT_DESCRIPTOR || "",
} as const;

export { BRAND };

// ── Layout wrapper ───────────────────────────────────────────────────

export function wrapEmailLayout(
  content: string,
  preheader: string,
  unsubUrl: string,
): string {
  return emailLayout.renderEmail(content, preheader, {
    unsubscribeUrl: unsubUrl,
  });
}

export function wrapDirectReplyLayout(
  content: string,
  preheader: string,
): string {
  return emailLayout.renderEmail(content, preheader);
}

export function wrapTemplateLayout(
  template: EmailTemplate,
  content: string,
  unsubUrl: string,
): string {
  if (template.layout === "direct") {
    return wrapDirectReplyLayout(content, template.preheader);
  }

  return wrapEmailLayout(content, template.preheader, unsubUrl);
}

// ── Reusable building blocks ─────────────────────────────────────────
// Helpers for common email elements so templates stay readable.

export const el = {
  /** Heading */
  h2: (text: string) =>
    `<h2 style="margin: 0 0 12px 0; font-size: 22px; line-height: 1.3; color: #111315; font-weight: 700; letter-spacing: -0.5px;">${text}</h2>`,

  /** Body paragraph */
  p: (text: string) =>
    `<p style="margin: 0 0 16px; font-size: 16px; line-height: 1.6; color: #303632;">${text}</p>`,

  /** Full-width image with optional caption */
  img: (src: string, alt: string, caption?: string) => `
    <div style="margin-bottom: 30px; border: 1px solid #eaeaea; border-radius: 6px; overflow: hidden;">
      <img src="${src}" alt="${alt}" width="520" border="0" style="display: block; width: 100%; max-width: 100%; height: auto; background-color: #f9f9f9;" class="fluid-img">
    </div>
    ${caption ? `<p style="margin: -20px 0 30px 0; font-size: 13px; color: #555c56; text-align: center;">${caption}</p>` : ""}`,

  /** Centered phone-sized image */
  phone: (src: string, alt: string, caption?: string) => `
    <div style="text-align: center; margin-bottom: 30px; padding: 16px 0;">
      <img src="${src}" alt="${alt}" width="260" border="0" style="display: inline-block; width: 100%; max-width: 260px; height: auto; border: 1px solid #eaeaea; border-radius: 12px; box-shadow: 0 8px 20px rgba(0,0,0,0.06);">
      ${caption ? `<p style="margin: 12px 0 0 0; font-size: 13px; color: #555c56;">${caption}</p>` : ""}
    </div>`,

  /** Primary CTA button */
  button: emailLayout.emailButton,

  /** Info/callout box */
  callout: (html: string) => `
    <table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%" style="margin-bottom: 20px;">
      <tr>
        <td class="email-panel" style="background-color: #ebf3ee; border: 1px solid #d3ded7; border-radius: 12px; padding: 16px;">
          <p style="margin: 0; font-size: 14px; color: #28543f; text-align: center; line-height: 1.5;">${html}</p>
        </td>
      </tr>
    </table>`,

  /** "Upcoming" / sneak-peek section with alt background */
  sneakPeek: (title: string, description: string, imageSrc?: string) => `
    </td></tr>
    <tr><td style="padding: 0;">
      <table role="presentation" cellspacing="0" cellpadding="0" border="0" width="100%" class="email-panel" style="background-color: #f6f6f3; border-top: 1px solid #eee;">
        <tr><td style="padding: 40px;" class="mobile-padding">
          <div style="margin-bottom: 15px; text-align: center;">
            <span style="background-color: #111315; color: #fff; padding: 4px 10px; border-radius: 4px; font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: 1px;">Upcoming</span>
          </div>
          <h2 style="margin: 0 0 10px 0; font-size: 18px; color: #111315; font-weight: 600; text-align: center;">${title}</h2>
          <p style="margin: 0 0 25px 0; font-size: 15px; line-height: 1.6; color: #555c56; text-align: center;">${description}</p>
          ${imageSrc ? `<div style="border-radius: 8px; overflow: hidden; border: 1px solid #e0e0e0; box-shadow: 0 2px 8px rgba(0,0,0,0.05); background-color: #fff;"><img src="${imageSrc}" alt="Preview" width="520" border="0" style="display: block; width: 100%; height: auto;" class="fluid-img"></div>` : ""}
        </td></tr>
      </table>
    </td></tr>
    <tr><td style="padding: 0 40px;" class="mobile-padding">`,

  /** Horizontal divider */
  divider: () =>
    `<hr style="margin: 30px 0; border: none; border-top: 1px solid #eee;" />`,
};

const escapeHtml = emailLayout.escapeEmailText;

function formatLimit(value: number): string {
  return new Intl.NumberFormat("en-US").format(value);
}

function formatBillingAmount(billing?: PaidWelcomeBilling): string | null {
  if (
    !billing ||
    !Number.isInteger(billing.amountMinor) ||
    (billing.amountMinor as number) < 0 ||
    !billing.currency
  ) {
    return null;
  }

  const currency = billing.currency.toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) return null;

  try {
    const formatter = new Intl.NumberFormat("en-GB", {
      style: "currency",
      currency,
    });
    const fractionDigits =
      formatter.resolvedOptions().maximumFractionDigits ?? 2;
    return formatter.format(
      (billing.amountMinor as number) / 10 ** fractionDigits,
    );
  } catch {
    return null;
  }
}

function formatRenewalDate(value?: string | null): string | null {
  if (!value) return null;
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return null;

  return new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  }).format(date);
}

function renderPaidWelcomeBilling(billing?: PaidWelcomeBilling): string {
  if (!billing) return "";

  const amount = formatBillingAmount(billing);
  const renewalDate = formatRenewalDate(billing.nextRenewalAt);
  const descriptor = billing.statementDescriptor || BRAND.statementDescriptor;
  const sampleSuffix = billing.sample ? " (SAMPLE)" : "";
  const lines = [
    amount ? `${amount}/month${sampleSuffix}` : null,
    renewalDate ? `Next renewal: ${renewalDate}${sampleSuffix}` : null,
    descriptor ? `On your card statement: ${escapeHtml(descriptor)}` : null,
  ].filter((line): line is string => Boolean(line));

  if (!lines.length) return "";

  return `
    <table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%" style="margin: 0 0 24px 0;">
      <tr>
        <td class="autolister-direct-billing" style="background-color: #f6f6f3; border: 1px solid #e1e2db; border-radius: 12px; padding: 16px 18px;">
          <p class="autolister-direct-strong" style="margin: 0 0 7px 0; font-size: 14px; line-height: 1.4; color: #111315; font-weight: 700;">Billing${billing.sample ? " (SAMPLE)" : ""}</p>
          <p class="autolister-direct-muted" style="margin: 0; font-size: 14px; line-height: 1.65; color: #555c56;">${lines.join("<br />")}</p>
        </td>
      </tr>
    </table>`;
}

function renderPaidWelcomeHelp(tier: PaidWelcomeTier): string {
  const copy =
    tier === "business"
      ? "Want listings to sound like your shop? Email me an example or the details you want included. Need higher limits? Tell me about how many listings you make."
      : tier === "starter"
        ? "Want AutoLister to sound more like your shop? Tell me the tone you use or the details you want it to look for. Need higher limits? Email support and I’ll share the upgrade options."
        : "Want AutoLister to sound more like your shop? Tell me the tone you use or the details you want it to look for. Need more room? Email support and I’ll share the upgrade options.";
  const subject =
    tier === "business"
      ? "AutoLister AI Business help"
      : tier === "pro"
        ? "AutoLister AI Pro style help"
        : "AutoLister AI style help";

  return `
    <table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%" style="margin: 0 0 24px 0;">
      <tr>
        <td class="autolister-direct-help" style="background-color: #ebf3ee; border: 1px solid #d3ded7; border-radius: 12px; padding: 13px 15px;">
          <p class="autolister-direct-strong" style="margin: 0 0 7px 0; font-size: 15px; line-height: 1.5; color: #111315; font-weight: 700;">I'm here to help.</p>
          <p class="autolister-direct-muted" style="margin: 0 0 11px 0; font-size: 14px; line-height: 1.55; color: #555c56;">${copy}</p>
          <a class="autolister-direct-link" href="mailto:${BRAND.supportEmail}?subject=${encodeURIComponent(subject)}" style="color: ${BRAND.link}; font-size: 14px; line-height: 1.4; font-weight: 700; text-decoration: underline;">Email support</a>
        </td>
      </tr>
    </table>`;
}

function renderSubscriptionSummary(billing: PaidWelcomeBilling): string {
  const initial = billing.initialCharge
    ? formatBillingAmount(billing.initialCharge)
    : null;
  const monthly = billing.recurringBase
    ? formatBillingAmount(billing.recurringBase)
    : null;
  const discount =
    billing.discountDescription &&
    billing.discountDescription !== "No introductory discount."
      ? billing.discountDescription
      : null;
  const rows: Array<[string, string | null]> = [
    ["Amount paid", initial],
    [
      billing.annual
        ? "Annual price"
        : discount
          ? "Monthly price before discounts"
          : "Monthly price",
      monthly ? `${monthly}/${billing.annual ? "year" : "month"}` : null,
    ],
    billing.renewalStopped
      ? ["Access ends", formatRenewalDate(billing.accessEndsAt)]
      : ["Next renewal", formatRenewalDate(billing.nextRenewalAt)],
  ];
  const converted =
    billing.initialCharge &&
    billing.recurringBase &&
    billing.initialCharge.currency !== billing.recurringBase.currency;
  const details = [
    discount,
    converted
      ? "Payments in your chosen currency may vary with the exchange rate."
      : null,
    billing.renewalStopped
      ? "Renewal stopped."
      : billing.annual
        ? "Renews yearly until canceled."
        : "Renews monthly until canceled.",
  ]
    .filter(Boolean)
    .map((line) => escapeHtml(line!))
    .join("<br />");
  return `<section aria-label="Subscription details" style="border-top:1px solid #e1e2db;padding-top:20px;margin:24px 0;">
    <p class="autolister-direct-muted" style="margin:0 0 10px;font-size:13px;line-height:1.5;color:#555c56;">Subscription details${billing.sample ? " (SAMPLE)" : ""}</p>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
      ${rows
        .filter(([, value]) => value !== null)
        .map(
          ([label, value]) =>
            `<tr><td class="autolister-direct-muted" style="padding:5px 12px 5px 0;font-size:14px;line-height:1.5;color:#555c56;vertical-align:top;">${label}</td><td class="autolister-direct-strong" align="right" style="padding:5px 0;font-size:14px;line-height:1.5;color:#111315;font-weight:600;vertical-align:top;white-space:nowrap;">${escapeHtml(value!)}</td></tr>`,
        )
        .join("")}
    </table>
    <p class="autolister-direct-muted" style="margin:12px 0;font-size:13px;line-height:1.6;color:#555c56;">${details}</p>
    <p style="margin:0;font-size:14px;line-height:1.5;"><a class="autolister-direct-link" href="${BRAND.billingPortalUrl}" style="color:${BRAND.link};text-decoration:underline;font-weight:600;">Manage or cancel</a></p>
    ${billing.statementDescriptor ? `<p class="autolister-direct-muted" style="margin:10px 0 0;font-size:12px;line-height:1.5;color:#555c56;">On your statement: ${escapeHtml(billing.statementDescriptor)}</p>` : ""}
  </section>`;
}

export function getPaidWelcomeTemplate(
  tier: PaidWelcomeTier,
  options: PaidWelcomeOptions = {},
): EmailTemplate {
  const config = (options.isLegacyPlan ? LEGACY_TIER_CONFIGS : TIER_CONFIGS)[
    tier
  ];
  const displayName = config.displayName;
  const limits = options.limits || config.limits;
  const limitsCopy = options.billing?.sellerCredits
    ? `${options.billing.sellerCredits} credits per month. A listing includes a front model photo for eligible clothing. Adding a back photo costs one more credit.`
    : options.isCustomPlan && !options.limits
      ? "Your custom Business limits are active."
      : `${formatLimit(limits.daily)} listings per day and ${formatLimit(limits.monthly)} per month.`;
  const confirmation =
    options.billing?.policyVersion === subscriptionPolicy.version ||
    options.billing?.policyVersion === currentTerms.policyVersion;
  if (confirmation) {
    const stopped = options.billing!.renewalStopped;
    const purchasedPlan =
      options.isCustomPlan && !options.limits
        ? "Custom Business plan."
        : limitsCopy;
    return {
      subject: stopped
        ? `Your AutoLister ${displayName} subscription details`
        : `Welcome to AutoLister ${displayName}`,
      preheader: stopped
        ? "Your purchase and cancellation details."
        : `Your ${displayName} plan, ready for your next listing.`,
      layout: "direct",
      attachments: [
        {
          ...(options.billing?.policyVersion === currentTerms.policyVersion
            ? currentTerms
            : subscriptionTerms
          ).attachment,
        },
      ],
      body: [
        `<h2 class="autolister-direct-heading" style="margin:0 0 18px;font-size:24px;line-height:1.25;color:#111315;font-weight:700;letter-spacing:-0.2px;">${stopped ? `Your ${displayName} subscription` : `Welcome to ${displayName}`}</h2>`,
        `<p class="autolister-direct-muted" style="margin:0 0 16px;font-size:15px;line-height:1.6;color:#303632;">${stopped ? `Plan purchased: ${purchasedPlan}` : limitsCopy}</p>`,
        stopped
          ? ""
          : `<p class="autolister-direct-muted" style="margin:0;font-size:15px;line-height:1.6;color:#303632;">Thanks,<br />Sami</p>`,
        renderSubscriptionSummary(options.billing!),
        `<p class="autolister-direct-muted" style="margin:0;font-size:13px;line-height:1.6;color:#555c56;">Your subscription terms, including cancellation and refund rights, are attached for your records. <a class="autolister-direct-link" href="mailto:${BRAND.supportEmail}" style="color:${BRAND.link};text-decoration:underline;">Contact support</a>.</p>`,
      ]
        .filter(Boolean)
        .join("\n"),
    };
  }
  const heading = `Your ${displayName} plan is active.`;

  return {
    subject: `Your AutoLister ${displayName} plan is active`,
    preheader: `Your ${displayName} plan is active. Manage your subscription or email support if you need help.`,
    layout: "direct",
    body: [
      `
      <h2 class="autolister-direct-heading" style="margin: 0 0 18px 0; font-size: 24px; line-height: 1.25; color: #111315; font-weight: 700; letter-spacing: -0.2px;">${heading}</h2>`,
      renderPaidWelcomeBilling(options.billing),
      `<p class="autolister-direct-muted" style="margin: 0 0 22px 0; font-size: 15px; line-height: 1.65; color: #303632;">${limitsCopy}</p>`,
      renderPaidWelcomeHelp(tier),
      `<p style="margin: 0 0 24px 0; font-size: 14px; line-height: 1.5;"><a class="autolister-direct-link" href="${BRAND.billingPortalUrl}" style="color: ${BRAND.link}; text-decoration: underline; font-weight: 600;">Manage your subscription</a></p>`,
      `<p class="autolister-direct-muted" style="margin: 0 0 20px 0; font-size: 15px; line-height: 1.65; color: #303632;">Thanks,<br />Sami<br />Founder, AutoLister</p>`,
    ]
      .filter(Boolean)
      .join("\n"),
  };
}

// ── Templates ────────────────────────────────────────────────────────
// Add new templates here. Reference by key from Postman: { "template_key": "product_update_v1" }

export const TEMPLATES: Record<string, EmailTemplate> = {
  felix_active_user_credits_v1: {
    subject: "5 extra listings for you",
    preheader: "A small thank-you for being an active AutoLister user.",
    layout: "direct",
    body: [
      el.p("Hi Felix,"),
      el.p("Thanks for being an active AutoLister user."),
      el.callout(
        "🎁 I’ve added <strong>5 extra listing credits</strong> to your account as a small thank-you.",
      ),
      el.p(
        "You can use them whenever you like. They don’t expire and aren’t tied to your daily or monthly limit.",
      ),
      el.p(
        "If you want the AI to write differently, just reply and tell me what you prefer.",
      ),
      el.p(
        "This could be a certain tone, details you always want included, or things you want it to avoid. I’m happy to set that up for you.",
      ),
      el.p(
        "If you ever need more room for listings, you can also view our higher-limit plans.",
      ),
      el.button("View higher-limit plans", "https://autolister.app/pricing"),
      `<p style="margin: 0 0 20px 0; text-align: center; font-size: 13px; line-height: 1.5; color: #555c56;">Enjoying AutoLister? <a href="https://chromewebstore.google.com/detail/autolister-ai-vinted-desc/mommklhpammnlojjobejddmidmdcalcl/reviews" style="color: ${BRAND.link}; text-decoration: underline;">Share an honest review</a></p>`,
      el.p("Best,<br />Sami<br />Founder, AutoLister"),
    ].join("\n"),
  },

  custom_limit_reply_marcel_v1: {
    subject: "Re: Request for more Limit a Day",
    preheader:
      "Yes, we can set up a custom plan for around 1,000 listings per month.",
    layout: "direct",
    body: [
      el.p("Hi Marcel,"),
      el.p("Yes, that setup is possible."),
      el.p(
        "For around 100 listings on busy days and around 1,000 per month, I can set up a custom plan:",
      ),
      `<ul style="margin: -6px 0 22px 0; padding-left: 20px; font-size: 15px; color: #303632; line-height: 1.75;">
        <li>up to 1,000 listings per month</li>
        <li>up to 100 listings per day</li>
        <li>all Business features included</li>
        <li>€34.99/month</li>
      </ul>`,
      el.p(
        "So some days can be higher and some lower, as long as the monthly usage stays within the plan.",
      ),
      el.p(
        "What custom request did you have in mind? If it is a small setup or workflow adjustment, I can include it in the price. If it is a bigger feature, I can tell you what is possible beforehand.",
      ),
      el.p(
        "If this works for you, send me the email address of your AutoLister account and I can set it up.",
      ),
      el.p("Best,<br />Sami<br />Founder, AutoLister"),
    ].join("\n"),
  },

  product_update_v1: {
    subject: "Product Update: Enhanced formatting & bulk upload teaser",
    preheader:
      "Structured descriptions are now live. Plus: A preview of bulk mobile uploads.",
    body: [
      el.p(
        "We have updated the description engine to prioritize readability and conversion.",
      ),

      el.h2("1. Structured Bullet Points"),
      el.p(
        "To help buyers scan your items faster, the AI now organizes key product details (Size, Brand, Condition) into clean bullet points by default.",
      ),
      el.img(
        "https://autolister.app/update-133.png",
        "New structured description format",
      ),

      el.h2("2. Formatting Preferences"),
      el.p(
        "You retain full control over your listing style. A new <strong>Settings Menu</strong> allows you to toggle between the new list format and the classic paragraph style.",
      ),
      el.phone(
        "https://autolister.app/new-settings.png",
        "New settings menu interface",
        "The new settings interface",
      ),

      el.callout(
        '<span style="display: inline-block; width: 8px; height: 8px; background-color: #385e4d; border-radius: 50%; margin-right: 6px;"></span><strong>Update Required:</strong> If you don\'t see these changes, please restart your browser to force the extension to update.',
      ),

      el.sneakPeek(
        "Bulk Mobile Uploads",
        "We are finalizing a new workflow that allows you to upload multiple items via mobile and generate all descriptions simultaneously.",
        "https://autolister.app/upcoming.png",
      ),

      el.button("View update details", "https://autolister.app/updates/latest"),
    ].join("\n"),
  },

  welcome: {
    subject: "Welcome to AutoLister! 🎉",
    preheader:
      "You're all set to start creating amazing Vinted listings with AI.",
    body: [
      el.h2("Welcome aboard!"),
      el.p(
        "Thanks for joining AutoLister. You're ready to start creating professional Vinted listings in seconds.",
      ),
      el.p("Here's what you can do:"),
      `<ul style="margin: 0 0 24px 0; padding-left: 20px; font-size: 15px; color: #303632; line-height: 2;">
        <li>Install the Chrome extension</li>
        <li>Upload your first item photo</li>
        <li>Let AI generate your listing</li>
      </ul>`,
      el.button("Get Started", "https://autolister.app"),
    ].join("\n"),
  },

  starter_welcome_v1: getPaidWelcomeTemplate("starter"),

  pro_welcome_v1: getPaidWelcomeTemplate("pro"),

  business_welcome_v1: getPaidWelcomeTemplate("business"),

  honest_review_request_v1: {
    subject: "Did AutoLister help with your Vinted listings?",
    preheader:
      "If it saved you time, a quick review helps other sellers find it too.",
    body: [
      el.p("Hi there,"),
      el.p("I hope AutoLister has made your Vinted listing a little easier."),
      el.callout(
        "If it has saved you some time, <strong>a quick honest review</strong> helps other sellers decide if AutoLister is worth trying.",
      ),
      el.button(
        "Leave an honest review",
        "https://chromewebstore.google.com/detail/autolister-ai-vinted-desc/mommklhpammnlojjobejddmidmdcalcl/reviews",
      ),
      el.p(
        "Want the AI to write listings in your style? <strong>Just reply with what you prefer, and I’ll tailor it for you at no extra cost.</strong>",
      ),
      el.p("This is a one-time request, so I will not keep asking."),
      el.p("Thanks, and happy selling,<br />Sami<br />Founder, AutoLister"),
    ].join("\n"),
  },

  limit_hit_followup_v1: {
    subject: "Keep listing faster on Vinted",
    preheader:
      "You used your free AutoLister listings. Here is 20% off the first month if you want to continue.",
    body: [
      el.p("Hi,"),
      el.p(
        "You used your free AutoLister listings. If it helped, you can keep creating Vinted listings with a paid plan.",
      ),
      el.callout(
        '<strong style="font-size: 16px; color: #111315;">LISTFASTER20</strong><br />20% off your first month.',
      ),
      el.p(
        "<strong>Starter</strong> is enough if you only list sometimes. <strong>Pro</strong> is better if you list often and want tone controls and emoji support.",
      ),
      el.p(
        "AutoLister does not need to connect your Vinted account. You stay in control and review every listing before publishing.",
      ),
      el.button("View plans", "{{LIMIT_FOLLOWUP_PRICING_URL}}"),
      el.p(
        "Want AutoLister to work better for the way you sell? Just reply with one thing you’d change. I’ll add <strong>🎁 10 free extra listings</strong> to your account.",
      ),
      el.p("I will not keep sending you follow-ups about this."),
      el.p("Thanks,<br />Sami<br />Founder, AutoLister"),
    ].join("\n"),
  },

  charlotte_payment_fix_pro_offer_v1: {
    subject: "A quick AutoLister update",
    preheader:
      "Starter is active. There is also a Pro code inside if you want it.",
    body: [
      (() => {
        const pricingUrl = "{{PRICING_OFFER_URL}}";
        return [
          `<p style="margin: 0 0 18px 0; font-size: 15px; line-height: 1.65; color: #303632;"><strong>Scroll down for French text.</strong></p>`,
          el.p("Hi Charlotte,"),
          el.p(
            "Quick note: we fixed an issue that could stop the pricing page from opening payment.",
          ),
          el.p(
            `Your Starter plan is active. If you want to upgrade to <strong style="color: ${BRAND.link};">Pro</strong>, use this code before Sunday:`,
          ),
          el.callout(
            '<strong style="font-size: 16px; color: #111315;">L1ST3R50</strong><br />Valid until Sunday, July 5 at 11:59 PM CEST.',
          ),
          el.p(
            "With the code, Stripe currently shows €1.00 today for the rest of this month. After that, Pro renews at €9.99/month unless you cancel or change plan.",
          ),
          el.button("Open pricing page", pricingUrl),
          el.p("Thanks,<br />Sami<br />Founder, AutoLister"),
          el.divider(),
          el.p("Bonjour Charlotte,"),
          el.p(
            "Petit message pour vous prévenir que nous avons corrigé un problème qui pouvait empêcher la page de tarifs d’ouvrir le paiement.",
          ),
          el.p(
            `Votre abonnement Starter est bien actif. Si vous souhaitez passer à <strong style="color: ${BRAND.link};">Pro</strong>, vous pouvez utiliser ce code avant dimanche :`,
          ),
          el.callout(
            '<strong style="font-size: 16px; color: #111315;">L1ST3R50</strong><br />Valable jusqu’au dimanche 5 juillet à 23h59 CEST.',
          ),
          el.p(
            "Avec ce code, Stripe affiche actuellement €1.00 à payer aujourd’hui pour le reste du mois. Ensuite, Pro se renouvelle à €9.99/mois, sauf si vous annulez ou changez de formule.",
          ),
          el.button("Ouvrir la page de tarifs", pricingUrl),
          el.p("Merci,<br />Sami<br />Founder, AutoLister"),
        ].join("\n");
      })(),
    ].join("\n"),
  },

  generic_announcement: {
    subject: "News from AutoLister",
    preheader: "We have something to share with you.",
    body: [
      el.p("{{CONTENT}}"),
      el.button("Learn More", "https://autolister.app/updates/latest"),
    ].join("\n"),
  },
};

/**
 * Returns all template keys + subjects for listing/preview purposes
 */
export function getTemplateIndex(): Array<{
  key: string;
  subject: string;
  preheader: string;
}> {
  return Object.entries(TEMPLATES).map(([key, t]) => ({
    key,
    subject: t.subject,
    preheader: t.preheader,
  }));
}
