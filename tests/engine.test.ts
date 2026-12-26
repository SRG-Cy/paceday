import { describe, expect, it } from "vitest";
import { addMonthsClamped, nextPayday, paydaysAfter, periodStart } from "../src/lib/engine/dates";
import { billOccurrences, billsBetween, budgetUsage, debtPayoff, goalPaydays, goalReadyDate, overview, periodsPerYear, projectBalance } from "../src/lib/engine/planner";
import { SAMPLE_TODAY, fixtureState } from "./fixtures/plannerFixture";

describe("dates", () => {
  it("clamps month ends and recovers the anchor day", () => {
    expect(addMonthsClamped("2026-01-31", 1, 31)).toBe("2026-02-28");
    expect(addMonthsClamped("2026-01-31", 2, 31)).toBe("2026-03-31");
    expect(addMonthsClamped("2028-01-31", 1, 31)).toBe("2028-02-29"); // leap year
  });
  it("monthly payday on the 31st walks through short months", () => {
    const s = { anchor: "2026-01-31", frequency: "monthly" as const, income: 0 };
    expect(paydaysAfter(s, "2026-02-01", 3)).toEqual(["2026-02-28", "2026-03-31", "2026-04-30"]);
  });
  it("a payday that is today counts as already received", () => {
    const s = { anchor: "2027-01-07", frequency: "monthly" as const, income: 0 };
    expect(nextPayday(s, "2027-01-07")).toBe("2027-02-07");
    expect(nextPayday(s, "2027-01-06")).toBe("2027-01-07");
  });
  it("handles biweekly and weekly cadences, before and after the anchor", () => {
    const bi = { anchor: "2026-12-04", frequency: "biweekly" as const, income: 0 };
    expect(paydaysAfter(bi, "2026-12-24", 2)).toEqual(["2027-01-01", "2027-01-15"]);
    expect(nextPayday({ ...bi, anchor: "2027-03-05" }, "2026-12-24")).toBe("2026-12-25");
    expect(periodStart({ anchor: "2027-01-07", frequency: "monthly", income: 0 }, "2026-12-24")).toBe("2026-12-07");
  });
});

describe("overview (the fixture)", () => {
  const s = fixtureState();
  const o = overview(s, SAMPLE_TODAY);
  it("safe to spend is bank - bills - goals - debts", () => {
    expect(o.payday).toBe("2027-01-07");
    expect(o.daysLeft).toBe(14);
    expect(o.billsDue).toBe(20900); // 24+9+58+36+30+52 = $209 before payday; the rent is after
    expect(o.goalsHold).toBe(17000); // 90+50+30
    expect(o.debtsHold).toBe(27000); // 80+130+60
    expect(o.safeToSpend).toBe(99100); // 1,640 - 209 - 170 - 270 = $991
  });
  it("daily allowance floors to whole minor units: about $70", () => {
    expect(o.perDay).toBe(7078); // 99,100 / 14 = 7,078.57, floored
  });
  it("is on track when spending is behind the calendar", () => {
    expect(o.status).toBe("on_track");
  });
});

describe("edge cases", () => {
  it("a bill dated on payday is not deducted from this period's safe amount", () => {
    const s = fixtureState();
    s.bills = [{ id: "x", name: "Rent", amount: 98000, dueDate: "2027-01-07", recurring: false, paidOn: [] }];
    expect(overview(s, SAMPLE_TODAY).billsDue).toBe(0);
  });
  it("an empty period only holds back goals and debts", () => {
    const s = fixtureState();
    s.bills = [];
    expect(overview(s, SAMPLE_TODAY).safeToSpend).toBe(164000 - 17000 - 27000);
  });
  it("goals and debts bigger than the balance give a negative, 'over' result", () => {
    const s = fixtureState();
    s.bank = 10000;
    const o = overview(s, SAMPLE_TODAY);
    expect(o.safeToSpend).toBeLessThan(0);
    expect(o.status).toBe("over");
  });
  it("paid bills stop counting", () => {
    const s = fixtureState();
    s.bills[0].paidOn = ["2026-12-26"];
    expect(overview(s, SAMPLE_TODAY).billsDue).toBe(20900 - 2400); // the $24 water bill is paid
  });
  it("a finished goal or debt holds back only what is left", () => {
    const s = fixtureState();
    s.goals[2].saved = 49000; // $10 left of $500
    s.debts[2].balance = 1500;
    const o = overview(s, SAMPLE_TODAY);
    expect(o.goalsHold).toBe(9000 + 5000 + 1000);
    expect(o.debtsHold).toBe(8000 + 13000 + 1500);
  });
  it("monthly bills repeat on their day, clamped in short months", () => {
    const b = { id: "m", name: "Gym", amount: 1, dueDate: "2026-01-31", recurring: true, paidOn: [] };
    expect(billsBetween([b], "2026-02-01", "2026-03-31").map((o) => o.date)).toEqual(["2026-02-28", "2026-03-31"]);
  });
});

describe("projection and budgets", () => {
  const s = fixtureState();
  it("lowest balance is $1,431 the day the last bill lands", () => {
    const { lowest, points } = projectBalance(s, SAMPLE_TODAY);
    expect(lowest).toEqual({ date: "2027-01-06", balance: 143100 });
    expect(points[0]).toEqual({ date: SAMPLE_TODAY, balance: 164000 });
    expect(points.at(-1)?.balance).toBe(143100 + 260000); // payday adds the $2,600
    expect(points).toHaveLength(15);
  });
  it("budget usage totals $498 of $1,050", () => {
    const { used, categories } = budgetUsage(s, "2026-12-07", SAMPLE_TODAY);
    expect(used).toBe(49800); // 198+62+48+77+72+41
    expect(categories.reduce((n, c) => n + c.limit, 0)).toBe(105000);
    expect(categories.find((c) => c.category === "Gifts")).toMatchObject({ left: 1800, pct: 80 } /* 72 of 90 */);
  });
});

describe("goals and debts", () => {
  const s = fixtureState();
  it("goal timelines", () => {
    expect(goalPaydays(s.goals[0])).toBe(10); // $900 left at $90
    expect(goalPaydays(s.goals[2])).toBe(2); // $60 left at $30
    expect(goalReadyDate(s.goals[2], s, SAMPLE_TODAY)).toBe("2027-02-07"); // the second payday (Jan 7, Feb 7)
    // a part-payday still needs a whole extra payday: $100 left at $30 is 3.33, so four paydays (rounding down would say three)
    expect(goalPaydays({ ...s.goals[0], saved: s.goals[0].target - 10000, perPayday: 3000 })).toBe(4);
    expect(goalPaydays({ ...s.goals[0], saved: s.goals[0].target - 1, perPayday: 3000 })).toBe(1);
    expect(goalPaydays({ ...s.goals[0], perPayday: 0 })).toBeNull();
    expect(goalPaydays({ ...s.goals[0], saved: s.goals[0].target })).toBe(0);
  });
  it("interest-free debt pays off in whole paydays", () => {
    expect(debtPayoff(s.debts[2])).toEqual({ paydays: 6, interest: 0 });
  });
  it("interest makes a debt take longer, and a payment below interest never finishes", () => {
    const card = debtPayoff(s.debts[0]);
    expect(card.paydays).toBeGreaterThan(Math.ceil(95000 / 8000));
    expect(card.interest).toBeGreaterThan(0);
    expect(debtPayoff({ ...s.debts[0], perPayday: 100 }).paydays).toBeNull();
  });
});

describe("boundaries (found by mutation testing)", () => {
  const tx = (id: string, date: string) => ({ id, date, name: id, category: "Food", amount: { minor: 100, currency: "USD" as const }, homeMinor: 100 });
  it("budget windows include both the first and last day, and exclude the days outside", () => {
    const s = fixtureState();
    s.transactions = [tx("before", "2026-12-06"), tx("first", "2026-12-07"), tx("last", "2026-12-24"), tx("after", "2026-12-25")];
    const { used } = budgetUsage(s, "2026-12-07", "2026-12-24");
    expect(used).toBe(200); // first + last only
  });
  it("a one-off bill counts on the first and last day of the window, not outside it", () => {
    const b = (d: string) => ({ id: "x", name: "x", amount: 1, dueDate: d, recurring: false, paidOn: [] });
    const w = (d: string) => billOccurrences(b(d), "2026-12-24", "2027-01-06").length;
    expect([w("2026-12-23"), w("2026-12-24"), w("2027-01-06"), w("2027-01-07")]).toEqual([0, 1, 1, 0]);
  });
  it("a recurring bill due today is included in today's overview", () => {
    const s = fixtureState();
    s.bills = [{ id: "x", name: "Today", amount: 5000, dueDate: SAMPLE_TODAY, recurring: true, paidOn: [] }];
    expect(overview(s, SAMPLE_TODAY).billsDue).toBe(5000);
  });
  it("a payment exactly equal to the monthly interest never pays the debt off, and reports no interest", () => {
    // $1,200 at 12% APR = $12/month interest on... 1200_00 * 0.01 = 12_00 minor
    expect(debtPayoff({ id: "d", name: "d", balance: 120000, apr: 12, perPayday: 1200 })).toEqual({ paydays: null, interest: 0 });
    expect(debtPayoff({ id: "d", name: "d", balance: 120000, apr: 12, perPayday: 1201 }).paydays).not.toBeNull();
  });
  it("debt interest follows the pay frequency when the caller passes it", () => {
    const d = { id: "d", name: "d", balance: 100000, apr: 20, perPayday: 5000 };
    expect(periodsPerYear("monthly")).toBe(12);
    expect(periodsPerYear("biweekly")).toBe(26);
    expect(periodsPerYear("weekly")).toBe(52);
    const monthly = debtPayoff(d, 12);
    const weekly = debtPayoff(d, 52);
    // same amount per payday, but weekly periods accrue a quarter as much interest each
    expect(weekly.paydays!).toBeLessThan(monthly.paydays!);
    expect(weekly.interest).toBeLessThan(monthly.interest);
  });
});
