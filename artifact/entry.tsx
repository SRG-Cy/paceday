import { StrictMode, useEffect, useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import Bills from "@/app/bills/page";
import Budgets from "@/app/budgets/page";
import Debts from "@/app/debts/page";
import Goals from "@/app/goals/page";
import Home from "@/app/page";
import Reports from "@/app/reports/page";
import Settings from "@/app/settings/page";
import Spending from "@/app/spending/page";
import Shell from "@/components/Shell";
import { AiProvider } from "@/lib/ai/useAi";
import { AppProvider } from "@/lib/store/AppProvider";
import { RATES_KEY } from "@/lib/store/storage";
import { boot, flushAll, onStatus, startUnsaved } from "./persist";
import snapshot from "./rates-snapshot.json";
import { routeFromHash, type RouteName } from "./shims/route";

const PAGES: Record<RouteName, () => React.JSX.Element | null> = {
  overview: Home, spending: Spending, budgets: Budgets, bills: Bills, goals: Goals, debts: Debts, reports: Reports, settings: Settings,
};
const TITLES: Record<RouteName, string> = {
  overview: "Overview", spending: "Spending", budgets: "Budgets", bills: "Bills", goals: "Goals", debts: "Debts", reports: "Reports", settings: "Settings",
};

const subscribeHash = (cb: () => void) => { window.addEventListener("hashchange", cb); return () => window.removeEventListener("hashchange", cb); };
function Routed() {
  const name = useSyncExternalStore(subscribeHash, () => routeFromHash(location.hash), () => "overview" as RouteName);
  useEffect(() => { window.scrollTo(0, 0); document.title = `${TITLES[name]} · Paceday`; }, [name]);
  const Page = PAGES[name];
  return <Page />;
}

/* ---------- saving a file: Claude's own download prompt, or a copy-it box when that is not available ---------- */
function copyBox(filename: string, data: string, why: string) {
  const old = document.getElementById("pd-dialog");
  if (old) old.remove();
  const back = document.createElement("div");
  back.id = "pd-dialog"; back.className = "pd-back";
  const box = document.createElement("div");
  box.className = "pd-box"; box.setAttribute("role", "dialog"); box.setAttribute("aria-modal", "true"); box.setAttribute("aria-labelledby", "pd-dlg-title");
  const h = document.createElement("h2"); h.id = "pd-dlg-title"; h.textContent = `Save ${filename}`;
  const p = document.createElement("p"); p.textContent = `${why} Copy this text and paste it into a file named ${filename}.`;
  const ta = document.createElement("textarea"); ta.readOnly = true; ta.value = data; ta.setAttribute("aria-label", `Contents of ${filename}`);
  const row = document.createElement("div"); row.className = "pd-row";
  const copy = document.createElement("button"); copy.type = "button"; copy.textContent = "Copy";
  const close = document.createElement("button"); close.type = "button"; close.textContent = "Close"; close.className = "pd-ghost";
  const note = document.createElement("span"); note.setAttribute("role", "status");
  const shut = () => { back.remove(); document.removeEventListener("keydown", esc); };
  const esc = (e: KeyboardEvent) => { if (e.key === "Escape") shut(); };
  copy.onclick = async () => { try { await navigator.clipboard.writeText(data); note.textContent = "Copied."; } catch { ta.select(); note.textContent = "Press Ctrl+C (or ⌘C) to copy the selected text."; } };
  close.onclick = shut;
  document.addEventListener("keydown", esc);
  row.append(copy, close, note); box.append(h, p, ta, row); back.append(box); document.body.append(back);
  copy.focus();
}

async function saveFile(filename: string, data: string) {
  try {
    const c = (window as unknown as { claude?: { use(n: string): Promise<{ save(r: { filename: string; data: string }): Promise<unknown> } | null> } }).claude;
    const d = c?.use ? await c.use("downloads") : null;
    if (!d) { copyBox(filename, data, "This view cannot save files by itself."); return; }
    await d.save({ filename, data });
  } catch (e) {
    const code = (e as { code?: string } | null)?.code;
    if (code === "declined") return; // the person said no
    copyBox(filename, data, code === "rate_limited" ? "Another save is waiting for an answer." : "The file could not be saved directly.");
  }
}

/* ---------- a note at the top when saving is not the normal kind ---------- */
function note(text: string | null) {
  const el = document.getElementById("pd-note");
  if (!el) return;
  el.textContent = text ?? "";
  el.hidden = !text;
  document.body.style.paddingTop = text ? `${el.offsetHeight}px` : ""; // the note is fixed at the top: make room so it covers nothing
}

function failureScreen(reason: string, seed: Record<string, string>) {
  const root = document.getElementById("root") as HTMLElement;
  root.textContent = "";
  const wrap = document.createElement("main"); wrap.className = "pd-fail";
  const h = document.createElement("h1"); h.textContent = "Could not load your saved data";
  const p = document.createElement("p"); p.textContent = `${reason}. Your data has not been changed. Try again; if this keeps happening, wait a minute and reload.`;
  const retry = document.createElement("button"); retry.type = "button"; retry.textContent = "Try again"; retry.onclick = () => location.reload();
  const go = document.createElement("button"); go.type = "button"; go.className = "pd-ghost"; go.textContent = "Continue without saving";
  go.onclick = () => { startUnsaved(seed); mount(); };
  wrap.append(h, p, retry, go); root.append(wrap); retry.focus();
}

function mount() {
  const root = document.getElementById("root") as HTMLElement;
  root.textContent = "";
  try { const t = localStorage.getItem("paceday_theme"); document.documentElement.dataset.theme = t === "light" || t === "dark" ? t : matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark"; } catch { /* keeps the page's own default */ }
  createRoot(root).render(
    <StrictMode>
      <AppProvider>
        <AiProvider>
          <Shell><Routed /></Shell>
        </AiProvider>
      </AppProvider>
    </StrictMode>,
  );
}

async function start() {
  (globalThis as { __paceday?: unknown }).__paceday = { save: (f: string, d: string) => saveFile(f, d), flush: flushAll };
  onStatus(({ problem }) => note(problem));
  window.addEventListener("pagehide", () => { void flushAll(); });
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") void flushAll(); });
  // The rates cache starts from a saved copy, because this page cannot reach the rate services; "Rates" then shows its date.
  const seed = { [RATES_KEY]: JSON.stringify({ ...snapshot, fetchedAt: new Date(`${snapshot.asOf}T00:00:00Z`).getTime() }) };
  try { await boot(seed); }
  catch (e) { failureScreen(e instanceof Error ? e.message.replace(/^./, (c) => c.toUpperCase()) : "Claude could not be reached", seed); return; }
  mount();
}
void start();
