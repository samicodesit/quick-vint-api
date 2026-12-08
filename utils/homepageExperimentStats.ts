import {
  HOMEPAGE_EXPERIMENT,
  LANDING_REDESIGN,
} from "../src/scripts/homepageExperiment";
import { ApiLogger } from "./apiLogger";
import {
  buildRedesignOutcomes,
  type FirstPaymentEvidence,
} from "./homepageRedesignOutcomes";

export function reportedHomepageExperiment(now: number) {
  return process.env.PUBLIC_HOME_REDESIGN_TEST === "1" &&
    now >= LANDING_REDESIGN.start
    ? LANDING_REDESIGN
    : HOMEPAGE_EXPERIMENT;
}

const WEEK = 7 * 86400000;
type Log = {
  id: string;
  user_id?: string | null;
  user_email?: string;
  endpoint: string;
  response_status: number;
  created_at: string;
  full_request_body?: any;
};
type Profile = { id: string; email?: string; created_at?: string };
const clientOf = (l: Log): string =>
  l.full_request_body?.analyticsClientId ||
  l.full_request_body?.context?.analyticsClientId ||
  "";
const timeOf = (l: Log): number =>
  Date.parse(
    l.full_request_body?.generationStartedAt ||
      l.full_request_body?.occurredAt ||
      l.created_at,
  );

/** Same-browser observations only; a client success event cannot prove generation. */
export function buildHomepageExperimentStats(
  logs: Log[],
  profiles: Profile[],
  now: number,
  payments: FirstPaymentEvidence[] = [],
) {
  const config = reportedHomepageExperiment(now);
  const excludedUsers = new Set(
    profiles
      .filter((p) => ApiLogger.isInternalLogExcludedEmail(p.email))
      .map((p) => p.id),
  );
  const internal = (l: Log) =>
    excludedUsers.has(l.user_id || "") ||
    ApiLogger.isInternalLogExcludedEmail(l.user_email);
  const excludedClients = new Set(
    logs.filter(internal).map(clientOf).filter(Boolean),
  );
  const safe = logs.filter(
    (l) => !internal(l) && !excludedClients.has(clientOf(l)),
  );
  const cohorts = new Map<
    string,
    {
      variant: "a" | "b";
      time: number;
      generated: boolean;
      copied: boolean;
      app: boolean;
      extension: boolean;
      paid: boolean;
    }
  >();
  for (const log of safe) {
    const b = log.full_request_body || {},
      c = b.context || {},
      client = clientOf(log),
      time = timeOf(log);
    if (
      log.endpoint !== "/event/home_hero_exposure" ||
      b.automatedTraffic === true ||
      b.source !== "website" ||
      c.source === "blog_entry" ||
      c.heroExperiment !== config.id ||
      !["a", "b"].includes(c.heroVariant) ||
      typeof client !== "string" ||
      !client ||
      time < config.start ||
      time >= (config.enrollmentEnd ?? Infinity) ||
      time > now ||
      !Number.isFinite(time) ||
      (cohorts.get(client)?.time ?? Infinity) <= time
    )
      continue;
    cohorts.set(client, {
      variant: c.heroVariant,
      time,
      generated: false,
      copied: false,
      app: false,
      extension: false,
      paid: false,
    });
  }
  const redesigned = config.id === LANDING_REDESIGN.id;
  const observedAccounts = new Map<string, Map<string, number>>();
  const drafts: Parameters<typeof buildRedesignOutcomes>[3] = [];
  for (const log of safe) {
    const b = log.full_request_body || {},
      cohort = cohorts.get(clientOf(log)),
      time = timeOf(log);
    const isCommittedDraft =
      (b.client === "mobile_web" || b.client === "extension") &&
      ["/api/generate", "/api/generation-result"].includes(log.endpoint) &&
      b.generationCommitted === true &&
      typeof b.requestId === "string" &&
      b.requestId.length > 0;
    if (
      redesigned &&
      isCommittedDraft &&
      log.user_id &&
      Number.isFinite(time) &&
      time <= now
    ) {
      drafts.push({
        userId: log.user_id,
        client: b.client,
        requestId: b.requestId,
        time,
      });
    }
    if (
      !cohort ||
      !Number.isFinite(time) ||
      time < cohort.time ||
      time > Math.min(cohort.time + WEEK, now)
    )
      continue;
    if (
      log.user_id &&
      ((redesigned ? isCommittedDraft : b.client === "mobile_web") ||
        (b.source === "mobile_web" &&
          ["/event/auth_complete", "/event/session_restored"].includes(
            log.endpoint,
          )))
    ) {
      const clients =
        observedAccounts.get(log.user_id) || new Map<string, number>();
      clients.set(
        clientOf(log),
        Math.min(time, clients.get(clientOf(log)) ?? Infinity),
      );
      observedAccounts.set(log.user_id, clients);
    }
    if (
      b.client === "mobile_web" &&
      log.user_id &&
      ["/api/generate", "/api/generation-result"].includes(log.endpoint) &&
      (log.response_status === 200 || b.generationCommitted === true)
    )
      cohort.generated = true;
    if (
      b.source === "mobile_web" &&
      log.user_id &&
      log.endpoint === "/event/copy"
    )
      cohort.copied = true;
    if (b.source === "website" && log.endpoint === "/event/web_app_click")
      cohort.app = true;
    if (b.source === "website" && log.endpoint === "/event/chrome_store_click")
      cohort.extension = true;
  }
  // Stripe is authoritative. Never infer a payment from a browser return or
  // pick a variant when an account has multiple eligible exposed browsers.
  for (const log of redesigned ? [] : safe) {
    const body = log.full_request_body || {},
      context = body.context || {},
      time = timeOf(log);
    if (
      log.endpoint !== "/event/subscription_started" ||
      body.source !== "stripe_webhook" ||
      context.status !== "active" ||
      !["starter", "pro", "business"].includes(context.tier) ||
      !log.user_id ||
      time > now
    )
      continue;
    const candidates = [...(observedAccounts.get(log.user_id) || [])].filter(
      ([client, observed]) =>
        observed <= time && time <= cohorts.get(client)!.time + WEEK,
    );
    if (candidates.length === 1) cohorts.get(candidates[0][0])!.paid = true;
  }
  const outcomes = redesigned
    ? buildRedesignOutcomes(
        cohorts,
        observedAccounts,
        new Map(
          profiles
            .filter((p) => !excludedUsers.has(p.id))
            .map((p) => [p.id, Date.parse(p.created_at || "")] as const)
            .filter(([, created]) => created >= config.start && created <= now),
        ),
        drafts,
        payments,
        now,
      )
    : null;
  const arms = (["a", "b"] as const).map((variant) => {
    const values = [...cohorts.entries()]
      .filter(([, c]) => c.variant === variant)
      .map(([browser, c]) => ({
        ...c,
        generated: outcomes ? outcomes.converted.has(browser) : c.generated,
      }));
    const mature = values.filter((c) => c.time + WEEK <= now);
    const successes = mature.filter((c) => c.generated).length,
      n = mature.length,
      p = n ? successes / n : 0,
      z = 1.96;
    const center = (p + (z * z) / (2 * n)) / (1 + (z * z) / n),
      half =
        (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) /
        (1 + (z * z) / n);
    return {
      variant,
      label: config.mobileOnly
        ? variant === "a"
          ? "A: Demo first"
          : "B: App first"
        : variant === "a"
          ? "A. Current site"
          : "B. Redesign",
      exposed: values.length,
      appClicks: values.filter((c) => c.app).length,
      extensionClicks: values.filter((c) => c.extension).length,
      generated: values.filter((c) => c.generated).length,
      copied: values.filter((c) => c.copied).length,
      paid: outcomes
        ? outcomes.arms[variant].firstSubscriptionPayments +
          outcomes.arms[variant].firstPackPayments
        : values.filter((c) => c.paid).length,
      ...outcomes?.arms[variant],
      mature: n,
      matureGenerated: successes,
      conversionRate: n ? 100 * p : null,
      confidenceInterval: n
        ? [
            Math.max(0, 100 * (center - half)),
            Math.min(100, 100 * (center + half)),
          ]
        : null,
    };
  });
  return {
    id: config.id,
    start: new Date(config.start).toISOString(),
    enrollmentEnd:
      config.enrollmentEnd !== null
        ? new Date(config.enrollmentEnd).toISOString()
        : null,
    end: config.end !== null ? new Date(config.end).toISOString() : null,
    arms,
    ...(outcomes ? { coverage: outcomes.coverage } : {}),
    status:
      now < config.start
        ? "Not started"
        : now < (config.enrollmentEnd ?? Infinity)
          ? "Enrolling"
          : now < (config.end ?? Infinity)
            ? "Collecting outcomes"
            : "Ended",
    definition: redesigned
      ? "50/50 browser assignment. Seven days from exposure for new accounts. First drafts require a committed generation. First payments use positive Stripe payments. Paid returners draft on a later UTC day than both their first draft and first payment. Draft rates use complete seven-day cohorts."
      : "50/50 phone browsers. First observed exposure, then seven days for an authenticated web API success. Rates use only complete seven-day cohorts. Paid means Stripe activation after a verified same-browser account visit. Ambiguous multi-browser accounts are excluded. Export results before 30-day cleanup.",
  };
}
