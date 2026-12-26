import { supabase } from "./supabaseClient";
import { isOAuthToken } from "./chatgptAuth";

export async function getDirectUser(
  token: string,
  options: { guestCheckout?: true } = {},
) {
  if (isOAuthToken(token)) {
    return {
      data: { user: null },
      error: new Error("Use AutoLister directly for this action."),
    };
  }
  const auth = await supabase.auth.getUser(token);
  const user = auth.data?.user;
  if (auth.error || !user?.is_anonymous) return auth;

  // Anonymous signup by itself never unlocks a listing, trial, or checkout.
  // Only the settlement endpoint may validate a still-unclaimed identity.
  const denied = {
    data: { user: null },
    error: new Error("No active purchase for this browser."),
  };
  if (!user.id || user.email || user.phone) return denied;
  if (user.app_metadata?.native_mobile === true) {
    // Client metadata is never proof of payment. Keep web guest settlement
    // and transfer credentials out of native sessions entirely.
    if (options.guestCheckout || process.env.NATIVE_MOBILE_ENABLED !== "true")
      return denied;
    try {
      const { storeMode } = await import("./nativeStore.js");
      const { data, error } = await supabase.rpc("native_store_step", {
        p_action: "access",
        p_input: { owner: user.id, mode: storeMode() },
      });
      if (!error && data?.paid === true) return auth;
    } catch {
      // Migration or database unavailable. An unverified identity never pays.
    }
    return denied;
  }
  const { localGuestCheckoutEnabled } = await import("./guestCheckout.js");
  if (!localGuestCheckoutEnabled()) return denied;
  if (options.guestCheckout) return auth;
  try {
    const { data, error } = await supabase
      .from("guest_checkouts")
      .select("device_owner")
      .eq("device_owner", user.id)
      .eq("claimed_by", user.id)
      .not("paid_at", "is", null)
      .not("claimed_at", "is", null)
      .is("released_at", null)
      .maybeSingle();
    if (!error && data?.device_owner === user.id) return auth;
  } catch {
    // Includes a database that has not applied the pilot migration yet.
  }
  return denied;
}
