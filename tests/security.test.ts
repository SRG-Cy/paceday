// Attacks on the parts that read files and saved data. Every input here is hostile or absurd.
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { analyzeCsv, cleanName, detectColumns, detectDateOrder, draftRows, parseAmountCell, parseCsv, parseDateCell } from "../src/lib/engine/csvImport";
import { spendingCsv } from "../src/lib/engine/csv";
import { isValidImage } from "../src/lib/engine/image";
import { parseQuickAdd } from "../src/lib/engine/quickAdd";
import { checkAmount, checkName, parseAmount } from "../src/lib/engine/validate";
import { toMajor } from "../src/lib/currency/money";
import { parseBackup } from "../src/lib/store/backup";
import { reduce } from "../src/lib/store/reducer";
import { isPlannerState, loadState, STATE_KEY, type KV } from "../src/lib/store/storage";
import { fixtureState, SAMPLE_TODAY } from "./fixtures/plannerFixture";

const T = SAMPLE_TODAY;
const rates = { base: "USD" as const, asOf: T, fetchedAt: 0, source: "t", rates: { USD: 1, EUR: 0.9, INR: 85 } };
const ms = (f: () => unknown) => { const t = performance.now(); f(); return performance.now() - t; };

describe("regular-expression denial of service: nothing is slow on adversarial text", () => {
  const N = 100_000;
  const evil: [string, string][] = [
    ["digits and commas", "1,".repeat(N / 2)], ["digits and dots", "1.".repeat(N / 2)], ["all zeros", "0".repeat(N)], ["spaces", " ".repeat(N)],
    ["open brackets", "(".repeat(N)], ["minus signs", "-".repeat(N)], ["T1: pattern", "T1:".repeat(N / 3)], ["day words", "1 Jan ".repeat(N / 6)],
    ["currency words", "usd ".repeat(N / 4)], ["unicode", "€₹$£".repeat(N / 4)], ["almost a number", "1".repeat(N) + "x"], ["almost a date", "2026-".repeat(N / 5)],
    ["slashes", "1/".repeat(N / 2)], ["quotes", '"'.repeat(N)], ["lookalike", "1,000".repeat(N / 5) + "."], ["percent", "%".repeat(N)],
  ];
  for (const [name, s] of evil) {
    it(`${name}`, () => {
      for (const f of [() => parseAmount(s), () => parseAmountCell(s), () => parseDateCell(s, "dmy"), () => detectDateOrder([s]), () => cleanName(s), () => checkName(s), () => checkAmount(s, "x"), () => isValidImage(s), () => parseCsv(s)]) expect(ms(f)).toBeLessThan(400);
      expect(ms(() => parseQuickAdd(s.slice(0, 5000), { today: T, defaultCurrency: "USD", categories: ["Food"] }))).toBeLessThan(400);
    });
  }
  it("a whole file of such rows is still fast", () => {
    const rows = Array.from({ length: 2000 }, () => `${"1/".repeat(100)},${"(".repeat(300)},${"1,".repeat(100)}`).join("\n");
    expect(ms(() => { const a = analyzeCsv("Date,Description,Amount\n" + rows); if (a.ok) draftRows(a.table, { mapping: a.table.mapping, dateOrder: "dmy", sign: "positive-is-spending", defaultCurrency: "USD", defaultCategory: "Food" }, { today: T, budgets: ["Food"], existing: [] }); })).toBeLessThan(3000);
  });
  it("a 2 MB file made of one cell, or of 600,000 empty cells, is handled without trouble", () => {
    expect(ms(() => analyzeCsv("a,b\n" + "x".repeat(1_900_000)))).toBeLessThan(1500);
    expect(ms(() => analyzeCsv("a,b\n" + ",".repeat(600_000)))).toBeLessThan(1500);
  });
  it("a 5,000-row import finds its duplicates quickly (no quadratic scan)", () => {
    const s = fixtureState();
    const rows = Array.from({ length: 5000 }, (_, i) => `2026-12-1${i % 9},Shop ${i},-${(i % 90) + 1}.00`).join("\n");
    const a = analyzeCsv("Date,Description,Amount\n" + rows); if (!a.ok) throw new Error();
    const existing = Array.from({ length: 5000 }, (_, i) => ({ id: "e" + i, date: "2026-12-1" + (i % 9), name: "Shop " + i, category: "Food", amount: { minor: ((i % 90) + 1) * 100, currency: "USD" as const }, homeMinor: 1 }));
    expect(ms(() => draftRows(a.table, { mapping: a.table.mapping, dateOrder: "ymd", sign: "negative-is-spending", defaultCurrency: "USD", defaultCategory: "Food" }, { today: T, budgets: ["Food"], existing }))).toBeLessThan(1500);
    void s;
  });
});

describe("prototype pollution and odd keys", () => {
  const poll = () => (({}) as Record<string, unknown>).polluted;
  it("a backup with __proto__ / constructor keys pollutes nothing", () => {
    const good = fixtureState();
    const text = JSON.stringify({ state: good }).replace(/^\{"state":\{/, '{"state":{"__proto__":{"polluted":"yes"},"constructor":{"prototype":{"polluted":"yes"}},');
    parseBackup(text);
    const r = parseBackup(text);
    expect(poll()).toBeUndefined();
    if (r.ok) { reduce(r.value, { type: "setBank", bank: 5 }); reduce(r.value, { type: "rollover", today: T }); }
    expect(poll()).toBeUndefined();
    expect(({} as Record<string, unknown>).prototype).toBeUndefined();
  });
  it("a goal or transaction with such keys does not pollute either", () => {
    const s = fixtureState();
    const evil = JSON.parse('{"__proto__":{"polluted":1},"id":"x","name":"n","target":1,"saved":0,"perPayday":0}');
    reduce({ ...s, goals: [evil] }, { type: "setGoalImage", id: "x", image: undefined });
    expect(poll()).toBeUndefined();
  });
  it("column titles named after object internals are just text", () => {
    const a = analyzeCsv("__proto__,constructor,toString,hasOwnProperty\n2026-12-20,Shop,-5,x\n");
    expect(a.ok).toBe(true);
    expect(detectColumns(["__proto__", "constructor", "Date"]).date).toBe(2);
    expect(poll()).toBeUndefined();
  });
  it("payments named __proto__ or constructor import as plain payments", () => {
    const a = analyzeCsv("Date,Description,Amount\n2026-12-20,__proto__,-5\n2026-12-20,constructor,-6\n2026-12-20,toString,-7\n");
    if (!a.ok) throw new Error();
    const rows = draftRows(a.table, { mapping: a.table.mapping, dateOrder: "ymd", sign: "negative-is-spending", defaultCurrency: "USD", defaultCategory: "Food" }, { today: T, budgets: ["Food"], existing: [] });
    expect(rows.map((r) => r.draft?.name)).toEqual(["__proto__", "constructor", "toString"]);
    const items = rows.map((r, i) => ({ id: "p" + i, ...r.draft! }));
    const s = reduce(fixtureState(), { type: "importTransactions", items, rates, takeFromBalance: false });
    expect(isPlannerState(s)).toBe(true);
    expect(poll()).toBeUndefined();
  });
});

describe("hostile backups and saved data", () => {
  it("absurdly deep JSON is refused, not a crash", () => {
    for (const t of ["[".repeat(200_000), '{"a":'.repeat(100_000), "[".repeat(1000) + "]".repeat(1000)]) expect(parseBackup(t).ok).toBe(false);
  });
  it("wrong types everywhere are refused", () => {
    const s = fixtureState() as unknown as Record<string, unknown>;
    const mutate = (path: string[], v: unknown) => { const c = JSON.parse(JSON.stringify(s)); let o = c; for (const k of path.slice(0, -1)) o = o[k]; o[path[path.length - 1]] = v; return c; };
    const bad: unknown[] = [null, "x", [], {}, true, -1, 1.5, 1e15, NaN, "2026-02-31"];
    const fields = [["bank"], ["homeCurrency"], ["lastRollover"], ["pay", "income"], ["pay", "frequency"], ["pay", "anchor"], ["transactions", "0", "homeMinor"], ["transactions", "0", "date"], ["transactions", "0", "amount", "currency"], ["bills", "0", "dueDate"], ["goals", "0", "target"], ["debts", "0", "apr"], ["budgets", "0", "limit"]];
    for (const f of fields) {
      let refused = 0;
      for (const v of bad) { const c = mutate(f, v); if (!isPlannerState(JSON.parse(JSON.stringify(c)))) refused++; }
      expect(refused, f.join(".")).toBeGreaterThan(5); // nearly every wrong value is refused (a few, like 1.5 for apr, are legitimately valid)
    }
  });
  it("no random JSON value can make loading throw", () => fc.assert(fc.property(fc.jsonValue(), (v) => {
    const kv: KV = { getItem: () => JSON.stringify({ v: 1, state: v }), setItem: () => undefined, removeItem: () => undefined };
    loadState(kv); isPlannerState(v); parseBackup(JSON.stringify(v));
  }), { numRuns: 500 }));
  it("storage holding garbage, a wrong version or a huge blob loads as nothing", () => {
    for (const raw of ["", "null", "[]", "{", "{\"v\":2,\"state\":{}}", "{\"v\":1}", "\u0000\u0000", "x".repeat(3_000_000)]) {
      const kv: KV = { getItem: (k) => (k === STATE_KEY ? raw : null), setItem: () => undefined, removeItem: () => undefined };
      expect(loadState(kv)).toBeNull();
    }
  });
});

describe("hostile text in names", () => {
  it("control characters, zero-width spaces and direction overrides are removed", () => {
    expect(cleanName("pay\u202Epal\u202C.com")).toBe("paypal.com");
    expect(cleanName("a\u200Bb\u2060c\uFEFFd")).toBe("abcd");
    expect(cleanName("x\u0000y\u0007z\u007F")).toBe("xyz");
    expect(cleanName("\u2066hidden\u2069")).toBe("hidden");
    expect(cleanName("line\r\nbreak\ttab")).toBe("line break tab");
  });
  it("emoji, accents and other scripts survive, including joined emoji", () => {
    expect(cleanName("Café ☕ 日本語 मुंबई")).toBe("Café ☕ 日本語 मुंबई");
    expect(cleanName("👨\u200D👩\u200D👧 family")).toBe("👨\u200D👩\u200D👧 family");
  });
  it("a name made only of hidden characters becomes the placeholder", () => expect(cleanName("\u200B\u202E\u0000")).toBe("Imported payment"));
  it("scripts, tags and urls are left as inert text and cannot grow past the limit", () => {
    const n = cleanName("<script>alert(1)</script><img src=x onerror=alert(2)> javascript:alert(3) " + "y".repeat(500));
    expect(n.length).toBe(80);
    expect(n.startsWith("<script>")).toBe(true); // shown as text by the page: React escapes it
  });
  it("any string makes a safe, short, single-line name", () => fc.assert(fc.property(fc.string({ unit: "binary" }), (s) => {
    const n = cleanName(s);
    expect(n.length).toBeGreaterThan(0); expect(n.length).toBeLessThanOrEqual(80);
    expect(/[\u0000-\u0008\u000a-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/.test(n)).toBe(false);
    expect(n).toBe(n.trim());
  }), { numRuns: 1000 }));
});

describe("numbers that are too large, too small or not numbers", () => {
  it("nothing above one billion, below one cent, or not finite is accepted", () => {
    for (const t of ["1000000001", "999999999999999", "1e9", "Infinity", "-Infinity", "NaN", "0.0001", "0.00", "00", "-0", "9".repeat(400), "1".repeat(309) + ".5"]) {
      const a = parseAmountCell(t);
      expect(a === null || (Number.isFinite(a.value) && a.value > 0 && a.value <= 1_000_000_000), t.slice(0, 20)).toBe(true);
    }
    expect(parseAmountCell("1000000000")?.value).toBe(1_000_000_000);
    expect(parseAmountCell("1000000000.01")).toBeNull();
  });
  it("a file of huge amounts imports with whole-number money that the saved data can hold", () => {
    const text = "Date,Description,Amount\n" + Array.from({ length: 100 }, (_, i) => `2026-12-2${i % 4},Big ${i},-1000000000`).join("\n");
    const a = analyzeCsv(text); if (!a.ok) throw new Error();
    const rows = draftRows(a.table, { mapping: a.table.mapping, dateOrder: "ymd", sign: "negative-is-spending", defaultCurrency: "INR", defaultCategory: "Food" }, { today: T, budgets: ["Food"], existing: [] });
    const items = rows.map((r, i) => ({ id: "h" + i, ...r.draft! }));
    const s0 = fixtureState();
    const settled = reduce(s0, { type: "importTransactions", items, rates, takeFromBalance: false });
    expect(isPlannerState(settled)).toBe(true);
    const taken = reduce(s0, { type: "importTransactions", items, rates, takeFromBalance: true });
    expect(isPlannerState(taken)).toBe(true);
  });
  it("an import whose total would overflow what the saved data can hold is refused whole, never half applied", () => {
    const items = Array.from({ length: 3000 }, (_, i) => ({ id: "o" + i, date: "2026-12-20", name: "n" + i, category: "Food", amount: { minor: 99_999_999_999_999, currency: "USD" as const } }));
    const s0 = fixtureState();
    expect(reduce(s0, { type: "importTransactions", items, rates, takeFromBalance: true })).toBe(s0);
  });
  it("corrupt items sent straight to the reducer are dropped, the rest still import, and the state stays valid", () => {
    const good = { id: "g", date: "2026-12-20", name: "Fine", category: "Food", amount: { minor: 500, currency: "USD" as const } };
    const evil = [
      { ...good, id: "a", amount: { minor: NaN, currency: "USD" as const } }, { ...good, id: "b", amount: { minor: -5, currency: "USD" as const } },
      { ...good, id: "c", amount: { minor: 1.5, currency: "USD" as const } }, { ...good, id: "d", amount: { minor: 5, currency: "XXX" as never } },
      { ...good, id: "e", date: "2026-02-31" }, { ...good, id: "f", date: "garbage" }, { ...good, id: "", name: "noid" }, { ...good, id: "h", category: "" },
      { ...good, id: "i", amount: { minor: Infinity, currency: "USD" as const } }, { ...good, id: "j", amount: { minor: 0, currency: "USD" as const } },
      { ...good, id: "k", amount: undefined as never }, { ...good, id: "l", name: 5 as never }, null as never,
    ];
    const s0 = fixtureState();
    const bad = evil.filter((x) => x);
    const r = reduce(s0, { type: "importTransactions", items: [...bad, good], rates, takeFromBalance: true });
    expect(r.transactions).toHaveLength(s0.transactions.length + 1);
    expect(r.bank).toBe(s0.bank - 500);
    expect(isPlannerState(r)).toBe(true);
    expect(reduce(s0, { type: "importTransactions", items: bad, rates, takeFromBalance: true })).toBe(s0);
  });
  it("broken exchange rates never produce a payment worth NaN or nothing", () => {
    const item = { id: "z", date: "2026-12-20", name: "Chai", category: "Food", amount: { minor: 9000, currency: "INR" as const } };
    const s0 = fixtureState();
    for (const bad of [0, -1, NaN, Infinity, 1e-300, 1e300]) {
      const r = reduce(s0, { type: "importTransactions", items: [item], rates: { ...rates, rates: { USD: 1, EUR: 0.9, INR: bad } }, takeFromBalance: true });
      expect(isPlannerState(r)).toBe(true);
      expect(Number.isSafeInteger(r.bank)).toBe(true);
    }
  });
});

describe("spreadsheet formula injection", () => {
  const starts = ["=", "+", "-", "@", "\t", "\r"];
  it("a name that starts with a formula character is guarded on export, and the guard is removed again on import", () => {
    for (const c of starts) {
      for (const payload of [`${c}HYPERLINK("http://evil","x")`, `${c}cmd|' /C calc'!A0`, `${c}1+1`, `${c}SUM(A1:A9)`]) {
        const s = { ...fixtureState(), transactions: [{ id: "x", date: "2026-12-20", name: payload, category: "Food", amount: { minor: 500, currency: "USD" as const }, homeMinor: 500 }] };
        const csv = spendingCsv(s, toMajor);
        const cell = csv.split("\n")[1].split(",")[1];
        expect(cell.startsWith(`"'${c}`), JSON.stringify(payload)).toBe(true);
        const a = analyzeCsv(csv); if (!a.ok) throw new Error();
        const rows = draftRows(a.table, { mapping: a.table.mapping, dateOrder: "ymd", sign: "positive-is-spending", defaultCurrency: "USD", defaultCategory: "Food" }, { today: T, budgets: ["Food"], existing: [] });
        expect(rows[0].draft?.name).toBe(cleanName(payload));
      }
    }
  });
  it("amounts are never text: a cell cannot smuggle a formula through the amount column", () => {
    const s = { ...fixtureState(), transactions: [{ id: "x", date: "2026-12-20", name: "n", category: "=1+1", amount: { minor: 500, currency: "USD" as const }, homeMinor: 500 }] };
    const row = spendingCsv(s, toMajor).split("\n")[1].split(",");
    expect(row[2]).toBe(`"'=1+1"`);
    expect(row[3]).toBe("5");
  });
});

describe("image data URLs cannot carry active content", () => {
  it("every way of smuggling markup, scripts or other types into the picture field is refused", () => {
    const bad = [
      'data:image/jpeg;base64,AAAA"><script>alert(1)</script>', "data:image/jpeg;base64,AAAA' onload='alert(1)", "data:image/svg+xml;base64,PHN2ZyBvbmxvYWQ9YWxlcnQoMSk+",
      "data:image/png;charset=utf-8;base64,AAAA", "data:image/png;base64,AAAA#<script>", "data:image/png;base64,AAAA\u0000", "DATA:image/png;base64,AAAA",
      "data:image/jpeg;base64,AAAA javascript:alert(1)", "blob:https://x/1", "file:///etc/passwd", "//evil.example/x.png", "data:text/html,<script>alert(1)</script>",
      "data:image/jpeg;base64,AAAA=A", "data:image/jpeg;base64,====",
    ];
    for (const u of bad) expect(isValidImage(u), u.slice(0, 50)).toBe(false);
  });
  it("any string that passes contains only base64 characters after the header", () => fc.assert(fc.property(fc.string(), (s) => {
    if (isValidImage(s)) expect(/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(s)).toBe(true);
  }), { numRuns: 2000 }));
});
