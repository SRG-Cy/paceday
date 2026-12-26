// A stand-in for the two Supabase services Paceday talks to, running in memory. It follows the same rules as the real ones
// (and as supabase/schema.sql): each person sees only their own row, versions must match, blobs must look encrypted.
import { BLOB_RE } from "../../src/lib/sync/protocol";

interface User { id: string; email: string; password: string; deleted?: boolean }
interface Row { user_id: string; version: number; blob: string; updated_at: string }
const b64u = (n: number) => Buffer.from(Array.from({ length: n }, () => Math.floor(Math.random() * 256))).toString("base64url");
const uuid = () => "xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx".replace(/x/g, () => Math.floor(Math.random() * 16).toString(16));
const json = (status: number, body: unknown, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...headers } });

export class FakeSupabase {
  users = new Map<string, User>(); rows = new Map<string, Row>();
  access = new Map<string, { userId: string; expires: number; sid: string }>(); refresh = new Map<string, { userId: string; sid: string }>();
  now = () => Date.now(); accessLifetimeS = 3600;
  confirmEmail = false; signupOpen = true;
  /** Make the next calls fail: "offline" throws like a dead network, a number answers with that HTTP status. */
  failNext: Array<"offline" | number> = [];
  log: Array<{ method: string; path: string; body?: unknown; auth: string | null }> = [];
  /** Hook that runs before each request is handled (to simulate another device acting in between). */
  before?: (path: string, method: string) => void;

  private session(userId: string) {
    const sid = uuid(); const access = b64u(30) + "." + b64u(30) + "." + b64u(30); const refresh = b64u(12);
    this.access.set(access, { userId, expires: this.now() + this.accessLifetimeS * 1000, sid });
    this.refresh.set(refresh, { userId, sid });
    return { access_token: access, refresh_token: refresh, expires_in: this.accessLifetimeS, token_type: "bearer", user: { id: userId, email: this.users.get(userId)!.email } };
  }
  private who(req: Request): string | null {
    const h = req.headers.get("authorization") ?? ""; const t = h.replace(/^Bearer /, "");
    const a = this.access.get(t); if (!a || a.expires <= this.now()) return null;
    return this.users.get(a.userId)?.deleted ? null : a.userId;
  }
  fetch = async (input: string, init?: RequestInit): Promise<Response> => {
    const req = new Request(input, init); const url = new URL(input); const method = (init?.method ?? "GET").toUpperCase();
    const path = url.pathname;
    let body: unknown; const text = init?.body ? String(init.body) : ""; try { body = text ? JSON.parse(text) : undefined; } catch { body = undefined; }
    this.log.push({ method, path: path + url.search, body, auth: req.headers.get("authorization") });
    const f = this.failNext.shift(); if (f === "offline") throw new TypeError("network down"); if (typeof f === "number") return json(f, { message: "injected" });
    this.before?.(path, method);
    if (!req.headers.get("apikey")) return json(401, { message: "No API key found in request" });
    const b = (body ?? {}) as Record<string, unknown>;

    if (path === "/auth/v1/signup" && method === "POST") {
      if (!this.signupOpen) return json(422, { error_code: "signup_disabled", msg: "Signups not allowed for this instance" });
      const email = String(b.email ?? "").toLowerCase(), pw = String(b.password ?? "");
      if (!/^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$/.test(email)) return json(400, { error_code: "email_address_invalid", msg: "Unable to validate email address: invalid format" });
      if (pw.length < 6) return json(422, { error_code: "weak_password", msg: "Password should be at least 6 characters." });
      if ([...this.users.values()].some((u) => u.email === email && !u.deleted)) return json(422, { error_code: "user_already_exists", msg: "User already registered" });
      const u: User = { id: uuid(), email, password: pw }; this.users.set(u.id, u);
      return this.confirmEmail ? json(200, { id: u.id, email, confirmation_sent_at: "now" }) : json(200, this.session(u.id));
    }
    if (path === "/auth/v1/token" && method === "POST") {
      const gt = url.searchParams.get("grant_type");
      if (gt === "password") {
        const email = String(b.email ?? "").toLowerCase(); const u = [...this.users.values()].find((x) => x.email === email && !x.deleted);
        if (!u || u.password !== b.password) return json(400, { error_code: "invalid_credentials", msg: "Invalid login credentials" });
        return json(200, this.session(u.id));
      }
      if (gt === "refresh_token") {
        const r = this.refresh.get(String(b.refresh_token ?? "")); if (!r) return json(400, { error_code: "refresh_token_not_found", msg: "Invalid Refresh Token: Refresh Token Not Found" });
        this.refresh.delete(String(b.refresh_token)); return json(200, this.session(r.userId));
      }
    }
    if (path === "/auth/v1/logout" && method === "POST") {
      const uid = this.who(req); if (!uid) return json(401, { message: "invalid JWT" });
      const mine = this.access.get(req.headers.get("authorization")!.replace("Bearer ", ""))!; const scope = url.searchParams.get("scope");
      for (const [t, a] of this.access) if (a.userId === uid && (scope === "global" || (scope === "others" ? a.sid !== mine.sid : a.sid === mine.sid))) this.access.delete(t);
      for (const [t, r] of this.refresh) if (r.userId === uid && (scope === "global" || (scope === "others" ? r.sid !== mine.sid : r.sid === mine.sid))) this.refresh.delete(t);
      return new Response(null, { status: 204 });
    }
    if (path === "/auth/v1/user" && method === "PUT") {
      const uid = this.who(req); if (!uid) return json(401, { message: "invalid JWT", error_code: "bad_jwt" });
      const pw = String(b.password ?? ""); if (pw.length < 6) return json(422, { error_code: "weak_password", msg: "weak" });
      this.users.get(uid)!.password = pw; return json(200, { id: uid });
    }
    if (path === "/rest/v1/states") {
      const uid = this.who(req); if (!uid) return json(401, { message: "JWT expired", code: "PGRST303" });
      if (method === "GET") { const r = this.rows.get(uid); return json(200, r ? [{ version: r.version, blob: r.blob, updated_at: r.updated_at }] : []); }
      if (method === "POST") {
        if (b.user_id !== uid) return json(403, { code: "42501", message: "new row violates row-level security policy" });
        if (this.rows.has(uid)) return json(409, { code: "23505", message: "duplicate key value violates unique constraint" });
        if (typeof b.blob !== "string" || !BLOB_RE.test(b.blob) || b.blob.length > 8388608 || b.version !== 1) return json(400, { code: "23514", message: "violates check constraint" });
        const row: Row = { user_id: uid, version: 1, blob: b.blob, updated_at: new Date(this.now()).toISOString() }; this.rows.set(uid, row);
        return json(201, [{ version: 1, blob: row.blob, updated_at: row.updated_at }]);
      }
      if (method === "PATCH") {
        const q = url.searchParams; const wantUser = q.get("user_id")?.replace(/^eq\./, ""); const wantVer = Number(q.get("version")?.replace(/^eq\./, ""));
        const r = this.rows.get(uid);
        if (!r || wantUser !== uid || r.version !== wantVer) return json(200, []);
        if (typeof b.blob !== "string" || !BLOB_RE.test(b.blob) || b.blob.length > 8388608 || typeof b.version !== "number" || b.version < 1) return json(400, { code: "23514", message: "violates check constraint" });
        r.version = b.version; r.blob = b.blob; r.updated_at = String(b.updated_at ?? new Date(this.now()).toISOString());
        return json(200, [{ version: r.version, blob: r.blob, updated_at: r.updated_at }]);
      }
    }
    if (path === "/rest/v1/rpc/delete_my_account" && method === "POST") {
      const uid = this.who(req); if (!uid) return json(401, { message: "JWT expired" });
      this.users.get(uid)!.deleted = true; this.rows.delete(uid);
      for (const [t, a] of this.access) if (a.userId === uid) this.access.delete(t);
      for (const [t, r] of this.refresh) if (r.userId === uid) this.refresh.delete(t);
      return json(200, null);
    }
    return json(404, { message: "not found" });
  };
}
