const BATCH_DESTINATION = "/app?ref=home_batch#batch";
const RETURN_TTL = 60 * 60 * 1000;

export function getAppEntryBilling(search: URLSearchParams) {
  const mode = search.get("plans");
  if (mode === "1") return "plans";
  return mode === "credits" ? "credits" : null;
}

// Email links can open another tab. Keep the existing address-bound key
// and support batch hints already saved before this release.
function pendingReturn(email?: string): [Storage, string] {
  return email
    ? [localStorage, "autolister:batch-return:" + email.trim().toLowerCase()]
    : [sessionStorage, "autolister:batch-return"];
}

export function rememberAppEntryReturn(email?: string): void {
  try {
    const [storage, key] = pendingReturn(email);
    const expires = Date.now() + RETURN_TTL;
    const billing = getAppEntryBilling(
      new URLSearchParams(window.location.search),
    );
    if (billing) storage.setItem(key, billing + ":" + String(expires));
    else if (window.location.hash === "#batch")
      storage.setItem(key, String(expires));
    else storage.removeItem(key);
  } catch {
    // Sign-in remains available when browser storage is restricted.
  }
}

export function consumeAppEntryReturn(email?: string): string {
  try {
    const [storage, key] = pendingReturn(email);
    const [entry, billingExpiry] = (storage.getItem(key) || "").split(":");
    storage.removeItem(key);
    if (billingExpiry && Date.now() < Number(billingExpiry)) {
      if (entry === "plans") return "/app?plans=1";
      if (entry === "credits") return "/app?plans=credits";
    } else if (Date.now() < Number(entry)) return BATCH_DESTINATION;
  } catch {
    // Fall back to the regular workspace.
  }
  return "/app";
}
