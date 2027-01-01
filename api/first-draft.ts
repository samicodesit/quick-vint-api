import { randomUUID } from "node:crypto";
import { waitUntil } from "@vercel/functions";
import type { VercelRequest, VercelResponse } from "@vercel/node";
import {
  APIConnectionError,
  APIConnectionTimeoutError,
  APIError,
} from "openai/core/error";
import { z } from "zod";
import {
  DraftOutputError,
  firstDraftText,
  firstDraftFormat,
  resultSchema,
} from "../utils/firstDraftText";
import { CHROME_EXTENSION_ORIGIN } from "../utils/allowedOrigins";
import { guestListingPhoto } from "../utils/guestListingPhoto";
import { getDirectUser } from "../utils/directUser";
import {
  getFreeTrialIpKey,
  getTrustedTrialIp,
} from "../utils/freeTrialIpQuota";
import {
  isAllowedMobileRedirectOrigin,
  isMobileWebEnabled,
} from "../utils/mobileWeb";
import { supabase } from "../utils/supabaseClient";
import { SUPPORTED_OUTPUT_LANGUAGES } from "../src/utils/mobileOutputLanguages";

const bodySchema = z
  .object({
    photos: z.array(z.string().max(3200000).min(16)).min(1).max(10),
    language: z.string().max(2),
    includeFront: z.boolean().optional(),
    preferences: z
      .object({
        titleLanguage: z.string().length(2),
        descriptionLength: z.enum(["short", "long"]),
        useBulletPoints: z.boolean(),
        useEmojis: z.boolean(),
        useHashtags: z.boolean(),
        includeFront: z.boolean(),
      })
      .strict()
      .optional(),
  })
  .strict();

class DraftStepError extends Error {
  constructor(readonly code?: string) {
    super("first_draft_unavailable");
  }
}

// Never serialize exceptions, provider messages, headers or validation input.
function trialFailure(stage: string, error: unknown) {
  if (error instanceof DraftStepError) {
    const code = error.code;
    if (code === "commit_rejected") return { stage, reason: code };
    return {
      stage,
      reason: "database_error",
      code:
        code && /^(?:[A-Z0-9]{5}|PGRST[0-9]{3})$/.test(code) ? code : undefined,
    };
  }
  if (error instanceof APIConnectionTimeoutError)
    return { stage, reason: "timeout" };
  if (error instanceof APIConnectionError)
    return { stage, reason: "connection_error" };
  if (error instanceof APIError || error instanceof DraftOutputError) {
    const id = error instanceof APIError ? error.requestID : error.requestId;
    const requestId =
      typeof id === "string" && /^req_[a-zA-Z0-9_-]{1,80}$/.test(id)
        ? id
        : undefined;
    if (error instanceof DraftOutputError)
      return { stage, reason: error.reason, requestId, ...error.validation };
    const label = (v: unknown) =>
      typeof v === "string" && /^[a-z][a-z0-9_]{0,63}$/.test(v) ? v : undefined;
    return {
      stage,
      reason: "provider_error",
      status: error.status,
      code: label(error.code),
      type: label(error.type),
      requestId,
    };
  }
  return { stage, reason: "unexpected_error" };
}

async function step(
  action: string,
  receipt: string,
  args: Record<string, unknown> = {},
) {
  const { data, error } = await supabase.rpc("first_draft_step", {
    p_action: action,
    p_receipt: receipt,
    ...args,
  });
  // A false claim is terminal. A missing result must leave the receipt retryable.
  if (error || typeof data !== "boolean") throw new DraftStepError(error?.code);
  return data;
}

// One bounded draft. Only server-created models may replace the legacy preset.
export default async function handler(req: VercelRequest, res: VercelResponse) {
  res.setHeader("Cache-Control", "private, no-store");
  const extension = req.headers.origin === CHROME_EXTENSION_ORIGIN;
  let streaming = false;
  const fallback = (status: number) =>
    streaming
      ? res.end(JSON.stringify({ signIn: true, status }))
      : res.status(status).json({ signIn: true });
  if (req.method !== "POST") return fallback(405);
  if (
    !isMobileWebEnabled() ||
    (!extension && !isAllowedMobileRedirectOrigin(req.headers.origin))
  )
    return fallback(403);
  if (req.headers["content-type"]?.split(";")[0].trim() !== "application/json")
    return fallback(415);
  const claim = z
    .object({ receipt: z.uuid(), webFeedback: z.literal(true).optional() })
    .strict()
    .safeParse(req.body);
  if (claim.success) {
    // A paused rollout must still let sellers keep an already issued draft.
    const token = req.headers.authorization?.match(/^Bearer\s+(\S+)$/)?.[1];
    if (!token) return fallback(401);
    try {
      const {
        data: { user },
        error,
      } = await getDirectUser(token);
      if (error || !user) return fallback(401);
      if (!extension && claim.data.webFeedback) {
        const result = await supabase.rpc("claim_feedback_draft", {
          p_receipt: claim.data.receipt,
          p_owner: user.id,
        });
        if (result.error || typeof result.data !== "boolean")
          return fallback(503);
        return res.status(200).json({ claimed: result.data });
      }
      const claimed = await step("claim", claim.data.receipt, {
        p_owner: user.id,
      });
      return res.status(200).json({ claimed });
    } catch {
      return fallback(503);
    }
  }
  const cap = Number(process.env.FIRST_DRAFT_DAILY_CAP);
  const apiKey = process.env.VERCEL_APP_OPENAI_API_KEY;
  if (!apiKey || !Number.isInteger(cap) || cap < 1 || cap > 500)
    return fallback(404);
  if (!req.headers["x-vercel-forwarded-for"]) return fallback(403);
  const ip = getFreeTrialIpKey(getTrustedTrialIp(req.headers));
  if (!ip || ip === "unavailable") return fallback(403);
  const parsed = bodySchema.safeParse(req.body);
  if (!parsed.success) return fallback(400);
  const { photos, language, preferences } = parsed.data;
  if (preferences && !extension) return fallback(400);
  if (extension && parsed.data.includeFront !== undefined) return fallback(400);
  const includeFront = extension
    ? preferences?.includeFront === true
    : parsed.data.includeFront === true;
  const titleLanguage = SUPPORTED_OUTPUT_LANGUAGES.find(
    (l) => l.code === (preferences?.titleLanguage || language),
  );
  const lang = SUPPORTED_OUTPUT_LANGUAGES.find((l) => l.code === language);
  if (
    !lang ||
    !titleLanguage ||
    photos.reduce((n, s) => n + s.length, 0) > 3200000 ||
    photos.some(
      (s) =>
        !s.startsWith("/9j/") ||
        s.length % 4 !== 0 ||
        !/^[A-Za-z0-9+/]+={0,2}$/.test(s) ||
        !Buffer.from(s, "base64")
          .subarray(-2)
          .equals(Buffer.from([255, 217])),
    )
  )
    return fallback(400);
  const format = firstDraftFormat(lang, titleLanguage, preferences);
  const receipt = randomUUID();
  // Independent of the claim receipt. A guest may close the page before
  // receiving the result, so record the server outcome in runtime logs too.
  const trial = z.uuid().safeParse(req.headers["x-autolister-trial"]);
  const reviewId = randomUUID();
  const trialId = !extension && trial.success ? trial.data : reviewId;
  const tracking = extension ? { trackingId: trialId } : {};
  const source = extension ? "extension" : "web";
  const started = Date.now();
  let reserveMs: number | undefined;
  let textMs: number | undefined;
  let photoMs: number | undefined;
  let outcome = "unavailable";
  let stage = "reserve";
  let failure: ReturnType<typeof trialFailure> | undefined;
  let failureRecorded: boolean | undefined;
  let reserved = false;
  let committed:
    | (z.infer<typeof resultSchema> & { committedAt: number })
    | undefined;
  let front: string | undefined;
  try {
    reserved = await step("reserve", receipt, { p_ip: ip, p_cap: cap });
    reserveMs = Date.now() - started;
    if (!reserved) {
      outcome = "limited";
      // The same reservation guard also covers in-flight work, brief retry
      // delays and the daily budget. Only confirmed usage ends the guest flow.
      if (extension) {
        const { data, error } = await supabase
          .from("free_trial_ip_usage")
          .select("used")
          .eq("ip_key", ip)
          .gt("expires_at", new Date().toISOString())
          .maybeSingle();
        if (!error && data?.used > 0)
          return res.status(429).json({ signIn: true, used: true });
      }
      return fallback(429);
    }
    stage = "stream";
    const progressive =
      req.headers.accept === "application/x-ndjson" &&
      includeFront &&
      typeof res.write === "function";
    if (progressive) {
      res.setHeader("Content-Type", "application/x-ndjson; charset=utf-8");
      res.setHeader("Cache-Control", "private, no-store, no-transform");
    }
    // Send early headers to keep the extension worker alive. Leading
    // whitespace is valid for both response formats.
    if (extension && typeof res.write === "function") {
      if (!progressive) res.setHeader("Content-Type", "application/json");
      res.status(200);
      res.write(" ");
      streaming = true;
    }
    stage = "text";
    const result = await firstDraftText(apiKey, photos, format);
    const textReady = Date.now();
    textMs = textReady - started - reserveMs;
    stage = "complete";
    // Only clients that requested two records read them. Commit the
    // free use before exposing the draft, even if the second record is lost.
    if (progressive) {
      if (!(await step("complete", receipt)))
        throw new DraftStepError("commit_rejected");
      reserved = false;
      outcome = "complete";
      committed = { ...result, committedAt: Date.now() };
      if (!streaming) res.status(200);
      res.write(JSON.stringify({ ...result, receipt, ...tracking }) + "\n");
    }
    if (includeFront) {
      const photoStarted = Date.now();
      const token = extension ? undefined : req.headers["x-autolister-model"];
      if (token === undefined)
        front = await guestListingPhoto(receipt, photos).catch(() => undefined);
      else {
        const pose = await import("../utils/guestModels.js")
          .then((m) => m.guestPose(token))
          .catch(() => undefined);
        if (pose)
          front = await guestListingPhoto(receipt, photos, pose).catch(
            () => undefined,
          );
      }
      photoMs = Date.now() - photoStarted;
    }
    if (progressive) return res.end(JSON.stringify({ front }) + "\n");
    if (!(await step("complete", receipt)))
      throw new DraftStepError("commit_rejected");
    reserved = false;
    outcome = "complete";
    committed = { ...result, committedAt: Date.now() };
    const output = {
      ...result,
      receipt,
      ...tracking,
      ...(front ? { front } : {}),
    };
    if (streaming) return res.end(JSON.stringify(output));
    return res.status(200).json(output);
  } catch (error) {
    if (outcome === "complete") {
      if (!res.writableEnded && !res.destroyed) res.end();
      return;
    }
    failure = trialFailure(stage, error);
    if (reserved)
      failureRecorded = await step("fail", receipt).catch(() => false);
    return fallback(503);
  } finally {
    console.info("GUEST_TRIAL", {
      source,
      trial: trialId,
      outcome,
      ...(failure && { failure, failureRecorded }),
      reserveMs,
      textMs,
      photoMs,
      totalMs: Date.now() - started,
    });
    if (committed) {
      const evidence = {
        ...committed,
        reviewId,
        trialId,
        source,
        photos,
        front,
        modelPhotoRequested: includeFront,
        titleLanguage: titleLanguage.code,
        descriptionLanguage: lang.code,
      } as const;
      waitUntil(
        import("../utils/guestDraftReview.js")
          .then(({ recordGuestDraftReview }) =>
            recordGuestDraftReview(evidence),
          )
          .catch(() => console.warn("GUEST_DRAFT_REVIEW_UNAVAILABLE")),
      );
    } else if (failure && (stage === "text" || stage === "complete")) {
      const evidence = {
        reviewId,
        trialId,
        source,
        startedAt: started,
        photos,
        failure,
        transportStatus: streaming ? 200 : 503,
      } as const;
      waitUntil(
        import("../utils/guestDraftReview.js")
          .then(({ recordFailedGuestDraftReview }) =>
            recordFailedGuestDraftReview(evidence),
          )
          .catch(() => console.warn("GUEST_DRAFT_FAILURE_REVIEW_UNAVAILABLE")),
      );
    }
  }
}
