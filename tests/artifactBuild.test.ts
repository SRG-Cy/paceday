import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { CHUNK_CHARS, split } from "../artifact/persist";
import { hashFor, pathFor, routeFromHash, ROUTES } from "../artifact/shims/route";

describe("artifact routes", () => {
  it("turns the app's paths into plain hashes the viewer will pass on", () => {
    expect(hashFor("/")).toBe("#overview");
    expect(hashFor("/bills")).toBe("#bills");
    expect(hashFor("/bills/")).toBe("#bills");
    expect(hashFor("/reports?month=2026-11")).toBe("#reports");
    expect(hashFor("/goals#top")).toBe("#goals");
  });
  it("every hash it makes is the kind the viewer passes on: ASCII letters, digits, hyphens", () => {
    for (const r of ROUTES) expect(hashFor(pathFor(r))).toMatch(/^#[A-Za-z0-9-]+$/);
  });
  it("reads a hash back to its page, and falls back to the overview for anything else", () => {
    for (const r of ROUTES) expect(routeFromHash("#" + r)).toBe(r);
    expect(routeFromHash("#BILLS")).toBe("bills");
    expect(routeFromHash("")).toBe("overview");
    expect(routeFromHash("#nonsense")).toBe("overview");
    expect(routeFromHash("#__proto__")).toBe("overview");
    expect(routeFromHash("#constructor")).toBe("overview");
  });
  it("the app's paths and the page names round-trip", () => {
    for (const r of ROUTES) expect(routeFromHash(hashFor(pathFor(r)))).toBe(r);
  });
});

describe("artifact chunking", () => {
  it("keeps every character, in order, with no chunk longer than the limit", () => {
    fc.assert(fc.property(fc.string({ maxLength: 400_000 }), (s) => {
      const parts = split(s);
      expect(parts.join("")).toBe(s);
      expect(parts.every((p) => p.length <= CHUNK_CHARS)).toBe(true);
      expect(parts.length).toBeGreaterThanOrEqual(1);
    }), { numRuns: 25 });
  });
  it("an empty value is still one (empty) chunk, so there is always something to point at", () => {
    expect(split("")).toEqual([""]);
  });
  it("splits exactly at the limit", () => {
    expect(split("a".repeat(CHUNK_CHARS)).length).toBe(1);
    expect(split("a".repeat(CHUNK_CHARS + 1)).length).toBe(2);
  });
  it("a chunk of JSON text with many quotes and non-Latin letters stays under a document's 256 KiB", () => {
    const text = JSON.stringify(Array.from({ length: 30000 }, (_, i) => ({ "名前": "買い物 \"x\" " + i })));
    for (const p of split(text)) expect(new TextEncoder().encode(JSON.stringify({ t: p })).length).toBeLessThan(250_000);
  });
});
