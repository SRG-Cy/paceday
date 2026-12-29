// The plain-text facts that questions and the weekly note are built from. Everything sent to the model is visible on the preview screen first.
// Left out on purpose: goal pictures, ids, the exchange-rate details, and (unless the person turns it on) the descriptions of payments.
import { toMajor } from "../currency/money";
import { addDays, nextPayday, periodStart } from "../engine/dates";
import { billsBetween, budgetUsage, goalReadyDate, overview } from "../engine/planner";
import type { ISODate, PlannerState } from "../engine/types";
import { oneLine } from "./text";

const money = (minor: number, s: PlannerState) => toMajor(minor, s.homeCurrency).toFixed(2);
/** Names are quoted so a name that reads like an instruction is still just a name. */
const nm = (x: string) => JSON.stringify(oneLine(x, 40));
const STATUS = { on_track: "on track", tight: "spending a bit fast", over: "over" } as const;

export interface SummaryOptions { payments: boolean }

function core(s: PlannerState, today: ISODate): string[] {
  const o = overview(s, today);
  return [
    `Today: ${today}. Amounts are in ${s.homeCurrency}, written with two decimals.`,
    `Next payday: ${o.payday} (${o.daysLeft} ${o.daysLeft === 1 ? "day" : "days"} away). Pay each payday: ${money(s.pay.income, s)} (${s.pay.frequency}).`,
    `In the bank: ${money(o.bank, s)}.`,
    `Unpaid bills due before payday: ${money(o.billsDue, s)} (of which already overdue: ${money(o.overdue, s)}). Held back for goals: ${money(o.goalsHold, s)}. Held back for debt payments: ${money(o.debtsHold, s)}.`,
    `Safe to spend until payday: ${money(o.safeToSpend, s)}, which is ${money(o.perDay, s)} a day. Status: ${STATUS[o.status]}.`,
  ];
}

function budgetsLine(s: PlannerState, today: ISODate): string {
  const u = budgetUsage(s, periodStart(s.pay, today), today);
  const list = u.categories.slice(0, 30).map((c) => `${nm(c.category)} ${money(c.spent, s)} of ${money(c.limit, s)}`);
  return `Budgets this pay period (spent of limit): ${list.length ? list.join("; ") : "none set"}.`;
}
function billsLine(s: PlannerState, today: ISODate, from: ISODate, to: ISODate, label: string): string {
  const occ = billsBetween(s.bills, from, to).sort((a, b) => a.date.localeCompare(b.date)).slice(0, 20);
  void today;
  return `${label}: ${occ.length ? occ.map((b) => `${nm(b.bill.name)} ${money(b.bill.amount, s)} due ${b.date} (${b.paid ? "paid" : "unpaid"})`).join("; ") : "none"}.`;
}

/** Facts for answering a question. */
export function financeSummary(s: PlannerState, today: ISODate, opts: SummaryOptions): string {
  const payday = nextPayday(s.pay, today);
  const lines = [...core(s, today), budgetsLine(s, today), billsLine(s, today, periodStart(s.pay, today), addDays(payday, -1), "Bills before the next payday")];
  const goals = s.goals.slice(0, 20).map((g) => {
    const ready = goalReadyDate(g, s, today);
    return `${nm(g.name)} saved ${money(g.saved, s)} of ${money(g.target, s)}, ${money(g.perPayday, s)} each payday, ${ready ? `ready about ${ready}` : "no date yet"}`;
  });
  lines.push(`Goals: ${goals.length ? goals.join("; ") : "none"}.`);
  const debts = s.debts.slice(0, 20).map((d) => `${nm(d.name)} owes ${money(d.balance, s)} at ${d.apr}% a year, paying ${money(d.perPayday, s)} each payday`);
  lines.push(`Debts: ${debts.length ? debts.join("; ") : "none"}.`);
  if (opts.payments) {
    const latest = [...s.transactions].sort((a, b) => b.date.localeCompare(a.date)).slice(0, 15).map((t) => `${t.date} ${nm(t.name)} ${money(t.homeMinor, s)} (${nm(t.category)})`);
    lines.push(`Latest payments: ${latest.length ? latest.join("; ") : "none"}.`);
  }
  return lines.join("\n");
}

/** Facts for the weekly note: the last seven days, including today. */
export function weekSummary(s: PlannerState, today: ISODate, opts: SummaryOptions): string {
  const from = addDays(today, -6);
  const week = s.transactions.filter((t) => t.date >= from && t.date <= today);
  const total = week.reduce((n, t) => n + t.homeMinor, 0);
  const by = new Map<string, { n: number; sum: number }>();
  for (const t of week) { const e = by.get(t.category) ?? { n: 0, sum: 0 }; e.n++; e.sum += t.homeMinor; by.set(t.category, e); }
  const byLine = [...by.entries()].sort((a, b) => b[1].sum - a[1].sum).slice(0, 12).map(([c, e]) => `${nm(c)} ${money(e.sum, s)} (${e.n} ${e.n === 1 ? "payment" : "payments"})`);
  const biggest = [...week].sort((a, b) => b.homeMinor - a.homeMinor).slice(0, 3).map((t) => `${opts.payments ? `${nm(t.name)} ` : ""}${money(t.homeMinor, s)} on ${t.date} (${nm(t.category)})`);
  return [
    ...core(s, today),
    `Last 7 days (${from} to ${today}): spent ${money(total, s)} in ${week.length} ${week.length === 1 ? "payment" : "payments"}.`,
    `By budget in the last 7 days: ${byLine.length ? byLine.join("; ") : "nothing spent"}.`,
    `Biggest payments in the last 7 days: ${biggest.length ? biggest.join("; ") : "none"}.`,
    budgetsLine(s, today),
    billsLine(s, today, today, addDays(today, 6), "Bills due in the next 7 days"),
  ].join("\n");
}
