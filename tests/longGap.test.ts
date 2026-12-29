import { describe, expect, it } from "vitest";
import { addDays, paydaysAfter } from "../src/lib/engine/dates";
import { rollover } from "../src/lib/engine/planner";
import { emptyState } from "../src/lib/store/reducer";
import type { PlannerState } from "../src/lib/engine/types";

const START = "2026-01-01";
const base = (frequency: PlannerState["pay"]["frequency"], over: Partial<PlannerState> = {}): PlannerState => {
  const s = emptyState(START);
  return { ...s, bank: 0, goals: [], debts: [], bills: [], pay: { ...s.pay, frequency, income: 100000, anchor: "2026-01-02" }, lastRollover: START, ...over };
};
const happened = (s: PlannerState, end: string) => paydaysAfter(s.pay, START, 3200).filter((d) => d <= end).length;

describe("opening the app after a very long gap still credits every payday", () => {
  for (const [frequency, years] of [["weekly", 3], ["weekly", 6], ["weekly", 12], ["weekly", 30], ["biweekly", 10], ["biweekly", 40], ["monthly", 25], ["monthly", 60]] as const) {
    it(`${frequency} pay, not opened for ${years} years`, () => {
      const s = base(frequency);
      const end = `${2026 + years}-01-01`;
      const n = happened(s, end);
      expect(n).toBeGreaterThan(0);
      expect(rollover(s, end).bank).toBe(n * 100000);
    });
  }
  it("a long gap is applied in one go and is fast", () => {
    const s = base("weekly", { goals: [{ id: "g", name: "G", target: 100_000_000, saved: 0, perPayday: 1000 }], debts: [{ id: "d", name: "D", balance: 500_000, apr: 12, perPayday: 5000 }] });
    const t = performance.now();
    const r = rollover(s, "2076-01-01");
    expect(performance.now() - t).toBeLessThan(250);
    expect(r.lastRollover).toBe("2076-01-01");
    expect(Number.isFinite(r.bank) && r.goals[0].saved > 0 && r.debts[0].balance >= 0).toBe(true);
    expect(rollover(r, "2076-01-01")).toBe(r); // the same day twice changes nothing
  });
  it("never credits a payday after today, and an ordinary short gap is unchanged", () => {
    const s = base("monthly");
    const day = addDays("2026-02-01", 0);
    expect(rollover(s, day).bank).toBe(happened(s, day) * 100000);
    expect(happened(s, day)).toBe(1); // only 2 Jan has happened by 1 Feb
    expect(rollover(s, "2026-01-01").bank).toBe(0);
  });
});
