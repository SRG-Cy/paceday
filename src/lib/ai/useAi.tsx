"use client";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import type { KV } from "../store/storage";
import { aiBuild } from "./config";
import { AiError, aiMessage, makeAnthropic, type Anthropic } from "./client";
import type { AiSpec } from "./prompts";
import { clearKey, DEFAULT_SETTINGS, loadKey, parseSettings, saveKey, saveSettings, SETTINGS_KEY, type AiSettings, type Feature } from "./settings";

// Settings and the key live in the browser's storage. They are read with useSyncExternalStore so the page never shows storage-derived values during the first (server-matching) paint.
const memory = (): KV => { const m = new Map<string, string>(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v), removeItem: (k) => void m.delete(k) }; };
const fallback = { local: memory(), session: memory() }; // used only when the browser blocks storage; lasts until the page closes
const stores = (): { local: KV; session: KV } => {
  try { return { local: window.localStorage, session: window.sessionStorage }; } catch { return fallback; }
};
const MIN_GAP_MS = 1000;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((f) => f());
const subscribe = (cb: () => void) => { listeners.add(cb); window.addEventListener("storage", cb); return () => { listeners.delete(cb); window.removeEventListener("storage", cb); }; };
let rawSeen: string | null | undefined; let settingsSeen: AiSettings = DEFAULT_SETTINGS;
function readSettings(): AiSettings { // the same object until the stored text changes, as useSyncExternalStore requires
  let raw: string | null = null;
  try { raw = stores().local.getItem(SETTINGS_KEY); } catch { /* blocked */ }
  if (raw !== rawSeen) { rawSeen = raw; settingsSeen = parseSettings(raw); }
  return settingsSeen;
}
const readKey = (): string | null => { const { local, session } = stores(); return loadKey(local, session); };

export interface AiApi {
  /** The address calls go to, or null when this build has no AI helpers at all. */
  origin: string | null;
  settings: AiSettings;
  hasKey: boolean;
  /** The last four characters of the saved key, for display. Never the whole key. */
  keyTail: string | null;
  /** Switched on in this build, in Settings, for this feature, with a key. */
  ready(f: Feature | "test"): boolean;
  update(patch: Partial<AiSettings>): void;
  setKey(k: string): boolean;
  forgetKey(): void;
  send(spec: AiSpec, signal?: AbortSignal): Promise<string>;
}

const Ctx = createContext<AiApi | null>(null);
export const useAi = (): AiApi => {
  const c = useContext(Ctx);
  if (!c) throw new Error("AiProvider is missing");
  return c;
};

export function AiProvider({ children, origin: originOverride, client: clientOverride }: { children: ReactNode; origin?: string | null; client?: Anthropic }) {
  const origin = originOverride !== undefined ? originOverride : aiBuild();
  const settings = useSyncExternalStore(subscribe, readSettings, () => DEFAULT_SETTINGS);
  const key = useSyncExternalStore(subscribe, readKey, () => null);
  const last = useRef(0);
  const client = useMemo<Anthropic | null>(() => clientOverride ?? (origin ? makeAnthropic(origin) : null), [origin, clientOverride]);

  const ready = useCallback((f: Feature | "test") => !!client && settings.enabled && !!key && (f === "test" || settings.features[f]), [client, settings, key]);

  const update = useCallback((patch: Partial<AiSettings>) => {
    const prev = readSettings();
    const next = { ...prev, ...patch, features: { ...prev.features, ...(patch.features ?? {}) } };
    const { local, session } = stores();
    saveSettings(local, next);
    if (patch.remember !== undefined && patch.remember !== prev.remember) { const k = loadKey(local, session); if (k) saveKey(local, session, k, next.remember); } // move the key to where it now belongs
    emit();
  }, []);
  const setKey = useCallback((k: string) => {
    const { local, session } = stores();
    const ok = saveKey(local, session, k, readSettings().remember);
    if (ok) emit();
    return ok;
  }, []);
  const forgetKey = useCallback(() => { const { local, session } = stores(); clearKey(local, session); emit(); }, []);

  const send = useCallback(async (spec: AiSpec, signal?: AbortSignal) => {
    if (!client || !key || !settings.enabled || (spec.feature !== "test" && !settings.features[spec.feature])) throw new AiError("not_ready");
    const now = Date.now();
    if (now - last.current < MIN_GAP_MS) throw new AiError("too_fast");
    last.current = now;
    return client.send(key, { model: settings.model, system: spec.system, user: spec.user, maxTokens: spec.maxTokens }, signal);
  }, [client, key, settings]);

  const api = useMemo<AiApi>(() => ({ origin, settings, hasKey: !!key, keyTail: key ? key.slice(-4) : null, ready, update, setKey, forgetKey, send }), [origin, settings, key, ready, update, setKey, forgetKey, send]);
  return <Ctx.Provider value={api}>{children}</Ctx.Provider>;
}

export type CallStage = "idle" | "preview" | "sending" | "error";
export interface AiCall {
  stage: CallStage; spec: AiSpec | null; error: string | null;
  /** Shows the preview. Nothing is sent until confirm(). */
  start(spec: AiSpec): void; confirm(): void; cancel(): void;
}

/**
 * The flow every AI feature uses: preview, then the person confirms, then wait, then `onDone` gets the text and the call is idle again.
 * Nothing leaves the device before confirm(). A failure keeps the preview open with a plain message.
 */
export function useAiCall(onDone: (text: string, spec: AiSpec) => void): AiCall {
  const ai = useAi();
  const [st, setSt] = useState<{ stage: CallStage; spec: AiSpec | null; error: string | null }>({ stage: "idle", spec: null, error: null });
  const done = useRef(onDone); const aiRef = useRef(ai); // always the latest, read only when the person clicks
  useEffect(() => { done.current = onDone; aiRef.current = ai; });
  const ctl = useRef<AbortController | null>(null);
  useEffect(() => () => ctl.current?.abort(), []);

  const start = useCallback((spec: AiSpec) => setSt({ stage: "preview", spec, error: null }), []);
  const confirm = useCallback(() => {
    setSt((cur) => {
      if (cur.stage !== "preview" || !cur.spec) return cur;
      const spec = cur.spec; const c = new AbortController(); ctl.current = c;
      aiRef.current.send(spec, c.signal).then(
        (text) => { if (ctl.current === c) { ctl.current = null; setSt({ stage: "idle", spec: null, error: null }); done.current(text, spec); } },
        (e) => { if (ctl.current === c && !(e instanceof AiError && e.code === "cancelled")) setSt({ stage: "error", spec, error: aiMessage(e) }); },
      );
      return { ...cur, stage: "sending" };
    });
  }, []);
  const cancel = useCallback(() => { ctl.current?.abort(); ctl.current = null; setSt({ stage: "idle", spec: null, error: null }); }, []);
  return { ...st, start, confirm, cancel };
}
