// TEST FIXTURE. Invented data, frozen on purpose: the unit tests assert exact numbers computed from it, so it must not
// change when the app's own sample (src/lib/seed/sample.ts) does. Every date is relative to `today`, so the same
// answers hold on any calendar day (the tests check three years of days).
//
// What it gives, as the tests rely on it:
//   payday in 14 days, bank $1,640, pay $2,600 a month
//   bills before payday $209, goals hold $170, debts hold $270 -> $991 safe to spend, $70.78 a day
//   lowest balance before payday $1,431 on the day the last bill lands
//   $498 spent of $1,050 in budgets, five earlier months of history
import { addDays, addMonthsClamped } from "../../src/lib/engine/dates";
import type { Bill, PlannerState, Transaction } from "../../src/lib/engine/types";

export const SAMPLE_TODAY = "2026-12-24";

const c = (dollars: number) => Math.round(dollars * 100);

export function fixtureState(today: string = SAMPLE_TODAY): PlannerState {
  const at = (n: number) => addDays(today, n);
  const bill = (id: string, name: string, dollars: number, off: number): Bill => ({
    id, name, amount: c(dollars), dueDate: at(off), recurring: true, paidOn: [],
  });
  const tx = (id: string, off: number, name: string, category: string, dollars: number): Transaction => ({
    id, date: at(off), name, category, amount: { minor: c(dollars), currency: "USD" }, homeMinor: c(dollars),
  });
  // Five earlier months so Reports has something to show. They all fall before the current pay period, so
  // they never change safe-to-spend, the budgets or the balance chart.
  const startedOn = `${addMonthsClamped(today, -5).slice(0, 7)}-01`;
  // [months back, food, fun, transport, gifts]
  const spend = [[1, 334, 91, 104, 60], [2, 318, 77, 97, 0], [3, 372, 120, 112, 85], [4, 301, 64, 90, 0], [5, 349, 99, 101, 40]];
  const past: Transaction[] = [];
  const pastBills: Bill[] = [];
  for (const [m, food, fun, transport, gifts] of spend) {
    const base = addMonthsClamped(today, -m);
    const dayOf = (d: number) => `${base.slice(0, 7)}-${String(d).padStart(2, "0")}`;
    const row = (k: string, d: number, name: string, category: string, dollars: number) => dollars > 0 ? past.push({ id: `h${m}${k}`, date: dayOf(d), name, category, amount: { minor: c(dollars), currency: "USD" }, homeMinor: c(dollars) }) : 0;
    row("a", 4, "Weekly shop", "Food", food); row("b", 12, "Pub and cinema", "Fun", fun); row("c", 16, "Petrol and parking", "Transport", transport); row("d", 21, "Gifts", "Gifts", gifts);
    pastBills.push({ id: `hb${m}`, name: "Flat rent", amount: c(850), dueDate: dayOf(1), recurring: false, paidOn: [dayOf(1)] });
    pastBills.push({ id: `hc${m}`, name: "Other bills", amount: c(230), dueDate: dayOf(3), recurring: false, paidOn: [dayOf(3)] });
  }
  // keep history strictly before the current pay period (it starts one month before the next payday)
  const periodStart = addMonthsClamped(at(14), -1);
  const before = <T extends { date?: string; dueDate?: string }>(xs: T[]) => xs.filter((x) => (x.date ?? x.dueDate ?? "") < periodStart);
  return {
    homeCurrency: "USD",
    displayCurrency: "USD",
    bank: c(1640),
    pay: { anchor: at(14), frequency: "monthly", income: c(2600) },
    lastRollover: today,
    startedOn,
    bills: [
      bill("b1", "Water", 24, 2),
      bill("b2", "Podcast app", 9, 3),
      bill("b3", "Heating", 58, 6),
      bill("b4", "Fibre", 36, 9),
      bill("b5", "Pool pass", 30, 12),
      bill("b6", "Renters cover", 52, 13),
      bill("b7", "Flat rent", 850, 19),
      ...before(pastBills),
    ],
    goals: [
      { id: "g1", name: "Camper van", target: c(1500), saved: c(600), perPayday: c(90) },
      { id: "g2", name: "Camera", target: c(800), saved: c(320), perPayday: c(50) },
      { id: "g3", name: "Cushion", target: c(500), saved: c(440), perPayday: c(30) },
    ],
    debts: [
      { id: "d1", name: "Overdraft", balance: c(950), apr: 18, perPayday: c(80) },
      { id: "d2", name: "Auto finance", balance: c(4200), apr: 5.5, perPayday: c(130) },
      { id: "d3", name: "Laptop plan", balance: c(360), apr: 0, perPayday: c(60) },
    ],
    budgets: [
      { category: "Food", limit: c(420) },
      { category: "Fun", limit: c(140) },
      { category: "Transport", limit: c(120) },
      { category: "Home", limit: c(170) },
      { category: "Gifts", limit: c(90) },
      { category: "Clothes", limit: c(110) },
    ],
    transactions: [
      tx("t1", 0, "Bulk food shop", "Food", 198),
      tx("t2", -1, "Bowling night", "Fun", 62),
      tx("t3", -2, "Metro card", "Transport", 48),
      tx("t4", -3, "Door lock", "Home", 77),
      tx("t5", -4, "Housewarming gift", "Gifts", 72),
      tx("t6", -6, "Rain boots", "Clothes", 41),
      ...before(past),
    ].sort((x, y) => y.date.localeCompare(x.date)), // newest first, as the app keeps it
  };
}
