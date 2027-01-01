import { readFileSync } from "node:fs";
import { join } from "node:path";
import vm from "node:vm";
import { describe, expect, it } from "vitest";

class StubElement {
  id: string;
  style: Record<string, string> = {};
  dataset: Record<string, string> = {};
  value = "";
  checked = false;
  src = "";
  private html = "";
  private text = "";
  classList = {
    add() {},
    remove() {},
    toggle() {},
    contains() {
      return false;
    },
  };

  constructor(id: string) {
    this.id = id;
  }

  set innerHTML(value: string) {
    this.html = String(value);
  }

  get innerHTML() {
    return this.html;
  }

  set textContent(value: string) {
    this.text = String(value);
  }

  get textContent() {
    return this.text;
  }

  removeAttribute(name: string) {
    if (name === "src") this.src = "";
  }
  addEventListener() {}
  querySelector(selector: string) {
    return new StubElement(selector);
  }
  querySelectorAll() {
    return [];
  }
}

function buildAdminHarness(mobileReports: unknown[] = []) {
  const html = readFileSync(
    join(process.cwd(), "src/pages/admin.html"),
    "utf8",
  );
  const script = html
    .match(/<script>([\s\S]*)<\/script>\s*<\/body>/)?.[1]
    ?.replace("const state = {", "var state = {");

  if (!script) throw new Error("Could not extract admin script");

  const elements = new Map<string, StubElement>();
  const el = (id: string) => {
    if (!elements.has(id)) elements.set(id, new StubElement(id));
    return elements.get(id)!;
  };

  const now = new Date("2026-06-22T12:00:00.000Z").toISOString();
  const usage = {
    openaiCostSummary: {
      periodLabel: "June 2026",
      totalCostUsd: 12.67,
      totalTokens: 1080000,
      avgCostPerGenerationUsd: 0.0067,
      projectedMonthEndCostUsd: 17.28,
      daily: [
        {
          date: "2026-06-22",
          generation_count: 80,
          openai_call_count: 76,
          no_openai_call_count: 4,
          cost_usd: 0.78,
          tokens: 41000,
        },
      ],
      modelBreakdown: [
        {
          model: "gpt-5.4",
          generation_count: 1891,
          cost_usd: 12.67,
          tokens: 1080000,
          unknown_cost_count: 0,
        },
      ],
    },
    draftCostUncertainty: {
      solMissingTierCount: 145,
      solStandardCostUsd: 1.19,
      solFastCostUsd: 2.39,
      otherUnknownCount: 0,
    },
    nonDraftAiCostSummary: {
      modelPhoto: {
        knownCostUsd: 2.9,
        listingCostUsd: 2.78,
        baseModelCostUsd: 0.12,
        unknownAttempts: 5,
        modelBreakdown: [
          {
            model: "gpt-image-2.5-flare-2026-09-08",
            costUsd: 2.5,
            callCount: 64,
            unknownCallCount: 0,
          },
          {
            model: "gpt-5.4-mini-2026-03-17",
            costUsd: 0.4,
            callCount: 34,
            unknownCallCount: 0,
          },
        ],
      },
      styleLearning: { knownCostUsd: 0, unknownCalls: 9 },
      daily: [{ date: "2026-06-22", costUsd: 0.2 }],
    },
    revenueSummary: {
      estimatedMrrEur: 130,
      activePaidUsers: 18,
      currency: "EUR",
      source: "stripe_subscription_items",
      profileEstimateMrrEur: 120,
      profileActivePaidUsers: 18,
      byTier: [
        { tier: "starter", count: 10, monthlyRevenueEur: 39.9 },
        { tier: "pro", count: 6, monthlyRevenueEur: 59.94 },
        { tier: "business", count: 2, monthlyRevenueEur: 39.98 },
      ],
    },
  };

  const users = {
    users: [
      {
        id: "user-1",
        email: "test@example.com",
        ai_instructions: "Use persuasive copy.",
        email_can_contact: true,
        subscription_status: "active",
        subscription_tier: "starter",
        account_status: "active",
        last_ip_address: "203.0.113.24",
        created_at: now,
        last_active_at: now,
        usage: { day: 4, month: 20, day_percent: 27, month_percent: 7 },
        max_limits: { day: 15, month: 300 },
        is_at_risk: false,
      },
    ],
    pagination: { page: 1, limit: 50, total: 1, totalPages: 1 },
  };

  const logs = {
    logs: [
      {
        id: "log-1",
        created_at: now,
        endpoint: "/event/generate_cancelled",
        response_status: 200,
        user_id: "user-1",
        user_email: "test@example.com",
        ip_address: "203.0.113.24",
        full_request_body: {
          context: { reason: "description_apply_choice" },
          extensionVersion: "1.3.19",
        },
        image_urls: [],
      },
      {
        id: "log-3",
        created_at: now,
        endpoint: "/event/listing_tools_ready",
        response_status: 200,
        user_id: null,
        user_email: null,
        ip_address: "198.51.100.12",
        full_request_body: {
          context: { analyticsClientId: "cid-anon-123", visiblePhotoCount: 8 },
          extensionVersion: "1.3.24",
        },
        correlated_user: {
          id: "user-1",
          email: "test@example.com",
          lastSeenAt: now,
        },
        image_urls: [],
      },
      {
        id: "log-2",
        created_at: now,
        endpoint: "/api/generate",
        response_status: 200,
        user_id: "user-1",
        user_email: "test@example.com",
        ip_address: "203.0.113.24",
        full_request_body: {
          debugImages: {
            bucket: "temp-uploads",
            retentionHours: 6,
            images: [
              {
                index: 1,
                path: "debug-gen-test/01.jpg",
                signedUrl:
                  "https://supabase.test/storage/v1/object/sign/temp-uploads/debug-gen-test/01.jpg?token=signed",
              },
            ],
          },
          imageMetadata: [
            {
              sourceUrl: "https://example.com/item.jpg?token=private",
              bestSrcsetUrl: "https://example.com/item-large.jpg",
            },
          ],
        },
        image_urls: JSON.stringify([
          { kind: "data_url", mime: "image/jpeg", approxBytes: 1200 },
          { kind: "remote_url", url: "https://example.com/item.jpg" },
        ]),
        openai_model: "gpt-4o",
        openai_tokens_used: 1100,
        generated_title: "Blue denim jacket",
        generated_description: "A clean generated listing.",
      },
      {
        id: "log-4",
        created_at: now,
        endpoint: "/api/generate",
        response_status: 200,
        user_id: "user-1",
        user_email: "test@example.com",
        ip_address: "203.0.113.24",
        full_request_body: {
          imageMetadata: [
            {
              sourceUrl: "https://example.com/item-source.jpg?token=private",
              bestSrcsetUrl: "https://example.com/item-best.jpg",
            },
          ],
        },
        image_urls: JSON.stringify([
          { kind: "data_url", mime: "image/jpeg", approxBytes: 1200 },
        ]),
        openai_model: "gpt-4o",
        openai_tokens_used: 900,
        generated_title: "Black shoes",
        generated_description: "A generated shoe listing.",
      },
    ],
    pagination: { page: 1, limit: 50, total: 3, totalPages: 1 },
  };
  const journey = {
    profile: { id: "user-1", email: "test@example.com" },
    analyticsClientIds: ["cid-test"],
    linkedUsers: [
      {
        id: "user-1",
        email: "test@example.com",
        subscription_tier: "starter",
        subscription_status: "active",
        eventCount: 3,
        firstSeenAt: now,
        lastSeenAt: now,
      },
    ],
    summary: {
      days: 30,
      eventCount: 1,
      firstSeenAt: now,
      lastSeenAt: now,
      status: "Generated",
      tone: "warning",
      lastStage: "Edited generated output",
      steps: [],
    },
    events: [
      {
        id: "journey-1",
        created_at: now,
        endpoint: "/event/generation_output_edited",
        event: "generation_output_edited",
        stage: "Edited generated output",
        response_status: 200,
        ip_address: "203.0.113.24",
        source: "extension_content",
        page: "https://www.vinted.de/items/new",
        context: {
          titleChanged: true,
          descriptionChanged: true,
          editDelayMs: 4200,
          appliedTitle: "Grey Polka Dot Sweater -",
          currentTitle: "Grey polka dot sweater",
          appliedDescription:
            "This cozy grey polka dot sweater is perfect for cooler days.",
          currentDescription: "Grey polka dot sweater with a soft knit feel.",
        },
      },
    ],
  };

  const fetchCalls: string[] = [];
  const fetchRequests: Array<{
    url: string;
    options: Record<string, unknown>;
  }> = [];
  const context = {
    console,
    setTimeout(fn: () => void) {
      if (typeof fn === "function") fn();
      return 1;
    },
    clearTimeout() {},
    Date,
    URLSearchParams,
    URL,
    encodeURIComponent,
    localStorage: {
      getItem() {
        return Buffer.from("dev").toString("base64");
      },
      setItem() {},
      removeItem() {},
    },
    atob(value: string) {
      return Buffer.from(value, "base64").toString("binary");
    },
    btoa(value: string) {
      return Buffer.from(value, "binary").toString("base64");
    },
    history: {
      pushState(_state: unknown, _title: string, url?: string) {
        if (url) {
          const parsed = new URL(String(url), "https://admin.test");
          context.window.location.pathname = parsed.pathname;
          context.window.location.search = parsed.search;
        }
      },
      replaceState(_state: unknown, _title: string, url?: string) {
        if (url) {
          const parsed = new URL(String(url), "https://admin.test");
          context.window.location.pathname = parsed.pathname;
          context.window.location.search = parsed.search;
        }
      },
    },
    location: { href: "https://admin.test/admin/reports", reload() {} },
    window: {
      location: { hash: "", pathname: "/admin/logs", search: "" },
      innerWidth: 1200,
      addEventListener() {},
      open() {},
    },
    document: {
      body: { classList: { add() {}, remove() {} } },
      getElementById: el,
      querySelectorAll() {
        return [];
      },
      addEventListener() {},
    },
    fetchCalls,
    fetchRequests,
    fetch: async (endpoint: string, options: Record<string, unknown> = {}) => {
      const url = String(endpoint);
      fetchCalls.push(url);
      fetchRequests.push({ url, options });
      let body: unknown = usage;
      if (url.includes("auth-check")) body = { ok: true };
      if (url.includes("action=overview")) {
        const hourly = [1, ...Array(23).fill(0)];
        body = {
          asOf: now,
          traffic: {
            60: {
              visitors: 1,
              views: 2,
              app: 1,
              store: 0,
              buckets: Array(12).fill(0),
              reddit: { visitors: 1, tried: 1, ready: 1 },
              sources: [{ label: "reddit_paid", views: 2, clicks: 1 }],
              pages: [{ label: "/pricing", views: 2, clicks: 1 }],
            },
          },
          guest: {
            started: 2,
            previousStarted: 0,
            completed: 1,
            previousCompleted: 0,
            failed: 1,
            pending: 0,
            hourly,
            recent: [
              { at: now, state: "claimed" },
              { at: now, state: "failed" },
            ],
          },
          guestOrders24h: 4,
          guestConversion: {
            since: "2026-06-18T12:00:00Z",
            completed: 48,
            paid: 3,
          },
          members: { active: 1, completed: 1, previousCompleted: 0, hourly },
          signups: { count: 0 },
          payments: null,
          issues: { blocking: 0 },
          feedback: {
            pending: {
              count: 2,
              offset: 0,
              recent: [
                {
                  id: "guest-id",
                  source: "guest",
                  locale: "nl",
                  at: now,
                  status: "pending",
                  canGrant: false,
                  text: "Fewer clicks <script>unsafe()</script>",
                },
                {
                  id: "member-id",
                  source: "member",
                  locale: "fr",
                  at: now,
                  status: "pending",
                  canGrant: true,
                  text: "I would like to edit the draft.",
                },
              ],
            },
            reviewed: {
              count: 2,
              offset: 0,
              recent: [
                {
                  source: "guest",
                  at: now,
                  status: "granted",
                  text: "A bigger preview",
                },
                {
                  source: "member",
                  at: now,
                  status: "dismissed",
                  text: "No feedback",
                },
              ],
            },
          },
        };
      }
      if (url.includes("action=issues"))
        body = {
          issues: [],
          nextCursor: null,
          health: { groups: 0, flows: 0, receipts: 0, budgets: [] },
        };
      if (url.startsWith("/api/mobile/report?")) {
        const offset = Number(
          new URL(url, "https://admin.test").searchParams.get("offset"),
        );
        body = { requests: mobileReports.slice(offset, offset + 50) };
      }
      if (url.includes("action=customer-reports"))
        body = {
          reports: [
            {
              id: "a423926a-35a6-4bf5-8027-8ab335c71110",
              createdAt: "2026-09-01T10:00:00.000Z",
              userId: "123e4567-e89b-42d3-a456-426614174000",
              userEmail: "seller@example.test",
              category: "tool_bug",
              message: "Photos <script>unsafe()</script> disappeared",
              extensionVersion: "1.3.25",
              identityVerified: true,
            },
          ],
          nextCursor: "next-page",
        };
      if (url.includes("list-users")) body = users;
      if (url.includes("web-app-stats"))
        body = {
          available: true,
          totals: {
            visits: 32,
            generations: 12,
            checkoutStarts: 2,
            newSignups: 5,
          },
          daily: [{ date: "2026-12-22", visits: 32 }],
          entrySources: [],
          completeness: { truncated: true },
        };
      if (url.includes("attribution-report")) {
        body = {
          available: true,
          status: "ok",
          window: {
            start: "2026-06-01T12:00:00.000Z",
            end: now,
          },
          totals: {
            captured: 5,
            newSignups: 3,
            activated: 2,
            nonNewClaims: 2,
            activePaidProfiles: 1,
          },
          cohorts: [
            {
              source: "x",
              campaign: "posts",
              captured: 3,
              newSignups: 2,
              activated: 1,
              nonNewClaims: 1,
              activePaidProfiles: 0,
            },
            {
              source: "tiktok",
              campaign: "profile",
              captured: 2,
              newSignups: 1,
              activated: 1,
              nonNewClaims: 1,
              activePaidProfiles: 1,
            },
          ],
          unknown: { profiles: 3, crossDeviceUnobservable: true },
          measurement: {
            userLevel: "authenticated_client_claim",
            platformVerified: false,
            platformProof: "not_connected",
          },
          completeness: { truncated: false },
        };
      }
      if (url.includes("view-logs")) body = logs;
      if (url.includes("log-detail")) {
        const id = new URL(url, "https://admin.test").searchParams.get("id");
        body = {
          log:
            id === "guest-failure"
              ? {
                  id,
                  created_at: now,
                  endpoint: "/api/first-draft",
                  response_status: 503,
                  full_request_body: {
                    failure: { stage: "text", reason: "empty_listing" },
                    imageCount: 3,
                    inputPhotoReview: { kind: "guest-failure" },
                  },
                  guestFailurePhotos: [
                    { index: 0, dataUrl: "data:image/jpeg;base64,/9j/2Q==" },
                    { index: 1, dataUrl: "data:text/html;base64,YQ==" },
                    { index: 2, dataUrl: "data:image/jpeg;base64,/9j/4P/Z" },
                  ],
                }
              : logs.logs.find((log) => log.id === id) || logs.logs[0],
        };
      }
      if (url.includes("user-journey")) body = journey;
      if (url.includes("set-ai-instructions")) {
        const requestBody = JSON.parse(String(options.body || "{}"));
        body = {
          success: true,
          aiInstructions: requestBody.aiInstructions.trim() || null,
          message: requestBody.aiInstructions.trim()
            ? "AI instructions saved"
            : "AI instructions cleared",
        };
      }
      return { ok: true, json: async () => body };
    },
  };

  const windowMock = context.window as Record<string, unknown>;
  windowMock.window = context.window;
  windowMock.document = context.document;
  windowMock.localStorage = context.localStorage;

  vm.createContext(context);
  vm.runInContext(
    readFileSync(join(process.cwd(), "public/admin-issues.js"), "utf8"),
    context,
  );
  vm.runInContext(script, context, { filename: "admin.html" });

  return {
    context: context as typeof context & {
      getInitialAdminView: () => string;
      salesMarkup: (payments: unknown) => { metric: string; detail: string };
      guestConversionMarkup: (stats: unknown) => string;
      loadView: (view: string) => Promise<void>;
      showLogDetails: (id: string) => Promise<void>;
      showLogImagePreview: (logId: string, index: number) => void;
      closeModal: () => void;
      showUserJourney: (userId: string, encodedEmail: string) => Promise<void>;
      showClientJourney: (analyticsClientId: string) => Promise<void>;
      openLogsForSearch: (
        search: string,
        type?: string,
        status?: string,
      ) => void;
      openLogsForUser: (
        userId: string,
        encodedEmail?: string,
        type?: string,
      ) => void;
      renderUserActions: (user: Record<string, unknown>) => string;
      renderActivityFeed: (logs: Array<Record<string, unknown>>) => string;
      renderEventLogRows: (logs: Array<Record<string, unknown>>) => string;
      renderEventLogMobileCards: (
        logs: Array<Record<string, unknown>>,
      ) => string;
      setLogsBackground: (enabled: boolean) => void;
      renderUserRow: (user: Record<string, unknown>) => string;
      renderUserMobileCard: (user: Record<string, unknown>) => string;
      openAiInstructions: (userId: string) => void;
      saveAiInstructions: (userId: string, clear?: boolean) => Promise<void>;
      renderLimitFollowupResult: (data: Record<string, unknown>) => void;
      switchView: (view: string, options?: Record<string, unknown>) => void;
      fetchCalls: string[];
      fetchRequests: Array<{
        url: string;
        options: Record<string, unknown>;
      }>;
      state: {
        secret: string;
        currentView: string;
        logsType: string;
        logsStatus: string;
        logsBackground: boolean;
        logsSearch: string;
        logsRelatedUserId: string;
        logsRelatedEmail: string;
        limitFollowupExcludedCount: number | null;
        currentUsers: Array<Record<string, unknown>>;
      };
    },
    content: el("contentArea"),
    usage,
    modalBody: el("modalBody"),
    modalTitle: el("modalTitle"),
  };
}

describe("seller output diff evidence", () => {
  it("renders the current generated/final contract and escapes seller text", () => {
    const { context } = buildAdminHarness();
    const html = (context as any).renderEditedOutputDiff({
      generatedTitle: "Kurtka",
      finalTitle: "Kurtka M",
      generatedDescription: "Nice <script>bad()</script>",
      finalDescription: "",
      titleChanged: true,
      descriptionChanged: true,
    });
    expect(html).toContain("Kurtka M");
    expect(html).toContain("&lt;script&gt;");
    expect(html).not.toContain("<script>bad()");
    expect(html).toContain("(empty)");
    expect(html).not.toContain("Text unavailable");
  });
  it("never presents missing historical text as no change", () => {
    const { context } = buildAdminHarness();
    const html = (context as any).renderEditedOutputDiff({
      titleChanged: true,
      descriptionChanged: true,
      titleLengthDelta: 15,
      descriptionLengthDelta: -15,
    });
    expect(html).toContain("Text unavailable");
    expect(html).not.toContain("No change");
    expect(html).not.toContain("(empty)");
  });
  it("labels bounded excerpts instead of claiming exact unchanged full text", () => {
    const { context } = buildAdminHarness();
    const html = (context as any).renderEditedOutputDiff({
      generatedTitle: "Same",
      finalTitle: "Same",
      generatedDescription: "prefix",
      finalDescription: "prefix",
      descriptionChanged: true,
      textTruncatedFields: ["generatedDescription", "finalDescription"],
      textRedacted: true,
    });
    expect(html).toContain("Text truncated");
    expect(html).toContain("Sensitive text redacted");
    expect(html).not.toContain("Exactly what");
  });
});

describe("admin HTML", () => {
  it.each([
    "renderActivityFeed",
    "renderEventLogRows",
    "renderEventLogMobileCards",
  ] as const)(
    "%s collapses one installation's background retries while preserving unrelated activity and every detail link",
    (renderer) => {
      const { context } = buildAdminHarness();
      const warning = {
        endpoint: "/event/token_refresh_failed",
        user_id: "owner-1",
        event_analytics_client_id: "installation-1",
        log_source: "extension_background",
        event_entry_point: "startup_restore",
        created_at: "2026-11-04T18:00:00Z",
        response_status: 204,
      };
      const logs = [
        { ...warning, id: "retry-1" },
        { ...warning, id: "visible-error", endpoint: "/event/generate_error" },
        { ...warning, id: "retry-2", event_entry_point: "scheduled_refresh" },
        {
          ...warning,
          id: "different-installation",
          event_analytics_client_id: "installation-2",
        },
        { ...warning, id: "different-owner", user_id: "owner-2" },
        { ...warning, id: "interactive-auth", event_entry_point: "generate" },
        { ...warning, id: "expired", endpoint: "/event/token_refresh_expired" },
        { ...warning, id: "missing-client", event_analytics_client_id: null },
        { ...warning, id: "missing-client-2", event_analytics_client_id: null },
        { ...warning, id: "flagged-warning", suspicious_activity: true },
        { ...warning, id: "failed-request", response_status: 500 },
      ];
      const html = context[renderer](logs);
      const groups = [
        ...html.matchAll(
          /<details class="auth-refresh-group">([\s\S]*?)<\/details>/g,
        ),
      ];
      expect(groups).toHaveLength(1);
      expect(groups[0][1]).toContain("2 warnings on this page");
      expect(groups[0][1]).toContain("showLogDetails('retry-1')");
      expect(groups[0][1]).toContain("showLogDetails('retry-2')");
      const outside = html.replace(groups[0][0], "");
      for (const log of logs.slice(1).filter((log) => log.id !== "retry-2")) {
        expect(outside).toContain(`showLogDetails('${log.id}')`);
      }
      expect(html).not.toMatch(/<details[^>]*\bopen\b/);
      expect(logs).toHaveLength(11);
    },
  );

  it.each([
    "renderActivityFeed",
    "renderEventLogRows",
    "renderEventLogMobileCards",
  ] as const)(
    "%s shows the auth outcome and the account after compaction",
    (renderer) => {
      const { context } = buildAdminHarness();
      const base = {
        endpoint: "/event/auth_session_result",
        created_at: "2026-12-09T15:00:00Z",
        response_status: 204,
        user_id: "owner",
        auth_account_email: "seller@example.test",
      };
      const html = context[renderer]([
        {
          ...base,
          id: "renewal",
          admin_auth: { resultStatus: "silent_renewed", signInRequired: false },
        },
        {
          ...base,
          id: "sign-in",
          admin_auth: { resultStatus: "signed_in", signInRequired: true },
        },
        { ...base, id: "unknown" },
      ]);
      expect(html).toContain("Session renewed automatically");
      expect(html).toContain("Sign-in required");
      expect(html).toContain("Signed in again");
      expect(html).toContain("Outcome unavailable");
      expect(html).toContain("seller@example.test");
      expect(html).toContain("showLogDetails('renewal')");
    },
  );

  it("groups retained metadata safely and keeps different days separate", () => {
    const { context } = buildAdminHarness();
    const warning = {
      endpoint: "/event/token_refresh_failed",
      user_id: "owner",
      created_at: "2026-11-04T18:00:00Z",
      full_request_body: JSON.stringify({
        source: "extension_background",
        occurredAt: "2026-11-03T20:00:00Z",
        context: { analyticsClientId: "client", entryPoint: "startup_restore" },
      }),
    };
    const html = context.renderActivityFeed([
      { ...warning, id: "old-1" },
      { ...warning, id: "today", event_occurred_at: "2026-11-04T18:00:00Z" },
      { ...warning, id: "old-2" },
    ]);
    const group = html.match(
      /<details class="auth-refresh-group">([\s\S]*?)<\/details>/,
    )?.[1];
    expect(group).toContain("showLogDetails('old-1')");
    expect(group).toContain("showLogDetails('old-2')");
    expect(group).not.toContain("showLogDetails('today')");
  });

  it("distinguishes local photo imports from uploads and shows one result summary", () => {
    const { context } = buildAdminHarness();
    const log = {
      id: "import",
      endpoint: "/event/upload_complete",
      response_status: 204,
      event_target: "draft_workspace",
      event_image_count: 3,
      event_failed_photo_count: 0,
    };
    expect(context.renderActivityFeed([log])).toContain(
      "3 photos added to drafts",
    );
    expect(
      context.renderActivityFeed([
        { ...log, event_image_count: 2, event_failed_photo_count: 1 },
      ]),
    ).toContain("Photo import: 2 added, 1 failed");
    expect(
      context.renderActivityFeed([{ ...log, event_target: "upload" }]),
    ).toContain("Photo upload completed");
  });
  it("defaults to useful activity and can request the full background stream", async () => {
    const { context, content } = buildAdminHarness();
    context.state.currentView = "logs";
    context.state.logsType = "all";
    await context.loadView("logs");
    expect(context.fetchCalls.at(-1)).toContain("activity_only=true");
    expect(content.innerHTML).toContain("Show background events");
    context.setLogsBackground(true);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(context.fetchCalls.at(-1)).not.toContain("activity_only=true");
  });

  it("labels legacy session restoration and fresh sign-ins distinctly", () => {
    const { context } = buildAdminHarness();
    const log = {
      id: "session",
      endpoint: "/event/auth_complete",
      response_status: 204,
      event_method: "session",
    };
    expect(context.renderActivityFeed([log])).toContain("Session restored");
    expect(
      context.renderActivityFeed([{ ...log, event_method: "email" }]),
    ).toContain("Sign-in completed");
    expect(
      context.renderActivityFeed([
        { ...log, endpoint: "/event/session_restored" },
      ]),
    ).toContain("Session restored");
  });
  it("opens a mobile generation with JSON null photos and displays its recorded photo count", async () => {
    const { context, modalBody, modalTitle } = buildAdminHarness();
    context.fetch = async () => ({
      ok: true,
      json: async () => ({
        log: {
          id: "mobile-log",
          endpoint: "/api/generate",
          response_status: 200,
          image_urls: "null",
          full_request_body: {
            client: "mobile_web",
            imageCount: 2,
            openaiImageCount: 2,
          },
          generated_title: "Photo-based item",
          created_at: "2026-10-12T16:30:53Z",
        },
      }),
    });
    await context.showLogDetails("mobile-log");
    expect(modalTitle.textContent).toBe("Log Details");
    expect(modalBody.innerHTML).toContain("2 photos sent");
    expect(modalBody.innerHTML).toContain("Preview not retained");
  });

  it("renders compact counts and payment outcomes without fetching full request bodies", () => {
    const { context } = buildAdminHarness();
    const html = context.renderActivityFeed([
      {
        id: "mobile-count",
        endpoint: "/api/generate",
        response_status: 200,
        image_count: 3,
        log_client: "mobile_web",
      },
      {
        id: "paid",
        endpoint: "/event/subscription_started",
        response_status: 204,
        event_tier: "starter",
        event_status: "active",
        log_source: "stripe_webhook",
      },
      {
        id: "cancel",
        endpoint: "/event/checkout_return",
        response_status: 204,
        event_status: "cancel",
        log_source: "mobile_web",
      },
    ]);
    expect(html).toContain("3 images");
    expect(html).toContain("Web app");
    expect(html).toContain("Subscription activated");
    expect(html).toContain("starter");
    expect(html).toContain("cancel");
    expect(html).not.toContain("0 images");
  });
  it("collapses consecutive delivery diagnostics while preserving every raw record and product event", () => {
    const { context } = buildAdminHarness();
    const rows = Array.from({ length: 12 }, (_, index) => ({
      id: `drop-${index}`,
      endpoint: "/event/telemetry_queue_dropped",
      user_id: "user-1",
      user_email: "seller@example.com",
      response_status: 204,
      created_at: "2026-10-09T21:17:00Z",
    }));
    const html = context.renderActivityFeed([
      ...rows,
      {
        id: "product-1",
        endpoint: "/event/generate_error",
        user_id: "user-1",
        response_status: 500,
      },
      {
        ...rows[0],
        id: "other-account",
        user_id: "user-2",
        user_email: "other@example.com",
      },
    ]);
    expect(html).toContain('<details class="telemetry-drop-group">');
    expect(html).toContain("12 diagnostic records on this page");
    expect(html).toContain("Dropped telemetry is not a listing result");
    for (const row of rows)
      expect(html).toContain(`showLogDetails('${row.id}')`);
    expect(html).toContain("showLogDetails('product-1')");
    expect(html).toContain("showLogDetails('other-account')");
    expect(html).toContain("Recorded");
    expect(html).not.toContain('activity-status success">204');
  });
  it("provides a separate customer-report history with safe mobile-friendly cards", async () => {
    const { context, content } = buildAdminHarness();
    context.state.currentView = "reports";
    await context.loadView("reports");
    expect(content.innerHTML).toContain(
      'href="/admin/reports?source=customers"',
    );
    context.location.href = "https://admin.test/admin/reports?source=customers";
    await context.loadView("reports");
    expect(content.innerHTML).toContain("Customer reports");
    expect(content.innerHTML).toContain("seller@example.test");
    expect(content.innerHTML).toContain(
      "Photos &lt;script&gt;unsafe()&lt;/script&gt; disappeared",
    );
    expect(content.innerHTML).not.toContain("<script>unsafe()");
    expect(content.innerHTML).toContain("Next 50");
    expect(content.innerHTML).toContain(
      'data-report-id="a423926a-35a6-4bf5-8027-8ab335c71110"',
    );
    expect(content.innerHTML).not.toContain("Last 24 hours");
    expect(
      context.fetchCalls.some((url) => url.includes("action=customer-reports")),
    ).toBe(true);
  });

  it("opens pending mobile reports with only staff references and pages by 50", async () => {
    const report = {
      id: "5bfb3dcb-bcc3-466c-80b5-366dab48e26f",
      owner_id: "8a86ab52-6ed0-4b54-b096-55fc234be43b",
      generation_id: "3898556d-9908-462c-8229-9ee90487dc29",
      platform: "ios",
      identity_kind: "guest",
      reason: "offensive",
      created_at: "2026-12-29T09:15:00Z",
      message: "private seller text",
      photo: "data:image/jpeg;base64,private",
    };
    const { context, content } = buildAdminHarness([
      ...Array(50).fill(report),
      {
        ...report,
        generation_id: null,
        identity_kind: "member",
        platform: "android",
        reason: "incorrect",
      },
      { ...report, reason: "other", owner_id: "<script>unsafe()</script>" },
    ]);
    context.state.currentView = "reports";
    await context.loadView("reports");
    expect(content.innerHTML).toContain('href="/admin/reports?source=mobile"');
    context.state.secret = "fixture";
    context.location.href = "https://admin.test/admin/reports?source=mobile";
    await context.loadView("reports");
    expect(context.fetchRequests.at(-1)).toMatchObject({
      url: "/api/mobile/report?offset=0",
      options: { method: "GET", headers: { Authorization: "Bearer fixture" } },
    });
    for (const value of [
      "Mobile reports",
      "Offensive content",
      "Guest",
      "iOS",
      new Date(report.created_at).toLocaleString(),
      report.id,
      report.owner_id,
      report.generation_id,
      "Next 50",
      'href="/admin/reports?source=mobile&amp;offset=50"',
    ])
      expect(content.innerHTML).toContain(value);
    expect(content.innerHTML).not.toMatch(
      /Previous|private|data:image|Last 24 hours/,
    );
    context.location.href += "&offset=50";
    await context.loadView("reports");
    expect(context.fetchCalls.at(-1)).toBe("/api/mobile/report?offset=50");
    expect(content.innerHTML).toContain("Incorrect details");
    expect(content.innerHTML).toContain("Other");
    expect(content.innerHTML).toContain("Member");
    expect(content.innerHTML).toContain("Android");
    expect(content.innerHTML).toContain("Previous 50");
    expect(content.innerHTML).toContain(
      'href="/admin/reports?source=mobile&amp;offset=0"',
    );
    expect(content.innerHTML).toContain(
      "Generation or model <code>Not provided",
    );
    expect(content.innerHTML).not.toMatch(/Next 50|<script>|private/);
    await context.showUserJourney(report.owner_id, "");
    expect(context.fetchCalls.at(-1)).toContain("action=issues");
  });

  it("keeps empty mobile pages navigable and ignores invalid offsets", async () => {
    const { context, content } = buildAdminHarness();
    context.state.currentView = "reports";
    const base = "https://admin.test/admin/reports?source=mobile&offset=";
    context.location.href = base + "50";
    await context.loadView("reports");
    expect(content.innerHTML).toContain("Previous 50");
    expect(content.innerHTML).not.toContain("Next 50");
    context.location.href = base + "-50";
    await context.loadView("reports");
    expect(context.fetchCalls.at(-1)).toBe("/api/mobile/report?offset=0");
    expect(content.innerHTML).toContain("No pending mobile reports");
    expect(content.innerHTML).toContain('href="/admin/reports"');
  });

  it("defaults to Overview while preserving explicit admin deep links", () => {
    const { context } = buildAdminHarness();
    context.window.location.pathname = "/admin";
    context.window.location.hash = "";
    expect(context.getInitialAdminView()).toBe("overview");
    context.window.location.pathname = "/admin/unknown";
    expect(context.getInitialAdminView()).toBe("overview");
    context.window.location.pathname = "/admin/users";
    expect(context.getInitialAdminView()).toBe("users");
    context.window.location.pathname = "/admin/logs";
    expect(context.getInitialAdminView()).toBe("logs");
    context.window.location.pathname = "/admin";
    context.window.location.hash = "#reports";
    expect(context.getInitialAdminView()).toBe("reports");
  });

  it("loads only the overview, with guest outcomes and clear missing data", async () => {
    const { context, content } = buildAdminHarness();
    context.state.currentView = "overview";
    await context.loadView("overview");
    expect(
      context.fetchCalls.filter((url) => url.includes("action=overview")),
    ).toHaveLength(1);
    expect(content.innerHTML).toContain("Guest trials");
    expect(content.innerHTML).toContain("Draft claimed");
    expect(content.innerHTML).toContain("Guest purchases in 24h <b>4</b>");
    expect(content.innerHTML).toContain("Guest conversion");
    expect(content.innerHTML).toContain("Since 18 Jun 2026");
    expect(content.innerHTML).toContain("6.25%");
    expect(content.innerHTML).toContain("3 of 48 free drafts led to a sale");
    expect(context.guestConversionMarkup(null)).toContain(
      "Conversion unavailable",
    );
    expect(context.guestConversionMarkup({ completed: 0, paid: 0 })).toContain(
      "No tracked drafts yet",
    );
    expect(context.guestConversionMarkup({ completed: 1, paid: 0 })).toContain(
      "0%",
    );
    expect(content.innerHTML).toContain("1 failed");
    expect(content.innerHTML).toContain("1 guest draft");
    expect(content.innerHTML).toContain("1 account draft");
    expect(content.innerHTML).toContain(
      "Gross sales</span><strong>Unavailable",
    );
    expect(content.innerHTML).toContain("0 blocking issues");
    expect(content.innerHTML).toContain("Reddit (paid)");
    expect(content.innerHTML).toContain("1 got a draft");
    expect(content.innerHTML).toContain("/pricing");
    expect(content.innerHTML).toContain("Last 30 minutes");
    expect(content.innerHTML).toContain("Chrome Store");
    expect(content.innerHTML).not.toContain("@example.com");
  });

  it("only offers a manual grant for linked, unresolved answers and escapes their text", async () => {
    const { context, content } = buildAdminHarness();
    context.state.currentView = "overview";
    await context.loadView("overview");
    const html = content.innerHTML;
    expect(html).toContain("Paywall feedback");
    expect(html).toContain("2 pending");
    expect(html).toContain(
      "Fewer clicks &lt;script&gt;unsafe()&lt;/script&gt;",
    );
    expect(html).not.toContain("<script>unsafe()");
    const guest = html
      .split('data-feedback-id="guest-id"')[1]
      .split("</article>")[0];
    expect(guest).toContain("Awaiting sign-in");
    expect(guest).not.toContain('data-review="approve"');
    expect(html.match(/data-review="approve"/g)).toHaveLength(1);
    expect(html.match(/data-review="dismiss"/g)).toHaveLength(2);
    expect(html).toContain("Granted");
    expect(html).toContain("Dismissed");
    expect(
      context.fetchCalls.some((url) => url.includes("review-web-feedback")),
    ).toBe(false);
  });

  it("shows gross receipts by currency and exposes the breakdown without a second request", () => {
    const { context } = buildAdminHarness();
    expect(
      context.salesMarkup({ count: 0, totals: {}, breakdown: [] }).metric,
    ).toContain("€0.00");
    const { metric, detail } = context.salesMarkup({
      count: 3,
      totals: { EUR: 299, GBP: 999, JPY: 900 },
      breakdown: [
        { kind: "guestPacks", count: 1, totals: { EUR: 299 } },
        { kind: "memberPacks", count: 1, totals: { GBP: 999 } },
        { kind: "subscriptions", count: 1, totals: { JPY: 900 } },
      ],
    });
    expect(metric).toContain("Sales (3)");
    expect(metric).toContain("€2.99");
    expect(metric).toContain("£9.99");
    expect(metric).toContain("900");
    expect(metric).toContain('aria-controls="ov-sales"');
    expect(detail).toContain('id="ov-sales" hidden');
    expect(detail).toContain("Guest packs (1)");
    expect(detail).toContain("Member packs (1)");
    expect(detail).toContain("Subscriptions (1)");
  });

  it("labels MRR as Stripe-backed in the costs view", async () => {
    const { context, content } = buildAdminHarness();

    context.state.currentView = "costs";
    await context.loadView("costs");

    expect(content.innerHTML).toContain("Stripe MRR");
    expect(content.innerHTML).toContain("18 paid subscriptions");
    expect(content.innerHTML).not.toContain("Profile estimate");
  });

  it("renders every admin view without runtime view errors", async () => {
    const { context, content, modalBody, modalTitle } = buildAdminHarness();

    for (const view of [
      "costs",
      "reports",
      "acquisition",
      "web-app",
      "logs",
      "users",
      "emails",
      "ui-pages",
    ]) {
      if (view === "logs" || view === "reports")
        context.state.logsType = "events";
      context.state.currentView = view;
      await context.loadView(view);
      expect(content.innerHTML, view).not.toContain("Error loading view");
      if (view === "reports")
        expect(content.innerHTML).toContain("No issues match this view.");
      else expect(content.innerHTML.length, view).toBeGreaterThan(1000);
      if (view === "acquisition") {
        expect(content.innerHTML).toContain(
          "Attributed signups<strong>3</strong>",
        );
        expect(content.innerHTML).toContain("<strong>x</strong>");
        expect(content.innerHTML).toContain("<small>posts</small>");
        expect(content.innerHTML).toContain("<strong>tiktok</strong>");
        expect(content.innerHTML).toContain("Currently paid");
        expect(content.innerHTML).toContain("Unattributed profiles");
        expect(content.innerHTML).not.toContain("TikTok claims");
      }
      if (view === "web-app") {
        expect(content.innerHTML).toContain(
          "Account drafts<strong>12</strong>",
        );
        expect(content.innerHTML).toContain("Partial results");
        expect(content.innerHTML).not.toContain("Homepage A/B");
        expect(
          context.fetchCalls.some((url) => url.includes("scope=activity")),
        ).toBe(true);
      }
    }

    expect(content.innerHTML).toContain('src="/welcome/en"');
    expect(content.innerHTML).toContain("Rendered welcome page preview");

    await context.showLogDetails("log-1");
    expect(modalTitle.textContent).toBe("Event Details");
    expect(modalBody.innerHTML).toContain("Context");
    expect(modalBody.innerHTML).toContain("existing-description choice");
    expect(modalBody.innerHTML).toContain("203.0.113.24");
    expect(modalBody.innerHTML).not.toContain("Input Images");
    expect(modalBody.innerHTML).not.toContain("Generated Output");

    context.state.logsType = "all";
    context.state.currentView = "logs";
    await context.loadView("logs");
    expect(content.innerHTML).toContain("activity-feed");
    expect(content.innerHTML).toContain("Blue denim jacket");
    expect(content.innerHTML).toContain(
      "https://supabase.test/storage/v1/object/sign/temp-uploads/debug-gen-test/01.jpg?token=signed",
    );
    expect(content.innerHTML).toContain("203.0.113.24");
    expect(content.innerHTML).toContain(">CXL<");
    expect(content.innerHTML).toContain(">API<");

    await context.showLogDetails("log-2");
    expect(modalTitle.textContent).toBe("Log Details");
    expect(modalBody.innerHTML).toContain("showLogImagePreview");
    expect(modalBody.innerHTML).toContain(
      "https://supabase.test/storage/v1/object/sign/temp-uploads/debug-gen-test/01.jpg?token=signed",
    );
    expect(modalBody.innerHTML).not.toContain("Inspect AI prompt image 2");
    expect(modalBody.innerHTML).not.toContain("Inspect AI prompt image 3");
    expect(modalBody.innerHTML).not.toContain("data:image");
    expect(modalBody.innerHTML).not.toContain("window.open");
    context.showLogImagePreview("log-2", 0);
    expect(
      context.document.getElementById("imagePreviewTitle").textContent,
    ).toBe("AI prompt image 1 of 1");
    expect(context.document.getElementById("imagePreviewImg").src).toBe(
      "https://supabase.test/storage/v1/object/sign/temp-uploads/debug-gen-test/01.jpg?token=signed",
    );

    await context.showLogDetails("log-4");
    expect(modalBody.innerHTML).toContain("Inspect AI prompt image 1");
    expect(modalBody.innerHTML).not.toContain("Inspect AI prompt image 2");

    await context.showUserJourney(
      "user-1",
      encodeURIComponent("test@example.com"),
    );
    expect(modalTitle.textContent).toBe("Recent issues");
    expect(
      context.document.getElementById("user-recent-issues").innerHTML,
    ).toContain("No issues match this view.");
  });

  it("opens guest failures from Overview and shows the submitted bytes in their original positions", async () => {
    const { context, content, modalBody } = buildAdminHarness();
    context.state.currentView = "overview";
    await context.loadView("overview");
    expect(content.innerHTML).toContain(
      "openLogsForSearch('/api/first-draft', 'system', 'error')",
    );
    context.openLogsForSearch("/api/first-draft", "system", "error");
    expect(context.state.logsSearch).toBe("/api/first-draft");
    expect(context.state.logsStatus).toBe("error");

    await context.showLogDetails("guest-failure");
    expect(modalBody.innerHTML).toContain("Submitted photos");
    expect(modalBody.innerHTML).toContain("Blank title and description");
    expect(modalBody.innerHTML).toContain("Inspect AI prompt image 3");
    expect(modalBody.innerHTML).not.toContain("data:text/html");
    context.showLogImagePreview("guest-failure", 1);
    expect(
      context.document.getElementById("imagePreviewTitle").textContent,
    ).toBe("AI prompt image 3 of 3");
    expect(context.document.getElementById("imagePreviewImg").src).toBe(
      "data:image/jpeg;base64,/9j/4P/Z",
    );
    context.closeModal();
    expect(modalBody.innerHTML).toBe("");
  });

  it("links anonymous analytics clients to journeys and related logs", async () => {
    const { context, content, modalBody, modalTitle } = buildAdminHarness();

    context.state.currentView = "logs";
    context.state.logsType = "events";
    await context.loadView("logs");
    expect(content.innerHTML).toContain('aria-label="Log type"');
    expect(content.innerHTML).toContain("Cancelled");
    expect(content.innerHTML).toContain("Journey");
    expect(content.innerHTML).toContain("198.51.100.12");
    expect(content.innerHTML).not.toContain("Anonymous client cid-anon...");
    await context.showLogDetails("log-3");
    expect(modalTitle.textContent).toBe("Event Details");
    expect(modalBody.innerHTML).toContain("Client ID: cid-anon-123");
    expect(modalBody.innerHTML).toContain("198.51.100.12");
    expect(modalBody.innerHTML).toContain("Likely user: test@example.com");
    expect(modalBody.innerHTML).toContain("View correlated issues");
    expect(modalBody.innerHTML).toContain("Open related logs");

    await context.showClientJourney("cid-anon-123");
    expect(
      context.fetchCalls.some((url) => url.includes("client_id=cid-anon-123")),
    ).toBe(true);
    expect(modalTitle.textContent).toBe("Recent browser issues");
    expect(
      context.document.getElementById("user-recent-issues").innerHTML,
    ).toContain("Browser correlation is unverified.");

    context.openLogsForSearch("cid-anon-123", "events");
    expect(context.state.logsType).toBe("events");
    expect(context.state.logsSearch).toBe("cid-anon-123");
    expect(context.state.logsStatus).toBe("all");
    expect(context.state.logsRelatedUserId).toBe("");

    context.state.currentView = "users";
    await context.loadView("users");
    expect(content.innerHTML).toContain("<details><summary>More");
    expect(content.innerHTML).toContain("Journey");
    expect(content.innerHTML).toContain("Logs");
    expect(content.innerHTML).toContain("203.0.113.24");

    context.openLogsForUser("user-1", encodeURIComponent("test@example.com"));
    expect(context.state.logsType).toBe("all");
    expect(context.state.logsSearch).toBe("");
    expect(context.state.logsRelatedUserId).toBe("user-1");
    expect(context.state.logsRelatedEmail).toBe("test@example.com");
    expect(context.window.location.pathname).toBe("/admin/logs");
    expect(context.window.location.search).toContain("user_id=user-1");
    expect(context.window.location.search).toContain(
      "related_email=test%40example.com",
    );
    expect(
      context.fetchCalls.some((url) => url.includes("user_id=user-1")),
    ).toBe(true);
  });

  it("sends log status filters to the backend", async () => {
    const { context } = buildAdminHarness();

    context.state.currentView = "logs";
    context.state.logsType = "all";
    context.state.logsStatus = "flagged";
    await context.loadView("logs");

    expect(
      context.fetchCalls.some((url) => url.includes("status_filter=flagged")),
    ).toBe(true);
  });

  it("uses real admin routes for primary navigation", async () => {
    const { context } = buildAdminHarness();
    const html = readFileSync(
      join(process.cwd(), "src/pages/admin.html"),
      "utf8",
    );

    context.state.currentView = "logs";
    await context.loadView("logs");

    expect(html).toContain('href="/admin/logs"');
    expect(html).toContain('href="/admin/users"');
    expect(html).toContain('href="/admin/acquisition"');
    expect(html).not.toContain("Preview Hub");
    expect(html).not.toContain("localhost:");

    context.switchView("users");
    expect(context.window.location.pathname).toBe("/admin/users");
  });

  it.each([
    ["x", "X"],
    ["tiktok", "TikTok"],
    ["instagram", "Instagram"],
    ["youtube", "YouTube"],
    ["facebook", "Facebook"],
    ["linkedin", "LinkedIn"],
    ["reddit", "Reddit"],
    ["google", "Google"],
  ])(
    "shows the saved %s channel on desktop and mobile users",
    (source, label) => {
      const { context } = buildAdminHarness();
      const user = {
        id: "user-channel",
        email: "seller@example.com",
        acquisition_source: source,
      };
      for (const render of [
        context.renderUserRow,
        context.renderUserMobileCard,
      ]) {
        const html = render(user);
        expect(html).toContain(`aria-label="Acquisition channel: ${label}"`);
        expect(html).toContain(`>${label}</span>`);
      }
    },
  );

  it.each([
    [null, null, "Unknown"],
    ["unknown", null, "Unknown"],
    ["direct", null, "Direct"],
    ["newsletter", null, "newsletter"],
    ["unknown", "seller-forum.example", "seller-forum.example"],
    ["<img src=x onerror=alert(1)>", null, "Unknown"],
    [null, "evil.example/path?email=secret", "Unknown"],
  ])(
    "shows an honest fallback for source %s and referrer %s",
    (source, host, label) => {
      const { context } = buildAdminHarness();
      const user = {
        id: "unattributed",
        acquisition_source: source,
        acquisition_referrer_host: host,
      };
      for (const render of [
        context.renderUserRow,
        context.renderUserMobileCard,
      ]) {
        expect(render(user)).toContain(
          `aria-label="Acquisition channel: ${label}"`,
        );
        expect(render(user)).not.toContain("onerror=");
      }
    },
  );

  it("labels observed web-app use on desktop and mobile independently of acquisition", () => {
    const { context } = buildAdminHarness();
    for (const render of [
      context.renderUserRow,
      context.renderUserMobileCard,
    ]) {
      const user = {
        id: "web-seller",
        acquisition_source: "google",
        web_app_observed: true,
      };
      expect(render(user)).toContain(">Web app</span>");
      expect(render(user)).toContain("Acquisition channel: Google");
      expect(render({ ...user, web_app_observed: false })).not.toContain(
        ">Web app</span>",
      );
      expect(render({ ...user, web_app_observed: "true" })).not.toContain(
        ">Web app</span>",
      );
      expect(render({ id: "other" })).not.toContain(">Extension</span>");
    }
  });

  it("uses the checkout address only as a guest label in both Users layouts", () => {
    const { context } = buildAdminHarness();
    const guest = {
      id: "device-owner",
      email: null,
      guest_checkout_email: "guest<qa>@example.test",
      guest_purchase_status: "device",
      acquisition_source: "unknown",
      email_can_contact: false,
    };
    for (const render of [
      context.renderUserRow,
      context.renderUserMobileCard,
    ]) {
      const html = render(guest);
      expect(html).toContain(">Device only</span>");
      expect(html).toContain("guest&lt;qa&gt;@example.test");
      expect(html).not.toContain("Unknown");
      expect(html).toContain("openLogsForUser('device-owner', '', 'all')");
      expect(html).toContain(
        "sendReviewRequest('', false, 'No email address')",
      );
      const member = render({
        ...guest,
        email: "member@example.test",
        guest_purchase_status: "linked",
      });
      expect(member).toContain(">Account linked</span>");
      expect(member).not.toContain(">Device only</span>");
      expect(member).not.toContain("guest&lt;qa&gt;");
      const old = render({
        ...guest,
        guest_checkout_email: null,
        guest_purchase_status: "transferred",
      });
      expect(old).toContain("Transferred guest session");
      expect(old).not.toContain(">Account linked</span>");
      expect(old).not.toContain(">Free</span>");
      const wallet = render({ ...guest, usage: { month: 1, pack_credits: 6 } });
      expect(wallet).toContain("Credit pack");
      expect(wallet).toContain("6</strong> credits left");
      expect(wallet).not.toContain(">Month</span>");
      expect(render({ ...guest, acquisition_source: "google" })).toContain(
        "Acquisition channel: Google",
      );
    }
    expect(context.renderUserMobileCard(guest)).toContain(
      ">Checkout email</span>",
    );
  });

  it("omits a daily bar when the plan has no daily limit", () => {
    const { context } = buildAdminHarness();
    for (const render of [
      context.renderUserRow,
      context.renderUserMobileCard,
    ]) {
      const user = { id: "guest", usage: { month: 10, day: null } };
      const html = render({ ...user, max_limits: { month: 250, day: null } });
      expect(html).not.toContain(">Day</span>");
      expect(html).toContain("10/250");
      expect(
        render({ ...user, max_limits: { month: 250, day: 25 } }),
      ).toContain("0/25");
    }
  });

  it("hides review request action after the one-time email was sent", () => {
    const { context } = buildAdminHarness();
    const baseUser = {
      id: "user-1",
      email: "test@example.com",
      email_can_contact: true,
      account_status: "active",
      is_at_risk: false,
    };

    expect(context.renderUserActions(baseUser)).toContain("Review email");
    expect(
      context.renderUserActions({
        ...baseUser,
        review_request_sent_at: "2026-07-08T00:00:00.000Z",
      }),
    ).not.toContain("Review email");
  });

  it("edits and clears account AI instructions from the users workbench", async () => {
    const { context, modalBody, modalTitle } = buildAdminHarness();
    const user = {
      id: "user-1",
      email: "seller@example.com",
      ai_instructions: "Use <strong>persuasive</strong> copy.",
      email_can_contact: true,
      account_status: "active",
      is_at_risk: false,
    };
    context.state.currentUsers = [user];

    expect(context.renderUserActions(user)).toContain("AI style active");
    expect(context.renderUserActions(user)).toContain("ai-style-active");
    expect(
      context.renderUserActions({
        ...user,
        ai_style_suggestion: "Use concise copy.",
      }),
    ).toContain("ai-style-suggestion");

    context.openAiInstructions("user-1");
    expect(modalTitle.textContent).toBe("AI style · seller@example.com");
    expect(modalBody.innerHTML).toContain(
      "Use &lt;strong&gt;persuasive&lt;/strong&gt; copy.",
    );

    const textarea = context.document.getElementById("aiInstructionsText");
    textarea.value = "  Use an energetic sales voice.  ";
    await context.saveAiInstructions("user-1");

    const saveRequest = context.fetchRequests.find((request) =>
      request.url.includes("set-ai-instructions"),
    );
    expect(JSON.parse(String(saveRequest?.options.body))).toEqual({
      userId: "user-1",
      aiInstructions: "  Use an energetic sales voice.  ",
    });

    textarea.value = "ignored while clearing";
    await context.saveAiInstructions("user-1", true);
    const clearRequest = context.fetchRequests
      .filter((request) => request.url.includes("set-ai-instructions"))
      .at(-1);
    expect(JSON.parse(String(clearRequest?.options.body))).toEqual({
      userId: "user-1",
      aiInstructions: "",
    });
  });

  it("prefills pending AI style suggestions for saving", async () => {
    const { context, modalBody } = buildAdminHarness();
    context.state.currentUsers = [
      {
        id: "user-1",
        email: "seller@example.com",
        ai_instructions: "Use persuasive copy.",
        ai_style_suggestion: "Use concise titles.",
      },
    ];

    context.openAiInstructions("user-1");

    const textarea = context.document.getElementById("aiInstructionsText");
    expect(modalBody.innerHTML).toContain(">Use concise titles.</textarea>");
    expect(textarea.value).toBe("Use concise titles.");

    await context.saveAiInstructions("user-1");

    const saveRequest = context.fetchRequests.find((request) =>
      request.url.includes("set-ai-instructions"),
    );
    expect(JSON.parse(String(saveRequest?.options.body))).toEqual({
      userId: "user-1",
      aiInstructions: "Use concise titles.",
    });
  });

  it("shows only the limit follow-up exclusion count", async () => {
    const { context } = buildAdminHarness();

    context.state.currentView = "emails";
    await context.loadView("emails");
    context.renderLimitFollowupResult({
      mode: "dry_run",
      coupon_code: "LISTFASTER20",
      total: 0,
      excluded_count: 52,
      recipients: [],
    });

    const exclusions = context.document.getElementById(
      "limitFollowupExcludedList",
    ).innerHTML;

    expect(exclusions).toContain("52");
    expect(exclusions).not.toContain("@");
  });

  it("shows credit pack balance in user usage", () => {
    const { context } = buildAdminHarness();

    const html = (context as any).renderUsage({
      usage: {
        day: null,
        month: 5,
        day_percent: 0,
        month_percent: 100,
        pack_credits: 10,
      },
      max_limits: { day: null, month: 5 },
    });

    expect(html).toContain("Extra credits");
    expect(html).toContain("10");
  });

  it("shows a compact, currency-safe AI cost dashboard with model totals", async () => {
    const { context, content } = buildAdminHarness();

    context.state.currentView = "costs";
    await context.loadView("costs");

    expect(content.innerHTML).toContain("AI costs");
    expect(content.innerHTML).toContain("June 2026");
    expect(content.innerHTML).toContain("Known AI spend");
    expect(content.innerHTML).toContain("Draft spend");
    expect(content.innerHTML).toContain("Model photos");
    expect(content.innerHTML).toContain("Stripe MRR");
    expect(content.innerHTML).toContain("$12.67");
    expect(content.innerHTML).toContain("$15.57");
    expect(content.innerHTML).toContain("$2.90");
    expect(content.innerHTML).toContain(
      "145 Sol drafts ($1.19 to $2.39 estimate)",
    );
    expect(content.innerHTML).toContain("5 photo attempts");
    expect(content.innerHTML).toContain("9 style calls");
    expect(content.innerHTML).toContain("€130.00");
    expect(content.innerHTML).not.toContain("AI cost load");
    expect(content.innerHTML).not.toContain("Gross margin after AI");
    expect(content.innerHTML).not.toContain("Projected month-end AI cost");
    expect(content.innerHTML).toContain("18 paid subscriptions");
    expect(content.innerHTML).toContain("Daily spend");
    expect(content.innerHTML).toContain("22 Jun · $0.98");
    expect(content.innerHTML).not.toContain("<canvas");
    expect(content.innerHTML).toContain("AI model costs");
    expect(content.innerHTML).toContain("gpt-image-2.5-flare");
    expect(content.innerHTML).not.toContain("Highest draft-cost users");
    expect(content.innerHTML).not.toContain(
      "MRR is summed from current Stripe",
    );
    expect(content.innerHTML).not.toContain("Rolling 30-day AI spend");
    expect(content.innerHTML).not.toContain("Model Experiment");
    expect(content.innerHTML).not.toContain("Stopped before OpenAI");
    expect(content.innerHTML).not.toContain("OpenAI calls");
    expect(content.innerHTML).not.toContain("Projected Monthly");
  });

  it("drops the historical cost notice when a new month has complete usage", async () => {
    const { context, content, usage } = buildAdminHarness();
    usage.openaiCostSummary.periodLabel = "December 2026";
    usage.draftCostUncertainty.solMissingTierCount = 0;
    usage.draftCostUncertainty.otherUnknownCount = 0;
    usage.nonDraftAiCostSummary.modelPhoto.unknownAttempts = 0;
    usage.nonDraftAiCostSummary.styleLearning.unknownCalls = 0;

    context.state.currentView = "costs";
    await context.loadView("costs");

    expect(content.innerHTML).toContain("December 2026");
    expect(content.innerHTML).not.toContain("Unpriced:");
  });
});
