import { categoryFromWords } from "./quickAdd";
import type { CurrencyCode, ISODate, Money, Transaction } from "./types";
import { isValidISODate, parseAmount } from "./validate";
import { CURRENCY_CODES, toMinor } from "../currency/money";

export const MAX_IMPORT_BYTES = 2_000_000;
export const MAX_IMPORT_ROWS = 5000;
const EARLIEST = "2000-01-01";

/* ---------- 1. reading the file ---------- */

const DELIMS = [",", ";", "\t", "|"] as const;

/**
 * The separator a file uses. Each of the first 30 non-empty lines (separators inside quotes do not count) votes with how many times it holds a
 * separator, and the one that appears the same number of times on the most lines wins, so a title line above the table, or commas inside the
 * descriptions of a semicolon file, cannot change the answer. A tie goes to the separator used most on the first line. A one-column file counts as comma.
 */
export function sniffDelimiter(text: string): string {
  const t = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const lines: Record<string, number>[] = [];
  let cur: Record<string, number> = { ",": 0, ";": 0, "\t": 0, "|": 0 };
  let q = false, any = false;
  const end = () => { if (any) lines.push(cur); cur = { ",": 0, ";": 0, "\t": 0, "|": 0 }; any = false; };
  for (let i = 0; i < t.length && lines.length < 30; i++) {
    const c = t[i];
    if (c === '"') { q = !q; any = true; }
    else if (!q && (c === "\n" || c === "\r")) end();
    else { if (c.trim() || c === "\t") any = true; if (!q && c in cur) cur[c]++; }
  }
  end();
  const score = (d: string): number => {
    const freq = new Map<number, number>();
    for (const l of lines) if (l[d] > 0) freq.set(l[d], (freq.get(l[d]) ?? 0) + 1);
    return Math.max(0, ...freq.values());
  };
  const first = lines[0] ?? { ",": 0 };
  return DELIMS.reduce((best, d) => (score(d) > score(best) || (score(d) === score(best) && (first[d] ?? 0) > (first[best] ?? 0)) ? d : best), ",");
}

/** A forgiving CSV reader: BOM, CRLF/CR/LF, quoted cells with commas, quotes ("") and line breaks. Empty lines are dropped. */
export function parseCsv(text: string, delimiter?: string): string[][] {
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const d = delimiter ?? sniffDelimiter(text);
  const rows: string[][] = [];
  let row: string[] = [], field = "", q = false;
  const endRow = () => { row.push(field); field = ""; if (row.some((c) => c.trim() !== "")) rows.push(row); row = []; };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"') { if (text[i + 1] === '"') { field += '"'; i++; } else q = false; } else field += c;
    } else if (c === '"' && field === "") q = true;
    else if (c === d) { row.push(field); field = ""; }
    else if (c === "\n" || c === "\r") endRow(); // CRLF ends the row twice; the second, empty row is dropped (so are rows of only blank cells)
    else field += c;
  }
  if (field !== "" || row.length) endRow();
  return rows;
}

/**
 * Turns the bytes of a file into text. Banks and spreadsheets save in three ways: UTF-8 (the usual), UTF-16 with a
 * byte-order mark (Excel's "Unicode Text"), and Windows-1252 (older exports from many European banks: ä, ü, €).
 */
export function decodeBytes(bytes: Uint8Array): string {
  // (the decoder drops the byte-order mark itself)
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes);
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder("utf-16be").decode(bytes);
  try { return new TextDecoder("utf-8", { fatal: true }).decode(bytes); } catch { return new TextDecoder("windows-1252").decode(bytes); }
}

/** Control characters other than tab and line breaks: a text file has none, a picture, a zip or a database has plenty. */
const BINARY = /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/;

/** Undo the apostrophe our own export puts before text that a spreadsheet could read as a formula. */
export const unguard = (v: string) => (/^'[=+\-@\t\r]/.test(v) ? v.slice(1) : v);

/* ---------- 2. dates ---------- */

export type DateOrder = "dmy" | "mdy" | "ymd";
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

function iso(y: number, m: number, d: number): ISODate | null {
  if (y < 100) y += 2000;
  const s = `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  return isValidISODate(s) ? s : null;
}

const NUMERIC = /^(\d{1,4})[./\-\s](\d{1,2})[./\-\s](\d{1,4})$/;

/** A date cell as YYYY-MM-DD, or null. `order` only matters for numeric forms like 03/04/2026. A time after the date is ignored. */
export function parseDateCell(raw: string, order: DateOrder): ISODate | null {
  const v = raw.trim().replace(/[T\s]\d{1,2}:\d{2}(:\d{2})?(\.\d+)?\s*(am|pm|z)?$/i, "").replace(/,/g, " ").replace(/\s+/g, " ").trim();
  if (!v) return null;
  let m = v.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/);
  if (m) return iso(Number(m[1]), Number(m[2]), Number(m[3]));
  m = v.match(/^(\d{1,2})[ \-./]([A-Za-z]{3,9})\.?[ \-./](\d{2}|\d{4})$/);
  if (m) { const mo = MONTHS.indexOf(m[2].toLowerCase().slice(0, 3)); return mo < 0 ? null : iso(Number(m[3]), mo + 1, Number(m[1])); }
  m = v.match(/^([A-Za-z]{3,9})\.? (\d{1,2})(?:st|nd|rd|th)? (\d{2}|\d{4})$/);
  if (m) { const mo = MONTHS.indexOf(m[1].toLowerCase().slice(0, 3)); return mo < 0 ? null : iso(Number(m[3]), mo + 1, Number(m[2])); }
  m = v.match(NUMERIC);
  if (!m) return null;
  const [a, b, c] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (m[1].length === 4) return iso(a, b, c);
  if (m[3].length !== 2 && m[3].length !== 4) return null;
  return order === "mdy" ? iso(c, a, b) : iso(c, b, a);
}

/** Which way round numeric dates are written. "ambiguous" means every date could be read both ways. */
export function detectDateOrder(cells: string[]): DateOrder | "ambiguous" {
  let dmy = false, mdy = false, ymd = false;
  for (const raw of cells) {
    const m = raw.trim().match(NUMERIC);
    if (!m) continue;
    if (m[1].length === 4) { ymd = true; continue; }
    if (Number(m[1]) > 12) dmy = true;
    if (Number(m[2]) > 12) mdy = true;
  }
  if (dmy && !mdy) return "dmy";
  if (mdy && !dmy) return "mdy";
  if (ymd && !dmy && !mdy) return "ymd";
  return "ambiguous";
}

/* ---------- 3. amounts ---------- */

export interface AmountCell { negative: boolean; value: number; currency: CurrencyCode | null; /** names a currency Paceday does not have (£, ¥, CHF …) */ foreign: boolean }
const SYMBOL: Record<string, CurrencyCode> = { $: "USD", "€": "EUR", "₹": "INR" };
const FOREIGN_TEST = /[£¥₩₽₺₪฿₫₴₦₱]|\b(?:gbp|jpy|chf|cad|aud|cny|rmb|sek|nok|dkk|pln|brl|mxn|zar|sgd|hkd|nzd|aed|krw|thb|try|rub|czk|huf)\b/i;
const FOREIGN_ALL = new RegExp(FOREIGN_TEST.source, "gi");

/**
 * "-4.50", "(4.50)", "4.50-", "4.50 DR", "2000.00 CR", "€12,50", "USD 5", "₹1,00,000", "1'234.50" -> sign, size and any currency the cell names.
 * A DR (debit) or CR (credit) after the number decides the sign on its own: DR is money out, CR is money in. Null if it is not a nonzero amount.
 */
export function parseAmountCell(raw: string): AmountCell | null {
  let v = raw.replace(/[\u00a0\u202f]/g, " ").trim();
  if (!v) return null;
  let marker: "debit" | "credit" | null = null;
  const dc = v.match(/\s*(?<=[\d)\s])(dr|db|debit|cr|credit)\b\.?$/i);
  if (dc && dc.index !== undefined && dc.index > 0) { marker = /^(dr|db|debit)$/i.test(dc[1]) ? "debit" : "credit"; v = v.slice(0, dc.index).trim(); }
  let negative = false;
  const paren = v.match(/^\((.*)\)$/);
  if (paren) { negative = true; v = paren[1].trim(); }
  let currency: CurrencyCode | null = null;
  const foreign = FOREIGN_TEST.test(v);
  if (foreign) v = v.replace(FOREIGN_ALL, "").trim();
  const sym = v.match(/[$€₹]/);
  if (sym) currency = SYMBOL[sym[0]];
  const code = v.match(/\b(usd|eur|inr)\b/i);
  if (code) currency = code[1].toUpperCase() as CurrencyCode;
  v = v.replace(/[$€₹]/g, "").replace(/\b(usd|eur|inr)\b/gi, "").trim();
  if (/^[-−–]/.test(v)) { negative = !negative; v = v.slice(1).trim(); }
  else if (/[-−–]$/.test(v)) { negative = !negative; v = v.slice(0, -1).trim(); }
  else if (v.startsWith("+")) v = v.slice(1).trim();
  v = v.replace(/^(\d{1,3})((?:['’]\d{3})+)(\.\d+)?$/, (_m, a: string, b: string, c?: string) => a + b.replace(/['’]/g, "") + (c ?? "")); // Swiss 1'234.50
  const n = parseAmount(v);
  if (marker) negative = marker === "debit";
  return n === null ? null : { negative, value: n, currency, foreign };
}

/* ---------- 4. columns ---------- */

export interface Mapping { date: number; description: number; amount: number; debit: number; credit: number; category: number; currency: number; type: number; status: number }
export type MapKey = keyof Mapping;
export const NO_COLUMN = -1;

const WORDS: Record<MapKey, string[]> = {
  date: ["date", "transaction date", "posted", "posting date", "booking date", "value date", "txn date", "datum", "fecha"],
  description: ["description", "what", "name", "payee", "merchant", "memo", "details", "narration", "particulars", "note", "reference", "text", "transaction"],
  amount: ["amount", "sum", "value", "total", "transaction amount", "amt"],
  debit: ["debit", "withdrawal", "withdrawals", "paid out", "money out", "spent", "dr"],
  credit: ["credit", "deposit", "deposits", "paid in", "money in", "received", "cr"],
  category: ["budget", "category", "envelope", "tag"],
  currency: ["currency", "ccy", "cur"],
  type: ["transaction type", "type", "dr/cr", "cr/dr", "debit/credit"],
  status: ["state", "status"],
};

const norm = (v: string) => v.toLowerCase().replace(/[_\-]+/g, " ").replace(/\s+/g, " ").trim();
const SPEND_TYPES = new Set(["debit", "dr", "withdrawal", "purchase", "sale", "expense", "card payment", "pos", "atm", "fee", "charge", "payment out", "transfer out", "direct debit", "standing order"]);
const INCOME_TYPES = new Set(["credit", "cr", "deposit", "income", "top up", "topup", "refund", "interest", "payment", "payment in", "transfer in", "salary"]);
const NOT_DONE = new Set(["reverted", "reversed", "declined", "failed", "pending", "cancelled", "canceled", "rejected", "void", "voided", "expired", "blocked", "on hold", "hold", "authorized", "authorised"]);
/** What a Transaction Type cell says about a row: money out, money in, or nothing we recognise. */
export const classifyType = (v: string): "spending" | "income" | null => { const n = norm(v); return SPEND_TYPES.has(n) ? "spending" : INCOME_TYPES.has(n) ? "income" : null; };
/** Whether a Status cell says the payment did not (yet) happen. */
export const isNotDone = (v: string) => NOT_DONE.has(norm(v));

/** Match column titles to what they mean: exact words first, then titles that contain the word. Each column is used once. */
export function detectColumns(header: string[]): Mapping {
  const h = header.map((x) => unguard(x).trim().toLowerCase());
  const out: Mapping = { date: -1, description: -1, amount: -1, debit: -1, credit: -1, category: -1, currency: -1, type: -1, status: -1 };
  const taken = new Set<number>();
  const keys = Object.keys(WORDS) as MapKey[];
  for (const pass of [0, 1]) {
    for (const k of keys) {
      if (out[k] >= 0) continue;
      const i = h.findIndex((t, j) => !taken.has(j) && t !== "" && !/balance/.test(t) && (pass === 0 ? WORDS[k].includes(t) : WORDS[k].some((w) => w.length > 3 && t.includes(w))));
      if (i >= 0) { out[k] = i; taken.add(i); }
    }
  }
  return out;
}

/* ---------- 5. the table and its settings ---------- */

export type SignMode = "negative-is-spending" | "positive-is-spending";

export interface Table {
  header: string[]; // column titles; "Column 1", "Column 2" … when the file has none
  rows: string[][]; // data rows only
  hasHeader: boolean;
  delimiter: string;
  mapping: Mapping;
  dateOrder: DateOrder | "ambiguous";
  sign: SignMode;
  /** lines above the column names that were not part of the table (account number, statement period …) and were left out */
  titleLines: number;
}

export type AnalyzeResult = { ok: true; table: Table } | { ok: false; error: string };

const looksLikeDate = (c: string) => parseDateCell(c, "dmy") !== null || parseDateCell(c, "mdy") !== null;
const colWidth = (rows: string[][]) => rows.reduce((n, r) => Math.max(n, r.length), 0);

const filled = (r: string[]) => r.filter((c) => c.trim()).length;
const hasAmount = (r: string[]) => r.some((c) => /\d/.test(c) && parseAmountCell(c) !== null);
const isPayment = (r: string[]) => r.some(looksLikeDate) && hasAmount(r);
const looksLikeNames = (r: string[]) => filled(r) >= 2 && !r.some(looksLikeDate) && !hasAmount(r);
const MAX_TITLE_LINES = 30;

/**
 * Many banks put a few lines above the table: the account number, the statement period, a balance. Find the first payment line. The line
 * just above it is the column names if it has as many filled cells as a payment (a two-cell "Statement period, Dec 2026" is a title, not
 * names), or if it is the very first line; anything above the names is a title line. With no column names, lines above the first payment
 * are title lines only if each has fewer filled cells than a payment (so a payment with an unreadable amount is never dropped as a title).
 */
function countTitleLines(all: string[][]): number {
  const d = all.findIndex(isPayment);
  if (d < 1 || d > MAX_TITLE_LINES) return 0;
  const need = filled(all[d]);
  if (looksLikeNames(all[d - 1]) && (d === 1 || filled(all[d - 1]) >= need)) return d - 1;
  return all.slice(0, d).every((r) => filled(r) < need) ? d : 0;
}

export function analyzeCsv(text: string): AnalyzeResult {
  if (text.length > MAX_IMPORT_BYTES) return { ok: false, error: "That file is too big (over 2 MB). Split it into smaller files." };
  if (BINARY.test(text)) return { ok: false, error: "That does not look like a text file. Save your statement as CSV and try again." };
  const delimiter = sniffDelimiter(text);
  const all = parseCsv(text, delimiter);
  if (all.length === 0) return { ok: false, error: "That file is empty." };
  if (all.length > MAX_IMPORT_ROWS + 1) return { ok: false, error: `That file has more than ${MAX_IMPORT_ROWS} rows. Split it into smaller files.` };
  const titleLines = countTitleLines(all);
  const lines = all.slice(titleLines);
  const width = colWidth(lines);
  if (width < 2) return { ok: false, error: "That does not look like a CSV table (I found one column)." };
  const first = lines[0];
  // a title row has no date and no amount in it
  const hasHeader = !first.some((c) => looksLikeDate(c) || (parseAmountCell(c) !== null && /\d/.test(c)));
  const header = hasHeader ? Array.from({ length: width }, (_, i) => first[i] ?? "") : Array.from({ length: width }, (_, i) => `Column ${i + 1}`);
  const rows = (hasHeader ? lines.slice(1) : lines).map((r) => Array.from({ length: width }, (_, i) => r[i] ?? ""));
  if (rows.length === 0) return { ok: false, error: "That file has a header row but no payments." };

  const mapping = hasHeader ? detectColumns(header) : { date: -1, description: -1, amount: -1, debit: -1, credit: -1, category: -1, currency: -1, type: -1, status: -1 };
  const sample = rows.slice(0, 200);
  const col = (i: number) => sample.map((r) => r[i]);
  const share = (i: number, f: (c: string) => boolean) => (sample.length ? col(i).filter(f).length / sample.length : 0);
  const used = () => new Set(Object.values(mapping).filter((i) => i >= 0));
  if (mapping.date < 0) { // guess from the data: the first column that is mostly dates
    for (let i = 0; i < width; i++) if (!used().has(i) && share(i, looksLikeDate) > 0.8) { mapping.date = i; break; }
  }
  if (mapping.amount < 0 && mapping.debit < 0 && mapping.credit < 0) { // the last column that is mostly amounts
    for (let i = width - 1; i >= 0; i--) if (!used().has(i) && share(i, (c) => parseAmountCell(c) !== null && /\d/.test(c)) > 0.8) { mapping.amount = i; break; }
  }
  if (mapping.description < 0) { // the first leftover column that is mostly words
    for (let i = 0; i < width; i++) if (!used().has(i) && share(i, (c) => /\p{L}/u.test(c)) > 0.5) { mapping.description = i; break; }
  }

  if (mapping.type >= 0) { // a column titled "Type" only counts if most of its values say debit or credit
    const vals = col(mapping.type).filter((v) => v.trim());
    if (!vals.length || vals.filter((v) => classifyType(v)).length / vals.length < 0.5) mapping.type = -1;
  }
  const dateOrder = mapping.date >= 0 ? detectDateOrder(col(mapping.date)) : "dmy";
  let neg = 0, pos = 0;
  if (mapping.amount >= 0) for (const c of col(mapping.amount)) { const a = parseAmountCell(c); if (a) { if (a.negative) neg++; else pos++; } }
  // banks write spending as negative, so a tie goes that way; a file with no negatives at all (our own export) reads positive as spending
  const sign: SignMode = neg > 0 && neg >= pos ? "negative-is-spending" : "positive-is-spending";
  return { ok: true, table: { header, rows, hasHeader, delimiter, mapping, dateOrder, sign, titleLines } };
}

/* ---------- 6. turning rows into payments ---------- */

export type SkipReason = "no date" | "bad date" | "future date" | "too old" | "no amount" | "money in" | "zero amount" | "already in Paceday" | "unknown currency" | "not completed";

export interface Draft { line: number; date: ISODate; name: string; category: string; amount: Money; guessed: boolean }
export interface RowResult { line: number; draft: Draft | null; skipped: SkipReason | null }

export interface Settings {
  mapping: Mapping;
  dateOrder: DateOrder;
  sign: SignMode;
  defaultCurrency: CurrencyCode;
  defaultCategory: string;
}
export interface Context { today: ISODate; budgets: string[]; existing: Transaction[] }

const normName = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
const dupKey = (date: string, name: string, c: string, minor: number) => `${date}|${normName(name)}|${c}|${minor}`;

/** A payment's name from a bank's description: tidy spaces, keep it short, never empty. */
// Control characters, zero-width spaces and text-direction overrides can make a name read as something it is not
// (a reversed "moc.elpmaxe", an invisible suffix). Zero-width joiners stay: emoji sequences need them.
const HIDDEN = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u200b\u200e\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/g;
export const cleanName = (raw: string) => {
  const v = unguard(raw).replace(HIDDEN, "").replace(/\s+/g, " ").trim().slice(0, 80);
  return v || "Imported payment";
};

/**
 * Every row of the file as either a payment to add or a reason it is skipped.
 * Money coming in is skipped. Rows already in Paceday (same day, name, amount and currency) are skipped, one-for-one,
 * so two identical coffees in one file both come in, and importing the same file twice adds nothing the second time.
 */
export function draftRows(table: Table, st: Settings, ctx: Context): RowResult[] {
  const seen = new Map<string, number>();
  for (const t of ctx.existing) { const k = dupKey(t.date, t.name, t.amount.currency, t.amount.minor); seen.set(k, (seen.get(k) ?? 0) + 1); }
  const m = st.mapping;
  const cell = (r: string[], i: number) => (i >= 0 ? (r[i] ?? "") : "");
  const out: RowResult[] = [];
  table.rows.forEach((r, idx) => {
    const line = idx + 1 + (table.hasHeader ? 1 : 0) + table.titleLines;
    const skip = (why: SkipReason): void => { out.push({ line, draft: null, skipped: why }); };
    const rawDate = cell(r, m.date);
    if (!rawDate.trim()) return skip("no date");
    const date = parseDateCell(rawDate, st.dateOrder);
    if (!date) return skip("bad date");
    if (date > ctx.today) return skip("future date");
    if (date < EARLIEST) return skip("too old");

    if (m.status >= 0 && isNotDone(cell(r, m.status))) return skip("not completed");

    // how much, and was it spending?
    let value: number | null = null, spending = true, currency: CurrencyCode | null = null, any = false, foreign = false;
    const typed = m.type >= 0 ? classifyType(cell(r, m.type)) : null; // a Transaction Type column decides when the amounts are all positive
    if (m.debit >= 0 || m.credit >= 0) {
      const d = m.debit >= 0 ? parseAmountCell(cell(r, m.debit)) : null;
      const c = m.credit >= 0 ? parseAmountCell(cell(r, m.credit)) : null;
      any = !!(cell(r, m.debit).trim() || cell(r, m.credit).trim());
      if (d) { value = d.value; currency = d.currency; spending = true; foreign = d.foreign; }
      else if (c) { value = c.value; currency = c.currency; spending = false; foreign = c.foreign; }
    } else if (m.amount >= 0) {
      const a = parseAmountCell(cell(r, m.amount));
      any = !!cell(r, m.amount).trim();
      if (a) { value = a.value; currency = a.currency; foreign = a.foreign; spending = typed ? typed === "spending" : st.sign === "negative-is-spending" ? a.negative : !a.negative; }
    }
    if (value === null) {
      const digits = (cell(r, m.amount) + cell(r, m.debit) + cell(r, m.credit)).replace(/\D/g, "");
      return skip(any && /^0+$/.test(digits) ? "zero amount" : "no amount");
    }
    if (!spending) return skip("money in");
    if (foreign) return skip("unknown currency");

    const cur = (() => {
      const col = cell(r, m.currency).trim().toUpperCase();
      if (col) return (CURRENCY_CODES as string[]).includes(col) ? (col as CurrencyCode) : null;
      return currency ?? st.defaultCurrency;
    })();
    if (!cur) return skip("unknown currency");
    const minor = toMinor(value, cur);
    if (minor <= 0) return skip("zero amount");

    const name = cleanName(cell(r, m.description));
    let category: string | null = null;
    const given = unguard(cell(r, m.category)).trim().toLowerCase();
    if (given) category = ctx.budgets.find((b) => b.toLowerCase() === given) ?? null;
    let guessed = false;
    if (!category) {
      const words = name.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
      category = categoryFromWords(words, ctx.budgets, ["card"]);
      guessed = !category;
    }
    const k = dupKey(date, name, cur, minor);
    const left = seen.get(k) ?? 0;
    if (left > 0) { seen.set(k, left - 1); return skip("already in Paceday"); }
    out.push({ line, skipped: null, draft: { line, date, name, category: category ?? st.defaultCategory, amount: { minor, currency: cur }, guessed } });
  });
  return out;
}

/** Counts of why rows were skipped, biggest first. */
export function skippedCounts(rows: RowResult[]): [SkipReason, number][] {
  const n = new Map<SkipReason, number>();
  for (const r of rows) if (r.skipped) n.set(r.skipped, (n.get(r.skipped) ?? 0) + 1);
  return [...n.entries()].sort((a, b) => b[1] - a[1]);
}
