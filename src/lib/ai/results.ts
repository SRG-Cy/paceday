// Turning what the model said into something safe to use. The model's words are never trusted: a budget must be one that exists,
// a column number must be inside the file, and anything else is dropped. None of this runs or saves anything by itself.
import type { Mapping, MapKey, DateOrder, SignMode } from "../engine/csvImport";

/** The first {...} in the text, parsed. The model may wrap its JSON in a code fence or a sentence. */
export function jsonFrom(text: string): unknown {
  const a = text.indexOf("{"), b = text.lastIndexOf("}");
  if (a < 0 || b <= a) return null;
  try { return JSON.parse(text.slice(a, b + 1)); } catch { return null; }
}

/** One entry per description: an existing budget, or null. Anything the model gets wrong becomes null. */
export function parseCategories(text: string, count: number, budgets: string[]): (string | null)[] {
  const out: (string | null)[] = Array.from({ length: count }, () => null);
  const j = jsonFrom(text);
  if (!j || typeof j !== "object" || Array.isArray(j)) return out;
  const list = (j as { results?: unknown }).results;
  if (!Array.isArray(list)) return out;
  const canon = new Map(budgets.map((b) => [b.trim().toLowerCase(), b] as const));
  const seen = new Set<number>();
  for (const e of list.slice(0, count + 5)) {
    if (!e || typeof e !== "object" || Array.isArray(e)) continue;
    const { i, budget } = e as { i?: unknown; budget?: unknown };
    if (typeof i !== "number" || !Number.isInteger(i) || i < 0 || i >= count || seen.has(i)) continue;
    seen.add(i);
    if (typeof budget !== "string") continue;
    out[i] = canon.get(budget.trim().toLowerCase()) ?? null;
  }
  return out;
}

export interface ColumnSuggestion { mapping: Partial<Mapping>; dateOrder?: DateOrder; sign?: SignMode }
const KEYS: MapKey[] = ["date", "description", "amount", "debit", "credit", "type", "status", "category", "currency"];

/** Column numbers must be whole numbers inside the file, and one column cannot play two parts. Returns null if nothing usable came back. */
export function parseColumns(text: string, width: number): ColumnSuggestion | null {
  const j = jsonFrom(text);
  if (!j || typeof j !== "object" || Array.isArray(j)) return null;
  const o = j as Record<string, unknown>;
  const mapping: Partial<Mapping> = {};
  const used = new Set<number>();
  for (const k of KEYS) {
    const v = o[k];
    if (typeof v !== "number" || !Number.isInteger(v) || v < -1 || v >= width) continue;
    if (v >= 0 && used.has(v)) continue;
    if (v >= 0) used.add(v);
    mapping[k] = v;
  }
  if ((mapping.debit ?? -1) >= 0 || (mapping.credit ?? -1) >= 0) { if ((mapping.amount ?? -1) >= 0) mapping.amount = -1; } // separate money-in and money-out columns win
  const dateOrder = o.dateOrder === "dmy" || o.dateOrder === "mdy" || o.dateOrder === "ymd" ? o.dateOrder : undefined;
  const sign = o.sign === "negative-is-spending" || o.sign === "positive-is-spending" ? o.sign : undefined;
  const found = Object.values(mapping).some((v) => v !== undefined && v >= 0);
  return found ? { mapping, dateOrder, sign } : null;
}

export const isOk = (text: string) => /^\W*ok\W*$/i.test(text.trim());
