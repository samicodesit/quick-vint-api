import { createHash } from "node:crypto";

export type OpenAIImageDetail = "low" | "high" | "auto";

export type OpenAIModelPricing = {
  inputPerMillion: number;
  cachedInputPerMillion: number;
  outputPerMillion: number;
  cacheWritePerMillion?: number;
};

export const DEFAULT_OPENAI_MODEL = "gpt-5.4";
export const DEFAULT_OPENAI_IMAGE_DETAIL: OpenAIImageDetail = "low";

export function selectDraftModel(
  userId: string,
  email?: string,
  configuredPercentage = process.env.OPENAI_DRAFT_PILOT_PERCENT ?? "50",
) {
  const rawPercentage = Number(configuredPercentage);
  const percentage = Number.isFinite(rawPercentage)
    ? Math.max(0, Math.min(100, rawPercentage))
    : 0;
  const internalTest =
    email?.toLowerCase() === "samicodesit+ai-style-test@gmail.com";
  const bucket = userId
    ? createHash("sha256")
        // Retain account assignment while measuring standard service separately.
        .update(`draft-sol-fast-v1:${userId}`)
        .digest()
        .readUInt32BE(0) % 10000
    : 10000;
  const pilot = !internalTest && bucket < percentage * 100;
  const terra =
    Boolean(userId) &&
    !internalTest &&
    process.env.OPENAI_DRAFT_ROUTING !== "legacy";
  if (terra) {
    return {
      arm: "terra",
      percentage: 100,
      model: "gpt-6.1-terra",
      imageDetail: "high" as const,
      experiment: "draft-terra-v1",
      longOpenerEligible: pilot,
    };
  }
  return {
    longOpenerEligible: pilot,
    arm: pilot ? "pilot" : "control",
    percentage,
    model: internalTest
      ? "gpt-5.4-mini"
      : pilot
        ? "gpt-6.1-sol"
        : DEFAULT_OPENAI_MODEL,
    imageDetail: pilot ? ("high" as const) : DEFAULT_OPENAI_IMAGE_DETAIL,
    experiment: "draft-sol-standard-v2",
  };
}

/** Stable within the existing Sol cohort, with an independent seller split. */
export function longOpenerTrialArm(
  userId: string,
): "control" | "optional_opener" {
  const byte = createHash("sha256")
    .update(`web-long-opener-v1:${userId}`)
    .digest()[0];
  return byte < 128 ? "optional_opener" : "control";
}

export const OPENAI_MODEL_PRICING_USD_PER_MILLION: Record<
  string,
  OpenAIModelPricing
> = {
  "gpt-6.1-terra": {
    inputPerMillion: 1,
    cachedInputPerMillion: 0.05,
    cacheWritePerMillion: 1.25,
    outputPerMillion: 5,
  },
  "gpt-6.1-sol": {
    inputPerMillion: 2,
    cachedInputPerMillion: 0.1,
    cacheWritePerMillion: 2.5,
    outputPerMillion: 10,
  },
  "gpt-4o": {
    inputPerMillion: 2.5,
    cachedInputPerMillion: 1.25,
    outputPerMillion: 10,
  },
  "gpt-5.4-mini": {
    inputPerMillion: 0.75,
    cachedInputPerMillion: 0.075,
    outputPerMillion: 4.5,
  },
  "gpt-5.4": {
    inputPerMillion: 2.5,
    cachedInputPerMillion: 0.25,
    outputPerMillion: 15,
  },
  "gpt-5.6-luna": {
    inputPerMillion: 1,
    cachedInputPerMillion: 0.1,
    outputPerMillion: 6,
  },
  "gpt-5.6-terra": {
    inputPerMillion: 2.5,
    cachedInputPerMillion: 0.25,
    outputPerMillion: 15,
  },
  "gpt-5.6-sol": {
    inputPerMillion: 5,
    cachedInputPerMillion: 0.5,
    outputPerMillion: 30,
  },
};

export function getOpenAIChatTokenLimitParam(
  model: string,
  maxOutputTokens: number,
) {
  const safeMaxOutputTokens = Math.max(1, Math.floor(maxOutputTokens));
  if (/^gpt-5(?:[.-]|$)/.test(model)) {
    return { max_completion_tokens: safeMaxOutputTokens };
  }

  return { max_tokens: safeMaxOutputTokens };
}

export function getOpenAIChatTemperatureParam(
  model: string,
  temperature: number,
) {
  if (/^gpt-5\.6(?:[.-]|$)/.test(model)) return {};
  return { temperature };
}

export function estimateOpenAICostUsd({
  model,
  promptTokens = 0,
  completionTokens = 0,
  cachedTokens = 0,
  cacheWriteTokens = 0,
  serviceTier,
  totalTokens,
}: {
  model?: string | null;
  promptTokens?: number | null;
  completionTokens?: number | null;
  cachedTokens?: number | null;
  cacheWriteTokens?: number | null;
  serviceTier?: string | null;
  totalTokens?: number | null;
}) {
  const normalizedModel =
    String(model || "")
      .split("->")
      .pop()
      ?.trim() || "";
  const pricing = OPENAI_MODEL_PRICING_USD_PER_MILLION[normalizedModel];

  if (!pricing) {
    return null;
  }
  // Tiered models require the returned service tier to price Fast correctly,
  // including after old request metadata has been compacted.
  if (
    ["gpt-6.1-sol", "gpt-6.1-terra"].includes(normalizedModel) &&
    !["fast", "priority", "default"].includes(serviceTier || "")
  )
    return null;
  const multiplier = ["fast", "priority"].includes(serviceTier || "") ? 2 : 1;

  const safePromptTokens = Math.max(0, Number(promptTokens || 0));
  const safeCompletionTokens = Math.max(0, Number(completionTokens || 0));
  const safeCachedTokens = Math.min(
    safePromptTokens,
    Math.max(0, Number(cachedTokens || 0)),
  );
  const safeCacheWriteTokens = Math.min(
    safePromptTokens - safeCachedTokens,
    Math.max(0, Number(cacheWriteTokens || 0)),
  );
  const uncachedInputTokens = Math.max(
    0,
    safePromptTokens - safeCachedTokens - safeCacheWriteTokens,
  );

  if (!safePromptTokens && !safeCompletionTokens && totalTokens) {
    return (
      (Number(totalTokens) * pricing.inputPerMillion * multiplier) / 1_000_000
    );
  }

  return (
    ((uncachedInputTokens * pricing.inputPerMillion +
      safeCachedTokens * pricing.cachedInputPerMillion +
      safeCacheWriteTokens *
        (pricing.cacheWritePerMillion ?? pricing.inputPerMillion) +
      safeCompletionTokens * pricing.outputPerMillion) *
      multiplier) /
    1_000_000
  );
}

export function getBillableOpenAIModel(model?: string | null) {
  return (
    String(model || "")
      .split("->")
      .pop()
      ?.trim() || ""
  );
}
