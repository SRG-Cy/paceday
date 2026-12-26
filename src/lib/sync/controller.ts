// Runs the sync: signing up and in, deciding what to send or fetch, and keeping the person's data safe if anything goes wrong.
// It has no screen or network code of its own (those are handed in), so it is tested end to end against a stand-in for Supabase.
import type { PlannerState } from "../engine/types";
import { isPlannerState, type KV } from "../store/storage";
import { canonical, decryptText, deriveKeys, encryptText, saltFromEmail } from "./crypto";
import { decide, needsDownload } from "./engine";
import { KDF_ITERATIONS, MAX_BLOB_CHARS, MIN_PASSWORD, normalizeEmail, validEmail } from "./protocol";
import { clearSession, loadSession, saveSession, SYNC_KEY, type KeyStore, type Session } from "./session";
import { SyncError, type AuthSession, type Row, type Supabase, type SyncErrorCode } from "./supabase";

export type Problem = SyncErrorCode | "decrypt" | "weak_password_local" | "bad_email_local" | "no_session";
export type Status = "off" | "signedOut" | "idle" | "syncing" | "offline" | "error" | "conflict" | "needsPassword" | "unreadable";

export interface View {
  status: Status; email: string | null; lastSyncAt: number | null;
  /** Why the last background sync failed. Cleared by the next sync. */
  problem: Problem | null;
  /** Why the person's last sign-up, sign-in, password change or delete failed. Only a new attempt (or signing out) clears it, never a background sync. */
  actionProblem: Problem | null;
  retryAfter?: number;
  /** When status is "conflict": what the online copy holds, so the person can choose. */
  conflict: { remoteUpdatedAt: string; remote: PlannerState } | null;
  /** True when sign-up worked but the project wants the e-mail address confirmed before sign-in. */
  confirmEmail: boolean;
  dirty: boolean;
  /** The password was changed, but the online copy still has to be re-saved (waiting for a connection). */
  rekeyPending: boolean;
}
export interface Deps {
  api: Supabase | null; kv: KV; keys: KeyStore; now: () => number;
  getState: () => PlannerState | null;
  /** Replace this device's data with the online copy. Must not count as an edit. */
  applyState: (s: PlannerState) => void;
  /** Tests only: fewer password-hardening rounds so a test run is quick. Real use always leaves this out. */
  kdfIterations?: number;
}

const REFRESH_MARGIN_MS = 60_000;
type Listener = (v: View) => void;

export class SyncController {
  private d: Deps; private s: Session | null; private listeners = new Set<Listener>();
  private v: View; private seq = 0; private chain: Promise<unknown> = Promise.resolve(); private queued = false;
  private pendingConflict: { row: Row; remote: PlannerState } | null = null;

  constructor(deps: Deps) {
    this.d = deps; this.s = deps.api ? loadSession(deps.kv) : null;
    this.v = { status: !deps.api ? "off" : this.s ? "idle" : "signedOut", email: this.s?.email ?? null, lastSyncAt: this.s?.lastSyncAt ?? null, problem: null, actionProblem: null, conflict: null, confirmEmail: false, dirty: this.s?.dirty ?? false, rekeyPending: this.s?.pendingRekey ?? false };
  }
  view = (): View => this.v;
  subscribe = (fn: Listener) => { this.listeners.add(fn); return () => { this.listeners.delete(fn); }; };
  get signedIn() { return !!this.s; }
  private set(patch: Partial<View>) { this.v = { ...this.v, ...patch }; for (const l of this.listeners) l(this.v); }
  private save(s: Session) { this.s = s; saveSession(this.d.kv, s); this.set({ email: s.email, lastSyncAt: s.lastSyncAt, dirty: s.dirty, rekeyPending: s.pendingRekey }); }
  /** One at a time: two overlapping runs would otherwise send the same change twice. */
  private serial<T>(fn: () => Promise<T>): Promise<T> { const r = this.chain.then(fn, fn); this.chain = r.catch(() => undefined); return r; }

  /**
   * Another open tab shares this device's saved sign-in. Before acting, take its latest version (new token, new edits, signed out),
   * so two tabs never work from different copies of the same record.
   */
  reload() {
    const raw = this.d.kv.getItem(SYNC_KEY);
    if (raw === null) {
      if (this.s) { this.s = null; this.pendingConflict = null; this.set({ status: this.d.api ? "signedOut" : "off", email: null, lastSyncAt: null, problem: null, actionProblem: null, conflict: null, dirty: false, rekeyPending: false }); }
      return;
    }
    const s = loadSession(this.d.kv);
    if (!s) return;
    const changed = !this.s || this.s.accessToken !== s.accessToken || this.s.lastSyncAt !== s.lastSyncAt || this.s.dirty !== s.dirty || this.s.email !== s.email;
    this.s = s;
    if (changed) this.set({ email: s.email, lastSyncAt: s.lastSyncAt, dirty: s.dirty, rekeyPending: s.pendingRekey, ...(this.v.status === "signedOut" ? { status: "idle" as Status } : {}) });
  }

  /** Call whenever the person changes something (not for a new day, and not for data that arrived from sync). */
  markDirty() {
    this.seq++;
    this.reload();
    if (this.s && !this.s.dirty) this.save({ ...this.s, dirty: true });
  }

  // ---- account ----
  private checkCreds(email: string, password: string): Problem | null {
    if (!this.d.api) return "not_configured";
    if (!validEmail(normalizeEmail(email))) return "bad_email_local";
    if (password.length < MIN_PASSWORD) return "weak_password_local";
    return null;
  }
  private fromAuth(a: AuthSession, lastVersion = 0, keep?: Partial<Session>): Session {
    return { email: normalizeEmail(a.email), userId: a.userId, accessToken: a.accessToken, refreshToken: a.refreshToken, expiresAt: a.expiresAt, lastVersion, lastSyncAt: null, dirty: false, pendingRekey: false, ...keep };
  }
  private fail(e: unknown): never | Problem {
    if (e instanceof SyncError) return e.code;
    return "server";
  }

  async signUp(email: string, password: string): Promise<boolean> {
    const bad = this.checkCreds(email, password); if (bad) { this.set({ actionProblem: bad }); return false; }
    return this.serial(async () => {
      const em = normalizeEmail(email); this.set({ status: "syncing", problem: null, actionProblem: null, confirmEmail: false });
      try {
        const k = await deriveKeys(password, await saltFromEmail(em), this.d.kdfIterations ?? KDF_ITERATIONS);
        const r = await this.d.api!.signUp(em, k.authKey);
        if (!r.session) { this.set({ status: "signedOut", confirmEmail: true }); return true; }
        await this.d.keys.set(k.encKey);
        this.save(this.fromAuth(r.session, 0, { dirty: true })); // first sign-up: this device's data is what goes up
        this.set({ status: "idle" });
      } catch (e) { this.set({ status: "signedOut", actionProblem: this.fail(e), retryAfter: e instanceof SyncError ? e.retryAfter : undefined }); return false; }
      await this.run(); return true;
    });
  }
  async signIn(email: string, password: string): Promise<boolean> {
    const bad = this.checkCreds(email, password); if (bad) { this.set({ actionProblem: bad }); return false; }
    return this.serial(async () => {
      const em = normalizeEmail(email); this.set({ status: "syncing", problem: null, actionProblem: null, confirmEmail: false });
      try {
        const k = await deriveKeys(password, await saltFromEmail(em), this.d.kdfIterations ?? KDF_ITERATIONS);
        const a = await this.d.api!.signIn(em, k.authKey);
        await this.d.keys.set(k.encKey);
        const prev = this.s && this.s.userId === a.userId ? this.s : null; // same account again: keep what we knew
        this.save(this.fromAuth(a, prev?.lastVersion ?? 0, { dirty: prev?.dirty ?? this.d.getState() !== null, lastSyncAt: prev?.lastSyncAt ?? null }));
        this.set({ status: "idle" });
      } catch (e) { this.set({ status: this.s ? "needsPassword" : "signedOut", actionProblem: this.fail(e), retryAfter: e instanceof SyncError ? e.retryAfter : undefined }); return false; }
      await this.run(); return true;
    });
  }
  /** The browser lost the encryption key (cleared site data, or the key could not be read). The password gets it back. */
  async unlock(password: string): Promise<boolean> {
    if (!this.s) return false;
    const email = this.s.email;
    const keep = this.s;
    void keep;
    return this.signIn(email, password);
  }
  async signOut(): Promise<void> {
    const s = this.s; this.pendingConflict = null;
    this.s = null; clearSession(this.d.kv); await this.d.keys.clear();
    this.set({ status: this.d.api ? "signedOut" : "off", email: null, lastSyncAt: null, problem: null, actionProblem: null, conflict: null, confirmEmail: false, dirty: false, rekeyPending: false });
    if (s && this.d.api) await this.d.api.signOut(s.accessToken, "local");
  }
  async deleteAccount(): Promise<boolean> {
    if (!this.s || !this.d.api) return false;
    return this.serial(async () => {
      try {
        await this.authed((t) => this.d.api!.deleteAccount(t));
      } catch (e) { this.set({ actionProblem: this.fail(e) }); return false; }
      this.s = null; clearSession(this.d.kv); await this.d.keys.clear(); this.pendingConflict = null;
      this.set({ status: "signedOut", email: null, lastSyncAt: null, problem: null, actionProblem: null, conflict: null, dirty: false, rekeyPending: false });
      return true;
    });
  }
  async changePassword(current: string, next: string): Promise<boolean> {
    if (!this.s || !this.d.api) return false;
    if (next.length < MIN_PASSWORD) { this.set({ actionProblem: "weak_password_local" }); return false; }
    return this.serial(async () => {
      const s0 = this.s!; const was = this.v.status; this.set({ status: "syncing", problem: null, actionProblem: null });
      try {
        const salt = await saltFromEmail(s0.email);
        const old = await deriveKeys(current, salt, this.d.kdfIterations ?? KDF_ITERATIONS);
        const a = await this.d.api!.signIn(s0.email, old.authKey); // proves the current password
        const fresh = await deriveKeys(next, salt, this.d.kdfIterations ?? KDF_ITERATIONS);
        await this.d.api!.updatePassword(a.accessToken, fresh.authKey);
        await this.d.keys.set(fresh.encKey);
        const again = await this.d.api!.signIn(s0.email, fresh.authKey);
        await this.d.api!.signOut(again.accessToken, "others"); // other devices still hold the old key: sign them out
        this.save({ ...this.fromAuth(again, s0.lastVersion, { lastSyncAt: s0.lastSyncAt, dirty: s0.dirty }), pendingRekey: true });
      } catch (e) { this.set({ status: was === "syncing" ? "idle" : was, actionProblem: this.fail(e) }); return false; }
      await this.run(); return true; // the password changed; if the re-save is still waiting, view().rekeyPending says so
    });
  }

  // ---- syncing ----
  syncNow(): Promise<void> { return this.serial(() => this.run()); }
  /** Asks for another run after the current one, without stacking more than one. */
  requestSync(): void { if (this.queued) return; this.queued = true; void this.serial(async () => { this.queued = false; await this.run(); }); }

  private async fresh(s: Session, force = false): Promise<Session> {
    if (!force && s.expiresAt - REFRESH_MARGIN_MS > this.d.now()) return s;
    const a = await this.d.api!.refresh(s.refreshToken);
    const n = { ...this.s!, accessToken: a.accessToken, refreshToken: a.refreshToken, expiresAt: a.expiresAt, userId: a.userId };
    this.save(n); return n;
  }
  /** Runs a call with the current sign-in. If the service says it has expired (this device's clock can be a little off), renews it once and tries again. */
  private async authed<T>(fn: (token: string) => Promise<T>): Promise<T> {
    const s = await this.fresh(this.s!);
    try { return await fn(s.accessToken); }
    catch (e) {
      if (!(e instanceof SyncError) || e.code !== "unauthorized") throw e;
      const n = await this.fresh(this.s!, true); // if this is refused too, the error goes up and the person is asked for the password
      return fn(n.accessToken);
    }
  }
  /** Change fields of the current sign-in record, never overwriting a newer token with an older one. */
  private upd(patch: Partial<Session>) { this.save({ ...this.s!, ...patch }); }

  private async run(): Promise<void> {
    if (!this.d.api) return;
    this.reload();
    if (!this.s) return;
    const key = await this.d.keys.get();
    if (!key) { this.set({ status: "needsPassword", problem: "no_session" }); return; }
    if (this.v.status === "conflict" && this.pendingConflict) return; // waiting for the person's choice
    this.set({ status: "syncing", problem: null, retryAfter: undefined });
    try {
      for (let attempt = 0; attempt < 4; attempt++) {
        await this.fresh(this.s!);
        const seq = this.seq;
        const local = this.d.getState();
        const row = await this.authed((t) => this.d.api!.getState(t));
        const s = this.s!;
        const email = s.email;
        const uid = s.userId;

        if (s.pendingRekey && local) { if (await this.pushLocal(s, key, row, local, seq, true)) continue; this.done(); return; }

        // Which online version, if any, must be read to decide?
        let remote: PlannerState | null = null;
        const localText = local ? canonical(local) : null;
        if (row && (local === null || needsDownload({ serverEmpty: false, serverVersion: row.version, lastVersion: s.lastVersion, localChanged: s.dirty }))) {
          let text: string;
          try { text = await decryptText(row.blob, key, email); } catch { this.set({ status: "unreadable", problem: "decrypt" }); return; }
          let parsed: unknown; try { parsed = JSON.parse(text); } catch { parsed = null; }
          if (!isPlannerState(parsed)) { this.set({ status: "unreadable", problem: "decrypt" }); return; }
          remote = parsed;
        }
        if (!local) { // a new device with nothing yet
          if (row && remote) { this.pull(s, row, remote, seq); this.done(); return; }
          this.save({ ...s, lastSyncAt: this.d.now() }); this.done(); return;
        }
        const action = decide({ serverEmpty: !row, serverVersion: row?.version ?? 0, lastVersion: s.lastVersion, localChanged: s.dirty, sameAsLocal: remote ? canonical(remote) === localText : undefined });
        if (action === "nothing") { this.upd({ lastSyncAt: this.d.now() }); this.done(); return; }
        if (action === "adopt") { this.upd({ lastVersion: row!.version, lastSyncAt: this.d.now(), dirty: this.seq === seq ? false : s.dirty }); this.done(); return; }
        if (action === "pull") { if (this.seq !== seq) continue; this.pull(s, row!, remote!, seq); this.done(); return; }
        if (action === "conflict") {
          this.pendingConflict = { row: row!, remote: remote! };
          this.set({ status: "conflict", problem: null, conflict: { remoteUpdatedAt: row!.updatedAt, remote: remote! } }); return;
        }
        // push
        if (await this.pushLocal(s, key, row, local, seq, false)) continue;
        this.done(); void uid; return;
      }
      this.set({ status: "error", problem: "conflict" });
    } catch (e) {
      const code = this.fail(e);
      if (code === "offline") this.set({ status: "offline", problem: null });
      else if (code === "unauthorized") { this.set({ status: "needsPassword", problem: "unauthorized" }); }
      else this.set({ status: "error", problem: code, retryAfter: e instanceof SyncError ? e.retryAfter : undefined });
    }
  }
  private done() { if (this.v.status === "syncing") this.set({ status: "idle", problem: null }); }

  private pull(s: Session, row: Row, remote: PlannerState, seq: number) {
    this.d.applyState(remote);
    this.pendingConflict = null;
    this.upd({ lastVersion: row.version, lastSyncAt: this.d.now(), dirty: this.seq === seq ? false : true, pendingRekey: false }); void s;
    this.set({ conflict: null });
  }
  /** Returns true when it lost a race and should look again. */
  private async pushLocal(s: Session, key: CryptoKey, row: Row | null, local: PlannerState, seq: number, rekey: boolean): Promise<boolean> {
    const blob = await encryptText(canonical(local), key, s.email);
    if (blob.length > MAX_BLOB_CHARS) throw new SyncError("too_large"); // nothing is sent; the caller shows "too big to sync"
    try {
      const saved = await this.authed((t) => (row ? this.d.api!.updateState(t, s.userId, row.version, blob) : this.d.api!.insertState(t, s.userId, blob)));
      this.pendingConflict = null;
      this.upd({ lastVersion: saved.version, lastSyncAt: this.d.now(), dirty: this.seq === seq ? false : true, pendingRekey: rekey ? false : s.pendingRekey });
      this.set({ conflict: null });
      return false;
    } catch (e) { if (e instanceof SyncError && e.code === "conflict") return true; throw e; }
  }

  // ---- the person's choice when both sides changed ----
  async resolveConflict(choice: "useOnline" | "keepThisDevice"): Promise<void> {
    return this.serial(async () => {
      if (!this.s || !this.d.api) return;
      const key = await this.d.keys.get(); if (!key) { this.set({ status: "needsPassword", problem: "no_session" }); return; }
      this.set({ status: "syncing", problem: null });
      try {
        await this.fresh(this.s);
        const seq = this.seq;
        const row = await this.authed((t) => this.d.api!.getState(t));
        const s = this.s!;
        if (choice === "useOnline") {
          if (!row) { this.pendingConflict = null; this.set({ conflict: null }); this.done(); return; }
          const text = await decryptText(row.blob, key, s.email); const parsed = JSON.parse(text) as unknown;
          if (!isPlannerState(parsed)) { this.set({ status: "unreadable", problem: "decrypt" }); return; }
          this.pull(s, row, parsed, seq); this.done(); return;
        }
        const local = this.d.getState(); if (!local) { this.done(); return; }
        for (let i = 0; i < 3; i++) {
          const r = i === 0 ? row : await this.authed((t) => this.d.api!.getState(t));
          if (!(await this.pushLocal(s, key, r, local, seq, false))) { this.done(); return; }
        }
        this.set({ status: "error", problem: "conflict" });
      } catch (e) { const code = this.fail(e); this.set({ status: code === "offline" ? "offline" : "error", problem: code === "offline" ? null : code }); }
    });
  }
  /** The online copy cannot be read (damaged, or saved with another password): replace it with this device's data. */
  async replaceOnlineCopy(): Promise<void> {
    this.pendingConflict = null; this.set({ conflict: null });
    return this.resolveConflict("keepThisDevice");
  }
}
