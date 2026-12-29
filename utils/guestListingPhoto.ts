import { readFile } from "node:fs/promises";
import { listingImageInput } from "./listingImageInput";
import {
  classifyListingPhotos,
  photoEditReferenceIndices,
  photoReferenceIndices,
  photoPrompt,
  editListingPhoto,
  checkListingPhoto,
} from "./listingPhotoGeneration";

// A guest cannot supply a model, remote URL, instruction or extra angle.
export async function guestListingPhoto(
  receipt: string,
  photos: string[],
  personal?: string,
  native = false,
) {
  if (
    process.env.LISTING_MODEL_PHOTOS_ENABLED !== "true" ||
    process.env.USER_MODELS_ENABLED !== "true"
  )
    return;
  const originals = photos.map((p) => "data:image/jpeg;base64," + p);
  const { plan } = await classifyListingPhotos(originals);
  if (!plan.eligible || !["top", "bottom", "full_body"].includes(plan.category))
    return;
  const pose =
    personal ??
    "data:image/webp;base64," +
      (await readFile("public/images/user-model-female.webp")).toString(
        "base64",
      );
  const refs = await Promise.all(
    photoEditReferenceIndices(plan, "primary").map((i, n) =>
      listingImageInput(originals[i], n ? 768 : 1024),
    ),
  );
  const { bytes } = await editListingPhoto(
    receipt,
    [pose, ...refs],
    photoPrompt(
      native ? { ...plan, sourceEvidence: undefined } : plan,
      "primary",
      native,
    ),
  );
  if (bytes.length > 2000000) return;
  const check = await checkListingPhoto(
    pose,
    bytes,
    plan,
    "primary",
    false,
    photoReferenceIndices(plan, "primary").map((i) => originals[i]),
    native,
  );
  if (check.accepted) return bytes.toString("base64");
}
