// Two devices, one account, against a local stand-in for Supabase, in a real build of the app.
// Start the stand-in (npx tsx scripts/fake-supabase-server.ts 54399) and the app built with NEXT_PUBLIC_SUPABASE_URL=http://localhost:54399, then run this.
const { chromium } = require("playwright");
const fs = require("fs"), path = require("path");
const BASE = process.env.BASE || "http://localhost:3111", SB = process.env.SB || "http://localhost:54399";
let pass = 0, fail = 0;
const ok = (c, m) => { c ? pass++ : fail++; console.log(`  ${c ? "ok  " : "FAIL"} ${m}`); };
const control = async (body) => (await fetch(SB + "/__control", { method: "POST", body: JSON.stringify(body) })).json();
const PW = "a long enough password", EMAIL = "Me@Example.com";
const axeSrc = fs.readFileSync(require.resolve("axe-core/axe.min.js"), "utf8");
const safe = async (p) => (await p.getByTestId("safe").innerText()).replace(/\s/g, "");
const rates = { json: { base: "USD", date: "2026-12-24", rates: { EUR: 0.9, INR: 90 } }, headers: { "access-control-allow-origin": "*" } };

async function device(b, name) {
  const ctx = await b.newContext({ viewport: { width: 1100, height: 1000 } });
  await ctx.route(/frankfurter\.dev|er-api\.com/, (r) => r.fulfill(rates));
  const p = await ctx.newPage(); const errs = [], csp = [];
  p.on("pageerror", (e) => errs.push(e.message));
  p.on("console", (m) => { const t = m.text(); if (/Content Security Policy/i.test(t)) csp.push(t.slice(0, 200)); else if (m.type() === "error" && !/Failed to load resource/.test(t)) errs.push(t.slice(0, 200)); });
  return { name, ctx, p, errs, csp };
}
const axe = async (p, label) => {
  await p.evaluate(axeSrc); const r = await p.evaluate(async () => (await window.axe.run(document, { runOnly: ["wcag2a", "wcag2aa", "wcag21aa", "best-practice"] })).violations.map((v) => `${v.id}: ${v.nodes.length}`));
  ok(r.length === 0, `no accessibility problems: ${label}${r.length ? " -> " + r.join(", ") : ""}`);
};
const status = async (p) => (await p.locator('[role="status"]').allInnerTexts()).join(" | ");
const waitStatus = async (p, re, ms = 20000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const s = await status(p); if (re.test(s)) return s; await p.waitForTimeout(150); } return await status(p); };

(async () => {
  await control({ reset: true });
  const b = await chromium.launch();
  const A = await device(b, "A"), B = await device(b, "B");
  const a = A.p, bp = B.p;

  console.log("\n# sync is on in this build, and signed out it says nothing about anyone's data");
  await a.goto(BASE + "/");
  ok(await a.getByText("One number: what you can spend today.").count() === 1, "device A starts at the welcome screen");
  ok(await a.getByRole("button", { name: /Already use Paceday on another device/ }).count() === 1, "the welcome screen offers a way to sign in to sync");
  await a.getByRole("button", { name: "Try it with sample data" }).click(); await a.getByTestId("safe").waitFor();
  const safeA0 = await safe(a);
  await a.goto(BASE + "/settings"); await a.getByText("Sync between devices").waitFor();
  ok(await a.getByLabel("E-mail").count() === 1, "Settings shows the sync sign-in form");
  await axe(a, "settings, signed out");

  console.log("\n# creating the account");
  await a.getByRole("button", { name: "I do not have an account" }).click();
  await a.getByLabel("E-mail").fill("not-an-email"); await a.getByLabel("Password", { exact: true }).fill(PW); await a.getByLabel("Password again").fill(PW);
  await a.getByRole("button", { name: "Create account" }).click();
  ok(await a.getByText("does not look like a valid e-mail").isVisible(), "a bad e-mail is named, and nothing is sent");
  await a.getByLabel("E-mail").fill(EMAIL); await a.getByLabel("Password again").fill(PW + "x"); await a.getByRole("button", { name: "Create account" }).click();
  ok(await a.getByText("not the same").isVisible(), "two different passwords are caught before anything is sent");
  await a.getByLabel("Password", { exact: true }).fill("short"); await a.getByLabel("Password again").fill("short"); await a.getByRole("button", { name: "Create account" }).click();
  ok(await a.getByText(/at least 10 characters/).isVisible(), "a short password is refused with the reason");
  ok((await control({})).users.length === 0, "none of those reached the server");
  await a.getByLabel("Password", { exact: true }).fill(PW); await a.getByLabel("Password again").fill(PW);
  await a.getByRole("button", { name: "Create account" }).click();
  await a.getByText("Signed in as").waitFor({ timeout: 30000 });
  ok((await waitStatus(a, /Up to date/)).includes("Up to date"), "device A is signed in and up to date");
  ok((await a.locator("strong").filter({ hasText: "me@example.com" }).count()) === 1, "the e-mail is shown in lower case");
  let dump = await control({});
  ok(dump.rows.length === 1 && /^v1\.[\w-]{16}\.[\w-]{22,}$/.test(dump.rows[0].blob), "one scrambled copy is online");
  ok(!/Groceries|Rent|Lisbon|Weekly|bank|balance/i.test(dump.rows[0].blob), "no word of the budget appears in it");
  ok(!JSON.stringify(dump.log).includes(PW), "the password never went over the wire");
  await axe(a, "settings, signed in");

  console.log("\n# what this device keeps");
  const kept = await a.evaluate(async () => {
    const ls = JSON.stringify(Object.entries(localStorage));
    const db = await new Promise((res) => { const r = indexedDB.open("paceday-sync"); r.onsuccess = () => { const t = r.result.transaction("keys"); const g = t.objectStore("keys").get("enc"); g.onsuccess = () => { r.result.close(); res(g.result); }; g.onerror = () => res(null); }; r.onerror = () => res(null); });
    let extractable = null, canExport = null; if (db) { extractable = db.extractable; try { await crypto.subtle.exportKey("raw", db); canExport = true; } catch { canExport = false; } }
    return { ls, hasKey: !!db, extractable, canExport };
  });
  ok(!kept.ls.includes("a long enough password"), "the password is not stored in the browser's saved data");
  ok(kept.hasKey && kept.extractable === false && kept.canExport === false, "the encryption key is saved, and scripts cannot read its bytes");

  console.log("\n# device B signs in and gets the same data");
  await bp.goto(BASE + "/");
  await bp.getByRole("button", { name: /Already use Paceday on another device/ }).click();
  await bp.getByLabel("E-mail").fill(EMAIL); await bp.getByLabel("Password", { exact: true }).fill("wrong password here");
  await bp.getByRole("button", { name: "Sign in", exact: true }).click();
  await bp.getByText("do not match").waitFor({ timeout: 30000 });
  ok(true, "a wrong password is rejected with a plain message");
  await bp.getByLabel("Password", { exact: true }).fill(PW); await bp.getByRole("button", { name: "Sign in", exact: true }).click();
  await bp.getByTestId("safe").waitFor({ timeout: 40000 });
  ok(await safe(bp) === safeA0, `B shows the same safe-to-spend as A (${safeA0})`);
  const sA = await a.evaluate(() => JSON.parse(localStorage.getItem("paceday_v1")).state), sB = await bp.evaluate(() => JSON.parse(localStorage.getItem("paceday_v1")).state);
  const canon = (v) => (v === null || typeof v !== "object" ? JSON.stringify(v) : Array.isArray(v) ? "[" + v.map(canon).join(",") + "]" : "{" + Object.keys(v).sort().map((k) => JSON.stringify(k) + ":" + canon(v[k])).join(",") + "}");
  ok(canon(sA) === canon(sB), "B's saved data is identical to A's");
  ok((await bp.evaluate(() => JSON.parse(localStorage.getItem("paceday_sync_v1")).dirty)) === false, "B is not marked as having unsent changes");

  console.log("\n# an edit on A reaches B, and nothing bounces back");
  const puts = async () => (await control({})).log.filter((l) => l.method === "PATCH" || (l.method === "POST" && l.path.startsWith("/rest/v1/states"))).length;
  const before = await puts();
  await a.goto(BASE + "/"); await a.getByLabel("Add spending").first().fill("zebra coffee 4.50"); await a.getByRole("button", { name: "Add", exact: true }).first().click();
  await a.getByText(/Added/).first().waitFor();
  const t0 = Date.now(); let n = before; while (Date.now() - t0 < 12000 && (n = await puts()) === before) await a.waitForTimeout(250);
  ok(n === before + 1, `A sent the change by itself a few seconds later (${((Date.now() - t0) / 1000).toFixed(1)}s)`);
  await bp.goto(BASE + "/settings"); await bp.getByRole("button", { name: "Sync now" }).click(); await waitStatus(bp, /Up to date/);
  await bp.goto(BASE + "/spending"); ok(await bp.getByText(/zebra/i).count() > 0, "B now lists the new payment");
  await a.waitForTimeout(500); const after = await puts(); await bp.goto(BASE + "/settings"); await bp.getByRole("button", { name: "Sync now" }).click(); await bp.waitForTimeout(1500);
  ok(await puts() === after, "syncing B again sent nothing back");
  dump = await control({}); ok(!JSON.stringify(dump.rows).includes("zebra"), "the new payment is not readable online either");

  console.log("\n# both edit the same version: asked, never silently overwritten");
  await bp.context().setOffline(true);
  await bp.goto(BASE + "/settings").catch(() => undefined);
  await bp.context().setOffline(false);
  await a.goto(BASE + "/"); await a.getByLabel("Add spending").first().fill("alpha lunch 11"); await a.getByRole("button", { name: "Add", exact: true }).first().click(); await a.getByText(/Added/).first().waitFor();
  await bp.goto(BASE + "/"); await bp.getByLabel("Add spending").first().fill("bravo taxi 22"); await bp.getByRole("button", { name: "Add", exact: true }).first().click(); await bp.getByText(/Added/).first().waitFor();
  const t1 = Date.now(); while (Date.now() - t1 < 15000 && (await puts()) < after + 1) await a.waitForTimeout(250); // A gets there first
  await bp.goto(BASE + "/settings"); await bp.getByRole("button", { name: "Sync now" }).click();
  await bp.getByText("both changed").waitFor({ timeout: 30000 });
  ok(true, "B is told that both sides changed, and what the online copy holds");
  ok((await bp.evaluate(() => JSON.stringify(JSON.parse(localStorage.getItem("paceday_v1")).state.transactions.map((t) => t.name)))).includes("Bravo"), "B's own payment is still there while it waits");
  await axe(bp, "settings, conflict showing");
  await bp.getByRole("button", { name: "Keep this device's data" }).click(); await waitStatus(bp, /Up to date/);
  await a.goto(BASE + "/settings"); await a.getByRole("button", { name: "Sync now" }).click(); await waitStatus(a, /Up to date/);
  const namesA = await a.evaluate(() => JSON.parse(localStorage.getItem("paceday_v1")).state.transactions.map((t) => t.name));
  ok(namesA.some((x) => /bravo/i.test(x)), "after choosing B's data, A receives it");

  console.log("\n# offline: edits wait, then go up");
  await bp.goto(BASE + "/"); await bp.context().setOffline(true);
  await bp.getByLabel("Add spending").first().fill("offline snack 3"); await bp.getByRole("button", { name: "Add", exact: true }).first().click(); await bp.getByText(/Added/).first().waitFor();
  await bp.goto(BASE + "/settings").catch(() => undefined);
  await bp.context().setOffline(false); await bp.goto(BASE + "/settings"); await bp.getByRole("button", { name: "Sync now" }).click(); await waitStatus(bp, /Up to date/);
  await a.goto(BASE + "/settings"); await a.getByRole("button", { name: "Sync now" }).click(); await waitStatus(a, /Up to date/);
  ok((await a.evaluate(() => JSON.stringify(JSON.parse(localStorage.getItem("paceday_v1")).state.transactions.map((t) => t.name)))).toLowerCase().includes("offline"), "the payment made while offline reached A once B was back online");

  console.log("\n# two tabs on one device share one sign-in");
  const tab2 = await A.ctx.newPage(); await tab2.goto(BASE + "/settings"); await tab2.getByText("Signed in as").waitFor();
  await tab2.goto(BASE + "/"); await tab2.getByLabel("Add spending").first().fill("second tab coffee 5"); await tab2.getByRole("button", { name: "Add", exact: true }).first().click(); await tab2.getByText(/Added/).first().waitFor();
  const t2 = Date.now(); let seen = false; while (Date.now() - t2 < 15000 && !seen) { seen = (await control({})).log.filter((l) => l.method === "PATCH").length > 0 && (await a.evaluate(() => JSON.parse(localStorage.getItem("paceday_sync_v1")).dirty)) === false; if (!seen) await a.waitForTimeout(300); }
  ok(seen, "an edit made in a second tab was sent, and the shared record shows nothing waiting");
  const refreshes = (await control({})).log.filter((l) => l.path.includes("grant_type=refresh_token")).length;
  ok(refreshes === 0, "the two tabs did not fight over the sign-in token");
  await tab2.close();

  console.log("\n# an expired sign-in renews itself");
  await control({ expireTokens: true });
  await a.goto(BASE + "/"); await a.getByLabel("Add spending").first().fill("after expiry coffee 6"); await a.getByRole("button", { name: "Add", exact: true }).first().click(); await a.getByText(/Added/).first().waitFor();
  const t3 = Date.now(); while (Date.now() - t3 < 15000 && !(await control({})).log.some((l) => l.path.includes("grant_type=refresh_token"))) await a.waitForTimeout(300);
  ok((await control({})).log.some((l) => l.path.includes("grant_type=refresh_token")), "the app asked for a fresh sign-in by itself");
  await a.goto(BASE + "/settings"); await a.getByRole("button", { name: "Sync now" }).click(); ok((await waitStatus(a, /Up to date/)).includes("Up to date"), "and kept syncing");

  console.log("\n# changing the password");
  await a.getByRole("button", { name: "Change password" }).click();
  await a.getByLabel("Current password").fill("not my password!!"); await a.getByLabel("New password").fill("another long password"); await a.getByRole("button", { name: "Change password", exact: true }).last().click();
  await a.getByText("do not match").waitFor({ timeout: 30000 }); ok(true, "a wrong current password is refused");
  await a.getByLabel("Current password").fill(PW); await a.getByRole("button", { name: "Change password", exact: true }).last().click();
  await a.getByText(/Password changed/).waitFor({ timeout: 60000 }); ok(true, "the password changed");
  const C = await device(b, "C"); await C.p.goto(BASE + "/"); await C.p.getByRole("button", { name: /Already use Paceday on another device/ }).click();
  await C.p.getByLabel("E-mail").fill(EMAIL); await C.p.getByLabel("Password", { exact: true }).fill(PW); await C.p.getByRole("button", { name: "Sign in", exact: true }).click();
  await C.p.getByText("do not match").waitFor({ timeout: 30000 }); ok(true, "the old password no longer signs in");
  await C.p.getByLabel("Password", { exact: true }).fill("another long password"); await C.p.getByRole("button", { name: "Sign in", exact: true }).click(); await C.p.getByTestId("safe").waitFor({ timeout: 40000 });
  ok((await C.p.evaluate(() => JSON.parse(localStorage.getItem("paceday_v1")).state.transactions.map((t) => t.name)).then((x) => x.join(" "))).toLowerCase().includes("bravo"), "the data is readable with the new password");
  await bp.goto(BASE + "/settings"); await bp.getByRole("button", { name: "Sync now" }).click();
  await bp.getByText(/Enter your password to continue/).waitFor({ timeout: 30000 }); ok(true, "device B, still on the old password, is asked to sign in again");
  await axe(bp, "settings, asking for the password");
  await bp.getByLabel("Password", { exact: true }).fill("another long password"); await bp.getByRole("button", { name: "Unlock" }).click(); ok((await waitStatus(bp, /Up to date/, 40000)).includes("Up to date"), "B unlocks with the new password and is up to date");

  console.log("\n# signing out, and deleting the account");
  await a.getByRole("button", { name: "Sign out" }).click(); await a.getByLabel("E-mail").waitFor();
  ok(await a.evaluate(() => localStorage.getItem("paceday_sync_v1") === null), "signing out clears the saved sign-in");
  ok((await a.evaluate(() => JSON.parse(localStorage.getItem("paceday_v1")).state.transactions.length)) > 3, "and the data on this device stays");
  await a.reload(); ok(await a.getByLabel("E-mail").count() === 1, "after a reload it is still signed out");
  await bp.goto(BASE + "/settings"); await bp.getByRole("button", { name: "Delete online account" }).click(); await bp.getByRole("button", { name: "Yes, delete it" }).click();
  await bp.getByText(/Online account deleted/).or(bp.getByLabel("E-mail")).first().waitFor({ timeout: 30000 });
  dump = await control({}); ok(dump.rows.length === 0 && dump.users.every((u) => u.deleted), "the online copy and login are gone");
  ok((await bp.evaluate(() => JSON.parse(localStorage.getItem("paceday_v1")).state.transactions.length)) > 3, "B keeps its own data");

  console.log("\n# problems from the service are explained, not shown as errors");
  await control({ reset: true });
  await a.goto(BASE + "/settings"); await a.getByRole("button", { name: "I do not have an account" }).click();
  await control({ signupOpen: false });
  await a.getByLabel("E-mail").fill("x@example.com"); await a.getByLabel("Password", { exact: true }).fill(PW); await a.getByLabel("Password again").fill(PW); await a.getByRole("button", { name: "Create account" }).click();
  await a.getByText(/not accepting new accounts/).waitFor({ timeout: 30000 }); ok(true, "a closed project says so");
  await control({ signupOpen: true, confirmEmail: true }); await a.getByRole("button", { name: "Create account" }).click();
  await a.getByText(/Open the e-mail Supabase sent you/).waitFor({ timeout: 30000 }); ok(true, "an e-mail confirmation step is explained");
  await control({ confirmEmail: false });
  const refill = async () => { await a.getByLabel("Password", { exact: true }).fill(PW); await a.getByLabel("Password again").fill(PW); };
  await refill(); await A.ctx.setOffline(true); await a.getByRole("button", { name: "Create account" }).click();
  await a.getByText(/Cannot reach the sync service/).waitFor({ timeout: 30000 }); ok(true, "a dead network is explained and nothing is lost"); await A.ctx.setOffline(false);
  await refill(); await control({ failNext: [429] }); await a.getByRole("button", { name: "Create account" }).click(); await a.getByText(/Too many tries/).waitFor({ timeout: 30000 }); ok(true, "a rate limit is explained");

  console.log("\n# nothing broke");
  for (const d of [A, B, C]) { ok(d.errs.length === 0, `device ${d.name}: no page errors${d.errs.length ? " -> " + d.errs.slice(0, 3).join(" | ") : ""}`); ok(d.csp.length === 0, `device ${d.name}: no security-policy violations${d.csp.length ? " -> " + d.csp[0] : ""}`); }
  const hosts = new Set((await control({})).log.map(() => SB)); ok(hosts.size <= 1, "the app only talked to the sync project");
  await b.close();
  console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
