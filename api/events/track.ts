import { randomUUID } from "node:crypto";
import type { VercelRequest, VercelResponse } from "@vercel/node";
import Cors from "cors";
import { isFirefoxExtensionOrigin } from "../../utils/allowedOrigins";
import { getDirectUser } from "../../utils/directUser";
import {
  continueIncidentWork,
  captureAcceptedException,
} from "../../utils/incidents/service";
import { deliverPendingNotifications } from "../../utils/incidents/notifications";
import { ApiLogger } from "../../utils/apiLogger";
import { detectAndPauseDuplicateIpAccount } from "../../utils/duplicateIpAutoPause";
import { supabase } from "../../utils/supabaseClient";
import {
  isAiStyleLearningPage,
  shouldRunAiStyleLearning,
} from "../../utils/aiStyleLearning";
import { suggestAiStyle } from "../../utils/aiStyleLearner";
import { FREE_LIFETIME_LIMIT, getEffectiveTier } from "../../utils/tierConfig";
import { ingestEnvelope } from "../../utils/incidents/ingestion";
import { isRegisteredBusiness, redact } from "../../utils/incidents/contract";
import { retainsBatchEvidence } from "../../utils/incidents/batchReport";
import { outputEditEvidence } from "../../utils/outputEditEvidence";

const vintedOriginPattern =
  /^https:\/\/(?:[\w-]+\.)?vinted\.(?:[a-z]{2,}|(?:co|com)\.[a-z]{2})$/;

const rawOrigins = process.env.VERCEL_APP_ALLOWED_ORIGINS || "";
const allowedOrigins = rawOrigins
  .split(",")
  .map((origin) => origin.trim())
  .filter(Boolean);

const cors = Cors({
  origin: (incomingOrigin, callback) => {
    if (!incomingOrigin) return callback(null, true);
    if (isFirefoxExtensionOrigin(incomingOrigin)) return callback(null, true);
    if (
      incomingOrigin === "https://autolister.app" ||
      incomingOrigin === "chrome-extension://mommklhpammnlojjobejddmidmdcalcl"
    )
      return callback(null, true);
    if (allowedOrigins.includes(incomingOrigin)) return callback(null, true);
    if (vintedOriginPattern.test(incomingOrigin)) return callback(null, true);
    return callback(new Error("CORS origin denied for event tracking"), false);
  },
  methods: ["POST", "OPTIONS"],
  allowedHeaders: ["Content-Type", "Authorization"],
});

const UNINSTALL_DEDUPE_WINDOW_MS = 10 * 60 * 1000;
function editExample(item: any) {
  const context = item?.context || {};
  const fields = [
    "generatedTitle",
    "generatedDescription",
    "finalTitle",
    "finalDescription",
  ];
  if (!fields.every((field) => typeof context[field] === "string")) return null;
  return {
    generatedTitle: context.generatedTitle,
    generatedDescription: context.generatedDescription,
    finalTitle: context.finalTitle,
    finalDescription: context.finalDescription,
  };
}

async function maybeLearnAiStyle(userId: string, item: any) {
  if (item.event !== "generation_output_edited") return;
  if (!isAiStyleLearningPage(item.page)) return;
  const context = item.context || {};
  const generationAttemptId = String(context.generationAttemptId || "");
  const currentExample = editExample(item);
  if (!generationAttemptId || !currentExample) return;

  const { data: profile, error: profileError } = await supabase
    .from("profiles")
    .select(
      "email, subscription_status, subscription_tier, free_trial_limit, free_lifetime_generations_used, ai_instructions, ai_style_learning_state",
    )
    .eq("id", userId)
    .maybeSingle();
  if (profileError || !profile) return;

  // Learning is a free-trial onboarding feature. Paid edits still get logged,
  // but must not trigger model calls, history queries or profile changes.
  const effectiveTier = getEffectiveTier(profile);
  if (effectiveTier !== "free") return;
  const state = (profile.ai_style_learning_state || {}) as {
    analyzedAttemptIds?: string[];
    lastPaidAnalysisAt?: string;
  };
  const lastAnalyzedAttemptIds = Array.isArray(state.analyzedAttemptIds)
    ? state.analyzedAttemptIds.filter((id) => typeof id === "string")
    : [];
  const remainingFreeGenerations = Math.max(
    0,
    (profile.free_trial_limit ?? FREE_LIFETIME_LIMIT) -
      Number(profile.free_lifetime_generations_used || 0),
  );
  if (
    !shouldRunAiStyleLearning({
      effectiveTier,
      remainingFreeGenerations,
      generationAttemptId,
      lastAnalyzedAttemptIds,
    })
  )
    return;

  const usageState: {
    value: {
      actualModel: string;
      promptTokens: number;
      completionTokens: number;
      cachedTokens: number;
    } | null;
  } = { value: null };
  const suggestion = await suggestAiStyle({
    currentInstructions: profile.ai_instructions || null,
    examples: [currentExample],
    onUsage: (usage) => {
      usageState.value = usage;
    },
  });
  const modelUsage = usageState.value;
  const update: Record<string, any> = {
    ai_style_learning_state: {
      ...state,
      analyzedAttemptIds: [
        ...lastAnalyzedAttemptIds,
        generationAttemptId,
      ].slice(-50),
    },
  };
  if (suggestion) update.ai_instructions = suggestion.aiInstructions;
  await supabase.from("profiles").update(update).eq("id", userId);
  await ApiLogger.logRequest({
    requestMethod: "SYSTEM",
    userId,
    userEmail: profile.email || undefined,
    endpoint: "/event/ai_style_learning",
    responseStatus: 200,
    openaiModel: "gpt-5.4-mini",
    openaiTokensUsed: modelUsage
      ? modelUsage.promptTokens + modelUsage.completionTokens
      : undefined,
    openaiPromptTokens: modelUsage?.promptTokens,
    openaiCompletionTokens: modelUsage?.completionTokens,
    openaiCachedTokens: modelUsage?.cachedTokens,
    subscriptionTier: profile.subscription_tier || "free",
    subscriptionStatus: profile.subscription_status || "free",
    fullRequestBody: {
      event: "ai_style_learning",
      context: {
        generationAttemptId,
        tier: effectiveTier,
        exampleCount: 1,
        outcome: suggestion ? "free_style_updated" : "no_change",
        reason: suggestion?.reason || null,
        actualModel: modelUsage?.actualModel || null,
      },
    },
  });
}

function runCors(req: VercelRequest, res: VercelResponse) {
  return new Promise<void>((resolve, reject) => {
    cors(req, res, (err) => (err ? reject(err) : resolve()));
  });
}

function sanitizeEventName(value: unknown) {
  return String(value || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_:-]/g, "_")
    .slice(0, 80);
}

function parseBody(body: unknown) {
  if (Buffer.isBuffer(body)) {
    try {
      return JSON.parse(body.toString("utf8") || "{}");
    } catch {
      return {};
    }
  }

  if (typeof body !== "string")
    return body && typeof body === "object" ? body : {};

  try {
    return JSON.parse(body || "{}");
  } catch {
    return {};
  }
}

export function normalizeEventItems(body: Record<string, any>) {
  const rawItems = Array.isArray(body.events) ? body.events : [body];
  return rawItems
    .slice(0, 25)
    .map((item) => (item && typeof item === "object" ? item : {}))
    .map((item) => ({
      event: sanitizeEventName(item.event),
      source: item.source ?? body.source ?? null,
      page: item.page ?? body.page ?? null,
      plan: item.plan ?? body.plan ?? null,
      context: item.context ?? null,
      extensionVersion: item.extensionVersion ?? body.extensionVersion ?? null,
      utm: item.utm ?? body.utm ?? null,
      userId: item.userId ?? body.userId ?? item.context?.userId ?? null,
    }))
    .filter((item) => item.event);
}

export function isUuid(value: unknown) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
    String(value || ""),
  );
}

export function canAttributePublicUninstallEvent(item: {
  event: string;
  source: unknown;
  page: unknown;
  userId: unknown;
}) {
  return (
    (item.event === "extension_uninstalled" ||
      item.event === "uninstall_feedback_submitted") &&
    item.source === "uninstall_page" &&
    item.page === "/uninstall" &&
    isUuid(item.userId)
  );
}

function getUninstallOpenFingerprint(
  item: ReturnType<typeof normalizeEventItems>[number],
  resolvedUserId?: string,
) {
  if (item.event !== "extension_uninstalled") return null;
  if (item.source !== "uninstall_page" || item.page !== "/uninstall")
    return null;

  const context =
    item.context && typeof item.context === "object" ? item.context : {};
  const userKey =
    resolvedUserId || item.userId || context.userId || "anonymous";
  const analyticsClientId = context.analyticsClientId || "no-cid";
  const extensionVersion =
    item.extensionVersion || context.extensionVersion || "no-version";

  return [item.event, userKey, analyticsClientId, extensionVersion].join(":");
}

function getLoggedUninstallOpenFingerprint(row: {
  user_id?: string | null;
  full_request_body?: any;
}) {
  const body = row.full_request_body || {};
  return getUninstallOpenFingerprint(
    {
      event: body.event,
      source: body.source,
      page: body.page,
      plan: body.plan,
      context: body.context,
      extensionVersion: body.extensionVersion,
      utm: body.utm,
      userId: body.userId,
    },
    row.user_id || undefined,
  );
}

async function getRecentUninstallOpenFingerprints(userId?: string) {
  if (!userId) return new Set<string>();

  const cutoffIso = new Date(
    Date.now() - UNINSTALL_DEDUPE_WINDOW_MS,
  ).toISOString();
  const { data, error } = await supabase
    .from("api_logs")
    .select("user_id, full_request_body")
    .eq("endpoint", "/event/extension_uninstalled")
    .eq("user_id", userId)
    .gte("created_at", cutoffIso)
    .order("created_at", { ascending: false })
    .limit(50);

  if (error) {
    console.error("Failed to check uninstall duplicate events:", error);
    return new Set<string>();
  }

  return new Set(
    (data || [])
      .map((row) => getLoggedUninstallOpenFingerprint(row))
      .filter((fingerprint): fingerprint is string => Boolean(fingerprint)),
  );
}

async function resolvePublicUninstallUser(
  eventItems: ReturnType<typeof normalizeEventItems>,
) {
  const attributedItem = eventItems.find(canAttributePublicUninstallEvent);
  if (!attributedItem) return {};

  const userId = String(attributedItem.userId);
  const { data, error } = await supabase
    .from("profiles")
    .select("id, email")
    .eq("id", userId)
    .maybeSingle();

  if (error || !data?.id) {
    return {};
  }

  return {
    userId: data.id as string,
    userEmail: (data.email as string | null) || undefined,
  };
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  try {
    await runCors(req, res);
  } catch (corsError: any) {
    return res
      .status(403)
      .json({ error: corsError.message || "CORS check failed for event" });
  }

  if (req.method === "OPTIONS") return res.status(200).end();

  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Only POST allowed" });
  }

  const body = parseBody(req.body) as Record<string, any>;
  const eventItems = normalizeEventItems(body);
  if (!eventItems.length && body.schemaVersion !== 2) {
    return res.status(400).json({ error: "Missing event name" });
  }

  let userId: string | undefined;
  let userEmail: string | undefined;
  let authenticatedUserId: string | undefined;
  const authHeader = req.headers.authorization;
  if (authHeader?.startsWith("Bearer ")) {
    const token = authHeader.slice("Bearer ".length);
    const {
      data: { user },
    } = await getDirectUser(token);
    authenticatedUserId = user?.id;
    userId = authenticatedUserId;
    userEmail = user?.email;
  }

  let loggableEventItems: any[] =
    body.schemaVersion === 2 ? body.events : eventItems;
  if (body.schemaVersion !== 2) {
    const publicIdentity = !userId
      ? await resolvePublicUninstallUser(eventItems)
      : {};
    const recent = eventItems.some(
      (item) => item.event === "extension_uninstalled",
    )
      ? await getRecentUninstallOpenFingerprints(
          userId || publicIdentity.userId,
        )
      : new Set<string>();
    const seen = new Set<string>();
    loggableEventItems = eventItems
      .filter((item) => {
        const fingerprint = getUninstallOpenFingerprint(
          item,
          userId || publicIdentity.userId,
        );
        if (!fingerprint) return true;
        if (recent.has(fingerprint) || seen.has(fingerprint)) return false;
        seen.add(fingerprint);
        return true;
      })
      .map((item) => ({
        ...item,
        id: randomUUID(),
        occurredAt: new Date().toISOString(),
      }));
    if (!loggableEventItems.length) return res.status(204).end();
  }
  const metadata = ApiLogger.extractRequestMetadata(req);
  const result = await ingestEnvelope(
    {
      schemaVersion: body.schemaVersion === 2 ? 2 : 1,
      events: loggableEventItems,
    },
    authenticatedUserId,
    (raw, context, verifiedPhoneSessionKey) => {
      const {
        mode,
        expectedPhotoCount,
        confirmedPhotoCount,
        failedPhotoCount,
      } = context;
      const phoneUploadSummary =
        raw.event === "phone_upload_send_summary" &&
        raw.source === "phone_upload_page" &&
        verifiedPhoneSessionKey &&
        (mode === "single" || mode === "batch") &&
        [expectedPhotoCount, confirmedPhotoCount, failedPhotoCount].every(
          (count) => Number.isSafeInteger(count) && count >= 0 && count <= 500,
        ) &&
        expectedPhotoCount > 0 &&
        confirmedPhotoCount + failedPhotoCount <= expectedPhotoCount;
      const backgroundRefreshFailure =
        raw.event === "token_refresh_failed" &&
        raw.source === "extension_background";
      const manualPhase = [
        "manual_upload_start",
        "manual_upload_storage_ready",
        "manual_upload_storage_error",
        "batch_computer_upload_error",
      ].includes(raw.event);
      const selectedPhotoCount = [
        "manual_upload_start",
        "batch_computer_upload_error",
      ].includes(raw.event);
      const manualCount =
        context[selectedPhotoCount ? "photoCount" : "expectedCount"];
      const manualUploadSummary =
        Boolean(authenticatedUserId) &&
        raw.source === "extension_content" &&
        manualPhase &&
        typeof raw.phoneSessionKey === "string" &&
        /^[a-f0-9]{64}$/.test(raw.phoneSessionKey || "") &&
        typeof context.operationId === "string" &&
        /^[a-zA-Z0-9_-]{1,160}$/.test(context.operationId) &&
        Number.isSafeInteger(manualCount) &&
        manualCount > 0 &&
        manualCount <=
          (raw.event === "batch_computer_upload_error" ? 1e9 : 500) &&
        (raw.event !== "manual_upload_storage_ready" ||
          (Number.isSafeInteger(context.uploadedCount) &&
            context.uploadedCount >= 0 &&
            context.uploadedCount <= manualCount));
      const retained =
        phoneUploadSummary ||
        manualUploadSummary ||
        backgroundRefreshFailure ||
        retainsBatchEvidence(raw) ||
        isRegisteredBusiness(raw.event) ||
        [
          "checkout_start",
          "checkout_opened",
          "checkout_failed",
          "billing_portal_start",
          "billing_portal_opened",
        ].includes(raw.event) ||
        [
          "generate_request",
          "generate_success",
          "generate_limit_hit",
          "auth_success",
          "listing_tools_ready",
        ].includes(raw.event);
      const dropCarrier = Number(context.queueDropped) > 0;
      if (!retained && !dropCarrier) return null;
      if (ApiLogger.isInternalLogExcludedEmail(userEmail)) {
        if (!dropCarrier) return null;
        // Keep aggregate transport health explainable without retaining this
        // excluded account's product context, email, page, IP or user agent.
        return {
          endpoint: "/event/telemetry_queue_dropped",
          request_method: "SYSTEM",
          response_status: 204,
          full_request_body: {
            event: raw.event,
            source: redact(raw.source, 80),
            extensionVersion: redact(raw.extensionVersion, 80),
            transportEventId: raw.id,
            occurredAt: raw.occurredAt,
            context: Object.fromEntries(
              Object.entries(context).filter(
                ([key]) =>
                  key === "queueDropLastRejection" ||
                  key.startsWith("queueDropped"),
              ),
            ),
          },
        };
      }
      const automatedTraffic =
        /bot\b|crawler|spider|headlesschrome|lighthouse/i.test(
          metadata.userAgent || "",
        );
      if (raw.event === "site_page_view") {
        const { analyticsClientId, webSessionId, visitSource } = context;
        const page = String(raw.page || "").split(/[?#]/)[0];
        if (
          automatedTraffic ||
          raw.source !== "website" ||
          !/^\/[a-z0-9_/-]{0,179}$/i.test(page) ||
          /\/(admin|app|auth|withdraw|customer-usage|billing-terms|uninstall|success|cancel|checkout|phone-upload)(\/|$)/i.test(
            page,
          )
        )
          return null;
        return {
          endpoint: "/event/site_page_view",
          request_method: metadata.requestMethod,
          response_status: 204,
          full_request_body: {
            event: raw.event,
            source: raw.source,
            page,
            occurredAt: raw.occurredAt,
            context: {
              ...(isUuid(analyticsClientId) ? { analyticsClientId } : {}),
              ...(isUuid(webSessionId) ? { webSessionId } : {}),
              ...(typeof visitSource === "string" &&
              /^[a-z_]{1,24}$/.test(visitSource)
                ? { visitSource }
                : {}),
            },
          },
        };
      }
      if (raw.event === "listing_photo_action") {
        // A control activation and an observed grid change are different facts.
        // Keep only enumerated actions and correlation IDs, never photo data.
        const {
          target,
          phase,
          photoCount,
          batchId,
          itemIndex,
          generationAttemptId,
        } = context;
        if (
          !authenticatedUserId ||
          raw.source !== "extension_content" ||
          ![
            "editor_open_clicked",
            "rotate_clicked",
            "rotate_apply_clicked",
            "crop_opened",
            "crop_apply_clicked",
            "done_clicked",
            "cancel_clicked",
            "photo_source_changed_after_edit",
            "remove_clicked",
            "removed",
            "file_selected",
            "file_selected_after_removal",
            "host_main_photo_warning",
            "reordered",
          ].includes(target) ||
          ![
            "listing_editor",
            "batch_running",
            "batch_review",
            "batch_interrupted",
          ].includes(phase) ||
          !Number.isInteger(photoCount) ||
          photoCount < 0 ||
          photoCount > 100 ||
          (phase !== "listing_editor" &&
            (!isUuid(batchId) ||
              !Number.isInteger(itemIndex) ||
              itemIndex < 1 ||
              itemIndex > 500))
        )
          return null;
        return {
          endpoint: "/event/listing_photo_action",
          request_method: "SYSTEM",
          response_status: 204,
          full_request_body: {
            analyticsOnly: true,
            event: raw.event,
            source: raw.source,
            extensionVersion: redact(raw.extensionVersion, 80),
            transportEventId: raw.id,
            occurredAt: raw.occurredAt,
            context: {
              target,
              phase,
              photoCount,
              ...(phase !== "listing_editor" ? { batchId, itemIndex } : {}),
              ...(phase !== "listing_editor" &&
              /^gen_[a-z0-9_]{1,100}$/i.test(generationAttemptId || "")
                ? { generationAttemptId }
                : {}),
              ...(isUuid(context.analyticsClientId)
                ? { analyticsClientId: context.analyticsClientId }
                : {}),
            },
          },
        };
      }
      if (
        raw.event === "photo_first_auth_gate" ||
        raw.event === "first_draft_step"
      ) {
        const {
          entryPoint,
          analyticsClientId,
          webSessionId,
          workspaceItemId,
          field,
          method,
          mode,
          elapsedMs,
          count,
          titleChanged,
          descriptionChanged,
        } = context;
        const trial = raw.event === "first_draft_step";
        const extension = trial && raw.source === "extension_content";
        const allowed = extension
          ? [
              "requested",
              "filled",
              "review",
              "failed",
              "limit",
              "changed",
              "no_photos",
            ]
          : trial
            ? [
                "requested",
                "ready",
                "copied",
                "fallback",
                "visible",
                "hidden_pending",
                "photo_ready",
                "no_photo",
                "copy_failed",
                "save_failed",
                "storage_failed",
                "removed",
                "limit",
                "aborted",
                "plans_open",
                "plans_close",
                "checkout_click",
                "checkout_redirect",
                "checkout_failed",
                "checkout_cancel",
                "payment_verified",
                "email_invalid",
              ]
            : ["generate_draft", "save_draft", "next_item"];
        if (
          (!extension && raw.source !== "mobile_web") ||
          typeof entryPoint !== "string" ||
          !allowed.includes(entryPoint)
        )
          return null;
        // Count guest handoffs without retaining photos, credentials, or request metadata.
        return {
          endpoint: "/event/" + raw.event,
          request_method: "SYSTEM",
          response_status: 204,
          full_request_body: {
            analyticsOnly: true,
            event: raw.event,
            source: raw.source,
            ...(extension &&
            typeof raw.extensionVersion === "string" &&
            /^\d{1,4}(\.\d{1,4}){1,3}$/.test(raw.extensionVersion)
              ? { extensionVersion: raw.extensionVersion }
              : {}),
            transportEventId: raw.id,
            occurredAt: raw.occurredAt,
            context: {
              entryPoint,
              ...(trial && isUuid(workspaceItemId) ? { workspaceItemId } : {}),
              ...(extension &&
              entryPoint === "changed" &&
              typeof titleChanged === "boolean" &&
              typeof descriptionChanged === "boolean"
                ? { titleChanged, descriptionChanged }
                : {}),
              ...(trial && ["title", "description"].includes(field)
                ? { field }
                : {}),
              ...(trial &&
              ["monthly", "annual", "once", "wallet"].includes(method)
                ? { method }
                : {}),
              ...(trial && ["single", "batch"].includes(mode) ? { mode } : {}),
              ...(trial &&
              typeof elapsedMs === "number" &&
              Number.isSafeInteger(elapsedMs) &&
              elapsedMs >= 0 &&
              elapsedMs <= 300000
                ? { elapsedMs }
                : {}),
              ...(trial &&
              typeof count === "number" &&
              Number.isInteger(count) &&
              count >= 0 &&
              count <= 20
                ? { count }
                : {}),
              ...(isUuid(analyticsClientId) ? { analyticsClientId } : {}),
              ...(isUuid(webSessionId) ? { webSessionId } : {}),
            },
          },
        };
      }
      if (raw.event === "web_draft_workspace_action") {
        if (
          !authenticatedUserId ||
          raw.accountId !== authenticatedUserId ||
          raw.source !== "mobile_web"
        )
          return null;
        const {
          target,
          workspaceItemId,
          operationId,
          webSessionId,
          analyticsClientId,
        } = context;
        const itemAction = [
          "add_next_shown",
          "add_next_item",
          "next_item_photos_saved",
          "mark_as_listed",
        ].includes(target);
        const linkAction =
          target === "add_next_item" || target === "next_item_photos_saved";
        if (
          (!itemAction &&
            target !== "usage_meter_shown" &&
            target !== "usage_meter_get_more") ||
          (itemAction && !isUuid(workspaceItemId)) ||
          (linkAction && !isUuid(operationId))
        )
          return null;
        // Already compact. These records age out with the existing 30-day summaries.
        return {
          endpoint: "/event/web_draft_workspace_action",
          request_method: "SYSTEM",
          response_status: 204,
          full_request_body: {
            analyticsOnly: true,
            event: raw.event,
            source: "mobile_web",
            transportEventId: raw.id,
            occurredAt: raw.occurredAt,
            context: {
              target,
              ...(itemAction ? { workspaceItemId } : {}),
              ...(linkAction ? { operationId } : {}),
              ...(isUuid(webSessionId) ? { webSessionId } : {}),
              ...(isUuid(analyticsClientId) ? { analyticsClientId } : {}),
            },
          },
        };
      }
      if (phoneUploadSummary) {
        // One bounded result per send. Session ownership was verified at ingest.
        return {
          endpoint: "/event/phone_upload_send_summary",
          request_method: "SYSTEM",
          response_status: 204,
          full_request_body: {
            event: raw.event,
            source: raw.source,
            transportEventId: raw.id,
            occurredAt: raw.occurredAt,
            context: {
              phoneSessionKey: verifiedPhoneSessionKey,
              mode,
              expectedPhotoCount,
              confirmedPhotoCount,
              failedPhotoCount,
            },
          },
        };
      }
      if (manualUploadSummary) {
        // A manual session hash is correlation only. It must not register a
        // phone owner or establish that the server stored a client-claimed upload.
        const counts = selectedPhotoCount
          ? { photoCount: manualCount }
          : {
              expectedCount: manualCount,
              ...(raw.event === "manual_upload_storage_ready"
                ? { uploadedCount: context.uploadedCount }
                : {}),
            };
        return {
          endpoint: `/event/${raw.event}`,
          request_method: "SYSTEM",
          response_status: 204,
          full_request_body: {
            analyticsOnly: true,
            event: raw.event,
            source: raw.source,
            extensionVersion: redact(raw.extensionVersion, 80),
            transportEventId: raw.id,
            occurredAt: raw.occurredAt,
            context: {
              operationId: context.operationId,
              manualUploadSessionKey: raw.phoneSessionKey,
              ...counts,
              ...(raw.event === "manual_upload_storage_error"
                ? Object.fromEntries(
                    ["statusCode", "order", "attempts"]
                      .filter(
                        (key) =>
                          Number.isSafeInteger(context[key]) &&
                          context[key] >= 0 &&
                          context[key] <=
                            (key === "statusCode"
                              ? 999
                              : key === "order"
                                ? 499
                                : 100),
                      )
                      .map((key) => [key, context[key]]),
                  )
                : {}),
              ...Object.fromEntries(
                Object.entries(context).filter(
                  ([key]) =>
                    key.startsWith("queueDropped") ||
                    key === "queueDropLastRejection",
                ),
              ),
              ...(typeof context.analyticsClientId === "string" &&
              context.analyticsClientId.length <= 160
                ? { analyticsClientId: context.analyticsClientId }
                : {}),
            },
          },
        };
      }
      if (
        authenticatedUserId &&
        (raw.source === "extension_content" ||
          (raw.source === "mobile_web" && raw.page === "/app")) &&
        raw.event === "generation_output_edited"
      ) {
        return {
          endpoint: "/event/generation_output_edited",
          request_method: "SYSTEM",
          response_status: 204,
          full_request_body: {
            event: raw.event,
            source: redact(raw.source, 80),
            extensionVersion: redact(raw.extensionVersion, 80),
            transportEventId: raw.id,
            occurredAt: raw.occurredAt,
            context: outputEditEvidence(raw.context, context),
          },
        };
      }
      const pricingView =
        raw.event === "free_limit_view_combined_v1" ||
        raw.event === "free_limit_view_tabs_v1";
      if (
        pricingView &&
        (!isUuid(authenticatedUserId) ||
          !["mobile_web", "extension_content"].includes(raw.source) ||
          /[89a-f]$/i.test(authenticatedUserId || "") !==
            (raw.event === "free_limit_view_combined_v1"))
      )
        return null;
      if (pricingView) {
        // Keep the arm and surface measurable after request bodies are compacted.
        return {
          endpoint: `/event/${raw.event}/${raw.source}`,
          request_method: "SYSTEM",
          response_status: 204,
          full_request_body: {
            analyticsOnly: true,
            transportEventId: raw.id,
            occurredAt: raw.occurredAt,
          },
        };
      }
      const upgradeFeedback = raw.event === "upgrade_feedback_submitted";
      if (
        upgradeFeedback &&
        (!authenticatedUserId ||
          raw.source !== "extension_content" ||
          !["few_listings", "price", "editing", "later", "other"].includes(
            context.reason,
          ))
      )
        return null;
      // Existing analytics retention keeps bounded outcome facts without photos,
      // credentials, personal metadata or a separate tracking table.
      if (
        (upgradeFeedback ||
          retainsBatchEvidence(raw) ||
          ((/^(model_|listing_tour_)/.test(raw.event) ||
            [
              "generation_blocked",
              "generation_recovered",
              "generation_recovery_pending",
            ].includes(raw.event)) &&
            isRegisteredBusiness(raw.event))) &&
        !dropCarrier
      ) {
        return {
          endpoint: `/event/${raw.event}`,
          request_method: "SYSTEM",
          response_status: 204,
          full_request_body: {
            analyticsOnly: true,
            event: raw.event,
            source: redact(raw.source, 80),
            extensionVersion: redact(raw.extensionVersion, 80),
            transportEventId: raw.id,
            occurredAt: raw.occurredAt,
            context: upgradeFeedback
              ? {
                  reason: context.reason,
                  ...(context.reason === "other" && context.message
                    ? { message: redact(context.message, 300) }
                    : {}),
                }
              : context,
          },
        };
      }
      if (backgroundRefreshFailure) {
        return {
          endpoint: "/event/token_refresh_failed",
          request_method: metadata.requestMethod,
          response_status: 204,
          full_request_body: {
            // Bounded transport facts follow the existing 30-day summary policy.
            // No stack, message, credential or photos enter this minimal record.
            ...(authenticatedUserId ? { analyticsOnly: true } : {}),
            event: raw.event,
            source: raw.source,
            extensionVersion: redact(raw.extensionVersion, 80),
            transportEventId: raw.id,
            occurredAt: raw.occurredAt,
            context: Object.fromEntries(
              [
                "operationId",
                "analyticsClientId",
                "entryPoint",
                "parentOperationId",
                "queueAgeMs",
                "queueSendAttempts",
                "queueLastStatus",
                "queueLastAttemptAgeMs",
                "queueLastFailure",
                "queueDropped",
                "queueDroppedExpired",
                "queueDroppedCapacity",
                "queueDroppedRejected",
                "queueDroppedUnclassified",
                "queueDroppedCritical",
                "queueDroppedCustomerReports",
                "queueDroppedEventTypes",
                "queueDropLastRejection",
              ]
                .filter(
                  (key) =>
                    (typeof context[key] === "string" &&
                      context[key].length <=
                        (key === "queueDroppedEventTypes" ? 500 : 160)) ||
                    (key.startsWith("queue") &&
                      Number.isSafeInteger(context[key])),
                )
                .map((key) => [key, context[key]]),
            ),
          },
        };
      }
      return {
        user_email: userEmail,
        endpoint: retained
          ? `/event/${raw.event}`
          : "/event/telemetry_queue_dropped",
        request_method: metadata.requestMethod,
        response_status: 204,
        user_agent: metadata.userAgent,
        origin: metadata.origin,
        ip_address: metadata.ipAddress,
        full_request_body: {
          event: raw.event,
          source: raw.source,
          page: String(raw.page || "")
            .split(/[?#]/)[0]
            .slice(0, 250),
          plan: raw.plan,
          extensionVersion: redact(raw.extensionVersion, 80),
          utm: Object.fromEntries(
            [
              "utm_source",
              "utm_medium",
              "utm_campaign",
              "utm_content",
              "utm_term",
            ]
              .filter((key) => typeof raw.utm?.[key] === "string")
              .map((key) => [key, redact(raw.utm[key], 120)]),
          ),
          context,
          ...([
            "home_hero_exposure",
            "web_app_view",
            "web_app_click",
            "chrome_store_click",
          ].includes(raw.event)
            ? { automatedTraffic }
            : {}),
          ...(dropCarrier ||
          raw.source === "mobile_web" ||
          [
            "generation_output_visible",
            "auth_action_result",
            "auth_session_result",
            "web_app_click",
            "home_hero_exposure",
            "chrome_store_click",
            "checkout_start",
            "checkout_opened",
            "checkout_failed",
            "billing_portal_start",
            "billing_portal_opened",
          ].includes(raw.event)
            ? { transportEventId: raw.id, occurredAt: raw.occurredAt }
            : {}),
        },
      };
    },
    async (raw) => {
      const legacy = await resolvePublicUninstallUser(normalizeEventItems(raw));
      return legacy.userId;
    },
  );
  const accepted = result.accepted || [];
  if (authenticatedUserId) {
    if (
      userEmail &&
      metadata.ipAddress &&
      accepted.some((item) =>
        ["auth_success", "listing_tools_ready"].includes(item.event),
      )
    ) {
      try {
        await detectAndPauseDuplicateIpAccount({
          userId: authenticatedUserId,
          email: userEmail,
          ipAddress: metadata.ipAddress,
          source: "events_track",
        });
      } catch {
        /* Fail-open security enrichment. */
      }
    }
    await Promise.allSettled(
      accepted.map((item) => maybeLearnAiStyle(authenticatedUserId!, item)),
    );
  }
  if (accepted.some((item) => result.body.reports[item.id])) {
    continueIncidentWork(deliverPendingNotifications(5));
    for (const item of accepted) {
      const incidentId = result.body.reports[item.id];
      if (!incidentId || !item.identityVerified || !item.context?.stack)
        continue;
      const exception = new Error(item.context.message || item.event);
      exception.name = item.context.errorName || "ClientError";
      exception.stack = item.context.stack;
      continueIncidentWork(captureAcceptedException(exception, incidentId));
    }
  }
  if (result.status === 503) res.setHeader("Retry-After", "60");
  if (body.schemaVersion !== 2 && result.status === 200) {
    if (result.body.rejections.length)
      return res.status(503).json({ error: "Event acceptance incomplete" });
    return res.status(204).end();
  }
  return res.status(result.status).json(result.body);
}
