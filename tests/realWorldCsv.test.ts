import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { analyzeCsv, draftRows, parseAmountCell, sniffDelimiter, type Settings } from "../src/lib/engine/csvImport";
import { SAMPLE_TODAY } from "./fixtures/plannerFixture";
import { makeTruth, STYLES } from "./fixtures/statementGen";

const T = SAMPLE_TODAY;
const BUDGETS = ["Food", "Fun", "Transport", "Home", "Gifts", "Clothes"];

/** Import a file the way the screen does with its default guesses. */
function load(text: string, over: Partial<Settings> = {}) {
  const a = analyzeCsv(text);
  if (!a.ok) return { error: a.error, rows: [], got: [] as { date: string; name: string; minor: number }[], skipped: [] as (string | null)[], table: null };
  const t = a.table;
  const st: Settings = { mapping: t.mapping, dateOrder: t.dateOrder === "ambiguous" ? "dmy" : t.dateOrder, sign: t.sign, defaultCurrency: "USD", defaultCategory: "Food", ...over };
  const rows = draftRows(t, st, { today: T, budgets: BUDGETS, existing: [] });
  return { error: null, rows, table: t, got: rows.flatMap((r) => (r.draft ? [{ date: r.draft.date, name: r.draft.name, minor: r.draft.amount.minor }] : [])), skipped: rows.filter((r) => r.skipped).map((r) => r.skipped) };
}

describe("debit and credit markers after the amount", () => {
  it("reads DR as money out and CR as money in, in every spelling", () => {
    for (const [cell, negative, value] of [["4.50 DR", true, 4.5], ["4.50 Dr", true, 4.5], ["4.50DR", true, 4.5], ["4.50 DR.", true, 4.5], ["4.50 DB", true, 4.5], ["4.50 debit", true, 4.5], ["2,000.00 CR", false, 2000], ["2000.00 cr", false, 2000], ["2000.00 CREDIT", false, 2000], ["₹1,00,000.00 Cr", false, 100000], ["1.234,56 DR", true, 1234.56], ["12,50 CR", false, 12.5]] as const) {
      const a = parseAmountCell(cell);
      expect(a, cell).not.toBeNull();
      expect({ negative: a!.negative, value: a!.value }, cell).toEqual({ negative, value });
    }
  });
  it("lets the marker decide when the number also has a sign or brackets", () => {
    expect(parseAmountCell("-4.50 DR")!.negative).toBe(true);
    expect(parseAmountCell("(4.50) DR")!.negative).toBe(true);
    expect(parseAmountCell("-4.50 CR")!.negative).toBe(false);
    expect(parseAmountCell("4.50- DR")!.negative).toBe(true);
  });
  it("does not mistake words or a bare marker for an amount", () => {
    for (const cell of ["DR", "CR", "Credit", "Debit", "Dr", "Credit card", "Paid by CR", "4.50 CRC", "Dr 4.50", "4.50 DRX"]) expect(parseAmountCell(cell), cell).toBeNull();
  });
  it("imports a Dr/Cr statement: Dr rows are spending, Cr rows are skipped as money in", () => {
    const r = load("Date,Description,Amount\n2026-12-03,Coffee shop,4.50 DR\n2026-12-04,Salary,2000.00 CR\n2026-12-05,Lunch,12.00 DR\n");
    expect(r.got).toEqual([{ date: "2026-12-03", name: "Coffee shop", minor: 450 }, { date: "2026-12-05", name: "Lunch", minor: 1200 }]);
    expect(r.skipped).toEqual(["money in"]);
  });
  it("property: any amount written with DR is spending of exactly that size, with CR it is money in", () => {
    fc.assert(fc.property(fc.integer({ min: 1, max: 99_999_999 }), fc.constantFrom(" DR", "DR", " Dr", " dr.", " DB", " debit"), (minor, tag) => {
      const text = `${Math.floor(minor / 100)}.${String(minor % 100).padStart(2, "0")}`;
      const a = parseAmountCell(text + tag);
      return !!a && a.negative && Math.round(a.value * 100) === minor;
    }), { numRuns: 2000 });
    fc.assert(fc.property(fc.integer({ min: 1, max: 99_999_999 }), fc.constantFrom(" CR", "CR", " Cr", " cr.", " credit"), (minor, tag) => {
      const a = parseAmountCell(`${Math.floor(minor / 100)}.${String(minor % 100).padStart(2, "0")}${tag}`);
      return !!a && !a.negative && Math.round(a.value * 100) === minor;
    }), { numRuns: 2000 });
  });
});

describe("Swiss and other apostrophe thousands", () => {
  it("reads 1'234.50, 1’234.50 and 12'345'678.90", () => {
    expect(parseAmountCell("-1'234.50")).toMatchObject({ negative: true, value: 1234.5 });
    expect(parseAmountCell("1’234.50")).toMatchObject({ negative: false, value: 1234.5 });
    expect(parseAmountCell("CHF 12'345'678.90")).toMatchObject({ foreign: true, value: 12345678.9 });
    expect(parseAmountCell("EUR 2'000")).toMatchObject({ currency: "EUR", value: 2000 });
  });
  it("refuses an apostrophe in the wrong place", () => {
    for (const bad of ["1'23.50", "12'34", "1''234", "'1234", "1234'", "1'2345"]) expect(parseAmountCell(bad), bad).toBeNull();
  });
  it("imports a Swiss statement", () => {
    const r = load("Datum,Text,Betrag\n03.12.2026,Miete,-1'234.50\n05.12.2026,Kaffee,-4.50\n");
    expect(r.got.map((x) => x.minor)).toEqual([123450, 450]);
  });
});

describe("title lines above the column names", () => {
  const body = "Date,Description,Amount\n2026-12-03,Coffee,-4.50\n2026-12-05,Lunch,-12.00\n";
  const want = [{ date: "2026-12-03", name: "Coffee", minor: 450 }, { date: "2026-12-05", name: "Lunch", minor: 1200 }];
  it("skips account and period lines, a blank line and a balance line", () => {
    for (const top of ["Account: 12345678\n", "Account: 12345678\nStatement period: Dec 2026\n\n", "Account,12345678\nOpening balance,1000.00\n", "Statement of account\nCustomer Name,A Person\nBranch,Main Street\nPeriod,01/12/2026 to 31/12/2026\nOpening balance,1000.00\nClosing balance,980.00\n\n"]) {
      const r = load(top + body);
      expect(r.got, JSON.stringify(top)).toEqual(want);
      expect(r.table!.hasHeader).toBe(true);
      expect(r.table!.titleLines).toBeGreaterThan(0);
    }
  });
  it("tells the screen how many lines it left out, and reports file line numbers that count them", () => {
    const r = load("Account: 12345678\nStatement period: Dec 2026\n" + body);
    expect(r.table!.titleLines).toBe(2);
    expect(r.rows.map((x) => x.line)).toEqual([4, 5]); // line 1-2 titles, 3 column names, 4-5 payments
  });
  it("changes nothing for a file without title lines", () => {
    const r = load(body);
    expect(r.table!.titleLines).toBe(0);
    expect(r.rows.map((x) => x.line)).toEqual([2, 3]);
    expect(load(body.split("\n").slice(1).join("\n")).table!.titleLines).toBe(0); // no column names at all
  });
  it("works for a file with no column names at all, and keeps every payment", () => {
    const r = load("Account: 12345678\nStatement period,Dec 2026\n2026-12-03,Coffee,-4.50\n2026-12-05,Lunch,-12.00\n");
    expect(r.got).toEqual(want);
    expect(r.table!.hasHeader).toBe(false);
  });
  it("never drops a payment whose amount is unreadable as if it were a title", () => {
    const r = load("2026-12-03,Coffee,abc\n2026-12-05,Lunch,-12.00\n2026-12-06,Bus,-2.00\n2026-12-07,Tea,-3.00\n2026-12-08,Soup,-5.00\n2026-12-09,Fuel,-9.00\n2026-12-10,Milk,-1.00\n2026-12-11,Bread,-2.00\n");
    expect(r.table!.titleLines).toBe(0);
    expect(r.skipped).toEqual(["no amount"]);
    expect(r.got.map((x) => x.minor)).toEqual([1200, 200, 300, 500, 900, 100, 200]);
  });
  it("sniffs semicolons, tabs and pipes correctly even when the first line is a title", () => {
    for (const d of [";", "\t", "|"]) {
      const text = `Account: 1234, main\nPeriod${d}Dec 2026\nDate${d}Description${d}Amount\n2026-12-03${d}Coffee, large${d}-4.50\n2026-12-05${d}Lunch${d}-12.00\n`;
      expect(sniffDelimiter(text), JSON.stringify(d)).toBe(d);
      expect(load(text).got, JSON.stringify(d)).toEqual([{ date: "2026-12-03", name: "Coffee, large", minor: 450 }, { date: "2026-12-05", name: "Lunch", minor: 1200 }]);
    }
  });
  it("sniffs by consistency: commas inside descriptions do not beat the real separator", () => {
    expect(sniffDelimiter("a;b;c\nx, y;1,5;2\np, q, r;3;4\n")).toBe(";");
    expect(sniffDelimiter("one column only\nsecond line\n")).toBe(",");
    expect(sniffDelimiter("")).toBe(",");
    expect(sniffDelimiter('"a;b",c,d\n"e;f",g,h\n')).toBe(",");
  });
  it("property: title lines above ANY of the 11 bank styles change nothing about what is imported", () => {
    const truth = makeTruth(120, T, 7);
    const titles = fc.array(fc.constantFrom("Account: 12345678", "Statement period: Dec 2026", "Statement of account", "Customer,A Person", "Opening balance,1000.00", "Closing balance,980.00", "Branch,Main Street", "Printed on 26 Dec 2026", "Page 1 of 3", "IBAN,DE00000000000000000000"), { minLength: 1, maxLength: 7 });
    const blanks = fc.boolean();
    for (const style of STYLES) {
      const plain = style.render(truth);
      const base = load(plain, { defaultCurrency: style.currency });
      if (!base.got.length) continue;
      fc.assert(fc.property(titles, blanks, (tl, blank) => {
        const text = tl.join("\n") + "\n" + (blank ? "\n" : "") + plain;
        const r = load(text, { defaultCurrency: style.currency });
        const key = (x: { date: string; name: string; minor: number }) => `${x.date}|${x.name}|${x.minor}`;
        return JSON.stringify(r.got.map(key)) === JSON.stringify(base.got.map(key));
      }), { numRuns: 25 });
    }
  });
});

describe("other real-world layouts", () => {
  it("handles the Unicode minus, a trailing minus, French spaces, and three more date shapes", () => {
    expect(load("Date,Description,Amount\n2026-12-03,Coffee shop,−4.50\n2026-12-05,Lunch,−12.00\n").got.map((x) => x.minor)).toEqual([450, 1200]);
    expect(load("Date,Description,Amount\n2026-12-03,Coffee shop,4.50-\n2026-12-04,Refund,3.00\n2026-12-05,Lunch,12.00-\n").got.map((x) => x.minor)).toEqual([450, 1200]);
    expect(load("Date;Libellé;Montant\n03/12/2026;Loyer;-1\u00a0234,50\n05/12/2026;Café;-4,50\n").got.map((x) => x.minor)).toEqual([123450, 450]);
    for (const d of ["03-Dec-2026", "2026/12/03", "03-12-26"]) expect(load(`Date,Description,Amount\n${d},Coffee,-4.50\n25-12-26,Lunch,-12.00\n`).got[0].date, d).toBe("2026-12-03");
  });
  it("skips a summary row at the bottom and keeps going over blank lines and quoted line breaks", () => {
    expect(load("Date,Description,Amount\n2026-12-03,Coffee,-4.50\n2026-12-05,Lunch,-12.00\nTotal,,-16.50\n").got).toHaveLength(2);
    expect(load("Date,Description,Amount\n\n2026-12-03,Coffee,-4.50\n\n2026-12-05,Lunch,-12.00\n\n").got).toHaveLength(2);
    expect(load('Date,Description,Amount\n2026-12-03,"Coffee\nshop",-4.50\n2026-12-05,Lunch,-12.00\n').got).toHaveLength(2);
  });
  it("reads debit and credit columns with odd header words, skipping the credit", () => {
    const r = load("txn date,payee,debit,credit\n2026-12-03,Coffee,4.50,\n2026-12-04,Salary,,2000\n");
    expect(r.got).toEqual([{ date: "2026-12-03", name: "Coffee", minor: 450 }]);
    expect(r.skipped).toEqual(["money in"]);
  });
  it("still refuses a header with no payments and a one-column file", () => {
    expect(load("Date,Description,Amount\n").error).toMatch(/no payments/);
    expect(load("Description\nCoffee\nLunch\n").error).toMatch(/one column/);
  });
});
