// Attacks on sync: a hostile or compromised service, swapped or replayed data, leaks, and garbage replies.
import * as fc from "fast-check";
import { describe, expect, it, vi } from "vitest";
import { canonical, decryptText, deriveKeys, encryptText, saltFromEmail, toB64u } from "../src/lib/sync/crypto";
import { SyncController } from "../src/lib/sync/controller";
import { loadSession, memoryKeyStore, parseSession, SYNC_KEY } from "../src/lib/sync/session";
import { makeSupabase } from "../src/lib/sync/supabase";
import { isPlannerState, type KV } from "../src/lib/store/storage";
import type { PlannerState } from "../src/lib/engine/types";
import { FakeSupabase } from "./fixtures/fakeSupabase";
import { fixtureState } from "./fixtures/plannerFixture";

const FAST = 100_000, PW = "a long enough password", URL0 = "https://p.supabase.co";
const memKv = (): KV & { m: Map<string, string> } => { const m = new Map<string, string>(); return { m, getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v), removeItem: (k) => void m.delete(k) }; };
type F = (input: string, init?: RequestInit) => Promise<Response>;
function device(f: { cur: F }, start: PlannerState | null, urls?: string[]) {
  const kv = memKv(), keys = memoryKeyStore(), st = { v: start };
  const api = makeSupabase({ url: URL0, anonKey: "k".repeat(30) }, (i, o) => { urls?.push(i); return f.cur(i, o); });
  const c = new SyncController({ api, kv, keys, now: Date.now, getState: () => st.v, applyState: (s) => { st.v = s; }, kdfIterations: FAST });
  return { c, kv, keys, st };
}
const bump = (s: PlannerState, n = 1): PlannerState => ({ ...s, bank: s.bank + n });
const withSrv = () => { const srv = new FakeSupabase(); return { srv, f: { cur: srv.fetch as F } }; };

describe("a hostile or compromised service", () => {
  it("cannot swap one account's saved copy into another's: it will not load", async () => {
    const { srv, f } = withSrv();
    const a = device(f, fixtureState()); await a.c.signUp("alice@example.com", PW);
    const b = device(f, bump(fixtureState(), 999)); await b.c.signUp("bob@example.com", PW);
    const rows = [...srv.rows.values()]; const [ra, rb] = rows; const copy = ra.blob; ra.blob = rb.blob; rb.blob = copy; ra.version += 1; rb.version += 1;
    const before = JSON.stringify(a.st.v); await a.c.syncNow();
    expect(a.c.view()).toMatchObject({ status: "unreadable", problem: "decrypt" }); expect(JSON.stringify(a.st.v)).toBe(before);
  }, 30000);

  it("cannot make this device go back to an older copy without asking", async () => {
    const { srv, f } = withSrv();
    const a = device(f, fixtureState()); await a.c.signUp("me@example.com", PW);
    const old = [...srv.rows.values()][0].blob;
    a.st.v = bump(a.st.v!, 5); a.c.markDirty(); await a.c.syncNow(); a.st.v = bump(a.st.v!, 5); a.c.markDirty(); await a.c.syncNow();
    const row = [...srv.rows.values()][0]; expect(row.version).toBe(3);
    row.blob = old; row.version = 1; // the service now serves the very first copy again
    const keep = JSON.stringify(a.st.v); await a.c.syncNow();
    expect(a.c.view().status).toBe("conflict"); expect(JSON.stringify(a.st.v)).toBe(keep);
  }, 30000);

  it("KNOWN LIMIT: a service that serves an old copy under a higher version number cannot be told apart from a real update", async () => {
    // The service cannot read or change your data, but it can keep old copies and hand one back. Nothing here can prove which copy is newest
    // without a trusted counter. Sign out and in again, or compare against a backup file, if you suspect it. The README says the same.
    const { srv, f } = withSrv();
    const a = device(f, fixtureState()); const b = device(f, null);
    await a.c.signUp("me@example.com", PW); await b.c.signIn("me@example.com", PW);
    const old = [...srv.rows.values()][0].blob;
    a.st.v = bump(a.st.v!, 5); a.c.markDirty(); await a.c.syncNow();
    const row = [...srv.rows.values()][0]; row.blob = old; row.version = 9;
    await b.c.syncNow(); expect(b.c.view().status).toBe("idle"); expect(b.st.v!.bank).toBe(fixtureState().bank); // accepted
  }, 30000);

  it("a damaged or foreign blob never reaches the data, however it is damaged", async () => {
    const { srv, f } = withSrv();
    const a = device(f, fixtureState()); const b = device(f, null); await a.c.signUp("me@example.com", PW); await b.c.signIn("me@example.com", PW);
    const good = [...srv.rows.values()][0].blob; const mine = JSON.stringify(b.st.v);
    const damaged = [good.slice(0, 20) + (good[20] === "A" ? "B" : "A") + good.slice(21), good.slice(0, -2), good + "AA", "v1." + "A".repeat(16) + "." + "A".repeat(60), good.replace(/^v1\./, "v2.")];
    let v = 10;
    for (const blob of damaged) {
      const row = [...srv.rows.values()][0]; row.blob = blob; row.version = ++v;
      await b.c.syncNow(); expect(["unreadable", "error"]).toContain(b.c.view().status); expect(JSON.stringify(b.st.v)).toBe(mine);
    }
  }, 40000);

  it("a prototype-pollution payload inside a valid copy does not touch Object.prototype", async () => {
    const { srv, f } = withSrv();
    const a = device(f, fixtureState()); await a.c.signUp("me@example.com", PW);
    const key = (await a.keys.get())!;
    const evil = JSON.stringify(fixtureState()).replace("{", '{"__proto__":{"polluted":"yes"},"constructor":{"prototype":{"polluted2":"yes"}},');
    const row = [...srv.rows.values()][0]; row.blob = await encryptText(evil, key, "me@example.com"); row.version = 5;
    const b = device(f, null); await b.c.signIn("me@example.com", PW);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined(); expect(({} as Record<string, unknown>).polluted2).toBeUndefined();
    void b;
  }, 30000);

  it("a copy with absurd or malformed values inside is refused whole, even though it decrypts", async () => {
    const { srv, f } = withSrv();
    const a = device(f, fixtureState()); await a.c.signUp("me@example.com", PW); const key = (await a.keys.get())!;
    const base = fixtureState();
    const bad: unknown[] = [{ ...base, bank: 1e300 }, { ...base, bank: 1.5 }, { ...base, homeCurrency: "XXX" }, { ...base, transactions: [{ id: 1 }] }, { ...base, pay: null }, { ...base, goals: [{ ...base.goals[0], image: "javascript:alert(1)" }] }, [], null, "text", 5];
    let v = 10; const mine = JSON.stringify(a.st.v);
    for (const s of bad) { const row = [...srv.rows.values()][0]; row.blob = await encryptText(JSON.stringify(s), key, "me@example.com"); row.version = ++v; await a.c.syncNow(); expect(a.c.view().status).toBe("unreadable"); expect(JSON.stringify(a.st.v)).toBe(mine); }
  }, 40000);

  it("a service that never answers is treated as offline, not waited on forever", async () => {
    const hang: F = (_i, o) => new Promise((_res, rej) => { o?.signal?.addEventListener("abort", () => rej(new DOMException("aborted", "AbortError"))); });
    const t0 = Date.now(); await expect(makeSupabase({ url: URL0, anonKey: "k".repeat(30) }, hang, Date.now, 60).getState("t")).rejects.toMatchObject({ code: "offline" });
    expect(Date.now() - t0).toBeLessThan(2000);
  });

  it("an oversized reply is refused", async () => {
    const huge = JSON.stringify([{ version: 1, blob: "v1." + "A".repeat(16) + "." + "B".repeat(9 * 1024 * 1024), updated_at: "2026-01-01T00:00:00Z" }]);
    await expect(makeSupabase({ url: URL0, anonKey: "k".repeat(30) }, async () => new Response(huge, { status: 200 })).getState("t")).rejects.toMatchObject({ code: "bad_reply" });
  });
});

describe("garbage from the service never damages the data or crashes the app", () => {
  const garbage = fc.oneof(fc.jsonValue(), fc.string(), fc.constant(null), fc.constant("<html>502</html>"), fc.constant(""), fc.array(fc.jsonValue(), { maxLength: 4 }),
    fc.record({ access_token: fc.jsonValue(), refresh_token: fc.jsonValue(), expires_in: fc.jsonValue(), user: fc.jsonValue() }),
    fc.array(fc.record({ version: fc.jsonValue(), blob: fc.jsonValue(), updated_at: fc.jsonValue() }), { maxLength: 3 }));
  const statuses = fc.constantFrom(200, 200, 200, 201, 204, 400, 401, 403, 404, 409, 422, 429, 500, 502, 503);
  it("every operation survives random replies, and the data is untouched", async () => {
    await fc.assert(fc.asyncProperty(fc.array(fc.tuple(statuses, garbage), { minLength: 1, maxLength: 12 }), async (plan) => {
      const { srv, f } = withSrv(); const a = device(f, fixtureState()); await a.c.signUp("me@example.com", PW);
      const mine = canonical(a.st.v); let i = 0;
      f.cur = async () => { const [st, body] = plan[i++ % plan.length]; return new Response(st === 204 ? null : typeof body === "string" ? body : JSON.stringify(body), { status: st }); };
      a.c.markDirty();
      await a.c.syncNow(); await a.c.syncNow(); await a.c.resolveConflict("useOnline"); await a.c.resolveConflict("keepThisDevice"); await a.c.changePassword(PW, "another long password"); await a.c.replaceOnlineCopy();
      expect(canonical(a.st.v)).toBe(mine); expect(isPlannerState(a.st.v)).toBe(true);
      const raw = a.kv.m.get(SYNC_KEY); expect(raw === undefined || parseSession(raw) !== null).toBe(true);
      expect(["idle", "syncing", "offline", "error", "conflict", "needsPassword", "unreadable", "signedOut"]).toContain(a.c.view().status);
      void srv;
    }), { numRuns: 60 });
  }, 120000);

  it("random replies to sign-in and sign-up never leave a half-made session behind", async () => {
    await fc.assert(fc.asyncProperty(fc.array(fc.tuple(statuses, garbage), { minLength: 1, maxLength: 6 }), async (plan) => {
      const f = { cur: (async () => new Response("{}", { status: 200 })) as F }; let i = 0;
      f.cur = async () => { const [st, body] = plan[i++ % plan.length]; return new Response(st === 204 ? null : typeof body === "string" ? body : JSON.stringify(body), { status: st }); };
      const a = device(f, fixtureState()); await a.c.signUp("me@example.com", PW); await a.c.signIn("me@example.com", PW);
      const raw = a.kv.m.get(SYNC_KEY); expect(raw === undefined || parseSession(raw) !== null).toBe(true);
      if (a.c.view().status === "idle" || a.c.view().email) expect(loadSession(a.kv)).not.toBeNull();
    }), { numRuns: 60 });
  }, 120000);
});

describe("nothing leaks", () => {
  it("only the configured project is ever contacted, and the password, key and plaintext never appear in any request", async () => {
    const { srv, f } = withSrv(); const urls: string[] = [];
    const s = fixtureState(); const a = device(f, { ...s, goals: [{ ...s.goals[0], name: "ULTRA-SECRET-GOAL-NAME" }, ...s.goals.slice(1)] }, urls);
    await a.c.signUp("me@example.com", PW); a.st.v = bump(a.st.v!, 4); a.c.markDirty(); await a.c.syncNow();
    await a.c.changePassword(PW, "another long password"); await a.c.syncNow(); await a.c.signOut();
    expect(urls.length).toBeGreaterThan(5); expect(urls.every((u) => u.startsWith(URL0 + "/"))).toBe(true);
    const wire = JSON.stringify(srv.log) + JSON.stringify([...srv.rows.values()]);
    for (const secret of [PW, "another long password", "ULTRA-SECRET-GOAL-NAME"]) expect(wire).not.toContain(secret);
    // the encryption key stays on the device; the sign-in key goes only to the sign-in service, never to the database
    const k = await deriveKeys(PW, await saltFromEmail("me@example.com"), FAST, true);
    const rawEnc = toB64u(new Uint8Array(await crypto.subtle.exportKey("raw", k.encKey)));
    expect(wire).not.toContain(rawEnc); expect(wire).not.toContain(rawEnc.slice(0, 20));
    expect(JSON.stringify(srv.log.filter((l) => l.path.startsWith("/rest")))).not.toContain(k.authKey);
    expect(JSON.stringify(srv.log.filter((l) => l.path.startsWith("/auth/v1/signup")))).toContain(k.authKey); // and it really is what the sign-in service receives
  }, 40000);

  it("every request carries no cookies and no referrer", async () => {
    const { srv, f } = withSrv(); const seen: RequestInit[] = []; const a = device({ cur: (i, o) => { seen.push(o!); return srv.fetch(i, o); } }, fixtureState());
    await a.c.signUp("me@example.com", PW); await a.c.syncNow(); void f;
    expect(seen.length).toBeGreaterThan(2); for (const o of seen) { expect(o.credentials).toBe("omit"); expect(o.referrerPolicy).toBe("no-referrer"); expect(o.redirect).toBe("error"); }
  }, 30000);

  it("the saved sign-in record holds neither the password nor either derived key", async () => {
    const { f } = withSrv(); const a = device(f, fixtureState()); await a.c.signUp("me@example.com", PW);
    const k = await deriveKeys(PW, await saltFromEmail("me@example.com"), FAST); const rec = a.kv.m.get(SYNC_KEY)!;
    expect(rec).not.toContain(PW); expect(rec).not.toContain(k.authKey); expect(Object.keys(JSON.parse(rec)).sort()).toEqual(["accessToken", "dirty", "email", "expiresAt", "lastSyncAt", "lastVersion", "pendingRekey", "refreshToken", "userId"]);
    expect((await a.keys.get())!.extractable).toBe(false);
  }, 30000);

  it("a different account's blob copied in cannot be read even with the right password for the other account", async () => {
    const k1 = await deriveKeys(PW, await saltFromEmail("alice@example.com"), FAST); const blob = await encryptText("alice data", k1.encKey, "alice@example.com");
    await expect(decryptText(blob, k1.encKey, "mallory@example.com")).rejects.toThrow();
  });
});

describe("edits, races and limits that the first set of tests missed", () => {
  it("an edit typed while a newer online copy is being opened is never overwritten by it", async () => {
    const { srv, f } = withSrv();
    const a = device(f, fixtureState()); const b = device(f, null);
    await a.c.signUp("me@example.com", PW); await b.c.signIn("me@example.com", PW);
    a.st.v = bump(a.st.v!, 10); a.c.markDirty(); await a.c.syncNow(); // the online copy moves ahead of device b
    expect([...srv.rows.values()][0].version).toBe(2);
    const typed = bump(b.st.v!, 77); let fired = false;
    const orig = crypto.subtle.decrypt.bind(crypto.subtle);
    const spy = vi.spyOn(crypto.subtle, "decrypt").mockImplementation(async (...args: Parameters<typeof orig>) => {
      const out = await orig(...args);
      if (!fired) { fired = true; b.st.v = typed; b.c.markDirty(); } // the person types while the copy is being decrypted
      return out;
    });
    try { await b.c.syncNow(); } finally { spy.mockRestore(); }
    expect(fired).toBe(true);
    expect(b.st.v!.bank).toBe(typed.bank); // the edit is still there
    expect(b.c.view().status).toBe("conflict"); // and the person is asked, not silently overruled
  }, 30000);

  it("a copy too big to sync says so, and nothing is sent", async () => {
    const { srv, f } = withSrv();
    const a = device(f, fixtureState()); await a.c.signUp("me@example.com", PW);
    const writesBefore = srv.log.filter((l) => l.method !== "GET" && l.path.startsWith("/rest")).length;
    a.st.v = { ...a.st.v!, goals: [{ ...a.st.v!.goals[0], name: "x".repeat(7_000_000) }, ...a.st.v!.goals.slice(1)] };
    a.c.markDirty(); await a.c.syncNow();
    expect(a.c.view()).toMatchObject({ status: "error", problem: "too_large" });
    expect(srv.log.filter((l) => l.method !== "GET" && l.path.startsWith("/rest")).length).toBe(writesBefore);
    expect([...srv.rows.values()][0].version).toBe(1);
    a.st.v = fixtureState(); a.c.markDirty(); await a.c.syncNow(); // shrinking it again recovers by itself
    expect(a.c.view()).toMatchObject({ status: "idle", problem: null });
  }, 60000);

  it("signing out on one device leaves every other device signed in", async () => {
    const { srv, f } = withSrv();
    const a = device(f, fixtureState()); const b = device(f, null);
    await a.c.signUp("me@example.com", PW); await b.c.signIn("me@example.com", PW);
    await a.c.signOut();
    expect(srv.log.some((l) => l.path === "/auth/v1/logout?scope=local")).toBe(true);
    expect(srv.log.some((l) => l.path.startsWith("/auth/v1/logout") && !l.path.endsWith("scope=local"))).toBe(false);
    await b.c.syncNow(); expect(b.c.view()).toMatchObject({ status: "idle", problem: null });
  }, 30000);

  it("the current password is checked before a new one is set, and a wrong one changes nothing anywhere", async () => {
    const { srv, f } = withSrv();
    const a = device(f, fixtureState()); await a.c.signUp("me@example.com", PW);
    const calls = () => srv.log.filter((l) => l.path.startsWith("/auth/v1/user") && l.method !== "GET").length;
    const before = calls();
    expect(await a.c.changePassword("not the password!!", "a brand new password")).toBe(false);
    expect(calls()).toBe(before); // the service was never asked to change the password
    expect(a.c.view().actionProblem).toBe("invalid_credentials");
    const b = device(f, null); await b.c.signIn("me@example.com", PW); expect(b.c.view().status).toBe("idle"); // the old password still works
  }, 30000);
});
