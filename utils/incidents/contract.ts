import { createHash } from "node:crypto";

export const LIMITS = Object.freeze({
  batchEvents: 25,
  batchBytes: 48 * 1024,
  traceBytes: 8192,
  breadcrumbs: 30,
  queueAgeMs: 86400000,
});

type Definition = {
  kind: "business" | "checkpoint" | "expected" | "incident" | "report";
  stage?: string;
  severity?: "blocking" | "transient" | "warning";
  running?: boolean;
};

// Classification is explicit. Unknown legacy product events remain business events.
import definitions from "./registry.json";
const registry = definitions as Record<string, Definition>;

// Batch lifecycle checkpoints belong to the parent even when they carry the
// current item's generation ID. Item generation events keep their own scope.
const batchLifecycleEvents = new Set([
  "batch_start",
  "batch_resume",
  "batch_resume_started",
  "batch_item_started",
  "batch_worker_progress",
  "batch_worker_waiting",
  "batch_complete",
  "batch_done",
  "batch_paused",
  "batch_cancelled",
  "batch_failed",
  "batch_resume_failed",
  "batch_recovery_available",
]);

const browserScriptSignatures = new Map([
  [
    "TypeError: undefined is not an object (evaluating 'window.ethereum.selectedAddress = undefined')",
    "BROWSER_INJECTED_WALLET",
  ],
  [
    "TypeError: undefined is not an object (evaluating 'window.__firefox__.reader')",
    "BROWSER_INJECTED_READER",
  ],
  [
    "ReferenceError: Can't find variable: __firefox__",
    "BROWSER_INJECTED_READER",
  ],
]);

export function classifyEvent(name: string): Definition {
  return registry[name] || { kind: "business" };
}

export function isRegisteredBusiness(name: string): boolean {
  return registry[name]?.kind === "business";
}

export function redact(value: unknown, max = 500): string {
  return (
    String(value ?? "")
      .replace(/\b(?:data|blob):[^\s<>"']+/gi, "[url]")
      .replace(/https?:\/\/[^\s<>"']+/gi, "[url]")
      .replace(/\bBearer\s+\S+/gi, "[credential]")
      .replace(
        /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g,
        "[credential]",
      )
      .replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, "[email]")
      .replace(
        /\b(access[_-]?token|refresh[_-]?token|token|secret|password|session[_-]?id|session|authorization|api[_-]?key)["']?\s*[=:]\s*["']?[^\s,;"'}]+/gi,
        "$1=[redacted]",
      )
      // Remove non-printing control bytes from diagnostic text.
      // eslint-disable-next-line no-control-regex
      .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "")
      .slice(0, max)
  );
}

import policy from "./context-policy.json";
const stringKeys = new Set(policy.strings);
const numberKeys = new Set(policy.numbers);
const hostPhotoCountKeys = new Set([
  "loadedPreviewPhotoCount",
  "failedPreviewPhotoCount",
  "pendingPreviewPhotoCount",
  "nativeSrcAttributePhotoCount",
  "nativePhotoRequestCount",
  "nativePhoto2xxCount",
  "nativePhoto4xxCount",
  "nativePhoto5xxCount",
  "nativePhotoOtherStatusCount",
  "nativePhotoUnknownStatusCount",
]);
function imageContext(value: any) {
  const result: Record<string, any> = { sourceUrl: null };
  for (const key of policy.imageStrings)
    if (typeof value?.[key] === "string") result[key] = redact(value[key], 80);
  for (const key of policy.imageNumbers)
    if (Number.isFinite(value?.[key]))
      result[key] = Math.max(0, Math.min(value[key], 1e9));
  for (const key of policy.imageBooleans)
    if (typeof value?.[key] === "boolean") result[key] = value[key];
  return result;
}

export function sanitizeContext(
  input: unknown,
  trace: boolean,
): Record<string, any> {
  const source =
    input && typeof input === "object"
      ? (input as Record<string, unknown>)
      : {};
  const output: Record<string, any> = {};
  // Normalize legacy callers without broadening the persisted allowlist.
  const canonical = {
    ...source,
    errorCode: source.errorCode || source.code,
    statusCode:
      source.statusCode ??
      (typeof source.status === "number" ? source.status : undefined),
  };
  for (const [key, value] of Object.entries(canonical)) {
    if (key === "hostPhotoEvidenceVersion") {
      if (value === 1) output[key] = 1;
      continue;
    }
    if (
      key === "nativePhotoLastStatus" ||
      key === "nativePhotoFirstErrorStatus"
    ) {
      const minimum = key === "nativePhotoLastStatus" ? 100 : 400;
      if (
        value === 0 ||
        (Number.isSafeInteger(value) &&
          Number(value) >= minimum &&
          Number(value) <= 599)
      )
        output[key] = value;
      continue;
    }
    if (hostPhotoCountKeys.has(key)) {
      const limit = key.startsWith("nativePhoto") ? 50 : 100;
      if (
        Number.isSafeInteger(value) &&
        Number(value) >= 0 &&
        Number(value) <= limit
      )
        output[key] = value;
      continue;
    }
    if (key === "workspaceItemId") {
      if (
        typeof value === "string" &&
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
          value,
        )
      )
        output[key] = value;
      continue;
    }
    if (key === "queueLastFailure") {
      if (
        typeof value === "string" &&
        [
          "network",
          "credentials",
          "server",
          "capacity",
          "unacknowledged",
        ].includes(value)
      )
        output[key] = value;
      continue;
    }
    if (
      [
        "queueAgeMs",
        "queueSendAttempts",
        "queueLastStatus",
        "queueLastAttemptAgeMs",
      ].includes(key)
    ) {
      const limit =
        key === "queueLastStatus"
          ? 599
          : key === "queueSendAttempts"
            ? 10000
            : LIMITS.queueAgeMs;
      if (
        Number.isSafeInteger(value) &&
        Number(value) >= 0 &&
        Number(value) <= limit
      )
        output[key] = value;
      continue;
    }
    if (key === "queueDroppedEventTypes") {
      try {
        if (typeof value !== "string" || value.length > 500) continue;
        const counts = JSON.parse(value);
        if (!counts || Array.isArray(counts) || typeof counts !== "object")
          continue;
        const entries = Object.entries(counts);
        if (
          entries.length > 5 ||
          entries.filter(([name]) => name !== "other").length > 4
        )
          continue;
        if (
          entries.every(
            ([name, count]) =>
              (name === "other" ||
                Object.prototype.hasOwnProperty.call(registry, name)) &&
              Number.isSafeInteger(count) &&
              Number(count) > 0 &&
              Number(count) <= 1e12,
          )
        )
          output[key] = JSON.stringify(counts);
      } catch {
        /* Malformed transport health is fail-open for ingestion. */
      }
      continue;
    }
    if (stringKeys.has(key) && typeof value === "string")
      output[key] = redact(
        value,
        key === "message" || key === "error" ? 500 : 120,
      );
    if (
      numberKeys.has(key) &&
      typeof value === "number" &&
      Number.isFinite(value)
    )
      output[key] = Math.max(-1e12, Math.min(value, 1e12));
    if (policy.booleans.includes(key) && typeof value === "boolean")
      output[key] = value;
  }
  if (Array.isArray(source.imageSources))
    output.imageSources = source.imageSources.slice(0, 3).map(imageContext);
  if (trace && typeof source.stack === "string")
    output.stack = redact(source.stack, 2000);
  const provenance = source.exceptionProvenance as any;
  if (
    trace &&
    provenance?.version === 1 &&
    ["error", "unhandledrejection"].includes(provenance.capture)
  ) {
    const location = (value: any) => {
      if (!policy.exceptionSources.includes(value?.source)) return;
      const result: Record<string, string | number> = { source: value.source };
      for (const key of ["line", "column"])
        if (Number.isInteger(value[key]) && value[key] > 0 && value[key] <= 1e7)
          result[key] = value[key];
      return result;
    };
    output.exceptionProvenance = {
      version: 1,
      capture: provenance.capture,
      ...(provenance.pageRuntime === 1 ? { pageRuntime: 1 } : {}),
      ...(location(provenance.location)
        ? { location: location(provenance.location) }
        : {}),
      frames: Array.isArray(provenance.frames)
        ? provenance.frames.slice(0, 3).map(location).filter(Boolean)
        : [],
    };
  }
  if (trace && Array.isArray(source.breadcrumbs)) {
    output.breadcrumbs = source.breadcrumbs
      .slice(-LIMITS.breadcrumbs)
      .map((crumb) => sanitizeContext(crumb, false));
    while (
      Buffer.byteLength(JSON.stringify(output)) > LIMITS.traceBytes &&
      output.breadcrumbs.length
    )
      output.breadcrumbs.shift();
  }
  // Context itself has a fixed allowlist and per-field bounds; shed optional fields
  // even when a caller fills every allowed key with multi-byte characters.
  while (Buffer.byteLength(JSON.stringify(output)) > LIMITS.traceBytes) {
    const key = Object.keys(output)
      .reverse()
      .find(
        (name) => !["errorCode", "stage", "generationAttemptId"].includes(name),
      );
    if (!key) break;
    delete output[key];
  }
  return output;
}

export type IncidentEvent = {
  phoneKey?: string;
  id: string;
  event: string;
  occurredAt: string;
  source: string;
  release: string;
  market: string;
  definition: Definition;
  context: Record<string, any>;
  operationId: string | null;
  fingerprint: string;
};

export function normalizeIncidentEvent(
  input: any,
  now = Date.now(),
): { value?: IncidentEvent; error?: string } {
  if (
    !input ||
    !/^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i.test(
      input.id || "",
    )
  )
    return { error: "invalid_id" };
  const time = Date.parse(input.occurredAt);
  if (!Number.isFinite(time) || time > now + 300000)
    return { error: "invalid_time" };
  if (time < now - LIMITS.queueAgeMs) return { error: "expired" };
  if (
    typeof input.event !== "string" ||
    !/^[a-z0-9_:-]{1,80}$/.test(input.event)
  )
    return { error: "invalid_event" };
  let definition = classifyEvent(input.event);
  if (
    (input.event === "generate_error" &&
      [401, 402].includes(
        Number(input.context?.statusCode ?? input.context?.status),
      )) ||
    (["phone_upload_transfer_error", "phone_upload_file_error"].includes(
      input.event,
    ) &&
      Number(input.context?.statusCode || input.context?.status) === 410)
  ) {
    definition = {
      kind: "expected",
      stage: "authentication_or_session_required",
      running: false,
    };
  }
  if (
    input.event === "batch_paused" &&
    ["service_worker_restarted", "user_cancelled", "cancelled"].includes(
      input.context?.reason,
    )
  ) {
    definition = { kind: "expected", stage: "interrupted", running: false };
  }
  if (
    ["batch_resume_failed", "batch_paused"].includes(input.event) &&
    input.context?.reason === "recovery_files_expired"
  ) {
    definition = { kind: "expected", stage: "expired", running: false };
  }
  const context = sanitizeContext(
    input.context,
    definition.kind === "incident" || definition.kind === "report",
  );
  let eventName = input.event;
  const browserScriptCode = browserScriptSignatures.get(context.message);
  // iOS browser injections can wear the page URL. Only these exact known
  // signatures with a lone global frame are external. Keep ambiguous errors
  // blocking, and retain browser warnings in separate groups without email.
  if (
    input.event === "own_context_exception" &&
    input.source === "phone_upload_page" &&
    !context.errorCode &&
    context.stack?.trim() === "global code@[url]" &&
    browserScriptCode &&
    ["TypeError", "ReferenceError"].includes(context.errorName) &&
    context.message.startsWith(`${context.errorName}: `)
  ) {
    eventName = "browser_script_exception";
    definition = classifyEvent(eventName);
    context.errorCode = browserScriptCode;
  }
  const release = redact(
    input.extensionVersion || input.release || "unknown",
    80,
  );
  const market = /^[a-z]{2}(?:-[a-z]{2})?$/i.test(
    input.market || context.market || "",
  )
    ? String(input.market || context.market).toLowerCase()
    : "unknown";
  const operationId =
    context.batchId && batchLifecycleEvents.has(input.event)
      ? context.batchId
      : context.generationAttemptId ||
        context.operationId ||
        context.batchId ||
        null;
  const code = String(context.errorCode || input.event)
    .toLowerCase()
    .replace(/\d+/g, "#")
    .slice(0, 120);
  const stage =
    definition.stage ||
    context.stage ||
    context.lastConfirmedStage ||
    "unknown";
  const fingerprint = createHash("sha256")
    .update(
      [
        code,
        stage,
        release,
        market,
        definition.kind === "report" ? input.id : "",
      ].join("|"),
    )
    .digest("hex");
  return {
    value: {
      id: input.id,
      event: eventName,
      occurredAt: new Date(time).toISOString(),
      source: redact(input.source || "unknown", 80),
      release,
      market,
      definition,
      context,
      operationId,
      fingerprint,
    },
  };
}
