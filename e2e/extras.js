// Goal pictures and CSV import in a real browser.
const { chromium } = require("playwright");
const fs = require("fs");
const zlib = require("zlib");
const axe = fs.readFileSync(require.resolve("axe-core/axe.min.js"), "utf8");
const BASE = process.env.BASE || "http://localhost:3000";
let pass = 0, fail = 0;
const ok = (c, m) => { c ? pass++ : fail++; console.log(`  ${c ? "ok  " : "FAIL"} ${m}`); };
const rates = (ctx) => ctx.route(/frankfurter\.dev|er-api\.com/, (r) => r.fulfill({ json: { base: "USD", date: "2026-12-24", rates: { EUR: 0.9, INR: 90 } }, headers: { "access-control-allow-origin": "*" } }));
const state = (p) => p.evaluate(() => JSON.parse(localStorage.getItem("paceday_v1")).state);
const pad = (n) => String(n).padStart(2, "0");
const iso = (back) => { const d = new Date(); d.setDate(d.getDate() - back); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const file = (name, content, mimeType) => ({ name, mimeType, buffer: Buffer.isBuffer(content) ? content : Buffer.from(content) });

// a real PNG, made here: pix(x, y) -> [r, g, b, a]
const crcT = (() => { const t = []; for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
const crc = (b) => { let c = 0xffffffff; for (const x of b) c = crcT[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]); };
function png(w, h, pix) {
  const row = w * 4 + 1, raw = Buffer.alloc(row * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const [r, g, b, a] = pix(x, y); const o = y * row + 1 + x * 4; raw[o] = r; raw[o + 1] = g; raw[o + 2] = b; raw[o + 3] = a; }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}
let seed = 7; const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) & 255);
const BIG = png(1200, 800, () => [rnd(), rnd(), rnd(), 255]);          // noisy: big and hard to compress
const SMALL = png(40, 20, (x) => [x * 6, 100, 200, 255]);
const CLEAR = png(30, 30, () => [0, 0, 0, 0]);                          // fully transparent

(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ acceptDownloads: true, viewport: { width: 1280, height: 900 } }); await rates(ctx);
  const p = await ctx.newPage(); const errs = [], dialogs = [];
  p.on("pageerror", (e) => errs.push(e.message)); p.on("dialog", (d) => { dialogs.push(d.message()); d.dismiss(); });
  await p.goto(BASE + "/"); await p.getByRole("button", { name: "Try it with sample data" }).click(); await p.getByTestId("safe").waitFor();

  console.log("\n# goal pictures");
  await p.goto(BASE + "/goals"); await p.locator("main h1").waitFor();
  const before = await state(p);
  ok(before.goals.every((g) => g.image === undefined), "sample goals start without pictures");
  const addInput = p.getByTestId("goal-picture-input").last();
  await p.getByLabel("Goal", { exact: true }).fill("Picture bike"); await p.getByLabel(/^Target/).fill("800");
  await addInput.setInputFiles(file("big.png", BIG, "image/png"));
  await p.locator("form img").first().waitFor({ timeout: 15000 });
  ok(true, "a 1200x800 noisy PNG was accepted and a preview appeared in the form");
  await p.getByRole("button", { name: "Add goal" }).click();
  await p.waitForTimeout(300);
  let s = await state(p); let g = s.goals.find((x) => x.name === "Picture bike");
  ok(!!g && /^data:image\/jpeg;base64,/.test(g.image), "the goal was saved with a JPEG data URL");
  ok(g.image.length <= 70000, `the stored picture is small (${g.image.length} characters, limit 70000)`);
  const dim = await p.evaluate((u) => new Promise((r) => { const i = new Image(); i.onload = () => r([i.naturalWidth, i.naturalHeight]); i.onerror = () => r(null); i.src = u; }), g.image);
  ok(dim && Math.max(...dim) <= 320 && Math.abs(dim[0] / dim[1] - 1.5) < 0.03, `it was shrunk to ${dim} and kept its 3:2 shape`);
  ok(await p.locator("li", { hasText: "Picture bike" }).locator("img").count() === 1, "the picture shows next to the goal");
  ok(await p.locator("li", { hasText: "Picture bike" }).getByRole("button", { name: "Remove picture from Picture bike" }).count() === 1, "its Remove picture button is there");
  await p.reload(); await p.locator("main h1").waitFor();
  ok(await p.locator("li", { hasText: "Picture bike" }).locator("img").count() === 1, "the picture is still there after a reload");
  await p.goto(BASE + "/"); await p.getByTestId("safe").waitFor();
  ok(await p.locator("section", { hasText: "Goals" }).locator("img").count() === 1, "the Overview goals card shows it too");

  await p.goto(BASE + "/goals"); await p.locator("main h1").waitFor();
  const first = s.goals[0];
  await p.locator("li", { hasText: first.name }).getByTestId("goal-picture-input").setInputFiles(file("small.png", SMALL, "image/png"));
  await p.waitForFunction((id) => { const st = JSON.parse(localStorage.getItem("paceday_v1")).state; return !!st.goals.find((x) => x.id === id).image; }, first.id);
  s = await state(p);
  ok(/^data:image\/jpeg/.test(s.goals.find((x) => x.id === first.id).image), "a picture can be added to an existing goal");
  await p.locator("li", { hasText: first.name }).getByRole("button", { name: /^Change picture for/ }).waitFor();
  ok(true, "the button now says Change picture");
  await p.locator("li", { hasText: first.name }).getByRole("button", { name: /^Remove picture from/ }).click();
  s = await state(p);
  ok(!("image" in s.goals.find((x) => x.id === first.id)), "Remove picture takes it away completely");

  const target = s.goals.find((x) => x.id !== first.id && x.name !== "Picture bike");
  const stateBefore = JSON.stringify(await state(p));
  const refuse = async (label, f, re) => {
    await p.locator("li", { hasText: target.name }).getByTestId("goal-picture-input").setInputFiles(f);
    await p.locator("li", { hasText: target.name }).getByRole("alert").waitFor({ timeout: 8000 });
    const msg = await p.locator("li", { hasText: target.name }).getByRole("alert").innerText();
    ok(re.test(msg) && JSON.stringify(await state(p)) === stateBefore, `${label}: refused ("${msg}") and nothing changed`);
  };
  await refuse("an SVG", file("x.svg", '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>', "image/svg+xml"), /photo or picture/);
  await refuse("a text file", file("notes.txt", "hello", "text/plain"), /photo or picture/);
  await refuse("garbage named .png", file("fake.png", "this is not a png", "image/png"), /could not read/);
  await refuse("a 16 MB file", file("huge.png", Buffer.alloc(16_000_000), "image/png"), /too big/);

  await p.locator("li", { hasText: target.name }).getByTestId("goal-picture-input").setInputFiles(file("clear.png", CLEAR, "image/png"));
  await p.waitForFunction((id) => !!JSON.parse(localStorage.getItem("paceday_v1")).state.goals.find((x) => x.id === id).image, target.id);
  s = await state(p);
  const px = await p.evaluate((u) => new Promise((r) => { const i = new Image(); i.onload = () => { const c = document.createElement("canvas"); c.width = i.naturalWidth; c.height = i.naturalHeight; const g = c.getContext("2d"); g.drawImage(i, 0, 0); r([...g.getImageData(5, 5, 1, 1).data]); }; i.src = u; }), s.goals.find((x) => x.id === target.id).image);
  ok(px[0] > 240 && px[1] > 240 && px[2] > 240, `a transparent picture becomes white, not black (${px})`);

  // backup round trip keeps pictures; a tampered picture is refused
  await p.goto(BASE + "/settings"); await p.locator("main h1").waitFor();
  const [dl] = await Promise.all([p.waitForEvent("download"), p.getByRole("button", { name: "Download everything (JSON)" }).click()]);
  const path = await dl.path(); const backup = JSON.parse(fs.readFileSync(path, "utf8"));
  ok(backup.state.goals.filter((x) => x.image).length === 2, "the backup file contains the two pictures");
  await p.goto(BASE + "/goals"); await p.locator("li", { hasText: "Picture bike" }).getByRole("button", { name: /^Remove picture/ }).click();
  await p.goto(BASE + "/settings"); await p.getByLabel("Restore from a backup (JSON)").setInputFiles(path);
  await p.getByRole("button", { name: "Yes, restore it" }).click(); await p.waitForTimeout(300);
  ok((await state(p)).goals.find((x) => x.name === "Picture bike").image === backup.state.goals.find((x) => x.name === "Picture bike").image, "restoring the backup brings the picture back exactly");
  const evil = JSON.parse(JSON.stringify(backup)); evil.state.goals[0].image = "javascript:alert(1)";
  const sBefore = JSON.stringify(await state(p));
  await p.getByLabel("Restore from a backup (JSON)").setInputFiles(file("evil.json", JSON.stringify(evil), "application/json"));
  await p.waitForTimeout(300);
  ok(await p.getByRole("button", { name: "Yes, restore it" }).count() === 0 && JSON.stringify(await state(p)) === sBefore, "a backup with a script in the picture field is refused and nothing changes");
  await p.evaluate((e) => { localStorage.setItem("paceday_v1", JSON.stringify({ v: 1, state: e })); }, evil.state);
  await p.goto(BASE + "/"); await p.waitForTimeout(500);
  ok(await p.getByRole("button", { name: "Try it with sample data" }).count() === 1, "saved data with a bad picture is treated as no data, never shown");
  await p.evaluate((st) => { localStorage.setItem("paceday_v1", JSON.stringify({ v: 1, state: st })); }, backup.state);
  await p.goto(BASE + "/goals"); await p.locator("main h1").waitFor();

  console.log("\n# CSV import");
  await p.goto(BASE + "/spending"); await p.locator("main h1").waitFor();
  const pick = async (f) => { await p.getByTestId("import-file").setInputFiles(f); };
  const bank = `Date,Description,Amount,Balance\n${iso(3)},Zed cafe latte,-4.50,1000\n${iso(2)},Zed salary,2600.00,3600\n${iso(1)},Zed metro ticket,-2.75,3597\n${iso(-5)},Zed future thing,-9,3588\n`;
  let s0 = await state(p);
  await pick(file("bank.csv", bank, "text/csv"));
  await p.getByText("2 payments are ready to import.").waitFor();
  ok(true, "a bank statement previewed: 2 payments ready");
  const sk = await p.locator("text=/^Skipped:/").innerText();
  ok(/1 money in/.test(sk) && /1 future date/.test(sk), `skipped rows are explained: "${sk}"`);
  ok(await p.getByLabel("Date", { exact: true }).inputValue() === "0" && await p.getByLabel("Amount", { exact: true }).inputValue() === "2", "the Date and Amount columns were found by their titles");
  const tbl = await p.locator("table").innerText();
  ok(/Zed cafe latte/.test(tbl) && /Zed metro ticket/.test(tbl) && !/Zed salary/.test(tbl) && /Food/.test(tbl) && /Transport/.test(tbl), "the preview lists the two payments with guessed budgets (coffee -> Food, metro -> Transport)");
  ok(await p.getByRole("button", { name: "Import 2 payments" }).isEnabled(), "the Import button says how many");
  await p.getByRole("button", { name: "Import 2 payments" }).click();
  await p.getByText("Imported 2 payments. Your balance did not change.").waitFor();
  let s1 = await state(p);
  const mine = s1.transactions.filter((t) => /^Zed /.test(t.name));
  ok(mine.length === 2 && mine.every((t) => t.settled === true), "two payments were added, marked as already in the balance");
  ok(s1.bank === s0.bank, "the bank balance did not move");
  ok(await p.locator("li", { hasText: "Zed cafe latte" }).count() === 1, "they appear in the payments list");
  ok(mine.find((t) => t.name === "Zed cafe latte").amount.minor === 450 && mine.find((t) => t.name === "Zed cafe latte").category === "Food", "amount and budget are right ($4.50, Food)");
  await p.getByRole("button", { name: "Undo import" }).click();
  s1 = await state(p);
  ok(s1.transactions.length === s0.transactions.length && s1.bank === s0.bank, "Undo import removes them and the balance is exactly as before");

  await pick(file("bank.csv", bank, "text/csv")); await p.getByText("2 payments are ready to import.").waitFor();
  await p.getByRole("button", { name: "Import 2 payments" }).click(); await p.getByText(/^Imported 2 payments/).waitFor();
  await pick(file("bank.csv", bank, "text/csv"));
  await p.getByText("0 payments are ready to import.").waitFor();
  ok(/2 already in Paceday/.test(await p.locator("text=/^Skipped:/").innerText()), "choosing the same file again skips both as already in Paceday");
  ok(await p.getByRole("button", { name: "Import 0 payments" }).isDisabled(), "and the Import button is off");
  await p.getByRole("button", { name: "Cancel" }).click();
  ok(await p.getByTestId("import-file").inputValue() === "" && await p.locator("table").count() === 0, "Cancel closes the preview");
  const settledOne = (await state(p)).transactions.find((t) => t.name === "Zed cafe latte");
  const bankA = (await state(p)).bank;
  await p.locator("li", { hasText: "Zed cafe latte" }).getByRole("button", { name: "Remove Zed cafe latte" }).click();
  ok((await state(p)).bank === bankA && settledOne.settled, "removing an imported payment does not hand money back to the balance");
  await p.locator("li", { hasText: "Zed metro ticket" }).getByRole("button", { name: "Remove Zed metro ticket" }).click();

  s0 = await state(p);
  await pick(file("bank.csv", bank, "text/csv")); await p.getByText("2 payments are ready to import.").waitFor();
  await p.getByLabel(/Also take these payments from my balance/).check();
  await p.getByRole("button", { name: "Import 2 payments" }).click(); await p.getByText("Imported 2 payments and took them from your balance.").waitFor();
  s1 = await state(p);
  ok(s1.bank === s0.bank - 725 && s1.transactions.filter((t) => /^Zed /.test(t.name)).every((t) => t.settled === false), "with the box ticked the balance drops by $7.25 and the payments are not settled");
  await p.locator("li", { hasText: "Zed cafe latte" }).getByRole("button", { name: "Remove Zed cafe latte" }).click();
  ok((await state(p)).bank === s0.bank - 275, "removing one of those gives its $4.50 back");
  await p.locator("li", { hasText: "Zed metro ticket" }).getByRole("button", { name: "Remove Zed metro ticket" }).click();
  ok((await state(p)).bank === s0.bank, "and the other, so the balance is back to the start");

  // ambiguous dates, month-first vs day-first
  const y = new Date().getFullYear() - 1;
  const amb = `Date,Description,Amount\n02/03/${y},Zed ambiguous one,-5\n05/06/${y},Zed ambiguous two,-6\n`;
  await pick(file("amb.csv", amb, "text/csv")); await p.getByText("2 payments are ready to import.").waitFor();
  const dateSel = p.getByLabel("Dates are written as");
  ok(await dateSel.inputValue() === "mdy", "unclear dates default to month-first for a US-dollar app");
  ok(/Feb 3/.test(await p.locator("table").innerText()), "02/03 read month-first is Feb 3");
  await dateSel.selectOption("dmy");
  ok(/Mar 2/.test(await p.locator("table").innerText()), "switching to day-first re-reads the same file: 02/03 is Mar 2");
  await p.getByRole("button", { name: "Cancel" }).click();

  // a European file: semicolons, decimal commas, day.month.year, no standard titles
  const eu = `Datum;Beschreibung;Betrag\n24.${pad(new Date().getMonth() + 1)}.${y};Zed Baeckerei;-3,50\n25.${pad(new Date().getMonth() + 1)}.${y};Zed Gehalt;1.200,00\n`;
  await pick(file("eu.csv", eu, "text/csv")); await p.getByText("1 payment is ready to import.").waitFor();
  ok(await dateSel.inputValue() === "dmy", "a date like 24.12 proves day-first, so no guess is needed");
  ok(/\$3\.50/.test(await p.locator("table").innerText()), "semicolon file with a decimal comma: -3,50 reads as $3.50");
  await p.getByRole("button", { name: "Cancel" }).click();

  // other currency from a column
  const fx = `Date,Description,Amount,Currency\n${iso(4)},Zed paris lunch,9,EUR\n${iso(4)},Zed chai,450,INR\n`;
  await pick(file("fx.csv", fx, "text/csv")); await p.getByText("2 payments are ready to import.").waitFor();
  s0 = await state(p);
  await p.getByRole("button", { name: "Import 2 payments" }).click(); await p.getByText(/^Imported 2 payments/).waitFor();
  s1 = await state(p);
  const eur = s1.transactions.find((t) => t.name === "Zed paris lunch"), inr = s1.transactions.find((t) => t.name === "Zed chai");
  ok(eur.amount.currency === "EUR" && eur.amount.minor === 900 && eur.homeMinor === 1000, "EUR 9.00 kept as typed, worth $10.00 at the day's rate");
  ok(inr.amount.currency === "INR" && inr.amount.minor === 45000 && inr.homeMinor === 500, "INR 450 kept as typed, worth $5.00 at the day's rate");
  ok(s1.bank === s0.bank, "foreign payments do not move the balance either");
  await p.getByRole("button", { name: "Undo import" }).click();

  // debit / credit columns
  const dc = `Date,Description,Debit,Credit\n${iso(2)},Zed fuel stop,40.00,\n${iso(2)},Zed refund,,15.00\n`;
  await pick(file("dc.csv", dc, "text/csv")); await p.getByText("1 payment is ready to import.").waitFor();
  ok(await p.getByLabel("In the Amount column, spending is").count() === 0, "with Debit and Credit columns the sign question is hidden");
  ok(/Transport/.test(await p.locator("table").innerText()), "fuel -> Transport");
  await p.getByLabel("Date", { exact: true }).selectOption({ label: "(none)" });
  await p.getByRole("alert").filter({ hasText: "Pick which column" }).waitFor();
  ok(await p.getByRole("button", { name: /^Import 0 payments/ }).isDisabled(), "with no date column there is a clear message and nothing can be imported");
  await p.getByRole("button", { name: "Cancel" }).click();

  // junk files
  const txBefore = (await state(p)).transactions.length;
  const junk = async (label, f, re) => { await pick(f); await p.getByRole("alert").filter({ hasText: re }).first().waitFor({ timeout: 8000 }); ok(await p.locator("table").count() === 0, `${label}: refused with a message and no preview`); };
  await junk("an empty file", file("e.csv", "", "text/csv"), /empty/);
  await junk("one column", file("one.csv", "just\nwords\nhere\n", "text/csv"), /one column/);
  await junk("a header and nothing else", file("h.csv", "Date,Description,Amount\n", "text/csv"), /no payments/);
  await junk("a 2 MB+ file", file("big.csv", "Date,Description,Amount\n" + "x".repeat(2_100_000), "text/csv"), /too big/);
  const many = (n) => "Date,Description,Amount\n" + Array.from({ length: n }, (_, i) => `${iso(1)},Zed row ${i},-1`).join("\n");
  await junk("5001 rows", file("many.csv", many(5001), "text/csv"), /more than 5000 rows/);
  await pick(file("pic.csv", BIG.subarray(0, 100000), "text/csv")); await p.waitForTimeout(800);
  ok((await state(p)).transactions.length === txBefore, "binary junk named .csv changed nothing and did not crash");
  await p.getByRole("button", { name: "Cancel" }).click().catch(() => {});

  // 5000 rows
  const t0 = Date.now();
  await pick(file("five.csv", many(5000), "text/csv")); await p.getByText("5000 payments are ready to import.").waitFor({ timeout: 20000 });
  ok(Date.now() - t0 < 8000, `5000 rows previewed in ${Date.now() - t0} ms`);
  await p.getByRole("button", { name: "Import 5000 payments" }).click(); await p.getByText(/^Imported 5000 payments/).waitFor({ timeout: 20000 });
  ok((await state(p)).transactions.length === txBefore + 5000, "5000 payments imported");
  await p.reload(); await p.locator("main h1").waitFor();
  ok((await state(p)).transactions.length === txBefore + 5000, "and they survive a reload");
  await p.goto(BASE + "/settings"); await p.locator("main h1").waitFor();
  const [dl2] = await Promise.all([p.waitForEvent("download"), p.getByRole("button", { name: "Export spending (CSV)" }).click()]);
  ok(fs.readFileSync(await dl2.path(), "utf8").split("\n").length > 5000, "the export holds all of them");
  await p.evaluate(() => { const st = JSON.parse(localStorage.getItem("paceday_v1")); st.state.transactions = st.state.transactions.filter((t) => !/^Zed row /.test(t.name)); localStorage.setItem("paceday_v1", JSON.stringify(st)); });
  await p.goto(BASE + "/spending"); await p.locator("main h1").waitFor();

  // hostile text
  const evilName = `=HYPERLINK("http://evil.example","click")`;
  const html = `<img src=x onerror=alert(1)>`;
  const hostile = `Date,Description,Amount\n${iso(2)},"${evilName.replace(/"/g, '""')}",-5\n${iso(2)},"${html}",-6\n`;
  await pick(file("hostile.csv", hostile, "text/csv")); await p.getByText("2 payments are ready to import.").waitFor();
  await p.getByRole("button", { name: "Import 2 payments" }).click(); await p.getByText(/^Imported 2 payments/).waitFor();
  ok(await p.locator("li", { hasText: "HYPERLINK" }).count() === 1 && await p.locator("li img").count() === 0, "formula and HTML in a description are shown as plain text");
  ok(dialogs.length === 0, "no script ran");
  await p.goto(BASE + "/settings"); await p.locator("main h1").waitFor();
  const [dl3] = await Promise.all([p.waitForEvent("download"), p.getByRole("button", { name: "Export spending (CSV)" }).click()]);
  const out = fs.readFileSync(await dl3.path(), "utf8");
  ok(out.includes(`"'=HYPERLINK(`), "exporting again guards the formula with an apostrophe");
  await p.goto(BASE + "/spending"); await p.locator("main h1").waitFor();
  await pick(file("export.csv", out, "text/csv"));
  await p.getByText("0 payments are ready to import.").waitFor();
  const rest = await p.locator("text=/^Skipped:/").innerText();
  ok(/already in Paceday/.test(rest) && !/bad date|no amount|no date/.test(rest), `importing the app's own export back finds everything already there ("${rest}")`);
  await p.getByRole("button", { name: "Cancel" }).click();

  // accessibility, with the preview open and pictures on goals, both themes
  let v = 0;
  for (const scheme of ["light", "dark"]) {
    await p.emulateMedia({ colorScheme: scheme }); await p.evaluate(() => { localStorage.removeItem("paceday_theme"); }); await p.reload(); await p.getByTestId("import-file").waitFor();
    await pick(file("bank2.csv", bank.replace(/Zed/g, "Qux"), "text/csv")); await p.getByText("2 payments are ready to import.").waitFor();
    await p.evaluate(axe); const r = await p.evaluate(() => axe.run(document, { runOnly: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "best-practice"] }));
    for (const x of r.violations) { v++; console.log("   ", scheme, x.id, x.help, x.nodes.slice(0, 2).map((n) => n.target.join(" ")).join(" | ")); }
    await p.goto(BASE + "/goals"); await p.locator("main h1").waitFor(); await p.evaluate(axe);
    const r2 = await p.evaluate(() => axe.run(document, { runOnly: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "best-practice"] }));
    for (const x of r2.violations) { v++; console.log("   goals", scheme, x.id, x.help, x.nodes.slice(0, 2).map((n) => n.target.join(" ")).join(" | ")); }
    await p.goto(BASE + "/spending"); await p.locator("main h1").waitFor();
  }
  ok(v === 0, "axe: no accessibility problems on Spending (preview open) or Goals (pictures), light and dark");

  // phone width
  const saved = await state(p);
  const pc = await b.newContext({ viewport: { width: 360, height: 740 } }); await rates(pc);
  const m = await pc.newPage(); await m.addInitScript((st) => { if (!localStorage.getItem("paceday_v1")) localStorage.setItem("paceday_v1", JSON.stringify({ v: 1, state: st })); }, saved);
  await m.goto(BASE + "/spending"); await m.locator("main h1").waitFor();
  await m.getByTestId("import-file").setInputFiles(file("bank3.csv", bank.replace(/Zed/g, "Mob"), "text/csv")); await m.getByText("2 payments are ready to import.").waitFor();
  ok(!(await m.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth)), "no sideways scrolling at 360px with the preview open");
  await m.goto(BASE + "/goals"); await m.locator("main h1").waitFor();
  ok(!(await m.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth)), "no sideways scrolling on Goals at 360px");

  ok(errs.length === 0, "no page errors" + (errs.length ? ": " + errs.join("; ") : ""));
  console.log(`\n${pass} passed, ${fail} failed`); await b.close(); process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
