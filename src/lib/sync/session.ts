import type { KV } from "../store/storage";

export const SYNC_KEY = "paceday_sync_v1";

/** What this device remembers about being signed in. The password and the encryption key are not in here. */
export interface Session {
  email: string; userId: string;
  accessToken: string; refreshToken: string; expiresAt: number;
  /** The server's version at the last successful sync (0 = never). */
  lastVersion: number;
  lastSyncAt: number | null;
  /** True when the person has edited something since the last sync. Rolling over to a new day does not count. */
  dirty: boolean;
  /** The password was changed but the online copy has not been re-encrypted yet. */
  pendingRekey: boolean;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function parseSession(raw: string | null): Session | null {
  try {
    const s = JSON.parse(raw ?? "null") as Record<string, unknown> | null;
    if (!s || typeof s !== "object" || Array.isArray(s)) return null;
    const str = (v: unknown, max: number) => typeof v === "string" && v.length > 0 && v.length <= max;
    const ok = str(s.email, 254) && typeof s.userId === "string" && UUID.test(s.userId) && str(s.accessToken, 4096) && str(s.refreshToken, 4096)
      && typeof s.expiresAt === "number" && Number.isFinite(s.expiresAt) && Number.isSafeInteger(s.lastVersion) && (s.lastVersion as number) >= 0
      && (s.lastSyncAt === null || (typeof s.lastSyncAt === "number" && Number.isFinite(s.lastSyncAt))) && typeof s.dirty === "boolean" && typeof s.pendingRekey === "boolean";
    return ok ? (s as unknown as Session) : null;
  } catch { return null; }
}
export const loadSession = (kv: KV): Session | null => { try { return parseSession(kv.getItem(SYNC_KEY)); } catch { return null; } };
export function saveSession(kv: KV, s: Session): boolean { try { kv.setItem(SYNC_KEY, JSON.stringify(s)); return true; } catch { return false; } }
export function clearSession(kv: KV) { try { kv.removeItem(SYNC_KEY); } catch { /* nothing to clear */ } }

/** Where the encryption key lives. In the browser it is a non-extractable CryptoKey in IndexedDB: scripts can use it but cannot read its bytes. */
export interface KeyStore { get(): Promise<CryptoKey | null>; set(k: CryptoKey): Promise<void>; clear(): Promise<void> }

export function memoryKeyStore(): KeyStore {
  let k: CryptoKey | null = null;
  return { get: async () => k, set: async (x) => { k = x; }, clear: async () => { k = null; } };
}

export function idbKeyStore(name = "paceday-sync"): KeyStore {
  const open = () => new Promise<IDBDatabase>((res, rej) => { const r = indexedDB.open(name, 1); r.onupgradeneeded = () => r.result.createObjectStore("keys"); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
  const run = async <T,>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> => {
    const db = await open();
    try { return await new Promise<T>((res, rej) => { const r = fn(db.transaction("keys", mode).objectStore("keys")); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); }); }
    finally { db.close(); }
  };
  return {
    get: async () => { try { const k = await run<unknown>("readonly", (s) => s.get("enc")); return k instanceof CryptoKey ? k : null; } catch { return null; } },
    set: async (k) => { await run("readwrite", (s) => s.put(k, "enc")); },
    clear: async () => { try { await run("readwrite", (s) => s.delete("enc")); } catch { /* nothing to clear */ } },
  };
}
