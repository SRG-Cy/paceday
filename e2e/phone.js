// Phone emulation: real touch events, phone-sized screens and pixel densities, in Chromium. This is NOT a real phone or a real phone browser
// (no Safari, no install prompt, no native file picker, no on-screen keyboard); it checks layout and touch use. Usage:
//   BASE=http://localhost:3111 SHOTS=/some/dir node e2e/phone.js     (an app built and started with npm run build && npm start)
const { chromium } = require("playwright");
const fs = require("fs");
const BASE = process.env.BASE || "http://localhost:3000", SHOTS = process.env.SHOTS || "";
let pass = 0, fail = 0, notes = [];
const ok = (c, m) => { c ? pass++ : fail++; console.log(`  ${c ? "ok  " : "FAIL"} ${m}`); };
const rates = { json: { base: "USD", date: "2026-12-24", rates: { EUR: 0.9, INR: 90 } }, headers: { "access-control-allow-origin": "*" } };
const UA_IOS = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1";
const UA_AND = "Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36";
const DEVICES = [
  { name: "iPhone SE (small)", viewport: { width: 375, height: 667 }, dpr: 2, ua: UA_IOS },
  { name: "Galaxy small", viewport: { width: 360, height: 640 }, dpr: 3, ua: UA_AND },
  { name: "iPhone 14", viewport: { width: 390, height: 844 }, dpr: 3, ua: UA_IOS },
  { name: "Pixel 7", viewport: { width: 412, height: 915 }, dpr: 2.625, ua: UA_AND },
  { name: "iPhone 14 landscape", viewport: { width: 844, height: 390 }, dpr: 3, ua: UA_IOS },
  { name: "tablet portrait", viewport: { width: 768, height: 1024 }, dpr: 2, ua: UA_IOS },
];
const PAGES = ["/", "/spending", "/budgets", "/bills", "/goals", "/debts", "/reports", "/settings"];
const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

async function audit(p) {
  return p.evaluate(() => {
    const vw = window.innerWidth, out = { overflowX: document.documentElement.scrollWidth - vw, wide: [], small: [], tiny: [], inputsSmallFont: [], clipped: [], bottomGap: null };
    const visible = (e) => { const r = e.getBoundingClientRect(), cs = getComputedStyle(e); return r.width > 0 && r.height > 0 && cs.visibility !== "hidden" && cs.display !== "none" && cs.opacity !== "0"; };
    const label = (e) => (e.getAttribute("aria-label") || e.innerText || e.getAttribute("placeholder") || e.id || e.tagName).toString().trim().replace(/\\s+/g, " ").slice(0, 36);
    const inScroller = (e) => { for (let n = e.parentElement; n && n !== document.body; n = n.parentElement) { const o = getComputedStyle(n).overflowX; if (o === "auto" || o === "scroll" || o === "hidden") return true; } return false; };
    for (const e of document.querySelectorAll("body *")) {
      if (!visible(e)) continue;
      const r = e.getBoundingClientRect();
      if (r.right > vw + 1 && !inScroller(e) && getComputedStyle(e).position !== "fixed") out.wide.push(`${e.tagName.toLowerCase()} "${label(e)}" right=${Math.round(r.right)}`);
    }
    for (const e of document.querySelectorAll("a[href], button, input:not([type=hidden]):not([type=file]), select, textarea, [role=button], [role=tab], summary")) {
      if (!visible(e)) continue;
      let r = e.getBoundingClientRect();
      if (e.tagName === "INPUT" && (e.type === "checkbox" || e.type === "radio")) { const l = e.closest("label"); if (l) r = l.getBoundingClientRect(); } // the whole label is the target
      if (e.tagName === "INPUT" && e.type === "range") { r = { width: r.width, height: Math.max(r.height, 24) }; }
      const m = Math.min(r.width, r.height);
      if (m < 24) out.tiny.push(`${e.tagName.toLowerCase()} "${label(e)}" ${Math.round(r.width)}x${Math.round(r.height)}`);
      else if (m < 44 && e.type !== "range") out.small.push(`${e.tagName.toLowerCase()} "${label(e)}" ${Math.round(r.width)}x${Math.round(r.height)}`);
      if (["INPUT", "SELECT", "TEXTAREA"].includes(e.tagName) && !["checkbox", "radio", "range", "file", "button", "submit"].includes(e.type) && parseFloat(getComputedStyle(e).fontSize) < 16) out.inputsSmallFont.push(`${e.tagName.toLowerCase()} "${label(e)}" ${getComputedStyle(e).fontSize}`);
    }
    for (const e of document.querySelectorAll("h1, h2, h3, p, span, td, th, li, label, button, a, dd, dt")) {
      if (!visible(e) || e.getBoundingClientRect().width <= 2 || e.children.length > 0 && e.scrollWidth <= e.clientWidth + 1) continue; // 1px-wide elements are visually hidden labels for screen readers
      const cs = getComputedStyle(e);
      if (e.scrollWidth > e.clientWidth + 2 && (cs.overflowX === "hidden" || cs.textOverflow === "ellipsis") && e.innerText.trim()) out.clipped.push(`${e.tagName.toLowerCase()} "${label(e)}" ${e.scrollWidth}>${e.clientWidth}`);
    }
    return out;
  });
}
/** After scrolling to the bottom: how far the last piece of content is above the fixed bar (negative = hidden behind it). */
async function bottomGap(p) {
  return p.evaluate(async () => {
    window.scrollTo(0, document.documentElement.scrollHeight); await new Promise((r) => setTimeout(r, 200));
    const bar = [...document.querySelectorAll("nav, [role=navigation]")].map((n) => n.getBoundingClientRect()).filter((r) => r.height > 0 && r.top > window.innerHeight / 2).sort((a, b) => a.top - b.top)[0];
    const main = document.querySelector("main"); if (!main || !bar) return null;
    let last = 0; for (const e of main.querySelectorAll("*")) { const r = e.getBoundingClientRect(); if (r.height > 0 && r.width > 0) last = Math.max(last, r.bottom); }
    return Math.round(bar.top - last);
  });
}

(async () => {
  const b = await chromium.launch();
  const totals = {};
  for (const d of DEVICES) {
    console.log(`\n# ${d.name} ${d.viewport.width}x${d.viewport.height} @${d.dpr}x, touch`);
    const ctx = await b.newContext({ viewport: d.viewport, deviceScaleFactor: d.dpr, isMobile: true, hasTouch: true, userAgent: d.ua });
    await ctx.route(/frankfurter\.dev|er-api\.com/, (r) => r.fulfill(rates));
    const p = await ctx.newPage(); const errs = [];
    p.on("pageerror", (e) => errs.push(e.message));
    p.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource/.test(m.text())) errs.push(m.text().slice(0, 160)); });
    await p.goto(BASE + "/");
    await p.getByRole("button", { name: "Try it with sample data" }).tap(); await p.getByTestId("safe").waitFor();
    const meta = await p.evaluate(() => document.querySelector('meta[name="viewport"]')?.content ?? "");
    ok(/width=device-width/.test(meta) && !/user-scalable\s*=\s*(no|0)/.test(meta) && !/maximum-scale\s*=\s*1(\.0)?\b/.test(meta), `the viewport allows pinch-zoom (${meta})`);
    for (const path of PAGES) {
      await p.goto(BASE + path); await p.locator("main h1").first().waitFor(); await p.waitForTimeout(250);
      if (SHOTS) await p.screenshot({ path: `${SHOTS}/${slug(d.name)}${path === "/" ? "-overview" : path.replace("/", "-")}.png`, fullPage: false });
      const a = await audit(p);
      ok(a.overflowX <= 1 && a.wide.length === 0, `${path}: nothing wider than the screen${a.overflowX > 1 ? ` (page is ${a.overflowX}px too wide)` : ""}${a.wide.length ? " -> " + a.wide.slice(0, 3).join("; ") : ""}`);
      ok(a.tiny.length === 0, `${path}: every tap target is at least 24x24${a.tiny.length ? " -> " + a.tiny.slice(0, 4).join("; ") : ""}`);
      ok(a.inputsSmallFont.length === 0, `${path}: text boxes are 16px or larger (iPhone zooms in on smaller ones)${a.inputsSmallFont.length ? " -> " + a.inputsSmallFont.slice(0, 3).join("; ") : ""}`);
      ok(a.clipped.length === 0, `${path}: no text is cut off${a.clipped.length ? " -> " + a.clipped.slice(0, 3).join("; ") : ""}`);
      if (d.viewport.width < 768) ok(a.small.length === 0, `${path}: every button, link and text box is at least 44px, a size a thumb can hit${a.small.length ? " -> " + a.small.slice(0, 4).join("; ") : ""}`);
      if (a.small.length) notes.push(`${d.name} ${path}: ${a.small.length} targets under 44px (e.g. ${a.small.slice(0, 2).join("; ")})`);
      totals[d.name] = (totals[d.name] ?? 0) + a.small.length;
      const gap = await bottomGap(p); ok(gap === null || gap >= 0, `${path}: the last line of content is clear of the bottom bar${gap !== null && gap < 0 ? ` (hidden by ${-gap}px)` : ""}`);
    }

    // touch use: tap, not click
    await p.goto(BASE + "/"); await p.getByTestId("safe").waitFor();
    const before = await p.getByTestId("safe").innerText();
    await p.getByLabel("Add spending").tap(); await p.keyboard.type("coffee 4.50"); await p.getByRole("button", { name: "Add", exact: true }).tap();
    await p.getByText(/Added Coffee/).waitFor({ timeout: 8000 }).catch(() => {});
    ok(await p.getByText(/Added Coffee/).count() === 1 && (await p.getByTestId("safe").innerText()) !== before, "tap quick-add, type, tap Add: the payment is added and the number moves");
    const nav = p.getByRole("navigation").last();
    const more = nav.getByRole("button", { name: "More" });
    if (d.viewport.width < 768 && await more.count()) {
      await more.tap(); const dbt = p.getByRole("link", { name: "Debts" }).last(); await dbt.waitFor();
      ok(await dbt.isVisible(), "tap More: the hidden pages appear");
      await dbt.tap(); await p.waitForURL(/\/debts/); ok(true, "tap Debts: it opens");
      const sl = p.getByRole("slider").first(); await sl.waitFor();
      await sl.scrollIntoViewIfNeeded(); const box = await sl.boundingBox(); const v0 = await sl.inputValue();
      await p.touchscreen.tap(box.x + box.width * 0.8, box.y + box.height / 2); await p.waitForTimeout(250);
      ok((await sl.inputValue()) !== v0, "tap on the 'what if' slider moves it");
    }
    await p.goto(BASE + "/bills"); await p.locator("main h1").waitFor();
    const mp = p.getByRole("button", { name: /Mark .* paid/ }).first();
    if (await mp.count()) { await mp.tap(); await p.waitForTimeout(300); ok(await p.getByText(/is paid|marked paid|Paid/).first().isVisible(), "tap Mark paid: the bill changes"); }
    await p.goto(BASE + "/settings"); await p.locator("main h1").waitFor();
    const th = p.getByRole("button", { name: /dark|light|theme/i }).first();
    if (await th.count()) { const t0 = await p.evaluate(() => document.documentElement.dataset.theme ?? ""); await th.tap(); await p.waitForTimeout(250); ok((await p.evaluate(() => document.documentElement.dataset.theme ?? "")) !== t0, "tap the theme button: the theme changes"); }
    ok(errs.length === 0, "no page errors" + (errs[0] ? ": " + errs[0] : ""));
    await ctx.close();
  }
  console.log("\n# targets between 24 and 44 px (allowed by the 24 px minimum; larger is easier to hit with a thumb)");
  for (const [k, v] of Object.entries(totals)) console.log(`  ${k}: ${v} across ${PAGES.length} pages`);
  for (const n of notes.slice(0, 12)) console.log("  note:", n);
  console.log(`\n${pass} passed, ${fail} failed`);
  await b.close(); process.exit(fail ? 1 : 0);
})().catch((e) => { console.error("CRASH", e); process.exit(1); });
