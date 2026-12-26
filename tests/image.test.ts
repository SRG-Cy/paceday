import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { IMAGE_MAX_CHARS, IMAGE_MAX_PX, fitSize, isValidImage } from "../src/lib/engine/image";
import { reduce } from "../src/lib/store/reducer";
import { isPlannerState } from "../src/lib/store/storage";
import { parseBackup } from "../src/lib/store/backup";
import { fixtureState } from "./fixtures/plannerFixture";

const JPG = "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAMCAgICAgMCAgIDAwMDBAYEBAQEBAgGBgUGCQgKCgkICQkKDA8MCgsOCwkJDRENDg8QEBEQCgwSExIQEw8QEBD/";
const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

describe("isValidImage", () => {
  it("accepts small jpeg, png and webp data urls", () => {
    for (const u of [JPG, PNG, "data:image/webp;base64,UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA=="]) expect(isValidImage(u)).toBe(true);
  });
  it("refuses everything else", () => {
    const bad = [
      "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=", "data:image/gif;base64,R0lGODlhAQABAAAAACw=", "data:text/html;base64,PGgxPg==",
      "https://example.com/a.png", "javascript:alert(1)", "/icons/icon.svg", "", "data:image/jpeg;base64,", "data:image/jpeg;base64,@@@@",
      'data:image/jpeg;base64,AAAA" onerror="alert(1)', "data:image/jpeg;base64,AAAA\nBBBB", " " + JPG, JPG + " ", "data:image/jpeg,AAAA",
    ];
    for (const u of bad) expect(isValidImage(u), JSON.stringify(u)).toBe(false);
    for (const u of [null, undefined, 5, {}, [], true]) expect(isValidImage(u)).toBe(false);
  });
  it("has a size cap: exactly at the cap is fine, one over is not", () => {
    const head = "data:image/jpeg;base64,";
    expect(isValidImage(head + "A".repeat(IMAGE_MAX_CHARS - head.length))).toBe(true);
    expect(isValidImage(head + "A".repeat(IMAGE_MAX_CHARS - head.length + 1))).toBe(false);
  });
  it("never throws on arbitrary input", () => fc.assert(fc.property(fc.anything(), (x) => { isValidImage(x); }), { numRuns: 500 }));
});

describe("fitSize", () => {
  it("shrinks the longest side to the limit and keeps the shape", () => {
    expect(fitSize(640, 480)).toEqual({ w: IMAGE_MAX_PX, h: 240 });
    expect(fitSize(480, 640)).toEqual({ w: 240, h: IMAGE_MAX_PX });
    expect(fitSize(4000, 4000)).toEqual({ w: IMAGE_MAX_PX, h: IMAGE_MAX_PX });
  });
  it("never enlarges", () => expect(fitSize(100, 50)).toEqual({ w: 100, h: 50 }));
  it("never goes below one pixel and refuses bad sizes", () => {
    expect(fitSize(10000, 1)).toEqual({ w: IMAGE_MAX_PX, h: 1 });
    for (const [w, h] of [[0, 10], [10, 0], [-1, 5], [NaN, 5], [5, Infinity]]) expect(fitSize(w, h)).toBeNull();
    expect(fitSize(10, 10, 0)).toBeNull();
  });
  it("stays within the limit for any size", () => fc.assert(fc.property(fc.integer({ min: 1, max: 20000 }), fc.integer({ min: 1, max: 20000 }), (w, h) => {
    const r = fitSize(w, h)!;
    expect(r.w).toBeLessThanOrEqual(IMAGE_MAX_PX); expect(r.h).toBeLessThanOrEqual(IMAGE_MAX_PX);
    expect(r.w).toBeGreaterThanOrEqual(1); expect(r.h).toBeGreaterThanOrEqual(1);
    if (w >= h && r.w > 20) expect(Math.abs(r.h / r.w - h / w)).toBeLessThan(1 / r.w + 1e-9);
  }), { numRuns: 500 }));
});

describe("goal pictures in the state", () => {
  const g = { id: "gx", name: "Bike", target: 100000, saved: 0, perPayday: 1000 };
  it("setGoalImage stores a valid picture and removes it again", () => {
    const s = { ...fixtureState(), goals: [g] };
    const a = reduce(s, { type: "setGoalImage", id: "gx", image: JPG });
    expect(a.goals[0].image).toBe(JPG);
    const b = reduce(a, { type: "setGoalImage", id: "gx", image: undefined });
    expect("image" in b.goals[0]).toBe(false);
    expect(b.goals[0]).toEqual(g);
  });
  it("refuses a picture that is not valid, and an unknown goal changes nothing", () => {
    const s = { ...fixtureState(), goals: [g] };
    for (const bad of ["data:image/svg+xml;base64,PHN2Zz4=", "javascript:1", "x".repeat(10)]) expect(reduce(s, { type: "setGoalImage", id: "gx", image: bad })).toBe(s);
    expect(reduce(s, { type: "setGoalImage", id: "nope", image: JPG }).goals).toEqual(s.goals);
  });
  it("addGoal keeps a valid picture and drops an invalid one", () => {
    const s = { ...fixtureState(), goals: [] };
    expect(reduce(s, { type: "addGoal", goal: { ...g, image: PNG } }).goals[0].image).toBe(PNG);
    expect("image" in reduce(s, { type: "addGoal", goal: { ...g, image: "https://evil.example/x.png" } }).goals[0]).toBe(false);
  });
  it("only the chosen goal changes", () => {
    const s = { ...fixtureState(), goals: [g, { ...g, id: "gy", name: "Other" }] };
    const r = reduce(s, { type: "setGoalImage", id: "gy", image: JPG });
    expect(r.goals[0]).toEqual(g); expect(r.goals[1].image).toBe(JPG);
  });
  it("saved data with a bad picture is rejected whole, a good one is accepted", () => {
    const base = { ...fixtureState(), goals: [{ ...g, image: JPG }] };
    expect(isPlannerState(base)).toBe(true);
    expect(isPlannerState({ ...base, goals: [{ ...g, image: "javascript:alert(1)" }] })).toBe(false);
    expect(isPlannerState({ ...base, goals: [{ ...g, image: 5 }] })).toBe(false);
    expect(isPlannerState({ ...base, goals: [{ ...g, image: undefined }] })).toBe(true);
  });
  it("survives a backup round trip", () => {
    const s = { ...fixtureState(), goals: [{ ...g, image: JPG }] };
    const r = parseBackup(JSON.stringify({ exportedOn: "2026-12-24", state: s }));
    expect(r.ok && r.value.goals[0].image).toBe(JPG);
    const bad = parseBackup(JSON.stringify({ state: { ...s, goals: [{ ...g, image: "data:text/html;base64,AAAA" }] } }));
    expect(bad.ok).toBe(false);
  });
  it("deleting a goal that has a picture still returns the saved money", () => {
    const s = { ...fixtureState(), goals: [{ ...g, saved: 5000, image: JPG }] };
    const r = reduce(s, { type: "removeGoal", id: "gx" });
    expect(r.goals).toHaveLength(0); expect(r.bank).toBe(s.bank + 5000);
  });
});
