import { cleanSupabaseUrl as cleanOrigin } from "../sync/supabase";

/** The API address used when nothing else is set. */
export const DEFAULT_AI_ORIGIN = "https://api.anthropic.com";

/**
 * AI helpers exist only in a build made with NEXT_PUBLIC_AI=1. Then, and only then, the security policy names one more host: this one.
 * NEXT_PUBLIC_AI_BASE_URL can point at a different address (a test stand-in, or your own proxy); it must be https, or http on localhost,
 * with no password, path, query or hash. (Next.js only fills these in when the names are written out in full.)
 */
export function aiOrigin(flag: string | undefined, base: string | undefined): string | null {
  if (flag !== "1") return null;
  if (base && base.trim()) return cleanOrigin(base); // a bad address turns the helpers off rather than falling back to the default
  return DEFAULT_AI_ORIGIN;
}
export function aiBuild(): string | null {
  return aiOrigin(process.env.NEXT_PUBLIC_AI, process.env.NEXT_PUBLIC_AI_BASE_URL);
}
