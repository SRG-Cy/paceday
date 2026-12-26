// Dummy bank statements in the styles real banks and apps use. All names, amounts and dates are invented.
// The same hidden "truth" (what was really spent) is written out in every style, so a test can check the importer
// recovers exactly that, and nothing else.
import { addDays } from "../../src/lib/engine/dates";
import type { CurrencyCode, ISODate } from "../../src/lib/engine/types";

export interface Truth { date: ISODate; name: string; minor: number; spending: boolean }

export const MERCHANTS = [
  "AMAZON.COM*2K4RT AMZN.COM/BILL WA", "STARBUCKS #1234 SEATTLE WA", "UBER   *TRIP HELP.UBER.COM", "SHELL OIL 57444", "WHOLEFDS MKT #10234",
  "NETFLIX.COM", "SPOTIFY P1A2B3", "CVS/PHARMACY #08765", "JOE'S \"BEST\" PIZZA, BROOKLYN", "Café Münch – Zürich", "TRADER JOE'S #552", "DELTA AIR 0062345678",
  "IKEA PARKING & TOLL", "PAYPAL *GIFTSHOP", "ZARA HOME 0412", "CINEMA CITY (2 TICKETS)", "Bäckerei Schmidt", "ELECTRIC CO AUTOPAY", "GYM MEMBERSHIP =FIT", "@HOME STORE",
  "-- refund test shop --", "METRO CARD RELOAD", "LOCAL BOOKSHOP", "Chai Point ₹ stall", "A very long merchant description that goes on and on to test cut-off behaviour in the list view of payments",
];
const INCOME = ["PAYROLL ACME CORP", "TRANSFER FROM SAVINGS", "REFUND AMAZON.COM", "INTEREST PAID", "VENMO CASHOUT"];

let seed = 1;
const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; };
const int = (a: number, b: number) => a + Math.floor(rnd() * (b - a + 1));

export function makeTruth(n: number, today: ISODate, s = 42): Truth[] {
  seed = s;
  const out: Truth[] = [];
  for (let i = 0; i < n; i++) {
    const spending = rnd() > 0.12;
    const date = addDays(today, -int(1, 120));
    const name = spending ? MERCHANTS[int(0, MERCHANTS.length - 1)] : INCOME[int(0, INCOME.length - 1)];
    const minor = spending ? (rnd() < 0.5 ? int(99, 4999) : int(5000, 250000)) : int(10000, 600000);
    out.push({ date, name, minor, spending });
    if (spending && rnd() < 0.05) out.push({ date, name, minor, spending }); // two identical purchases on one day, e.g. two coffees
  }
  return out.sort((a, b) => b.date.localeCompare(a.date));
}

const parts = (d: ISODate) => ({ y: d.slice(0, 4), m: d.slice(5, 7), d: d.slice(8, 10) });
const q = (v: string) => (/[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
const qa = (v: string) => `"${v.replace(/"/g, '""')}"`;
const plain = (minor: number) => (minor / 100).toFixed(2);
const us = (minor: number) => { const [i, f] = plain(minor).split("."); return i.replace(/\B(?=(\d{3})+(?!\d))/g, ",") + "." + f; };
const de = (minor: number) => { const [i, f] = plain(minor).split("."); return i.replace(/\B(?=(\d{3})+(?!\d))/g, ".") + "," + f; };
const indian = (minor: number) => { const [i, f] = plain(minor).split("."); const last3 = i.slice(-3), rest = i.slice(0, -3); return (rest ? rest.replace(/\B(?=(\d{2})+(?!\d))/g, ",") + "," : "") + last3 + "." + f; };

export interface Style { id: string; currency: CurrencyCode; render: (t: Truth[]) => string }

const runningBalance = (t: Truth[]) => { let b = 500000; return t.map((x) => (b += x.spending ? -x.minor : x.minor)); };

export const STYLES: Style[] = [
  { id: "US bank (MM/DD/YYYY, signed, running balance)", currency: "USD", render: (t) => {
    const bal = runningBalance(t);
    return "Date,Description,Amount,Running Bal.\n" + t.map((x, i) => { const { y, m, d } = parts(x.date); return `${m}/${d}/${y},${q(x.name)},${qa((x.spending ? "-" : "") + us(x.minor))},${qa(us(bal[i]))}`; }).join("\n") + "\n";
  } },
  { id: "UK bank (DD/MM/YYYY, paid out / paid in)", currency: "EUR", render: (t) => {
    const bal = runningBalance(t);
    return "Date,Type,Description,Paid out,Paid in,Balance\n" + t.map((x, i) => { const { y, m, d } = parts(x.date); return `${d}/${m}/${y},${x.spending ? "DEB" : "CR"},${q(x.name)},${x.spending ? plain(x.minor) : ""},${x.spending ? "" : plain(x.minor)},${plain(bal[i])}`; }).join("\r\n") + "\r\n";
  } },
  { id: "Indian bank (DD/MM/YY, Narration, Withdrawal / Deposit, lakh grouping)", currency: "INR", render: (t) => {
    const bal = runningBalance(t);
    return "Date,Narration,Chq./Ref.No.,Value Dt,Withdrawal Amt.,Deposit Amt.,Closing Balance\n" + t.map((x, i) => { const { y, m, d } = parts(x.date); const dt = `${d}/${m}/${y.slice(2)}`; return `${dt},${q(x.name)},0000${i},${dt},${x.spending ? qa(indian(x.minor)) : ""},${x.spending ? "" : qa(indian(x.minor))},${qa(indian(bal[i]))}`; }).join("\n") + "\n";
  } },
  { id: "German bank (semicolons, DD.MM.YYYY, decimal comma, CRLF, BOM)", currency: "EUR", render: (t) =>
    "\uFEFFBuchungsdatum;Wertstellung;Verwendungszweck;Betrag (EUR)\r\n" + t.map((x) => { const { y, m, d } = parts(x.date); return `${d}.${m}.${y};${d}.${m}.${y};${/[;"\n]/.test(x.name) ? `"${x.name.replace(/"/g, '""')}"` : x.name};${(x.spending ? "-" : "") + de(x.minor)}`; }).join("\r\n") + "\r\n" },
  { id: "Credit card (positive purchases, negative payments, category column)", currency: "USD", render: (t) =>
    "Date,Merchant,Category,Amount\n" + t.map((x) => `${x.date},${q(x.name)},${x.spending ? "Shopping" : "Payment"},${x.spending ? plain(x.minor) : "-" + plain(x.minor)}`).join("\n") + "\n" },
  { id: "Tab-separated, ISO dates, signed amount", currency: "USD", render: (t) =>
    "Date\tDescription\tAmount\n" + t.map((x) => `${x.date}\t${x.name.replace(/\t/g, " ")}\t${x.spending ? "-" : ""}${plain(x.minor)}`).join("\n") + "\n" },
  { id: "No header row: date, description, amount", currency: "USD", render: (t) =>
    t.map((x) => `${x.date},${q(x.name)},${x.spending ? "-" : ""}${plain(x.minor)}`).join("\n") + "\n" },
  { id: "Month-name dates (Dec 3, 2026), currency symbols, parentheses for money out", currency: "USD", render: (t) =>
    "Date,Details,Amount\n" + t.map((x) => { const { y, m, d } = parts(x.date); const mon = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][Number(m) - 1]; return `"${mon} ${Number(d)}, ${y}",${q(x.name)},${qa(x.spending ? `($${us(x.minor)})` : `$${us(x.minor)}`)}`; }).join("\n") + "\n" },
  { id: "Revolut-like (date and time, completed rows only)", currency: "EUR", render: (t) =>
    "Type,Product,Started Date,Completed Date,Description,Amount,Fee,Currency,State,Balance\n" + t.map((x) => `${x.spending ? "CARD_PAYMENT" : "TOPUP"},Current,${x.date} 09:15:02,${x.date} 09:15:44,${q(x.name)},${x.spending ? "-" : ""}${plain(x.minor)},0.00,EUR,COMPLETED,100.00`).join("\n") + "\n" },
  { id: "Paceday's own export", currency: "USD", render: (t) =>
    "\uFEFF" + ["Date", "Description", "Budget", "Amount", "Currency"].map(qa).join(",") + "\n" + t.filter((x) => x.spending).map((x) => [qa(x.date), qa(/^[=+\-@\t\r]/.test(x.name) ? "'" + x.name : x.name), qa("Food"), plain(x.minor), qa("USD")].join(",")).join("\n") + "\n" },
];

/** Mint-style: positive amounts with a separate Transaction Type column. */
export function mintLike(t: Truth[]): string {
  return '"Date","Description","Original Description","Amount","Transaction Type","Category","Account Name","Labels","Notes"\n' +
    t.map((x) => { const { y, m, d } = parts(x.date); return [`${m}/${d}/${y}`, x.name, x.name.toUpperCase(), plain(x.minor), x.spending ? "debit" : "credit", "Shopping", "CHECKING", "", ""].map(qa).join(","); }).join("\n") + "\n";
}
