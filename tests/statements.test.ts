import { describe, expect, it } from "vitest";
import { analyzeCsv, cleanName, draftRows, type DateOrder, type Settings } from "../src/lib/engine/csvImport";
import { reduce } from "../src/lib/store/reducer";
import { fixtureState, SAMPLE_TODAY } from "./fixtures/plannerFixture";
import { makeTruth, mintLike, STYLES, type Truth } from "./fixtures/statementGen";
import type { CurrencyCode } from "../src/lib/engine/types";

const T = SAMPLE_TODAY;
const BUDGETS = ["Food", "Fun", "Transport", "Home", "Gifts", "Clothes"];
const rates = { base: "USD" as const, asOf: T, fetchedAt: 0, source: "t", rates: { USD: 1, EUR: 0.9, INR: 85 } };
const key = (d: string, n: string, m: number, c: string) => `${d}|${cleanName(n)}|${m}|${c}`;

function run(text: string, cur: CurrencyCode, over: Partial<Settings> = {}, order?: DateOrder) {
  const a = analyzeCsv(text);
  if (!a.ok) throw new Error(a.error);
  const t = a.table;
  const st: Settings = { mapping: t.mapping, dateOrder: order ?? (t.dateOrder === "ambiguous" ? "dmy" : t.dateOrder), sign: t.sign, defaultCurrency: cur, defaultCategory: "Food", ...over };
  return { table: t, st, rows: draftRows(t, st, { today: T, budgets: BUDGETS, existing: [] }) };
}

const truth = makeTruth(400, T);
const spent = truth.filter((x) => x.spending);
const expected = (cur: CurrencyCode) => spent.map((x) => key(x.date, x.name, x.minor, cur)).sort();

describe("dummy statements in many bank styles", () => {
  it("the generator really makes a varied, realistic set", () => {
    expect(truth.length).toBeGreaterThan(400);
    expect(spent.length).toBeGreaterThan(300);
    expect(truth.length - spent.length).toBeGreaterThan(20);
    const keys = spent.map((x) => key(x.date, x.name, x.minor, "x"));
    expect(new Set(keys).size).toBeLessThan(keys.length); // identical same-day purchases exist
    expect(new Set(spent.map((x) => x.name)).size).toBeGreaterThan(15);
  });

  for (const style of STYLES) {
    describe(style.id, () => {
      const text = style.render(truth);
      const own = style.id.startsWith("Paceday");
      it("every real purchase comes back exactly (date, name, amount, currency), and nothing else does", () => {
        const { rows } = run(text, style.currency);
        const got = rows.filter((r) => r.draft).map((r) => key(r.draft!.date, r.draft!.name, r.draft!.amount.minor, r.draft!.amount.currency)).sort();
        expect(got.length).toBe(expected(style.currency).length);
        expect(got).toEqual(expected(style.currency));
      });
      it("the money in is skipped, never imported as spending", () => {
        const { rows } = run(text, style.currency);
        const income = truth.length - spent.length;
        expect(rows.filter((r) => r.skipped === "money in").length).toBe(own ? 0 : income);
        expect(rows.filter((r) => r.skipped && r.skipped !== "money in").length).toBe(0);
      });
      it("totals match to the cent", () => {
        const { rows } = run(text, style.currency);
        expect(rows.reduce((n, r) => n + (r.draft?.amount.minor ?? 0), 0)).toBe(spent.reduce((n, x) => n + x.minor, 0));
      });
      it("importing into the app keeps the balance, and undoing restores everything exactly", () => {
        const { rows } = run(text, style.currency);
        const items = rows.filter((r) => r.draft).map((r, i) => ({ id: "s" + i, ...r.draft! }));
        const s = { ...fixtureState(), transactions: [] };
        const after = reduce(s, { type: "importTransactions", items, rates, takeFromBalance: false });
        expect(after.bank).toBe(s.bank);
        expect(after.transactions).toHaveLength(items.length);
        const sorted = after.transactions.map((t) => t.date);
        expect(sorted).toEqual([...sorted].sort().reverse());
        const taken = reduce(s, { type: "importTransactions", items, rates, takeFromBalance: true });
        const back = reduce(taken, { type: "removeTransactions", ids: items.map((i) => i.id) });
        expect(back).toEqual(s);
      });
      it("a second import of the same file adds nothing", () => {
        const { rows } = run(text, style.currency);
        const items = rows.filter((r) => r.draft).map((r, i) => ({ id: "s" + i, ...r.draft! }));
        const s = reduce({ ...fixtureState(), transactions: [] }, { type: "importTransactions", items, rates, takeFromBalance: false });
        const a = analyzeCsv(text); if (!a.ok) throw new Error();
        const again = draftRows(a.table, { mapping: a.table.mapping, dateOrder: a.table.dateOrder === "ambiguous" ? "dmy" : a.table.dateOrder, sign: a.table.sign, defaultCurrency: style.currency, defaultCategory: "Food" }, { today: T, budgets: BUDGETS, existing: s.transactions });
        expect(again.filter((r) => r.draft).length).toBe(0);
        expect(again.filter((r) => r.skipped === "already in Paceday").length).toBe(spent.length);
      });
    });
  }

  it("budgets are guessed sensibly for well-known merchants", () => {
    const { rows } = run(STYLES[0].render(truth), "USD");
    const cat = (n: string) => rows.find((r) => r.draft?.name === cleanName(n))?.draft?.category;
    expect(cat("STARBUCKS #1234 SEATTLE WA")).toBe("Food");
    expect(cat("UBER   *TRIP HELP.UBER.COM")).toBe("Transport");
    expect(cat("CINEMA CITY (2 TICKETS)")).toBe("Fun");
  });
});

describe("statement quirks that real banks and apps have", () => {
  const sample: Truth[] = [
    { date: "2026-12-20", name: "Corner cafe", minor: 450, spending: true },
    { date: "2026-12-21", name: "Salary", minor: 260000, spending: false },
    { date: "2026-12-22", name: "Metro ticket", minor: 275, spending: true },
    { date: "2026-12-23", name: "Pound shop", minor: 100, spending: true },
  ];
  it("a Mint-style file (all amounts positive, a Transaction Type column): the type column is used", () => {
    const { rows } = run(mintLike(sample), "USD");
    expect(rows.filter((r) => r.draft).map((r) => r.draft!.name).sort()).toEqual(["Corner cafe", "Metro ticket", "Pound shop"]);
    expect(rows.filter((r) => r.skipped === "money in")).toHaveLength(1);
  });
  it("amounts in a currency the app does not have (£, ¥, CHF) are skipped with a clear reason, not as 'no amount'", () => {
    const { rows } = run("Date,Description,Amount\n2026-12-20,Tea,-£4.50\n2026-12-21,Sushi,-¥1200\n2026-12-22,Cheese,-CHF 12.00\n2026-12-23,Fine,-1\n", "USD");
    expect(rows.map((r) => r.skipped)).toEqual(["unknown currency", "unknown currency", "unknown currency", null]);
  });
  it("rows marked reversed, declined, failed or pending are skipped", () => {
    const text = "Date,Description,Amount,State\n2026-12-20,Real,-5,COMPLETED\n2026-12-20,Bounced,-6,REVERTED\n2026-12-20,Waiting,-7,PENDING\n2026-12-20,Nope,-8,DECLINED\n2026-12-20,Alsoreal,-9,Completed\n2026-12-20,NoStatus,-10,\n";
    const { rows } = run(text, "USD");
    expect(rows.map((r) => r.skipped)).toEqual([null, "not completed", "not completed", "not completed", null, null]);
  });
});
