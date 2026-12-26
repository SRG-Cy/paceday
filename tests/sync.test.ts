import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { canonical, decryptText, deriveKeys, encryptText, fromB64u, randomSalt, saltFromEmail, toB64u } from "../src/lib/sync/crypto";
import { decide, needsDownload } from "../src/lib/sync/engine";
import { BLOB_RE, KDF_ITERATIONS, normalizeEmail, validEmail } from "../src/lib/sync/protocol";
import { SyncController, type Deps } from "../src/lib/sync/controller";
import { loadSession, memoryKeyStore, parseSession, SYNC_KEY } from "../src/lib/sync/session";
import { cleanSupabaseUrl, configFrom, makeSupabase } from "../src/lib/sync/supabase";
import { reduce as reducer } from "../src/lib/store/reducer";
import type { PlannerState } from "../src/lib/engine/types";
import { isPlannerState, type KV } from "../src/lib/store/storage";
import { FakeSupabase } from "./fixtures/fakeSupabase";
import { fixtureState } from "./fixtures/plannerFixture";

const FAST = 100_000; // PBKDF2 rounds are lowered below only where a test is not about the rounds themselves
const memKv = (): KV & { m: Map<string, string> } => { const m = new Map<string, string>(); return { m, getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v), removeItem: (k) => void m.delete(k) }; };

describe("crypto", () => {
  it("round-trips, and the same text encrypts differently each time", async () => {
    const k = await deriveKeys("correct horse battery", await saltFromEmail("a@b.co"), FAST);
    const a = await encryptText('{"x":1}', k.encKey, "a@b.co"), b = await encryptText('{"x":1}', k.encKey, "a@b.co");
    expect(a).not.toBe(b); expect(BLOB_RE.test(a)).toBe(true);
    expect(await decryptText(a, k.encKey, "a@b.co")).toBe('{"x":1}');
  });
  it("the sign-in key and the encryption key are different, and neither reveals the password", async () => {
    const salt = await saltFromEmail("a@b.co");
    const k = await deriveKeys("hunter2hunter2", salt, FAST), k2 = await deriveKeys("hunter2hunter2", salt, FAST);
    expect(k.authKey).toBe(k2.authKey); expect(k.authKey).toHaveLength(43); expect(k.authKey).not.toContain("hunter2");
    expect(await decryptText(await encryptText("t", k.encKey, "a@b.co"), k2.encKey, "a@b.co")).toBe("t");
    const other = await deriveKeys("hunter2hunter3", salt, FAST); expect(other.authKey).not.toBe(k.authKey);
  });
  it("the sign-in key and the encryption key are unrelated values (the server must never be able to learn the encryption key)", async () => {
    const salt = await saltFromEmail("a@b.co"); const k = await deriveKeys("a long enough password", salt, FAST, true);
    const raw = toB64u(new Uint8Array(await crypto.subtle.exportKey("raw", k.encKey)));
    expect(raw).not.toBe(k.authKey); expect(raw).toHaveLength(43);
    const other = await deriveKeys("a long enough passworD", salt, FAST, true); expect(toB64u(new Uint8Array(await crypto.subtle.exportKey("raw", other.encKey)))).not.toBe(raw);
  });
  it("the real build uses at least 600,000 rounds", () => { expect(KDF_ITERATIONS).toBeGreaterThanOrEqual(600_000); });
  it("the encryption key cannot be read out of the browser", async () => {
    const k = await deriveKeys("a long enough password", await saltFromEmail("a@b.co"), FAST);
    expect(k.encKey.extractable).toBe(false);
    await expect(crypto.subtle.exportKey("raw", k.encKey)).rejects.toThrow();
  });
  it("a wrong password, a wrong account, or any changed character fails to decrypt", async () => {
    const salt = await saltFromEmail("a@b.co"); const k = await deriveKeys("right password 1", salt, FAST);
    const wrong = await deriveKeys("right password 2", salt, FAST); const blob = await encryptText("secret budget", k.encKey, "a@b.co");
    await expect(decryptText(blob, wrong.encKey, "a@b.co")).rejects.toThrow();
    await expect(decryptText(blob, k.encKey, "c@d.co")).rejects.toThrow();
    for (const i of [3, 10, 25, blob.length - 3, blob.length - 1]) {
      const flipped = blob.slice(0, i) + (blob[i] === "A" ? "B" : "A") + blob.slice(i + 1);
      await expect(decryptText(flipped, k.encKey, "a@b.co")).rejects.toThrow();
    }
    await expect(decryptText(blob.slice(0, -4), k.encKey, "a@b.co")).rejects.toThrow();
    await expect(decryptText("plain text", k.encKey, "a@b.co")).rejects.toThrow();
  });
  it("the e-mail is treated the same however it is typed", async () => {
    expect(normalizeEmail("  Sree@Example.COM ")).toBe("sree@example.com");
    expect(await saltFromEmail("A@B.co ")).toBe(await saltFromEmail("a@b.co"));
    expect(await saltFromEmail("a@b.co")).not.toBe(await saltFromEmail("a@b.cc"));
  });
  it("rejects dangerous settings and bad encodings", async () => {
    await expect(deriveKeys("x".repeat(12), await saltFromEmail("a@b.co"), 10)).rejects.toThrow();
    await expect(deriveKeys("x".repeat(12), await saltFromEmail("a@b.co"), 1e9)).rejects.toThrow();
    await expect(deriveKeys("x".repeat(12), "AAAA", FAST)).rejects.toThrow();
    expect(() => fromB64u("not base64!")).toThrow();
    expect(randomSalt()).not.toBe(randomSalt());
  });
  it("only one text stands for each value: a lookalike with different spare bits is refused", () => {
    const b = toB64u(new Uint8Array([1, 2, 3, 4])); expect(b.length).toBe(6);
    expect(fromB64u(b)).toEqual(new Uint8Array([1, 2, 3, 4]));
    const alt = b.slice(0, -1) + (b.endsWith("A") ? "B" : "A"); expect(() => fromB64u(alt)).toThrow();
    expect(fromB64u("")).toEqual(new Uint8Array());
  });
  it("base64url round-trips any bytes", () => fc.assert(fc.property(fc.uint8Array({ maxLength: 200 }), (b) => { expect([...fromB64u(toB64u(b))]).toEqual([...b]); }), { numRuns: 300 }));
  it("canonical text is stable under key order and differs when data differs", () => fc.assert(fc.property(fc.dictionary(fc.string({ maxLength: 6 }), fc.oneof(fc.integer(), fc.string({ maxLength: 6 }), fc.boolean())), (o) => {
    const rev = Object.fromEntries(Object.entries(o).reverse());
    expect(canonical(rev)).toBe(canonical(o)); expect(JSON.parse(canonical(o))).toEqual(o);
  }), { numRuns: 300 }));
  it("derives keys with the full 600,000 rounds in a sensible time", async () => {
    const t0 = Date.now(); await deriveKeys("a long enough password", await saltFromEmail("a@b.co")); const ms = Date.now() - t0;
    expect(ms).toBeLessThan(8000);
  }, 20000);
});

describe("decide", () => {
  const f = (o: Partial<Parameters<typeof decide>[0]>) => decide({ serverEmpty: false, serverVersion: 3, lastVersion: 3, localChanged: false, ...o });
  it("covers every case", () => {
    expect(f({ serverEmpty: true, serverVersion: 0 })).toBe("push");
    expect(f({ serverEmpty: true, serverVersion: 0, localChanged: true, lastVersion: 5 })).toBe("push");
    expect(f({})).toBe("nothing");
    expect(f({ localChanged: true })).toBe("push");
    expect(f({ serverVersion: 4 })).toBe("pull");
    expect(f({ serverVersion: 4, localChanged: true })).toBe("conflict");
    expect(f({ serverVersion: 4, localChanged: true, sameAsLocal: true })).toBe("adopt");
    expect(f({ serverVersion: 4, sameAsLocal: true })).toBe("adopt");
    expect(f({ serverVersion: 2 })).toBe("conflict"); // the server is behind this device: never go back silently
    expect(f({ serverVersion: 2, sameAsLocal: true })).toBe("adopt");
    expect(f({ serverVersion: 1, lastVersion: 0 })).toBe("conflict");
    expect(f({ serverVersion: 1, lastVersion: 0, sameAsLocal: true })).toBe("adopt");
  });
  it("never loses an edit: whenever this device changed and the server also moved, it asks or finds them equal", () => fc.assert(fc.property(
    fc.integer({ min: 1, max: 9 }), fc.integer({ min: 0, max: 9 }), fc.boolean(), fc.option(fc.boolean(), { nil: undefined }),
    (sv, lv, changed, same) => {
      const a = decide({ serverEmpty: false, serverVersion: sv, lastVersion: lv, localChanged: changed, sameAsLocal: same });
      if (a === "pull") expect(!changed && sv > lv && !same).toBe(true); // a pull only when nothing here would be overwritten
      if (a === "push") expect(changed && sv === lv).toBe(true);
      if (a === "nothing") expect(!changed && sv === lv).toBe(true);
    }), { numRuns: 2000 }));
  it("downloads only when the version moved", () => {
    expect(needsDownload({ serverEmpty: false, serverVersion: 3, lastVersion: 3, localChanged: true })).toBe(false);
    expect(needsDownload({ serverEmpty: false, serverVersion: 4, lastVersion: 3, localChanged: false })).toBe(true);
    expect(needsDownload({ serverEmpty: true, serverVersion: 0, lastVersion: 3, localChanged: false })).toBe(false);
  });
});

describe("addresses and settings", () => {
  it("accepts https, or http on this computer, and nothing odd", () => {
    expect(cleanSupabaseUrl("https://abc.supabase.co")).toBe("https://abc.supabase.co");
    expect(cleanSupabaseUrl("https://abc.supabase.co/")).toBe("https://abc.supabase.co");
    expect(cleanSupabaseUrl("http://localhost:54321")).toBe("http://localhost:54321");
    for (const bad of ["http://abc.supabase.co", "https://user:pw@abc.supabase.co", "https://abc.supabase.co/x", "https://abc.supabase.co?a=1", "javascript:alert(1)", "ftp://a.b", "//abc.co", "", "  ", "not a url", "https://abc.supabase.co#x"])
      expect(cleanSupabaseUrl(bad)).toBeNull();
    expect(cleanSupabaseUrl(undefined)).toBeNull();
  });
  it("needs both a good address and a plausible key", () => {
    expect(configFrom("https://abc.supabase.co", "eyJhbGciOi.JIUzI1NiIs.signature_x-y")).not.toBeNull();
    expect(configFrom("https://abc.supabase.co", "short")).toBeNull();
    expect(configFrom("https://abc.supabase.co", "has spaces in the key value here")).toBeNull();
    expect(configFrom(undefined, "eyJhbGciOi.JIUzI1NiIs.signature_x-y")).toBeNull();
  });
  it("e-mail check is plain", () => {
    for (const ok of ["a@b.co", "first.last+tag@sub.example.org"]) expect(validEmail(ok)).toBe(true);
    for (const bad of ["", "a", "a@b", "a b@c.de", "@b.co", "a@.co", "a@b..co", 5, null, "a@b.co" + "x".repeat(260)]) expect(validEmail(bad as string)).toBe(false);
  });
  it("a saved sign-in record must be exactly the right shape", () => {
    const good = { email: "a@b.co", userId: "00000000-0000-4000-8000-000000000001", accessToken: "t", refreshToken: "r", expiresAt: 1, lastVersion: 0, lastSyncAt: null, dirty: false, pendingRekey: false };
    expect(parseSession(JSON.stringify(good))).not.toBeNull();
    for (const bad of [null, "x", "[]", JSON.stringify({ ...good, userId: "nope" }), JSON.stringify({ ...good, lastVersion: -1 }), JSON.stringify({ ...good, lastVersion: 1.5 }), JSON.stringify({ ...good, dirty: "yes" }),
      JSON.stringify({ ...good, accessToken: "" }), JSON.stringify({ ...good, expiresAt: "soon" }), JSON.stringify({ ...good, email: undefined })]) expect(parseSession(bad as string | null)).toBeNull();
    const kv = memKv(); kv.m.set(SYNC_KEY, "{broken"); expect(loadSession(kv)).toBeNull();
  });
});

describe("the Supabase client checks what comes back", () => {
  const cfg = { url: "https://p.supabase.co", anonKey: "k".repeat(30) };
  const reply = (status: number, body: unknown) => async () => new Response(typeof body === "string" ? body : JSON.stringify(body), { status });
  it("sends only the headers it should, and never cookies or a referrer", async () => {
    const seen: RequestInit[] = []; const api = makeSupabase(cfg, async (_u, i) => { seen.push(i!); return new Response("[]", { status: 200 }); });
    await api.getState("tok"); const i = seen[0]; const h = i.headers as Record<string, string>;
    expect(h.Authorization).toBe("Bearer tok"); expect(h.apikey).toBe(cfg.anonKey); expect(i.credentials).toBe("omit"); expect(i.referrerPolicy).toBe("no-referrer"); expect(i.redirect).toBe("error"); expect(i.cache).toBe("no-store");
  });
  it("turns a dead network and server trouble into 'offline'", async () => {
    await expect(makeSupabase(cfg, async () => { throw new TypeError("x"); }).getState("t")).rejects.toMatchObject({ code: "offline" });
    for (const s of [502, 503, 504]) await expect(makeSupabase(cfg, reply(s, "<html>")).getState("t")).rejects.toMatchObject({ code: "offline" });
    await expect(makeSupabase(cfg, reply(500, "boom")).getState("t")).rejects.toMatchObject({ code: "server" });
  });
  it("maps Supabase's sign-in errors to plain codes", async () => {
    const cases: Array<[number, unknown, string]> = [[400, { error_code: "invalid_credentials" }, "invalid_credentials"], [400, { msg: "Invalid login credentials" }, "invalid_credentials"],
      [400, { error_code: "email_not_confirmed" }, "email_not_confirmed"], [422, { error_code: "user_already_exists" }, "user_exists"], [422, { msg: "User already registered" }, "user_exists"], [422, { error_code: "weak_password" }, "weak_password"],
      [400, { error_code: "email_address_invalid" }, "bad_email"], [422, { error_code: "signup_disabled" }, "signup_closed"], [429, {}, "rate_limited"], [401, { message: "JWT expired" }, "unauthorized"], [409, {}, "conflict"], [418, {}, "server"]];
    for (const [st, body, code] of cases) await expect(makeSupabase(cfg, reply(st, body)).signIn("a@b.co", "x".repeat(43))).rejects.toMatchObject({ code });
  });
  it("refuses replies that are not the right shape", async () => {
    const good = { access_token: "a.b.c-long-enough", refresh_token: "refresh_token_ok", expires_in: 3600, user: { id: "00000000-0000-4000-8000-000000000001", email: "a@b.co" } };
    await expect(makeSupabase(cfg, reply(200, good)).signIn("a@b.co", "x")).resolves.toMatchObject({ userId: "00000000-0000-4000-8000-000000000001" });
    for (const mut of [{ access_token: 5 }, { refresh_token: "" }, { expires_in: -1 }, { expires_in: "3600" }, { expires_in: 1e12 }, { user: null }, { user: { id: "nope", email: "a@b.co" } }, { user: { id: good.user.id, email: 7 } }])
      await expect(makeSupabase(cfg, reply(200, { ...good, ...mut })).signIn("a@b.co", "x")).rejects.toMatchObject({ code: "bad_reply" });
    const row = { version: 2, blob: "v1." + "A".repeat(16) + "." + "B".repeat(40), updated_at: "2026-01-01T00:00:00Z" };
    await expect(makeSupabase(cfg, reply(200, [row])).getState("t")).resolves.toMatchObject({ version: 2 });
    for (const bad of [{}, [row, row], [{ ...row, version: 0 }], [{ ...row, version: 1.5 }], [{ ...row, blob: "plain" }], [{ ...row, blob: 7 }], [{ ...row, updated_at: 5 }], "text", null])
      await expect(makeSupabase(cfg, reply(200, bad)).getState("t")).rejects.toMatchObject({ code: "bad_reply" });
  });
  it("tells a lost update race apart from a bad request", async () => {
    await expect(makeSupabase(cfg, reply(200, [])).updateState("t", "u", 3, "v1." + "A".repeat(16) + "." + "B".repeat(40))).rejects.toMatchObject({ code: "conflict" });
    await expect(makeSupabase(cfg, reply(409, { code: "23505" })).insertState("t", "u", "x")).rejects.toMatchObject({ code: "conflict" });
  });
  it("signing out never fails, even offline", async () => { await expect(makeSupabase(cfg, async () => { throw new TypeError("x"); }).signOut("t")).resolves.toBeUndefined(); });
  it("the user id in a query is escaped", async () => {
    let seen = ""; const api = makeSupabase(cfg, async (u) => { seen = u; return new Response("[]", { status: 200 }); });
    await api.updateState("t", "a&b=c", 1, "x").catch(() => undefined); expect(seen).toContain("user_id=eq.a%26b%3Dc");
  });
});

// ---------- two devices, one account ----------
const mkState = (over: Partial<PlannerState> = {}): PlannerState => ({ ...fixtureState(), ...over });
interface Dev { c: SyncController; kv: ReturnType<typeof memKv>; keys: ReturnType<typeof memoryKeyStore>; st: { v: PlannerState | null }; time: { t: number } }
function device(server: FakeSupabase, start: PlannerState | null, time = { t: 1_800_000_000_000 }): Dev {
  const kv = memKv(), keys = memoryKeyStore(), st = { v: start };
  const api = makeSupabase({ url: "https://p.supabase.co", anonKey: "k".repeat(30) }, server.fetch, () => time.t);
  const deps: Deps = { api, kv, keys, now: () => time.t, getState: () => st.v, applyState: (s) => { st.v = s; }, kdfIterations: FAST };
  return { c: new SyncController(deps), kv, keys, st, time };
}
const PW = "a long enough password";
const edit = (d: Dev, f: (s: PlannerState) => PlannerState) => { d.st.v = f(d.st.v!); d.c.markDirty(); };
const bump = (s: PlannerState, n = 1): PlannerState => ({ ...s, bank: s.bank + n });
// The scenarios below use the minimum round count so they run quickly; the real count is covered by the crypto tests above and the browser run.

describe("two devices, one account", () => {
  it("first device signs up and uploads; second device signs in and downloads the same data", async () => {
    const srv = new FakeSupabase(); const a = device(srv, mkState()); const b = device(srv, null);
    expect(await a.c.signUp("Me@Example.com", PW)).toBe(true);
    expect(a.c.view()).toMatchObject({ status: "idle", email: "me@example.com", dirty: false, problem: null });
    expect(srv.rows.size).toBe(1);
    expect(await b.c.signIn("me@example.com", PW)).toBe(true);
    expect(b.st.v).toEqual(a.st.v); expect(b.c.view().status).toBe("idle");
    expect(isPlannerState(b.st.v)).toBe(true);
  }, 30000);

  it("the online copy is scrambled: none of the budget's words appear in it", async () => {
    const srv = new FakeSupabase(); const s = mkState(); const a = device(srv, { ...s, goals: [{ ...s.goals[0], name: "UNIQUE-MARKER-GOAL-7731" }, ...s.goals.slice(1)] });
    await a.c.signUp("me@example.com", PW);
    const stored = [...srv.rows.values()][0].blob; expect(stored).not.toContain("UNIQUE-MARKER"); expect(stored).not.toContain("bank");
    const wire = JSON.stringify(srv.log); expect(wire).not.toContain("UNIQUE-MARKER"); expect(wire).not.toContain(PW);
    const signup = srv.log.find((l) => l.path === "/auth/v1/signup")!; expect(JSON.stringify(signup.body)).not.toContain(PW);
    expect((signup.body as { password: string }).password).toHaveLength(43);
  }, 30000);

  it("an edit on one device reaches the other, and neither pushes it back", async () => {
    const srv = new FakeSupabase(); const a = device(srv, mkState()); const b = device(srv, null);
    await a.c.signUp("me@example.com", PW); await b.c.signIn("me@example.com", PW);
    edit(a, (s) => bump(s, 500)); await a.c.syncNow();
    const putsAfterA = srv.log.filter((l) => l.method === "PATCH" || l.method === "POST" && l.path.includes("states")).length;
    await b.c.syncNow(); expect(b.st.v!.bank).toBe(a.st.v!.bank);
    await a.c.syncNow(); await b.c.syncNow();
    expect(srv.log.filter((l) => l.method === "PATCH" || l.method === "POST" && l.path.includes("states")).length).toBe(putsAfterA); // no echo
    expect(srv.rows.values().next().value!.version).toBe(2);
  }, 40000);

  it("a quiet sync sends nothing and downloads nothing", async () => {
    const srv = new FakeSupabase(); const a = device(srv, mkState()); await a.c.signUp("me@example.com", PW);
    const n = srv.log.length; await a.c.syncNow(); await a.c.syncNow();
    const calls = srv.log.slice(n).map((l) => `${l.method} ${l.path}`); expect(calls.every((c) => c.startsWith("GET /rest/v1/states"))).toBe(true);
  }, 30000);

  it("both devices editing the same version asks, and neither choice loses the other silently", async () => {
    const srv = new FakeSupabase(); const a = device(srv, mkState()); const b = device(srv, null);
    await a.c.signUp("me@example.com", PW); await b.c.signIn("me@example.com", PW);
    edit(a, (s) => bump(s, 100)); edit(b, (s) => bump(s, 7));
    await a.c.syncNow(); expect(a.c.view().status).toBe("idle");
    await b.c.syncNow(); expect(b.c.view().status).toBe("conflict"); expect(b.c.view().conflict!.remote.bank).toBe(a.st.v!.bank);
    expect(b.st.v!.bank).toBe(mkState().bank + 7); // this device's data is untouched while waiting
    await b.c.syncNow(); expect(b.c.view().status).toBe("conflict"); // asking again does not decide for them
    await b.c.resolveConflict("keepThisDevice"); expect(b.c.view().status).toBe("idle");
    await a.c.syncNow(); expect(a.st.v!.bank).toBe(mkState().bank + 7);
  }, 40000);

  it("choosing the online copy replaces this device's data and does not push it back", async () => {
    const srv = new FakeSupabase(); const a = device(srv, mkState()); const b = device(srv, null);
    await a.c.signUp("me@example.com", PW); await b.c.signIn("me@example.com", PW);
    edit(a, (s) => bump(s, 100)); edit(b, (s) => bump(s, 7)); await a.c.syncNow(); await b.c.syncNow();
    const v = srv.rows.values().next().value!.version;
    await b.c.resolveConflict("useOnline"); expect(b.st.v).toEqual(a.st.v); expect(b.c.view()).toMatchObject({ status: "idle", dirty: false, conflict: null });
    await b.c.syncNow(); expect(srv.rows.values().next().value!.version).toBe(v);
  }, 40000);

  it("signing in with data on both sides asks first, and identical data just joins", async () => {
    const srv = new FakeSupabase(); const a = device(srv, mkState()); await a.c.signUp("me@example.com", PW);
    const same = device(srv, mkState()); await same.c.signIn("me@example.com", PW); expect(same.c.view().status).toBe("idle");
    const diff = device(srv, bump(mkState(), 9)); await diff.c.signIn("me@example.com", PW); expect(diff.c.view().status).toBe("conflict");
  }, 40000);

  it("being offline keeps edits, and they go up later", async () => {
    const srv = new FakeSupabase(); const a = device(srv, mkState()); await a.c.signUp("me@example.com", PW);
    edit(a, (s) => bump(s, 42)); srv.failNext.push("offline"); await a.c.syncNow();
    expect(a.c.view()).toMatchObject({ status: "offline", dirty: true }); expect(a.st.v!.bank).toBe(mkState().bank + 42);
    await a.c.syncNow(); expect(a.c.view()).toMatchObject({ status: "idle", dirty: false });
    const b = device(srv, null); await b.c.signIn("me@example.com", PW); expect(b.st.v!.bank).toBe(mkState().bank + 42);
  }, 40000);

  it("an edit made while a sync is in flight is not lost", async () => {
    const srv = new FakeSupabase(); const a = device(srv, mkState()); await a.c.signUp("me@example.com", PW);
    edit(a, (s) => bump(s, 10));
    let fired = false; srv.before = (path, method) => { if (!fired && method === "PATCH") { fired = true; edit(a, (s) => bump(s, 5)); } };
    await a.c.syncNow(); expect(a.c.view().dirty).toBe(true); // the second edit is still waiting
    await a.c.syncNow(); expect(a.c.view().dirty).toBe(false);
    const b = device(srv, null); await b.c.signIn("me@example.com", PW); expect(b.st.v!.bank).toBe(mkState().bank + 15);
  }, 40000);

  it("overlapping syncs run one at a time and send a change once", async () => {
    const srv = new FakeSupabase(); const a = device(srv, mkState()); await a.c.signUp("me@example.com", PW);
    edit(a, (s) => bump(s, 3)); await Promise.all([a.c.syncNow(), a.c.syncNow(), a.c.syncNow()]);
    expect(srv.log.filter((l) => l.method === "PATCH").length).toBe(1);
    a.c.requestSync(); a.c.requestSync(); a.c.requestSync(); await a.c.syncNow();
  }, 30000);

  it("losing a race to another device retries instead of overwriting", async () => {
    const srv = new FakeSupabase(); const a = device(srv, mkState()); const b = device(srv, null);
    await a.c.signUp("me@example.com", PW); await b.c.signIn("me@example.com", PW);
    edit(a, (s) => bump(s, 1)); edit(b, (s) => bump(s, 2));
    srv.before = (path, method) => { if (method === "PATCH" && a.c.view().status === "syncing" && !srv.log.some((l) => l.path === "/probe")) { srv.log.push({ method: "x", path: "/probe", auth: null }); void b.c.syncNow(); } };
    await a.c.syncNow(); srv.before = undefined; await b.c.syncNow(); await a.c.syncNow();
    expect(["idle", "conflict"]).toContain(a.c.view().status); expect([a.st.v!.bank, b.st.v!.bank].every((x) => Number.isFinite(x))).toBe(true);
    expect(srv.rows.values().next().value!.version).toBeGreaterThanOrEqual(2);
  }, 40000);

  it("an expired sign-in is renewed by itself", async () => {
    const srv = new FakeSupabase(); const time = { t: 1_800_000_000_000 }; srv.now = () => time.t;
    const a = device(srv, mkState(), time); await a.c.signUp("me@example.com", PW);
    time.t += 2 * 3600_000; edit(a, (s) => bump(s, 4)); await a.c.syncNow();
    expect(a.c.view()).toMatchObject({ status: "idle", dirty: false }); expect(srv.log.some((l) => l.path.startsWith("/auth/v1/token?grant_type=refresh_token") && l.method === "POST" && typeof (l.body as Record<string, unknown>)?.refresh_token === "string")).toBe(true);
  }, 30000);

  it("a sign-in the service has dropped is renewed and the call retried (a device clock can be a little behind)", async () => {
    const srv = new FakeSupabase(); const a = device(srv, mkState()); await a.c.signUp("me@example.com", PW);
    for (const t of srv.access.values()) t.expires = 0; // the service says expired; this device still thinks it is fine
    edit(a, (s) => bump(s, 8)); await a.c.syncNow();
    expect(a.c.view()).toMatchObject({ status: "idle", dirty: false, problem: null });
    expect(srv.log.filter((l) => l.path.startsWith("/auth/v1/token?grant_type=refresh_token")).length).toBe(1);
    const b = device(srv, null); await b.c.signIn("me@example.com", PW); expect(b.st.v!.bank).toBe(mkState().bank + 8);
  }, 40000);

  it("a renewed token is never overwritten by an older copy of the record", async () => {
    const srv = new FakeSupabase(); const a = device(srv, mkState()); await a.c.signUp("me@example.com", PW);
    for (const t of srv.access.values()) t.expires = 0; edit(a, (s) => bump(s, 2)); await a.c.syncNow();
    const stored = JSON.parse(a.kv.m.get(SYNC_KEY)!); expect([...srv.access.keys()].includes(stored.accessToken)).toBe(true);
    edit(a, (s) => bump(s, 3)); await a.c.syncNow(); expect(a.c.view().status).toBe("idle");
  }, 40000);

  it("if the sign-in cannot be renewed it asks for the password and keeps the data", async () => {
    const srv = new FakeSupabase(); const time = { t: 1_800_000_000_000 }; srv.now = () => time.t;
    const a = device(srv, mkState(), time); await a.c.signUp("me@example.com", PW);
    srv.refresh.clear(); time.t += 2 * 3600_000; edit(a, (s) => bump(s, 4)); await a.c.syncNow();
    expect(a.c.view()).toMatchObject({ status: "needsPassword", problem: "unauthorized" }); expect(a.st.v!.bank).toBe(mkState().bank + 4);
    expect(await a.c.unlock(PW)).toBe(true); expect(a.c.view().status).toBe("idle"); expect(srv.rows.values().next().value!.version).toBe(2);
  }, 40000);

  it("a wrong password's message is not wiped by a background sync", async () => {
    const srv = new FakeSupabase(); const a = device(srv, mkState()); await a.c.signUp("me@example.com", PW);
    expect(await a.c.changePassword("wrong current pw", "a brand new password")).toBe(false);
    expect(a.c.view()).toMatchObject({ status: "idle", actionProblem: "invalid_credentials" });
    await a.c.syncNow(); expect(a.c.view()).toMatchObject({ status: "idle", problem: null, actionProblem: "invalid_credentials" });
    expect(await a.c.changePassword(PW, "short")).toBe(false); expect(a.c.view().actionProblem).toBe("weak_password_local");
    expect(await a.c.changePassword(PW, "a brand new password")).toBe(true); expect(a.c.view().actionProblem).toBeNull();
  }, 60000);

  it("losing the saved encryption key asks for the password, and the right one restores sync", async () => {
    const srv = new FakeSupabase(); const a = device(srv, mkState()); await a.c.signUp("me@example.com", PW);
    await a.keys.clear(); await a.c.syncNow(); expect(a.c.view()).toMatchObject({ status: "needsPassword" });
    expect(await a.c.unlock("wrong password here")).toBe(false); expect(a.c.view().actionProblem).toBe("invalid_credentials");
    expect(await a.c.unlock(PW)).toBe(true); expect(a.c.view().status).toBe("idle");
  }, 40000);

  it("a damaged online copy is reported, never loaded, and can be replaced on purpose", async () => {
    const srv = new FakeSupabase(); const a = device(srv, mkState()); const b = device(srv, null);
    await a.c.signUp("me@example.com", PW); await b.c.signIn("me@example.com", PW);
    const row = srv.rows.values().next().value!; const keep = row.blob; row.blob = keep.slice(0, -6) + "AAAAAA"; row.version = 2;
    await b.c.syncNow(); expect(b.c.view()).toMatchObject({ status: "unreadable", problem: "decrypt" }); expect(b.st.v).toEqual(a.st.v);
    await b.c.replaceOnlineCopy(); expect(b.c.view().status).toBe("idle");
    await a.c.syncNow(); expect(a.st.v).toEqual(b.st.v);
  }, 40000);

  it("a copy that decrypts but is not valid data is refused", async () => {
    const srv = new FakeSupabase(); const a = device(srv, mkState()); const b = device(srv, null);
    await a.c.signUp("me@example.com", PW); await b.c.signIn("me@example.com", PW);
    const key = (await b.keys.get())!; srv.rows.values().next().value!.blob = await encryptText('{"hello":"world"}', key, "me@example.com"); srv.rows.values().next().value!.version = 9;
    await b.c.syncNow(); expect(b.c.view()).toMatchObject({ status: "unreadable" }); expect(b.st.v).toEqual(a.st.v);
  }, 40000);

  it("signing out keeps this device's data and forgets the key", async () => {
    const srv = new FakeSupabase(); const a = device(srv, mkState()); await a.c.signUp("me@example.com", PW);
    await a.c.signOut(); expect(a.c.view()).toMatchObject({ status: "signedOut", email: null }); expect(await a.keys.get()).toBeNull(); expect(a.kv.m.has(SYNC_KEY)).toBe(false); expect(a.st.v).not.toBeNull();
    expect(srv.log.some((l) => l.path === "/auth/v1/logout?scope=local" && l.auth)).toBe(true);
    await a.c.syncNow(); expect(srv.log.filter((l) => l.path.startsWith("/rest")).length).toBe(2); // only the sign-up's own two calls
  }, 40000);

  it("signing out on one device does not sign out the other", async () => {
    const srv = new FakeSupabase(); const a = device(srv, mkState()); const b = device(srv, null);
    await a.c.signUp("me@example.com", PW); await b.c.signIn("me@example.com", PW);
    await a.c.signOut(); edit(b, (s) => bump(s, 1)); await b.c.syncNow(); expect(b.c.view().status).toBe("idle");
  }, 40000);

  it("changing the password keeps the data readable, locks out the old password, and signs out other devices", async () => {
    const srv = new FakeSupabase(); const a = device(srv, mkState()); const b = device(srv, null);
    await a.c.signUp("me@example.com", PW); await b.c.signIn("me@example.com", PW);
    expect(await a.c.changePassword("wrong current pw", "a brand new password")).toBe(false);
    expect(await a.c.changePassword(PW, "a brand new password")).toBe(true); expect(a.c.view().status).toBe("idle");
    const c = device(srv, null); expect(await c.c.signIn("me@example.com", PW)).toBe(false);
    expect(await c.c.signIn("me@example.com", "a brand new password")).toBe(true); expect(c.st.v).toEqual(a.st.v);
    edit(b, (s) => bump(s, 1)); await b.c.syncNow(); expect(b.c.view().status).toBe("needsPassword"); // b was signed out
    expect(await b.c.unlock("a brand new password")).toBe(true); expect(b.c.view().status).not.toBe("needsPassword");
  }, 90000);

  it("if the password changes but the re-save fails, the next sync finishes the job", async () => {
    const srv = new FakeSupabase(); const a = device(srv, mkState()); await a.c.signUp("me@example.com", PW);
    let n = 0; srv.before = (path, method) => { if (method === "GET" && path === "/rest/v1/states" && n++ === 0) srv.failNext.push("offline"); };
    expect(await a.c.changePassword(PW, "a brand new password")).toBe(true); // the password did change
    expect(a.c.view()).toMatchObject({ status: "offline", rekeyPending: true });
    const fresh = device(srv, null); expect(await fresh.c.signIn("me@example.com", "a brand new password")).toBe(true);
    expect(fresh.c.view().status).toBe("unreadable"); expect(fresh.st.v).toBeNull(); // the online copy still has the old lock; nothing was loaded
    srv.before = undefined; await a.c.syncNow(); expect(a.c.view()).toMatchObject({ status: "idle", rekeyPending: false });
    await fresh.c.syncNow(); expect(fresh.c.view().status).toBe("idle"); expect(fresh.st.v).toEqual(a.st.v);
  }, 120000);

  it("deleting the account removes the online copy and keeps this device's data", async () => {
    const srv = new FakeSupabase(); const a = device(srv, mkState()); await a.c.signUp("me@example.com", PW);
    expect(await a.c.deleteAccount()).toBe(true); expect(srv.rows.size).toBe(0); expect(a.c.view().status).toBe("signedOut"); expect(a.st.v).not.toBeNull();
    const again = device(srv, null); expect(await again.c.signIn("me@example.com", PW)).toBe(false);
  }, 40000);

  it("sign-up problems are named, not swallowed", async () => {
    const srv = new FakeSupabase(); const a = device(srv, mkState());
    expect(await a.c.signUp("not-an-email", PW)).toBe(false); expect(a.c.view().actionProblem).toBe("bad_email_local");
    expect(await a.c.signUp("me@example.com", "short")).toBe(false); expect(a.c.view().actionProblem).toBe("weak_password_local");
    expect(srv.log.length).toBe(0); // nothing was sent for those
    srv.signupOpen = false; expect(await a.c.signUp("me@example.com", PW)).toBe(false); expect(a.c.view().actionProblem).toBe("signup_closed");
    srv.signupOpen = true; expect(await a.c.signUp("me@example.com", PW)).toBe(true);
    const b = device(srv, mkState()); expect(await b.c.signUp("ME@example.com", PW)).toBe(false); expect(b.c.view().actionProblem).toBe("user_exists");
    srv.failNext.push(429); const c = device(srv, mkState()); expect(await c.c.signUp("x@example.com", PW)).toBe(false); expect(c.c.view().actionProblem).toBe("rate_limited");
    srv.failNext.push("offline"); expect(await c.c.signUp("x@example.com", PW)).toBe(false); expect(c.c.view().actionProblem).toBe("offline");
  }, 90000);

  it("when the project asks for e-mail confirmation, sign-up says so and nothing is uploaded yet", async () => {
    const srv = new FakeSupabase(); srv.confirmEmail = true; const a = device(srv, mkState());
    expect(await a.c.signUp("me@example.com", PW)).toBe(true); expect(a.c.view()).toMatchObject({ status: "signedOut", confirmEmail: true }); expect(srv.rows.size).toBe(0);
  }, 30000);

  it("without settings the feature stays off and does nothing", async () => {
    const kv = memKv(); const c = new SyncController({ api: null, kv, keys: memoryKeyStore(), now: Date.now, getState: () => mkState(), applyState: () => undefined });
    expect(c.view().status).toBe("off"); expect(await c.signIn("a@b.co", PW)).toBe(false); expect(c.view().actionProblem).toBe("not_configured"); await c.syncNow(); c.markDirty(); expect(kv.m.size).toBe(0);
  });

  it("a tampered saved sign-in record is ignored", () => {
    const kv = memKv(); kv.m.set(SYNC_KEY, JSON.stringify({ email: "a@b.co", userId: "nope" }));
    const c = new SyncController({ api: makeSupabase({ url: "https://p.supabase.co", anonKey: "k".repeat(30) }), kv, keys: memoryKeyStore(), now: Date.now, getState: () => null, applyState: () => undefined });
    expect(c.view().status).toBe("signedOut");
  });

  it("a new day on two devices does not cause a conflict (rolling over is not an edit)", async () => {
    const srv = new FakeSupabase(); const a = device(srv, mkState()); const b = device(srv, null);
    await a.c.signUp("me@example.com", PW); await b.c.signIn("me@example.com", PW);
    const rolled = (s: PlannerState) => reducer(s, { type: "rollover", today: "2099-01-01" } as never);
    a.st.v = rolled(a.st.v!); b.st.v = rolled(b.st.v!); // no markDirty: this is not the person's edit
    await a.c.syncNow(); await b.c.syncNow(); expect(a.c.view().status).toBe("idle"); expect(b.c.view().status).toBe("idle");
    edit(a, (s) => bump(s, 1)); await a.c.syncNow(); await b.c.syncNow(); expect(b.st.v).toEqual(a.st.v);
  }, 40000);
});
