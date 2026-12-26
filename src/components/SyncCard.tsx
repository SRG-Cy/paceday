"use client";
import { useState, type FormEvent } from "react";
import { MIN_PASSWORD } from "../lib/sync/protocol";
import type { Problem, View } from "../lib/sync/controller";
import { useApp } from "../lib/store/AppProvider";
import { Btn, Card, Field, fmtDate, inputCls } from "./ui";

const PROBLEMS: Partial<Record<Problem, string>> = {
  invalid_credentials: "That e-mail and password do not match. Check both and try again.",
  email_not_confirmed: "Confirm your e-mail first: open the message Supabase sent you, then sign in.",
  user_exists: "There is already an account for that e-mail. Sign in instead.",
  weak_password: "That password was refused. Use a longer one.",
  weak_password_local: `Use a password of at least ${MIN_PASSWORD} characters. It protects your data, and it cannot be reset.`,
  bad_email: "That does not look like a valid e-mail address.",
  bad_email_local: "That does not look like a valid e-mail address.",
  signup_closed: "This sync project is not accepting new accounts.",
  rate_limited: "Too many tries. Wait a minute and try again.",
  unauthorized: "Your sign-in ran out. Enter your password to continue.",
  offline: "Cannot reach the sync service. Your changes are safe on this device and will go up when you are back online.",
  decrypt: "The online copy cannot be read with this password. It may be damaged, or saved under a different password.",
  too_large: "Your data is too big to sync. Remove some goal pictures and try again.",
  conflict: "Could not finish because another device kept saving at the same time. Try again.",
  bad_reply: "The sync service sent something unexpected, so nothing was changed.",
  server: "The sync service had a problem. Try again in a moment.",
  not_configured: "Sync is not set up in this copy of Paceday.",
  no_session: "Enter your password to unlock sync on this device.",
};
const why = (p: Problem | null) => (p ? PROBLEMS[p] ?? "Something went wrong." : null);

/** The e-mail and password form, shared by Settings and the first-run screen. */
export function SyncSignIn({ onDone, compact = false }: { onDone?: () => void; compact?: boolean }) {
  const { sync } = useApp();
  const { ctl, view } = sync;
  const [mode, setMode] = useState<"in" | "up">("in");
  const [email, setEmail] = useState(""), [pw, setPw] = useState(""), [pw2, setPw2] = useState("");
  const [busy, setBusy] = useState(false), [mismatch, setMismatch] = useState(false);
  if (!ctl) return null;
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setMismatch(false);
    if (mode === "up" && pw !== pw2) { setMismatch(true); return; }
    setBusy(true);
    const ok = mode === "up" ? await ctl.signUp(email, pw) : await ctl.signIn(email, pw);
    setBusy(false);
    if (ok) { setPw(""); setPw2(""); onDone?.(); }
  };
  const msg = mismatch ? "The two passwords are not the same." : why(view.actionProblem);
  return (
    <form onSubmit={submit} className="space-y-3" noValidate>
      {!compact && <p className="text-sm text-zinc-600 dark:text-zinc-400">{mode === "in" ? "Sign in to bring your data here and keep devices in step." : "Make an account to keep an encrypted copy online and use Paceday on more than one device."}</p>}
      <Field label="E-mail"><input type="email" autoComplete="username" inputMode="email" className={inputCls} value={email} onChange={(e) => setEmail(e.target.value)} /></Field>
      <Field label="Password"><input type="password" autoComplete={mode === "up" ? "new-password" : "current-password"} className={inputCls} value={pw} onChange={(e) => setPw(e.target.value)} /></Field>
      {mode === "up" && <Field label="Password again"><input type="password" autoComplete="new-password" className={inputCls} value={pw2} onChange={(e) => setPw2(e.target.value)} /></Field>}
      {mode === "up" && (
        <p className="rounded-2xl bg-amber-100 px-3 py-2 text-sm text-amber-900">
          Your password also locks your data. Paceday cannot reset it, and nobody else can read your data without it. If you forget it, you can still start again and restore from a backup file.
        </p>
      )}
      {msg && <p role="alert" className="text-sm text-red-700 dark:text-red-300">{msg}{view.retryAfter ? ` (about ${view.retryAfter} seconds)` : ""}</p>}
      {view.confirmEmail && <p role="status" className="text-sm">Account made. Open the e-mail Supabase sent you and confirm it, then sign in here.</p>}
      <div className="flex flex-wrap items-center gap-2">
        <button type="submit" className="btn btn-solid" disabled={busy}>{busy ? "Working…" : mode === "in" ? "Sign in" : "Create account"}</button>
        <Btn variant="ghost" onClick={() => { setMode(mode === "in" ? "up" : "in"); setMismatch(false); }}>{mode === "in" ? "I do not have an account" : "I already have an account"}</Btn>
      </div>
      {busy && <p role="status" className="text-xs text-zinc-500 dark:text-zinc-400">Locking your password takes a moment on purpose.</p>}
    </form>
  );
}

function ConflictBox({ view }: { view: View }) {
  const { sync, fmt } = useApp();
  const c = view.conflict!; const r = c.remote;
  return (
    <div role="alert" className="space-y-3 rounded-2xl border border-amber-400 p-3 text-sm">
      <p className="font-medium">This device and the online copy both changed.</p>
      <p>Online copy ({fmtDate(c.remoteUpdatedAt.slice(0, 10))}): balance {fmt(r.bank)}, {r.transactions.length} payments, {r.bills.length} bills, {r.goals.length} goals, {r.debts.length} debts.</p>
      <p className="text-zinc-600 dark:text-zinc-400">Pick which one to keep. The other one is replaced. If unsure, download a backup of this device first (below).</p>
      <div className="flex flex-wrap gap-2">
        <Btn variant="ghost" onClick={() => void sync.ctl?.resolveConflict("useOnline")}>Use the online copy</Btn>
        <Btn variant="ghost" onClick={() => void sync.ctl?.resolveConflict("keepThisDevice")}>Keep this device&apos;s data</Btn>
      </div>
    </div>
  );
}

export default function SyncCard() {
  const { sync } = useApp();
  const { ctl, view } = sync;
  const [pw, setPw] = useState(""), [cur, setCur] = useState(""), [next, setNext] = useState("");
  const [open, setOpen] = useState<null | "pw" | "delete">(null); const [busy, setBusy] = useState(false); const [done, setDone] = useState<string | null>(null);
  if (!ctl) return null;
  if (view.status === "off") return (
    <Card title="Sync between devices">
      <p className="text-sm text-zinc-600 dark:text-zinc-400">Online backup and sync is not switched on in this copy of Paceday. Your data stays in this browser only. To turn it on, follow &ldquo;Sync between devices&rdquo; in the README.</p>
    </Card>
  );
  const signedIn = !!view.email;
  const run = async (fn: () => Promise<boolean>, ok: string) => { setBusy(true); setDone(null); const r = await fn(); setBusy(false); if (r) setDone(ok); return r; };
  const label = { idle: "Up to date", syncing: "Syncing…", offline: "Offline: will sync when back online", error: "Needs attention", conflict: "Needs your decision", needsPassword: "Enter your password to continue", unreadable: "Cannot read the online copy", signedOut: "Not signed in", off: "" }[view.status];
  return (
    <Card title="Sync between devices">
      {!signedIn ? <SyncSignIn /> : (
        <div className="space-y-3">
          <p className="text-sm">Signed in as <strong>{view.email}</strong>.</p>
          <p role="status" aria-live="polite" className="text-sm">{label}{view.status === "idle" && view.lastSyncAt ? ` (last sync ${new Date(view.lastSyncAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })})` : ""}{view.dirty && view.status === "idle" ? ", changes waiting" : ""}</p>
          {why(view.problem) && view.status !== "needsPassword" && <p role="alert" className="text-sm text-red-700 dark:text-red-300">{why(view.problem)}</p>}
          {why(view.actionProblem) && <p role="alert" className="text-sm text-red-700 dark:text-red-300">{why(view.actionProblem)}</p>}
          {view.rekeyPending && <p className="text-sm">Your password was changed. The online copy will be locked with it as soon as this device is online.</p>}
          {view.status === "conflict" && view.conflict && <ConflictBox view={view} />}
          {view.status === "unreadable" && (
            <div role="alert" className="space-y-2 rounded-2xl border border-amber-400 p-3 text-sm">
              <p>If you changed your password on another device, sign in there again with the new one. Otherwise you can replace the online copy with this device&apos;s data.</p>
              <Btn variant="danger" onClick={() => void ctl.replaceOnlineCopy()}>Replace the online copy with this device</Btn>
            </div>
          )}
          {(view.status === "needsPassword") && (
            <form className="flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); void run(async () => { const ok = await ctl.unlock(pw); if (ok) setPw(""); return ok; }, "Unlocked."); }}>
              <Field label="Password"><input type="password" autoComplete="current-password" className={inputCls} value={pw} onChange={(e) => setPw(e.target.value)} /></Field>
              <button type="submit" className="btn btn-solid" disabled={busy}>Unlock</button>
            </form>
          )}
          <div className="flex flex-wrap gap-2">
            <Btn variant="ghost" onClick={() => void ctl.syncNow()} disabled={view.status === "syncing" || view.status === "conflict"}>Sync now</Btn>
            <Btn variant="ghost" onClick={() => void ctl.signOut()}>Sign out</Btn>
            <Btn variant="ghost" onClick={() => setOpen(open === "pw" ? null : "pw")}>Change password</Btn>
            <Btn variant="ghost" onClick={() => setOpen(open === "delete" ? null : "delete")}>Delete online account</Btn>
          </div>
          {open === "pw" && (
            <form className="space-y-2" onSubmit={(e) => { e.preventDefault(); void run(async () => { const ok = await ctl.changePassword(cur, next); if (ok) { setCur(""); setNext(""); setOpen(null); } return ok; }, "Password changed. Other devices were signed out: sign in there with the new password."); }}>
              <Field label="Current password"><input type="password" autoComplete="current-password" className={inputCls} value={cur} onChange={(e) => setCur(e.target.value)} /></Field>
              <Field label="New password"><input type="password" autoComplete="new-password" className={inputCls} value={next} onChange={(e) => setNext(e.target.value)} /></Field>
              <button type="submit" className="btn btn-solid" disabled={busy}>{busy ? "Working…" : "Change password"}</button>
            </form>
          )}
          {open === "delete" && (
            <div role="alert" className="flex flex-wrap items-center gap-2 text-sm">
              <span>This deletes your online account and the online copy. Data on your devices stays. Sure?</span>
              <Btn variant="danger" onClick={() => void run(async () => { const ok = await ctl.deleteAccount(); if (ok) setOpen(null); return ok; }, "Online account deleted.")}>Yes, delete it</Btn>
              <Btn variant="ghost" onClick={() => setOpen(null)}>Cancel</Btn>
            </div>
          )}
          {done && <p role="status" className="text-sm">{done}</p>}
        </div>
      )}
      <p className="mt-3 border-t border-zinc-200 pt-3 text-xs text-zinc-500 dark:border-zinc-800 dark:text-zinc-400">Your data is locked on this device with your password before it is sent. The sync service only ever holds scrambled data.</p>
    </Card>
  );
}
