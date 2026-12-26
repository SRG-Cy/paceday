// Everything that protects your data on the way to the sync server. Uses only the browser's built-in WebCrypto (also in Node).
//
//   password --PBKDF2-SHA256 (salt, 600,000 rounds)--> master key
//   master key --HKDF "paceday-auth"--> authKey   (sent to the server, which stores only a hash of it)
//   master key --HKDF "paceday-enc"---> encKey    (AES-256-GCM, never leaves the device, and cannot even be read back by script)
//
// The server can therefore tell whether you know the password, but cannot read, change undetectably or make sense of your data.
import { B64URL_RE, BLOB_RE, KDF_ITERATIONS, SALT_BYTES, normalizeEmail } from "./protocol";
const MIN_ITERATIONS = 100_000, MAX_ITERATIONS = 5_000_000;

const enc = new TextEncoder(), dec = new TextDecoder("utf-8", { fatal: true });
const subtle = () => globalThis.crypto.subtle;

export const toB64u = (b: Uint8Array): string => { let s = ""; for (const x of b) s += String.fromCharCode(x); return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""); };
export function fromB64u(s: string): Uint8Array {
  if (s !== "" && !B64URL_RE.test(s)) throw new Error("not base64url");
  const t = s.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (s.length % 4)) % 4);
  let bin: string; try { bin = atob(t); } catch { throw new Error("not base64url"); }
  const out = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  if (toB64u(out) !== s) throw new Error("not canonical base64url"); // one string per value: a lookalike with different spare bits is refused
  return out;
}
export const randomSalt = (): string => toB64u(globalThis.crypto.getRandomValues(new Uint8Array(SALT_BYTES)));

export interface Keys { authKey: string; encKey: CryptoKey }

/** Slow on purpose (about half a second): this is what makes guessing a password expensive for anyone who steals the server's data. */
export async function deriveKeys(password: string, saltB64: string, iterations: number = KDF_ITERATIONS, extractableForTests = false): Promise<Keys> {
  if (!Number.isInteger(iterations) || iterations < MIN_ITERATIONS || iterations > MAX_ITERATIONS) throw new Error("bad iteration count");
  const salt = fromB64u(saltB64);
  if (salt.length < SALT_BYTES) throw new Error("salt too short");
  const pw = await subtle().importKey("raw", enc.encode(password.normalize("NFKC")), "PBKDF2", false, ["deriveBits"]);
  const master = new Uint8Array(await subtle().deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: salt as BufferSource, iterations }, pw, 256));
  const hk = await subtle().importKey("raw", master as BufferSource, "HKDF", false, ["deriveBits", "deriveKey"]);
  master.fill(0);
  const info = (s: string) => enc.encode(s);
  const auth = new Uint8Array(await subtle().deriveBits({ name: "HKDF", hash: "SHA-256", salt: new Uint8Array(0), info: info("paceday-auth") }, hk, 256));
  const encKey = await subtle().deriveKey({ name: "HKDF", hash: "SHA-256", salt: new Uint8Array(0), info: info("paceday-enc") }, hk, { name: "AES-GCM", length: 256 }, extractableForTests, ["encrypt", "decrypt"]);
  return { authKey: toB64u(auth), encKey };
}

const aad = (account: string) => enc.encode("paceday:v1:" + normalizeEmail(account));

/** JSON text -> "v1.<iv>.<ciphertext>". A fresh random IV every time; the username is bound in so a copy cannot be moved to another account. */
export async function encryptText(text: string, key: CryptoKey, account: string): Promise<string> {
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await subtle().encrypt({ name: "AES-GCM", iv, additionalData: aad(account) as BufferSource }, key, enc.encode(text) as BufferSource));
  return `v1.${toB64u(iv)}.${toB64u(ct)}`;
}
/** Throws on any change at all: wrong key, wrong account, one flipped bit, truncation. */
export async function decryptText(blob: string, key: CryptoKey, account: string): Promise<string> {
  if (!BLOB_RE.test(blob)) throw new Error("not an encrypted copy");
  const [, ivS, ctS] = blob.split(".");
  const pt = await subtle().decrypt({ name: "AES-GCM", iv: fromB64u(ivS) as BufferSource, additionalData: aad(account) as BufferSource }, key, fromB64u(ctS) as BufferSource);
  return dec.decode(pt);
}

/** The same text always gives the same fingerprint: used to tell whether two copies of the data are identical. */
export async function fingerprint(text: string): Promise<string> {
  return toB64u(new Uint8Array(await subtle().digest("SHA-256", enc.encode(text) as BufferSource)));
}

/** JSON with keys in a fixed order, so equal data always gives equal text. */
export function canonical(v: unknown): string {
  if (v === null || typeof v !== "object") return JSON.stringify(v) ?? "null";
  if (Array.isArray(v)) return "[" + v.map(canonical).join(",") + "]";
  const o = v as Record<string, unknown>;
  return "{" + Object.keys(o).filter((k) => o[k] !== undefined).sort().map((k) => JSON.stringify(k) + ":" + canonical(o[k])).join(",") + "}";
}

/** The salt is made from the e-mail address, so a new device needs nothing but the e-mail and password to find its keys. */
export async function saltFromEmail(email: string): Promise<string> {
  const h = new Uint8Array(await subtle().digest("SHA-256", enc.encode("paceday:salt:v1:" + normalizeEmail(email)) as BufferSource));
  return toB64u(h.subarray(0, SALT_BYTES));
}
