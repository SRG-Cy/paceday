// Imports every sample statement through the real screen and checks the saved payments against the answer key.
const { chromium } = require("playwright");
const fs = require("fs");
const BASE = process.env.BASE || "http://localhost:3000";
const DIR = "samples/statements";
const key = JSON.parse(fs.readFileSync(`${DIR}/expected.json`, "utf8"));
let pass = 0, fail = 0;
const ok = (c, m) => { c ? pass++ : fail++; console.log(`  ${c ? "ok  " : "FAIL"} ${m}`); };
const state = (p) => p.evaluate(() => JSON.parse(localStorage.getItem("paceday_v1")).state);
const clean = (n) => n.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u200b\u200e\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/g, "").replace(/\s+/g, " ").trim().slice(0, 80);
const sig = (t) => `${t.date}|${clean(t.name)}|${t.minor}|${t.currency}`;

(async () => {
  const b = await chromium.launch();
  for (const [file, info] of Object.entries(key).filter(([k]) => k.endsWith(".csv"))) {
    console.log(`\n# ${file}  (${info.style})`);
    const ctx = await b.newContext({ viewport: { width: 1100, height: 900 } });
    await ctx.route(/frankfurter\.dev|er-api\.com/, (r) => r.fulfill({ json: { base: "USD", date: "2026-12-24", rates: { EUR: 0.9, INR: 90 } }, headers: { "access-control-allow-origin": "*" } }));
    const p = await ctx.newPage(); const errs = []; p.on("pageerror", (e) => errs.push(e.message));
    await p.goto(BASE + "/"); await p.getByRole("button", { name: "Try it with sample data" }).click(); await p.getByTestId("safe").waitFor();
    await p.goto(BASE + "/spending"); await p.locator("main h1").waitFor();
    const before = await state(p); const beforeJson = JSON.stringify(before);
    const t0 = Date.now();
    await p.getByTestId("import-file").setInputFiles(`${DIR}/${file}`);
    await p.getByText(/payments? (is|are) ready/).first().waitFor({ timeout: 10000 });
    const cur = p.getByLabel("Currency when the file does not say");
    if (await cur.count()) await cur.selectOption(info.currency);
    const ready = await p.getByRole("button", { name: /^Import \d+ payment/ }).innerText();
    ok(ready === `Import ${info.spent.length} payments`, `the preview offers exactly the ${info.spent.length} real purchases ("${ready}")`);
    await p.getByRole("button", { name: /^Import \d+ payment/ }).click(); await p.getByText(/^Imported \d+/).waitFor();
    const ms = Date.now() - t0;
    const after = await state(p);
    const known = new Set(before.transactions.map((t) => t.id));
    const added = after.transactions.filter((t) => !known.has(t.id));
    const want = info.spent.map((r) => `${r.date}|${clean(r.name)}|${r.minor}|${info.currency}`).sort();
    const got = added.map((t) => sig({ date: t.date, name: t.name, minor: t.amount.minor, currency: t.amount.currency })).sort();
    ok(got.length === want.length, `${got.length} payments saved (expected ${want.length})`);
    ok(JSON.stringify(got) === JSON.stringify(want), "every payment has the right date, name, amount and currency");
    ok(added.reduce((n, t) => n + t.amount.minor, 0) === info.spent.reduce((n, r) => n + r.minor, 0), "the total matches to the cent");
    ok(added.every((t) => t.settled === true) && after.bank === before.bank, "the balance did not move (the file's payments are already in it)");
    ok(added.every((t) => typeof t.homeMinor === "number" && t.homeMinor > 0), "each payment carries a locked home-currency value");
    const sorted = after.transactions.map((t) => t.date); ok(sorted.every((d, i) => i === 0 || sorted[i - 1] >= d), "the payments list stays newest first");
    const cats = [...new Set(added.map((t) => t.category))];
    ok(file.startsWith("10-") ? cats.length === 1 && cats[0] === "Food" : cats.length >= 2, `budgets: ${cats.join(", ")}${file.startsWith("10-") ? " (its own export names the budget, and it is kept)" : " (guessed from the merchant)"}`);
    // undo puts everything back exactly as it was
    await p.getByRole("button", { name: "Undo import" }).click(); await p.waitForTimeout(300);
    ok(JSON.stringify(await state(p)) === beforeJson, "Undo import restores the saved data exactly as it was before");
    // import again, then offer the very same file once more: everything in it is already there
    await p.getByTestId("import-file").setInputFiles(`${DIR}/${file}`); await p.getByText(/payments? (is|are) ready/).first().waitFor();
    if (await cur.count()) await cur.selectOption(info.currency);
    await p.getByRole("button", { name: /^Import \d+ payment/ }).click(); await p.getByText(/^Imported \d+/).waitFor();
    const afterTwice = JSON.stringify(await state(p));
    await p.getByTestId("import-file").setInputFiles(`${DIR}/${file}`); await p.getByText(/payments? (is|are) ready/).first().waitFor();
    if (await cur.count()) await cur.selectOption(info.currency);
    await p.waitForTimeout(300);
    const again = p.getByRole("button", { name: /^Import \d+ payment/ });
    const skipText = await p.evaluate(() => document.querySelector("main").innerText.match(/Skipped: [^\n]*/)?.[0] || "");
    ok(/^Import 0 payments$/.test(await again.innerText()) && await again.isDisabled(), "offering the same file again: the button reads 0 payments and is disabled");
    ok(new RegExp(`${info.spent.length} already in Paceday`).test(skipText), `...and says so: "${skipText}"`);
    ok(JSON.stringify(await state(p)) === afterTwice, "nothing was added the second time");
    ok(errs.length === 0, `no page errors (${ms} ms for the whole import)`);
    await ctx.close();
  }
  await b.close();
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error("SUITE CRASHED", e); process.exit(2); });
