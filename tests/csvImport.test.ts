import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  analyzeCsv, cleanName, decodeBytes, detectColumns, detectDateOrder, draftRows, MAX_IMPORT_BYTES, MAX_IMPORT_ROWS, parseAmountCell, parseCsv, parseDateCell, skippedCounts,
  sniffDelimiter, unguard, type Settings, type Table,
} from "../src/lib/engine/csvImport";
import { CSV_BOM, spendingCsv } from "../src/lib/engine/csv";
import { toMajor } from "../src/lib/currency/money";
import { reduce } from "../src/lib/store/reducer";
import { isPlannerState } from "../src/lib/store/storage";
import { fixtureState, SAMPLE_TODAY } from "./fixtures/plannerFixture";
import type { CurrencyCode, Transaction } from "../src/lib/engine/types";

const T = SAMPLE_TODAY; // 2026-12-24
const BUDGETS = ["Food", "Fun", "Transport", "Home", "Gifts", "Clothes"];
const rates = { base: "USD" as const, asOf: T, fetchedAt: 0, source: "t", rates: { USD: 1, EUR: 0.9, INR: 85 } };

function load(text: string, over: Partial<Settings> = {}, existing: Transaction[] = []) {
  const a = analyzeCsv(text);
  if (!a.ok) throw new Error(a.error);
  const t = a.table;
  const st: Settings = { mapping: t.mapping, dateOrder: t.dateOrder === "ambiguous" ? "dmy" : t.dateOrder, sign: t.sign, defaultCurrency: "USD", defaultCategory: "Food", ...over };
  return { table: t, st, rows: draftRows(t, st, { today: T, budgets: BUDGETS, existing }) };
}

describe("parseCsv", () => {
  it("reads simple rows, with or without a final newline", () => {
    expect(parseCsv("a,b\n1,2")).toEqual([["a", "b"], ["1", "2"]]);
    expect(parseCsv("a,b\n1,2\n")).toEqual([["a", "b"], ["1", "2"]]);
  });
  it("handles CRLF, lone CR and a byte-order mark", () => {
    expect(parseCsv("a,b\r\n1,2\r\n")).toEqual([["a", "b"], ["1", "2"]]);
    expect(parseCsv("a,b\r1,2\r")).toEqual([["a", "b"], ["1", "2"]]);
    expect(parseCsv(CSV_BOM + "a,b\n1,2")).toEqual([["a", "b"], ["1", "2"]]);
  });
  it("handles quotes: commas, doubled quotes and line breaks inside a cell", () => {
    expect(parseCsv('"a,b","say ""hi""","l1\nl2"\n')).toEqual([["a,b", 'say "hi"', "l1\nl2"]]);
  });
  it("keeps empty cells, drops empty lines and rows that are blank all the way across", () => {
    expect(parseCsv("a,,c\n\n,,\n1,2,3\n")).toEqual([["a", "", "c"], ["1", "2", "3"]]);
    expect(parseCsv("a,,c\n,2,\n")).toEqual([["a", "", "c"], ["", "2", ""]]);
  });
  it("reads semicolon, tab and pipe files", () => {
    expect(parseCsv("a;b\n1,5;2")).toEqual([["a", "b"], ["1,5", "2"]]);
    expect(parseCsv("a\tb\n1\t2")).toEqual([["a", "b"], ["1", "2"]]);
    expect(parseCsv("a|b\n1|2")).toEqual([["a", "b"], ["1", "2"]]);
  });
  it("sniffs the delimiter from the first line only, outside quotes", () => {
    expect(sniffDelimiter('"a,b,c";d\n1;2')).toBe(";");
    expect(sniffDelimiter("single\n1")).toBe(",");
    expect(sniffDelimiter("")).toBe(",");
  });
  it("a quote in the middle of an unquoted cell is just a character", () => expect(parseCsv('5" pipe,2')).toEqual([['5" pipe', "2"]]));
  it("an unterminated quote does not hang or throw", () => expect(parseCsv('a,"b\nc').length).toBeGreaterThan(0));
  it("never throws on random text", () => fc.assert(fc.property(fc.string(), (s) => { parseCsv(s); }), { numRuns: 500 }));
});

describe("parseDateCell", () => {
  const ok: [string, "dmy" | "mdy", string][] = [
    ["2026-12-03", "dmy", "2026-12-03"], ["2026/12/03", "dmy", "2026-12-03"], ["2026.12.3", "mdy", "2026-12-03"],
    ["03/12/2026", "dmy", "2026-12-03"], ["03/12/2026", "mdy", "2026-03-12"], ["3-12-26", "dmy", "2026-12-03"], ["03.12.2026", "dmy", "2026-12-03"],
    ["3 Dec 2026", "dmy", "2026-12-03"], ["3-Dec-2026", "mdy", "2026-12-03"], ["3 December 2026", "dmy", "2026-12-03"], ["Dec 3, 2026", "dmy", "2026-12-03"],
    ["December 3 2026", "dmy", "2026-12-03"], ["Dec 3rd, 2026", "dmy", "2026-12-03"], ["Sept 9 2026", "dmy", "2026-09-09"],
    ["2026-12-03T10:30:00Z", "dmy", "2026-12-03"], ["2026-12-03 10:30", "dmy", "2026-12-03"], ["03/12/2026 14:05", "dmy", "2026-12-03"], ["  2026-12-03  ", "dmy", "2026-12-03"],
    ["29 Feb 2028", "dmy", "2028-02-29"],
  ];
  for (const [raw, order, want] of ok) it(`${JSON.stringify(raw)} (${order}) -> ${want}`, () => expect(parseDateCell(raw, order)).toBe(want));
  const bad = ["", "garbage", "2026-02-31", "31/02/2026", "29 Feb 2027", "2026-13-01", "13/13/2026", "3 Foo 2026", "12/2026", "1/2/3/4", "2026-12", "0/0/2026", "12345", "99999-1-1"];
  for (const raw of bad) it(`rejects ${JSON.stringify(raw)}`, () => { expect(parseDateCell(raw, "dmy")).toBeNull(); });
  it("never throws and always gives a valid date or null", () => fc.assert(fc.property(fc.string(), (s) => { const r = parseDateCell(s, "mdy"); expect(r === null || /^\d{4}-\d{2}-\d{2}$/.test(r)).toBe(true); }), { numRuns: 800 }));
});

describe("detectDateOrder", () => {
  it("a first part above 12 means day first", () => expect(detectDateOrder(["03/04/2026", "25/04/2026"])).toBe("dmy"));
  it("a second part above 12 means month first", () => expect(detectDateOrder(["03/04/2026", "04/25/2026"])).toBe("mdy"));
  it("all small numbers are ambiguous", () => expect(detectDateOrder(["03/04/2026", "05/06/2026"])).toBe("ambiguous"));
  it("conflicting evidence is ambiguous", () => expect(detectDateOrder(["25/04/2026", "04/25/2026"])).toBe("ambiguous"));
  it("iso dates and month names do not matter", () => {
    expect(detectDateOrder(["2026-04-03", "2026-05-06"])).toBe("ymd");
    expect(detectDateOrder(["3 Dec 2026"])).toBe("ambiguous");
  });
});

describe("parseAmountCell", () => {
  const ok: [string, boolean, number, CurrencyCode | null][] = [
    ["4.50", false, 4.5, null], ["-4.50", true, 4.5, null], ["(4.50)", true, 4.5, null], ["4.50-", true, 4.5, null], ["+4.50", false, 4.5, null],
    ["−12,50", true, 12.5, null], ["$12", false, 12, "USD"], ["-$12", true, 12, "USD"], ["$-12", true, 12, "USD"], ["€12,50", false, 12.5, "EUR"],
    ["₹1,00,000", false, 100000, "INR"], ["USD 5", false, 5, "USD"], ["12 eur", false, 12, "EUR"], ["1.234,56", false, 1234.56, null], ["1,234.56", false, 1234.56, null],
    ["(€1.234,56)", true, 1234.56, "EUR"], ["  12\u00a0 ", false, 12, null],
  ];
  for (const [raw, neg, val, cur] of ok) it(`${JSON.stringify(raw)}`, () => { const a = parseAmountCell(raw)!; expect(a).not.toBeNull(); expect(a.negative).toBe(neg); expect(a.value).toBeCloseTo(val, 6); expect(a.currency).toBe(cur); });
  for (const raw of ["", "abc", "0", "0.00", "-0", "(0)", "1e5", "NaN", "12abc", "--5", "1..2", "$"]) it(`rejects ${JSON.stringify(raw)}`, () => expect(parseAmountCell(raw)).toBeNull());
  it("never throws", () => fc.assert(fc.property(fc.string(), (s) => { parseAmountCell(s); }), { numRuns: 800 }));
});

describe("detectColumns", () => {
  it("finds the usual bank titles", () => {
    expect(detectColumns(["Date", "Description", "Amount", "Balance"])).toMatchObject({ date: 0, description: 1, amount: 2, debit: -1, credit: -1 });
    expect(detectColumns(["Transaction Date", "Narration", "Withdrawal", "Deposit", "Closing Balance"])).toMatchObject({ date: 0, description: 1, debit: 2, credit: 3, amount: -1 });
    expect(detectColumns(["Posted", "Payee", "Money out", "Money in", "Currency", "Category"])).toMatchObject({ date: 0, description: 1, debit: 2, credit: 3, currency: 4, category: 5 });
  });
  it("a balance column is never taken for the amount, even when its title holds an amount word", () => {
    expect(detectColumns(["Date", "Details", "Running balance total"]).amount).toBe(-1);
    expect(detectColumns(["Date", "Details", "Balance amount", "Amount"]).amount).toBe(3);
  });
  it("one column cannot fill two roles", () => {
    const m = detectColumns(["Date description", "Amount"]);
    expect(m).toMatchObject({ date: 0, description: -1, amount: 1 });
  });
  it("matches our own export", () => expect(detectColumns(["Date", "Description", "Budget", "Amount", "Currency"])).toEqual({ date: 0, description: 1, category: 2, amount: 3, currency: 4, debit: -1, credit: -1, type: -1, status: -1 }));
  it("never uses a balance column as the amount, and uses each column once", () => {
    const m = detectColumns(["Date", "Balance", "Amount"]);
    expect(m.amount).toBe(2);
    const used = Object.values(m).filter((i) => i >= 0);
    expect(new Set(used).size).toBe(used.length);
  });
  it("ignores case, spaces and the export's formula guard", () => expect(detectColumns(["  DATE ", "'-Description"]).date).toBe(0));
  it("finds nothing in untitled gibberish", () => expect(Object.values(detectColumns(["x", "y", "z"])).every((i) => i === -1)).toBe(true));
});

describe("analyzeCsv", () => {
  const bank = "Date,Description,Amount,Balance\n2026-12-20,Corner cafe coffee,-4.50,100\n2026-12-21,Salary,2600.00,2700\n2026-12-22,Metro ticket,-2.75,2697\n";
  it("reads a typical bank statement", () => {
    const a = analyzeCsv(bank);
    expect(a.ok && a.table.hasHeader).toBe(true);
    expect(a.ok && a.table.rows).toHaveLength(3);
    expect(a.ok && a.table.mapping).toMatchObject({ date: 0, description: 1, amount: 2 });
    expect(a.ok && a.table.sign).toBe("negative-is-spending");
  });
  it("guesses the sign from which way most amounts point", () => {
    const card = "Date,Merchant,Amount\n2026-12-20,Cafe,4.50\n2026-12-21,Bus,2.75\n2026-12-22,Payment thanks,-100\n";
    const a = analyzeCsv(card);
    expect(a.ok && a.table.sign).toBe("positive-is-spending");
  });
  it("a tie goes to negative-is-spending, and a file with no negatives reads positive as spending", () => {
    const tie = analyzeCsv("Date,Description,Amount\n2026-12-20,Bakery,-3.50\n2026-12-21,Pay,1200\n");
    expect(tie.ok && tie.table.sign).toBe("negative-is-spending");
    const none = analyzeCsv("Date,Description,Amount\n2026-12-20,Bakery,3.50\n2026-12-21,Bus,2\n");
    expect(none.ok && none.table.sign).toBe("positive-is-spending");
  });
  it("works without a header row, guessing columns from the data", () => {
    const a = analyzeCsv("2026-12-20,Corner cafe,-4.50\n2026-12-21,Bus pass,-30.00\n");
    expect(a.ok && a.table.hasHeader).toBe(false);
    expect(a.ok && a.table.mapping).toMatchObject({ date: 0, description: 1, amount: 2 });
    expect(a.ok && a.table.header).toEqual(["Column 1", "Column 2", "Column 3"]);
    expect(a.ok && a.table.rows).toHaveLength(2);
  });
  it("pads short rows so a missing trailing cell cannot break a row", () => {
    const a = analyzeCsv("Date,Description,Amount\n2026-12-20,Cafe\n2026-12-21,Bus,3\n");
    expect(a.ok && a.table.rows[0]).toEqual(["2026-12-20", "Cafe", ""]);
  });
  it("refuses an empty file, a one-column file and a header with no rows", () => {
    for (const t of ["", "\n\n", CSV_BOM, "just words\nmore words\n", "Date,Description,Amount\n"]) expect(analyzeCsv(t).ok, JSON.stringify(t)).toBe(false);
  });
  it("the size limit is exact: the limit itself is fine, one character more is too big", () => {
    const head = "Date,Description,Amount\n2026-01-01,";
    const at = head + "x".repeat(MAX_IMPORT_BYTES - head.length - 2) + ",1";
    expect(at.length).toBe(MAX_IMPORT_BYTES);
    const a = analyzeCsv(at); expect(a.ok).toBe(true);
    const over = analyzeCsv(at + "0"); expect(!over.ok && /too big/.test(over.error)).toBe(true);
  });
  it("refuses files that are too big or have too many rows", () => {
    expect(analyzeCsv("a,b\n" + "x".repeat(2_000_001)).ok).toBe(false);
    const rows = Array.from({ length: MAX_IMPORT_ROWS + 1 }, (_, i) => `2026-01-01,Row ${i},1`).join("\n");
    expect(analyzeCsv("Date,Description,Amount\n" + rows).ok).toBe(false);
    const fine = Array.from({ length: MAX_IMPORT_ROWS }, (_, i) => `2026-01-01,Row ${i},1`).join("\n");
    expect(analyzeCsv("Date,Description,Amount\n" + fine).ok).toBe(true);
  });
  it("never throws on random text", () => fc.assert(fc.property(fc.string(), (s) => { analyzeCsv(s); }), { numRuns: 400 }));
});

describe("draftRows", () => {
  it("turns spending into payments and skips money coming in", () => {
    const { rows } = load("Date,Description,Amount\n2026-12-20,Corner cafe coffee,-4.50\n2026-12-21,Salary,2600\n2026-12-22,Metro ticket,-2.75\n");
    expect(rows.map((r) => r.skipped)).toEqual([null, "money in", null]);
    expect(rows[0].draft).toMatchObject({ date: "2026-12-20", name: "Corner cafe coffee", category: "Food", amount: { minor: 450, currency: "USD" }, guessed: false });
    expect(rows[2].draft).toMatchObject({ category: "Transport", amount: { minor: 275 } });
    expect(rows[0].line).toBe(2);
  });
  it("can be flipped to read positive amounts as spending", () => {
    const { rows } = load("Date,Description,Amount\n2026-12-20,Cafe,4.50\n2026-12-21,Refund,-3\n", { sign: "positive-is-spending" });
    expect(rows.map((r) => r.skipped)).toEqual([null, "money in"]);
  });
  it("uses debit and credit columns when the file has them", () => {
    const { rows } = load("Date,Description,Debit,Credit\n2026-12-20,Cafe,4.50,\n2026-12-21,Pay,,100\n2026-12-22,Both empty,,\n");
    expect(rows.map((r) => r.skipped)).toEqual([null, "money in", "no amount"]);
  });
  it("skips future, impossible, missing and ancient dates, each for its own reason", () => {
    const { rows } = load("Date,Description,Amount\n2026-12-25,Tomorrow,-1\n2026-02-31,Fake,-1\n,Blank,-1\n1999-12-31,Old,-1\n2026-12-24,Today,-1\n");
    expect(rows.map((r) => r.skipped)).toEqual(["future date", "bad date", "no date", "too old", null]);
  });
  it("skips rows with no usable amount, and tells zero from missing", () => {
    const { rows } = load("Date,Description,Amount\n2026-12-20,Zero,0.00\n2026-12-20,Words,abc\n2026-12-20,Empty,\n2026-12-20,Fine,-1\n");
    expect(rows.map((r) => r.skipped)).toEqual(["zero amount", "no amount", "no amount", null]);
  });
  it("an amount that rounds to nothing in its currency is skipped", () => {
    const { rows } = load("Date,Description,Amount\n2026-12-20,Crumb,-0.001\n");
    expect(rows[0].skipped).toBe("zero amount");
  });
  it("uses the file's budget column when it names a budget, else guesses, else the default", () => {
    const { rows } = load("Date,Description,Budget,Amount\n2026-12-20,Mystery,Fun,-5\n2026-12-20,bus fare,nonsense,-5\n2026-12-20,Mystery,,-5\n2026-12-20,Mystery,FOOD,-5\n", { defaultCategory: "Home" });
    expect(rows.map((r) => r.draft?.category)).toEqual(["Fun", "Transport", "Home", "Food"]);
    expect(rows.map((r) => r.draft?.guessed)).toEqual([false, false, true, false]);
  });
  it("a budget the person does not have is never invented", () => {
    const a = analyzeCsv("Date,Description,Amount\n2026-12-20,Corner cafe coffee,-5\n");
    if (!a.ok) throw new Error();
    const r = draftRows(a.table, { mapping: a.table.mapping, dateOrder: "ymd", sign: a.table.sign, defaultCurrency: "USD", defaultCategory: "Other" }, { today: T, budgets: ["Other"], existing: [] });
    expect(r[0].draft?.category).toBe("Other");
  });
  it("does not treat the word card as a gift", () => {
    const { rows } = load("Date,Description,Amount\n2026-12-20,CARD PAYMENT SHOP,-5\n", { defaultCategory: "Home" });
    expect(rows[0].draft?.category).toBe("Home");
  });
  it("reads a currency from the currency column, the amount text, or the default, in that order", () => {
    const { rows } = load("Date,Description,Amount,Currency\n2026-12-20,A,-5,EUR\n2026-12-20,B,-€6,\n2026-12-20,C,-7,\n2026-12-20,D,-8,inr\n2026-12-20,E,-9,XYZ\n", { defaultCurrency: "INR" });
    expect(rows.map((r) => r.draft?.amount)).toEqual([{ minor: 500, currency: "EUR" }, { minor: 600, currency: "EUR" }, { minor: 700, currency: "INR" }, { minor: 800, currency: "INR" }, undefined]);
    expect(rows[4].skipped).toBe("unknown currency");
  });
  it("skips payments already in the app, one for one", () => {
    const text = "Date,Description,Amount\n2026-12-20,Coffee,-4.50\n2026-12-20,Coffee,-4.50\n2026-12-20,Coffee,-4.50\n";
    const have = (n: number): Transaction[] => Array.from({ length: n }, (_, i) => ({ id: "e" + i, date: "2026-12-20", name: "  COFFEE ", category: "Food", amount: { minor: 450, currency: "USD" }, homeMinor: 450 }));
    expect(load(text, {}, have(0)).rows.map((r) => r.skipped)).toEqual([null, null, null]);
    expect(load(text, {}, have(1)).rows.map((r) => r.skipped)).toEqual(["already in Paceday", null, null]);
    expect(load(text, {}, have(3)).rows.map((r) => r.skipped)).toEqual(["already in Paceday", "already in Paceday", "already in Paceday"]);
  });
  it("a different amount, day or currency is not a duplicate", () => {
    const e: Transaction = { id: "e", date: "2026-12-20", name: "Coffee", category: "Food", amount: { minor: 450, currency: "USD" }, homeMinor: 450 };
    const { rows } = load("Date,Description,Amount,Currency\n2026-12-20,Coffee,-4.51,USD\n2026-12-21,Coffee,-4.50,USD\n2026-12-20,Coffee,-4.50,EUR\n", {}, [e]);
    expect(rows.map((r) => r.skipped)).toEqual([null, null, null]);
  });
  it("tidies names: spaces, length, empty, the formula guard", () => {
    expect(cleanName("  a   b \n c ")).toBe("a b c");
    expect(cleanName("x".repeat(200))).toHaveLength(80);
    expect(cleanName("   ")).toBe("Imported payment");
    expect(cleanName("'=SUM(A1)")).toBe("=SUM(A1)");
    expect(unguard("'hello")).toBe("'hello");
    expect(unguard("'@x")).toBe("@x");
  });
  it("counts skipped rows by reason, biggest first", () => {
    const { rows } = load("Date,Description,Amount\n2026-12-20,A,-1\n2026-12-20,A2,-1\n2026-12-21,Pay,5\n2026-12-21,Pay,6\n2026-12-25,B,-1\n");
    expect(skippedCounts(rows)).toEqual([["money in", 2], ["future date", 1]]);
  });
  it("a missing mapping skips instead of throwing", () => {
    const { table, st } = load("Date,Description,Amount\n2026-12-20,A,-1\n");
    const none = { ...st, mapping: { ...st.mapping, amount: -1 } };
    expect(draftRows(table, none, { today: T, budgets: BUDGETS, existing: [] })[0].skipped).toBe("no amount");
    const nodate = { ...st, mapping: { ...st.mapping, date: -1 } };
    expect(draftRows(table, nodate, { today: T, budgets: BUDGETS, existing: [] })[0].skipped).toBe("no date");
  });
  it("every draft is valid: real date, positive whole minor units, a budget that exists", () => fc.assert(fc.property(
    fc.array(fc.tuple(fc.string({ maxLength: 12 }), fc.string({ maxLength: 20 }), fc.string({ maxLength: 10 })), { maxLength: 20 }), (cells) => {
      const text = "Date,Description,Amount\n" + cells.map(([d, n, a]) => [d, n, a].map((c) => `"${c.replace(/"/g, '""')}"`).join(",")).join("\n");
      const a = analyzeCsv(text);
      if (!a.ok) return;
      for (const r of draftRows(a.table, { mapping: { date: 0, description: 1, amount: 2, debit: -1, credit: -1, category: -1, currency: -1, type: -1, status: -1 }, dateOrder: "dmy", sign: "positive-is-spending", defaultCurrency: "EUR", defaultCategory: "Food" }, { today: T, budgets: BUDGETS, existing: [] })) {
        expect((r.draft === null) !== (r.skipped === null)).toBe(true);
        if (!r.draft) continue;
        expect(r.draft.date <= T && /^\d{4}-\d{2}-\d{2}$/.test(r.draft.date)).toBe(true);
        expect(Number.isInteger(r.draft.amount.minor) && r.draft.amount.minor > 0).toBe(true);
        expect(BUDGETS).toContain(r.draft.category);
        expect(r.draft.name.length).toBeGreaterThan(0);
      }
    }), { numRuns: 300 }));
});

describe("export then import", () => {
  const roundTrip = (s: ReturnType<typeof fixtureState>) => {
    const text = spendingCsv(s, toMajor);
    const a = analyzeCsv(text);
    if (!a.ok) throw new Error(a.error);
    return { a, rows: draftRows(a.table, { mapping: a.table.mapping, dateOrder: a.table.dateOrder === "ambiguous" ? "dmy" : a.table.dateOrder, sign: a.table.sign, defaultCurrency: "USD", defaultCategory: "Food" }, { today: T, budgets: BUDGETS, existing: [] }) };
  };
  it("the app's own export reads back exactly", () => {
    const s = fixtureState();
    const { a, rows } = roundTrip(s);
    expect(a.table.hasHeader).toBe(true);
    expect(rows.every((r) => r.draft)).toBe(true);
    expect(rows.map((r) => r.draft!).map((d) => [d.date, d.name, d.category, d.amount.minor, d.amount.currency])).toEqual(s.transactions.map((t) => [t.date, t.name, t.category, t.amount.minor, t.amount.currency]));
  });
  it("importing your own export back skips everything as already there", () => {
    const s = fixtureState();
    const a = analyzeCsv(spendingCsv(s, toMajor));
    if (!a.ok) throw new Error();
    const rows = draftRows(a.table, { mapping: a.table.mapping, dateOrder: "ymd", sign: a.table.sign, defaultCurrency: "USD", defaultCategory: "Food" }, { today: T, budgets: BUDGETS, existing: s.transactions });
    expect(rows.every((r) => r.skipped === "already in Paceday")).toBe(true);
  });
  const nasty = fc.string({ minLength: 1, maxLength: 30 }).filter((n) => n.trim().length > 0);
  it("any name survives: commas, quotes, line breaks, unicode, formula starts", () => fc.assert(fc.property(
    fc.array(fc.tuple(nasty, fc.integer({ min: 1, max: 9_999_999 }), fc.constantFrom<CurrencyCode>("USD", "EUR", "INR")), { minLength: 1, maxLength: 8 }), (items) => {
      const base = fixtureState();
      const s = { ...base, transactions: items.map(([name, minor, currency], i) => ({ id: "n" + i, date: "2026-12-1" + (i % 9), name, category: BUDGETS[i % 6], amount: { minor, currency }, homeMinor: minor })) };
      const { rows } = roundTrip(s);
      expect(rows.map((r) => r.skipped)).toEqual(items.map(() => null));
      rows.forEach((r, i) => {
        // names come back tidied (spaces collapsed, trimmed, cut at 80), never changed in any other way
        expect(r.draft!.name).toBe(cleanName(items[i][0].replace(/^(?=[=+\-@\t\r])/, "")).length ? cleanName(items[i][0]) : "Imported payment");
        expect(r.draft!.amount).toEqual({ minor: items[i][1], currency: items[i][2] });
      });
    }), { numRuns: 300 }));
});

describe("importing into the state", () => {
  const items = (n: number) => Array.from({ length: n }, (_, i) => ({ id: "imp" + i, date: "2026-12-1" + i, name: "Row " + i, category: "Food", amount: { minor: 1000 + i, currency: "USD" as CurrencyCode }, }));
  it("by default the payments are already in the balance, so the bank does not move", () => {
    const s = fixtureState();
    const r = reduce(s, { type: "importTransactions", items: items(3), rates, takeFromBalance: false });
    expect(r.bank).toBe(s.bank);
    expect(r.transactions).toHaveLength(s.transactions.length + 3);
    expect(r.transactions.filter((t) => t.id.startsWith("imp")).every((t) => t.settled === true)).toBe(true);
  });
  it("on request they come out of the balance, like payments typed in", () => {
    const s = fixtureState();
    const r = reduce(s, { type: "importTransactions", items: items(3), rates, takeFromBalance: true });
    expect(r.bank).toBe(s.bank - (1000 + 1001 + 1002));
    expect(r.transactions.filter((t) => t.id.startsWith("imp")).every((t) => t.settled === false)).toBe(true);
  });
  it("converts other currencies at the given rates and keeps what was typed", () => {
    const s = fixtureState();
    const r = reduce(s, { type: "importTransactions", items: [{ id: "x", date: "2026-12-20", name: "Chai", category: "Food", amount: { minor: 8500, currency: "INR" } }], rates, takeFromBalance: false });
    const t = r.transactions.find((x) => x.id === "x")!;
    expect(t.amount).toEqual({ minor: 8500, currency: "INR" });
    expect(t.homeMinor).toBe(100);
  });
  it("keeps the list newest first", () => {
    const r = reduce(fixtureState(), { type: "importTransactions", items: items(4), rates, takeFromBalance: false });
    const d = r.transactions.map((t) => t.date);
    expect(d).toEqual([...d].sort().reverse());
  });
  it("ignores ids that already exist and repeated ids in one import", () => {
    const s = fixtureState();
    const once = reduce(s, { type: "importTransactions", items: items(2), rates, takeFromBalance: true });
    expect(reduce(once, { type: "importTransactions", items: items(2), rates, takeFromBalance: true })).toBe(once);
    const dup = reduce(s, { type: "importTransactions", items: [items(1)[0], items(1)[0]], rates, takeFromBalance: true });
    expect(dup.transactions).toHaveLength(s.transactions.length + 1);
    expect(dup.bank).toBe(s.bank - 1000);
  });
  it("an empty import changes nothing", () => { const s = fixtureState(); expect(reduce(s, { type: "importTransactions", items: [], rates, takeFromBalance: true })).toBe(s); });
  it("reports start no later than the earliest imported day", () => {
    const s = { ...fixtureState(), startedOn: "2026-06-01" };
    const r = reduce(s, { type: "importTransactions", items: [{ ...items(1)[0], date: "2026-03-15" }], rates, takeFromBalance: false });
    expect(r.startedOn).toBe("2026-03-15");
    expect(reduce(s, { type: "importTransactions", items: [{ ...items(1)[0], date: "2026-09-15" }], rates, takeFromBalance: false }).startedOn).toBe("2026-06-01");
  });
  it("removing an imported payment does not refund the bank, removing a typed one does", () => {
    const s = fixtureState();
    const settled = reduce(s, { type: "importTransactions", items: items(1), rates, takeFromBalance: false });
    expect(reduce(settled, { type: "removeTransaction", id: "imp0" }).bank).toBe(s.bank);
    const taken = reduce(s, { type: "importTransactions", items: items(1), rates, takeFromBalance: true });
    expect(reduce(taken, { type: "removeTransaction", id: "imp0" }).bank).toBe(s.bank);
  });
  it("undo puts everything back exactly, for both ways of importing", () => {
    for (const take of [false, true]) {
      const s = fixtureState();
      const r = reduce(s, { type: "importTransactions", items: items(5), rates, takeFromBalance: take });
      const back = reduce(r, { type: "removeTransactions", ids: items(5).map((i) => i.id) });
      expect(back.bank).toBe(s.bank);
      expect(back.transactions).toEqual(s.transactions);
    }
  });
  it("undo only removes what it names, and unknown ids change nothing", () => {
    const s = fixtureState();
    expect(reduce(s, { type: "removeTransactions", ids: ["nope"] })).toBe(s);
    const r = reduce(s, { type: "importTransactions", items: items(3), rates, takeFromBalance: true });
    const part = reduce(r, { type: "removeTransactions", ids: ["imp1"] });
    expect(part.transactions.map((t) => t.id)).toContain("imp0");
    expect(part.transactions.map((t) => t.id)).not.toContain("imp1");
    expect(part.bank).toBe(s.bank - 1000 - 1002);
  });
  it("the saved data stays valid, and a non-boolean settled flag is refused", async () => {
    const { isPlannerState } = await import("../src/lib/store/storage");
    const r = reduce(fixtureState(), { type: "importTransactions", items: items(2), rates, takeFromBalance: false });
    expect(isPlannerState(r)).toBe(true);
    expect(isPlannerState({ ...r, transactions: r.transactions.map((t) => ({ ...t, settled: "yes" })) })).toBe(false);
  });
  it("end to end: a bank file becomes payments without moving the balance", () => {
    const s = fixtureState();
    const { rows } = load("Date,Description,Amount\n2026-12-20,Corner cafe coffee,-4.50\n2026-12-21,Salary,2600\n2026-12-22,Metro ticket,-2.75\n", {}, s.transactions);
    const ready = rows.filter((r) => r.draft).map((r, i) => ({ id: "e2e" + i, ...r.draft! }));
    const r = reduce(s, { type: "importTransactions", items: ready, rates, takeFromBalance: false });
    expect(r.bank).toBe(s.bank);
    expect(r.transactions.filter((t) => t.id.startsWith("e2e")).map((t) => t.name).sort()).toEqual(["Corner cafe coffee", "Metro ticket"]);
  });
});

void ({} as Table);

describe("reading the bytes of a file", () => {
  const u16 = (t: string, le: boolean) => { const b = new Uint8Array(2 + t.length * 2); b[0] = le ? 0xff : 0xfe; b[1] = le ? 0xfe : 0xff; for (let i = 0; i < t.length; i++) { const c = t.charCodeAt(i); b[2 + i * 2] = le ? c & 255 : c >> 8; b[3 + i * 2] = le ? c >> 8 : c & 255; } return b; };
  it("UTF-8 (with or without a byte-order mark) comes back unchanged", () => {
    const t = "Date,What\n2026-12-01,Café ☕ 日本\n";
    expect(decodeBytes(new TextEncoder().encode(t))).toBe(t);
    expect(decodeBytes(new Uint8Array([0xef, 0xbb, 0xbf, ...new TextEncoder().encode(t)]))).toBe(t);
  });
  it("UTF-16 in either byte order (Excel's Unicode Text) is read", () => {
    const t = "Date\tDescription\tAmount\n2026-12-20\tBäckerei €\t-5.00\n";
    expect(decodeBytes(u16(t, true))).toBe(t);
    expect(decodeBytes(u16(t, false))).toBe(t);
  });
  it("Windows-1252 text (€, ä, ü as single bytes) is read when it is not valid UTF-8", () => {
    expect(decodeBytes(new Uint8Array([0x42, 0xe4, 0x63, 0x6b, 0x65, 0x72, 0x65, 0x69, 0x20, 0x80, 0x31, 0x32]))).toBe("Bäckerei €12");
    expect(decodeBytes(new Uint8Array([0x4d, 0xfc, 0x6c, 0x6c, 0x65, 0x72]))).toBe("Müller");
  });
  it("a whole statement in each of the three encodings imports the same payments", () => {
    const text = "Date;Description;Amount\n20.12.2026;Bäckerei Schmidt;-4,50\n21.12.2026;Café Münch €;-12,00\n";
    const bytes = [new TextEncoder().encode(text), u16(text, true), u16(text, false), new Uint8Array([...text].map((c) => (c === "€" ? 0x80 : c.charCodeAt(0) > 255 ? 63 : c.charCodeAt(0))))];
    const outs = bytes.map((b) => { const a = analyzeCsv(decodeBytes(b)); if (!a.ok) throw new Error(a.error); return draftRows(a.table, { mapping: a.table.mapping, dateOrder: "dmy", sign: "negative-is-spending", defaultCurrency: "EUR", defaultCategory: "Food" }, { today: "2026-12-24", budgets: ["Food"], existing: [] }).map((r) => `${r.draft?.date}|${r.draft?.name}|${r.draft?.amount.minor}`); });
    for (const o of outs) expect(o).toEqual(outs[0]);
    expect(outs[0]).toEqual(["2026-12-20|Bäckerei Schmidt|450", "2026-12-21|Café Münch €|1200"]);
  });
  it("never throws, whatever the bytes", () => fc.assert(fc.property(fc.uint8Array({ maxLength: 3000 }), (b) => { expect(typeof decodeBytes(b)).toBe("string"); }), { numRuns: 500 }));
});

describe("files that are not statements are refused", () => {
  it("binary data (pictures, zips, spreadsheets) is refused, not shown as a table", () => {
    for (const bytes of [[137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13], [0x50, 0x4b, 3, 4, 20, 0, 0, 0, 8, 0], Array.from({ length: 800 }, (_, i) => (i * 7919) % 256), Array(500).fill(0)]) {
      const a = analyzeCsv(decodeBytes(new Uint8Array(bytes)));
      expect(a.ok).toBe(false);
    }
  });
  it("a single NUL byte inside an otherwise ordinary table is enough to refuse it", () => {
    expect(analyzeCsv("Date,Description,Amount\n2026-12-20,Sh\u0000op,-5\n").ok).toBe(false);
    expect(analyzeCsv("Date,Description,Amount\n2026-12-20,Shop,-5\n").ok).toBe(true);
  });
  it("a text file with tabs, line breaks and ordinary punctuation is not mistaken for binary", () => {
    expect(analyzeCsv("Date\tWhat\tAmount\r\n2026-12-20\tTea\t-3\r\n").ok).toBe(true);
  });
  it("rows of only commas or spaces are no rows at all", () => {
    expect(analyzeCsv(",,,,,\n,,,,,\n").ok).toBe(false);
    expect(analyzeCsv(" , , \n;;;\n").ok).toBe(false);
    expect(parseCsv("a,b\n,\n  ,  \nc,d\n")).toEqual([["a", "b"], ["c", "d"]]);
  });
});

describe("a Type column (debit / credit) next to all-positive amounts", () => {
  it("is used only when most of its values say debit or credit", () => {
    const real = analyzeCsv("Date,Description,Amount,Type\n2026-12-20,Tea,3,debit\n2026-12-21,Pay,100,credit\n2026-12-22,Bus,2,debit\n");
    const other = analyzeCsv("Date,Description,Amount,Type\n2026-12-20,Tea,3,XYZ\n2026-12-21,Pay,100,ABC\n2026-12-22,Bus,2,QRS\n");
    if (!real.ok || !other.ok) throw new Error("not read");
    expect(real.table.mapping.type).toBe(3);
    expect(other.table.mapping.type).toBe(-1);
  });
  it("one in three recognised values is not enough, two in three is", () => {
    const f = (a: string, b: string, c: string) => { const r = analyzeCsv(`Date,Description,Amount,Type\n2026-12-20,A,3,${a}\n2026-12-21,B,4,${b}\n2026-12-22,C,5,${c}\n`); if (!r.ok) throw new Error(); return r.table.mapping.type; };
    expect(f("debit", "zzz", "yyy")).toBe(-1);
    expect(f("debit", "credit", "yyy")).toBe(3);
  });
});

describe("the reducer protects the saved data on its own", () => {
  const rates = { base: "USD" as const, asOf: "2026-12-24", fetchedAt: 0, source: "t", rates: { USD: 1, EUR: 0.9, INR: 85 } };
  const item = (over: Record<string, unknown> = {}) => ({ id: "x", date: "2026-12-20", name: "Shop", category: "Food", amount: { minor: 500, currency: "EUR" as const }, ...over }) as never;
  it("a fractional amount in another currency is refused (rounding would hide it, and it would not load back)", () => {
    const s0 = fixtureState();
    for (const minor of [1.5, 0.4, 99.99]) {
      const r = reduce(s0, { type: "importTransactions", items: [item({ amount: { minor, currency: "EUR" } })], rates, takeFromBalance: true });
      expect(r).toBe(s0);
    }
  });
  it("a converted value too large to be saved is refused, and the state stays loadable", () => {
    const home = { ...fixtureState(), homeCurrency: "INR" as const };
    const r = reduce(home, { type: "importTransactions", items: [item({ amount: { minor: 5e13, currency: "EUR" } })], rates, takeFromBalance: false });
    expect(r.transactions).toHaveLength(home.transactions.length);
    expect(isPlannerState(r)).toBe(true);
  });
});
