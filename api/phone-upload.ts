import { createHash } from "node:crypto";
import { parse as parseQuery } from "node:querystring";
import { waitUntil } from "@vercel/functions";
import type { VercelRequest, VercelResponse } from "@vercel/node";
import Busboy from "busboy";
import Cors from "cors";
import { NativeSafetyError, reviewNativeSources } from "../utils/nativeSafety";
import { isAccountPaused } from "../src/utils/accountPause";
import { isGenerationSuspendedForPayment } from "../src/utils/subscriptionStatus";
import { CHROME_EXTENSION_ORIGIN } from "../utils/allowedOrigins";
import {
  getFreeTrialIpKey,
  getTrustedTrialIp,
} from "../utils/freeTrialIpQuota";
import {
  publicUploadSessionAllowed,
  retireUploadFiles,
  REVIEW_PREFIX,
} from "../utils/inputPhotoReview";
import { getDirectUser } from "../utils/directUser";
import { registerPhoneEvidenceOwner } from "../utils/incidents/phone";
import { continueIncidentWork } from "../utils/incidents/service";
import { supabase } from "../utils/supabaseClient";
import { reportCriticalEndpointFailure } from "../utils/criticalEndpointAlert";
import {
  getMobileWebClient,
  isMobileWebEnabled,
  MOBILE_WEB_CLIENT,
} from "../utils/mobileWeb";
import { requiresPaidBatch } from "../utils/tierConfig";
import {
  classifyPhoneStorageError,
  invalidPhoneMarker,
} from "../utils/phoneUploadErrors";

// Initialize CORS middleware
const cors = Cors({
  methods: ["GET", "POST", "OPTIONS"],
  origin: true,
  exposedHeaders: ["Retry-After"],
});

function runMiddleware(req: VercelRequest, res: VercelResponse, fn: Function) {
  return new Promise((resolve, reject) => {
    fn(req, res, (result: any) => {
      if (result instanceof Error) {
        return reject(result);
      }
      return resolve(result);
    });
  });
}

export const config = {
  api: {
    bodyParser: false,
  },
};

interface FileUpload {
  buffer: Buffer;
  filename: string;
  mimeType: string;
  order: number | null;
  tooLarge: boolean;
}

interface StoredFileMetadata {
  name: string;
  path: string;
  order: number;
  size: unknown;
  type: unknown;
}

interface StoredFile extends StoredFileMetadata {
  url: string;
}

const UPLOAD_BUCKET = "temp-uploads";
const BATCH_COMPLETE_MARKER = "_batch-complete.json";
const EXPECTED_COUNT_MARKER_PREFIX = "_expected-count-";
const EXPECTED_COUNT_MARKER_PATTERN = /^_expected-count-(\d+)\.json$/;
const SESSION_MARKER = "_session.json";
const UPLOADER_MARKER = "_uploader.json";
const V2_SESSION_IDLE_MS = 60 * 60 * 1000;
const V2_COMPLETED_RECOVERY_MS = 6 * 60 * 60 * 1000;
const V2_SIGNED_URL_TTL_SECONDS = 60 * 60;
const MAX_V2_UPLOAD_BYTES = 4 * 1024 * 1024;
const MAX_V2_UPLOAD_COUNT = 500;
const GUEST_PHOTO_LIMIT = 20;
const GUEST_LIFETIME_MS = 15 * 60 * 1000;
const V2_IMAGE_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/avif",
  "image/heic",
  "image/heif",
]);
const V2_SESSION_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

type V2SessionMarker = {
  v: 2;
  ownerId: string;
  client?: typeof MOBILE_WEB_CLIENT;
  native?: boolean;
  mode: "single" | "batch";
  source: "phone";
  status: "open" | "uploading" | "complete" | "cancelled" | "expired";
  expectedCount: number | null;
  createdAt: string;
  lastActivityAt: string;
  expiresAt: string;
};

function isGuest(marker: V2SessionMarker | null) {
  return marker?.ownerId === "guest";
}

function signedUrlTtl(marker: V2SessionMarker) {
  return isGuest(marker)
    ? Math.max(
        1,
        Math.floor((Date.parse(marker.expiresAt) - Date.now()) / 1000),
      )
    : V2_SIGNED_URL_TTL_SECONDS;
}

// Legacy uploads may use a UUID too. Never let a v1 request bypass a
// guest marker's slot cap or a native session's safety and ownership checks.
async function guestRequiresV2(sessionId: string) {
  if (!V2_SESSION_ID.test(sessionId)) return false;
  const marker = await readV2Session(sessionId);
  return isGuest(marker) || marker?.native === true;
}

function getMetadataValue(
  metadata: Record<string, unknown> | null | undefined,
  keys: string[],
) {
  if (!metadata) return undefined;
  for (const key of keys) {
    if (metadata[key] !== undefined) return metadata[key];
  }
  return undefined;
}

function parseUploadOrder(value: unknown) {
  const parsed = Number.parseInt(String(value ?? ""), 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

function getStoredFileOrder(name: string) {
  return (
    parseUploadOrder(name.match(/^(\d+)-/)?.[1]) ?? Number.MAX_SAFE_INTEGER
  );
}

function getUploadStoredName(order: number) {
  return `${String(order).padStart(6, "0")}-upload.jpg`;
}

function isBatchMarkerFile(file: { name?: string }) {
  return file.name === BATCH_COMPLETE_MARKER;
}

function isExpectedCountMarkerFile(file: { name?: string }) {
  return Boolean(file.name?.match(EXPECTED_COUNT_MARKER_PATTERN));
}

function isSessionMarkerFile(file: { name?: string }) {
  return (
    file.name === SESSION_MARKER ||
    file.name === UPLOADER_MARKER ||
    isBatchMarkerFile(file) ||
    isExpectedCountMarkerFile(file)
  );
}

function getExpectedCountFromFiles(
  files: { name?: string }[] | null | undefined,
) {
  const counts = (files || [])
    .map((file) =>
      parseExpectedCount(file.name?.match(EXPECTED_COUNT_MARKER_PATTERN)?.[1]),
    )
    .filter((count): count is number => count !== null);
  return counts.length ? Math.max(...counts) : null;
}

function parseExpectedCount(value: unknown) {
  const parsed = Number.parseInt(String(value ?? ""), 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

async function listSessionFiles(sessionId: string) {
  const limit = 100;
  const files = [];
  for (let offset = 0; ; offset += limit) {
    const { data, error } = await supabase.storage
      .from(UPLOAD_BUCKET)
      .list(sessionId, {
        limit,
        offset,
        sortBy: { column: "created_at", order: "asc" },
      });

    if (error) throw error;
    files.push(...(data || []));
    if (!data || data.length < limit) return files;
  }
}

async function readV2Session(sessionId: string) {
  const { data, error } = await supabase.storage
    .from(UPLOAD_BUCKET)
    .download(`${sessionId}/${SESSION_MARKER}`);
  if (error) {
    if (classifyPhoneStorageError(error).missing) return null;
    throw error;
  }
  if (!data) throw invalidPhoneMarker("Upload session response has no data");
  const marker = await parseMarker(data);
  if (
    marker.v !== 2 ||
    typeof marker.ownerId !== "string" ||
    !marker.ownerId ||
    !["single", "batch"].includes(marker.mode) ||
    marker.source !== "phone" ||
    !["open", "uploading", "complete", "cancelled", "expired"].includes(
      marker.status,
    ) ||
    !Number.isFinite(Date.parse(marker.expiresAt)) ||
    !Number.isFinite(Date.parse(marker.createdAt)) ||
    !Number.isFinite(Date.parse(marker.lastActivityAt)) ||
    (marker.expectedCount !== null &&
      (!Number.isInteger(marker.expectedCount) ||
        marker.expectedCount < 0 ||
        marker.expectedCount > MAX_V2_UPLOAD_COUNT))
  ) {
    throw invalidPhoneMarker("Invalid upload session marker");
  }
  if (
    marker.v === 2 &&
    typeof marker.ownerId === "string" &&
    /^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/i.test(
      marker.ownerId,
    )
  ) {
    // Reuse the trusted record already read for product work. No extra
    // storage read or diagnostic network wait enters the response path.
    continueIncidentWork(registerPhoneEvidenceOwner(sessionId, marker.ownerId));
  }
  return marker as V2SessionMarker;
}

async function parseMarker(data: { text(): Promise<string> }) {
  try {
    const value = JSON.parse(await data.text());
    if (!value || typeof value !== "object" || Array.isArray(value))
      throw new Error();
    return value;
  } catch {
    throw invalidPhoneMarker("Invalid upload marker JSON");
  }
}

function sendServiceError(
  res: VercelResponse,
  error: any,
  action: string,
  sessionId?: string,
) {
  if (error?.phoneSessionGone)
    return res.status(410).json({ success: false, v: 2, status: "expired" });
  const failure = classifyPhoneStorageError(error);
  reportCriticalEndpointFailure({
    error,
    endpoint: "/api/phone-upload",
    status: failure.status,
    details: {
      stage: `phone_${action}`,
      errorCode: failure.code,
      retryable: failure.retryable,
      errorName: error?.name,
      ...(sessionId
        ? {
            phoneSessionKey: createHash("sha256")
              .update(sessionId)
              .digest("hex"),
          }
        : {}),
    },
  });
  return res.status(failure.status).json({
    error: "Could not access the upload service. Please try again.",
    code: failure.code,
    retryable: failure.retryable,
  });
}

async function readV2Uploader(sessionId: string) {
  const { data, error } = await supabase.storage
    .from(UPLOAD_BUCKET)
    .download(`${sessionId}/${UPLOADER_MARKER}`);
  if (error) {
    if (classifyPhoneStorageError(error).missing) return null;
    throw error;
  }
  if (!data) throw invalidPhoneMarker("Missing uploader marker data");
  const marker = await parseMarker(data);
  if (typeof marker.uploaderId !== "string" || !marker.uploaderId)
    throw invalidPhoneMarker("Invalid uploader marker");
  return marker.uploaderId;
}

async function acquireV2Uploader(sessionId: string, uploaderId: string) {
  const { error } = await supabase.storage
    .from(UPLOAD_BUCKET)
    .upload(
      `${sessionId}/${UPLOADER_MARKER}`,
      Buffer.from(
        JSON.stringify({ uploaderId, createdAt: new Date().toISOString() }),
      ),
      { contentType: "application/json", upsert: false },
    );
  if (!error) return true;
  if (!classifyPhoneStorageError(error).conflict) throw error;
  const existingUploaderId = await readV2Uploader(sessionId);
  if (existingUploaderId) return existingUploaderId === uploaderId;
  throw error;
}

async function writeV2Session(sessionId: string, marker: V2SessionMarker) {
  // PUT replaces an existing object. A late request cannot recreate a marker
  // removed by cancellation or expiry, unlike POST with upsert enabled.
  const { error } = await supabase.storage
    .from(UPLOAD_BUCKET)
    .update(
      `${sessionId}/${SESSION_MARKER}`,
      Buffer.from(JSON.stringify(marker)),
      { contentType: "application/json" },
    );
  if (error && classifyPhoneStorageError(error).missing)
    throw Object.assign(new Error("Upload session no longer exists"), {
      phoneSessionGone: true,
    });
  if (error) throw error;
}

async function writeExpectedCountMarker(
  sessionId: string,
  expectedCount: number,
) {
  const { error } = await supabase.storage.from(UPLOAD_BUCKET).upload(
    `${sessionId}/${EXPECTED_COUNT_MARKER_PREFIX}${expectedCount}.json`,
    Buffer.from(
      JSON.stringify({
        expectedCount,
        updatedAt: new Date().toISOString(),
      }),
    ),
    { contentType: "application/json", upsert: true },
  );
  if (error) throw error;
}

async function removeV2SessionFiles(
  sessionId: string,
  retainForReview = false,
) {
  const files = await listSessionFiles(sessionId);
  if (retainForReview) return retireUploadFiles(sessionId, files);
  const paths = files.map((file) => `${sessionId}/${file.name}`);
  if (!paths.length) return;
  const { error } = await supabase.storage.from(UPLOAD_BUCKET).remove(paths);
  if (error) throw error;
}

async function markV2SessionTerminal(
  sessionId: string,
  marker: V2SessionMarker,
  status: "expired" | "cancelled",
) {
  const now = new Date();
  marker.status = status;
  marker.expectedCount = null;
  marker.lastActivityAt = now.toISOString();
  await removeV2SessionFiles(
    sessionId,
    status === "expired" && !isGuest(marker),
  );
  return marker;
}

async function expireV2SessionIfNeeded(
  sessionId: string,
  marker: V2SessionMarker | null,
) {
  if (
    marker &&
    marker.status !== "expired" &&
    marker.status !== "cancelled" &&
    Date.parse(marker.expiresAt) <= Date.now()
  ) {
    try {
      return await markV2SessionTerminal(sessionId, marker, "expired");
    } catch (error) {
      console.error(
        "Expired session cleanup failed",
        classifyPhoneStorageError(error).status,
      );
      marker.status = "expired";
      marker.expectedCount = null;
      return marker;
    }
  }
  return marker;
}

/**
 * Mobile web sessions are owned by the authenticated account that opened
 * them. Legacy QR sessions intentionally have no client marker and retain
 * their existing capability-based contract.
 */
async function authorizeV2Session(
  req: VercelRequest,
  res: VercelResponse,
  marker: V2SessionMarker,
) {
  if (marker.client !== MOBILE_WEB_CLIENT) return true;

  const authHeader = req.headers.authorization;
  if (!authHeader?.startsWith("Bearer ")) {
    res.status(401).json({ error: "Missing or invalid Authorization" });
    return false;
  }

  try {
    const {
      data: { user },
      error,
    } = await getDirectUser(authHeader.slice("Bearer ".length));
    if (error || !user) {
      res.status(401).json({ error: "Invalid or expired token" });
      return false;
    }
    if (!marker.ownerId || marker.ownerId !== user.id) {
      res.status(403).json({ error: "You do not own this upload session" });
      return false;
    }
    return true;
  } catch {
    res.status(401).json({ error: "Invalid or expired token" });
    return false;
  }
}

function createStoredFileMetadata(
  sessionId: string,
  file: { name: string; metadata?: Record<string, unknown> | null },
): StoredFileMetadata {
  const path = `${sessionId}/${file.name}`;

  return {
    name: file.name,
    path,
    order: getStoredFileOrder(file.name),
    size: getMetadataValue(file.metadata, ["size", "contentLength"]),
    type: getMetadataValue(file.metadata, [
      "mimetype",
      "mimeType",
      "contentType",
      "content-type",
    ]),
  };
}

async function snapshotFileWasRetired(
  sessionId: string,
  file: { name: string; id?: string | null },
) {
  if (!V2_SESSION_ID.test(sessionId) || !file.id) return false;
  try {
    const retired = await listSessionFiles(`${REVIEW_PREFIX}${sessionId}`);
    return retired.some(
      (entry) =>
        entry.id === file.id &&
        /^\d{13}-/.test(entry.name) &&
        entry.name.slice(14) === file.name,
    );
  } catch {
    // Failed enrichment must preserve the original storage failure.
    return false;
  }
}

async function createStoredFileResponses(
  sessionId: string,
  files: {
    name: string;
    id?: string | null;
    metadata?: Record<string, unknown> | null;
  }[],
  ttlSeconds: number,
): Promise<StoredFile[]> {
  const storedFiles = files.map((file) =>
    createStoredFileMetadata(sessionId, file),
  );
  const { data, error } = await supabase.storage
    .from(UPLOAD_BUCKET)
    .createSignedUrls(
      storedFiles.map((file) => file.path),
      ttlSeconds,
    );

  if (error || !data) throw error || new Error("No signed URLs returned");
  const signedByPath = new Map(data.map((file) => [file.path, file]));

  const result: StoredFile[] = [];
  for (const [index, file] of storedFiles.entries()) {
    const signed = signedByPath.get(file.path);
    if (signed?.error || !signed?.signedUrl) {
      // Cleanup can move a listed object before signing finishes. Require its
      // exact immutable ID in our private retention folder before expiring it.
      if (await snapshotFileWasRetired(sessionId, files[index])) {
        const gone = new Error(
          "Upload session ended during listing",
        ) as Error & {
          phoneSessionGone: boolean;
        };
        gone.phoneSessionGone = true;
        throw gone;
      }
      throw new Error(
        `Failed to create signed URL for ${file.path}: ${signed?.error || "No signed URL returned"}`,
      );
    }
    result.push({ ...file, url: signed.signedUrl });
  }
  return result;
}

// Native callers may refer only to their own completed v2 upload. Resolve
// the stored bytes in order so rotating signed URL tokens cannot change an
// operation's input signature or be used as arbitrary remote input.
export async function readNativeUpload(sessionId: string, token: string) {
  if (!V2_SESSION_ID.test(sessionId)) return;
  const {
    data: { user },
    error,
  } = await getDirectUser(token);
  if (error || !user) return;
  const marker = await readV2Session(sessionId);
  if (
    !marker ||
    marker.client !== MOBILE_WEB_CLIENT ||
    !marker.native ||
    marker.ownerId !== user.id ||
    marker.mode !== "single" ||
    marker.status !== "complete" ||
    Date.parse(marker.expiresAt) <= Date.now() ||
    !marker.expectedCount ||
    marker.expectedCount > 10
  )
    return;
  const originals: string[] = [];
  for (let i = 0; i < marker.expectedCount; i++) {
    const file = await supabase.storage
      .from(UPLOAD_BUCKET)
      .download(sessionId + "/" + getUploadStoredName(i));
    if (
      file.error ||
      !file.data ||
      file.data.size > MAX_V2_UPLOAD_BYTES ||
      file.data.type.split(";")[0] !== "image/jpeg"
    )
      return;
    const bytes = Buffer.from(await file.data.arrayBuffer());
    if (
      bytes[0] !== 255 ||
      bytes[1] !== 216 ||
      bytes[2] !== 255 ||
      bytes.at(-2) !== 255 ||
      bytes.at(-1) !== 217
    )
      return;
    originals.push(bytes.toString("base64"));
  }
  return originals;
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  return handlePhoneUpload(req, res);
}

export async function handlePhoneUpload(
  req: VercelRequest,
  res: VercelResponse,
  native = false,
) {
  try {
    await runMiddleware(req, res, cors);

    // Vercel's older lazy query helper calls deprecated url.parse(). Populate
    // the same query values from the request URL without invoking that getter.
    if (typeof req.url === "string") {
      const search = new URL(req.url, "http://localhost").search;
      req.query = parseQuery(
        search.startsWith("?") ? search.slice(1) : search,
      ) as VercelRequest["query"];
    }

    if (
      req.query.sessionId &&
      !publicUploadSessionAllowed(req.query.sessionId)
    ) {
      return res.status(400).json({ error: "Invalid sessionId" });
    }

    if (native) {
      const { action, sessionId, expectedCount } = req.query;
      if (
        req.query.v !== "2" ||
        typeof sessionId !== "string" ||
        !V2_SESSION_ID.test(sessionId) ||
        (action !== undefined &&
          !["open", "status", "prepare", "complete", "cleanup"].includes(
            String(action),
          )) ||
        (action === "open" && req.query.mode !== "single") ||
        (expectedCount !== undefined &&
          !/^([1-9]|10)$/.test(String(expectedCount)))
      )
        return res.status(400).json({ code: "invalid_upload" });
      if (action !== "open") {
        const marker = await readV2Session(sessionId);
        if (
          !marker ||
          marker.client !== MOBILE_WEB_CLIENT ||
          !marker.native ||
          marker.mode !== "single"
        )
          return res.status(410).json({ code: "upload_unavailable" });
        if (!(await authorizeV2Session(req, res, marker))) return;
      }
    }

    if (req.query.action === "guest-open") {
      if (req.method !== "POST")
        return res.status(405).json({ success: false });
      return await handleGuestOpen(req, res);
    }

    if (req.method === "GET") {
      if (req.query.action === "status" && req.query.v === "2") {
        return await handleV2Status(req, res);
      }
      return await handleList(req, res);
    } else if (req.method === "POST") {
      // Check if it's a multipart request (upload) or JSON (complete/cleanup).
      // JSON POST without an action is legacy cleanup behavior.
      const contentType = req.headers["content-type"] || "";
      const action =
        typeof req.query.action === "string" ? req.query.action : "";
      if (contentType.includes("multipart/form-data")) {
        return await handleUpload(req, res, native);
      } else if (action === "open" && req.query.v === "2") {
        return await handleOpenV2(req, res, native);
      } else if (action === "prepare") {
        return await handlePrepare(req, res);
      } else if (action === "complete") {
        return await handleComplete(req, res);
      } else if (!action || action === "cleanup") {
        return await handleCleanup(req, res);
      }
      return res.status(400).json({ error: "Unknown action" });
    } else {
      return res.status(405).json({ error: "Method not allowed" });
    }
  } catch (error) {
    return sendServiceError(
      res,
      error,
      String(req.query.action || (req.method === "GET" ? "list" : "upload")),
      String(req.query.sessionId || ""),
    );
  }
}

async function handleV2Status(req: VercelRequest, res: VercelResponse) {
  const sessionId = String(req.query.sessionId || "");
  if (!V2_SESSION_ID.test(sessionId)) {
    return res.status(400).json({ error: "Invalid v2 upload session" });
  }

  const storedMarker = await readV2Session(sessionId);
  if (storedMarker && !(await authorizeV2Session(req, res, storedMarker))) {
    return;
  }
  const marker = await expireV2SessionIfNeeded(sessionId, storedMarker);
  if (!marker || marker.status === "expired" || marker.status === "cancelled") {
    return res.status(410).json({
      v: 2,
      status: marker?.status || "expired",
      complete: false,
      expectedCount: null,
    });
  }

  return res.status(200).json({
    v: 2,
    status: marker.status,
    complete: marker.status === "complete",
    expectedCount: marker.expectedCount,
    ...(isGuest(marker)
      ? { maxPhotos: GUEST_PHOTO_LIMIT, expiresAt: marker.expiresAt }
      : {}),
  });
}

async function handleGuestOpen(req: VercelRequest, res: VercelResponse) {
  res.setHeader("Cache-Control", "private, no-store");
  const { sessionId, v, mode } = req.query;
  const fail = (status: number) => res.status(status).json({ success: false });
  if (
    req.headers.origin !== CHROME_EXTENSION_ORIGIN ||
    req.headers.authorization ||
    req.headers["x-autolister-client"] ||
    !req.headers["x-vercel-forwarded-for"]
  )
    return fail(403);
  if (
    v !== "2" ||
    (mode !== "single" && mode !== "batch") ||
    typeof sessionId !== "string" ||
    !V2_SESSION_ID.test(sessionId) ||
    Object.keys(req.query).length !== 4
  )
    return fail(400);
  if (req.headers["content-type"]?.split(";")[0].trim() !== "application/json")
    return fail(415);
  const body = await readCompletionBody(req, true);
  if (
    !body ||
    typeof body !== "object" ||
    Array.isArray(body) ||
    Object.keys(body).length
  )
    return fail(400);
  const cap = Number(process.env.FIRST_DRAFT_DAILY_CAP);
  if (
    !isMobileWebEnabled() ||
    !process.env.VERCEL_APP_OPENAI_API_KEY ||
    !Number.isInteger(cap) ||
    cap < 1 ||
    cap > 500
  )
    return fail(503);
  const ip = getFreeTrialIpKey(getTrustedTrialIp(req.headers));
  if (!ip || ip === "unavailable") return fail(403);
  try {
    const { data, error } = await supabase.rpc("reserve_guest_phone_upload", {
      p_session_key: createHash("sha256")
        .update(sessionId.toLowerCase())
        .digest("hex"),
      p_ip: ip,
      p_cap: cap,
    });
    if (error) return fail(503);
    if (data === "used") return res.status(429).json({ used: true });
    if (data === "limited") return fail(429);
    if (data === "duplicate") return fail(409);
    if (data !== "reserved") return fail(503);
    const bucket = supabase.storage.from(UPLOAD_BUCKET);
    // Never adopt existing legacy objects, even without a session marker.
    const existing = await bucket.list(sessionId, { limit: 1 });
    if (existing.error || !existing.data) return fail(503);
    if (existing.data.length) return fail(409);
    const now = new Date();
    const marker: V2SessionMarker = {
      v: 2,
      ownerId: "guest",
      mode,
      source: "phone",
      status: "open",
      expectedCount: null,
      createdAt: now.toISOString(),
      lastActivityAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + GUEST_LIFETIME_MS).toISOString(),
    };
    const stored = await bucket.upload(
      `${sessionId}/${SESSION_MARKER}`,
      Buffer.from(JSON.stringify(marker)),
      { contentType: "application/json", upsert: false },
    );
    if (stored.error)
      return fail(classifyPhoneStorageError(stored.error).conflict ? 409 : 503);
    return res.status(201).json({
      success: true,
      v: 2,
      status: marker.status,
      sessionId,
      expiresAt: marker.expiresAt,
      maxPhotos: GUEST_PHOTO_LIMIT,
    });
  } catch {
    return fail(503);
  }
}

async function handleOpenV2(
  req: VercelRequest,
  res: VercelResponse,
  native = false,
) {
  const sessionId = String(req.query.sessionId || "");
  const mode = req.query.mode;
  if (
    !V2_SESSION_ID.test(sessionId) ||
    (mode !== "single" && mode !== "batch")
  ) {
    return res.status(400).json({ error: "Invalid v2 upload session" });
  }

  const authHeader = req.headers.authorization;
  if (!authHeader?.startsWith("Bearer ")) {
    return res.status(401).json({ error: "Missing or invalid Authorization" });
  }
  const {
    data: { user },
    error: userError,
  } = await getDirectUser(authHeader.slice("Bearer ".length));
  if (userError || !user) {
    return res.status(401).json({ error: "Invalid or expired token" });
  }

  const client = native
    ? MOBILE_WEB_CLIENT
    : getMobileWebClient(req.headers["x-autolister-client"]);
  const batchAccess = req.headers["x-autolister-batch-access"];
  if (
    !client &&
    mode === "batch" &&
    (batchAccess === "paid-v1" || batchAccess === "preview-v1")
  ) {
    const { data: profile, error } = await supabase
      .from("profiles")
      .select(
        "account_status,subscription_status,subscription_tier,pack_credits,paid_access_expires_at",
      )
      .eq("id", user.id)
      .maybeSingle();
    if (error || !profile) return res.status(503).json({ success: false });
    if (isAccountPaused(profile))
      return res.status(403).json({ code: "account_paused" });
    if (
      isGenerationSuspendedForPayment(
        profile.subscription_status,
        profile.paid_access_expires_at,
      )
    )
      return res.status(403).json({ code: "payment_required" });
    // Preview only opens the photo transfer. Grouping and upload do not
    // grant a generation entitlement or change the seller's allowance.
    if (batchAccess === "paid-v1" && requiresPaidBatch(profile))
      return res
        .status(403)
        .json({ code: "paid_batch_required", requiresPaidBatch: true });
  }
  const prepareNow =
    mode === "single" &&
    client === MOBILE_WEB_CLIENT &&
    req.query.prepare === "1";
  const count = prepareNow ? parseExpectedCount(req.query.expectedCount) : null;
  if (prepareNow) {
    if (
      !count ||
      count > MAX_V2_UPLOAD_COUNT ||
      !V2_SESSION_ID.test(String(req.query.uploaderId || ""))
    )
      return res.status(400).json({ error: "Invalid upload preparation" });
  }
  const now = new Date();
  const marker: V2SessionMarker = {
    v: 2,
    ownerId: user.id,
    ...(client ? { client } : {}),
    ...(native ? { native: true } : {}),
    mode,
    source: "phone",
    status: prepareNow ? "uploading" : "open",
    expectedCount: count,
    createdAt: now.toISOString(),
    lastActivityAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + V2_SESSION_IDLE_MS).toISOString(),
  };
  const { error } = await supabase.storage
    .from(UPLOAD_BUCKET)
    .upload(
      `${sessionId}/${SESSION_MARKER}`,
      Buffer.from(JSON.stringify(marker)),
      { contentType: "application/json", upsert: false },
    );
  if (error) {
    if (classifyPhoneStorageError(error).conflict)
      return res.status(409).json({ error: "Upload session already exists" });
    throw error;
  }
  // Keep the serverless task alive without holding the customer's response.
  continueIncidentWork(registerPhoneEvidenceOwner(sessionId, user.id));
  if (prepareNow && count) {
    if (!(await acquireV2Uploader(sessionId, String(req.query.uploaderId))))
      return res
        .status(409)
        .json({ error: "This upload is already open in another tab." });
    await writeExpectedCountMarker(sessionId, count);
  }
  return res.status(201).json({
    success: true,
    v: 2,
    status: marker.status,
    sessionId,
  });
}

// --- Handler: List Files (GET) ---
async function handleList(req: VercelRequest, res: VercelResponse) {
  const { sessionId } = req.query;

  if (!sessionId || typeof sessionId !== "string") {
    return res.status(400).json({ error: "Missing sessionId" });
  }

  try {
    const includeUrls = req.query.v === "2" && req.query.includeUrls === "1";
    const fromOrder = includeUrls
      ? parseUploadOrder(req.query.fromOrder ?? 0)
      : 0;
    if (includeUrls && fromOrder === null) {
      return res.status(400).json({ error: "Invalid fromOrder" });
    }
    const cursor =
      req.query.v === "2" ? req.query.readyUrlsFromOrder : undefined;
    if (
      cursor !== undefined &&
      (typeof cursor !== "string" ||
        !/^\d+$/.test(cursor) ||
        Number(cursor) > MAX_V2_UPLOAD_COUNT)
    ) {
      return res.status(400).json({ error: "Invalid readyUrlsFromOrder" });
    }
    let v2Marker = req.query.v === "2" ? await readV2Session(sessionId) : null;
    if (v2Marker && !(await authorizeV2Session(req, res, v2Marker))) {
      return;
    }
    v2Marker = await expireV2SessionIfNeeded(sessionId, v2Marker);
    if (req.query.v === "2" && !v2Marker) {
      return res.status(410).json({
        success: false,
        v: 2,
        status: "expired",
        complete: false,
      });
    }
    if (
      v2Marker &&
      (v2Marker.status === "expired" || v2Marker.status === "cancelled")
    ) {
      return res.status(410).json({
        success: false,
        v: 2,
        status: v2Marker.status,
        complete: false,
      });
    }
    const files = await listSessionFiles(sessionId);

    if (
      !v2Marker &&
      files.some((f) => f.name === SESSION_MARKER) &&
      (await guestRequiresV2(sessionId))
    )
      return res.status(400).json({ error: "Use the v2 upload session" });
    const hasCompleteMarker = Boolean(files?.some(isBatchMarkerFile));
    const complete = v2Marker
      ? v2Marker.status === "complete" || hasCompleteMarker
      : hasCompleteMarker;
    const status = v2Marker ? (complete ? "complete" : v2Marker.status) : null;
    const expectedCount =
      Math.max(
        v2Marker?.expectedCount ?? 0,
        getExpectedCountFromFiles(files) ?? 0,
      ) || null;
    const photoFiles =
      files?.filter((file) => !isSessionMarkerFile(file)) || [];

    if (photoFiles.length === 0) {
      return res.status(200).json({
        ...(v2Marker ? { v: 2, status } : {}),
        files: [],
        count: 0,
        expectedCount,
        complete,
      });
    }

    const responsePhotoFiles = includeUrls
      ? photoFiles.filter(
          (file) => getStoredFileOrder(file.name) >= (fromOrder || 0),
        )
      : photoFiles;
    let signedFiles: StoredFileMetadata[];
    if (cursor !== undefined && !includeUrls) {
      // Give a polling receiver the new URLs on its first complete snapshot.
      // Keep all metadata available to existing wave bookkeeping.
      const first = Number(cursor);
      const ordered = [...photoFiles].sort(
        (a, b) => getStoredFileOrder(a.name) - getStoredFileOrder(b.name),
      );
      const ready =
        expectedCount !== null &&
        expectedCount > first &&
        ordered.length === expectedCount &&
        ordered.every((file, i) => getStoredFileOrder(file.name) === i);
      const metadata = ordered.map((file) =>
        createStoredFileMetadata(sessionId, file),
      );
      signedFiles = ready
        ? [
            ...metadata.slice(0, first),
            ...(await createStoredFileResponses(
              sessionId,
              ordered.slice(first),
              v2Marker ? signedUrlTtl(v2Marker) : V2_SIGNED_URL_TTL_SECONDS,
            )),
          ]
        : metadata;
    } else {
      signedFiles = v2Marker
        ? complete || includeUrls
          ? await createStoredFileResponses(
              sessionId,
              responsePhotoFiles,
              signedUrlTtl(v2Marker),
            )
          : responsePhotoFiles.map((file) =>
              createStoredFileMetadata(sessionId, file),
            )
        : await createStoredFileResponses(sessionId, photoFiles, 3600);
    }
    signedFiles.sort(
      (a, b) => a.order - b.order || a.name.localeCompare(b.name),
    );

    res.status(200).json({
      ...(v2Marker ? { v: 2, status } : {}),
      files: signedFiles,
      count: photoFiles.length,
      expectedCount,
      complete,
    });
  } catch (error: any) {
    return sendServiceError(res, error, "list", sessionId);
  }
}

// --- Handler: Upload Files (POST Multipart) ---
async function handleUpload(
  req: VercelRequest,
  res: VercelResponse,
  native: boolean,
) {
  const isV2 = req.query.v === "2";
  const requestedSessionId = String(req.query.sessionId || "");
  const requestedExpectedCount = isV2
    ? parseExpectedCount(req.query.expectedCount)
    : null;
  let v2Marker: V2SessionMarker | null = null;
  if (isV2) {
    if (!V2_SESSION_ID.test(requestedSessionId)) {
      return res.status(400).json({ error: "Invalid v2 upload session" });
    }
    if (
      req.query.expectedCount !== undefined &&
      (!requestedExpectedCount || requestedExpectedCount > MAX_V2_UPLOAD_COUNT)
    ) {
      return res.status(400).json({ error: "Invalid expectedCount" });
    }
    const storedMarker = await readV2Session(requestedSessionId);
    if ((storedMarker?.native === true) !== native)
      return res.status(403).json({ code: "invalid_client" });
    if (storedMarker && !(await authorizeV2Session(req, res, storedMarker))) {
      return;
    }
    v2Marker = await expireV2SessionIfNeeded(requestedSessionId, storedMarker);
    if (
      !v2Marker ||
      v2Marker.status === "expired" ||
      v2Marker.status === "cancelled"
    ) {
      return res.status(410).json({
        success: false,
        v: 2,
        status: v2Marker?.status || "expired",
      });
    }
    if (v2Marker.status === "complete") {
      return res.status(409).json({
        success: false,
        v: 2,
        status: "complete",
      });
    }
    if (
      isGuest(v2Marker) &&
      (!requestedExpectedCount ||
        requestedExpectedCount > GUEST_PHOTO_LIMIT ||
        requestedExpectedCount !== v2Marker.expectedCount)
    )
      return res.status(400).json({ error: "Invalid expectedCount" });
  }

  const busboy = Busboy({
    headers: req.headers,
    ...(isV2 ? { limits: { files: 1, fileSize: MAX_V2_UPLOAD_BYTES } } : {}),
  });
  const fileUploads: FileUpload[] = [];
  let sessionId = "";
  let uploadOrder: number | null = null;
  let fileLimitReached = false;
  let responseSent = false;

  const sendError = (status: number, message: string) => {
    if (responseSent) return;
    responseSent = true;
    res.status(status).json({ error: message });
  };

  busboy.on("field", (fieldname, val) => {
    if (fieldname === "sessionId") {
      sessionId = val;
    } else if (fieldname === "uploadOrder") {
      uploadOrder = parseUploadOrder(val);
    }
  });

  busboy.on("file", (fieldname, file, info) => {
    const { filename, mimeType } = info;
    const chunks: Buffer[] = [];
    let tooLarge = false;

    file.on("data", (data) => chunks.push(data));
    file.on("limit", () => {
      tooLarge = true;
    });
    file.on("end", () => {
      fileUploads.push({
        buffer: Buffer.concat(chunks),
        filename,
        mimeType,
        order: uploadOrder,
        tooLarge,
      });
    });
  });
  busboy.on("filesLimit", () => {
    fileLimitReached = true;
  });

  busboy.on("finish", async () => {
    try {
      if (isV2 && sessionId && sessionId !== requestedSessionId)
        return sendError(400, "Invalid sessionId");
      const finalSessionId = isV2
        ? requestedSessionId
        : sessionId || (req.query.sessionId as string);

      if (!finalSessionId) {
        return sendError(400, "Missing sessionId");
      }
      if (!publicUploadSessionAllowed(finalSessionId)) {
        return sendError(400, "Invalid sessionId");
      }
      if (!isV2 && (await guestRequiresV2(finalSessionId)))
        return sendError(400, "Use the v2 upload session");

      if (fileUploads.length === 0) {
        return sendError(400, "No files received");
      }

      if (isV2) {
        if (fileLimitReached || fileUploads.length !== 1) {
          return sendError(400, "Upload one photo per request");
        }
        const [file] = fileUploads;
        if (file.tooLarge || file.buffer.length > MAX_V2_UPLOAD_BYTES) {
          return sendError(413, "Photo is too large after compression");
        }
        if (!V2_IMAGE_TYPES.has(file.mimeType)) {
          return sendError(415, "Unsupported photo type");
        }
        if (
          file.order === null ||
          !v2Marker ||
          file.order >= (requestedExpectedCount ?? MAX_V2_UPLOAD_COUNT)
        ) {
          return sendError(400, "Invalid upload order");
        }
        if (native) {
          if (file.order >= Math.min(10, v2Marker.expectedCount ?? 10))
            return sendError(400, "Invalid upload order");
          if (
            file.mimeType !== "image/jpeg" ||
            file.buffer[0] !== 255 ||
            file.buffer[1] !== 216 ||
            file.buffer[2] !== 255 ||
            file.buffer.at(-2) !== 255 ||
            file.buffer.at(-1) !== 217
          )
            return sendError(415, "Invalid JPEG");
          // Staging permits listing inputs. Generation checks the exact
          // bytes again under the stricter policy if a model is requested.
          await reviewNativeSources(
            ["data:image/jpeg;base64," + file.buffer.toString("base64")],
            "",
            "listing",
          );
        }
      }

      const uploadPromises = fileUploads.map(async (file, index) => {
        const order =
          file.order === null
            ? index
            : fileUploads.length > 1
              ? file.order + index
              : file.order;
        const storedName = getUploadStoredName(order);
        const path = `${finalSessionId}/${storedName}`;
        const { error } = await supabase.storage
          .from(UPLOAD_BUCKET)
          .upload(path, file.buffer, {
            contentType: file.mimeType,
            upsert: true,
          });

        if (error) throw error;

        return {
          name: storedName,
          path,
          order,
          size: file.buffer.length,
          type: file.mimeType,
        };
      });

      const uploadedFiles = await Promise.all(uploadPromises);
      try {
        // Bounded storage proof, independent of a closing tab's final event.
        // Never log the bearer session, filenames, object paths or image bytes.
        console.info("UPLOAD_STORED", {
          version: 1,
          transport: isV2 ? "v2" : "legacy",
          sessionKey: createHash("sha256").update(finalSessionId).digest("hex"),
          storedCount: uploadedFiles.length,
          photos: fileUploads.slice(0, 10).map((file, index) => ({
            order: uploadedFiles[index].order,
            sizeBytes: file.buffer.length,
            sha256: createHash("sha256").update(file.buffer).digest("hex"),
          })),
          ...(fileUploads.length > 10 ? { truncated: true } : {}),
        });
      } catch {
        /* Diagnostics must not change a successful upload response. */
      }
      responseSent = true;
      res.status(200).json({
        success: true,
        ...(isV2 ? { v: 2, status: "uploading" } : {}),
        count: uploadedFiles.length,
        expectedCount: fileUploads.length,
        files: uploadedFiles,
      });
    } catch (error: any) {
      if (!responseSent) {
        responseSent = true;
        if (error instanceof NativeSafetyError) return error.reply(res);
        sendServiceError(res, error, "upload", sessionId || requestedSessionId);
      }
    }
  });

  busboy.on("error", (error) => {
    console.error("Multipart parse error:", error);
    sendError(400, "Could not parse upload request");
  });

  req.on("error", (error) => {
    console.error("Upload request stream error:", error);
    sendError(400, "Upload request stream failed");
  });

  req.pipe(busboy);
}

// --- Handler: Prepare Session (POST JSON) ---
async function handlePrepare(req: VercelRequest, res: VercelResponse) {
  const sessionId = req.query.sessionId as string;
  const expectedCount = parseExpectedCount(req.query.expectedCount);
  const uploaderId = String(req.query.uploaderId || "");

  if (req.query.v === "2") {
    if (!V2_SESSION_ID.test(sessionId || "")) {
      return res.status(400).json({ error: "Invalid v2 upload session" });
    }
    if (!expectedCount || expectedCount > MAX_V2_UPLOAD_COUNT) {
      return res.status(400).json({ error: "Invalid expectedCount" });
    }
    if (uploaderId && !V2_SESSION_ID.test(uploaderId)) {
      return res.status(400).json({ error: "Invalid uploaderId" });
    }
    const storedMarker = await readV2Session(sessionId);
    if (storedMarker && !(await authorizeV2Session(req, res, storedMarker))) {
      return;
    }
    const marker = await expireV2SessionIfNeeded(sessionId, storedMarker);
    if (
      !marker ||
      marker.status === "expired" ||
      marker.status === "cancelled"
    ) {
      return res.status(410).json({
        success: false,
        v: 2,
        status: marker?.status || "expired",
      });
    }
    if (marker.status === "complete") {
      return res.status(409).json({
        success: false,
        v: 2,
        status: marker.status,
        expectedCount: marker.expectedCount,
      });
    }
    if (isGuest(marker) && (expectedCount > GUEST_PHOTO_LIMIT || !uploaderId))
      return res.status(400).json({ error: "Invalid upload preparation" });
    if (uploaderId && !(await acquireV2Uploader(sessionId, uploaderId))) {
      return res.status(409).json({
        success: false,
        v: 2,
        status: marker.status,
        error: "This upload is already open in another tab.",
      });
    }
    if (
      marker.expectedCount !== null &&
      (expectedCount < marker.expectedCount ||
        (expectedCount > marker.expectedCount && !uploaderId))
    ) {
      return res.status(409).json({
        success: false,
        v: 2,
        status: marker.status,
        expectedCount: marker.expectedCount,
      });
    }
    if (marker.expectedCount === null || expectedCount > marker.expectedCount) {
      const now = new Date();
      marker.status = "uploading";
      marker.expectedCount = expectedCount;
      marker.lastActivityAt = now.toISOString();
      if (!isGuest(marker))
        marker.expiresAt = new Date(
          now.getTime() + V2_SESSION_IDLE_MS,
        ).toISOString();
      await writeV2Session(sessionId, marker);
    }
    await writeExpectedCountMarker(sessionId, expectedCount);
    return res.status(200).json({
      success: true,
      v: 2,
      status: "uploading",
      expectedCount,
    });
  }

  if (!sessionId) {
    return res.status(400).json({ error: "Missing sessionId" });
  }

  if (!expectedCount || expectedCount <= 0) {
    return res.status(400).json({ error: "Missing expectedCount" });
  }

  try {
    if (await guestRequiresV2(sessionId))
      return res.status(400).json({ error: "Use the v2 upload session" });
    await writeExpectedCountMarker(sessionId, expectedCount);

    res.status(200).json({ success: true, expectedCount });
  } catch (error: any) {
    return sendServiceError(res, error, "prepare", sessionId);
  }
}

// --- Handler: Complete Batch Session (POST JSON) ---
type CompletionManifest = {
  complete: true;
  completedAt: string;
  count: number;
  expectedCount: number | null;
  files: { name: string; path: string; order: number }[];
};

async function readCompletion(sessionId: string): Promise<CompletionManifest> {
  const { data, error } = await supabase.storage
    .from(UPLOAD_BUCKET)
    .download(`${sessionId}/${BATCH_COMPLETE_MARKER}`);
  if (error) throw error;
  if (!data) throw invalidPhoneMarker("Missing completion manifest");
  const manifest = await parseMarker(data);
  if (
    manifest.complete !== true ||
    !Number.isFinite(Date.parse(manifest.completedAt)) ||
    !Number.isInteger(manifest.count) ||
    !Array.isArray(manifest.files) ||
    manifest.files.length !== manifest.count ||
    manifest.files.some(
      (file: any) =>
        typeof file.name !== "string" ||
        file.path !== `${sessionId}/${file.name}` ||
        !Number.isInteger(file.order),
    )
  ) {
    throw invalidPhoneMarker("Invalid completion manifest");
  }
  return manifest as CompletionManifest;
}

// The endpoint has bodyParser disabled for multipart. Read only bounded metadata
// JSON here, never consume the upload stream in the general router.
async function readCompletionBody(req: VercelRequest, required = false) {
  if (req.body && typeof req.body === "object") return req.body;
  if (
    !req.headers["content-type"]?.includes("application/json") ||
    typeof req[Symbol.asyncIterator] !== "function"
  )
    return required ? null : {};
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of req) {
    const buffer = Buffer.from(chunk);
    length += buffer.length;
    if (length > 8192) return { invalid: true };
    chunks.push(buffer);
  }
  if (!length) return required ? null : {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString());
  } catch {
    return { invalid: true };
  }
}

async function handleComplete(req: VercelRequest, res: VercelResponse) {
  const sessionId = req.query.sessionId as string;

  if (!sessionId) {
    return res.status(400).json({ error: "Missing sessionId" });
  }

  try {
    const expectedCount = parseExpectedCount(req.query.expectedCount);
    const body = await readCompletionBody(req);
    const requestedOrders = body?.orders;
    if (
      !body ||
      body.invalid ||
      (body.expectedCount != null && body.expectedCount !== expectedCount) ||
      (requestedOrders != null &&
        (!Array.isArray(requestedOrders) ||
          requestedOrders.length !== expectedCount ||
          requestedOrders.some(
            (order: any) => !Number.isInteger(order) || order < 0,
          ) ||
          new Set(requestedOrders).size !== requestedOrders.length))
    ) {
      return res.status(400).json({ error: "Invalid confirmation metadata" });
    }
    let marker: V2SessionMarker | null = null;
    if (req.query.v === "2") {
      if (
        !V2_SESSION_ID.test(sessionId) ||
        expectedCount === null ||
        expectedCount <= 0 ||
        expectedCount > MAX_V2_UPLOAD_COUNT
      ) {
        return res.status(400).json({ error: "Invalid expectedCount" });
      }
      const storedMarker = await readV2Session(sessionId);
      if (storedMarker && !(await authorizeV2Session(req, res, storedMarker)))
        return;
      marker = await expireV2SessionIfNeeded(sessionId, storedMarker);
      if (
        !marker ||
        marker.status === "expired" ||
        marker.status === "cancelled"
      ) {
        return res.status(410).json({
          success: false,
          v: 2,
          status: marker?.status || "expired",
        });
      }
      if (
        isGuest(marker) &&
        (expectedCount > GUEST_PHOTO_LIMIT || marker.expectedCount === null)
      )
        return res.status(400).json({ error: "Invalid expectedCount" });
      if (
        marker.expectedCount !== null &&
        marker.expectedCount !== expectedCount
      ) {
        return res.status(409).json({
          success: false,
          complete: marker.status === "complete",
          v: 2,
          status: marker.status,
          expectedCount: marker.expectedCount,
        });
      }
    }
    const files = await listSessionFiles(sessionId);
    if (
      !marker &&
      files.some((f) => f.name === SESSION_MARKER) &&
      (await guestRequiresV2(sessionId))
    )
      return res.status(400).json({ error: "Use the v2 upload session" });
    const photoFiles = files.filter((file) => !isSessionMarkerFile(file));
    if (marker && expectedCount !== null) {
      if (photoFiles.length > expectedCount) {
        return res.status(409).json({
          success: false,
          complete: false,
          v: 2,
          status: marker.status,
          count: photoFiles.length,
          expectedCount,
        });
      }
    }
    if (expectedCount !== null && photoFiles.length < expectedCount) {
      return res.status(202).json({
        success: false,
        complete: false,
        settling: true,
        count: photoFiles.length,
        expectedCount,
      });
    }

    const manifestFiles = photoFiles
      .map((file) => ({
        name: file.name,
        path: `${sessionId}/${file.name}`,
        order: getStoredFileOrder(file.name),
      }))
      .sort((a, b) => a.order - b.order || a.name.localeCompare(b.name));

    const markerPath = `${sessionId}/${BATCH_COMPLETE_MARKER}`;
    const matches = (manifest: CompletionManifest) =>
      manifest.expectedCount === expectedCount &&
      manifest.count === manifestFiles.length &&
      manifest.files.every(
        (file, index) =>
          file.name === manifestFiles[index]?.name &&
          file.order === manifestFiles[index]?.order,
      ) &&
      (requestedOrders == null ||
        requestedOrders.every(
          (order: number, index: number) =>
            order === manifest.files[index]?.order,
        ));
    if (
      requestedOrders != null &&
      !requestedOrders.every(
        (order: number, index: number) => order === manifestFiles[index]?.order,
      )
    ) {
      return res.status(409).json({
        success: false,
        complete: false,
        error: "Photo orders changed",
      });
    }
    let manifest: CompletionManifest = {
      complete: true,
      completedAt: new Date().toISOString(),
      count: manifestFiles.length,
      expectedCount,
      files: manifestFiles,
    };
    const alreadySaved = files.some(isBatchMarkerFile);
    if (alreadySaved) {
      manifest = await readCompletion(sessionId);
      if (!matches(manifest))
        return res.status(409).json({
          success: false,
          complete: false,
          error: "Confirmation does not match saved photos",
        });
    }
    if (!alreadySaved) {
      if (expectedCount !== null) {
        const expectedMarkerPath = `${sessionId}/${EXPECTED_COUNT_MARKER_PREFIX}${expectedCount}.json`;
        const { error: expectedMarkerError } = await supabase.storage
          .from(UPLOAD_BUCKET)
          .upload(
            expectedMarkerPath,
            Buffer.from(
              JSON.stringify({
                expectedCount,
                updatedAt: new Date().toISOString(),
              }),
            ),
            {
              contentType: "application/json",
              upsert: true,
            },
          );

        if (expectedMarkerError) throw expectedMarkerError;
      }

      const { error: markerError } = await supabase.storage
        .from(UPLOAD_BUCKET)
        .upload(markerPath, Buffer.from(JSON.stringify(manifest)), {
          contentType: "application/json",
          upsert: false,
        });

      if (markerError) {
        if (!classifyPhoneStorageError(markerError).conflict) throw markerError;
        // Concurrent identical requests share the first immutable manifest.
        manifest = await readCompletion(sessionId);
        if (!matches(manifest))
          return res.status(409).json({
            success: false,
            complete: false,
            error: "Confirmation does not match saved photos",
          });
      }
    }

    if (req.query.v === "2") {
      const sessionMarker = await expireV2SessionIfNeeded(
        sessionId,
        await readV2Session(sessionId),
      );
      if (
        !sessionMarker ||
        sessionMarker.status === "cancelled" ||
        sessionMarker.status === "expired"
      ) {
        return res.status(410).json({
          success: false,
          v: 2,
          status: sessionMarker?.status || "expired",
        });
      }
      if (
        sessionMarker.expectedCount !== null &&
        sessionMarker.expectedCount !== expectedCount
      )
        return res.status(409).json({
          success: false,
          complete: false,
          error: "Photo count changed",
        });
      if (sessionMarker.status !== "complete") {
        sessionMarker.status = "complete";
        sessionMarker.expectedCount = expectedCount;
        const completedAt = new Date(manifest.completedAt);
        sessionMarker.lastActivityAt = completedAt.toISOString();
        if (!isGuest(sessionMarker))
          sessionMarker.expiresAt = new Date(
            completedAt.getTime() + V2_COMPLETED_RECOVERY_MS,
          ).toISOString();
        await writeV2Session(sessionId, sessionMarker);
      }
    }

    res.status(200).json({
      success: true,
      ...(req.query.v === "2" ? { v: 2, status: "complete" } : {}),
      complete: true,
      count: manifestFiles.length,
      expectedCount,
      files:
        marker?.client === MOBILE_WEB_CLIENT && req.query.includeUrls === "1"
          ? (
              await createStoredFileResponses(
                sessionId,
                photoFiles,
                V2_SIGNED_URL_TTL_SECONDS,
              )
            ).sort((a, b) => a.order - b.order || a.name.localeCompare(b.name))
          : manifestFiles,
    });
  } catch (error: any) {
    return sendServiceError(res, error, "complete", sessionId);
  }
}

// --- Handler: Cleanup Session (POST JSON) ---
async function handleCleanup(req: VercelRequest, res: VercelResponse) {
  const sessionId = req.query.sessionId as string;

  if (!sessionId) {
    return res.status(400).json({ error: "Missing sessionId" });
  }

  try {
    const isV2 = req.query.v === "2";
    const isMobileRequest =
      getMobileWebClient(req.headers["x-autolister-client"]) ===
      MOBILE_WEB_CLIENT;
    const marker = isV2 ? await readV2Session(sessionId) : null;
    if (marker && !(await authorizeV2Session(req, res, marker))) {
      return;
    }
    if (isMobileRequest && !marker) {
      return res.status(410).json({
        success: false,
        v: 2,
        status: "expired",
      });
    }

    if (isV2 && req.query.reason === "cancelled") {
      if (!marker) {
        return res.status(200).json({ success: true, status: "cancelled" });
      }
      await markV2SessionTerminal(sessionId, marker, "cancelled");
      return res.status(200).json({ success: true, v: 2, status: "cancelled" });
    }

    const files = await listSessionFiles(sessionId);

    if (files && files.length > 0) {
      if (
        !isV2 &&
        files.some((f) => f.name === SESSION_MARKER) &&
        (await guestRequiresV2(sessionId))
      )
        return res.status(400).json({ error: "Use the v2 upload session" });
      if (
        !isGuest(marker) &&
        V2_SESSION_ID.test(sessionId) &&
        req.query.reason !== "cancelled"
      ) {
        const cleanup = retireUploadFiles(sessionId, files).catch(() => {
          console.error("Photo review background cleanup failed");
        });
        try {
          waitUntil(cleanup);
        } catch {
          /* Local request context. */
        }
        return res.status(200).json({ success: true, cleanupPending: true });
      }
      const filesToRemove = files.map((f) => `${sessionId}/${f.name}`);
      const { error: removeError } = await supabase.storage
        .from(UPLOAD_BUCKET)
        .remove(filesToRemove);

      if (removeError) throw removeError;
    }

    res
      .status(200)
      .json({ success: true, message: "Session completed and cleaned up" });
  } catch (error: any) {
    console.error("Cleanup error", classifyPhoneStorageError(error).status);
    res.status(500).json({
      success: false,
      error: "Could not clean up upload session",
    });
  }
}
