import { uiError, uiText } from "./ui";
import {
  prepareMobileImage,
  revokeMobilePreview,
  type PreparedMobileImage,
} from "./imagePreparation.js";
import { refreshBrowserSession } from "./auth.js";

const API_UPLOAD = "/api/phone-upload";
const MAX_WORKERS = 3;
const MAX_UPLOAD_ATTEMPTS = 3;

export interface MobileUploadSession {
  sessionId: string;
  uploaderId: string;
  accessToken: string;
  userId?: string;
}

export interface UploadedMobilePhoto {
  order: number;
  name: string;
  url: string;
  file?: File;
  previewUrl?: string;
  sourceType?: string;
}

export type UploadCleanupPhase = "cancelled" | "post-generation";

export interface MobileUploadProgress {
  completed: number;
  total: number;
}

type UploadRequestStage =
  | "open"
  | "prepare"
  | "send"
  | "complete"
  | "list"
  | "cleanup";

interface UploadDiagnostics {
  stage: `photo_upload_${UploadRequestStage}`;
  errorName?: string;
}

export class MobileUploadError extends Error {
  readonly code: string;
  readonly status: number;
  readonly retryable: boolean;

  constructor(
    code: string,
    message: string,
    status = 0,
    retryable = false,
    readonly diagnostics?: UploadDiagnostics,
  ) {
    super(message);
    this.name = "MobileUploadError";
    this.code = code;
    this.status = status;
    this.retryable = retryable;
  }
}

function createUuid(): string {
  const randomUuid = globalThis.crypto?.randomUUID;
  if (randomUuid) return randomUuid.call(globalThis.crypto);

  const bytes = new Uint8Array(16);
  const getRandomValues = globalThis.crypto?.getRandomValues;
  if (getRandomValues) {
    getRandomValues.call(globalThis.crypto, bytes);
  } else {
    for (let index = 0; index < bytes.length; index += 1)
      bytes[index] = Math.floor(Math.random() * 256);
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0"));
  return `${hex.slice(0, 4).join("")}-${hex.slice(4, 6).join("")}-${hex.slice(6, 8).join("")}-${hex.slice(8, 10).join("")}-${hex.slice(10, 16).join("")}`;
}

export function createMobileUploadSession(
  accessToken: string,
): MobileUploadSession {
  if (!accessToken.trim())
    throw new MobileUploadError(
      "missing_token",
      uiText("Sign in again to upload photos."),
    );
  return {
    sessionId: createUuid(),
    uploaderId: createUuid(),
    accessToken,
  };
}

function abortError(): MobileUploadError {
  return new MobileUploadError(
    "aborted",
    uiText("Photo upload was cancelled."),
  );
}

function ensureNotAborted(signal: AbortSignal): void {
  if (signal.aborted) throw abortError();
}

function isRetryableStatus(status: number): boolean {
  return status === 408 || status === 425 || status === 429 || status >= 500;
}

async function readBody(response: Response): Promise<Record<string, unknown>> {
  try {
    const body = await response.json();
    return body && typeof body === "object"
      ? (body as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function browserFetchError(error: unknown): string {
  if (!(error instanceof Error)) return "other";
  switch (error.name) {
    case "TypeError":
      if (error.message === "Load failed") return "load_failed";
      if (error.message === "Failed to fetch") return "failed_to_fetch";
      return "type_error";
    case "NotReadableError":
      return "not_readable_error";
    case "AbortError":
      return "abort_error";
    case "TimeoutError":
      return "timeout_error";
    case "SecurityError":
      return "security_error";
    case "NetworkError":
      return "network_error";
    default:
      return "other";
  }
}

async function request(
  session: MobileUploadSession,
  stage: UploadRequestStage,
  url: string,
  init: RequestInit,
  signal: AbortSignal,
  retryOn401 = true,
  rejectStatuses: readonly number[] = [],
): Promise<Record<string, unknown>> {
  ensureNotAborted(signal);
  const headers = new Headers(init.headers);
  headers.set("Authorization", `Bearer ${session.accessToken}`);
  headers.set("X-Autolister-Client", "mobile_web");
  let response: Response;
  try {
    response = await fetch(url, { ...init, headers, signal });
  } catch (error) {
    if (signal.aborted) throw abortError();
    throw new MobileUploadError(
      "network_error",
      uiText("We could not upload this photo."),
      0,
      true,
      { stage: `photo_upload_${stage}`, errorName: browserFetchError(error) },
    );
  }
  const body = await readBody(response);
  if (!response.ok || rejectStatuses.includes(response.status)) {
    if (response.status === 401) {
      const diagnostics: UploadDiagnostics = { stage: `photo_upload_${stage}` };
      if (!retryOn401)
        throw new MobileUploadError(
          "api_unauthorized_after_refresh",
          uiText("The request could not be completed."),
          401,
          true,
          diagnostics,
        );
      ensureNotAborted(signal);
      const refreshed = await refreshBrowserSession().catch(() => {
        ensureNotAborted(signal);
        throw new MobileUploadError(
          "network_error",
          uiText(
            "We could not reach AutoLister. Check your connection and try again.",
          ),
          0,
          true,
          diagnostics,
        );
      });
      ensureNotAborted(signal);
      if (!refreshed?.access_token)
        throw new MobileUploadError(
          "session_required",
          uiText("Please sign in again to continue."),
          401,
          false,
          diagnostics,
        );
      if (session.userId && refreshed.user.id !== session.userId)
        throw new MobileUploadError(
          "account_changed",
          uiText("Sign in to the same account to continue this item."),
          401,
        );
      session.accessToken = refreshed.access_token;
      return request(session, stage, url, init, signal, false, rejectStatuses);
    }
    const code =
      typeof body.code === "string" ? body.code : `http_${response.status}`;
    const message =
      typeof body.error === "string"
        ? uiError(body.error)
        : uiText("Photo upload failed.");
    throw new MobileUploadError(
      code,
      message,
      response.status,
      isRetryableStatus(response.status),
      { stage: `photo_upload_${stage}` },
    );
  }
  return body;
}

/** Sends already prepared local JPEGs without decoding or recompressing them. */
export async function uploadPreparedPhotos(
  session: MobileUploadSession,
  files: readonly (File | Promise<File>)[],
  signal: AbortSignal,
): Promise<string[]> {
  if (!files.length)
    throw new MobileUploadError(
      "no_photos",
      uiText("Choose at least one photo."),
    );
  try {
    const opened = await request(
      session,
      "open",
      `${API_UPLOAD}?action=open&v=2&mode=single&prepare=1&sessionId=${encodeURIComponent(session.sessionId)}&uploaderId=${encodeURIComponent(session.uploaderId)}&expectedCount=${files.length}`,
      { method: "POST" },
      signal,
    );
    // Older servers open the session without preparing it.
    if (opened.status !== "uploading")
      await prepareUpload(session, files.length, signal);
    let next = 0;
    let failure: unknown;
    await Promise.all(
      Array.from({ length: Math.min(MAX_WORKERS, files.length) }, async () => {
        while (failure === undefined && next < files.length) {
          const order = next++;
          try {
            await uploadOne(
              session,
              {
                file: new File([await files[order]], `photo-${order}.jpg`, {
                  type: "image/jpeg",
                }),
                previewUrl: "",
                sourceType: "image/jpeg",
                recoveredOrientation: true,
              },
              order,
              files.length,
              signal,
            );
          } catch (error) {
            failure = error;
          }
        }
      }),
    );
    if (failure !== undefined) throw failure;
    const complete = await completeUpload(session, files.length, signal, true);
    const signed =
      Array.isArray(complete?.files) &&
      complete.files.length === files.length &&
      complete.files.every((file) => typeof file?.url === "string")
        ? complete
        : undefined;
    return (
      await fetchSignedPhotos(session, files.length, [], signal, signed)
    ).map((photo) => photo.url);
  } catch (error) {
    await cleanupUploadSession(session, "cancelled").catch(() => undefined);
    throw error;
  }
}

async function requestWithRetry(
  session: MobileUploadSession,
  url: string,
  init: RequestInit,
  signal: AbortSignal,
): Promise<Record<string, unknown>> {
  let lastError: unknown;
  for (let attempt = 0; attempt < MAX_UPLOAD_ATTEMPTS; attempt += 1) {
    try {
      return await request(session, "send", url, init, signal);
    } catch (error) {
      lastError = error;
      if (
        !(error instanceof MobileUploadError) ||
        !error.retryable ||
        error.status === 401 ||
        attempt === MAX_UPLOAD_ATTEMPTS - 1
      ) {
        throw error;
      }
      ensureNotAborted(signal);
      // Transport failures can span a brief network handoff. Give the same
      // upload slot time to recover before discarding the prepared session.
      const delay = (error.status === 0 ? 500 : 100) * 2 ** attempt;
      await new Promise<void>((resolve, reject) => {
        const onAbort = () => {
          clearTimeout(timeout);
          reject(abortError());
        };
        const timeout = setTimeout(() => {
          signal.removeEventListener("abort", onAbort);
          resolve();
        }, delay);
        signal.addEventListener("abort", onAbort, { once: true });
      });
    }
  }
  throw lastError;
}

export async function openSingleUpload(
  session: MobileUploadSession,
  signal: AbortSignal,
): Promise<void> {
  await request(
    session,
    "open",
    `${API_UPLOAD}?action=open&v=2&mode=single&sessionId=${encodeURIComponent(session.sessionId)}`,
    { method: "POST" },
    signal,
  );
}

export async function prepareUpload(
  session: MobileUploadSession,
  expectedCount: number,
  signal: AbortSignal,
): Promise<void> {
  await request(
    session,
    "prepare",
    `${API_UPLOAD}?action=prepare&sessionId=${encodeURIComponent(session.sessionId)}&expectedCount=${expectedCount}&v=2&uploaderId=${encodeURIComponent(session.uploaderId)}`,
    { method: "POST" },
    signal,
  );
}

async function uploadOne(
  session: MobileUploadSession,
  prepared: PreparedMobileImage,
  order: number,
  expectedCount: number,
  signal: AbortSignal,
): Promise<void> {
  const form = new FormData();
  form.append("uploadOrder", String(order));
  form.append("file", prepared.file, prepared.file.name);
  await requestWithRetry(
    session,
    `${API_UPLOAD}?v=2&sessionId=${encodeURIComponent(session.sessionId)}&expectedCount=${expectedCount}`,
    { method: "POST", body: form },
    signal,
  );
}

async function completeUpload(
  session: MobileUploadSession,
  expectedCount: number,
  signal: AbortSignal,
  includeUrls = false,
) {
  const orders = Array.from({ length: expectedCount }, (_, order) => order);
  for (let attempt = 0; attempt < 8; attempt += 1) {
    try {
      const body = await request(
        session,
        "complete",
        `${API_UPLOAD}?action=complete${includeUrls ? "&includeUrls=1" : ""}&sessionId=${encodeURIComponent(session.sessionId)}&expectedCount=${expectedCount}&v=2`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ orders }),
        },
        signal,
        true,
        [202],
      );
      return body;
    } catch (error) {
      if (
        !(error instanceof MobileUploadError) ||
        ![202, 409].includes(error.status) ||
        attempt === 7
      )
        throw error;
      await new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(resolve, 250);
        signal.addEventListener(
          "abort",
          () => {
            clearTimeout(timeout);
            reject(abortError());
          },
          { once: true },
        );
      });
    }
  }
}

async function fetchSignedPhotos(
  session: MobileUploadSession,
  expectedCount: number,
  prepared: (PreparedMobileImage | undefined)[],
  signal: AbortSignal,
  combined?: Record<string, unknown>,
): Promise<UploadedMobilePhoto[]> {
  const body =
    combined ??
    (await request(
      session,
      "list",
      `${API_UPLOAD}?v=2&includeUrls=1&sessionId=${encodeURIComponent(session.sessionId)}`,
      { method: "GET" },
      signal,
    ));
  const files = Array.isArray(body.files) ? body.files : [];
  const byOrder = new Map<number, UploadedMobilePhoto>();
  for (const item of files) {
    if (!item || typeof item !== "object") continue;
    const record = item as Record<string, unknown>;
    const order = Number(record.order);
    const url = typeof record.url === "string" ? record.url : "";
    if (!Number.isInteger(order) || !url) continue;
    byOrder.set(order, {
      order,
      name:
        typeof record.name === "string" ? record.name : `photo-${order}.jpg`,
      url,
      file: prepared[order]?.file,
      previewUrl: prepared[order]?.previewUrl,
      sourceType: prepared[order]?.sourceType,
    });
  }
  const ordered = Array.from({ length: expectedCount }, (_, order) =>
    byOrder.get(order),
  );
  if (ordered.some((item) => !item)) {
    throw new MobileUploadError(
      "missing_signed_url",
      uiText("The uploaded photos could not be prepared for generation."),
    );
  }
  return ordered as UploadedMobilePhoto[];
}

/** Uploads every selected file in its original order, with a maximum of three active uploads. */
export async function uploadSelectedPhotos(
  session: MobileUploadSession,
  selectedFiles: File[],
  signal: AbortSignal,
  onProgress?: (progress: MobileUploadProgress) => void,
): Promise<UploadedMobilePhoto[]> {
  if (selectedFiles.length === 0)
    throw new MobileUploadError(
      "no_photos",
      uiText("Choose at least one photo."),
    );
  ensureNotAborted(signal);
  let openAttempted = false;
  let completed = false;
  const prepared: (PreparedMobileImage | undefined)[] = new Array(
    selectedFiles.length,
  );
  try {
    openAttempted = true;
    await openSingleUpload(session, signal);
    await prepareUpload(session, selectedFiles.length, signal);

    let nextOrder = 0;
    let completedCount = 0;
    let failure: unknown;
    const worker = async () => {
      while (failure === undefined) {
        ensureNotAborted(signal);
        const order = nextOrder;
        nextOrder += 1;
        if (order >= selectedFiles.length) return;
        try {
          const item = await prepareMobileImage(selectedFiles[order]);
          prepared[order] = item;
          await uploadOne(session, item, order, selectedFiles.length, signal);
          completedCount += 1;
          onProgress?.({
            completed: completedCount,
            total: selectedFiles.length,
          });
        } catch (error) {
          failure = error;
        }
      }
    };
    await Promise.all(
      Array.from({ length: Math.min(MAX_WORKERS, selectedFiles.length) }, () =>
        worker(),
      ),
    );
    if (failure !== undefined) throw failure;
    ensureNotAborted(signal);
    await completeUpload(session, selectedFiles.length, signal);
    const result = await fetchSignedPhotos(
      session,
      selectedFiles.length,
      prepared,
      signal,
    );
    completed = true;
    return result;
  } catch (error) {
    if (
      signal.aborted ||
      (error instanceof MobileUploadError && error.code === "aborted")
    ) {
      error = abortError();
    }
    if (openAttempted)
      await cleanupUploadSession(session, "cancelled").catch(() => undefined);
    throw error;
  } finally {
    if (!completed) {
      for (const item of prepared) revokeMobilePreview(item?.previewUrl);
    }
  }
}

export async function cleanupUploadSession(
  session: MobileUploadSession,
  phase: UploadCleanupPhase,
): Promise<void> {
  const cancellation = phase === "cancelled" ? "&reason=cancelled" : "";
  await request(
    session,
    "cleanup",
    `${API_UPLOAD}?action=cleanup&v=2${cancellation}&sessionId=${encodeURIComponent(session.sessionId)}`,
    {
      method: "POST",
      body: "{}",
      headers: { "Content-Type": "application/json" },
    },
    new AbortController().signal,
  );
}
