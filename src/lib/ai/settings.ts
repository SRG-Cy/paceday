import type { KV } from "../store/storage";
import { DEFAULT_MODEL, validKey, validModel } from "./client";

export const SETTINGS_KEY = "paceday_ai_v1";
/** The key lives in sessionStorage (gone when the tab closes) unless "remember on this device" is on, then in localStorage. Never in a backup, an export, sync, or the app's saved data. */
export const KEY_SESSION = "paceday_ai_key";
export const KEY_LOCAL = "paceday_ai_key_v1";

export type Feature = "categorise" | "ask" | "weekly" | "columns";
export const FEATURES: Feature[] = ["categorise", "ask", "weekly", "columns"];
export const FEATURE_LABEL: Record<Feature, string> = {
  categorise: "Suggest a budget for a payment I type in or import",
  ask: "Answer questions about my money",
  weekly: "Write a short note about my week",
  columns: "Help read bank files with unusual columns",
};

export interface AiSettings {
  enabled: boolean;
  features: Record<Feature, boolean>;
  model: string;
  /** Put payment descriptions into questions and the weekly note. Off by default. */
  sharePayments: boolean;
  /** Keep the key on this device after the tab closes. */
  remember: boolean;
}

export const DEFAULT_SETTINGS: AiSettings = {
  enabled: false,
  features: { categorise: true, ask: true, weekly: true, columns: true },
  model: DEFAULT_MODEL,
  sharePayments: false,
  remember: false,
};

/** Strict: a wrong type or an unknown field falls back to the default, never throws, never trusts. */
export function parseSettings(raw: string | null): AiSettings {
  const d = DEFAULT_SETTINGS;
  if (!raw) return { ...d, features: { ...d.features } };
  let j: unknown;
  try { j = JSON.parse(raw); } catch { return { ...d, features: { ...d.features } }; }
  if (!j || typeof j !== "object" || Array.isArray(j)) return { ...d, features: { ...d.features } };
  const o = j as Record<string, unknown>;
  const f = o.features && typeof o.features === "object" && !Array.isArray(o.features) ? (o.features as Record<string, unknown>) : {};
  const features = Object.fromEntries(FEATURES.map((k) => [k, typeof f[k] === "boolean" ? f[k] : d.features[k]])) as Record<Feature, boolean>;
  return {
    enabled: o.enabled === true,
    features,
    model: validModel(o.model) ? o.model : d.model,
    sharePayments: o.sharePayments === true,
    remember: o.remember === true,
  };
}
export function loadSettings(kv: KV): AiSettings { try { return parseSettings(kv.getItem(SETTINGS_KEY)); } catch { return parseSettings(null); } }
export function saveSettings(kv: KV, s: AiSettings): boolean { try { kv.setItem(SETTINGS_KEY, JSON.stringify(s)); return true; } catch { return false; } }

export function loadKey(local: KV, session: KV): string | null {
  for (const [kv, name] of [[session, KEY_SESSION], [local, KEY_LOCAL]] as const) {
    try { const k = kv.getItem(name); if (validKey(k)) return k; } catch { /* storage blocked */ }
  }
  return null;
}
/** Saves into exactly one place and removes it from the other. Returns false for a key that does not look right, or storage that refuses. */
export function saveKey(local: KV, session: KV, key: string, remember: boolean): boolean {
  if (!validKey(key)) return false;
  try {
    const [keep, keepName, drop, dropName] = remember ? [local, KEY_LOCAL, session, KEY_SESSION] as const : [session, KEY_SESSION, local, KEY_LOCAL] as const;
    keep.setItem(keepName, key); drop.removeItem(dropName);
    return true;
  } catch { return false; }
}
export function clearKey(local: KV, session: KV): void {
  for (const [kv, name] of [[session, KEY_SESSION], [local, KEY_LOCAL]] as const) { try { kv.removeItem(name); } catch { /* ignore */ } }
}
/** "sk-ant-…ab12": enough to recognise, never the whole key. */
export const keyHint = (k: string) => `sk-ant-…${k.slice(-4)}`;
