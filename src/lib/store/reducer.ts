import { CURRENCY_CODES, convertMinor, toMinor, type Rates } from "../currency/money";
import { makeTransaction } from "../currency/rates";
import { rollover } from "../engine/planner";
import type { Bill, CurrencyCode, Debt, Goal, ISODate, Money, PlannerState, ManualRate, PaySchedule } from "../engine/types";
import { isValidImage } from "../engine/image";
import { isValidISODate } from "../engine/validate";
import { sampleState } from "../seed/sample";

export type Action =
  | { type: "replace"; state: PlannerState }
  | { type: "addTransaction"; id: string; date: ISODate; name: string; category: string; amount: Money; rates: Rates }
  | { type: "removeTransaction"; id: string }
  | { type: "importTransactions"; items: { id: string; date: ISODate; name: string; category: string; amount: Money }[]; rates: Rates; takeFromBalance: boolean }
  | { type: "removeTransactions"; ids: string[] }
  | { type: "setTransactionCategory"; id: string; category: string }
  | { type: "addBill"; bill: Omit<Bill, "paidOn">; alreadyPaid: boolean }
  | { type: "removeBill"; id: string }
  | { type: "setBillPaid"; id: string; date: ISODate; paid: boolean }
  | { type: "addGoal"; goal: Goal }
  | { type: "removeGoal"; id: string }
  | { type: "setGoalImage"; id: string; image: string | undefined }
  | { type: "contributeGoal"; id: string; amount: number }
  | { type: "nudgeGoal"; id: string; delta: number }
  | { type: "addDebt"; debt: Debt }
  | { type: "removeDebt"; id: string }
  | { type: "nudgeDebt"; id: string; delta: number }
  | { type: "payDebt"; id: string; amount: number }
  | { type: "addBudget"; category: string; limit: number }
  | { type: "removeBudget"; category: string }
  | { type: "nudgeBudget"; category: string; delta: number }
  | { type: "moveBudget"; from: string; to: string; amount: number }
  | { type: "setPay"; pay: PaySchedule }
  | { type: "setBank"; bank: number }
  | { type: "setDisplay"; currency: CurrencyCode }
  | { type: "setManualRate"; rate: ManualRate | undefined }
  | { type: "changeHome"; currency: CurrencyCode; rates: Rates }
  | { type: "rollover"; today: ISODate }
  | { type: "loadSample"; today: ISODate };

export function emptyState(today: ISODate, over: Partial<PlannerState> = {}): PlannerState {
  return {
    homeCurrency: "USD", displayCurrency: "USD", bank: 0,
    pay: { anchor: today, frequency: "monthly", income: 0 },
    transactions: [], bills: [], goals: [], debts: [],
    budgets: ["Food", "Fun", "Transport", "Home", "Gifts", "Clothes"].map((category) => ({ category, limit: 0 })),
    lastRollover: today, startedOn: today, ...over,
  };
}

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
/** Saved data holds whole numbers below this (see isPlannerState); anything beyond cannot be loaded back. */
const LIMIT = 1e14;
const validItem = (i: { id: string; date: string; name: string; category: string; amount: Money }) =>
  typeof i.id === "string" && i.id.length > 0 && typeof i.name === "string" && typeof i.category === "string" && i.category.length > 0
  && isValidISODate(i.date) && !!i.amount && Number.isSafeInteger(i.amount.minor) && i.amount.minor > 0 && i.amount.minor < LIMIT
  && (CURRENCY_CODES as string[]).includes(i.amount.currency);

export function reduce(s: PlannerState, a: Action): PlannerState {
  switch (a.type) {
    case "replace": return a.state;
    case "loadSample": return sampleState(a.today);
    case "rollover": return rollover(s, a.today);

    case "addTransaction": {
      const t = makeTransaction({ id: a.id, date: a.date, name: a.name, category: a.category, amount: a.amount }, s.homeCurrency, a.rates);
      return { ...s, transactions: [t, ...s.transactions].sort((x, y) => y.date.localeCompare(x.date)), bank: s.bank - t.homeMinor };
    }
    case "removeTransaction": {
      const t = s.transactions.find((x) => x.id === a.id);
      // a payment imported from a bank file was already inside the balance, so removing it must not hand money back
      return t ? { ...s, transactions: s.transactions.filter((x) => x.id !== a.id), bank: s.bank + (t.settled ? 0 : t.homeMinor) } : s;
    }
    case "importTransactions": {
      const have = new Set(s.transactions.map((t) => t.id));
      // defence in depth: the import screen only sends well-formed items, but one bad item must never corrupt the saved data
      const fresh = a.items.filter((i, n) => !have.has(i.id) && a.items.findIndex((j) => j.id === i.id) === n && validItem(i))
        .flatMap((i) => { try { return [{ ...makeTransaction(i, s.homeCurrency, a.rates), settled: !a.takeFromBalance }]; } catch { return []; } }) // unusable rates throw: skip the item, never crash
        .filter((t) => Number.isSafeInteger(t.homeMinor) && t.homeMinor > 0 && t.homeMinor < LIMIT);
      if (!fresh.length) return s;
      const nextBank = s.bank - (a.takeFromBalance ? sum(fresh.map((t) => t.homeMinor)) : 0);
      if (Math.abs(nextBank) >= LIMIT) return s; // a balance that large would make the saved data unreadable: refuse the whole import
      const earliest = fresh.reduce((m, t) => (t.date < m ? t.date : m), fresh[0].date);
      return {
        ...s,
        transactions: [...fresh, ...s.transactions].sort((x, y) => y.date.localeCompare(x.date)),
        bank: nextBank,
        // reports begin on the first day the data covers: older imported payments must not be left out
        startedOn: s.startedOn !== undefined && earliest < s.startedOn ? earliest : s.startedOn,
      };
    }
    case "removeTransactions": {
      const gone = new Set(a.ids);
      const hit = s.transactions.filter((t) => gone.has(t.id));
      return hit.length ? { ...s, transactions: s.transactions.filter((t) => !gone.has(t.id)), bank: s.bank + sum(hit.filter((t) => !t.settled).map((t) => t.homeMinor)) } : s;
    }
    case "setTransactionCategory":
      return { ...s, transactions: s.transactions.map((t) => (t.id === a.id ? { ...t, category: a.category } : t)) };

    case "addBill": {
      if (s.bills.some((b) => b.id === a.bill.id)) return s;
      const bill: Bill = { ...a.bill, paidOn: a.alreadyPaid ? [a.bill.dueDate] : [] };
      return { ...s, bills: [...s.bills, bill] }; // recording a bill you already paid does not touch the bank: it is already out of it
    }
    case "removeBill": return { ...s, bills: s.bills.filter((b) => b.id !== a.id) };
    case "setBillPaid": {
      const b = s.bills.find((x) => x.id === a.id);
      if (!b) return s;
      const has = b.paidOn.includes(a.date);
      if (a.paid === has) return s;
      return {
        ...s,
        bank: s.bank + (a.paid ? -b.amount : b.amount),
        bills: s.bills.map((x) => (x.id === a.id ? { ...x, paidOn: a.paid ? [...x.paidOn, a.date] : x.paidOn.filter((d) => d !== a.date) } : x)),
      };
    }

    case "addGoal": {
      if (s.goals.some((g) => g.id === a.goal.id)) return s;
      const { image, ...rest } = a.goal;
      return { ...s, goals: [...s.goals, isValidImage(image) ? { ...rest, image } : rest] };
    }
    case "setGoalImage": {
      if (a.image !== undefined && !isValidImage(a.image)) return s;
      return { ...s, goals: s.goals.map((g) => { if (g.id !== a.id) return g; const { image: _old, ...rest } = g; void _old; return a.image === undefined ? rest : { ...rest, image: a.image }; }) };
    }
    case "removeGoal": {
      const g = s.goals.find((x) => x.id === a.id);
      // whatever was saved goes back to the bank: deleting a goal must never make money vanish
      return g ? { ...s, bank: s.bank + g.saved, goals: s.goals.filter((x) => x.id !== a.id) } : s;
    }
    case "contributeGoal": {
      const g = s.goals.find((x) => x.id === a.id);
      if (!g || a.amount <= 0) return s;
      const add = Math.min(a.amount, Math.max(0, g.target - g.saved));
      return add === 0 ? s : { ...s, bank: s.bank - add, goals: s.goals.map((x) => (x.id === a.id ? { ...x, saved: x.saved + add } : x)) };
    }
    case "nudgeGoal":
      return { ...s, goals: s.goals.map((g) => (g.id === a.id ? { ...g, perPayday: Math.max(0, g.perPayday + a.delta) } : g)) };

    case "addDebt": return s.debts.some((d) => d.id === a.debt.id) ? s : { ...s, debts: [...s.debts, a.debt] };
    case "removeDebt": return { ...s, debts: s.debts.filter((d) => d.id !== a.id) };
    case "nudgeDebt": return { ...s, debts: s.debts.map((d) => (d.id === a.id ? { ...d, perPayday: Math.max(0, d.perPayday + a.delta) } : d)) };
    case "payDebt": {
      // an extra payment now: bank -> debt, never more than what is owed
      const d = s.debts.find((x) => x.id === a.id);
      if (!d || a.amount <= 0) return s;
      const pay = Math.min(a.amount, Math.max(0, d.balance));
      return pay === 0 ? s : { ...s, bank: s.bank - pay, debts: s.debts.map((x) => (x.id === a.id ? { ...x, balance: x.balance - pay } : x)) };
    }
    case "addBudget": return s.budgets.some((b) => b.category.toLowerCase() === a.category.toLowerCase()) ? s : { ...s, budgets: [...s.budgets, { category: a.category, limit: a.limit }] };
    case "removeBudget": return { ...s, budgets: s.budgets.filter((b) => b.category !== a.category) };
    case "nudgeBudget": return { ...s, budgets: s.budgets.map((b) => (b.category === a.category ? { ...b, limit: Math.max(0, b.limit + a.delta) } : b)) };
    case "moveBudget": {
      if (a.from === a.to || a.amount <= 0) return s;
      const from = s.budgets.find((b) => b.category === a.from);
      if (!from || !s.budgets.some((b) => b.category === a.to)) return s;
      const amt = Math.min(a.amount, from.limit);
      return { ...s, budgets: s.budgets.map((b) => (b.category === a.from ? { ...b, limit: b.limit - amt } : b.category === a.to ? { ...b, limit: b.limit + amt } : b)) };
    }

    case "setPay": return { ...s, pay: a.pay };
    case "setBank": return { ...s, bank: a.bank };
    case "setDisplay": return { ...s, displayCurrency: a.currency };
    case "setManualRate": return { ...s, manualRate: a.rate };

    case "changeHome": {
      if (a.currency === s.homeCurrency) return s;
      const cv = (n: number) => convertMinor(n, s.homeCurrency, a.currency, a.rates);
      return {
        ...s,
        homeCurrency: a.currency,
        displayCurrency: a.currency,
        manualRate: undefined,
        bank: cv(s.bank),
        pay: { ...s.pay, income: cv(s.pay.income) },
        // the amounts people typed are kept; only their value in the new home currency is recomputed, today
        transactions: s.transactions.map((t) => ({ ...t, homeMinor: convertMinor(t.amount.minor, t.amount.currency, a.currency, a.rates) })),
        bills: s.bills.map((b) => ({ ...b, amount: cv(b.amount) })),
        goals: s.goals.map((g) => ({ ...g, target: cv(g.target), saved: cv(g.saved), perPayday: cv(g.perPayday) })),
        debts: s.debts.map((d: Debt) => ({ ...d, balance: cv(d.balance), perPayday: cv(d.perPayday) })),
        budgets: s.budgets.map((b) => ({ ...b, limit: cv(b.limit) })),
      };
    }
  }
}

export { toMinor, sum };
