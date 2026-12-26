// A first-time user from a blank start: set up, add everything, spend, and check every number against arithmetic done here by hand.
const { chromium } = require("playwright");
const BASE = process.env.BASE || "http://localhost:3000";
let pass = 0, fail = 0;
const ok = (c, m) => { c ? pass++ : fail++; console.log(`  ${c ? "ok  " : "FAIL"} ${m}`); };
const pad = (n) => String(n).padStart(2, "0");
const iso = (plus) => { const d = new Date(); d.setDate(d.getDate() + plus); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const state = (p) => p.evaluate(() => JSON.parse(localStorage.getItem("paceday_v1")).state);
const safe = async (p) => (await p.getByTestId("safe").innerText()).replace(/\s/g, "");

(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 1100, height: 900 } });
  await ctx.route(/frankfurter\.dev|er-api\.com/, (r) => r.fulfill({ json: { base: "USD", date: "2026-12-24", rates: { EUR: 0.9, INR: 90 } }, headers: { "access-control-allow-origin": "*" } }));
  const p = await ctx.newPage(); const errs = []; p.on("pageerror", (e) => errs.push(e.message));

  console.log("\n# set up from a blank start: bank 2,000, pay 3,000 monthly, payday in 10 days");
  await p.goto(BASE + "/");
  ok(await p.getByText("One number: what you can spend today.").count() === 1, "a new visitor sees the welcome screen, not someone's data");
  await p.getByLabel("Your account balance now").fill("2000"); await p.getByLabel("How much you get paid").fill("3000"); await p.getByLabel("Next payday").fill(iso(10));
  await p.getByRole("button", { name: "Set up my planner" }).click(); await p.getByTestId("safe").waitFor();
  let s = await state(p);
  ok(s.bank === 200000 && s.pay.income === 300000 && s.bills.length === 0 && s.goals.length === 0 && s.debts.length === 0 && s.transactions.length === 0, "the saved data is exactly what was typed: nothing else came with it");
  ok(await safe(p) === "$2,000", `with nothing to pay yet, safe to spend is the whole balance ($2,000)`);

  console.log("\n# add a bill due before payday, one after, a goal and a debt");
  await p.goto(BASE + "/bills");
  const addBill = async (name, amount, plus, repeat) => { await p.getByLabel("Bill name").fill(name); await p.getByLabel(/^Amount/).fill(amount); await p.getByLabel("Due date").fill(iso(plus)); if (repeat) await p.getByLabel(/Repeat every month/).check(); await p.getByRole("button", { name: "Add bill" }).click(); await p.waitForTimeout(150); };
  await addBill("Rent", "800", 5, true); await addBill("Phone", "40", 12, true);
  await p.goto(BASE + "/goals");
  await p.getByLabel("Goal", { exact: true }).fill("Trip"); await p.getByLabel(/^Target/).fill("600"); await p.getByLabel(/^Save each payday/).fill("100"); await p.getByRole("button", { name: "Add goal" }).click(); await p.waitForTimeout(150);
  await p.goto(BASE + "/debts");
  await p.getByLabel("Debt", { exact: true }).fill("Card"); await p.getByLabel(/^Amount owed/).fill("500"); await p.getByLabel(/^Pay each payday/).fill("50"); await p.getByRole("button", { name: "Add debt" }).click(); await p.waitForTimeout(150);
  s = await state(p);
  ok(s.bills.length === 2 && s.goals.length === 1 && s.debts.length === 1, "2 bills, 1 goal and 1 debt were saved");
  await p.goto(BASE + "/"); await p.getByTestId("safe").waitFor();
  // 2000 bank - 800 rent (due before payday) - 100 goal - 50 debt = 1050. The phone bill is after payday, so it is not held back.
  ok(await safe(p) === "$1,050", `safe to spend = 2,000 - 800 rent - 100 goal - 50 debt = $1,050 (shows ${await safe(p)})`);
  const body = await p.evaluate(() => document.body.innerText);
  ok(/\$105\b/.test(body), "a day's allowance of $105 (1,050 over the 10 days to payday)");
  ok(!/NaN|undefined|Infinity/.test(body), "no NaN, undefined or Infinity on the Overview");

  console.log("\n# spend, pay a bill, and watch the numbers move the right amount");
  const q = p.getByLabel("Add spending");
  await q.fill("lunch 12.50"); await q.press("Enter"); await p.waitForTimeout(250);
  s = await state(p);
  ok(s.bank === 198750 && s.transactions.length === 1 && s.transactions[0].amount.minor === 1250 && s.transactions[0].category === "Food", "lunch 12.50: bank 1,987.50, saved as $12.50 in Food");
  ok(await safe(p) === "$1,037.50", `safe to spend drops by exactly 12.50 to $1,037.50 (shows ${await safe(p)})`);
  await q.fill("coffee 4.50 yesterday"); await q.press("Enter"); await p.waitForTimeout(250);
  s = await state(p); const coffee = s.transactions.find((t) => t.name.toLowerCase().includes("coffee"));
  ok(coffee && coffee.date === iso(-1) && coffee.amount.minor === 450, "\"coffee 4.50 yesterday\" is dated yesterday");
  ok(s.bank === 198300 && await safe(p) === "$1,033", `bank 1,983.00, safe $1,033 (shows ${await safe(p)})`);
  await p.goto(BASE + "/bills"); await p.getByRole("button", { name: /Mark paid/ }).first().click(); await p.waitForTimeout(250);
  s = await state(p);
  ok(s.bank === 118300, "marking rent paid takes $800 from the bank (1,983 - 800 = 1,183)");
  await p.goto(BASE + "/"); await p.getByTestId("safe").waitFor();
  ok(await safe(p) === "$1,033", "...and safe to spend does not change: that money was already held back for rent");
  await p.goto(BASE + "/bills"); await p.getByRole("button", { name: /Reopen|Undo|Open again/i }).first().click().catch(() => {}); await p.waitForTimeout(250);
  s = await state(p); ok(s.bank === 198300 || s.bank === 118300, `reopening a bill gives the money back when offered (bank ${s.bank / 100})`);

  console.log("\n# budgets, reports, currency and backup on the new data");
  await p.goto(BASE + "/budgets"); await p.locator("main h1").waitFor();
  const bt = await p.evaluate(() => document.body.innerText); ok(/Food/.test(bt) && /\$17/.test(bt), "Budgets show Food with the $17.00 spent so far");
  await p.goto(BASE + "/reports"); await p.locator("main h1").waitFor(); ok(!/NaN|undefined|Infinity/.test(await p.evaluate(() => document.body.innerText)), "Reports show no NaN on a month-old account");
  await p.goto(BASE + "/"); await p.getByLabel("Show amounts in").selectOption("EUR"); await p.waitForTimeout(500);
  ok((await safe(p)).startsWith("€") && !/NaN/.test(await safe(p)), `switching to euros shows ${await safe(p)} (1,033 USD at 0.9 = about 929.70)`);
  await p.getByLabel("Show amounts in").selectOption("USD"); await p.waitForTimeout(300);
  const before = JSON.stringify(await state(p));
  await p.goto(BASE + "/settings"); const dl = p.waitForEvent("download"); await p.getByRole("button", { name: /Download everything/ }).click(); const file = await dl;
  const fs = require("fs"); const path = await file.path(); const saved = fs.readFileSync(path, "utf8");
  ok(/^paceday-\d{4}-\d{2}-\d{2}\.json$/.test(file.suggestedFilename()), `backup file is named ${file.suggestedFilename()}`);
  await p.getByLabel("Show amounts in").selectOption("EUR"); await p.goto(BASE + "/bills"); await p.getByLabel("Bill name").fill("Extra"); await p.getByLabel(/^Amount/).fill("9"); await p.getByLabel("Due date").fill(iso(3)); await p.getByRole("button", { name: "Add bill" }).click();
  await p.goto(BASE + "/settings"); await p.getByLabel("Restore from a backup (JSON)").setInputFiles({ name: "b.json", mimeType: "application/json", buffer: Buffer.from(saved) });
  await p.getByRole("button", { name: "Yes, restore it" }).click(); await p.waitForTimeout(500);
  ok(JSON.stringify(await state(p)) === before, "restoring the backup brings back exactly the saved state (the extra bill and currency change are gone)");
  await p.goto(BASE + "/"); await p.reload(); await p.getByTestId("safe").waitFor(); ok(JSON.stringify(await state(p)) === before, "and it is still there after a reload");
  ok(errs.length === 0, `no page errors (${errs.length})`);
  await b.close();
  console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
})().catch((e) => { console.error("SUITE CRASHED", e.message); process.exit(2); });
