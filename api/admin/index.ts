import type { VercelRequest, VercelResponse } from "@vercel/node";
import { Resend } from "resend";
import Stripe from "stripe";
import { assertResendAccepted } from "../../utils/resendAcceptance";
import { getAdminOverview } from "../../utils/adminOverview";
import { handleIssues } from "../../utils/incidents/admin";
import { supabase } from "../../utils/supabaseClient";
import { handleWebAppStats } from "../../utils/webAppStats";
import eventDefinitions from "../../utils/incidents/registry.json";
import {
  FREE_LIFETIME_LIMIT,
  TIER_CONFIGS,
  getEffectiveTier,
  getTierByStripePriceId,
  getTierConfigForProfile,
} from "../../utils/tierConfig";
import { buildClearAccountPauseUpdate } from "../../src/utils/accountPause";
import {
  BRAND,
  TEMPLATES,
  getPaidWelcomeTemplate,
  wrapEmailLayout,
  wrapDirectReplyLayout,
  getTemplateIndex,
  wrapTemplateLayout,
} from "../../utils/emailTemplates";
import { ApiLogger } from "../../utils/apiLogger";
import {
  estimateOpenAICostUsd,
  getBillableOpenAIModel,
} from "../../utils/openaiModelExperiment";
import {
  summarizeDraftCostUncertainty,
  summarizeNonDraftAiCosts,
} from "../../utils/adminAiCost";
import { createPricingOfferUrl } from "../../utils/pricingOfferToken";
import {
  LIMIT_FOLLOWUP_COUPON_CODE,
  LIMIT_FOLLOWUP_EXCLUSION_EVENT,
  findLimitFollowupRecipients,
  getAllLimitFollowupExclusions,
  normalizeEmailForCampaign,
} from "../../utils/limitFollowupEligibility";
import { logAdminBillingAction } from "../../utils/billingEvents";
import { validateAiInstructions } from "../../utils/aiInstructions";
import { hasPaidEntitlementStatus } from "../../src/utils/subscriptionStatus";
import {
  buildAttributionReport,
  isNewAcquisition,
  sanitizeAttributionSource,
  sanitizeReferrerHost,
  type AttributionClaimRow,
  type AttributionGeneration,
  type AttributionProfile,
} from "../../utils/attribution";

const resend = new Resend(process.env.RESEND_API_KEY);
const stripe = process.env.STRIPE_SECRET_KEY
  ? new Stripe(process.env.STRIPE_SECRET_KEY, {})
  : null;

function getPaidWelcomeSampleTemplate(templateKey: string) {
  const tier =
    templateKey === "starter_welcome_v1"
      ? "starter"
      : templateKey === "pro_welcome_v1"
        ? "pro"
        : templateKey === "business_welcome_v1"
          ? "business"
          : null;
  if (!tier) return null;

  return getPaidWelcomeTemplate(tier, {
    billing: {
      amountMinor: Math.round(TIER_CONFIGS[tier].monthlyPrice * 100),
      currency: "eur",
      nextRenewalAt: "2026-10-13T00:00:00.000Z",
      statementDescriptor: BRAND.statementDescriptor,
      sample: true,
    },
  });
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  // --- AUTH with ADMIN_SECRET ---
  const action = req.query.action as string;
  if (action === "overview")
    res.setHeader("Cache-Control", "private, no-store");
  const adminSecret = process.env.ADMIN_SECRET;
  const isLocalTemplatePreview =
    req.method === "GET" &&
    (action === "list-templates" || action === "preview-template") &&
    isLocalRequest(req);

  if (
    !isLocalTemplatePreview &&
    (!adminSecret || req.headers.authorization !== `Bearer ${adminSecret}`)
  ) {
    return res.status(401).json({ error: "Unauthorized" });
  }

  if (
    [
      "issues",
      "issue-detail",
      "issue-state",
      "issue-self-test",
      "customer-reports",
    ].includes(action)
  )
    return handleIssues(req, res);

  if (req.method === "GET") {
    if (action === "auth-check") {
      return res.status(200).json({ ok: true });
    } else if (action === "overview") {
      return res.status(200).json(await getAdminOverview());
    } else if (action === "log-detail") {
      return handleLogDetail(req, res);
    } else if (action === "view-logs" || !action) {
      return handleViewLogs(req, res);
    } else if (action === "usage-stats") {
      return handleUsageStats(req, res);
    } else if (action === "growth-stats") {
      return handleGrowthStats(req, res);
    } else if (action === "attribution-report") {
      return handleAttributionReport(req, res);
    } else if (action === "web-app-stats") {
      return handleWebAppStats(req, res);
    } else if (action === "list-users") {
      return handleListUsers(req, res);
    } else if (action === "user-journey") {
      return handleUserJourney(req, res);
    } else if (action === "billing-inspect") {
      return handleBillingInspect(req, res);
    } else if (action === "billing-events") {
      return handleBillingEvents(req, res);
    } else if (action === "list-templates") {
      return handleListTemplates(req, res);
    } else if (action === "preview-template") {
      return handlePreviewTemplate(req, res);
    } else {
      return res.status(400).json({ error: "Invalid GET action" });
    }
  } else if (req.method === "POST") {
    if (action === "emergency-brake") {
      return handleEmergencyBrake(req, res);
    } else if (action === "flag-activity") {
      return handleFlagActivity(req, res, "admin");
    } else if (action === "reset-usage") {
      return handleResetUsage(req, res);
    } else if (action === "set-account-status") {
      return handleSetAccountStatus(req, res);
    } else if (action === "set-ai-instructions") {
      return handleSetAiInstructions(req, res);
    } else if (action === "resolve-ai-style-suggestion") {
      return handleResolveAiStyleSuggestion(req, res);
    } else if (action === "billing-cancel") {
      return handleBillingCancel(req, res);
    } else if (action === "send-campaign") {
      return handleSendCampaign(req, res);
    } else if (action === "send-limit-followup") {
      return handleSendLimitFollowup(req, res);
    } else if (action === "exclude-limit-followup") {
      return handleExcludeLimitFollowup(req, res);
    } else {
      return res.status(400).json({ error: "Invalid POST action" });
    }
  } else {
    return res.status(405).json({ error: "Method not allowed" });
  }
}

function isLocalRequest(req: VercelRequest) {
  const host = String(req.headers.host || "").split(":")[0];
  return host === "localhost" || host === "127.0.0.1" || host === "::1";
}

type AdminUserSegment = "today" | "recent" | "active" | "paid" | "at-risk";
type AdminUserSort =
  | "created_desc"
  | "active_desc"
  | "usage_desc"
  | "email_asc";

type ProfileRow = {
  id: string;
  email: string | null;
  api_calls_this_month: number | null;
  subscription_tier: string | null;
  subscription_status: string | null;
  created_at: string;
  current_period_end: string | null;
  is_legacy_plan?: boolean | null;
  free_lifetime_generations_used?: number | null;
  pack_credits?: number | null;
  custom_daily_limit?: number | null;
  custom_monthly_limit?: number | null;
  custom_limit_expires_at?: string | null;
  account_status?: string | null;
  abuse_reason?: string | null;
  abuse_notes?: string | null;
  paused_at?: string | null;
  paused_by?: string | null;
  email_subscribed?: boolean | null;
  unsubscribe_token?: string | null;
  review_request_sent_at?: string | null;
  ai_instructions?: string | null;
  ai_style_suggestion?: string | null;
  ai_style_suggestion_reason?: string | null;
};

type RateLimitRow = {
  user_id: string;
  window_type: string;
  count: number | null;
  expires_at: string | null;
};

const PROFILE_SELECT =
  "id, email, api_calls_this_month, subscription_tier, subscription_status, created_at, current_period_end, is_legacy_plan, free_lifetime_generations_used, pack_credits, custom_daily_limit, custom_monthly_limit, custom_limit_expires_at, account_status, abuse_reason, abuse_notes, paused_at, paused_by, email_subscribed, unsubscribe_token, review_request_sent_at, ai_instructions, ai_style_suggestion, ai_style_suggestion_reason";

const LOG_SELECT =
  "id, user_id, user_email, endpoint, request_method, origin, ip_address, image_urls, raw_prompt, full_request_body, generated_title, generated_description, response_status, openai_model, openai_tokens_used, openai_prompt_tokens, openai_completion_tokens, openai_cached_tokens, openai_billing:full_request_body->openaiBilling, subscription_tier, subscription_status, api_calls_count, created_at, processing_duration_ms, suspicious_activity, flagged_reason";

const LOG_LIST_SELECT =
  "id, user_id, user_email, endpoint, request_method, origin, ip_address, generated_title, response_status, openai_model, openai_tokens_used, openai_prompt_tokens, openai_completion_tokens, openai_cached_tokens, openai_billing:full_request_body->openaiBilling, image_count:full_request_body->imageCount, log_client:full_request_body->client, log_source:full_request_body->source, event_analytics_client_id:full_request_body->context->analyticsClientId, event_error_code:full_request_body->context->errorCode, event_entry_point:full_request_body->context->entryPoint, event_method:full_request_body->context->method, event_status:full_request_body->context->status, event_tier:full_request_body->context->tier, event_target:full_request_body->context->target, event_image_count:full_request_body->context->imageCount, event_failed_photo_count:full_request_body->context->failedPhotoCount, event_field:full_request_body->context->field, event_occurred_at:full_request_body->occurredAt, subscription_tier, subscription_status, api_calls_count, created_at, processing_duration_ms, suspicious_activity, flagged_reason";

const LOG_GENERATION_LIST_SELECT = LOG_LIST_SELECT;

const JOURNEY_EVENT_LOG_SELECT =
  "id, user_id, user_email, endpoint, request_method, origin, ip_address, full_request_body, response_status, created_at";

const JOURNEY_COMPACT_LOG_SELECT =
  "id, user_id, user_email, endpoint, request_method, origin, ip_address, generated_title, generated_description, response_status, created_at";

const BILLING_PROFILE_SELECT =
  "id, email, subscription_tier, subscription_status, current_period_end, stripe_customer_id, stripe_subscription_id";

type BillingProfileRow = {
  id: string;
  email: string | null;
  subscription_tier: string | null;
  subscription_status: string | null;
  current_period_end: string | null;
  stripe_customer_id: string | null;
  stripe_subscription_id: string | null;
};

const BILLING_ACTIVE_SUBSCRIPTION_STATUSES = new Set([
  "active",
  "trialing",
  "past_due",
  "unpaid",
  "incomplete",
]);

const STRIPE_MRR_SUBSCRIPTION_STATUSES = ["active", "trialing", "past_due"];
const STRIPE_MRR_STATUS_SET = new Set(STRIPE_MRR_SUBSCRIPTION_STATUSES);

function normalizeBillingEmail(value: unknown) {
  return String(value || "")
    .trim()
    .toLowerCase();
}

function getStripeId(value: string | { id?: string } | null | undefined) {
  return typeof value === "string" ? value : value?.id || "";
}

function serializeInvoice(invoice: Stripe.Invoice) {
  return {
    id: invoice.id,
    status: invoice.status,
    amount_due: invoice.amount_due,
    amount_remaining: invoice.amount_remaining,
    currency: invoice.currency,
    attempt_count: invoice.attempt_count,
    next_payment_attempt: invoice.next_payment_attempt || null,
  };
}

function serializeSubscription(subscription: Stripe.Subscription) {
  return {
    id: subscription.id,
    status: subscription.status,
    cancel_at_period_end: subscription.cancel_at_period_end,
    cancel_at: subscription.cancel_at || null,
    canceled_at: subscription.canceled_at || null,
    current_period_end:
      (subscription as any).current_period_end ||
      (subscription as any).items?.data?.[0]?.current_period_end ||
      null,
    customer: getStripeId(subscription.customer),
  };
}

function getQueryString(
  value: string | string[] | undefined,
): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

function getAdminEffectiveLimit(
  user: ProfileRow,
  key: "daily" | "monthly",
  fallback: number | null,
) {
  const customValue =
    key === "daily" ? user.custom_daily_limit : user.custom_monthly_limit;
  const hasActiveCustomLimits =
    hasPaidEntitlementStatus(user.subscription_status) &&
    user.custom_limit_expires_at &&
    new Date(user.custom_limit_expires_at) > new Date();

  if (
    hasActiveCustomLimits &&
    typeof customValue === "number" &&
    customValue > 0
  ) {
    return customValue;
  }

  return fallback;
}

function parsePositiveInt(
  value: string | string[] | undefined,
  fallback: number,
  max: number,
) {
  const parsed = parseInt(getQueryString(value) || "", 10);
  if (!Number.isFinite(parsed) || parsed < 1) return fallback;
  return Math.min(parsed, max);
}

function normalizeSegment(
  value: string | string[] | undefined,
): AdminUserSegment {
  const segment = getQueryString(value);
  if (
    segment === "today" ||
    segment === "recent" ||
    segment === "active" ||
    segment === "paid" ||
    segment === "at-risk"
  ) {
    return segment;
  }
  return "recent";
}

function normalizeSort(value: string | string[] | undefined): AdminUserSort {
  const sort = getQueryString(value);
  if (
    sort === "created_desc" ||
    sort === "active_desc" ||
    sort === "usage_desc" ||
    sort === "email_asc"
  ) {
    return sort;
  }
  return "created_desc";
}

function hasProfileSearch(req: VercelRequest) {
  return Boolean((getQueryString(req.query.search) || "").trim());
}

function applyProfileFilters(query: any, req: VercelRequest) {
  const search = (getQueryString(req.query.search) || "").trim();
  const tier = (getQueryString(req.query.tier) || "all").trim();
  const status = (getQueryString(req.query.status) || "all").trim();

  if (search) {
    const isUuid =
      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
        search,
      );
    query = isUuid
      ? query.or(`email.ilike.%${search}%,id.eq.${search}`)
      : query.ilike("email", `%${search}%`);
  }

  if (tier !== "all") query = query.eq("subscription_tier", tier);
  if (status !== "all") query = query.eq("subscription_status", status);

  return query;
}

function matchesInMemoryFilters(user: ProfileRow, req: VercelRequest) {
  const search = (getQueryString(req.query.search) || "").trim().toLowerCase();
  const tier = (getQueryString(req.query.tier) || "all").trim();
  const status = (getQueryString(req.query.status) || "all").trim();

  if (search) {
    const email = (user.email || "").toLowerCase();
    const id = user.id.toLowerCase();
    if (!email.includes(search) && !id.includes(search)) return false;
  }

  if (tier !== "all" && user.subscription_tier !== tier) return false;
  if (status !== "all" && user.subscription_status !== status) return false;

  return true;
}

function applyProfileSort(
  query: any,
  sort: AdminUserSort,
  segment: AdminUserSegment,
) {
  if (sort === "usage_desc" || segment === "at-risk") {
    return query.order("api_calls_this_month", {
      ascending: false,
      nullsFirst: false,
    });
  }
  if (sort === "email_asc") {
    return query.order("email", { ascending: true, nullsFirst: false });
  }
  return query.order("created_at", { ascending: false });
}

function getLimitCount(limits: RateLimitRow[], windowType: string) {
  return limits
    .filter((limit) => limit.window_type === windowType)
    .reduce((total, limit) => total + (limit.count || 0), 0);
}

function dayKey(value: string | Date) {
  const date = typeof value === "string" ? new Date(value) : value;
  return date.toISOString().slice(0, 10);
}

function getEventName(log: any) {
  if (typeof log.endpoint === "string" && log.endpoint.startsWith("/event/")) {
    return log.endpoint.slice("/event/".length);
  }

  const body = log.full_request_body;
  if (body && typeof body === "object" && typeof body.event === "string") {
    return body.event;
  }

  return null;
}

function getEventCategory(event: string | null) {
  if (!event) return null;
  if (
    event === "extension_uninstalled" ||
    event === "uninstall_feedback_submitted" ||
    event === "chrome_store_click"
  ) {
    return "Acquisition Quality";
  }
  if (
    event.startsWith("generate_") ||
    event.startsWith("generation_") ||
    event.startsWith("manual_upload_") ||
    event.startsWith("phone_upload_") ||
    event.startsWith("batch_") ||
    event.startsWith("listing_report_") ||
    event === "account_paused_shown"
  ) {
    return "Product Usage";
  }
  if (
    event.startsWith("paywall_") ||
    event.startsWith("checkout_") ||
    event === "credit_pack_click" ||
    event === "credit_pack_paid" ||
    event === "subscription_started" ||
    event === "limit_followup_email_sent" ||
    event.startsWith("billing_portal_") ||
    event.startsWith("pricing_")
  ) {
    return "Revenue Intent";
  }
  if (
    event.startsWith("magic_link_") ||
    event.startsWith("auth_") ||
    event === "signin_cta_click" ||
    event === "signed_out_tools_ready" ||
    event === "listing_tools_ready"
  ) {
    return "Auth";
  }
  return "Other";
}

function getGrowthEmptyDay(date: string) {
  return {
    date,
    signups: 0,
    paidSignups: 0,
    activeGenerators: 0,
    successfulGenerations: 0,
    generateRequests: 0,
    generateClicks: 0,
    limitHits: 0,
    paywallShown: 0,
    checkoutStart: 0,
    checkoutOpened: 0,
    chromeStoreClicks: 0,
    magicLinkRequests: 0,
    phoneUploadStarts: 0,
    batchStarts: 0,
    uninstallFeedback: 0,
  };
}

function pctValue(part: number, total: number) {
  if (!total) return 0;
  return Math.round((part / total) * 1000) / 10;
}

function sumGrowthDays(days: Array<ReturnType<typeof getGrowthEmptyDay>>) {
  const totals = getGrowthEmptyDay("total");
  for (const day of days) {
    for (const key of Object.keys(totals) as Array<keyof typeof totals>) {
      if (key === "date") continue;
      (totals[key] as number) += Number(day[key] || 0);
    }
  }
  return totals;
}

async function fetchAdminRows(
  table: string,
  columns: string,
  buildQuery?: (query: any) => any,
  maxRows = 10000,
) {
  const rows: any[] = [];
  for (let from = 0; from < maxRows; from += 1000) {
    let query = supabase
      .from(table)
      .select(columns)
      .range(from, from + 999);
    if (buildQuery) query = buildQuery(query);
    const { data, error } = await query;
    if (error) throw error;
    rows.push(...(data || []));
    if (!data || data.length < 1000) break;
  }
  return rows;
}

function getAttributionWindow(days: number, now = new Date()) {
  const end = now.toISOString();
  const start = new Date(
    now.getTime() - (days - 1) * 24 * 60 * 60 * 1000,
  ).toISOString();
  return { days, start, end };
}

function isMissingAttributionSchemaError(error: any) {
  const code = String(error?.code || "").toUpperCase();
  const message = String(error?.message || error || "").toLowerCase();
  return (
    code === "42P01" ||
    code === "PGRST205" ||
    (message.includes("user_attributions") &&
      (message.includes("schema cache") ||
        message.includes("does not exist") ||
        message.includes("relation")))
  );
}

function attributionUnavailableResponse(
  window: ReturnType<typeof getAttributionWindow>,
) {
  return {
    available: false,
    status: "unavailable",
    generatedAt: new Date().toISOString(),
    window,
    reason: "attribution_schema_unavailable",
    message:
      "TikTok attribution is unavailable because the attribution table has not been installed in this environment.",
    measurement: {
      userLevel: "authenticated_client_claim",
      platformVerified: false,
      platformProof: "not_connected",
    },
  };
}

const ATTRIBUTION_MAX_ROWS = 10000;
const ATTRIBUTION_MAX_QUERIES = 40;
type AttributionReadBudget = { used: number };

async function fetchAttributionRows(
  table: string,
  columns: string,
  buildQuery: (query: any) => any,
  budget: AttributionReadBudget,
  maxRows = ATTRIBUTION_MAX_ROWS,
) {
  const rows: any[] = [];
  for (let from = 0; from < maxRows; from += 1000) {
    if (budget.used >= ATTRIBUTION_MAX_QUERIES)
      return { rows, truncated: true };
    const size = Math.min(1000, maxRows - from);
    // Stable ordering is required for offset pagination. Claims have user_id as PK.
    const query = buildQuery(supabase.from(table).select(columns))
      .order(table === "user_attributions" ? "user_id" : "id", {
        ascending: true,
      })
      .range(from, from + size - 1);
    budget.used += 1;
    const { data, error } = await query;
    if (error) throw error;
    rows.push(...(data || []));
    if (!data || data.length < size) return { rows, truncated: false };
  }
  // Conservatively incomplete at the cap, including an exactly full last page.
  return { rows, truncated: true };
}

async function fetchAttributionRowsByIds(
  table: string,
  columns: string,
  column: string,
  ids: string[],
  budget?: AttributionReadBudget,
  buildQuery?: (query: any) => any,
) {
  const rows: any[] = [];
  // Report UUID filters use small batches; preserve existing user-list batching.
  const batchSize = budget ? 100 : 900;
  const readBudget = budget || { used: 0 };
  for (let offset = 0; offset < ids.length; offset += batchSize) {
    const chunk = ids.slice(offset, offset + batchSize);
    const result = await fetchAttributionRows(
      table,
      columns,
      (query) => {
        query = query.in(column, chunk);
        return buildQuery ? buildQuery(query) : query;
      },
      readBudget,
      ATTRIBUTION_MAX_ROWS - rows.length,
    );
    rows.push(...result.rows);
    if (result.truncated) return { rows, truncated: true };
  }
  return { rows, truncated: false };
}

async function handleAttributionReport(
  req: VercelRequest,
  res: VercelResponse,
) {
  const days = parsePositiveInt(req.query.days, 30, 365);
  const window = getAttributionWindow(days);

  try {
    const budget: AttributionReadBudget = { used: 0 };
    const claimResult = await fetchAttributionRows(
      "user_attributions",
      "user_id, source, medium, campaign, content, captured_at, claimed_at",
      (query) =>
        query.gte("claimed_at", window.start).lte("claimed_at", window.end),
      budget,
    );

    const claims: AttributionClaimRow[] = claimResult.rows
      .filter((row: any) => row?.user_id && row?.captured_at && row?.claimed_at)
      .map((row: any) => ({
        userId: String(row.user_id),
        source: row.source,
        medium: row.medium,
        campaign: row.campaign || null,
        content: row.content || null,
        capturedAt: row.captured_at,
        claimedAt: row.claimed_at,
      })) as AttributionClaimRow[];

    const claimUserIds = Array.from(
      new Set(claims.map((claim) => claim.userId).filter(Boolean)),
    );
    const recentProfileResult = await fetchAttributionRows(
      "profiles",
      "id, created_at, subscription_status, subscription_tier",
      (query) =>
        query.gte("created_at", window.start).lte("created_at", window.end),
      budget,
    );
    const recentProfiles = recentProfileResult.rows;
    const recentProfileIds = new Set(
      recentProfiles.map((profile) => profile.id),
    );
    const olderClaimProfileResult = claimUserIds.length
      ? await fetchAttributionRowsByIds(
          "profiles",
          "id, created_at, subscription_status, subscription_tier",
          "id",
          claimUserIds.filter((id) => !recentProfileIds.has(id)),
          budget,
        )
      : { rows: [], truncated: false };
    const profiles = [
      ...recentProfiles,
      ...olderClaimProfileResult.rows,
    ] as AttributionProfile[];

    const generationResult = claimUserIds.length
      ? await fetchAttributionRowsByIds(
          "api_logs",
          "user_id, endpoint, request_method, response_status, created_at",
          "user_id",
          claimUserIds,
          budget,
          (query) =>
            query
              .gte("created_at", window.start)
              .lte("created_at", window.end)
              .eq("endpoint", "/api/generate")
              .eq("request_method", "POST")
              .eq("response_status", 200),
        )
      : { rows: [], truncated: false };
    const generations = generationResult.rows as AttributionGeneration[];

    const profileById = new Map(
      profiles.map((profile) => [profile.id, profile]),
    );
    const signupClaims = claims.filter((claim) => {
      const profile = profileById.get(claim.userId);
      if (!profile) return false;
      const capturedAt = Date.parse(claim.capturedAt);
      const profileCreatedAt = Date.parse(profile.created_at);
      return (
        Number.isFinite(capturedAt) &&
        Number.isFinite(profileCreatedAt) &&
        capturedAt <= profileCreatedAt &&
        isNewAcquisition({
          profileCreatedAt: profile.created_at,
          claimedAt: claim.claimedAt,
        })
      );
    });
    const report = buildAttributionReport(claims, profiles, generations, {
      now: window.end,
      days,
    });
    const acquisitionReport = buildAttributionReport(
      signupClaims,
      profiles,
      generations,
      { now: window.end, days },
    );
    const acquisitionCohorts = new Map(
      acquisitionReport.cohorts.map((cohort) => [
        [cohort.source, cohort.medium, cohort.campaign || ""].join("|"),
        cohort,
      ]),
    );
    const cohorts = report.cohorts.map((cohort) => {
      const { paid: _paid, ...cohortWithoutPaid } = cohort;
      const acquisitionCohort = acquisitionCohorts.get(
        [cohort.source, cohort.medium, cohort.campaign || ""].join("|"),
      );
      const newSignups = acquisitionCohort?.newSignups || 0;
      return {
        ...cohortWithoutPaid,
        newSignups,
        activated: acquisitionCohort?.activated || 0,
        activePaidProfiles: acquisitionCohort?.paid || 0,
        nonNewClaims: Math.max(cohort.captured - newSignups, 0),
      };
    });
    const tiktokCohorts = cohorts.filter(
      (cohort) => cohort.source === "tiktok",
    );
    const tiktok = tiktokCohorts.reduce(
      (totals, cohort) => ({
        captured: totals.captured + cohort.captured,
        newSignups: totals.newSignups + cohort.newSignups,
        activated: totals.activated + cohort.activated,
        nonNewClaims: totals.nonNewClaims + cohort.nonNewClaims,
        activePaidProfiles:
          totals.activePaidProfiles + cohort.activePaidProfiles,
      }),
      {
        captured: 0,
        newSignups: 0,
        activated: 0,
        nonNewClaims: 0,
        activePaidProfiles: 0,
      },
    );
    const { paid: _paidTotal, ...reportTotalsWithoutPaid } = report.totals;

    return res.status(200).json({
      available: true,
      status: "ok",
      generatedAt: new Date().toISOString(),
      window: report.window,
      tiktok,
      cohorts,
      totals: {
        ...reportTotalsWithoutPaid,
        newSignups: acquisitionReport.totals.newSignups,
        activated: acquisitionReport.totals.activated,
        activePaidProfiles: acquisitionReport.totals.paid,
        nonNewClaims: Math.max(
          report.totals.captured - acquisitionReport.totals.newSignups,
          0,
        ),
      },
      unknown: {
        profiles: report.unknownProfiles,
        crossDeviceUnobservable: report.unobservableCrossDevice,
      },
      measurement: {
        userLevel: "authenticated_client_claim",
        platformVerified: false,
        platformProof: "not_connected",
      },
      completeness: {
        truncated:
          claimResult.truncated ||
          recentProfileResult.truncated ||
          olderClaimProfileResult.truncated ||
          generationResult.truncated,
        queriesUsed: budget.used,
        maxQueries: ATTRIBUTION_MAX_QUERIES,
        maxRowsPerDataset: ATTRIBUTION_MAX_ROWS,
        rowsRead: {
          claims: claimResult.rows.length,
          recentProfiles: recentProfiles.length,
          olderClaimProfiles: olderClaimProfileResult.rows.length,
          generations: generations.length,
        },
        note: "Paginated compact reads are capped per dataset and per request; a capped result is incomplete. Narrow the date window before retrying.",
      },
      notes: [
        "Counts come from an authenticated first-touch claim and are not independently verified by TikTok analytics.",
        "Non-new claims include existing-profile re-engagement and late claims after signup; they are not a pure repeat-user measure.",
        "Active paid profiles reflect current subscription truth at report time, not payments or paid conversions during this window.",
        "Unattributed profiles and cross-device visits cannot be assigned to TikTok from this report.",
      ],
    });
  } catch (error: any) {
    if (isMissingAttributionSchemaError(error)) {
      return res.status(200).json(attributionUnavailableResponse(window));
    }
    console.error("Error building attribution report:", error);
    return res
      .status(500)
      .json({ error: "Unable to build attribution report" });
  }
}

async function handleGrowthStats(req: VercelRequest, res: VercelResponse) {
  try {
    const days = parsePositiveInt(req.query.days, 30, 90);
    const now = new Date();
    const start = new Date(now.getTime() - (days - 1) * 24 * 60 * 60 * 1000);
    start.setUTCHours(0, 0, 0, 0);
    const startIso = start.toISOString();

    const dayMap = new Map<string, ReturnType<typeof getGrowthEmptyDay>>();
    const activeGeneratorSets = new Map<string, Set<string>>();
    for (let i = 0; i < days; i++) {
      const date = new Date(start.getTime() + i * 24 * 60 * 60 * 1000);
      const key = dayKey(date);
      dayMap.set(key, getGrowthEmptyDay(key));
      activeGeneratorSets.set(key, new Set());
    }

    const [profiles, recentProfiles, logs] = await Promise.all([
      fetchAdminRows(
        "profiles",
        "id, created_at, subscription_status, subscription_tier, free_lifetime_generations_used",
      ),
      fetchAdminRows(
        "profiles",
        "id, created_at, subscription_status, subscription_tier, free_lifetime_generations_used",
        (query) => query.gte("created_at", startIso),
      ),
      fetchAdminRows(
        "api_logs",
        "user_id, endpoint, response_status, created_at, full_request_body",
        (query) =>
          query.gte("created_at", startIso).order("created_at", {
            ascending: false,
          }),
      ),
    ]);

    const paidProfiles = profiles.filter(
      (profile) =>
        profile.subscription_status === "active" &&
        profile.subscription_tier &&
        profile.subscription_tier !== "free",
    );
    const profileById = new Map(
      profiles.map((profile) => [profile.id, profile]),
    );

    recentProfiles.forEach((profile) => {
      const bucket = dayMap.get(dayKey(profile.created_at));
      if (!bucket) return;
      bucket.signups += 1;
      if (
        profile.subscription_status === "active" &&
        profile.subscription_tier &&
        profile.subscription_tier !== "free"
      ) {
        bucket.paidSignups += 1;
      }
    });

    const eventCounts = new Map<string, number>();
    const eventCategoryCounts = new Map<string, number>();
    const uninstallReasonCounts = new Map<
      string,
      { reason: string; label: string; count: number }
    >();
    const recentImportantEvents: any[] = [];
    const activeUsers30 = new Set<string>();
    const activeDaysByUser = new Map<string, Set<string>>();
    const successfulGenerationsByUser = new Map<string, number>();
    const limitHitsByUser = new Map<string, number>();
    const lastSuccessfulGenerationByUser = new Map<string, string>();
    logs.forEach((log) => {
      const key = dayKey(log.created_at);
      const bucket = dayMap.get(key);
      if (!bucket) return;

      const status = Number(log.response_status);
      const event = getEventName(log);
      if (event) {
        eventCounts.set(event, (eventCounts.get(event) || 0) + 1);
        const category = getEventCategory(event);
        if (category) {
          eventCategoryCounts.set(
            category,
            (eventCategoryCounts.get(category) || 0) + 1,
          );
        }

        const body = log.full_request_body || {};
        const context =
          body && typeof body === "object" && typeof body.context === "object"
            ? body.context
            : {};

        if (event === "uninstall_feedback_submitted") {
          bucket.uninstallFeedback += 1;
          const reason = String(context.reason || "unknown");
          const label = String(context.reasonLabel || reason);
          const existing = uninstallReasonCounts.get(reason) || {
            reason,
            label,
            count: 0,
          };
          existing.count += 1;
          uninstallReasonCounts.set(reason, existing);
        }

        if (
          [
            "extension_uninstalled",
            "uninstall_feedback_submitted",
            "generate_error",
            "generate_limit_hit",
            "paywall_shown",
            "checkout_start",
            "checkout_opened",
            "listing_report_submitted",
          ].includes(event) &&
          recentImportantEvents.length < 20
        ) {
          recentImportantEvents.push({
            event,
            category,
            createdAt: log.created_at,
            userId: log.user_id || null,
            context,
            extensionVersion:
              body.extensionVersion || context.extensionVersion || null,
          });
        }
      }

      if (log.endpoint === "/api/generate") {
        if (log.user_id) {
          activeGeneratorSets.get(key)?.add(log.user_id);
          activeUsers30.add(log.user_id);
          if (status === 200) {
            const activeDays = activeDaysByUser.get(log.user_id) || new Set();
            activeDays.add(key);
            activeDaysByUser.set(log.user_id, activeDays);
            successfulGenerationsByUser.set(
              log.user_id,
              (successfulGenerationsByUser.get(log.user_id) || 0) + 1,
            );
            const existingLast = lastSuccessfulGenerationByUser.get(
              log.user_id,
            );
            if (!existingLast || log.created_at > existingLast) {
              lastSuccessfulGenerationByUser.set(log.user_id, log.created_at);
            }
          }
        }
        if (status === 200) bucket.successfulGenerations += 1;
        if (status === 429 || status === 403) {
          bucket.limitHits += 1;
          if (log.user_id) {
            limitHitsByUser.set(
              log.user_id,
              (limitHitsByUser.get(log.user_id) || 0) + 1,
            );
          }
        }
      }

      if (event === "generate_request") bucket.generateRequests += 1;
      if (event === "generate_click") bucket.generateClicks += 1;
      if (event === "generate_limit_hit") {
        bucket.limitHits += 1;
        if (log.user_id) {
          limitHitsByUser.set(
            log.user_id,
            (limitHitsByUser.get(log.user_id) || 0) + 1,
          );
        }
      }
      if (event === "paywall_shown") bucket.paywallShown += 1;
      if (
        event === "checkout_start" &&
        log.full_request_body?.context?.target !== "manage" &&
        log.full_request_body?.context?.checkoutKind !== "portal"
      )
        bucket.checkoutStart += 1;
      if (event === "checkout_opened") bucket.checkoutOpened += 1;
      if (event === "chrome_store_click") bucket.chromeStoreClicks += 1;
      if (event === "magic_link_request") bucket.magicLinkRequests += 1;
      if (event === "phone_upload_start") bucket.phoneUploadStarts += 1;
      if (event === "batch_start") bucket.batchStarts += 1;
    });

    for (const [key, users] of activeGeneratorSets.entries()) {
      const bucket = dayMap.get(key);
      if (bucket) bucket.activeGenerators = users.size;
    }

    const daily = Array.from(dayMap.values()).sort((a, b) =>
      a.date.localeCompare(b.date),
    );
    const last7 = sumGrowthDays(daily.slice(-7));
    const last30 = sumGrowthDays(daily.slice(-30));
    const today = daily[daily.length - 1] || getGrowthEmptyDay(dayKey(now));
    const yesterday =
      daily[daily.length - 2] ||
      getGrowthEmptyDay(dayKey(new Date(now.getTime() - 864e5)));
    const repeatActiveUsers = Array.from(activeDaysByUser.values()).filter(
      (activeDays) => activeDays.size >= 2,
    ).length;
    const successfulGenerationUsers = Array.from(
      successfulGenerationsByUser.keys(),
    );
    const twoPlusGenerationUsers = successfulGenerationUsers.filter(
      (userId) => (successfulGenerationsByUser.get(userId) || 0) >= 2,
    ).length;
    const threePlusGenerationUsers = successfulGenerationUsers.filter(
      (userId) => (successfulGenerationsByUser.get(userId) || 0) >= 3,
    ).length;
    const quotaPressureUsers = Array.from(activeUsers30).filter(
      (userId) =>
        (successfulGenerationsByUser.get(userId) || 0) >= 3 ||
        (limitHitsByUser.get(userId) || 0) > 0 ||
        Number(profileById.get(userId)?.free_lifetime_generations_used || 0) >=
          3,
    ).length;
    const avgSuccessfulGenerationsPerActive = activeUsers30.size
      ? Math.round((last30.successfulGenerations / activeUsers30.size) * 10) /
        10
      : 0;
    const oneGenerationTargets = Array.from(activeDaysByUser.entries())
      .filter(([, activeDays]) => activeDays.size === 1)
      .map(([userId, activeDays]) => {
        const profile = profileById.get(userId);
        return {
          userId,
          email: profile?.email || null,
          tier: profile?.subscription_tier || "free",
          status: profile?.subscription_status || "unknown",
          activeDays: activeDays.size,
          successfulGenerations: successfulGenerationsByUser.get(userId) || 0,
          lastGeneratedAt: lastSuccessfulGenerationByUser.get(userId) || null,
          signedUpAt: profile?.created_at || null,
        };
      })
      .filter((user) => user.email)
      .sort((a, b) =>
        String(b.lastGeneratedAt || "").localeCompare(
          String(a.lastGeneratedAt || ""),
        ),
      )
      .slice(0, 10);

    return res.status(200).json({
      generatedAt: now.toISOString(),
      window: { days, start: startIso, end: now.toISOString() },
      totals: {
        profiles: profiles.length,
        activePaidProfiles: paidProfiles.length,
        activeGenerators: activeUsers30.size,
        repeatActiveUsers,
        twoPlusGenerationUsers,
        threePlusGenerationUsers,
        quotaPressureUsers,
        avgSuccessfulGenerationsPerActive,
      },
      today,
      yesterday,
      last7,
      last30,
      rates: {
        activationPerSignup30d: pctValue(
          last30.activeGenerators,
          last30.signups,
        ),
        repeatActive30d: pctValue(repeatActiveUsers, activeUsers30.size),
        twoPlusGeneration30d: pctValue(
          twoPlusGenerationUsers,
          activeUsers30.size,
        ),
        quotaPressure30d: pctValue(quotaPressureUsers, activeUsers30.size),
        limitHitsPerActiveGenerator30d: pctValue(
          last30.limitHits,
          activeUsers30.size,
        ),
        limitToPaywall30d: pctValue(last30.paywallShown, last30.limitHits),
        paywallToCheckout30d: pctValue(
          last30.checkoutStart,
          last30.paywallShown,
        ),
        checkoutOpenRate30d: pctValue(
          last30.checkoutOpened,
          last30.checkoutStart,
        ),
        signupToPaid30d: pctValue(last30.paidSignups, last30.signups),
      },
      daily,
      topEvents: Array.from(eventCounts.entries())
        .sort((a, b) => b[1] - a[1])
        .slice(0, 20)
        .map(([event, count]) => ({ event, count })),
      eventSummary: {
        categories: Array.from(eventCategoryCounts.entries())
          .sort((a, b) => b[1] - a[1])
          .map(([category, count]) => ({ category, count })),
        uninstallReasons: Array.from(uninstallReasonCounts.values()).sort(
          (a, b) => b.count - a.count,
        ),
        recentImportantEvents,
      },
      oneGenerationTargets,
      notes: [
        "Chrome Web Store impressions, visitors, installs, uninstall rate, and rating count still need to be read from Chrome Web Store dashboard.",
        "TrustMRR/Stripe MRR and churn should remain the source of truth for revenue.",
      ],
    });
  } catch (error: any) {
    return res.status(500).json({ error: error.message });
  }
}

async function enrichAdminUsers(
  users: ProfileRow[],
  todayStart?: string,
  todayEnd?: string,
) {
  if (users.length === 0) return [];

  const ids = users.map((user) => user.id);
  const now = Date.now();
  const nowIso = new Date(now).toISOString();

  const [
    { data: recentLogs },
    { data: activeRateLimits },
    attributionResult,
    webActivity,
  ] = await Promise.all([
    supabase
      .from("api_logs")
      .select("user_id, user_email, ip_address, created_at")
      .in("user_id", ids)
      .order("created_at", { ascending: false })
      .limit(Math.min(ids.length * 25, 1000)),
    supabase
      .from("rate_limits")
      .select("user_id, window_type, count, expires_at")
      .in("user_id", ids)
      .or(`expires_at.gt.${nowIso},expires_at.is.null`),
    fetchAttributionRowsByIds(
      "user_attributions",
      "user_id, source, referrer_host, campaign, claimed_at",
      "user_id",
      ids,
    )
      .then((result) => ({ rows: result.rows, available: true }))
      .catch(() => ({ rows: [], available: false })),
    Promise.resolve(
      supabase
        .from("api_logs")
        .select("user_id")
        .in("user_id", ids)
        .gte("created_at", new Date(now - 30 * 86400000).toISOString())
        .or(
          "full_request_body->>client.eq.mobile_web,full_request_body->>source.eq.mobile_web",
        )
        .order("created_at", { ascending: false })
        .limit(5000),
    )
      .then((result) => (result.error ? [] : result.data || []))
      .catch(() => []),
  ]);

  const webAppUsers = new Set(webActivity.map((row: any) => row.user_id));

  const attributionByUser = new Map(
    attributionResult.rows.map((row: any) => [row.user_id, row]),
  );

  const lastActiveMap = new Map<string, string>();
  const lastIpMap = new Map<string, string>();
  const rateLimitMap = new Map<string, RateLimitRow[]>();

  (recentLogs || []).forEach((log: any) => {
    if (!log.user_id) return;
    if (!lastActiveMap.has(log.user_id)) {
      lastActiveMap.set(log.user_id, log.created_at);
    }
    if (log.ip_address && !lastIpMap.has(log.user_id)) {
      lastIpMap.set(log.user_id, log.ip_address);
    }
  });

  const missingIpEmailToUserId = new Map(
    users
      .filter((user) => user.email && !lastIpMap.has(user.id))
      .map((user) => [String(user.email).toLowerCase(), user.id]),
  );
  if (missingIpEmailToUserId.size) {
    const { data: authLogs } = await supabase
      .from("api_logs")
      .select("user_email, ip_address, created_at")
      .eq("endpoint", "/api/auth/magic-link")
      .in("user_email", Array.from(missingIpEmailToUserId.keys()))
      .order("created_at", { ascending: false })
      .limit(Math.min(missingIpEmailToUserId.size * 5, 500));

    (authLogs || []).forEach((log: any) => {
      const userId = missingIpEmailToUserId.get(
        String(log.user_email || "").toLowerCase(),
      );
      if (userId && log.ip_address && !lastIpMap.has(userId)) {
        lastIpMap.set(userId, log.ip_address);
      }
    });
  }

  (activeRateLimits || []).forEach((limit: RateLimitRow) => {
    if (!rateLimitMap.has(limit.user_id)) rateLimitMap.set(limit.user_id, []);
    rateLimitMap.get(limit.user_id)?.push(limit);
  });

  return users.map((user) => {
    const { unsubscribe_token: unsubscribeToken, ...safeUser } = user;
    const tierKey = getEffectiveTier(user);
    const tierConfig = getTierConfigForProfile(user, "current");
    const limits = rateLimitMap.get(user.id) || [];
    const dayCount = getLimitCount(limits, "day");
    const monthCount = user.api_calls_this_month || 0;
    const maxDay = getAdminEffectiveLimit(
      user,
      "daily",
      tierConfig.limits.daily,
    );
    const maxMonth = getAdminEffectiveLimit(
      user,
      "monthly",
      tierConfig.limits.monthly,
    );
    const dayPercent = maxDay ? Math.round((dayCount / maxDay) * 100) : 0;
    const monthPercent = maxMonth
      ? Math.round((monthCount / maxMonth) * 100)
      : 0;
    const createdAt = new Date(user.created_at).getTime();
    const isNewToday = Boolean(
      todayStart &&
      todayEnd &&
      user.created_at >= todayStart &&
      user.created_at < todayEnd,
    );

    return {
      ...safeUser,
      web_app_observed: webAppUsers.has(user.id),
      acquisition_source: sanitizeAttributionSource(
        attributionByUser.get(user.id)?.source,
      ),
      acquisition_referrer_host: sanitizeReferrerHost(
        attributionByUser.get(user.id)?.referrer_host,
      ),
      acquisition_status: attributionResult.available
        ? "available"
        : "unavailable",
      acquisition_campaign: attributionByUser.get(user.id)?.campaign || null,
      acquisition_claimed_at:
        attributionByUser.get(user.id)?.claimed_at || null,
      subscription_tier: tierKey,
      subscription_status: user.subscription_status || "unknown",
      email_can_contact: Boolean(
        user.email && user.email_subscribed && unsubscribeToken,
      ),
      api_calls_this_month: monthCount,
      last_active: lastActiveMap.get(user.id) || null,
      last_ip_address: lastIpMap.get(user.id) || null,
      limits,
      max_limits: {
        day: tierKey === "free" ? null : maxDay,
        month: tierKey === "free" ? FREE_LIFETIME_LIMIT : maxMonth,
      },
      usage: {
        day: tierKey === "free" ? null : dayCount,
        month:
          tierKey === "free"
            ? user.free_lifetime_generations_used || 0
            : monthCount,
        day_percent: dayPercent,
        month_percent:
          tierKey === "free"
            ? Math.round(
                ((user.free_lifetime_generations_used || 0) /
                  FREE_LIFETIME_LIMIT) *
                  100,
              )
            : monthPercent,
        month_remaining:
          tierKey === "free"
            ? Math.max(
                FREE_LIFETIME_LIMIT -
                  (user.free_lifetime_generations_used || 0),
                0,
              )
            : Math.max((maxMonth || 0) - monthCount, 0),
        pack_credits: user.pack_credits || 0,
      },
      days_since_signup: Math.max(
        0,
        Math.floor((now - createdAt) / (24 * 60 * 60 * 1000)),
      ),
      is_new_today: isNewToday,
      is_at_risk: dayPercent >= 80 || monthPercent >= 80,
    };
  });
}

async function handleListUsers(req: VercelRequest, res: VercelResponse) {
  try {
    const page = parsePositiveInt(req.query.page, 1, 10000);
    const limit = parsePositiveInt(req.query.limit, 50, 100);
    const offset = (page - 1) * limit;
    const segment = normalizeSegment(req.query.segment);
    const sort = normalizeSort(req.query.sort);
    const todayStart = getQueryString(req.query.today_start);
    const todayEnd = getQueryString(req.query.today_end);
    const isProfileSearch = hasProfileSearch(req);

    if (segment === "active" && !isProfileSearch) {
      const { data: recentLogs, error: logsError } = await supabase
        .from("api_logs")
        .select("user_id, created_at")
        .not("user_id", "is", null)
        .order("created_at", { ascending: false })
        .limit(2000);

      if (logsError) throw logsError;

      const orderedIds: string[] = [];
      (recentLogs || []).forEach((log: any) => {
        if (log.user_id && !orderedIds.includes(log.user_id)) {
          orderedIds.push(log.user_id);
        }
      });

      if (orderedIds.length === 0) {
        return res.status(200).json({
          users: [],
          pagination: { page, limit, total: 0, totalPages: 0 },
          segment,
        });
      }

      let activeQuery = supabase
        .from("profiles")
        .select(PROFILE_SELECT)
        .in("id", orderedIds.slice(0, 1000));
      activeQuery = applyProfileFilters(activeQuery, req);

      const { data: activeProfiles, error: profilesError } = await activeQuery;
      if (profilesError) throw profilesError;

      const activeOrder = new Map(orderedIds.map((id, index) => [id, index]));
      const filteredUsers = ((activeProfiles || []) as ProfileRow[])
        .filter((user) => matchesInMemoryFilters(user, req))
        .sort(
          (a, b) => (activeOrder.get(a.id) || 0) - (activeOrder.get(b.id) || 0),
        );
      const pageUsers = filteredUsers.slice(offset, offset + limit);

      return res.status(200).json({
        users: await enrichAdminUsers(pageUsers, todayStart, todayEnd),
        pagination: {
          page,
          limit,
          total: filteredUsers.length,
          totalPages: Math.ceil(filteredUsers.length / limit),
        },
        segment,
      });
    }

    if (segment === "at-risk") {
      let riskQuery = supabase
        .from("profiles")
        .select(PROFILE_SELECT)
        .order("api_calls_this_month", { ascending: false, nullsFirst: false })
        .limit(1000);
      riskQuery = applyProfileFilters(riskQuery, req);

      const { data: riskProfiles, error: riskError } = await riskQuery;
      if (riskError) throw riskError;

      const enriched = await enrichAdminUsers(
        (riskProfiles || []) as ProfileRow[],
        todayStart,
        todayEnd,
      );
      const atRiskUsers = enriched.filter((user) => user.is_at_risk);
      const pageUsers = atRiskUsers.slice(offset, offset + limit);

      return res.status(200).json({
        users: pageUsers,
        pagination: {
          page,
          limit,
          total: atRiskUsers.length,
          totalPages: Math.ceil(atRiskUsers.length / limit),
        },
        segment,
      });
    }

    let query = supabase
      .from("profiles")
      .select(PROFILE_SELECT, { count: "exact" });

    if (segment === "today" && todayStart && todayEnd) {
      query = query.gte("created_at", todayStart).lt("created_at", todayEnd);
    }

    if (segment === "paid") {
      query = query
        .neq("subscription_tier", "free")
        .in("subscription_status", [
          "active",
          "canceling",
          "trialing",
          "past_due",
        ]);
    }

    query = applyProfileFilters(query, req);
    query = applyProfileSort(query, sort, segment).range(
      offset,
      offset + limit - 1,
    );

    const { data: users, error, count } = await query;
    if (error) throw error;

    return res.status(200).json({
      users: await enrichAdminUsers(
        (users || []) as ProfileRow[],
        todayStart,
        todayEnd,
      ),
      pagination: {
        page,
        limit,
        total: count || 0,
        totalPages: Math.ceil((count || 0) / limit),
      },
      segment,
    });
  } catch (error: any) {
    console.error("Error listing admin users:", error);
    return res.status(500).json({ error: error.message });
  }
}

function getLogBody(log: any) {
  if (!log?.full_request_body) return {};
  if (typeof log.full_request_body === "string") {
    try {
      return JSON.parse(log.full_request_body);
    } catch {
      return {};
    }
  }
  return log.full_request_body;
}

function getLogEventName(log: any) {
  return typeof log?.endpoint === "string" && log.endpoint.startsWith("/event/")
    ? log.endpoint.replace("/event/", "")
    : log?.endpoint || "unknown";
}

function getLogAnalyticsClientId(log: any) {
  const body = getLogBody(log);
  return body?.context?.analyticsClientId || null;
}

async function attachSignedDebugImages(log: any) {
  const body = getLogBody(log);
  const debugImages = body?.debugImages;
  const images = Array.isArray(debugImages?.images)
    ? debugImages.images.filter((image: any) => image?.path)
    : [];

  if (!images.length) return log;

  const signedImages = [...debugImages.images];
  const byBucket = new Map<string, any[]>();

  images.forEach((image: any) => {
    const bucket = image.bucket || debugImages.bucket || "temp-uploads";
    if (!byBucket.has(bucket)) byBucket.set(bucket, []);
    byBucket.get(bucket)!.push(image);
  });

  for (const [bucket, bucketImages] of byBucket) {
    const { data, error } = await supabase.storage
      .from(bucket)
      .createSignedUrls(
        bucketImages.map((image: any) => image.path),
        60 * 60,
      );

    if (error) {
      console.warn("Could not sign generation debug images:", error.message);
      continue;
    }

    (data || []).forEach((signed: any, index: number) => {
      const original = bucketImages[index];
      const position = signedImages.indexOf(original);
      if (position >= 0) {
        signedImages[position] = {
          ...original,
          signedUrl: signed?.signedUrl || null,
        };
      }
    });
  }

  return {
    ...log,
    full_request_body: {
      ...body,
      debugImages: {
        ...debugImages,
        images: signedImages,
      },
    },
  };
}

function getJourneyStage(log: any) {
  const event = getLogEventName(log);
  if (event === "signed_out_tools_ready") return "Reached Vinted signed out";
  if (event === "signin_cta_click") return "Clicked sign in";
  if (event === "magic_link_request" || event === "magic_link_sent") {
    return "Email sign in";
  }
  if (event === "auth_success") return "Signed in";
  if (event === "auth_vinted_cta_click") return "Opened Vinted after auth";
  if (event === "auth_callback_exit") return "Left auth success page";
  if (event === "auth_plans_click") return "Viewed plans after auth";
  if (event === "listing_tools_ready") return "Tools loaded on Vinted";
  if (event === "generate_click") return "Clicked generate";
  if (event === "generate_request") return "Generation requested";
  if (event === "/api/generate") return "Generation API";
  if (event === "generate_success") return "Generated";
  if (event === "generation_output_edited") return "Edited generated output";
  if (event === "generate_missing_photo") return "No photo uploaded";
  if (event === "generate_error") return "Generation error";
  if (event === "generate_limit_hit") return "Limit hit";
  if (event === "account_paused_shown") return "Account paused shown";
  if (event === "phone_upload_start") return "Phone upload started";
  if (event === "phone_upload_send_summary") return "Phone upload sent";
  if (event === "phone_upload_complete") return "Phone upload completed";
  if (event === "phone_upload_error") return "Phone upload error";
  if (event === "batch_start") return "Batch started";
  if (event === "batch_complete") return "Batch completed";
  if (event === "batch_error") return "Batch error";
  if (event === "extension_uninstalled") return "Extension uninstalled";
  if (event === "uninstall_feedback_submitted") return "Uninstall feedback";
  return event;
}

function compactJourneyLog(log: any) {
  const body = getLogBody(log);
  const context = body?.context || null;
  return {
    id: log.id,
    created_at: log.created_at,
    endpoint: log.endpoint,
    event: getLogEventName(log),
    stage: getJourneyStage(log),
    user_id: log.user_id,
    user_email: log.user_email,
    response_status: log.response_status,
    origin: log.origin,
    ip_address: log.ip_address || null,
    page: body?.page || null,
    source: body?.source || null,
    context,
    analyticsClientId: context?.analyticsClientId || null,
    generated_title: log.generated_title || null,
    has_generated_description: Boolean(log.generated_description),
    image_count: (() => {
      try {
        if (typeof log.image_urls === "string")
          return JSON.parse(log.image_urls).length;
        if (Array.isArray(log.image_urls)) return log.image_urls.length;
      } catch {
        return 0;
      }
      return 0;
    })(),
  };
}

const JOURNEY_STEPS = [
  {
    key: "signed_out_vinted",
    label: "Reached Vinted",
    events: ["signed_out_tools_ready", "listing_tools_ready"],
  },
  {
    key: "signin_clicked",
    label: "Clicked sign in",
    events: [
      "signin_cta_click",
      "magic_link_request",
      "magic_link_sent",
      "auth_success",
    ],
  },
  {
    key: "auth_completed",
    label: "Signed in",
    events: ["auth_success"],
  },
  {
    key: "returned_to_vinted",
    label: "Returned to Vinted",
    events: ["auth_vinted_cta_click", "listing_tools_ready"],
  },
  {
    key: "tools_loaded",
    label: "Tools loaded",
    events: ["listing_tools_ready"],
  },
  {
    key: "generate_attempted",
    label: "Tried generate",
    events: [
      "generate_click",
      "generate_missing_photo",
      "generate_request",
      "/api/generate",
      "generate_success",
    ],
  },
  {
    key: "generated",
    label: "Got output",
    events: ["generate_success"],
  },
];

function getJourneySummary(events: any[]) {
  const eventNames = new Set(events.map((event) => event.event));
  const lastEvent = events[events.length - 1] || null;
  const latestUninstall = [...events]
    .reverse()
    .find(
      (event) =>
        event.event === "extension_uninstalled" ||
        event.event === "uninstall_feedback_submitted",
    );
  const uninstallReason =
    latestUninstall?.context?.reasonLabel || latestUninstall?.context?.reason;
  const latestPaused = [...events].reverse().find((event) => {
    return (
      event.event === "account_paused_shown" ||
      (event.event === "generate_limit_hit" &&
        event.context?.code === "account_paused")
    );
  });

  const steps = JOURNEY_STEPS.map((step) => ({
    key: step.key,
    label: step.label,
    complete: step.events.some((event) => eventNames.has(event)),
  }));

  let status = "No tracked activity";
  let tone = "neutral";

  if (latestUninstall) {
    status = uninstallReason
      ? `Uninstalled: ${uninstallReason}`
      : "Uninstalled";
    tone = "danger";
  } else if (latestPaused) {
    status = "Account paused shown";
    tone = "warning";
  } else if (eventNames.has("generate_success")) {
    status = "Generated successfully";
    tone = "success";
  } else if (eventNames.has("generate_limit_hit")) {
    status = "Hit usage limit";
    tone = "warning";
  } else if (eventNames.has("generate_error")) {
    status = "Generation error";
    tone = "danger";
  } else if (eventNames.has("generate_request")) {
    status = "Generation requested";
    tone = "warning";
  } else if (eventNames.has("generate_missing_photo")) {
    status = "Missing photos";
    tone = "warning";
  } else if (eventNames.has("generate_click")) {
    status = "Clicked generate";
    tone = "neutral";
  } else if (eventNames.has("listing_tools_ready")) {
    status = "Tools loaded";
    tone = "neutral";
  } else if (eventNames.has("auth_success")) {
    status = "Signed in";
    tone = "neutral";
  } else if (eventNames.has("signin_cta_click")) {
    status = "Clicked sign in";
    tone = "neutral";
  } else if (eventNames.has("signed_out_tools_ready")) {
    status = "Reached Vinted signed out";
    tone = "neutral";
  } else if (lastEvent) {
    status = lastEvent.stage || lastEvent.event || "Tracked activity";
  }

  return {
    status,
    tone,
    lastStage: lastEvent?.stage || null,
    steps,
  };
}

async function handleUserJourney(req: VercelRequest, res: VercelResponse) {
  try {
    const userId = getQueryString(req.query.user_id);
    let email = getQueryString(req.query.email);
    const requestedClientId = getQueryString(req.query.analytics_client_id);
    const days = parsePositiveInt(req.query.days, 14, 90);
    const since = new Date(
      Date.now() - days * 24 * 60 * 60 * 1000,
    ).toISOString();

    if (!userId && !email && !requestedClientId) {
      return res
        .status(400)
        .json({ error: "user_id, email, or analytics_client_id is required" });
    }

    let profile: ProfileRow | null = null;
    if (userId || email) {
      let profileQuery = supabase
        .from("profiles")
        .select(PROFILE_SELECT)
        .limit(1);
      profileQuery = userId
        ? profileQuery.eq("id", userId)
        : profileQuery.eq("email", email);
      const { data: profiles, error } = await profileQuery;
      if (error) throw error;
      profile = ((profiles || [])[0] || null) as ProfileRow | null;
      if (!email && profile?.email) email = profile.email;
    }

    const linkedFilters: string[] = [];
    if (userId) linkedFilters.push(`user_id.eq.${userId}`);
    if (email) linkedFilters.push(`user_email.eq.${email}`);

    let linkedLogs: any[] = [];
    if (linkedFilters.length) {
      const { data: eventLogs, error: eventLogsError } = await supabase
        .from("api_logs")
        .select(JOURNEY_EVENT_LOG_SELECT)
        .or(linkedFilters.join(","))
        .like("endpoint", "/event/%")
        .gte("created_at", since)
        .order("created_at", { ascending: true })
        .limit(500);
      if (eventLogsError) throw eventLogsError;

      const { data: apiLogs, error: apiLogsError } = await supabase
        .from("api_logs")
        .select(JOURNEY_COMPACT_LOG_SELECT)
        .or(linkedFilters.join(","))
        .not("endpoint", "like", "/event/%")
        .gte("created_at", since)
        .order("created_at", { ascending: true })
        .limit(500);
      if (apiLogsError) throw apiLogsError;

      linkedLogs = [...(eventLogs || []), ...(apiLogs || [])];
    }

    const clientIds = new Set<string>();
    if (requestedClientId) clientIds.add(requestedClientId);
    linkedLogs.forEach((log) => {
      const clientId = getLogAnalyticsClientId(log);
      if (clientId) clientIds.add(clientId);
    });

    let correlatedLogs: any[] = [];
    if (clientIds.size) {
      const { data, error } = await supabase
        .from("api_logs")
        .select(JOURNEY_EVENT_LOG_SELECT)
        .in(
          "full_request_body->context->>analyticsClientId",
          Array.from(clientIds),
        )
        .like("endpoint", "/event/%")
        .gte("created_at", since)
        .order("created_at", { ascending: true })
        .limit(1000);
      if (error) throw error;
      correlatedLogs = data || [];
    }

    const deduped = new Map<string, any>();
    [...linkedLogs, ...correlatedLogs].forEach((log) => {
      if (log?.id) deduped.set(log.id, log);
    });

    const dedupedLogs = Array.from(deduped.values()).sort((a, b) =>
      a.created_at.localeCompare(b.created_at),
    );
    const linkedUserIds = Array.from(
      new Set(dedupedLogs.map((log) => log.user_id).filter(Boolean)),
    );
    const linkedUserEmails = Array.from(
      new Set(dedupedLogs.map((log) => log.user_email).filter(Boolean)),
    );
    let linkedProfiles: ProfileRow[] = [];

    if (linkedUserIds.length || linkedUserEmails.length) {
      const linkedProfilesQuery = supabase
        .from("profiles")
        .select(PROFILE_SELECT)
        .limit(20);
      const profileFilters = [
        ...linkedUserIds.map((id) => `id.eq.${id}`),
        ...linkedUserEmails.map((linkedEmail) => `email.eq.${linkedEmail}`),
      ];
      const { data, error } = await linkedProfilesQuery.or(
        profileFilters.join(","),
      );
      if (error) throw error;
      linkedProfiles = (data || []) as ProfileRow[];
    }

    const profileById = new Map(linkedProfiles.map((item) => [item.id, item]));
    const profileByEmail = new Map(
      linkedProfiles
        .filter((item) => item.email)
        .map((item) => [item.email as string, item]),
    );
    const linkedUserMap = new Map<string, any>();
    dedupedLogs.forEach((log) => {
      const key = log.user_id || log.user_email;
      if (!key) return;
      const linkedProfile =
        (log.user_id && profileById.get(log.user_id)) ||
        (log.user_email && profileByEmail.get(log.user_email));
      const existing = linkedUserMap.get(key) || {
        id: linkedProfile?.id || log.user_id || null,
        email: linkedProfile?.email || log.user_email || null,
        subscription_tier: linkedProfile?.subscription_tier || null,
        subscription_status: linkedProfile?.subscription_status || null,
        eventCount: 0,
        firstSeenAt: log.created_at,
        lastSeenAt: log.created_at,
      };
      existing.eventCount += 1;
      existing.firstSeenAt =
        log.created_at < existing.firstSeenAt
          ? log.created_at
          : existing.firstSeenAt;
      existing.lastSeenAt =
        log.created_at > existing.lastSeenAt
          ? log.created_at
          : existing.lastSeenAt;
      linkedUserMap.set(key, existing);
    });

    const linkedUsers = Array.from(linkedUserMap.values()).sort((a, b) =>
      b.lastSeenAt.localeCompare(a.lastSeenAt),
    );
    if (!profile && linkedUsers.length === 1) {
      const linkedUser = linkedUsers[0];
      profile =
        (linkedUser.id && profileById.get(linkedUser.id)) ||
        (linkedUser.email && profileByEmail.get(linkedUser.email)) ||
        ({
          id: linkedUser.id,
          email: linkedUser.email,
          subscription_tier: linkedUser.subscription_tier,
          subscription_status: linkedUser.subscription_status,
        } as ProfileRow);
    }

    const events = dedupedLogs.map(compactJourneyLog);

    const lastEvent = events[events.length - 1] || null;
    const journeySummary = getJourneySummary(events);

    return res.status(200).json({
      profile,
      linkedUsers,
      analyticsClientIds: Array.from(clientIds),
      summary: {
        days,
        eventCount: events.length,
        firstSeenAt: events[0]?.created_at || null,
        lastSeenAt: lastEvent?.created_at || null,
        dropoff: journeySummary.status,
        ...journeySummary,
      },
      events,
    });
  } catch (error: any) {
    console.error("Error loading user journey:", error);
    return res.status(500).json({ error: error.message });
  }
}

async function getRelatedLogTarget(req: VercelRequest) {
  const search = (getQueryString(req.query.search) || "").trim();
  const relatedUserId = (
    getQueryString(req.query.related_user_id) || ""
  ).trim();
  const relatedEmail = (
    getQueryString(req.query.related_email) ||
    (!req.query.user_id && search.includes("@") ? search : "")
  ).trim();

  if (
    !relatedUserId &&
    (relatedEmail || (!req.query.user_id && UUID_PATTERN.test(search)))
  ) {
    let query = supabase.from("profiles").select("id");
    query = relatedEmail
      ? query.ilike("email", relatedEmail.replace(/[%_]/g, "\\$&"))
      : query.eq("id", search);
    const { data, error } = await query.limit(1).maybeSingle();
    if (error) throw error;
    if (data?.id) return { userId: data.id, email: relatedEmail || null };
  }

  if (!relatedUserId && !relatedEmail) return null;

  return {
    userId: relatedUserId || null,
    email: relatedEmail || null,
  };
}

async function handleLogDetail(req: VercelRequest, res: VercelResponse) {
  try {
    const id = (getQueryString(req.query.id) || "").trim();
    if (!id) return res.status(400).json({ error: "id is required" });

    const { data, error } = await supabase
      .from("api_logs")
      .select(LOG_SELECT)
      .eq("id", id)
      .single();
    if (error) throw error;

    const log = await attachSignedDebugImages(data);
    if (data.full_request_body?.inputPhotoReview) {
      const { signInputPhotoReview } =
        await import("../../utils/inputPhotoReview.js");
      try {
        log.inputPhotoReviewImages = await signInputPhotoReview(data);
      } catch {
        log.inputPhotoReviewImages = [];
        log.inputPhotoReviewStatus = "storage_unavailable";
      }
    }
    res.setHeader("Cache-Control", "private, no-store");
    return res.status(200).json({ log });
  } catch (error: any) {
    console.error("Error fetching log detail:", error);
    return res.status(500).json({ error: error.message });
  }
}

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const IPV4_PATTERN =
  /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;
const IPV6_PATTERN = /^[0-9a-f:.]{2,45}$/i;

function isLikelyIpSearch(value: string) {
  const search = value.trim();
  if (IPV4_PATTERN.test(search)) return true;
  return search.includes(":") && IPV6_PATTERN.test(search);
}

function isKnownLogEvent(search: string) {
  return Object.prototype.hasOwnProperty.call(
    eventDefinitions,
    search.toLowerCase(),
  );
}
function buildLogSearchFilter(search: string) {
  if (isKnownLogEvent(search))
    return `endpoint.eq./event/${search.toLowerCase()}`;
  if (/^\/(?:api|event)\/[a-z0-9_/-]+$/i.test(search))
    return `endpoint.eq.${search}`;
  if (isLikelyIpSearch(search)) return `ip_address.eq.${search}`;
  const safeSearch = search.replace(/[%_,]/g, "\\$&");
  const filters = search.includes("@")
    ? [`user_email.eq.${safeSearch}`]
    : [`user_email.ilike.%${safeSearch}%`, `endpoint.ilike.%${safeSearch}%`];

  if (UUID_PATTERN.test(search)) {
    filters.push(
      `user_id.eq.${search}`,
      `full_request_body->context->>analyticsClientId.eq.${search}`,
    );
  }

  if (isLikelyIpSearch(search)) {
    filters.push(`ip_address.eq.${search}`);
  }

  return filters.join(",");
}

// --- LOGIC: View Logs ---
async function handleViewLogs(req: VercelRequest, res: VercelResponse) {
  try {
    const page = parseInt(req.query.page as string) || 1;
    const limit = Math.min(parseInt(req.query.limit as string) || 50, 200);
    const offset = (page - 1) * limit;

    const suspiciousOnly = req.query.suspicious === "true";
    const userId = req.query.user_id as string;
    const startDate = req.query.start_date as string;
    const endDate = req.query.end_date as string;
    const logType = (req.query.log_type as string) || "generation";
    const search = (getQueryString(req.query.search) || "").trim();
    const statusFilter = getQueryString(req.query.status_filter) || "all";
    const relatedLogTarget = await getRelatedLogTarget(req);
    const authSummary =
      req.query.auth_summary === "true" && ["all", "events"].includes(logType);
    const logTable = authSummary ? "admin_log_activity" : "api_logs";
    const applyAuthFilter = (query: any) => {
      if (!authSummary) return query;
      if (
        req.query.activity_only === "true" &&
        ["all", "sign_in_required"].includes(statusFilter) &&
        (!search || relatedLogTarget)
      )
        query = query.eq("auth_warning_resolved", false);
      if (statusFilter === "sign_in_required")
        query = query.eq("auth_sign_in_required", true);
      return query;
    };
    const boundedSearch = Boolean(
      search || (relatedLogTarget?.email && !relatedLogTarget.userId),
    );
    const useLookahead =
      boundedSearch ||
      (authSummary &&
        statusFilter !== "sign_in_required" &&
        !userId &&
        !relatedLogTarget?.userId);
    const searchWindowDays =
      boundedSearch &&
      !startDate &&
      !userId &&
      !relatedLogTarget?.userId &&
      !isKnownLogEvent(search) &&
      !/^\/(?:api|event)\/[a-z0-9_/-]+$/i.test(search) &&
      !isLikelyIpSearch(search)
        ? 30
        : undefined;

    const applyLogTypeFilter = (query: any) => {
      // Apply before range/count. Never hide failures or flagged records.
      // Raw API reads remain forensic unless the admin UI opts into activity.
      if (
        req.query.activity_only === "true" &&
        ["all", "events"].includes(logType)
      )
        query = query.or(
          "response_status.gte.400,suspicious_activity.eq.true,and(endpoint.neq./event/listing_tools_ready,endpoint.neq./event/web_app_view,endpoint.neq./event/session_restored,or(endpoint.neq./event/model_view_opened,full_request_body->context->>target.eq.preview),or(endpoint.neq./event/auth_complete,full_request_body->context->>method.is.null,full_request_body->context->>method.neq.session))",
        );
      if (logType === "all") return query;
      if (logType === "events") return query.like("endpoint", "/event/%");
      if (logType === "system") {
        return query
          .neq("endpoint", "/api/generate")
          .not("endpoint", "like", "/event/%");
      }
      return query.eq("endpoint", "/api/generate");
    };

    const applyAccountFilter = (query: any) => {
      if (userId) return query.eq("user_id", userId);
      if (relatedLogTarget?.userId)
        return query.eq("user_id", relatedLogTarget.userId);
      if (relatedLogTarget?.email)
        return query.eq("user_email", relatedLogTarget.email);
      return query;
    };

    const logListSelect =
      logType === "generation"
        ? LOG_GENERATION_LIST_SELECT
        : LOG_LIST_SELECT +
          (authSummary ? ", admin_auth, auth_account_email" : "");

    let query = applyLogTypeFilter(
      supabase
        .from(logTable)
        .select(logListSelect)
        .order("created_at", { ascending: false })
        .range(offset, offset + limit - 1 + (useLookahead ? 1 : 0)),
    );

    if (suspiciousOnly) query = query.eq("suspicious_activity", true);
    if (statusFilter === "error") query = query.gte("response_status", 400);
    if (statusFilter === "flagged")
      query = query.eq("suspicious_activity", true);
    query = applyAuthFilter(applyAccountFilter(query));
    if (startDate) query = query.gte("created_at", startDate);
    else if (searchWindowDays)
      query = query.gte(
        "created_at",
        new Date(Date.now() - searchWindowDays * 86400000).toISOString(),
      );
    if (endDate) query = query.lte("created_at", endDate);
    if (!relatedLogTarget && search) {
      query = query.or(buildLogSearchFilter(search));
    }

    const { data: logs, error: logsError } = await query;

    if (logsError) {
      console.error("Error fetching logs:", logsError);
      return res.status(500).json({ error: "Failed to fetch logs" });
    }
    // A search-wide exact count can time out even when the requested recent
    // rows are ready. One extra row proves Next without another table scan.
    if (useLookahead)
      return res.status(200).json({
        logs: attachOpenAICostsToLogs((logs || []).slice(0, limit)),
        pagination: {
          page,
          limit,
          total: null,
          totalPages: null,
          hasMore: (logs || []).length > limit,
          searchWindowDays,
        },
      });

    let countQuery = applyLogTypeFilter(
      supabase.from(logTable).select("id", { count: "exact", head: true }),
    );

    if (suspiciousOnly) countQuery = countQuery.eq("suspicious_activity", true);
    if (statusFilter === "error")
      countQuery = countQuery.gte("response_status", 400);
    if (statusFilter === "flagged")
      countQuery = countQuery.eq("suspicious_activity", true);
    countQuery = applyAuthFilter(applyAccountFilter(countQuery));
    if (startDate) countQuery = countQuery.gte("created_at", startDate);
    if (endDate) countQuery = countQuery.lte("created_at", endDate);
    if (!relatedLogTarget && search) {
      countQuery = countQuery.or(buildLogSearchFilter(search));
    }

    const { count, error: countError } = await countQuery;
    if (countError) {
      console.error("Error counting logs:", countError);
      return res.status(500).json({ error: "Failed to count logs" });
    }

    const enrichedLogs = attachOpenAICostsToLogs(logs || []);

    return res.status(200).json({
      logs: enrichedLogs,
      pagination: {
        page,
        limit,
        total: count || 0,
        totalPages: Math.ceil((count || 0) / limit),
      },
    });
  } catch (error: any) {
    return res.status(500).json({ error: error.message });
  }
}

// --- LOGIC: Usage Stats ---
type OpenAICostLog = {
  created_at: string;
  endpoint?: string | null;
  user_id?: string | null;
  user_email?: string | null;
  response_status?: number | null;
  openai_model?: string | null;
  openai_tokens_used?: number | null;
  openai_prompt_tokens?: number | null;
  openai_completion_tokens?: number | null;
  openai_cached_tokens?: number | null;
  processing_duration_ms?: number | null;
  openai_billing?: unknown;
};

function getLogEstimatedOpenAICost(log: OpenAICostLog) {
  const billing = log.openai_billing;
  const serviceTier =
    billing &&
    typeof billing === "object" &&
    "serviceTier" in billing &&
    typeof billing.serviceTier === "string"
      ? billing.serviceTier
      : null;
  const cacheWriteTokens =
    billing &&
    typeof billing === "object" &&
    "cacheWriteTokens" in billing &&
    typeof billing.cacheWriteTokens === "number"
      ? billing.cacheWriteTokens
      : 0;
  return estimateOpenAICostUsd({
    model: log.openai_model,
    promptTokens: log.openai_prompt_tokens,
    completionTokens: log.openai_completion_tokens,
    cachedTokens: log.openai_cached_tokens,
    totalTokens: log.openai_tokens_used,
    serviceTier,
    cacheWriteTokens,
  });
}

function attachOpenAICostsToLogs<T extends OpenAICostLog>(logs: T[]) {
  return logs.map((log) => {
    const estimatedCost = getLogEstimatedOpenAICost(log);
    return {
      ...log,
      openai_billable_model: getBillableOpenAIModel(log.openai_model) || null,
      openai_estimated_cost_usd: estimatedCost,
      openai_cost_known: typeof estimatedCost === "number",
    };
  });
}

async function fetchOpenAICostLogsForWindow(windowStartIso: string) {
  const pageSize = 1000;
  const logs: OpenAICostLog[] = [];
  let page = 0;
  let pagesFetched = 0;

  while (true) {
    const from = page * pageSize;
    const to = from + pageSize - 1;
    const { data, error } = await supabase
      .from("api_logs")
      .select(
        "created_at, user_id, user_email, response_status, openai_model, openai_tokens_used, openai_prompt_tokens, openai_completion_tokens, openai_cached_tokens, openai_billing:full_request_body->openaiBilling, processing_duration_ms",
      )
      .eq("endpoint", "/api/generate")
      .gte("created_at", windowStartIso)
      .order("created_at", { ascending: false })
      .range(from, to);

    if (error) throw error;

    const pageLogs = (data || []) as OpenAICostLog[];
    logs.push(...pageLogs);
    if (pageLogs.length > 0) {
      pagesFetched += 1;
    }

    if (pageLogs.length < pageSize) {
      return {
        logs,
        pageSize,
        pagesFetched,
      };
    }

    page += 1;
  }
}

async function fetchMonthlyAiCostRows(
  table: string,
  fields: string,
  windowStartIso: string,
  endpoint?: string,
) {
  const rows: any[] = [];
  const pageSize = 1000;
  for (let page = 0; ; page += 1) {
    let query = supabase
      .from(table)
      .select(fields)
      .gte("created_at", windowStartIso);
    if (endpoint) query = query.eq("endpoint", endpoint);
    const { data, error } = await query
      .order("created_at", { ascending: false })
      .range(page * pageSize, (page + 1) * pageSize - 1);
    if (error) throw error;
    rows.push(...(data || []));
    if (!data || data.length < pageSize) return rows;
  }
}

function buildOpenAICostSummary(
  logs: OpenAICostLog[],
  days: number,
  options: {
    pageSize?: number;
    pagesFetched?: number;
    now?: Date;
    projectedDays?: number;
    periodType?: string;
    periodLabel?: string;
    periodTotalDays?: number;
  } = {},
) {
  const dailyMap = new Map();
  const referenceDate = options.now || new Date();
  for (let i = 0; i < days; i++) {
    const date = new Date(referenceDate);
    date.setUTCDate(date.getUTCDate() - i);
    const dateStr = date.toISOString().split("T")[0];
    dailyMap.set(dateStr, {
      date: dateStr,
      generation_count: 0,
      openai_call_count: 0,
      no_openai_call_count: 0,
      cost_usd: 0,
      tokens: 0,
    });
  }

  const modelMap = new Map();
  const userMap = new Map();
  const unknownModelMap = new Map();
  const noOpenAIStatusMap = new Map();
  const noOpenAIReasonMap = new Map();
  let totalCostUsd = 0;
  let totalTokens = 0;
  let openaiCallCount = 0;
  let noOpenAICallCount = 0;
  let costedGenerations = 0;
  let unknownCostGenerations = 0;
  let latestUnknownCostLog: any = null;
  let latestNoOpenAICallLog: any = null;

  logs.forEach((log) => {
    const dateStr = String(log.created_at || "").split("T")[0];
    const tokens = Number(log.openai_tokens_used || 0);
    const hasOpenAIUsage =
      tokens > 0 ||
      Number(log.openai_prompt_tokens || 0) > 0 ||
      Number(log.openai_completion_tokens || 0) > 0;
    const cost = getLogEstimatedOpenAICost(log);
    const model = getBillableOpenAIModel(log.openai_model) || "unknown";

    totalTokens += tokens;
    if (dailyMap.has(dateStr)) {
      const daily = dailyMap.get(dateStr);
      daily.generation_count += 1;
      daily.tokens += tokens;
      if (hasOpenAIUsage) {
        daily.openai_call_count += 1;
      } else {
        daily.no_openai_call_count += 1;
      }
      if (typeof cost === "number") daily.cost_usd += cost;
    }

    if (!hasOpenAIUsage) {
      noOpenAICallCount += 1;
      const status = String(log.response_status || "unknown");
      noOpenAIStatusMap.set(status, (noOpenAIStatusMap.get(status) || 0) + 1);

      const reason =
        Number(log.response_status) === 429
          ? "Rate limit exceeded"
          : Number(log.response_status) === 403
            ? "Forbidden or paused"
            : Number(log.response_status) === 401
              ? "Unauthorized"
              : Number(log.response_status) === 405
                ? "Method not allowed"
                : "No OpenAI call";
      noOpenAIReasonMap.set(reason, (noOpenAIReasonMap.get(reason) || 0) + 1);

      if (
        !latestNoOpenAICallLog?.created_at ||
        String(log.created_at || "") > String(latestNoOpenAICallLog.created_at)
      ) {
        latestNoOpenAICallLog = {
          created_at: log.created_at || null,
          user_email: log.user_email || null,
          user_id: log.user_id || null,
          response_status: log.response_status || null,
          reason,
        };
      }

      return;
    }

    openaiCallCount += 1;

    if (!modelMap.has(model)) {
      modelMap.set(model, {
        model,
        generation_count: 0,
        cost_usd: 0,
        tokens: 0,
        unknown_cost_count: 0,
      });
    }
    const modelEntry = modelMap.get(model);
    modelEntry.generation_count += 1;
    modelEntry.tokens += tokens;

    const userKey = log.user_email || log.user_id || "unknown";
    if (!userMap.has(userKey)) {
      userMap.set(userKey, {
        user_email: log.user_email || null,
        user_id: log.user_id || null,
        generation_count: 0,
        cost_usd: 0,
        tokens: 0,
        unknown_cost_count: 0,
      });
    }
    const userEntry = userMap.get(userKey);
    userEntry.generation_count += 1;
    userEntry.tokens += tokens;

    if (typeof cost === "number") {
      totalCostUsd += cost;
      costedGenerations += 1;
      modelEntry.cost_usd += cost;
      userEntry.cost_usd += cost;
    } else {
      unknownCostGenerations += 1;
      modelEntry.unknown_cost_count += 1;
      userEntry.unknown_cost_count += 1;

      if (!unknownModelMap.has(model)) {
        unknownModelMap.set(model, {
          model,
          generation_count: 0,
          tokens: 0,
          latest_created_at: null,
          latest_user_email: null,
          latest_user_id: null,
          latest_response_status: null,
        });
      }

      const unknownEntry = unknownModelMap.get(model);
      unknownEntry.generation_count += 1;
      unknownEntry.tokens += tokens;
      if (
        !unknownEntry.latest_created_at ||
        String(log.created_at || "") > unknownEntry.latest_created_at
      ) {
        unknownEntry.latest_created_at = log.created_at || null;
        unknownEntry.latest_user_email = log.user_email || null;
        unknownEntry.latest_user_id = log.user_id || null;
        unknownEntry.latest_response_status = log.response_status || null;
      }

      if (
        !latestUnknownCostLog?.created_at ||
        String(log.created_at || "") > String(latestUnknownCostLog.created_at)
      ) {
        latestUnknownCostLog = {
          created_at: log.created_at || null,
          model,
          user_email: log.user_email || null,
          user_id: log.user_id || null,
          response_status: log.response_status || null,
          tokens,
        };
      }
    }
  });

  const daily = Array.from(dailyMap.values()).sort((a: any, b: any) =>
    a.date.localeCompare(b.date),
  );
  const modelBreakdown = Array.from(modelMap.values())
    .map((entry: any) => ({
      ...entry,
      avg_cost_usd: entry.generation_count
        ? entry.cost_usd / entry.generation_count
        : 0,
    }))
    .sort((a: any, b: any) => b.cost_usd - a.cost_usd);
  const topUsers = Array.from(userMap.values())
    .map((entry: any) => ({
      ...entry,
      avg_cost_usd: entry.generation_count
        ? entry.cost_usd / entry.generation_count
        : 0,
    }))
    .sort((a: any, b: any) => b.cost_usd - a.cost_usd)
    .slice(0, 6);
  const unknownModelBreakdown = Array.from(unknownModelMap.values()).sort(
    (a: any, b: any) => b.generation_count - a.generation_count,
  );
  const noOpenAIStatusBreakdown = Array.from(noOpenAIStatusMap.entries())
    .map(([status, count]) => ({ status, count }))
    .sort((a: any, b: any) => b.count - a.count);
  const noOpenAIReasonBreakdown = Array.from(noOpenAIReasonMap.entries())
    .map(([reason, count]) => ({ reason, count }))
    .sort((a: any, b: any) => b.count - a.count);
  const projectionDays = options.projectedDays || days;
  const projectedCostUsd = days ? (totalCostUsd / days) * projectionDays : 0;
  return {
    windowDays: days,
    windowStartDate: daily[0]?.date || null,
    windowEndDate: daily[daily.length - 1]?.date || null,
    periodType: options.periodType || "rolling",
    periodLabel: options.periodLabel || null,
    periodElapsedDays: days,
    periodTotalDays: options.periodTotalDays || days,
    pageSize: options.pageSize || null,
    pagesFetched: options.pagesFetched || null,
    exactGenerationLogCount: logs.length,
    analyzedGenerationLogCount: logs.length,
    isTruncated: false,
    generatedAt: new Date().toISOString(),
    generationCount: logs.length,
    openaiCallCount,
    noOpenAICallCount,
    noOpenAIStatusBreakdown,
    noOpenAIReasonBreakdown,
    latestNoOpenAICallLog,
    costedGenerations,
    unknownCostGenerations,
    totalCostUsd,
    totalTokens,
    avgCostPerGenerationUsd: costedGenerations
      ? totalCostUsd / costedGenerations
      : 0,
    projectedMonthlyCostUsd: projectedCostUsd,
    projectedMonthEndCostUsd: projectedCostUsd,
    daily,
    modelBreakdown,
    topUsers,
    unknownModelBreakdown,
    latestUnknownCostLog,
  };
}

async function fetchRevenueProfiles() {
  const pageSize = 1000;
  const profiles: any[] = [];
  let page = 0;

  while (page < 20) {
    const from = page * pageSize;
    const to = from + pageSize - 1;
    const { data, error } = await supabase
      .from("profiles")
      .select("id, subscription_status, subscription_tier, is_legacy_plan")
      .in("subscription_status", ["active", "trialing", "canceling"])
      .order("id", { ascending: true })
      .range(from, to);

    if (error) throw error;

    const pageProfiles = data || [];
    profiles.push(...pageProfiles);
    if (pageProfiles.length < pageSize) break;
    page += 1;
  }

  return profiles;
}

function buildRevenueSummary(profiles: any[]) {
  const byTierMap = new Map();
  let estimatedMrrEur = 0;
  let activePaidUsers = 0;

  profiles.forEach((profile) => {
    const tier = getEffectiveTier(profile);
    if (tier === "free") return;

    const tierConfig = getTierConfigForProfile(profile);
    const monthlyRevenueEur = Number(tierConfig.monthlyPrice || 0);
    if (monthlyRevenueEur <= 0) return;

    activePaidUsers += 1;
    estimatedMrrEur += monthlyRevenueEur;

    if (!byTierMap.has(tier)) {
      byTierMap.set(tier, {
        tier,
        count: 0,
        monthlyRevenueEur: 0,
      });
    }

    const entry = byTierMap.get(tier);
    entry.count += 1;
    entry.monthlyRevenueEur += monthlyRevenueEur;
  });

  return {
    estimatedMrrEur,
    activePaidUsers,
    currency: "EUR",
    source: "profile_plan_list_price",
    byTier: Array.from(byTierMap.values()).sort((a: any, b: any) =>
      String(a.tier).localeCompare(String(b.tier)),
    ),
  };
}

function getStripePriceMonthlyAmount(price: any, quantity: number) {
  const recurring = price?.recurring || {};
  const interval = recurring.interval || "month";
  const intervalCount = Number(recurring.interval_count || 1);
  const unitAmountCents =
    typeof price?.unit_amount === "number"
      ? price.unit_amount
      : Number(price?.unit_amount_decimal || 0);
  const amount = (unitAmountCents / 100) * Math.max(1, quantity || 1);

  if (!Number.isFinite(amount) || amount <= 0) return 0;
  if (!Number.isFinite(intervalCount) || intervalCount <= 0) return amount;

  if (interval === "year") return amount / (intervalCount * 12);
  if (interval === "week") return (amount * 52) / (intervalCount * 12);
  if (interval === "day") return (amount * 365) / (intervalCount * 12);
  return amount / intervalCount;
}

function roundCurrencyAmount(value: number) {
  return Math.round((Number(value) || 0) * 100) / 100;
}

export function buildStripeRevenueSummaryFromSubscriptions(
  subscriptions: any[],
  profileEstimate: any,
) {
  const byTierMap = new Map();
  const byCurrencyMap = new Map();
  const statusMap = new Map();
  let activePaidUsers = 0;

  subscriptions.forEach((subscription) => {
    const status = String(subscription?.status || "unknown");
    if (!STRIPE_MRR_STATUS_SET.has(status)) return;

    const items = Array.isArray(subscription?.items?.data)
      ? subscription.items.data
      : [];
    let subscriptionMonthlyEur = 0;

    items.forEach((item: any) => {
      const price = item?.price || {};
      const currency = String(price.currency || "eur").toUpperCase();
      const monthlyRevenue = getStripePriceMonthlyAmount(
        price,
        Number(item?.quantity || 1),
      );
      if (monthlyRevenue <= 0) return;

      if (!byCurrencyMap.has(currency)) {
        byCurrencyMap.set(currency, {
          currency,
          monthlyRevenue: 0,
        });
      }
      byCurrencyMap.get(currency).monthlyRevenue += monthlyRevenue;

      const tier = getTierByStripePriceId(price.id || "")?.id || "unknown";
      if (!byTierMap.has(tier)) {
        byTierMap.set(tier, {
          tier,
          count: 0,
          monthlyRevenueEur: 0,
        });
      }

      const tierEntry = byTierMap.get(tier);
      tierEntry.count += 1;
      if (currency === "EUR") {
        tierEntry.monthlyRevenueEur += monthlyRevenue;
        subscriptionMonthlyEur += monthlyRevenue;
      }
    });

    if (subscriptionMonthlyEur > 0) {
      activePaidUsers += 1;
      statusMap.set(status, (statusMap.get(status) || 0) + 1);
    }
  });

  for (const entry of byTierMap.values()) {
    entry.monthlyRevenueEur = roundCurrencyAmount(entry.monthlyRevenueEur);
  }

  for (const entry of byCurrencyMap.values()) {
    entry.monthlyRevenue = roundCurrencyAmount(entry.monthlyRevenue);
  }

  const estimatedMrrEur = roundCurrencyAmount(
    Number(byCurrencyMap.get("EUR")?.monthlyRevenue || 0),
  );

  return {
    estimatedMrrEur,
    activePaidUsers,
    currency: "EUR",
    source: "stripe_subscription_items",
    profileEstimateMrrEur: Number(profileEstimate?.estimatedMrrEur || 0),
    profileActivePaidUsers: Number(profileEstimate?.activePaidUsers || 0),
    byTier: Array.from(byTierMap.values()).sort((a: any, b: any) =>
      String(a.tier).localeCompare(String(b.tier)),
    ),
    byCurrency: Array.from(byCurrencyMap.values()).sort((a: any, b: any) =>
      String(a.currency).localeCompare(String(b.currency)),
    ),
    statusBreakdown: Array.from(statusMap.entries())
      .map(([status, count]) => ({ status, count }))
      .sort((a: any, b: any) => String(a.status).localeCompare(b.status)),
  };
}

async function fetchStripeSubscriptionsForMrr() {
  if (!stripe) return null;

  const subscriptions: Stripe.Subscription[] = [];

  for (const status of STRIPE_MRR_SUBSCRIPTION_STATUSES) {
    let startingAfter: string | undefined;

    do {
      const page = await stripe.subscriptions.list({
        status: status as Stripe.SubscriptionListParams.Status,
        limit: 100,
        starting_after: startingAfter,
        expand: ["data.items.data.price"],
      });

      subscriptions.push(...page.data);
      startingAfter = page.has_more ? page.data[page.data.length - 1]?.id : "";
    } while (startingAfter);
  }

  return subscriptions;
}

async function buildAdminRevenueSummary() {
  const profileEstimate = buildRevenueSummary(await fetchRevenueProfiles());

  try {
    const subscriptions = await fetchStripeSubscriptionsForMrr();
    if (!subscriptions) {
      return {
        ...profileEstimate,
        profileEstimateMrrEur: profileEstimate.estimatedMrrEur,
        profileActivePaidUsers: profileEstimate.activePaidUsers,
        stripeUnavailable: true,
      };
    }

    return buildStripeRevenueSummaryFromSubscriptions(
      subscriptions,
      profileEstimate,
    );
  } catch (error: any) {
    console.error("Failed to build Stripe MRR summary:", error);
    return {
      ...profileEstimate,
      source: "profile_plan_list_price_fallback",
      profileEstimateMrrEur: profileEstimate.estimatedMrrEur,
      profileActivePaidUsers: profileEstimate.activePaidUsers,
      stripeError: error?.message || "Stripe MRR unavailable",
    };
  }
}

async function handleUsageStats(req: VercelRequest, res: VercelResponse) {
  try {
    const now = new Date();
    const todayStr = now.toISOString().split("T")[0];
    const todayStart = getQueryString(req.query.today_start);
    const todayEnd = getQueryString(req.query.today_end);

    const { data: todayStats } = await supabase
      .from("daily_stats")
      .select("*")
      .eq("date", todayStr)
      .single();

    let todayUsage = {
      totalRequests: todayStats?.total_api_calls || 0,
      generationRequests: todayStats?.total_api_calls || 0,
      pricedGenerations: 0,
      eventLogs: 0,
      totalTokens: 0,
      rateLimitErrors: 0,
      avgTokensPerRequest: 0,
      estimatedCost: todayStats?.estimated_cost || 0,
    };

    if (todayStart && todayEnd) {
      const { data: todayLogs, error: todayLogsError } = await supabase
        .from("api_logs")
        .select(
          "endpoint, openai_model, openai_tokens_used, openai_prompt_tokens, openai_completion_tokens, openai_cached_tokens, openai_billing:full_request_body->openaiBilling, response_status, created_at",
        )
        .gte("created_at", todayStart)
        .lt("created_at", todayEnd);

      if (todayLogsError) throw todayLogsError;

      const logs = todayLogs || [];
      const generationLogs = logs.filter(
        (log: any) => log.endpoint === "/api/generate",
      );
      const eventLogs = logs.filter(
        (log: any) =>
          typeof log.endpoint === "string" &&
          log.endpoint.startsWith("/event/"),
      );
      const totalTokens = logs.reduce(
        (sum: number, log: any) => sum + (log.openai_tokens_used || 0),
        0,
      );
      const pricedGenerationLogs = generationLogs.filter(
        (log: any) => typeof getLogEstimatedOpenAICost(log) === "number",
      );

      todayUsage = {
        totalRequests: logs.length,
        generationRequests: generationLogs.length,
        pricedGenerations: pricedGenerationLogs.length,
        eventLogs: eventLogs.length,
        totalTokens,
        rateLimitErrors: logs.filter((log: any) => log.response_status === 429)
          .length,
        avgTokensPerRequest: generationLogs.length
          ? Math.round(totalTokens / generationLogs.length)
          : 0,
        estimatedCost: generationLogs.reduce(
          (sum: number, log: any) =>
            sum + (getLogEstimatedOpenAICost(log) || 0),
          0,
        ),
      };
    }

    const weekAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
    const weekAgoStr = weekAgo.toISOString().split("T")[0];

    const { data: logsLastWeek } = await supabase
      .from("api_logs")
      .select(
        "created_at, openai_model, openai_tokens_used, openai_prompt_tokens, openai_completion_tokens, openai_cached_tokens, openai_billing:full_request_body->openaiBilling",
      )
      .gte("created_at", `${weekAgoStr}T00:00:00Z`);

    const dailyMap = new Map();
    for (let i = 0; i < 7; i++) {
      const d = new Date();
      d.setDate(d.getDate() - i);
      const dateStr = d.toISOString().split("T")[0];
      dailyMap.set(dateStr, {
        date: dateStr,
        total_api_calls: 0,
        estimated_cost: 0,
      });
    }

    if (logsLastWeek) {
      logsLastWeek.forEach((log) => {
        const dateStr = log.created_at.split("T")[0];
        if (dailyMap.has(dateStr)) {
          const entry = dailyMap.get(dateStr);
          entry.total_api_calls++;
          entry.estimated_cost += getLogEstimatedOpenAICost(log) || 0;
        }
      });
    }

    const weekStats = Array.from(dailyMap.values()).sort((a: any, b: any) =>
      b.date.localeCompare(a.date),
    );

    const costWindowStart = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1),
    );
    costWindowStart.setUTCHours(0, 0, 0, 0);
    const costWindowDays = now.getUTCDate();
    const monthTotalDays = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0),
    ).getUTCDate();
    const monthLabel = now.toLocaleDateString("en-US", {
      month: "long",
      year: "numeric",
      timeZone: "UTC",
    });
    const costLogWindow = await fetchOpenAICostLogsForWindow(
      costWindowStart.toISOString(),
    );

    const openaiCostSummary = buildOpenAICostSummary(
      costLogWindow.logs,
      costWindowDays,
      {
        pageSize: costLogWindow.pageSize,
        pagesFetched: costLogWindow.pagesFetched,
        now,
        projectedDays: monthTotalDays,
        periodType: "calendar_month_to_date",
        periodLabel: monthLabel,
        periodTotalDays: monthTotalDays,
      },
    );
    const [listingPhotoAttempts, userModelAttempts, styleLearningLogs] =
      await Promise.all([
        fetchMonthlyAiCostRows(
          "listing_photo_attempts",
          "created_at, stage, cost_usd, metrics",
          costWindowStart.toISOString(),
        ),
        fetchMonthlyAiCostRows(
          "user_model_attempts",
          "created_at, metrics",
          costWindowStart.toISOString(),
        ),
        fetchMonthlyAiCostRows(
          "api_logs",
          "created_at, openai_model, openai_prompt_tokens, openai_completion_tokens, openai_cached_tokens",
          costWindowStart.toISOString(),
          "/event/ai_style_learning",
        ),
      ]);
    const nonDraftAiCostSummary = summarizeNonDraftAiCosts(
      listingPhotoAttempts,
      userModelAttempts,
      styleLearningLogs,
    );
    const draftCostUncertainty = summarizeDraftCostUncertainty(
      costLogWindow.logs,
    );
    const revenueSummary = await buildAdminRevenueSummary();

    // 1. Get recent activity timestamps to sort users
    const { data: recentLogs } = await supabase
      .from("api_logs")
      .select("user_id, created_at")
      .order("created_at", { ascending: false })
      .limit(500);

    const lastActiveMap = new Map();
    if (recentLogs) {
      recentLogs.forEach((log) => {
        if (!lastActiveMap.has(log.user_id)) {
          lastActiveMap.set(log.user_id, log.created_at);
        }
      });
    }

    const { data: allUsers } = await supabase
      .from("profiles")
      .select(PROFILE_SELECT)
      .order("created_at", { ascending: false })
      .limit(100);

    const { data: topUsersByUsage } = await supabase
      .from("profiles")
      .select(PROFILE_SELECT)
      .order("api_calls_this_month", { ascending: false })
      .limit(50);

    // Fetch profiles for recently active users
    const recentUserIds = Array.from(lastActiveMap.keys());
    let recentUsers: any[] = [];
    if (recentUserIds.length > 0) {
      const { data } = await supabase
        .from("profiles")
        .select(PROFILE_SELECT)
        .in("id", recentUserIds);
      recentUsers = data || [];
    }

    const allUserMap = new Map();
    [...(allUsers || []), ...(topUsersByUsage || []), ...recentUsers].forEach(
      (user) => {
        if (user.email) allUserMap.set(user.email, user);
      },
    );

    const combinedUsers = Array.from(allUserMap.values());

    const nowIso = new Date().toISOString();
    const { data: allRateLimits } = await supabase
      .from("rate_limits")
      .select("user_id, window_type, count, expires_at")
      .or(`expires_at.gt.${nowIso},expires_at.is.null`);

    const rateLimitMap = new Map();
    if (allRateLimits) {
      allRateLimits.forEach((rl) => {
        if (!rateLimitMap.has(rl.user_id)) rateLimitMap.set(rl.user_id, []);
        rateLimitMap.get(rl.user_id).push(rl);
      });
    }

    const enrichedUsers = combinedUsers.map((user: any) => {
      const limits = rateLimitMap.get(user.id) || [];
      const tierConfig = getTierConfigForProfile(user);
      const maxDay = getAdminEffectiveLimit(
        user,
        "daily",
        tierConfig.limits.daily,
      );
      const maxMonth = getAdminEffectiveLimit(
        user,
        "monthly",
        tierConfig.limits.monthly,
      );
      return {
        ...user,
        last_active: lastActiveMap.get(user.id) || user.created_at,
        limits,
        max_limits: {
          day: maxDay,
          month: maxMonth,
        },
      };
    });

    // Get total user count
    const { count: totalUserCount } = await supabase
      .from("profiles")
      .select("id", { count: "exact", head: true });

    // Sort by last_active descending for recent activity view
    const recentActivityUsers = [...enrichedUsers].sort((a: any, b: any) =>
      b.last_active.localeCompare(a.last_active),
    );

    // Sort by created_at descending for recent signups view
    const recentSignups = [...enrichedUsers].sort((a: any, b: any) =>
      b.created_at.localeCompare(a.created_at),
    );

    // Sort by api_calls_this_month descending for top users by usage
    const topUsersByUsageList = [...enrichedUsers].sort(
      (a: any, b: any) =>
        (b.api_calls_this_month || 0) - (a.api_calls_this_month || 0),
    );

    return res.status(200).json({
      today: todayUsage,
      lastWeek: weekStats,
      openaiCostSummary,
      nonDraftAiCostSummary,
      draftCostUncertainty,
      revenueSummary,
      totalUsers: totalUserCount || 0,
      recentActivity: recentActivityUsers,
      recentSignups: recentSignups,
      topUsersByUsage: topUsersByUsageList,
      // Deprecated fields for backwards compatibility
      topUsers: recentActivityUsers,
      todaysUsage: recentActivityUsers,
    });
  } catch (error: any) {
    return res.status(500).json({ error: error.message });
  }
}

// --- LOGIC: Emergency Brake ---
async function handleEmergencyBrake(req: VercelRequest, res: VercelResponse) {
  const { reason } = req.body; // 'action' is used as query param for routing; body.action carries enable/disable
  const brakeAction = req.body.action;

  try {
    if (brakeAction === "enable") {
      await supabase.from("system_settings").upsert({
        key: "emergency_brake",
        value: "true",
        reason: reason || "Manual activation",
        updated_at: new Date().toISOString(),
      });
      return res.status(200).json({
        success: true,
        message: "Emergency brake enabled",
        reason,
      });
    } else if (brakeAction === "disable") {
      await supabase.from("system_settings").upsert({
        key: "emergency_brake",
        value: "false",
        reason: reason || "Manual deactivation",
        updated_at: new Date().toISOString(),
      });
      return res.status(200).json({
        success: true,
        message: "Emergency brake disabled",
        reason,
      });
    } else {
      return res
        .status(400)
        .json({ error: "Invalid brake action. Use 'enable' or 'disable'" });
    }
  } catch (error: any) {
    return res.status(500).json({ error: error.message });
  }
}

// --- LOGIC: Flag Activity ---
async function handleFlagActivity(
  req: VercelRequest,
  res: VercelResponse,
  _adminId: string,
) {
  const { logId, reason } = req.body;
  if (!logId) return res.status(400).json({ error: "Missing logId" });

  try {
    const { error } = await supabase
      .from("api_logs")
      .update({
        suspicious_activity: true,
        flagged_reason: reason || "Manual admin flag",
      })
      .eq("id", logId);

    if (error) throw error;
    return res.status(200).json({ success: true });
  } catch (error: any) {
    return res.status(500).json({ error: error.message });
  }
}

// --- LOGIC: Reset Usage ---
async function handleResetUsage(req: VercelRequest, res: VercelResponse) {
  const { userId } = req.body;
  if (!userId) return res.status(400).json({ error: "Missing userId" });

  try {
    // 1. Reset rate limits (daily/minute)
    const { error: rateLimitError } = await supabase
      .from("rate_limits")
      .delete()
      .eq("user_id", userId);

    if (rateLimitError) throw rateLimitError;

    // 2. Reset monthly usage in profile
    const { error: profileError } = await supabase
      .from("profiles")
      .update({ api_calls_this_month: 0 })
      .eq("id", userId);

    if (profileError) throw profileError;

    return res.status(200).json({ success: true, message: "User usage reset" });
  } catch (error: any) {
    return res.status(500).json({ error: error.message });
  }
}

// --- LOGIC: Pause / Unpause Account ---
async function handleSetAccountStatus(req: VercelRequest, res: VercelResponse) {
  const { userId, status, reason, notes } = req.body || {};
  if (!userId || typeof userId !== "string") {
    return res.status(400).json({ error: "Missing userId" });
  }
  if (status !== "active" && status !== "paused") {
    return res.status(400).json({ error: "Invalid account status" });
  }

  try {
    const update =
      status === "paused"
        ? {
            account_status: "paused",
            abuse_reason: reason || "duplicate_free_quota_abuse",
            abuse_notes: String(notes || "").trim(),
            paused_at: new Date().toISOString(),
            paused_by: "admin",
          }
        : buildClearAccountPauseUpdate();

    if (status === "paused" && !update.abuse_notes) {
      return res.status(400).json({ error: "Pause notes are required" });
    }

    const { error } = await supabase
      .from("profiles")
      .update(update)
      .eq("id", userId);

    if (error) throw error;

    return res.status(200).json({
      success: true,
      message: status === "paused" ? "Account paused" : "Account unpaused",
    });
  } catch (error: any) {
    return res.status(500).json({ error: error.message });
  }
}

async function handleSetAiInstructions(
  req: VercelRequest,
  res: VercelResponse,
) {
  const { userId, aiInstructions } = req.body || {};
  if (!userId || typeof userId !== "string") {
    return res.status(400).json({ error: "Missing userId" });
  }

  const validation = validateAiInstructions(aiInstructions);
  if (!validation.ok) {
    return res.status(400).json({ error: validation.error });
  }

  try {
    const { error } = await supabase
      .from("profiles")
      .update({
        ai_instructions: validation.text,
        ai_style_suggestion: null,
        ai_style_suggestion_reason: null,
      })
      .eq("id", userId);

    if (error) throw error;

    return res.status(200).json({
      success: true,
      aiInstructions: validation.text,
      message: validation.text
        ? "AI instructions saved"
        : "AI instructions cleared",
    });
  } catch (error: any) {
    return res.status(500).json({ error: error.message });
  }
}

async function handleResolveAiStyleSuggestion(
  req: VercelRequest,
  res: VercelResponse,
) {
  const { userId, accept } = req.body || {};
  if (!userId || typeof userId !== "string") {
    return res.status(400).json({ error: "Missing userId" });
  }
  const { data: profile, error } = await supabase
    .from("profiles")
    .select(
      "email, subscription_tier, subscription_status, ai_style_suggestion",
    )
    .eq("id", userId)
    .maybeSingle();
  if (error || !profile?.ai_style_suggestion) {
    return res.status(404).json({ error: "No AI style suggestion" });
  }
  const update =
    accept === true
      ? {
          ai_instructions: profile.ai_style_suggestion,
          ai_style_suggestion: null,
          ai_style_suggestion_reason: null,
        }
      : { ai_style_suggestion: null, ai_style_suggestion_reason: null };
  const { error: updateError } = await supabase
    .from("profiles")
    .update(update)
    .eq("id", userId);
  if (updateError) return res.status(500).json({ error: updateError.message });
  await ApiLogger.logRequest({
    ...ApiLogger.extractRequestMetadata(req),
    requestMethod: req.method || "POST",
    userId,
    userEmail: profile.email || undefined,
    endpoint: "/event/ai_style_suggestion_resolved",
    responseStatus: 200,
    subscriptionTier: profile.subscription_tier || undefined,
    subscriptionStatus: profile.subscription_status || undefined,
    fullRequestBody: {
      event: "ai_style_suggestion_resolved",
      context: { outcome: accept === true ? "accepted" : "rejected" },
    },
  });
  return res.status(200).json({
    success: true,
    aiInstructions: accept ? profile.ai_style_suggestion : null,
  });
}

async function getBillingProfile(email: string) {
  const { data, error } = await supabase
    .from("profiles")
    .select(BILLING_PROFILE_SELECT)
    .ilike("email", email)
    .limit(1);

  if (error) throw error;
  return ((data || [])[0] || null) as BillingProfileRow | null;
}

async function findStripeBilling(
  profile: BillingProfileRow | null,
  email: string,
) {
  if (!stripe) throw new Error("Stripe is not configured.");

  const normalizedEmail = normalizeBillingEmail(email);
  const customerIds = new Set<string>();
  const subscriptions = new Map<string, Stripe.Subscription>();

  if (profile?.stripe_customer_id) customerIds.add(profile.stripe_customer_id);

  const customers = await stripe.customers.list({
    email: normalizedEmail,
    limit: 100,
  });

  for (const customer of customers.data) {
    if (normalizeBillingEmail(customer.email) === normalizedEmail) {
      customerIds.add(customer.id);
    }
  }

  if (profile?.stripe_subscription_id) {
    try {
      const subscription = await stripe.subscriptions.retrieve(
        profile.stripe_subscription_id,
      );
      subscriptions.set(subscription.id, subscription);
      const customerId = getStripeId(subscription.customer);
      if (customerId) customerIds.add(customerId);
    } catch (error: any) {
      if (error?.code !== "resource_missing") throw error;
    }
  }

  for (const customerId of customerIds) {
    const listed = await stripe.subscriptions.list({
      customer: customerId,
      status: "all",
      limit: 100,
    });
    for (const subscription of listed.data) {
      subscriptions.set(subscription.id, subscription);
    }
  }

  const invoices: Stripe.Invoice[] = [];
  for (const customerId of customerIds) {
    const listed = await stripe.invoices.list({
      customer: customerId,
      limit: 100,
    });
    invoices.push(...listed.data);
  }

  return {
    customer_ids: Array.from(customerIds),
    subscriptions: Array.from(subscriptions.values()),
    invoices,
  };
}

function summarizeBilling(
  profile: BillingProfileRow | null,
  billing: Awaited<ReturnType<typeof findStripeBilling>>,
) {
  const subscriptions = billing.subscriptions.map(serializeSubscription);
  const invoices = billing.invoices.map(serializeInvoice);
  const collectibleInvoices = invoices.filter(
    (invoice) =>
      invoice.status === "open" && Number(invoice.amount_remaining || 0) > 0,
  );
  const activeLikeSubscriptions = subscriptions.filter((subscription) =>
    BILLING_ACTIVE_SUBSCRIPTION_STATUSES.has(subscription.status),
  );

  return {
    profile,
    stripe: {
      customer_ids: billing.customer_ids,
      subscriptions,
      invoices,
      active_like_subscription_count: activeLikeSubscriptions.length,
      collectible_invoice_count: collectibleInvoices.length,
      collectible_amount_remaining: collectibleInvoices.reduce(
        (total, invoice) => total + Number(invoice.amount_remaining || 0),
        0,
      ),
    },
  };
}

async function handleBillingInspect(req: VercelRequest, res: VercelResponse) {
  try {
    const email = normalizeBillingEmail(getQueryString(req.query.email));
    if (!email || !email.includes("@")) {
      return res.status(400).json({ error: "Valid email is required" });
    }
    if (!stripe) return res.status(500).json({ error: "Stripe unavailable" });

    const profile = await getBillingProfile(email);
    const billing = await findStripeBilling(profile, email);
    const summary = summarizeBilling(profile, billing);

    await logAdminBillingAction({
      action: "inspect",
      profileId: profile?.id || null,
      email,
      stripeCustomerId: summary.stripe.customer_ids[0] || null,
      before: null,
      after: summary.stripe,
    });

    return res.status(200).json(summary);
  } catch (error: any) {
    console.error("Error inspecting billing:", error);
    return res.status(500).json({ error: error.message });
  }
}

async function handleBillingEvents(req: VercelRequest, res: VercelResponse) {
  try {
    const email = normalizeBillingEmail(getQueryString(req.query.email));
    const userId = (getQueryString(req.query.user_id) || "").trim();
    const stripeCustomerId = (
      getQueryString(req.query.stripe_customer_id) || ""
    ).trim();
    const stripeSubscriptionId = (
      getQueryString(req.query.stripe_subscription_id) || ""
    ).trim();
    const limit = parsePositiveInt(req.query.limit, 100, 200);

    if (!email && !userId && !stripeCustomerId && !stripeSubscriptionId) {
      return res.status(400).json({
        error:
          "email, user_id, stripe_customer_id, or stripe_subscription_id is required",
      });
    }

    let query = supabase
      .from("billing_events")
      .select("*")
      .order("created_at", { ascending: false })
      .limit(limit);

    if (email) query = query.ilike("user_email", email);
    if (userId) query = query.eq("user_id", userId);
    if (stripeCustomerId)
      query = query.eq("stripe_customer_id", stripeCustomerId);
    if (stripeSubscriptionId) {
      query = query.eq("stripe_subscription_id", stripeSubscriptionId);
    }

    const { data, error } = await query;
    if (error) throw error;

    return res.status(200).json({ events: data || [] });
  } catch (error: any) {
    console.error("Error loading billing events:", error);
    return res.status(500).json({ error: error.message });
  }
}

async function handleBillingCancel(req: VercelRequest, res: VercelResponse) {
  try {
    const email = normalizeBillingEmail(req.body?.email);
    if (!email || !email.includes("@")) {
      return res.status(400).json({ error: "Valid email is required" });
    }
    if (!stripe) return res.status(500).json({ error: "Stripe unavailable" });

    const profile = await getBillingProfile(email);
    const before = await findStripeBilling(profile, email);
    const canceledSubscriptions: string[] = [];
    const voidedInvoices: string[] = [];

    for (const subscription of before.subscriptions) {
      if (!BILLING_ACTIVE_SUBSCRIPTION_STATUSES.has(subscription.status)) {
        continue;
      }
      await stripe.subscriptions.cancel(subscription.id);
      canceledSubscriptions.push(subscription.id);
    }

    for (const invoice of before.invoices) {
      const invoiceId = invoice.id;
      if (
        !invoiceId ||
        invoice.status !== "open" ||
        Number(invoice.amount_remaining) <= 0
      ) {
        continue;
      }
      await stripe.invoices.voidInvoice(invoiceId);
      voidedInvoices.push(invoiceId);
    }

    if (profile?.id) {
      const { error: updateError } = await supabase
        .from("profiles")
        .update({
          subscription_status: "canceled",
          subscription_tier: "free",
          current_period_end: null,
          stripe_subscription_id: null,
        })
        .eq("id", profile.id);

      if (updateError) throw updateError;
    }

    const refreshedProfile = await getBillingProfile(email);
    const after = await findStripeBilling(refreshedProfile, email);
    const beforeSummary = summarizeBilling(profile, before);
    const afterSummary = summarizeBilling(refreshedProfile, after);

    await logAdminBillingAction({
      action: "cancel",
      profileId: refreshedProfile?.id || profile?.id || null,
      email,
      stripeCustomerId: afterSummary.stripe.customer_ids[0] || null,
      stripeSubscriptionId: canceledSubscriptions[0] || null,
      stripeInvoiceId: voidedInvoices[0] || null,
      before: beforeSummary.stripe,
      after: afterSummary.stripe,
      metadata: { canceledSubscriptions, voidedInvoices },
    });

    return res.status(200).json({
      success: true,
      canceledSubscriptions,
      voidedInvoices,
      before: beforeSummary,
      after: afterSummary,
    });
  } catch (error: any) {
    console.error("Error canceling billing:", error);
    return res.status(500).json({ error: error.message });
  }
}

// --- LOGIC: List Templates ---
async function handleListTemplates(_req: VercelRequest, res: VercelResponse) {
  return res.status(200).json({ templates: getTemplateIndex() });
}

// --- LOGIC: Preview Template (returns rendered HTML) ---
async function handlePreviewTemplate(req: VercelRequest, res: VercelResponse) {
  const key = req.query.key as string;

  if (!key || !TEMPLATES[key]) {
    return res.status(400).json({
      error: `Unknown template key. Available: ${Object.keys(TEMPLATES).join(", ")}`,
    });
  }

  const template = TEMPLATES[key];
  const previewTemplate = getPaidWelcomeSampleTemplate(key) || template;
  const demoUnsubUrl =
    "https://autolister.app/api/unsubscribe?token=00000000-0000-0000-0000-000000000000";
  const html = wrapTemplateLayout(
    previewTemplate,
    renderEmailTemplateVariables(previewTemplate.body, {
      email: "charlotte.lefevre.1807@hotmail.com",
      allowUnsignedFallback: isLocalRequest(req),
    }),
    demoUnsubUrl,
  );

  res.setHeader("Content-Type", "text/html; charset=utf-8");
  return res.status(200).send(html);
}

// --- LOGIC: Send Email Campaign ---
async function handleSendCampaign(req: VercelRequest, res: VercelResponse) {
  const {
    template_key,
    custom_subject,
    custom_preheader,
    custom_html,
    test_email,
    recipient_emails, // NEW: array of specific emails to send to
  } = req.body;

  try {
    // Determine content
    let subject: string;
    let preheader: string;
    let bodyHtml: string;

    if (template_key && TEMPLATES[template_key]) {
      const tpl = TEMPLATES[template_key];
      if (tpl.layout === "direct" && !test_email) {
        return res.status(400).json({
          error:
            "Direct-reply templates are preview/test only and cannot be sent as campaigns.",
        });
      }
      subject = custom_subject || tpl.subject;
      preheader = custom_preheader || tpl.preheader;
      bodyHtml = tpl.body;
    } else if (custom_subject && custom_html) {
      subject = custom_subject;
      preheader = custom_preheader || "";
      bodyHtml = custom_html;
    } else {
      return res.status(400).json({
        error:
          'Provide either "template_key" or ("custom_subject" + "custom_html")',
        available_templates: Object.keys(TEMPLATES),
      });
    }

    // MODE 1: Test mode (single test email with dummy unsubscribe)
    if (test_email) {
      const demoUnsubUrl =
        "https://autolister.app/api/unsubscribe?token=00000000-0000-0000-0000-000000000000";
      const testTemplate = template_key
        ? getPaidWelcomeSampleTemplate(template_key)
        : null;
      const renderedBody = renderEmailTemplateVariables(
        testTemplate?.body || bodyHtml,
        {
          email: test_email,
        },
      );
      const testPreheader = testTemplate?.preheader || preheader;
      const html =
        template_key && TEMPLATES[template_key]?.layout === "direct"
          ? wrapDirectReplyLayout(renderedBody, testPreheader)
          : wrapEmailLayout(renderedBody, testPreheader, demoUnsubUrl);

      assertResendAccepted(
        await resend.emails.send({
          from: BRAND.from,
          to: test_email,
          subject: `[TEST] ${subject}`,
          html,
          headers: {
            "List-Unsubscribe": `<mailto:unsubscribe@autolister.app?subject=Unsubscribe>, <${demoUnsubUrl}>`,
            "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
          },
        }),
      );

      return res.status(200).json({
        mode: "test",
        sent_to: test_email,
        subject: `[TEST] ${subject}`,
      });
    }

    // MODE 2: Specific recipients (fetch only those emails from DB)
    let users;
    if (
      recipient_emails &&
      Array.isArray(recipient_emails) &&
      recipient_emails.length > 0
    ) {
      const { data, error: fetchError } = await supabase
        .from("profiles")
        .select(
          "email, unsubscribe_token, email_subscribed, review_request_sent_at",
        )
        .in("email", recipient_emails)
        .eq("email_subscribed", true)
        .not("unsubscribe_token", "is", null);

      if (fetchError) throw fetchError;
      users = data || [];

      if (users.length === 0) {
        return res.status(200).json({
          mode: "specific",
          message: "None of the provided emails found in database.",
          requested: recipient_emails,
        });
      }
    } else {
      // MODE 3: Bulk (all subscribed users)
      const { data, error: fetchError } = await supabase
        .from("profiles")
        .select(
          "email, unsubscribe_token, email_subscribed, review_request_sent_at",
        )
        .eq("email_subscribed", true)
        .not("email", "is", null);

      if (fetchError) throw fetchError;
      users = data || [];

      if (users.length === 0) {
        return res.status(200).json({
          mode: "bulk",
          message: "No subscribed users found.",
        });
      }
    }

    // Send to all selected users
    const results: Array<{
      email: string;
      status: string;
      error?: string;
      subscribed?: boolean;
    }> = [];
    const shouldMarkReviewRequestSent =
      template_key === "honest_review_request_v1";
    if (shouldMarkReviewRequestSent) {
      users = users.filter((user) => !user.review_request_sent_at);
      if (users.length === 0) {
        return res.status(200).json({
          mode: recipient_emails ? "specific" : "bulk",
          message: "Review request was already sent to the selected user(s).",
          total: 0,
          sent: 0,
          failed: 0,
          results: [],
        });
      }
    }

    for (const user of users) {
      const unsubUrl = `https://autolister.app/api/unsubscribe?token=${user.unsubscribe_token}`;
      const html = wrapEmailLayout(
        renderEmailTemplateVariables(bodyHtml, { email: user.email }),
        preheader,
        unsubUrl,
      );

      try {
        assertResendAccepted(
          await resend.emails.send({
            from: BRAND.from,
            to: user.email,
            subject,
            html,
            headers: {
              "List-Unsubscribe": `<mailto:unsubscribe@autolister.app?subject=Unsubscribe>, <${unsubUrl}>`,
              "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
            },
          }),
        );
        if (shouldMarkReviewRequestSent) {
          const { error: markerError } = await supabase
            .from("profiles")
            .update({ review_request_sent_at: new Date().toISOString() })
            .eq("email", user.email);

          if (markerError) {
            console.error(
              `Failed to mark review request sent for ${user.email}:`,
              markerError.message,
            );
          }
        }
        results.push({
          email: user.email,
          status: "sent",
          subscribed: user.email_subscribed,
        });
      } catch (err: any) {
        console.error(`Failed to send to ${user.email}:`, err.message);
        results.push({
          email: user.email,
          status: "failed",
          error: err.message,
          subscribed: user.email_subscribed,
        });
      }

      // Pace at ~10/sec to stay well within Resend limits
      await new Promise((r) => setTimeout(r, 100));
    }

    const sent = results.filter((r) => r.status === "sent").length;
    const failed = results.filter((r) => r.status === "failed").length;
    const mode = recipient_emails ? "specific" : "bulk";

    return res.status(200).json({
      mode,
      total: users.length,
      sent,
      failed,
      results,
    });
  } catch (error: any) {
    console.error("Campaign error:", error);
    return res.status(500).json({ error: error.message });
  }
}

const LIMIT_FOLLOWUP_SEND_DELAY_MS = 1000;

async function handleSendLimitFollowup(
  req: VercelRequest,
  res: VercelResponse,
) {
  try {
    const {
      dry_run = true,
      since_hours = 168,
      min_delay_minutes = 30,
      excluded_emails = [],
      test_email,
    } = req.body || {};

    const sinceHours = Math.max(
      1,
      Math.min(Number(since_hours) || 168, 24 * 30),
    );
    const minDelayMinutes = Math.max(
      0,
      Math.min(Number(min_delay_minutes) || 30, 24 * 60),
    );
    const template = TEMPLATES.limit_hit_followup_v1;
    if (!template) {
      return res
        .status(500)
        .json({ error: "Missing limit follow-up template." });
    }

    if (test_email) {
      const demoUnsubUrl =
        "https://autolister.app/api/unsubscribe?token=00000000-0000-0000-0000-000000000000";
      const html = wrapEmailLayout(
        renderEmailTemplateVariables(template.body, {
          email: test_email,
          allowUnsignedFallback: isLocalRequest(req),
        }),
        template.preheader,
        demoUnsubUrl,
      );

      assertResendAccepted(
        await resend.emails.send({
          from: BRAND.from,
          to: test_email,
          subject: `[TEST] ${template.subject}`,
          html,
          headers: {
            "List-Unsubscribe": `<mailto:unsubscribe@autolister.app?subject=Unsubscribe>, <${demoUnsubUrl}>`,
            "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
          },
        }),
      );

      return res.status(200).json({
        mode: "test",
        sent_to: test_email,
        subject: `[TEST] ${template.subject}`,
      });
    }

    const exclusions = await getAllLimitFollowupExclusions(excluded_emails);
    const recipients = await findLimitFollowupRecipients({
      sinceHours,
      minDelayMinutes,
      excludedEmails: exclusions.excludedEmails,
      excludedUserIds: exclusions.excludedUserIds,
    });
    const excludedCount = exclusions.excludedEmails.size;

    if (dry_run !== false) {
      return res.status(200).json({
        mode: "dry_run",
        template_key: "limit_hit_followup_v1",
        coupon_code: LIMIT_FOLLOWUP_COUPON_CODE,
        since_hours: sinceHours,
        min_delay_minutes: minDelayMinutes,
        excluded_count: excludedCount,
        total: recipients.length,
        recipients: recipients.map((recipient) => ({
          email: recipient.email,
          limitHitAt: recipient.limitHitAt,
        })),
      });
    }

    const results: Array<{ email: string; status: string; error?: string }> =
      [];

    for (const recipient of recipients) {
      const unsubUrl = `https://autolister.app/api/unsubscribe?token=${recipient.unsubscribe_token}`;
      const html = wrapEmailLayout(
        renderEmailTemplateVariables(template.body, {
          email: recipient.email,
          allowUnsignedFallback: isLocalRequest(req),
        }),
        template.preheader,
        unsubUrl,
      );

      try {
        assertResendAccepted(
          await resend.emails.send({
            from: BRAND.from,
            to: recipient.email,
            subject: template.subject,
            html,
            headers: {
              "List-Unsubscribe": `<mailto:unsubscribe@autolister.app?subject=Unsubscribe>, <${unsubUrl}>`,
              "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
            },
          }),
        );
        results.push({ email: recipient.email, status: "sent" });
        await ApiLogger.logRequest({
          userId: recipient.id,
          userEmail: recipient.email,
          endpoint: "/event/limit_followup_email_sent",
          requestMethod: "POST",
          responseStatus: 204,
          fullRequestBody: {
            event: "limit_followup_email_sent",
            source: "admin",
            page: "admin",
            context: {
              template: "limit_hit_followup_v1",
              couponCode: LIMIT_FOLLOWUP_COUPON_CODE,
              limitHitAt: recipient.limitHitAt,
            },
          },
        });
      } catch (err: any) {
        console.error(
          `Failed to send limit follow-up to ${recipient.email}:`,
          err.message,
        );
        results.push({
          email: recipient.email,
          status: "failed",
          error: err.message,
        });
      }

      await new Promise((r) => setTimeout(r, LIMIT_FOLLOWUP_SEND_DELAY_MS));
    }

    const sent = results.filter((result) => result.status === "sent").length;
    const failed = results.filter(
      (result) => result.status === "failed",
    ).length;

    return res.status(200).json({
      mode: "send",
      template_key: "limit_hit_followup_v1",
      coupon_code: LIMIT_FOLLOWUP_COUPON_CODE,
      excluded_count: excludedCount,
      total: recipients.length,
      sent,
      failed,
      results,
    });
  } catch (error: any) {
    console.error("Limit follow-up campaign error:", error);
    return res.status(500).json({ error: error.message });
  }
}

async function handleExcludeLimitFollowup(
  req: VercelRequest,
  res: VercelResponse,
) {
  try {
    const email = normalizeEmailForCampaign(req.body?.email);
    if (!email || !email.includes("@")) {
      return res.status(400).json({ error: "Valid email is required." });
    }

    const { data: profile, error } = await supabase
      .from("profiles")
      .select("id, email")
      .eq("email", email)
      .maybeSingle();

    if (error) throw error;

    await ApiLogger.logRequest({
      userId: (profile?.id as string | undefined) || undefined,
      userEmail: (profile?.email as string | undefined) || email,
      endpoint: LIMIT_FOLLOWUP_EXCLUSION_EVENT,
      requestMethod: "POST",
      responseStatus: 204,
      fullRequestBody: {
        event: "limit_followup_email_excluded",
        source: "admin",
        page: "admin",
        context: {
          email,
        },
      },
    });

    return res.status(200).json({
      ok: true,
      email,
      user_id: profile?.id || null,
    });
  } catch (error: any) {
    console.error("Limit follow-up exclusion error:", error);
    return res.status(500).json({ error: error.message });
  }
}

function renderEmailTemplateVariables(
  html: string,
  options: { email: string; allowUnsignedFallback?: boolean },
) {
  const hasCharlotteOffer = html.includes("{{PRICING_OFFER_URL}}");
  const hasLimitFollowupOffer = html.includes("{{LIMIT_FOLLOWUP_PRICING_URL}}");
  if (!hasCharlotteOffer && !hasLimitFollowupOffer) return html;

  let charlottePricingOfferUrl: string | null = null;
  let limitFollowupPricingOfferUrl: string | null = null;
  try {
    if (hasCharlotteOffer) {
      charlottePricingOfferUrl = createPricingOfferUrl(
        {
          email: options.email,
          targetTier: "pro",
          couponCode: "L1ST3R50",
          expiresAt: "2026-07-05T21:59:00.000Z",
        },
        undefined,
        { utmCampaign: "charlotte_pro_offer" },
      );
    }
    if (hasLimitFollowupOffer) {
      limitFollowupPricingOfferUrl = createPricingOfferUrl(
        {
          email: options.email,
          targetTier: "pro",
          couponCode: LIMIT_FOLLOWUP_COUPON_CODE,
          expiresAt: new Date(
            Date.now() + 30 * 24 * 60 * 60 * 1000,
          ).toISOString(),
        },
        undefined,
        { utmCampaign: "limit_followup_offer" },
      );
    }
  } catch (error) {
    if (!options.allowUnsignedFallback) throw error;
    charlottePricingOfferUrl =
      "https://autolister.app/pricing?offer=SIGNED_OFFER_TOKEN";
    limitFollowupPricingOfferUrl =
      "https://autolister.app/pricing?offer=SIGNED_LIMIT_FOLLOWUP_TOKEN";
  }

  return html
    .split("{{PRICING_OFFER_URL}}")
    .join(charlottePricingOfferUrl || "")
    .split("{{LIMIT_FOLLOWUP_PRICING_URL}}")
    .join(limitFollowupPricingOfferUrl || "");
}
