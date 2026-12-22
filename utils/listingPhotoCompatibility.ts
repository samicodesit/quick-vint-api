import type { VercelRequest } from "@vercel/node";
import {
  CHROME_EXTENSION_ORIGIN,
  isAllowedVintedOrigin,
  isFirefoxExtensionOrigin,
} from "./allowedOrigins";

// Released workers did not send their version on photo-only requests.
// Never infer a pair from a missing Back flag alone. Auth, model access,
// allowance and job admission are still required independently.
export function needsLegacyPhotoPair(
  req: VercelRequest,
  anonymous: boolean,
  operation: "generate" | "photo-only",
) {
  const headers = req.headers;
  if (
    anonymous ||
    headers["x-autolister-client"] !== "extension" ||
    headers["x-autolister-photo-mode"] !== undefined ||
    Object.prototype.hasOwnProperty.call(req.body, "includeBackPhoto")
  )
    return false;
  const origin = headers.origin;
  const version = headers["x-autolister-extension-version"];
  const supported =
    typeof version === "string" && /^1\.4\.(?:[3-5]\d|60)$/.test(version);
  const worker =
    origin === CHROME_EXTENSION_ORIGIN || isFirefoxExtensionOrigin(origin);
  if (operation === "photo-only")
    return (
      worker &&
      (version === undefined || supported) &&
      typeof req.body.sourceKey === "string"
    );
  return supported && (worker || isAllowedVintedOrigin(origin));
}
