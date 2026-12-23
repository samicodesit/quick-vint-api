import type { GenerationCapacity, UserProfile } from "./rateLimiter";

// The same limit code can also mean another account used the shared IP
// allowance. Only the seller's own exhausted trial unlocks this exception.
export function allowsModelAfterTrial(
  profile: UserProfile & { account_status?: string | null },
  capacity: GenerationCapacity,
  email?: string,
) {
  const limit = profile.free_trial_limit;
  return (
    !!email &&
    profile.account_status === "active" &&
    capacity.tier === "free" &&
    capacity.reason === "free_lifetime_limit" &&
    limit != null &&
    limit > 0 &&
    (profile.free_lifetime_generations_used ?? 0) >= limit
  );
}
