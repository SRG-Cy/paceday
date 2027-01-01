// Browser checks for the Claude artifact build (artifact/dist/index.html). Claude's own services are replaced by a stand-in
// that follows their documented behaviour: db documents with confirmed/unconfirmed snapshots, a viewer id, and a downloads prompt.
//   npm run build:artifact && node artifact/e2e.js
const { chromium } = require("playwright");
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");

const html = fs.readFileSync(path.join(__dirname, "dist/index.html"));
let pass = 0, fail = 0;
const ok = (c, m) => { c ? pass++ : fail++; console.log(`  ${c ? "ok  " : "FAIL"} ${m}`); };

/** Runs in the page before anything else. `cfg` says how the stand-in behaves; its "database" lives in the test origin's localStorage so it survives a reload. */
function standIn(cfg) {
  const K = "__stubdb";
  const load = () => JSON.parse(localStorage.getItem(K) || "{}");
  const save = (o) => localStorage.setItem(K, JSON.stringify(o));
  const log = (window.__log = { writes: [], deletes: [], downloads: [], snapshots: 0 });
  const snap = (v, fromCache) => ({ exists: v !== undefined, data: () => (v === undefined ? undefined : JSON.parse(JSON.stringify(v))), metadata: { fromCache: !!fromCache } });
  const doc = (p) => ({
    async get() { return snap(load()[p], cfg.getFromCache); },
    async set(d) { if (cfg.failWrites) throw { code: "unavailable", message: "store is down" }; const o = load(); o[p] = JSON.parse(JSON.stringify(d)); save(o); log.writes.push(p); },
    async delete() { const o = load(); delete o[p]; save(o); log.deletes.push(p); },
    onSnapshot(next) {
      log.snapshots++;
      if (cfg.neverConfirm) { setTimeout(() => next(snap(load()[p], true)), 5); return () => {}; }
      setTimeout(() => next(snap(load()[p], false)), 5);
      return () => {};
    },
  });
  const db = { collection: (c) => ({ doc: (id) => doc(c + "/" + id) }) };
  const downloads = { async save(r) { if (cfg.decline) throw { code: "declined", message: "no" }; if (cfg.downloadBroken) throw { code: "host_unavailable", message: "x" }; log.downloads.push(r); return { status: "saved" }; } };
  window.claude = { use: async (n) => (n === "db" ? (cfg.signedOut ? null : db) : n === "user" ? (cfg.signedOut ? null : { id: async () => "user-1" }) : n === "downloads" ? (cfg.noDownloads ? null : downloads) : null) };
}

(async () => {
  const srv = http.createServer((req, res) => { res.setHeader("content-type", "text/html; charset=utf-8"); res.end(html); }).listen(0);
  const BASE = `http://127.0.0.1:${srv.address().port}/`;
  const b = await chromium.launch();

  const open = async (cfg = {}, ctx) => {
    ctx = ctx || (await b.newContext({ viewport: { width: 1100, height: 900 } }));
    await ctx.route(/frankfurter|er-api|anthropic|supabase/, (r) => r.abort()); // Claude's security policy blocks every outside host
    const p = await ctx.newPage(); const errs = [];
    p.on("pageerror", (e) => errs.push(e.message)); p.on("console", (m) => m.type() === "error" && !/Content Security|Failed to load resource|ERR_/.test(m.text()) && errs.push(m.text()));
    await p.addInitScript(standIn, cfg);
    await p.goto(BASE);
    return { p, ctx, errs };
  };
  const docs = (p) => p.evaluate(() => JSON.parse(localStorage.getItem("__stubdb") || "{}"));
  const sample = async (p) => { await p.getByRole("button", { name: "Try it with sample data" }).click(); await p.getByTestId("safe").waitFor(); };
  const safe = async (p) => (await p.getByTestId("safe").innerText()).replace(/\s/g, "");

  console.log("\n# first visit: nothing saved yet");
  let { p, ctx, errs } = await open();
  await p.getByText("One number: what you can spend today.").waitFor();
  ok(true, "a new visitor sees the welcome screen");
  ok((await p.title()) === "Paceday", "the tab title is Paceday");
  ok((await p.locator('meta[name="claude:search"]').count()) === 1, "the page carries its search description");
  ok((await docs(p))["data/users/user-1/meta~paceday_v1"] === undefined, "nothing was written to the database before the person did anything");
  await sample(p);
  ok((await safe(p)).startsWith("$"), `the overview shows a safe-to-spend number (${await safe(p)})`);
  await p.waitForTimeout(1200);
  const ratesLine = (await p.locator("header").first().innerText()).match(/Rates[^\n]*/)?.[0] || "";
  ok(/Rates Dec 31 \(offline, last known\)/.test(ratesLine), `the header says the rates are the saved ones from Dec 31 (${ratesLine})`);
  await p.getByRole("combobox", { name: "Show amounts in" }).selectOption("INR"); await p.waitForTimeout(400);
  ok(/₹/.test(await p.locator("main").innerText()), "switching the display to INR converts with the saved rate and shows ₹");
  await p.getByRole("combobox", { name: "Show amounts in" }).selectOption("USD"); await p.waitForTimeout(300);

  console.log("\n# saving to Claude's database");
  await p.waitForTimeout(2600);
  let d = await docs(p);
  const metaKey = "data/users/user-1/meta~paceday_v1";
  ok(!!d[metaKey] && d[metaKey].n >= 1 && typeof d[metaKey].ver === "string", "the state was saved: a meta document pointing at its parts");
  ok(Object.keys(d).every((k) => k.startsWith("data/users/user-1/")), "everything is under the person's own private path");
  ok(Object.keys(d).some((k) => k.startsWith("data/users/user-1/chunk~paceday_v1~")), "the parts are saved as chunk documents");
  const before = await safe(p);
  await p.getByLabel("Add spending").fill("coffee 4.50"); await p.getByRole("button", { name: "Add", exact: true }).click();
  await p.waitForTimeout(2600);
  d = await docs(p);
  const nChunks = Object.keys(d).filter((k) => k.includes("chunk~paceday_v1~")).length;
  ok(nChunks === d[metaKey].n, `after a change only the current parts remain (${nChunks} chunk doc, old ones deleted)`);
  const after = await safe(p);
  ok(after !== before, `the new payment changed safe to spend (${before} -> ${after})`);

  console.log("\n# reload: the data comes back from the database");
  await p.reload(); await p.getByTestId("safe").waitFor();
  ok((await safe(p)) === after, `after a reload the same number shows (${await safe(p)})`);
  await p.goto(BASE + "#spending"); await p.getByRole("heading", { name: /Spending/i }).first().waitFor();
  ok(await p.getByText("coffee").count() > 0, "the coffee payment is in the Spending list after the reload");
  ok(errs.length === 0, `no page errors (${errs.join(" | ").slice(0, 200)})`);

  console.log("\n# pages by hash");
  for (const [h, re] of [["budgets", /Budgets/i], ["bills", /Bills/i], ["goals", /Goals/i], ["debts", /Debts/i], ["reports", /Reports/i], ["settings", /Settings/i], ["overview", /spend/i]]) {
    await p.evaluate((x) => { location.hash = x; }, h); await p.waitForTimeout(250);
    const on = await p.evaluate(() => document.querySelector('nav[aria-label="Main"] [aria-current="page"]')?.textContent?.trim() || "");
    const headings = await p.locator("h1,h2").allInnerTexts();
    ok(re.test(on) || headings.some((t) => re.test(t)), `#${h} shows its page (nav says "${on}")`);
  }
  await p.evaluate(() => { location.hash = "nonsense"; }); await p.waitForTimeout(200);
  ok((await p.getByTestId("safe").count()) === 1, "an unknown hash falls back to the overview");
  await p.getByRole("link", { name: "Bills" }).first().click(); await p.waitForTimeout(200);
  ok((await p.evaluate(() => location.hash)) === "#bills", "clicking a tab sets the hash");
  await p.goBack(); await p.waitForTimeout(200);
  ok((await p.evaluate(() => location.hash)) !== "#bills", "the back button goes to the earlier page");
  ok(await p.getByRole("button", { name: /Install/ }).count() === 0 && await p.getByText(/Bill reminders|notifications/i).count() === 0, "no install or notification cards (this view cannot do them)");

  console.log("\n# downloads");
  await p.evaluate(() => { location.hash = "settings"; }); await p.waitForTimeout(300);
  await p.getByRole("button", { name: /Download everything/ }).click(); await p.waitForTimeout(300);
  let log = await p.evaluate(() => window.__log);
  ok(log.downloads.length === 1 && /^paceday-\d{4}-\d\d-\d\d\.json$/.test(log.downloads[0].filename), `the backup goes through Claude's download prompt (${log.downloads[0]?.filename})`);
  ok(JSON.parse(log.downloads[0].data).state.transactions.some((t) => /coffee/i.test(t.name || t.label || JSON.stringify(t))), "the backup holds the coffee payment");
  await p.getByRole("button", { name: /Export spending/ }).click(); await p.waitForTimeout(300);
  log = await p.evaluate(() => window.__log);
  ok(log.downloads.length === 2 && log.downloads[1].filename === "spending.csv" && log.downloads[1].data.replace(/^\uFEFF/, "").startsWith('"Date","Description"'), "the spending export is a CSV with its header");
  ok(await p.locator("#pd-dialog").count() === 0, "no fallback box when the download worked");

  console.log("\n# restore a backup through the file picker");
  const backup = log.downloads[0].data;
  const f = path.join(require("node:os").tmpdir(), `pd-backup-${process.pid}.json`); fs.writeFileSync(f, backup);
  await p.locator('input[type=file][accept*="json"]').setInputFiles(f); await p.waitForTimeout(400);
  ok(await p.getByText(/Restore|restore/).count() > 0, "a chosen backup is read and offers to restore");
  fs.unlinkSync(f);
  await ctx.close();

  console.log("\n# the person declines the save prompt");
  ({ p, ctx, errs } = await open({ decline: true })); await sample(p);
  await p.evaluate(() => { location.hash = "settings"; }); await p.waitForTimeout(300);
  await p.getByRole("button", { name: /Export spending/ }).click(); await p.waitForTimeout(300);
  ok(await p.locator("#pd-dialog").count() === 0 && (await p.evaluate(() => window.__log.downloads.length)) === 0, "declining shows nothing and saves nothing");
  await ctx.close();

  console.log("\n# downloads are not available: a copy-it box instead");
  ({ p, ctx, errs } = await open({ noDownloads: true })); await sample(p);
  await p.evaluate(() => { location.hash = "settings"; }); await p.waitForTimeout(300);
  await p.getByRole("button", { name: /Export spending/ }).click(); await p.locator("#pd-dialog").waitFor();
  const ta = await p.locator("#pd-dialog textarea").inputValue();
  ok(ta.replace(/^\uFEFF/, "").startsWith('"Date","Description"'), "the box holds the CSV text");
  ok(await p.locator('#pd-dialog [role=dialog][aria-modal=true]').count() === 1 && await p.locator("#pd-dialog button", { hasText: "Copy" }).evaluate((e) => document.activeElement === e), "it is a labelled modal dialog with focus on Copy");
  await p.keyboard.press("Escape"); await p.waitForTimeout(100);
  ok(await p.locator("#pd-dialog").count() === 0, "Escape closes it");
  await ctx.close();

  console.log("\n# a save that fails is reported, not hidden");
  ({ p, ctx, errs } = await open({ failWrites: true })); await sample(p); await p.waitForTimeout(2600);
  const note = await p.locator("#pd-note").innerText();
  ok(/not saved yet/i.test(note) && !(await p.locator("#pd-note").isHidden()), `the top note says so (${note.slice(0, 70)}…)`);
  const covers = await p.evaluate(() => { const n = document.getElementById("pd-note").getBoundingClientRect(); const h = document.querySelector("header").getBoundingClientRect(); return h.top < n.bottom - 1; });
  ok(!covers, "the note does not cover the header");
  ok((await safe(p)).startsWith("$"), "the app keeps working meanwhile");
  await ctx.close();

  console.log("\n# Claude cannot confirm the saved data: nothing is overwritten");
  ({ ctx } = await open()); // seed a database with real data in a fresh context
  {
    const c2 = await b.newContext({ viewport: { width: 1100, height: 900 } });
    const a = await open({}, c2); await sample(a.p); await a.p.waitForTimeout(2600);
    const seeded = await docs(a.p);
    await a.p.close();
    const c3 = c2; // same origin storage: the database persists
    const slow = await open({ neverConfirm: true }, c3);
    await slow.p.getByText("Could not load your saved data").waitFor({ timeout: 20000 });
    ok(true, "a read that is never confirmed ends in a retry screen, not an empty app");
    ok(JSON.stringify(await docs(slow.p)) === JSON.stringify(seeded), "the stored data was not touched");
    ok(await slow.p.getByRole("button", { name: "Try again" }).count() === 1 && await slow.p.getByRole("button", { name: "Continue without saving" }).count() === 1, "it offers Try again and Continue without saving");
    await slow.p.getByRole("button", { name: "Continue without saving" }).click(); await slow.p.waitForTimeout(400);
    ok(!(await slow.p.locator("#pd-note").isHidden()) && /nothing you enter/i.test(await slow.p.locator("#pd-note").innerText()), "continuing shows a note that nothing will be saved");
    await slow.p.locator("main, body").first().waitFor();
    await slow.p.getByRole("button", { name: "Set up my planner" }).count();
    await slow.p.waitForTimeout(2600);
    ok(JSON.stringify(await docs(slow.p)) === JSON.stringify(seeded), "and nothing was written while unsaved");
    await c3.close();
  }

  console.log("\n# a large state is split across documents and comes back whole");
  ({ p, ctx, errs } = await open()); await sample(p);
  // make the saved value big by adding many payments through the import box
  const rows = ["Date,Description,Amount"]; for (let i = 0; i < 1400; i++) rows.push(`2026-12-${String((i % 28) + 1).padStart(2, "0")},Shop number ${i} with a fairly long name to add bulk,-${(i % 90) + 1}.25`);
  const big = path.join(require("node:os").tmpdir(), `pd-big-${process.pid}.csv`); fs.writeFileSync(big, rows.join("\n"));
  await p.evaluate(() => { location.hash = "spending"; }); await p.waitForTimeout(300);
  await p.locator('input[type=file][accept*=".csv"]').setInputFiles(big); await p.waitForTimeout(800);
  await p.getByRole("button", { name: /^Import/ }).first().click(); await p.waitForTimeout(800);
  fs.unlinkSync(big);
  await p.waitForTimeout(3000);
  d = await docs(p);
  ok(d[metaKey]?.n > 1, `a big state used several chunk documents (${d[metaKey]?.n})`);
  const maxChunk = Math.max(...Object.entries(d).filter(([k]) => k.includes("chunk~paceday_v1~")).map(([, v]) => JSON.stringify(v).length));
  ok(maxChunk < 200000, `every chunk stays well under the 256 KiB document limit (largest ${maxChunk} bytes)`);
  const liveCount = await p.evaluate(() => JSON.parse(localStorage.getItem("__stubdb") || "{}")).then((o) => Object.keys(o).filter((k) => k.includes("chunk~paceday_v1~")).length);
  ok(liveCount === d[metaKey].n, "no leftover chunks from older saves");
  await p.evaluate(() => { location.hash = "overview"; }); await p.reload(); await p.getByTestId("safe").waitFor();
  const bigState = await p.evaluate(() => null); void bigState;
  await p.evaluate(() => { location.hash = "settings"; }); await p.waitForTimeout(300);
  await p.getByRole("button", { name: /Download everything/ }).click(); await p.waitForTimeout(300);
  const back = JSON.parse((await p.evaluate(() => window.__log.downloads.at(-1))).data).state;
  ok(back.transactions.length > 1400, `after a reload every payment is back (${back.transactions.length})`);
  ok(back.transactions.some((t) => JSON.stringify(t).includes("Shop number 1399")), "including the last one");
  await ctx.close();

  console.log("\n# erase everything: it is gone after the reload");
  ({ p, ctx, errs } = await open()); await sample(p); await p.waitForTimeout(2600);
  await p.evaluate(() => { location.hash = "settings"; }); await p.waitForTimeout(300);
  await p.getByRole("button", { name: "Erase everything" }).click(); await p.getByRole("button", { name: "Yes, erase it" }).click();
  await p.getByText("One number: what you can spend today.").waitFor({ timeout: 15000 });
  ok(true, "after erasing, the welcome screen is back");
  d = await docs(p);
  ok(d[metaKey] === undefined && !Object.keys(d).some((k) => k.includes("chunk~paceday_v1~")), "the database copy (meta and every chunk) was removed before the reload");
  await ctx.close();

  console.log("\n# theme choice is remembered");
  ({ p, ctx, errs } = await open()); await sample(p);
  const was = await p.evaluate(() => document.documentElement.dataset.theme);
  await p.getByRole("button", { name: /Switch to (dark|light) theme/ }).click(); await p.waitForTimeout(2600);
  const now = await p.evaluate(() => document.documentElement.dataset.theme);
  ok(now !== was, `the toggle changes the theme (${was} -> ${now})`);
  await p.reload(); await p.getByTestId("safe").waitFor();
  ok((await p.evaluate(() => document.documentElement.dataset.theme)) === now, "and it is still the same after a reload");
  await ctx.close();

  console.log("\n# Claude's storage is not available (signed out, or an old viewer)");
  ({ p, ctx, errs } = await open({ signedOut: true })); await p.getByText("One number: what you can spend today.").waitFor();
  ok(!(await p.locator("#pd-note").isHidden()) && /this browser only/i.test(await p.locator("#pd-note").innerText()), "a note says data stays in this browser");
  await sample(p); await p.waitForTimeout(400);
  ok(!!(await p.evaluate(() => localStorage.getItem("paceday_v1"))), "then it falls back to the browser's own storage");
  await p.reload(); await p.getByTestId("safe").waitFor();
  ok(true, "and reloads from it");
  await ctx.close();

  console.log("\n# no storage at all");
  {
    const c = await b.newContext({ viewport: { width: 1100, height: 900 } });
    const q = await c.newPage(); const e2 = [];
    q.on("pageerror", (e) => e2.push(e.message));
    await q.addInitScript(() => { Object.defineProperty(window, "localStorage", { get() { throw new DOMException("denied", "SecurityError"); } }); });
    await q.goto(BASE); await q.getByText("One number: what you can spend today.").waitFor();
    ok(/nothing you enter/i.test(await q.locator("#pd-note").innerText()), "a note says nothing can be saved");
    await sample(q);
    ok((await safe(q)).startsWith("$") && e2.length === 0, `the app still works in memory (${e2.join("|").slice(0, 100)})`);
    await c.close();
  }

  console.log("\n# phone size");
  {
    const c = await b.newContext({ viewport: { width: 360, height: 740 }, hasTouch: true, isMobile: true });
    const o = await open({}, c); await sample(o.p);
    const wide = await o.p.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
    ok(!wide, "nothing is wider than the screen");
    await o.p.getByRole("button", { name: "More" }).click(); await o.p.getByRole("link", { name: "Reports" }).click(); await o.p.waitForTimeout(400);
    ok((await o.p.evaluate(() => location.hash)) === "#reports", "the More menu reaches Reports");
    ok(o.errs.length === 0, "no page errors");
    await c.close();
  }

  await b.close(); srv.close();
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
