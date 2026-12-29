// Imports statements with the quirks real banks have (title lines above the table, DR/CR markers, Swiss apostrophes, semicolons)
// through the real screen, and checks what was saved. The files are written to a temporary folder and removed afterwards.
const { chromium } = require("playwright");
const fs = require("fs"), os = require("os"), path = require("path");
const BASE = process.env.BASE || "http://localhost:3000";
let pass = 0, fail = 0;
const ok = (c, m) => { c ? pass++ : fail++; console.log(`  ${c ? "ok  " : "FAIL"} ${m}`); };
const state = (p) => p.evaluate(() => JSON.parse(localStorage.getItem("paceday_v1")).state);

const CASES = [
  { name: "title lines, then Dr/Cr amounts", note: 3, want: [["2026-12-03", "Coffee shop", 450], ["2026-12-05", "Lunch", 1200], ["2026-12-06", "Rent", 123450]],
    text: "Statement of account\nAccount,12345678\nPeriod,01/12/2026 to 31/12/2026\nDate,Description,Amount\n2026-12-03,Coffee shop,4.50 DR\n2026-12-04,Salary,2000.00 CR\n2026-12-05,Lunch,12.00 Dr\n2026-12-06,Rent,\"1,234.50 DR\"\n" },
  { name: "semicolon file with a title line on top and Swiss apostrophes", note: 1, want: [["2026-12-03", "Miete", 123450], ["2026-12-05", "Kaffee", 450]],
    text: "Konto: 1234, Hauptstrasse\nDatum;Text;Betrag\n2026-12-03;Miete;-1'234.50\n2026-12-05;Kaffee;-4.50\n" },
  { name: "no title lines and no column names at all (unchanged behaviour)", note: 0, want: [["2026-12-03", "Coffee", 450], ["2026-12-05", "Lunch", 1200]],
    text: "2026-12-03,Coffee,-4.50\n2026-12-05,Lunch,-12.00\n" },
];

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "paceday-rw-"));
  const b = await chromium.launch();
  try {
    for (const c of CASES) {
      console.log(`\n# ${c.name}`);
      const file = path.join(dir, "statement.csv"); fs.writeFileSync(file, c.text);
      const ctx = await b.newContext({ viewport: { width: 1100, height: 900 } });
      await ctx.route(/frankfurter\.dev|er-api\.com/, (r) => r.fulfill({ json: { base: "USD", date: "2026-12-24", rates: { EUR: 0.9, INR: 90 } }, headers: { "access-control-allow-origin": "*" } }));
      const p = await ctx.newPage(); const errs = []; p.on("pageerror", (e) => errs.push(e.message));
      await p.goto(BASE + "/"); await p.getByRole("button", { name: "Try it with sample data" }).click(); await p.getByTestId("safe").waitFor();
      await p.goto(BASE + "/spending"); await p.locator("main h1").waitFor();
      const before = await state(p);
      await p.getByTestId("import-file").setInputFiles(file);
      await p.getByText(/payments? (is|are) ready/).first().waitFor({ timeout: 10000 });
      const summary = await p.getByText(/rows? found/).first().innerText();
      if (c.note > 0) ok(new RegExp(`Left out ${c.note} ${c.note === 1 ? "line" : "lines"} above the column names`).test(summary), `the screen says it left out ${c.note} title ${c.note === 1 ? "line" : "lines"} ("${summary}")`);
      else ok(!/Left out/.test(summary), `no "left out" note when there are no title lines ("${summary}")`);
      const btn = await p.getByRole("button", { name: /^Import \d+ payment/ }).innerText();
      ok(btn === `Import ${c.want.length} payment${c.want.length === 1 ? "" : "s"}`, `the preview offers exactly ${c.want.length} payments ("${btn}")`);
      await p.getByRole("button", { name: /^Import \d+ payment/ }).click(); await p.getByText(/^Imported \d+/).waitFor();
      const after = await state(p);
      const known = new Set(before.transactions.map((t) => t.id));
      const added = after.transactions.filter((t) => !known.has(t.id)).map((t) => [t.date, t.name, t.amount.minor]).sort();
      ok(JSON.stringify(added) === JSON.stringify([...c.want].sort()), "every payment has the right date, name and amount");
      ok(after.bank === before.bank, "the balance did not move");
      ok(errs.length === 0, `no page errors${errs.length ? ": " + errs[0] : ""}`);
      await ctx.close();
    }
  } finally { await b.close(); fs.rmSync(dir, { recursive: true, force: true }); }
  console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
})().catch((e) => { console.error("CRASH", e); process.exit(2); });
