import { createHash, randomUUID } from "node:crypto";
import { supabase } from "./supabaseClient";
import {
  parseModelPreferences,
  resolveModelScene,
  sceneFingerprint,
  MODEL_CATALOG_VERSION,
  MODEL_PROMPT_VERSION,
} from "./userModelCatalog";
import {
  MODEL_BUCKET,
  runModelOperation,
  generateModelImage,
  checkModelImage,
  uploadModelImage,
} from "./userModelGeneration";

export function guestDigest(token: unknown) {
  return typeof token === "string" && /^[a-f0-9]{64}$/.test(token)
    ? createHash("sha256").update(token).digest("hex")
    : undefined;
}
export function guestRecipe(raw: unknown, native = false) {
  const preferences = parseModelPreferences(raw);
  const seed = randomUUID(),
    scene = resolveModelScene(seed, native);
  return {
    preferences,
    seed,
    scene,
    fingerprint: sceneFingerprint(scene),
    catalogVersion: MODEL_CATALOG_VERSION,
    promptVersion: MODEL_PROMPT_VERSION,
  };
}
export async function guestStep(
  digest: string,
  action: string,
  input: Record<string, unknown> = {},
) {
  const { data, error } = await supabase.rpc("guest_model_step", {
    p_digest: digest,
    p_action: action,
    p_input: input,
  });
  if (error) throw new Error("guest_model_unavailable");
  return data;
}
export function runGuestModel(
  digest: string,
  operationId: string,
  native = false,
) {
  return runModelOperation(digest, operationId, {
    mutate: guestStep,
    generate: generateModelImage,
    check: checkModelImage,
    upload: uploadModelImage,
    native,
  });
}

export async function guestPose(token: unknown) {
  const digest = guestDigest(token);
  if (!digest) return;
  const row = await guestStep(digest, "get");
  if (!row?.enabled || row.state !== "ready" || !row.key) return;
  return downloadPose(row.key);
}

export async function downloadPose(key: string) {
  const { data, error } = await supabase.storage
    .from(MODEL_BUCKET)
    .download(key);
  if (error || !data) return;
  return (
    "data:image/jpeg;base64," +
    Buffer.from(await data.arrayBuffer()).toString("base64")
  );
}
