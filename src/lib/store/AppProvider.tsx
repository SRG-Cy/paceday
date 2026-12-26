"use client";
import { createContext, useCallback, useContext, useEffect, useMemo, useReducer, useRef, useState, type ReactNode } from "react";
import { CURRENCY_CODES, convertMinor, formatMinor, toMinor, type Rates } from "../currency/money";
import { getRates, withManualRate, rebase, type RateStore } from "../currency/rates";
import { localISODate } from "../engine/dates";
import type { CurrencyCode, ISODate, PlannerState } from "../engine/types";
import { SyncController, type View } from "../sync/controller";
import { syncApi } from "../sync/config";
import { idbKeyStore, SYNC_KEY } from "../sync/session";
import { reduce, type Action } from "./reducer";
import { loadState, RATES_KEY, saveState, STATE_KEY } from "./storage";

export interface RatesInfo { asOf: string; source: string; stale: boolean; loading: boolean; error: string | null }

interface Ctx {
  status: "loading" | "welcome" | "ready";
  state: PlannerState;
  today: ISODate;
  dispatch: (a: Action) => void;
  /** Home-currency minor units -> text in the display currency. */
  fmt: (homeMinor: number, opts?: { compact?: boolean }) => string;
  /** Text a person typed in the display currency -> home minor units (null if rates are missing). */
  toHome: (major: number) => number | null;
  /** Rates for locking a transaction's home value; null only if currencies differ and no rates exist. */
  ratesFor: (from: CurrencyCode) => Rates | null;
  ratesInfo: RatesInfo;
  refreshRates: () => void;
  saveFailed: boolean;
  startFresh: (s: PlannerState) => void;
  /** Online backup and sync. `ctl` is null until the page has loaded in the browser; its status is "off" when sync is not set up. */
  sync: { ctl: SyncController | null; view: View };
}

const AppCtx = createContext<Ctx | null>(null);
export const useApp = () => { const c = useContext(AppCtx); if (!c) throw new Error("useApp outside AppProvider"); return c; };

const SYNC_OFF: View = { status: "off", email: null, lastSyncAt: null, problem: null, actionProblem: null, conflict: null, confirmEmail: false, dirty: false, rekeyPending: false };
const DEBOUNCE_MS = 3000, POLL_MS = 60_000;

const placeholder: PlannerState = {
  homeCurrency: "USD", displayCurrency: "USD", bank: 0, pay: { anchor: "2000-01-01", frequency: "monthly", income: 0 },
  transactions: [], bills: [], goals: [], debts: [], budgets: [], lastRollover: "2000-01-01",
};

const ratesStore = (): RateStore => ({
  get() {
    try {
      const r = JSON.parse(localStorage.getItem(RATES_KEY) ?? "null") as Rates | null;
      const ok = r && CURRENCY_CODES.includes(r.base) && typeof r.fetchedAt === "number" && CURRENCY_CODES.every((c) => Number.isFinite(r.rates?.[c]) && r.rates[c] > 0);
      return ok ? r : null;
    } catch { return null; }
  },
  set(r) { try { localStorage.setItem(RATES_KEY, JSON.stringify(r)); } catch { /* cache is optional */ } },
});

type Meta = { status: Ctx["status"]; today: ISODate; saveFailed: boolean };
type MetaAction = { type: "boot"; today: ISODate; hasSaved: boolean } | { type: "ready" } | { type: "day"; today: ISODate } | { type: "saved"; ok: boolean };
function metaReduce(m: Meta, a: MetaAction): Meta {
  switch (a.type) {
    case "boot": return { ...m, today: a.today, status: a.hasSaved ? "ready" : "welcome" };
    case "ready": return { ...m, status: "ready" };
    case "day": return { ...m, today: a.today };
    case "saved": return m.saveFailed === !a.ok ? m : { ...m, saveFailed: !a.ok };
  }
}

export function AppProvider({ children }: { children: ReactNode }) {
  const [meta, metaDispatch] = useReducer(metaReduce, { status: "loading", today: "2000-01-01", saveFailed: false });
  const { status, today, saveFailed } = meta;
  const [state, rawDispatch] = useReducer(reduce, placeholder);
  const [fetched, setFetched] = useState<{ key: string; base: Rates | null; stale: boolean } | null>(null);
  const [tick, setTick] = useState(0);
  const todayRef = useRef<ISODate>("2000-01-01");
  const ready = status === "ready";
  // sync: the controller reads and replaces the data through these, so it never needs to know about React
  const stateRef = useRef<PlannerState | null>(null);
  const [ctl, setCtl] = useState<SyncController | null>(null);
  const [syncView, setSyncView] = useState<View>(SYNC_OFF);
  const leaderRef = useRef(false);
  useEffect(() => { stateRef.current = ready ? state : null; }, [ready, state]);

  // 1. first load. The server cannot read localStorage, so this has to happen after mount.
  useEffect(() => {
    const t = localISODate();
    todayRef.current = t;
    const saved = loadState(localStorage);
    if (saved) { rawDispatch({ type: "replace", state: saved }); rawDispatch({ type: "rollover", today: t }); }
    metaDispatch({ type: "boot", today: t, hasSaved: !!saved });
    stateRef.current = saved ? reduce(saved, { type: "rollover", today: t }) : null;
    const c = new SyncController({
      api: syncApi(), kv: localStorage, keys: idbKeyStore(), now: Date.now,
      getState: () => stateRef.current,
      applyState: (remote) => { // data that arrived from sync: show it, with today's rollover, without counting as an edit
        const rolled = reduce(remote, { type: "rollover", today: todayRef.current });
        stateRef.current = rolled; rawDispatch({ type: "replace", state: rolled }); metaDispatch({ type: "ready" });
      },
    });
    setCtl(c); setSyncView(c.view());
    const off = c.subscribe(setSyncView);
    return () => off();
  }, []);

  // 2. the date can change while the app is open (midnight, laptop wake): roll over then
  useEffect(() => {
    if (!ready) return;
    const check = () => {
      const t = localISODate();
      if (t === todayRef.current) return;
      todayRef.current = t;
      metaDispatch({ type: "day", today: t });
      rawDispatch({ type: "rollover", today: t });
    };
    const id = setInterval(check, 60_000);
    document.addEventListener("visibilitychange", check);
    return () => { clearInterval(id); document.removeEventListener("visibilitychange", check); };
  }, [ready]);

  // 2b. another tab changed the saved data: show it, so two open tabs never overwrite each other.
  // (Saving the identical text again does not fire another event, so the tabs cannot bounce it back and forth.)
  useEffect(() => {
    if (!ready) return;
    const onStorage = (e: StorageEvent) => {
      if (e.storageArea !== localStorage || e.key !== STATE_KEY) return;
      if (e.newValue === null) { window.location.reload(); return; } // the other tab erased everything
      const next = loadState(localStorage);
      if (next) rawDispatch({ type: "replace", state: next });
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [ready]);

  // 3. save every change
  useEffect(() => { if (ready) metaDispatch({ type: "saved", ok: saveState(localStorage, state) }); }, [state, ready]);

  // 3b. sync. Only one open tab does the syncing (the others hand it their edits through the shared saved record),
  // so two tabs never fight over the sign-in token. A tab that is not the sync tab still lets the person sign in and out.
  useEffect(() => {
    if (!ctl || ctl.view().status === "off") return;
    let stopped = false, timer: ReturnType<typeof setTimeout> | undefined;
    const kick = (delay = 0) => { if (!leaderRef.current) return; clearTimeout(timer); timer = setTimeout(() => { if (ctl.signedIn) ctl.requestSync(); }, delay); };
    const onStorage = (e: StorageEvent) => { if (e.storageArea === localStorage && e.key === SYNC_KEY) { ctl.reload(); if (ctl.view().dirty) kick(DEBOUNCE_MS); } };
    const onWake = () => { if (document.visibilityState === "visible") kick(500); };
    const onOnline = () => kick(500);
    window.addEventListener("storage", onStorage); document.addEventListener("visibilitychange", onWake); window.addEventListener("online", onOnline);
    const poll = setInterval(() => kick(0), POLL_MS);
    const locks = (navigator as Navigator & { locks?: { request: (n: string, o: { mode: string }, cb: () => Promise<void>) => Promise<void> } }).locks;
    if (locks) void locks.request("paceday-sync-leader", { mode: "exclusive" }, () => { if (stopped) return Promise.resolve(); leaderRef.current = true; kick(500); return new Promise<void>(() => undefined); }).catch(() => { leaderRef.current = true; });
    else { leaderRef.current = true; kick(500); } // an old browser without tab locks: assume this is the only tab
    return () => { stopped = true; clearTimeout(timer); clearInterval(poll); window.removeEventListener("storage", onStorage); document.removeEventListener("visibilitychange", onWake); window.removeEventListener("online", onOnline); };
  }, [ctl]);
  // after the person's own change, send it a moment later (waiting a little so a burst of typing is one upload)
  useEffect(() => {
    if (!ready || !ctl || !leaderRef.current || ctl.view().status === "off" || !ctl.view().dirty) return;
    const t = setTimeout(() => ctl.requestSync(), DEBOUNCE_MS); return () => clearTimeout(t);
  }, [ready, ctl, state, syncView.dirty]);

  // 4. exchange rates, in the home currency, cached for a day. "Loading" is derived, never set in the effect.
  const home = state.homeCurrency;
  const key = `${home}:${tick}`;
  useEffect(() => {
    if (!ready) return;
    let live = true;
    getRates(home, ratesStore(), (u) => fetch(u), Date.now())
      .then(({ rates, stale }) => { if (live) setFetched({ key, base: rates, stale }); })
      .catch(() => { if (live) setFetched({ key, base: null, stale: false }); });
    return () => { live = false; };
  }, [ready, home, key]);
  const base = fetched?.base ?? null;
  const current = fetched?.key === key;
  const info: RatesInfo = {
    asOf: base?.asOf ?? "", source: base?.source ?? "", stale: !!fetched?.stale && current,
    loading: ready && !current, error: current && !base ? "Exchange rates are unavailable right now." : null,
  };

  const rates = useMemo<Rates | null>(() => {
    if (!base) return null;
    const r = rebase(base, home);
    const m = state.manualRate;
    return m ? withManualRate(r, m.from, m.to, m.perOne) : r;
  }, [base, home, state.manualRate]);

  // a display currency we cannot convert to (rates missing) falls back to home, so numbers are never silently wrong
  const display = state.displayCurrency !== home && !rates ? home : state.displayCurrency;
  const effective = useMemo(() => (display === state.displayCurrency ? state : { ...state, displayCurrency: display }), [state, display]);
  const fmt = useCallback((n: number, o?: { compact?: boolean }) => {
    if (display === home || !rates) return formatMinor(n, home, o);
    return formatMinor(convertMinor(n, home, display, rates), display, o);
  }, [display, home, rates]);
  const toHome = useCallback((major: number) => {
    const m = toMinor(major, display);
    if (display === home) return m;
    return rates ? convertMinor(m, display, home, rates) : null;
  }, [display, home, rates]);
  const ratesFor = useCallback((from: CurrencyCode) => (from === home ? rates ?? identity(home) : rates), [home, rates]);

  // Everything the person does counts as an edit for sync, except a new day (which both devices work out for themselves).
  const dispatch = useCallback((a: Action) => { rawDispatch(a); if (a.type !== "rollover") ctl?.markDirty(); }, [ctl]);
  const startFresh = useCallback((s: PlannerState) => { rawDispatch({ type: "replace", state: s }); metaDispatch({ type: "ready" }); stateRef.current = s; ctl?.markDirty(); }, [ctl]);
  const refreshRates = useCallback(() => { try { localStorage.removeItem(RATES_KEY); } catch { /* cache is optional */ } setTick((t) => t + 1); }, []);

  const sync = useMemo(() => ({ ctl, view: syncView }), [ctl, syncView]);
  const value = useMemo<Ctx>(() => ({ status, state: effective, today, dispatch, fmt, toHome, ratesFor, ratesInfo: info, refreshRates, saveFailed, startFresh, sync }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `info` is rebuilt from the values listed here
    [status, effective, today, dispatch, fmt, toHome, ratesFor, fetched, current, ready, refreshRates, saveFailed, startFresh, sync]);
  return <AppCtx.Provider value={value}>{children}</AppCtx.Provider>;
}

function identity(c: CurrencyCode): Rates {
  return { base: c, asOf: "", fetchedAt: 0, source: "none", rates: { USD: 1, EUR: 1, INR: 1, [c]: 1 } as Record<CurrencyCode, number> };
}
