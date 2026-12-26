// A small client for the two Supabase services Paceday uses: sign-in (GoTrue, /auth/v1) and the database (PostgREST, /rest/v1).
// It sends nothing but a derived sign-in key and encrypted text, and checks the shape of every reply before anything else sees it.
import { BLOB_RE, MAX_BLOB_CHARS } from "./protocol";

export type SyncErrorCode =
  | "offline" | "invalid_credentials" | "email_not_confirmed" | "user_exists" | "weak_password" | "bad_email" | "signup_closed"
  | "rate_limited" | "unauthorized" | "conflict" | "bad_reply" | "server" | "too_large" | "not_configured";

export class SyncError extends Error {
  code: SyncErrorCode; status: number; retryAfter?: number;
  constructor(code: SyncErrorCode, status = 0, retryAfter?: number) { super(code); this.code = code; this.status = status; this.retryAfter = retryAfter; }
}

export interface SupabaseConfig { url: string; anonKey: string }
export interface AuthSession { accessToken: string; refreshToken: string; expiresAt: number; userId: string; email: string }
export interface Row { version: number; blob: string; updatedAt: string }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const JWT = /^[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}$/;
const OPAQUE = /^[A-Za-z0-9._~+/=-]{6,4096}$/;

/** Accepts only a real web address for the project: https, or http on this computer for local testing. Returns null otherwise. */
export function cleanSupabaseUrl(raw: string | undefined): string | null {
  if (!raw) return null;
  try {
    const u = new URL(raw.trim());
    const local = u.hostname === "localhost" || u.hostname === "127.0.0.1";
    if (!(u.protocol === "https:" || (u.protocol === "http:" && local))) return null;
    if (u.username || u.password || u.search || u.hash || (u.pathname !== "/" && u.pathname !== "")) return null;
    return u.origin;
  } catch { return null; }
}
export const configFrom = (url: string | undefined, key: string | undefined): SupabaseConfig | null => {
  const u = cleanSupabaseUrl(url);
  return u && key && /^[A-Za-z0-9._-]{20,4096}$/.test(key.trim()) ? { url: u, anonKey: key.trim() } : null;
};

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;
const asObj = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);

export function makeSupabase(cfg: SupabaseConfig, f: Fetch = (i, o) => fetch(i, o), now: () => number = Date.now, timeoutMs = 20_000) {
  async function call(method: string, path: string, opts: { body?: unknown; token?: string; prefer?: string } = {}): Promise<{ status: number; data: unknown }> {
    const ctl = new AbortController(); const timer = setTimeout(() => ctl.abort(), timeoutMs);
    let res: Response;
    try {
      res = await f(cfg.url + path, {
        method, signal: ctl.signal, cache: "no-store", credentials: "omit", referrerPolicy: "no-referrer", redirect: "error",
        headers: {
          apikey: cfg.anonKey, Authorization: `Bearer ${opts.token ?? cfg.anonKey}`,
          ...(opts.body !== undefined ? { "Content-Type": "application/json" } : {}), ...(opts.prefer ? { Prefer: opts.prefer } : {}),
        },
        body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      });
    } catch { throw new SyncError("offline"); } finally { clearTimeout(timer); }
    let data: unknown = null;
    const text = await res.text().catch(() => "");
    if (text.length > MAX_BLOB_CHARS + 65_536) throw new SyncError("bad_reply", res.status);
    try { data = text ? JSON.parse(text) : null; } catch { /* an error page that is not Supabase's */ }
    return { status: res.status, data };
  }
  const fail = (status: number, data: unknown, h?: string): never => {
    const e = asObj(data) ?? {}; const code = String(e.error_code ?? e.code ?? ""); const msg = String(e.msg ?? e.message ?? e.error_description ?? "").toLowerCase();
    if (status === 429 || code === "over_request_rate_limit" || code === "over_email_send_rate_limit") throw new SyncError("rate_limited", status, Number(h) > 0 ? Number(h) : undefined);
    if (code === "invalid_credentials" || msg.includes("invalid login")) throw new SyncError("invalid_credentials", status);
    if (code === "email_not_confirmed" || msg.includes("not confirmed")) throw new SyncError("email_not_confirmed", status);
    if (code === "user_already_exists" || code === "email_exists" || msg.includes("already registered")) throw new SyncError("user_exists", status);
    if (code === "weak_password") throw new SyncError("weak_password", status);
    if (code === "validate_failed" || code === "email_address_invalid" || msg.includes("invalid email")) throw new SyncError("bad_email", status);
    if (code === "signup_disabled" || code === "email_provider_disabled" || msg.includes("signups not allowed")) throw new SyncError("signup_closed", status);
    if (status === 401 || code === "bad_jwt" || code === "no_authorization" || msg.includes("jwt")) throw new SyncError("unauthorized", status);
    if (status === 409) throw new SyncError("conflict", status);
    if (status >= 500 || status === 0) throw new SyncError(status >= 502 && status <= 504 ? "offline" : "server", status);
    throw new SyncError("server", status);
  };

  /** Turns a sign-in reply into a session, or throws bad_reply. */
  const toSession = (data: unknown): AuthSession => {
    const d = asObj(data), u = asObj(d?.user);
    if (!d || !u || typeof d.access_token !== "string" || typeof d.refresh_token !== "string" || !JWT.test(d.access_token) && !OPAQUE.test(d.access_token) || !OPAQUE.test(d.refresh_token)
      || typeof d.expires_in !== "number" || !(d.expires_in > 0) || d.expires_in > 31_536_000 || typeof u.id !== "string" || !UUID.test(u.id) || typeof u.email !== "string" || u.email.length > 254)
      throw new SyncError("bad_reply");
    return { accessToken: d.access_token, refreshToken: d.refresh_token, expiresAt: now() + d.expires_in * 1000, userId: u.id.toLowerCase(), email: u.email };
  };
  const toRow = (r: unknown): Row => {
    const o = asObj(r);
    if (!o || typeof o.version !== "number" || !Number.isSafeInteger(o.version) || o.version < 1 || typeof o.blob !== "string" || o.blob.length > MAX_BLOB_CHARS || !BLOB_RE.test(o.blob) || typeof o.updated_at !== "string")
      throw new SyncError("bad_reply");
    return { version: o.version, blob: o.blob, updatedAt: o.updated_at };
  };

  return {
    /** Creates the account. `session` is null when the project asks people to confirm their e-mail first. */
    async signUp(email: string, authKey: string): Promise<{ session: AuthSession | null }> {
      const r = await call("POST", "/auth/v1/signup", { body: { email, password: authKey } });
      if (r.status >= 400) fail(r.status, r.data);
      const d = asObj(r.data);
      if (d && typeof d.access_token === "string") return { session: toSession(r.data) };
      if (d && (asObj(d.user) || typeof d.id === "string")) return { session: null };
      throw new SyncError("bad_reply", r.status);
    },
    async signIn(email: string, authKey: string): Promise<AuthSession> {
      const r = await call("POST", "/auth/v1/token?grant_type=password", { body: { email, password: authKey } });
      if (r.status >= 400) fail(r.status, r.data); return toSession(r.data);
    },
    async refresh(refreshToken: string): Promise<AuthSession> {
      const r = await call("POST", "/auth/v1/token?grant_type=refresh_token", { body: { refresh_token: refreshToken } });
      if (r.status >= 400) { if (r.status === 400 || r.status === 401) throw new SyncError("unauthorized", r.status); fail(r.status, r.data); } return toSession(r.data);
    },
    /** "local" ends only this device's sign-in; "others" ends every other device's (used after a password change). */
    async signOut(token: string, scope: "local" | "others" = "local"): Promise<void> { try { await call("POST", `/auth/v1/logout?scope=${scope}`, { token, body: {} }); } catch { /* signing out must work offline */ } },
    async updatePassword(token: string, authKey: string): Promise<void> {
      const r = await call("PUT", "/auth/v1/user", { token, body: { password: authKey } }); if (r.status >= 400) fail(r.status, r.data);
    },
    /** The signed-in person's row, or null if they have none yet. */
    async getState(token: string): Promise<Row | null> {
      const r = await call("GET", "/rest/v1/states?select=version,blob,updated_at&limit=2", { token });
      if (r.status >= 400) fail(r.status, r.data);
      if (!Array.isArray(r.data) || r.data.length > 1) throw new SyncError("bad_reply", r.status);
      return r.data.length === 0 ? null : toRow(r.data[0]);
    },
    /** Saves the first copy. Throws conflict if one already exists. */
    async insertState(token: string, userId: string, blob: string): Promise<Row> {
      const r = await call("POST", "/rest/v1/states", { token, prefer: "return=representation", body: { user_id: userId, version: 1, blob } });
      if (r.status >= 400) fail(r.status, r.data);
      if (!Array.isArray(r.data) || r.data.length !== 1) throw new SyncError("bad_reply", r.status);
      return toRow(r.data[0]);
    },
    /** Saves a new copy only if the server is still at `baseVersion`. Throws conflict if someone else saved first. */
    async updateState(token: string, userId: string, baseVersion: number, blob: string): Promise<Row> {
      const q = `?user_id=eq.${encodeURIComponent(userId)}&version=eq.${baseVersion}`;
      const r = await call("PATCH", "/rest/v1/states" + q, { token, prefer: "return=representation", body: { version: baseVersion + 1, blob, updated_at: new Date(now()).toISOString() } });
      if (r.status >= 400) fail(r.status, r.data);
      if (!Array.isArray(r.data)) throw new SyncError("bad_reply", r.status);
      if (r.data.length === 0) throw new SyncError("conflict", 200);
      if (r.data.length !== 1) throw new SyncError("bad_reply", r.status);
      return toRow(r.data[0]);
    },
    async deleteAccount(token: string): Promise<void> {
      const r = await call("POST", "/rest/v1/rpc/delete_my_account", { token, body: {} }); if (r.status >= 400) fail(r.status, r.data);
    },
  };
}
export type Supabase = ReturnType<typeof makeSupabase>;
