export function getSupabaseServerKey(): string | undefined {
  const secret = process.env.SUPABASE_SERVER_SECRET_KEY?.trim();
  if (secret && !secret.startsWith("sb_secret_")) {
    throw new Error(
      "SUPABASE_SERVER_SECRET_KEY must be a Supabase secret key.",
    );
  }
  return secret || process.env.SUPABASE_SERVICE_ROLE_KEY;
}
