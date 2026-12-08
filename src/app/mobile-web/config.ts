export interface MobileWebBuildConfig {
  enabled: boolean;
  supabaseUrl: string | null;
  supabaseAnonKey: string | null;
}

export type MobileWebBuildEnv = Record<string, string | undefined>;

function configError(code: string): Error {
  const error = new Error(code);
  error.name = "MobileWebConfigError";
  return error;
}

function validateSupabaseUrl(value: string | undefined): string {
  if (!value?.trim()) throw configError("missing_supabase_url");

  let parsed: URL;
  try {
    parsed = new URL(value.trim());
  } catch {
    throw configError("invalid_supabase_url");
  }

  if (
    parsed.protocol !== "https:" ||
    parsed.username ||
    parsed.password ||
    parsed.pathname !== "/" ||
    parsed.search ||
    parsed.hash
  ) {
    throw configError("invalid_supabase_url");
  }

  return parsed.origin;
}

export function getMobileWebBuildConfig(
  env: MobileWebBuildEnv = {},
): MobileWebBuildConfig {
  if (env.PUBLIC_MOBILE_WEB_APP_ENABLED !== "true") {
    return {
      enabled: false,
      supabaseUrl: null,
      supabaseAnonKey: null,
    };
  }

  const isVercelPreview = env.VERCEL_ENV === "preview";
  const publicSupabaseUrl =
    env.PUBLIC_SUPABASE_URL ||
    (isVercelPreview ? env.VERCEL_APP_SUPABASE_URL : undefined);
  const publishableKey = env.PUBLIC_SUPABASE_PUBLISHABLE_KEY?.trim();
  const legacyPublicKey =
    env.PUBLIC_SUPABASE_ANON_KEY?.trim() ||
    (isVercelPreview ? env.VERCEL_APP_SUPABASE_ANON_KEY?.trim() : undefined);
  const supabaseUrl = validateSupabaseUrl(publicSupabaseUrl);
  if (
    (publishableKey && !publishableKey.startsWith("sb_publishable_")) ||
    legacyPublicKey?.startsWith("sb_secret_")
  ) {
    throw configError("invalid_supabase_public_key");
  }
  const supabaseAnonKey = publishableKey || legacyPublicKey;
  if (!supabaseAnonKey) throw configError("missing_supabase_anon_key");

  return { enabled: true, supabaseUrl, supabaseAnonKey };
}
