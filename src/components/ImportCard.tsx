"use client";
import { useCallback, useMemo, useRef, useState } from "react";
import { CURRENCIES, CURRENCY_CODES, formatMinor } from "../lib/currency/money";
import { analyzeCsv, decodeBytes, draftRows, MAX_IMPORT_BYTES, NO_COLUMN, skippedCounts, type DateOrder, type MapKey, type Mapping, type SignMode, type Table } from "../lib/engine/csvImport";
import type { CurrencyCode } from "../lib/engine/types";
import { useAi } from "../lib/ai/useAi";
import type { ColumnSuggestion } from "../lib/ai/results";
import { useApp } from "../lib/store/AppProvider";
import { AiColumnsHelper, AiPlaceRows } from "./AiHelpers";
import { Btn, Card, Field, fmtDate, inputCls, uid } from "./ui";

const MAP_LABEL: Record<MapKey, string> = { date: "Date", description: "What it was", amount: "Amount", debit: "Money out (debit)", credit: "Money in (credit)", category: "Budget", currency: "Currency", type: "Type (debit or credit)", status: "Status (skip failed or pending)" };
const MAP_ORDER: MapKey[] = ["date", "description", "amount", "debit", "credit", "type", "status", "category", "currency"];
const SHOWN = 8;

export default function ImportCard() {
  const { state: s, today, dispatch, ratesFor } = useApp();
  const input = useRef<HTMLInputElement>(null);
  const [fileName, setFileName] = useState("");
  const [table, setTable] = useState<Table | null>(null);
  const [mapping, setMapping] = useState<Mapping | null>(null);
  const [order, setOrder] = useState<DateOrder>("dmy");
  const [sign, setSign] = useState<SignMode>("negative-is-spending");
  const [cur, setCur] = useState<CurrencyCode>(s.homeCurrency);
  const [cat, setCat] = useState(s.budgets[0]?.category ?? "");
  const [take, setTake] = useState(false);
  const ai = useAi();
  const [placed, setPlaced] = useState<Map<string, string>>(new Map()); // budgets the AI suggested, by description, for this file only
  const [fileNo, setFileNo] = useState(0); // a new number for every file, so the AI helpers start fresh with it
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{ ids: string[]; msg: string } | null>(null);
  const budgets = useMemo(() => s.budgets.map((b) => b.category), [s.budgets]);
  const defCat = budgets.includes(cat) ? cat : budgets[0] ?? "";

  const reset = () => { setTable(null); setMapping(null); setFileName(""); setError(null); setPlaced(new Map()); setFileNo((n) => n + 1); if (input.current) input.current.value = ""; };
  const choose = async (f: File | undefined) => {
    setDone(null); setError(null); setTake(false); setPlaced(new Map()); setFileNo((n) => n + 1); // the tick-box and any AI suggestions never carry over to the next file
    setTable(null); setMapping(null); setFileName(""); // a file that is refused must not leave the last one's preview (and its Import button) on screen
    if (!f) return;
    if (f.size > MAX_IMPORT_BYTES) { setError("That file is too big (over 2 MB). Split it into smaller files."); return; }
    let text: string;
    try { text = decodeBytes(new Uint8Array(await f.arrayBuffer())); } catch { setError("I could not read that file."); return; }
    const a = analyzeCsv(text);
    if (!a.ok) { setTable(null); setError(a.error); return; }
    setFileName(f.name); setTable(a.table); setMapping(a.table.mapping); setSign(a.table.sign);
    setOrder(a.table.dateOrder === "ambiguous" ? (s.displayCurrency === "USD" ? "mdy" : "dmy") : a.table.dateOrder);
    setCur(s.displayCurrency);
  };

  const rows = useMemo(() => (table && mapping && defCat
    ? draftRows(table, { mapping, dateOrder: order, sign, defaultCurrency: cur, defaultCategory: defCat }, { today, budgets, existing: s.transactions })
    : []), [table, mapping, order, sign, cur, defCat, today, budgets, s.transactions]);
  const base = rows.filter((r) => r.draft).map((r) => r.draft!);
  const ready = base.map((d) => (d.guessed && placed.has(d.name) ? { ...d, category: placed.get(d.name)!, guessed: false, ai: true } : { ...d, ai: false }));
  const unmatched = [...new Set(base.filter((d) => d.guessed && !placed.has(d.name)).map((d) => d.name))];
  const needColumns = !!mapping && (mapping.date < 0 || mapping.description < 0 || (mapping.amount < 0 && mapping.debit < 0 && mapping.credit < 0));
  const applyColumns = useCallback((s: ColumnSuggestion) => { setMapping((m) => (m ? { ...m, ...s.mapping } : m)); if (s.dateOrder) setOrder(s.dateOrder); if (s.sign) setSign(s.sign); setPlaced(new Map()); }, []);
  const addPlaced = useCallback((m: Map<string, string>) => setPlaced((prev) => new Map([...prev, ...m])), []);
  const skipped = skippedCounts(rows);
  const foreign = [...new Set(ready.map((d) => d.amount.currency))].find((c) => c !== s.homeCurrency);
  const rates = ratesFor(foreign ?? s.homeCurrency);
  const noRates = !!foreign && !rates;
  const guessed = ready.filter((d) => d.guessed).length;
  const hasSplit = !!mapping && (mapping.debit >= 0 || mapping.credit >= 0);

  const run = () => {
    if (!ready.length || !rates) return;
    const items = ready.map((d) => ({ id: uid(), date: d.date, name: d.name, category: d.category, amount: d.amount }));
    dispatch({ type: "importTransactions", items, rates, takeFromBalance: take });
    setDone({ ids: items.map((i) => i.id), msg: `Imported ${items.length} ${items.length === 1 ? "payment" : "payments"}${take ? " and took them from your balance" : ". Your balance did not change"}.` });
    reset();
  };

  const colOptions = (t: Table) => [<option key="none" value={NO_COLUMN}>(none)</option>, ...t.header.map((h, i) => <option key={i} value={i}>{h.trim() || `Column ${i + 1}`}</option>)];

  return (
    <Card title="Import from a bank file (CSV)">
      <div className="space-y-3">
        <Field label="Choose a CSV file">
          <input ref={input} type="file" accept=".csv,text/csv,text/plain" className={inputCls} data-testid="import-file" onChange={(e) => void choose(e.target.files?.[0])} />
        </Field>
        <p className="text-sm text-zinc-600 dark:text-zinc-400">Works with the file your bank lets you download, or with Paceday&apos;s own export. {ai.origin ? "Nothing leaves your device unless you press an AI button and confirm what is sent." : "Nothing leaves your device."}</p>
        {error && <p role="alert" className="text-sm text-red-700 dark:text-red-300">{error}</p>}
        {done && (
          <p role="status" className="text-sm text-emerald-800 dark:text-emerald-300">
            {done.msg} <button type="button" className="link underline" onClick={() => { dispatch({ type: "removeTransactions", ids: done.ids }); setDone(null); }}>Undo import</button>
          </p>
        )}

        {table && mapping && (
          <div className="space-y-4 border-t border-zinc-200 pt-4 dark:border-zinc-800">
            <p className="text-sm">{fileName}: {table.rows.length} {table.rows.length === 1 ? "row" : "rows"} found{table.hasHeader ? "" : " (no title row)"}.{table.titleLines > 0 && ` Left out ${table.titleLines} ${table.titleLines === 1 ? "line" : "lines"} above the column names.`}</p>

            <fieldset className="grid gap-3 sm:grid-cols-2">
              <legend className="mb-1 text-sm font-medium">Which column is which?</legend>
              {MAP_ORDER.map((k) => (
                <Field key={k} label={MAP_LABEL[k]}>
                  <select className={inputCls} value={mapping[k]} onChange={(e) => setMapping({ ...mapping, [k]: Number(e.target.value) })}>{colOptions(table)}</select>
                </Field>
              ))}
            </fieldset>

            {needColumns && <AiColumnsHelper key={fileNo} table={table} onApply={applyColumns} />}

            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Dates are written as">
                <select className={inputCls} value={order} onChange={(e) => setOrder(e.target.value as DateOrder)}>
                  <option value="dmy">Day / Month / Year</option><option value="mdy">Month / Day / Year</option><option value="ymd">Year-Month-Day</option>
                </select>
              </Field>
              {!hasSplit && (
                <Field label="In the Amount column, spending is">
                  <select className={inputCls} value={sign} onChange={(e) => setSign(e.target.value as SignMode)}>
                    <option value="negative-is-spending">Negative (like -4.50)</option><option value="positive-is-spending">Positive (like 4.50)</option>
                  </select>
                </Field>
              )}
              <Field label="Currency when the file does not say">
                <select className={inputCls} value={cur} onChange={(e) => setCur(e.target.value as CurrencyCode)}>{CURRENCY_CODES.map((c) => <option key={c} value={c}>{c} · {CURRENCIES[c].name}</option>)}</select>
              </Field>
              <Field label="Budget for rows I cannot place">
                <select className={inputCls} value={defCat} onChange={(e) => setCat(e.target.value)}>{budgets.map((b) => <option key={b}>{b}</option>)}</select>
              </Field>
            </div>

            <label className="flex items-start gap-2 text-sm">
              <input type="checkbox" className="mt-1" checked={take} onChange={(e) => setTake(e.target.checked)} />
              <span>Also take these payments from my balance. Leave this off if your balance already includes them, which is usual for a bank file.</span>
            </label>

            <div aria-live="polite" className="space-y-1 text-sm">
              <p className="font-medium">{ready.length} {ready.length === 1 ? "payment is" : "payments are"} ready to import.</p>
              {skipped.length > 0 && <p className="text-zinc-600 dark:text-zinc-400">Skipped: {skipped.map(([why, n]) => `${n} ${why}`).join(", ")}.</p>}
              {guessed > 0 && <p className="text-zinc-600 dark:text-zinc-400">{guessed} could not be matched to a budget and will go to {defCat}. You can change that later on the list.</p>}
              {ready.some((d) => d.ai) && <p className="text-zinc-600 dark:text-zinc-400">{ready.filter((d) => d.ai).length} {ready.filter((d) => d.ai).length === 1 ? "budget was" : "budgets were"} suggested by AI (marked below). Check them before importing.</p>}
              {noRates && <p role="alert" className="text-red-700 dark:text-red-300">Exchange rates are unavailable, so I cannot convert {foreign} yet. Try again in a moment.</p>}
              {(mapping.date < 0 || (mapping.amount < 0 && mapping.debit < 0 && mapping.credit < 0)) && <p role="alert" className="text-red-700 dark:text-red-300">Pick which column holds the date and which holds the amount.</p>}
            </div>

            {ready.length > 0 && (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <caption className="mb-1 text-left text-zinc-600 dark:text-zinc-400">First {Math.min(SHOWN, ready.length)} of {ready.length}</caption>
                  <thead><tr><th scope="col" className="pr-3 font-medium">Date</th><th scope="col" className="pr-3 font-medium">What</th><th scope="col" className="pr-3 font-medium">Budget</th><th scope="col" className="text-right font-medium">Amount</th></tr></thead>
                  <tbody>
                    {ready.slice(0, SHOWN).map((d) => (
                      <tr key={d.line} className="border-t border-zinc-200 dark:border-zinc-800">
                        <td className="whitespace-nowrap py-1 pr-3">{fmtDate(d.date)}</td>
                        <td className="max-w-40 break-words py-1 pr-3 [overflow-wrap:anywhere]">{d.name}</td>
                        <td className="py-1 pr-3">{d.category}{d.ai && <span className="ml-1 text-xs text-zinc-600 dark:text-zinc-400">(AI)</span>}</td>
                        <td className="whitespace-nowrap py-1 text-right tabular-nums">{formatMinor(d.amount.minor, d.amount.currency)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            <AiPlaceRows key={fileNo} names={unmatched} budgets={budgets} onPlaced={addPlaced} />

            <div className="flex flex-wrap gap-2">
              <Btn disabled={!ready.length || noRates} onClick={run}>Import {ready.length} {ready.length === 1 ? "payment" : "payments"}</Btn>
              <Btn variant="ghost" onClick={reset}>Cancel</Btn>
            </div>
          </div>
        )}
      </div>
    </Card>
  );
}
