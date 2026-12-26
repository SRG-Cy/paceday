import { configFrom, makeSupabase, type Supabase, type SupabaseConfig } from "./supabase";

/**
 * The project's address and public key are read when the app is built. (Next.js only fills these in when the names are written out in full.)
 * Sync stays off, with no network calls at all, unless both are set and look right.
 */
export function syncConfig(): SupabaseConfig | null {
  return configFrom(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY);
}
export function syncApi(): Supabase | null {
  const c = syncConfig();
  return c ? makeSupabase(c) : null;
}
