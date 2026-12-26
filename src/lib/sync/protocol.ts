// What the app and the sync service agree on. Pure, with no browser parts.

/**
 * PBKDF2-SHA256 rounds. Fixed for every account: the salt is derived from the e-mail, so nothing else is stored, and every device must use the same number.
 * Changing it later needs a versioned migration (the blob prefix "v1" is where that version would go), or existing accounts could no longer be opened.
 */
export const KDF_ITERATIONS = 600_000;
export const SALT_BYTES = 16;
/** Largest encrypted copy accepted, in characters. Matches the limit in supabase/schema.sql. */
export const MAX_BLOB_CHARS = 8 * 1024 * 1024;

export const B64URL_RE = /^[A-Za-z0-9_-]+$/;
/** v1.<12-byte IV>.<ciphertext + 16-byte tag>, all base64url. */
export const BLOB_RE = /^v1\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{22,}$/;

/** One form of an e-mail address everywhere: Unicode-normalised, trimmed, lower case. */
export const normalizeEmail = (e: string) => e.normalize("NFKC").trim().toLowerCase();
/** A deliberately plain check; the real test is whether Supabase accepts it. */
export const validEmail = (e: unknown): e is string => typeof e === "string" && e.length <= 254 && /^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$/.test(e);
export const MIN_PASSWORD = 10;
