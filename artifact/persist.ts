/**
 * Storage for the Claude artifact build. The app reads and writes `localStorage` synchronously, but a page in Claude's
 * viewer may have no usable localStorage, and data should follow the person across devices. So the build replaces the
 * global `localStorage` with an in-memory copy (this file, via esbuild's `inject`) that is
 *   1. filled once at start-up from the person's private `data/users/<id>/` area of Claude's `db` (or, if that is not
 *      available, from the browser's own localStorage when it works), and
 *   2. written back, debounced and one write at a time, to wherever it was read from.
 * A value is split into chunks, because one db document holds at most 256 KiB. Each save writes NEW chunk documents and
 * only then the small "meta" document that points at them, so a reader never sees half of an old value and half of a new one.
 */

export type Mode = "claude" | "browser" | "memory";
export interface BootResult { mode: Mode; failed: string | null }

const KEYS = ["paceday_v1", "paceday_theme"]; // the only values worth keeping; the rates cache is rebuilt from a saved snapshot
export const CHUNK_CHARS = 60_000;
const DEBOUNCE_MS = 1500;
const READ_TIMEOUT_MS = 12_000;

/* eslint-disable @typescript-eslint/no-explicit-any */
type Snap = { exists: boolean; data(): any; metadata: { fromCache: boolean } };
type Doc = { get(): Promise<Snap>; set(d: any): Promise<void>; delete(): Promise<void>; onSnapshot(next: (s: Snap) => void, error?: (e: unknown) => void): () => void };
type Db = { collection(p: string): { doc(id: string): Doc } };

const mem = new Map<string, string>();
type Listener = (s: { mode: Mode; problem: string | null }) => void;
let listener: Listener = () => {};
export const onStatus = (l: Listener) => { listener = l; };
let mode: Mode = "memory";
let problem: string | null = null;
const status = (m: Mode, p: string | null) => { mode = m; problem = p; listener({ mode, problem }); };

/** The Storage the app sees. */
class Memory {
  getItem(k: string) { return mem.has(k) ? (mem.get(k) as string) : null; }
  setItem(k: string, v: string) { const s = String(v); mem.set(k, s); writer?.queue(k, s); }
  removeItem(k: string) { mem.delete(k); writer?.queue(k, null); }
  clear() { for (const k of [...mem.keys()]) this.removeItem(k); }
  key(i: number) { return [...mem.keys()][i] ?? null; }
  get length() { return mem.size; }
}
const shim = new Memory() as unknown as Storage;
export const localStorage = shim;
export const sessionStorage = shim;

interface Writer { queue(k: string, v: string | null): void; flush(): Promise<void> }
let writer: Writer | null = null;

const enc = (s: string) => s.replace(/[^A-Za-z0-9_\-.~:@+]/g, "_");
const metaId = (k: string) => `meta~${enc(k)}`;
const chunkId = (k: string, ver: string, i: number) => `chunk~${enc(k)}~${ver}~${i}`;
export const split = (s: string): string[] => { const out: string[] = []; for (let i = 0; i < s.length; i += CHUNK_CHARS) out.push(s.slice(i, i + CHUNK_CHARS)); return out.length ? out : [""]; };

const withTimeout = <T,>(p: Promise<T>, ms: number): Promise<T> =>
  new Promise((res, rej) => { const t = setTimeout(() => rej(new Error("timeout")), ms); p.then((v) => { clearTimeout(t); res(v); }, (e) => { clearTimeout(t); rej(e); }); });

/**
 * One read that the store has CONFIRMED. A plain get() can answer from an earlier visit's copy, which might be old, or say
 * "nothing there" only because it has not heard yet; acting on that would overwrite the real data. So wait for the first
 * snapshot that is not from cache.
 */
function confirmedGet(d: Doc, ms = 8000): Promise<Snap> {
  return new Promise((res, rej) => {
    let off: (() => void) | null = null;
    let done = false;
    const end = () => { done = true; clearTimeout(t); if (off) off(); };
    const t = setTimeout(() => { end(); rej(new Error("Claude did not confirm your saved data in time")); }, ms);
    off = d.onSnapshot((s) => { if (!done && !s.metadata.fromCache) { end(); res(s); } }, (e) => { if (!done) { end(); rej(e); } });
    if (done) off();
  });
}

async function readKey(col: { doc(id: string): Doc }, key: string): Promise<{ value: string | null; ver: string; n: number }> {
  const m = await confirmedGet(col.doc(metaId(key)));
  if (!m.exists) return { value: null, ver: "", n: 0 };
  const { ver, n, len } = (m.data() ?? {}) as { ver?: unknown; n?: unknown; len?: unknown };
  if (typeof ver !== "string" || !Number.isInteger(n) || (n as number) < 1 || (n as number) > 500 || !Number.isInteger(len)) throw new Error("the saved copy is damaged");
  const parts: string[] = new Array(n as number);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(6, n as number) }, async () => {
    for (;;) {
      const i = next++;
      if (i >= (n as number)) return;
      const d = await col.doc(chunkId(key, ver, i)).get();
      const t = d.exists ? (d.data() ?? {}).t : undefined;
      if (typeof t !== "string") throw new Error("part of the saved copy is missing");
      parts[i] = t;
    }
  }));
  const value = parts.join("");
  if (value.length !== len) throw new Error("the saved copy is damaged");
  return { value, ver, n: n as number };
}

function remoteWriter(col: { doc(id: string): Doc }, known: Map<string, { ver: string; n: number }>): Writer {
  const pending = new Map<string, string | null>();
  const lastWritten = new Map<string, string | null>();
  for (const [k] of known) lastWritten.set(k, mem.get(k) ?? null);
  let timer: ReturnType<typeof setTimeout> | null = null;
  let running: Promise<void> | null = null;
  let backoff = 0;

  const writeOne = async (key: string, value: string | null) => {
    const old = known.get(key);
    if (value === null) {
      await col.doc(metaId(key)).delete();
      known.delete(key);
    } else {
      const ver = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
      const parts = split(value);
      for (let i = 0; i < parts.length; i++) await col.doc(chunkId(key, ver, i)).set({ t: parts[i] });
      await col.doc(metaId(key)).set({ ver, n: parts.length, len: value.length });
      known.set(key, { ver, n: parts.length });
    }
    if (old) for (let i = 0; i < old.n; i++) { try { await col.doc(chunkId(key, old.ver, i)).delete(); } catch { /* an orphaned chunk is harmless */ } }
    lastWritten.set(key, value);
  };

  const run = async () => {
    for (;;) {
      const next = [...pending].find(([k, v]) => lastWritten.get(k) !== v);
      if (!next) { pending.clear(); return; }
      const [k, v] = next;
      await writeOne(k, v);
      if (pending.get(k) === v) pending.delete(k); // changed while it was being written: the loop sees the newer value next
    }
  };

  const kick = () => {
    if (running) return running; // the running loop picks up anything queued meanwhile
    running = (async () => {
      try { await run(); backoff = 0; status("claude", null); }
      catch (e) {
        const why = e && typeof e === "object" && "message" in e ? String((e as Error).message) : "unknown";
        status("claude", `Your latest changes are not saved yet (${why.slice(0, 120)}). Download a backup in Settings to be safe. Retrying…`);
        backoff = Math.min(60_000, backoff ? backoff * 2 : 4000);
        timer = setTimeout(() => { timer = null; void kick(); }, backoff);
      } finally { running = null; }
    })();
    return running;
  };

  return {
    queue(k, v) {
      if (!KEYS.includes(k)) return;
      pending.set(k, v);
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => { timer = null; void kick(); }, DEBOUNCE_MS);
    },
    async flush() {
      if (timer) { clearTimeout(timer); timer = null; }
      await kick();
    },
  };
}

function browserWriter(): Writer {
  const store = (() => { try { const t = "__pd_probe"; window.localStorage.setItem(t, "1"); window.localStorage.removeItem(t); return window.localStorage; } catch { return null; } })();
  return {
    queue(k, v) { if (!store || !KEYS.includes(k)) return; try { if (v === null) store.removeItem(k); else store.setItem(k, v); } catch { status("browser", "This browser is full or refuses to save. Download a backup in Settings."); } },
    async flush() {},
  };
}

/** Get at Claude's db and the viewer's id, or null when this view has neither. */
async function claudeDb(): Promise<{ db: Db; id: string } | null> {
  const c = (window as unknown as { claude?: { use(n: string): Promise<any> } }).claude;
  if (!c?.use) return null;
  const [db, user] = await Promise.all([c.use("db"), c.use("user")]);
  if (!db || !user) return null;
  const id = await user.id();
  return typeof id === "string" && id ? { db, id } : null;
}

/** Decide where data lives, read it, and fill the in-memory copy. Throws if Claude's db is there but cannot be read (so nothing gets overwritten). */
export async function boot(seed: Record<string, string>): Promise<BootResult> {
  let cd: { db: Db; id: string } | null = null;
  try { cd = await withTimeout(claudeDb(), READ_TIMEOUT_MS); } catch { cd = null; }

  if (cd) {
    const col = cd.db.collection(`data/users/${cd.id}`);
    const known = new Map<string, { ver: string; n: number }>();
    const loaded = await withTimeout(Promise.all(KEYS.map((k) => readKey(col, k))), READ_TIMEOUT_MS); // rejects: the caller shows a retry screen
    KEYS.forEach((k, i) => { const r = loaded[i]; if (r.value !== null) { mem.set(k, r.value); known.set(k, { ver: r.ver, n: r.n }); } });
    for (const [k, v] of Object.entries(seed)) if (!mem.has(k)) mem.set(k, v);
    writer = remoteWriter(col, known);
    status("claude", null);
    return { mode: "claude", failed: null };
  }

  const bw = browserWriter();
  let usable = false;
  try { const t = "__pd_probe"; window.localStorage.setItem(t, "1"); window.localStorage.removeItem(t); usable = true; } catch { usable = false; }
  if (usable) for (const k of KEYS) { try { const v = window.localStorage.getItem(k); if (v !== null) mem.set(k, v); } catch { /* unreadable: start empty */ } }
  for (const [k, v] of Object.entries(seed)) if (!mem.has(k)) mem.set(k, v);
  writer = bw;
  const m: Mode = usable ? "browser" : "memory";
  status(m, usable
    ? "Claude could not store your data for this view, so it is saved in this browser only. Sign in to Claude to keep it with your account."
    : "Nothing you enter can be saved in this view. Download a backup in Settings before you leave.");
  return { mode: m, failed: null };
}

/** The person chose to go on although their saved data could not be loaded: nothing is read or written from here on. */
export function startUnsaved(seed: Record<string, string>): BootResult {
  for (const [k, v] of Object.entries(seed)) mem.set(k, v);
  writer = null;
  status("memory", "Your saved data could not be loaded, so nothing you enter in this visit is saved. Download a backup in Settings before you leave, or reload to try again.");
  return { mode: "memory", failed: null };
}

export const flushAll = async () => { await writer?.flush(); };
export const currentStatus = () => ({ mode, problem });
