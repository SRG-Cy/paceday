"use client";
import { useRef, useState } from "react";
import { askSpec, categorySpec, columnsSpec, LIMITS, weeklySpec } from "../lib/ai/prompts";
import { parseCategories, parseColumns, type ColumnSuggestion } from "../lib/ai/results";
import { financeSummary, weekSummary } from "../lib/ai/summary";
import { cleanAnswer } from "../lib/ai/text";
import { useAi, useAiCall } from "../lib/ai/useAi";
import type { MapKey, Table } from "../lib/engine/csvImport";
import { useApp } from "../lib/store/AppProvider";
import AiPreview from "./AiPreview";
import { Btn, Card, Field, inputCls } from "./ui";

const LABEL: Record<MapKey, string> = { date: "Date", description: "What it was", amount: "Amount", debit: "Money out", credit: "Money in", category: "Budget", currency: "Currency", type: "Type", status: "Status" };
const ORDER_LABEL = { dmy: "day / month / year", mdy: "month / day / year", ymd: "year-month-day" } as const;
const SIGN_LABEL = { "negative-is-spending": "negative amounts are spending", "positive-is-spending": "positive amounts are spending" } as const;

/** Quick-add: the text matched no budget and the person is choosing. This offers a suggestion, which still needs a click. */
export function AiCategoryHelper({ name, categories, onUse }: { name: string; categories: string[]; onUse: (category: string) => void }) {
  const ai = useAi();
  const [pick, setPick] = useState<{ category: string | null } | null>(null);
  const call = useAiCall((text) => setPick({ category: parseCategories(text, 1, categories)[0] }));
  if (!ai.ready("categorise")) return null;
  return (
    <div className="mt-2 space-y-2 text-sm">
      {call.stage === "idle" && !pick && <Btn variant="ghost" onClick={() => call.start(categorySpec([name], categories))}>Ask AI which budget</Btn>}
      <AiPreview call={call} />
      {pick && (
        <p role="status" aria-live="polite">
          {pick.category
            ? <>AI suggests <span className="font-medium">{pick.category}</span>. <Btn variant="ghost" onClick={() => onUse(pick.category!)}>Use {pick.category}</Btn></>
            : "AI could not tell which budget fits. Pick one above."}
        </p>
      )}
    </div>
  );
}

/** Import: rows that matched no budget. The answers are applied to the preview only; nothing is imported until the person imports. */
export function AiPlaceRows({ names, budgets, onPlaced }: { names: string[]; budgets: string[]; onPlaced: (placed: Map<string, string>) => void }) {
  const ai = useAi();
  const asked = useRef<string[]>([]);
  const [note, setNote] = useState<string | null>(null);
  const call = useAiCall((text) => {
    const cats = parseCategories(text, asked.current.length, budgets);
    const m = new Map<string, string>(); cats.forEach((c, i) => { if (c) m.set(asked.current[i], c); });
    onPlaced(m); setNote(`AI placed ${m.size} of ${asked.current.length}. The rest stay in your default budget. Check the list below before importing.`);
  });
  if (!ai.ready("categorise") || (!names.length && !note)) return null; // once everything is placed the note stays, so the person sees what happened
  const n = Math.min(names.length, LIMITS.descriptions);
  return (
    <div className="space-y-2 text-sm">
      {call.stage === "idle" && names.length > 0 && <Btn variant="ghost" onClick={() => { asked.current = names.slice(0, LIMITS.descriptions); setNote(null); call.start(categorySpec(asked.current, budgets)); }}>Ask AI to place {n} unmatched {n === 1 ? "payment" : "payments"}</Btn>}
      <AiPreview call={call} />
      {note && <p role="status" aria-live="polite">{note}</p>}
    </div>
  );
}

/** Import: the file's columns could not be worked out. */
export function AiColumnsHelper({ table, onApply }: { table: Table; onApply: (s: ColumnSuggestion) => void }) {
  const ai = useAi();
  const [sug, setSug] = useState<{ s: ColumnSuggestion | null } | null>(null);
  const call = useAiCall((text) => setSug({ s: parseColumns(text, table.header.length) }));
  if (!ai.ready("columns")) return null;
  const col = (i: number) => table.header[i]?.trim() || `Column ${i + 1}`;
  const parts = sug?.s ? (Object.entries(sug.s.mapping) as [MapKey, number][]).filter(([, v]) => v >= 0).map(([k, v]) => `${LABEL[k]}: ${col(v)}`) : [];
  return (
    <div className="space-y-2 text-sm">
      {call.stage === "idle" && !sug && <Btn variant="ghost" onClick={() => call.start(columnsSpec(table.header, table.rows))}>Ask AI to read the columns</Btn>}
      <AiPreview call={call} />
      {sug && (
        <div role="status" aria-live="polite" className="space-y-2">
          {sug.s ? (
            <>
              <p>AI thinks: {parts.join(", ")}{sug.s.dateOrder ? `; dates are ${ORDER_LABEL[sug.s.dateOrder]}` : ""}{sug.s.sign ? `; ${SIGN_LABEL[sug.s.sign]}` : ""}.</p>
              <div className="flex gap-2"><Btn onClick={() => { onApply(sug.s!); setSug(null); }}>Use this</Btn><Btn variant="ghost" onClick={() => setSug(null)}>Ignore</Btn></div>
            </>
          ) : <p>AI could not work out the columns. Pick them yourself below.</p>}
        </div>
      )}
    </div>
  );
}

/** Reports: a question about the person's money, and a short note about their week. Answers are shown as plain text and nothing is saved. */
export function AiAskCard() {
  const ai = useAi(); const { state, today } = useApp();
  const [q, setQ] = useState(""); const [answer, setAnswer] = useState<{ kind: "ask" | "week"; text: string } | null>(null);
  const ask = useAiCall((text) => setAnswer({ kind: "ask", text: cleanAnswer(text) }));
  const week = useAiCall((text) => setAnswer({ kind: "week", text: cleanAnswer(text) }));
  const canAsk = ai.ready("ask"), canWeek = ai.ready("weekly");
  if (!canAsk && !canWeek) return null;
  const busy = ask.stage !== "idle" || week.stage !== "idle";
  return (
    <Card title="Ask about your money (AI)">
      <div className="space-y-4 text-sm">
        <p className="text-zinc-600 dark:text-zinc-400">You will see exactly what is sent before anything leaves your device. Answers can be wrong: check the numbers against your own screens. This is general budgeting help, not financial advice.</p>
        {canAsk && (
          <form className="space-y-2" onSubmit={(e) => { e.preventDefault(); if (q.trim() && !busy) { setAnswer(null); ask.start(askSpec(q, financeSummary(state, today, { payments: ai.settings.sharePayments }))); } }}>
            <Field label="Your question">
              <input className={inputCls} value={q} maxLength={LIMITS.questionChars} onChange={(e) => setQ(e.target.value)} placeholder="Can I afford a 60 dinner on Friday?" autoComplete="off" data-testid="ai-question" />
            </Field>
            <Btn type="submit" disabled={!q.trim() || busy}>Ask</Btn>
          </form>
        )}
        {canWeek && <div><Btn variant="ghost" disabled={busy} onClick={() => { setAnswer(null); week.start(weeklySpec(weekSummary(state, today, { payments: ai.settings.sharePayments }))); }}>Write a short note about my week</Btn></div>}
        <AiPreview call={ask} />
        <AiPreview call={week} />
        {answer && (
          <div role="status" aria-live="polite" className="space-y-1 rounded-2xl border border-zinc-300 p-3 dark:border-zinc-700" data-testid="ai-answer-box">
            <p className="text-xs font-medium uppercase tracking-wide text-zinc-600 dark:text-zinc-400">{answer.kind === "ask" ? "AI answer" : "AI note"} (may be wrong)</p>
            <p className="whitespace-pre-wrap break-words" data-testid="ai-answer">{answer.text}</p>
            <Btn variant="ghost" onClick={() => setAnswer(null)}>Clear</Btn>
          </div>
        )}
      </div>
    </Card>
  );
}
