import { listingImageInput } from "./listingImageInput";
import {
  NativeSafetyError,
  reviewNativeModel,
  reviewNativeSources,
} from "./nativeSafety";
import {
  photoPrompt,
  sourceFingerprint,
  photoCorrection,
  photoCorrectionPrompt,
  photoReferenceIndices,
  photoEditReferenceIndices,
  photoView,
  inferredRear,
  rearPosePrompt,
  photoCost,
  photoPlanValidationReason,
  LISTING_PHOTO_CHECK_MODEL,
  LISTING_IMAGE_MODEL,
  LISTING_PHOTO_CLASSIFY_MODEL,
  REAR_PHOTO_CHECK_MODEL,
  type PhotoPlan,
  type PhotoSlot,
} from "./listingPhotoGeneration";
import { IMAGE_MODEL } from "./userModelGeneration";
const retryableCheckFailure = (code: string) =>
  /^(?:photo_provider_timeout|photo_provider_429|photo_provider_5\d{2})$/.test(
    code,
  );
// Only retry a known rejection or a saved image whose check failed transiently.
// A lost provider response cannot safely authorize another image generation.
export function recoverablePhotoFailure(job: PhotoJob) {
  const slots = ["primary", "secondary"] as const;
  const failed = slots.filter(
    (slot) =>
      (slot === "primary" || job.payload.includeBack !== false) &&
      job.payload[slot]?.state !== "ready",
  );
  return (
    job.state === "failed" &&
    job.retry_count === 0 &&
    job.payload.plan?.eligible === true &&
    failed.length > 0 &&
    failed.every((slot) => {
      const result = job.payload[slot];
      return (
        result?.state === "failed" &&
        (result.errorCode === "photo_quality_failed" ||
          (retryableCheckFailure(result.errorCode) &&
            result.candidateKey === `${job.user_id}/${job.id}/0/${slot}.jpg`))
      );
    })
  );
}
export function photoFailureCode(error: unknown): string {
  if (error instanceof NativeSafetyError) return error.code;
  if (error instanceof Error && error.name === "TimeoutError")
    return "photo_provider_timeout";
  const message = error instanceof Error ? error.message : "";
  return /^(?:rear_model_failed|photo_provider_[45]\d{2}|photo_(?:quality_failed|cancelled|source_unavailable|source_too_large|source_snapshot_failed)|invalid_photo_(?:source|image|plan|check)|incomplete_photo_check|photo_provider_unavailable)$/.test(
    message,
  )
    ? message
    : "photo_operation_failed";
}
export interface PhotoJob {
  id: string;
  fingerprint?: string;
  user_id: string;
  model_id: string;
  kind: "listing" | "rear";
  state: string;
  lease_token: string;
  retry_count: number;
  payload: any;
  source_expires_at: string;
  expires_at: string;
  error_code?: string;
}
export interface PhotoWorkerDependencies {
  mutate(user: string, action: string, input: any): Promise<any>;
  sources(job: PhotoJob): Promise<string[]>;
  front(job: PhotoJob): Promise<string>;
  rear(user: string, cachedOnly?: boolean): Promise<string | null>;
  classify(images: string[]): Promise<any>;
  edit(
    user: string,
    images: string[],
    prompt: string,
    rear?: boolean,
  ): Promise<any>;
  check(
    pose: string,
    bytes: Buffer,
    plan: PhotoPlan,
    slot: PhotoSlot,
    rear?: boolean,
    originals?: string[],
    native?: boolean,
  ): Promise<any>;
  upload(key: string, bytes: Buffer): Promise<void>;
  download(key: string): Promise<Buffer>;
}
export async function runPhotoJob(
  user: string,
  id: string,
  deps: PhotoWorkerDependencies,
  fromNative = false,
) {
  const job: PhotoJob | null = await deps.mutate(user, "claim", { id });
  if (!job) return;
  const jobKind = job.kind;
  const protectedJob = job.fingerprint?.startsWith("native-v1:");
  const native = fromNative || protectedJob;
  const approval = native ? { nativeSafety: true } : {};
  const readSources = async () => {
    const photos = await deps.sources(job);
    if (protectedJob) {
      // Confirm the immutable snapshot still matches the reviewed source set.
      if (job.fingerprint?.split(":")[1] !== sourceFingerprint(photos))
        throw new NativeSafetyError("unsafe_photo");
    } else if (native) await reviewNativeSources(photos);
    return photos;
  };
  const input = { id, lease: job.lease_token };
  const save = (payload: any, state?: string, errorCode?: string) =>
    deps.mutate(user, "save", {
      ...input,
      payload,
      ...(state ? { state } : {}),
      ...(errorCode ? { errorCode } : {}),
    });
  async function stage(
    name: string,
    kind: "image" | "check",
    work: () => Promise<any>,
    objectKey?: string,
  ) {
    // The durable intent is written BEFORE the provider call. An unknown result is not replayed.
    const attempt = await deps.mutate(user, "stage", {
      ...input,
      stage: name,
      objectKey,
    });
    if (!attempt) throw new Error("photo_cancelled");
    let result;
    try {
      result = await work();
    } catch (error) {
      const planValidationReason = photoPlanValidationReason(error);
      await deps.mutate(user, "metrics", {
        ...input,
        attemptId: attempt.id,
        // Keep cost unknown. The provider may have completed a timed-out call.
        cost: null,
        status: "failed",
        metrics: {
          errorCode: photoFailureCode(error),
          ...(planValidationReason ? { planValidationReason } : {}),
        },
      });
      throw error;
    }
    const model =
      kind === "image"
        ? jobKind === "rear"
          ? IMAGE_MODEL
          : LISTING_IMAGE_MODEL
        : name === "classify"
          ? LISTING_PHOTO_CLASSIFY_MODEL
          : jobKind === "rear"
            ? REAR_PHOTO_CHECK_MODEL
            : LISTING_PHOTO_CHECK_MODEL;
    await deps.mutate(user, "metrics", {
      ...input,
      attemptId: attempt.id,
      cost: photoCost(kind, result.usage, model, result.serviceTier),
      metrics: {
        model,
        usage: result.usage,
        serviceTier: result.serviceTier || null,
        durationMs: result.durationMs,
        quality: result.quality,
      },
      status: "complete",
    });
    return result;
  }
  try {
    if (job.kind === "rear") {
      const front = await deps.front(job);
      if (native) await reviewNativeModel(front);
      const key = `${user}/${id}/${job.retry_count}/rear.jpg`;
      const generated = await stage(
        "rear",
        "image",
        () => deps.edit(user, [front], rearPosePrompt, true),
        key,
      );
      if (native)
        await reviewNativeModel(
          "data:image/jpeg;base64," + generated.bytes.toString("base64"),
        );
      const [checked, uploaded] = await Promise.allSettled([
        stage("rear_check", "check", () =>
          deps.check(
            front,
            generated.bytes,
            {
              eligible: true,
              category: "full_body",
              frontIndex: 0,
              backIndex: -1,
              detailIndex: -1,
            },
            "secondary",
            true,
          ),
        ),
        deps.upload(key, generated.bytes),
      ]);
      if (uploaded.status === "rejected") throw uploaded.reason;
      if (checked.status === "rejected") throw checked.reason;
      if (!checked.value.accepted) throw new Error("photo_quality_failed");
      await save({ primary: { state: "ready", key, ...approval } }, "ready");
      return;
    }
    let sources: string[] | undefined;
    let plan: PhotoPlan = job.payload.plan;
    if (!plan) {
      sources = await readSources();
      const result = await stage("classify", "check", () =>
        deps.classify(sources!),
      );
      plan = result.plan;
      if (native) plan = { ...plan, sourceEvidence: undefined };
      await save({ plan });
    }
    if (!plan.eligible) {
      await save({ plan }, "skipped");
      return;
    }
    if (native) {
      sources ||= await readSources();
      plan = { ...plan, sourceEvidence: undefined };
    }
    await save({ phase: "preparing" });
    const legacy = job.payload.includeBack === undefined;
    const slots: PhotoSlot[] = ["primary"];
    if (
      legacy ||
      (job.payload.includeBack &&
        photoView(plan, "secondary") === "rear" &&
        !inferredRear(plan, "secondary") &&
        photoView(plan, "primary") !== "rear")
    )
      slots.push("secondary");
    const needsRear = slots.some((slot) => photoView(plan, slot) === "rear");
    const inferred = legacy && inferredRear(plan, "secondary");
    let rear: string | null = null;
    try {
      if (needsRear) rear = await deps.rear(user, !!inferred);
    } catch (error) {
      if (legacy || photoView(plan, "primary") === "rear") throw error;
    }
    if (needsRear && !rear && !inferred) {
      if (!legacy && photoView(plan, "primary") !== "rear") slots.pop();
      else {
        await save({ phase: "preparing" }, "queued");
        return;
      }
    }
    const front = await deps.front(job);
    if (native) {
      await Promise.all([
        reviewNativeModel(front),
        rear && reviewNativeModel(rear),
      ]);
    }
    sources ||= await readSources();
    await save({ phase: "generating" });
    let safetyFailure: NativeSafetyError | undefined;
    await Promise.all(
      slots.map(async (slot) => {
        if (job.payload[slot]?.state === "ready") return;
        const pose = photoView(plan, slot) === "rear" ? rear || front : front;
        const indices = photoReferenceIndices(plan, slot);
        const editIndices = photoEditReferenceIndices(plan, slot);
        const previous = job.payload[slot];
        const reuse =
          job.retry_count === 1 &&
          previous?.state === "failed" &&
          retryableCheckFailure(previous.errorCode) &&
          previous.candidateKey === `${user}/${id}/0/${slot}.jpg`;
        const defects =
          !native &&
          job.retry_count === 1 &&
          previous?.state === "failed" &&
          previous.errorCode === "photo_quality_failed" &&
          previous.correction?.candidateKey === `${user}/${id}/0/${slot}.jpg`
            ? photoCorrection(previous.correction)
            : undefined;
        const key = reuse
          ? previous.candidateKey
          : `${user}/${id}/${job.retry_count}/${slot}.jpg`;
        let candidateKey: string | undefined;
        let correction:
          | {
              candidateKey: string;
              defects: NonNullable<ReturnType<typeof photoCorrection>>;
            }
          | undefined;
        try {
          // Correct only the existing single retry. The checker still sees the
          // original pose and product, never the rejected image as evidence.
          const references = await Promise.all(
            editIndices.map((i, n) =>
              listingImageInput(sources![i], n ? 768 : 1024),
            ),
          );
          const editPose = await listingImageInput(pose, 864);
          const editImages = defects
            ? [
                "data:image/jpeg;base64," +
                  (
                    await deps.download(previous.correction.candidateKey)
                  ).toString("base64"),
                ...references,
                editPose,
              ]
            : [editPose, ...references];
          const generated = reuse
            ? { bytes: await deps.download(key) }
            : await stage(
                slot,
                "image",
                () =>
                  deps.edit(
                    user,
                    editImages,
                    defects
                      ? photoCorrectionPrompt(defects, plan, slot)
                      : photoPrompt(plan, slot, native),
                  ),
                key,
              );
          if (native)
            await reviewNativeModel(
              "data:image/jpeg;base64," + generated.bytes.toString("base64"),
            );
          const [checked, uploaded] = await Promise.allSettled([
            stage(slot + "_check", "check", () =>
              deps.check(
                pose,
                generated.bytes,
                plan,
                slot,
                false,
                indices.map((i) => sources![i]),
                ...(native ? [true] : []),
              ),
            ),
            reuse ? Promise.resolve() : deps.upload(key, generated.bytes),
          ]);
          if (uploaded.status === "rejected") throw uploaded.reason;
          if (checked.status === "rejected") {
            if (retryableCheckFailure(photoFailureCode(checked.reason)))
              candidateKey = key;
            throw checked.reason;
          }
          if (!checked.value.accepted) {
            const defects = photoCorrection(checked.value.quality);
            if (!native && job.retry_count === 0 && defects)
              correction = { candidateKey: key, defects };
            throw new Error("photo_quality_failed");
          }
          await save({ [slot]: { state: "ready", key, ...approval } });
        } catch (error) {
          if (
            error instanceof NativeSafetyError &&
            (slot === "primary" || legacy)
          )
            safetyFailure = error;
          await save({
            [slot]: {
              state: "failed",
              errorCode: photoFailureCode(error),
              ...(candidateKey ? { candidateKey } : {}),
              ...(correction ? { correction } : {}),
            },
          });
        }
      }),
    );
    if (safetyFailure) throw safetyFailure;
    const latest = await deps.mutate(user, "get", { id });
    if (!latest) return;
    const ready = (legacy ? slots : ["primary"]).every(
      (slot) => latest.payload[slot]?.state === "ready",
    );
    await save(
      {},
      ready ? "ready" : "failed",
      ready ? undefined : "photo_generation_failed",
    );
  } catch (error) {
    // The existing skipped state atomically releases photo-only and Back holds.
    await save(
      {},
      error instanceof NativeSafetyError ? "skipped" : "failed",
      photoFailureCode(error),
    );
  }
}
