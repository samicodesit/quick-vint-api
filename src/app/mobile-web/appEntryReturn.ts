const BATCH_DESTINATION = "/app?ref=home_batch#batch";
const RETURN_TTL = 60 * 60 * 1000;

// A public pricing URL alone cannot start Checkout. Consume the same-tab
// Pay click even on mismatch so Back, reload and cancellation never replay it.
export function consumeGuestBuy(url: URL) {
  const key = "autolister:guest-buy:v1";
  const params = url.searchParams;
  if (!params.has("buy")) return null;
  const valid =
    params.get("buy") === "1" &&
    !params.has("checkout") &&
    !params.has("guest_pack") &&
    !params.has("signin") &&
    !url.hash &&
    ["buy", "interval", "selection", "plans"].every(
      (k) => params.getAll(k).length === 1,
    );
  params.delete("buy");
  try {
    const saved = sessionStorage.getItem(key);
    sessionStorage.removeItem(key);
    if (!valid || !saved) return null;
    const { id, mode, at }: { id: unknown; mode: unknown; at: number } =
      JSON.parse(saved);
    const elapsed = Date.now() - at;
    if (
      !Number.isFinite(at) ||
      elapsed < 0 ||
      elapsed > 120000 ||
      id !== params.get("selection") ||
      mode !== params.get("interval")
    )
      return null;
    if (
      mode === "once" &&
      params.get("plans") === "credits" &&
      (id === "credits_10" || id === "credits_30")
    )
      return { id, mode } as const;
    if (
      (mode === "monthly" || mode === "annual") &&
      params.get("plans") === "1" &&
      (id === "starter" || id === "pro")
    )
      return { id, mode } as const;
  } catch {}
  return null;
}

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
    if (billing) {
      const current = new URLSearchParams(window.location.search);
      const selected = current.get("selection");
      const valid =
        selected &&
        (billing === "credits"
          ? ["credits_10", "credits_30"]
          : ["starter", "pro"]
        ).includes(selected);
      const extra = valid
        ? ":" +
          selected +
          ":" +
          (billing === "credits"
            ? "once"
            : current.get("interval") === "annual"
              ? "annual"
              : "monthly")
        : "";
      storage.setItem(key, billing + ":" + String(expires) + extra);
    } else if (window.location.hash === "#batch")
      storage.setItem(key, String(expires));
    else storage.removeItem(key);
  } catch {
    // Sign-in remains available when browser storage is restricted.
  }
}

export function consumeAppEntryReturn(email?: string): string {
  try {
    const [storage, key] = pendingReturn(email);
    const [entry, billingExpiry, selected, interval] = (
      storage.getItem(key) || ""
    ).split(":");
    storage.removeItem(key);
    if (billingExpiry && Date.now() < Number(billingExpiry)) {
      if (
        entry === "plans" &&
        ["starter", "pro"].includes(selected) &&
        ["monthly", "annual"].includes(interval)
      )
        return "/app?plans=1&selection=" + selected + "&interval=" + interval;
      if (
        entry === "credits" &&
        ["credits_10", "credits_30"].includes(selected)
      )
        return "/app?plans=credits&selection=" + selected + "&interval=once";
      if (entry === "plans") return "/app?plans=1";
      if (entry === "credits") return "/app?plans=credits";
    } else if (Date.now() < Number(entry)) return BATCH_DESTINATION;
  } catch {
    // Fall back to the regular workspace.
  }
  return "/app";
}
