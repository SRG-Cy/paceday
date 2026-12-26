# Sample bank statements

Invented statements for trying Paceday's bank-file import. Every merchant, amount and date is made up. All files describe the **same 62 payments** (53 spending, 9 money in) written the way different banks write them, so each should import the same 53 payments and skip the 9 credits.

Open **Spending**, choose a file under "Import from a bank file", check the preview and import it. The dates fall in the second half of 2026; if your clock is earlier, Paceday will skip them as future dates.

| File | Style | Currency |
|---|---|---|
| `01-us-bank.csv` | US bank (MM/DD/YYYY, signed, running balance) | USD |
| `02-uk-bank.csv` | UK bank (DD/MM/YYYY, paid out / paid in) | EUR |
| `03-indian-bank.csv` | Indian bank (DD/MM/YY, Narration, Withdrawal / Deposit, lakh grouping) | INR |
| `04-german-bank.csv` | German bank (semicolons, DD.MM.YYYY, decimal comma, CRLF, BOM) | EUR |
| `05-credit-card.csv` | Credit card (positive purchases, negative payments, category column) | USD |
| `06-tab-separated-iso-dates-signed-amount.csv` | Tab-separated, ISO dates, signed amount | USD |
| `07-no-header-row-date-description-amount.csv` | No header row: date, description, amount | USD |
| `08-month-name-dates.csv` | Month-name dates (Dec 3, 2026), currency symbols, parentheses for money out | USD |
| `09-revolut-like.csv` | Revolut-like (date and time, completed rows only) | EUR |
| `10-paceday-s-own-export.csv` | Paceday's own export | USD |
| `11-mint-like-positive-amounts-with-type-column.csv` | Mint-like (all amounts positive, a Transaction Type column) | USD |

`expected.json` is the answer key the browser test (`npm run e2e:statements`) checks every file against. Regenerate everything with `npx tsx scripts/make-samples.ts`.
