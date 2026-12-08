import { createClient } from "@supabase/supabase-js";
import { getSupabaseServerKey } from "./supabaseServerKey";

const supabaseUrl = process.env.VERCEL_APP_SUPABASE_URL;
const supabaseServiceRoleKey = getSupabaseServerKey();

if (!supabaseUrl || !supabaseServiceRoleKey) {
  console.error(
    "Supabase URL or service key is missing. Check VERCEL_APP_SUPABASE_URL, SUPABASE_SERVER_SECRET_KEY, and SUPABASE_SERVICE_ROLE_KEY.",
  );
  // Throwing an error here will prevent functions from running without proper config.
  // Depending on deployment, this might cause server startup failure or function errors.
  throw new Error("Supabase configuration is incomplete.");
}

export const supabase = createClient(supabaseUrl, supabaseServiceRoleKey);
