# Paceday

A pay-period budgeting app: one number, "what can I spend today", worked out from your bank balance,
bills due before payday, goal contributions and debt payments.

## Try it

You need Node.js 20.9 or newer (developed and tested on Node 22) and git.

```
git clone https://github.com/SRG-Cy/paceday.git
cd paceday
npm install
npm run dev
```

Open http://localhost:3000 and press "Try it with sample data". Everything is saved in your browser only, unless you turn on
[sync between devices](#sync-between-devices-optional).
Exchange rates need an internet connection; offline, the app keeps working in your home currency.

## Sync between devices (optional)

Off by default. With it off, Paceday makes no network calls except exchange rates. Turn it on and you can sign in on a second device and keep
both in step. It uses a free [Supabase](https://supabase.com) project that **you** own, so there is no Paceday server and nobody else's account involved.

**How your data is protected.** Your data is locked on your device before it is sent, with a key made from your password. Supabase stores only
scrambled text, a version number and a time. It cannot read your balance, payments, bills or goals, and it never sees your password.

- Sign-in: your password goes through PBKDF2-SHA256 (600,000 rounds, a salt made from your e-mail). From that, two *different* keys are made.
  One (the "sign-in key") is sent to Supabase in place of a password. The other (the "encryption key") stays on the device, stored in a way that
  scripts on the page can use but cannot read out.
- Your data is encrypted with AES-256-GCM, a fresh random IV every time, and the e-mail address is bound into the encryption, so one person's
  copy cannot be moved into another's account. Any change to the copy, even one character, makes it fail to open.
- A row in the database can be read or changed only by its owner (row-level security, tested in `supabase/test/`).

**What it cannot do.**
- **There is no password reset.** The password is also the key to your data. If you forget it, the online copy is unreadable. Your devices keep
  their data, so sign out, make a new account, and upload from a device (or restore a backup file).
- **Choose a long password.** Anyone who got a copy of the online data could try passwords against it offline. The 600,000 rounds slow that down;
  a long password stops it. Paceday asks for at least 10 characters, but a phrase of several words is much stronger.
- **The service can hold back or replay old copies.** It cannot read or forge your data, but it can keep an old copy and hand it back under a newer
  version number, and nothing on your device can tell. If you ever suspect that, compare with a backup file. (A test in `tests/syncSecurity.test.ts`
  documents this limit.)
- The service can see that you have an account, your e-mail address, when you sync and roughly how big your data is.
- The anon key in the build is public by design. **Never put the `service_role` key in this app.**

**Set it up (about 10 minutes).**
1. Make a free project at supabase.com (Dashboard, New project). Note that free projects are paused after about a week without activity;
   using Paceday daily is normally enough to prevent that, and you can resume a paused project from the dashboard.
2. In the project, open **SQL Editor**, paste all of `supabase/schema.sql`, and run it. It is safe to run again.
3. **Authentication, Sign In / Providers, Email**: leave e-mail sign-in on. If you want to skip e-mail confirmation (simplest for one person),
   turn "Confirm email" off. If you leave it on, a new account must click the link Supabase e-mails before signing in; set
   **Authentication, URL Configuration, Site URL** to the address where you host Paceday.
4. **Project Settings, API**: copy the *Project URL* and the *anon / publishable* key.
5. Copy `.env.example` to `.env.local` and fill in the two values. Restart `npm run dev`, or rebuild (`npm run build && npm start`).
   The values are read when the app is built, so rebuild after changing them.
6. Open Settings in the app: a **Sync between devices** card appears. Create an account, then sign in on your other devices with the same e-mail and
   password. On a new device, the welcome screen also has a "Sign in to sync" link.

**Using it.** Changes go up a few seconds after you make them, and each device checks for new data every minute and when you come back to the tab.
If you edit on two devices before they have synced, Paceday asks which copy to keep rather than choosing for you; you can download a backup first.
Rolling over to a new day is not counted as an edit, so two devices opened on the same morning do not conflict. Only one open tab per device does the syncing.
Settings has Sync now, Sign out (your data stays on the device), Change password (signs other devices out, and they ask for the new password) and
Delete online account (removes the online copy and login; devices keep their data).

**Putting the app itself online** so you can reach it from a phone: build with `npm run build` and run `npm start` on any Node host, with the two
`NEXT_PUBLIC_SUPABASE_*` values set in that host's environment at build time. I have not tried a specific host. The app only works over
HTTPS (or `localhost`), which sync needs for its encryption.

**Tests.** `tests/sync.test.ts` and `tests/syncSecurity.test.ts` run two simulated devices against an in-memory stand-in for Supabase
(`tests/fixtures/fakeSupabase.ts`), including hostile and garbage replies. `supabase/test/` runs `schema.sql` on a real PostgreSQL and checks who can
see and change what. `e2e/sync.js` drives two real browsers against that stand-in over HTTP: start `npx tsx scripts/fake-supabase-server.ts 54399`,
build with `NEXT_PUBLIC_SUPABASE_URL=http://localhost:54399` and any 30-character key, start the app on port 3111, then `node e2e/sync.js`.
**Not tested:** a real Supabase project (this was built without access to one; the sign-in and database calls follow Supabase's documented
GoTrue and PostgREST interfaces, but the first real use may find a difference), Safari, Firefox and real phones, and any host for the app.

## AI helpers (optional)

Off by default, and **inert unless you build it in**. A normal build shows no AI buttons, never contacts an AI service, and its security policy does not mention one
(the AI code is in the bundle, but nothing turns it on without the build flag, and the browser would block the call anyway). Build with `NEXT_PUBLIC_AI=1` and the helpers appear in Settings. Each person then adds **their own** Anthropic key; Paceday has no server,
no shared key and no account.

**What the helpers do.** Four things, each with its own switch in Settings:
- **Suggest a budget.** In quick-add, when "coffee 4.50" matches no budget, an *Ask AI which budget* button offers a suggestion. In an import, *Ask AI to place N
  unmatched payments* handles the rows the built-in rules could not place. Suggestions are marked (AI) and applied to the preview only.
- **Answer a question about your money** (Reports): "Can I afford a 60 dinner on Friday?", answered from a short summary of your figures.
- **Write a short note about your week** (Reports).
- **Read an unusual bank file.** When the date, description or amount column could not be found, *Ask AI to read the columns* proposes which is which. You press
  *Use this* or *Ignore*.

**You always see what is sent, and nothing happens without a click.** Every AI button first opens a *Check before sending* panel with the exact instructions
and data, the address they go to and the model. Only *Send to Anthropic* sends. The request that goes out is the same two strings, byte for byte (a test
checks it). Answers are shown as plain text, labelled as AI and as possibly wrong; a suggested budget or set of columns is only ever applied when you click.

**What is sent, and what never is.**
- Budget suggestions: the description text of the unmatched payments (long numbers and e-mail addresses blanked) and the names of your budgets. No amounts, no dates.
- Questions and the weekly note: a summary built from the same numbers the app shows (balance, safe to spend, bills, goals, debts, budgets), with names in quotes.
  **Payment descriptions are left out unless you tick "Include payment descriptions"**, and then they appear in the preview.
- Column help: the column titles and up to six sample rows, with long numbers and e-mail addresses blanked.
- Never: goal pictures, internal ids, your exchange-rate details, your backup, or the key itself (it goes only in the request header).

**The key.** Kept in this tab only by default (gone when the tab closes). Tick *Remember the key on this device* to keep it in the browser's storage. It is never in
a backup, an export, or what sync uploads, and Settings shows only its last four characters. *Forget key* removes it everywhere. A key kept in a browser can be read
by anything that can run code in that browser, so **use a key made for Paceday, with a low monthly spend limit, in the Anthropic console**, and delete it
there if you stop using Paceday. The header `anthropic-dangerous-direct-browser-access` is what makes the API accept a call straight from a browser; it is the reason
the key must be your own.

**Cost and limits.** Each request is small (cents at most). Paceday waits at least a second between calls, cancels a request after 45 seconds, refuses a reply
over 40,000 characters, and allows at most about 30,000 characters out. Models: Haiku 5.5 (default, cheapest) and Sonnet 5.6, or type another model name.

**How the model's words are treated.** Never trusted. Text from bank files and names is placed inside JSON strings, so it cannot pass as instructions; every
instruction tells the model the data is not instructions. A reply is parsed strictly: a suggested budget must be one of yours, a column number must be a whole
number inside the file and used once, anything else is dropped. Answers lose hidden and text-direction characters and are capped at 1,500. Nothing the model
returns is run, opened as a link, or saved without your click.

**Building it.** `NEXT_PUBLIC_AI=1 npm run build`. For a different address (your own proxy, or a test stand-in) also set `NEXT_PUBLIC_AI_BASE_URL`
(https, or http on localhost, no path). The security policy then allows exactly that one extra host.

**Tests.** `tests/ai.test.ts` and `tests/aiSecurity.test.ts` cover the request, key handling, prompts, parsers and a hostile-text corpus against an in-memory stand-in
(`tests/fixtures/fakeAnthropic.ts`). `e2e/ai.js` drives a real browser over HTTP against a local stand-in: start `npx tsx scripts/fake-anthropic-server.ts 54398`, build with
`NEXT_PUBLIC_AI=1 NEXT_PUBLIC_AI_BASE_URL=http://localhost:54398`, start the app on port 3111, then `node e2e/ai.js`. The stand-in checks the same cross-origin
rules a browser enforces. **Not tested:** the real Anthropic API (this was built without access to it, so request and reply shapes follow its documentation, and the model
names come from its documentation, not a live check), answer quality, real costs, Safari, Firefox, real phones and screen readers.

## Use it inside Claude (single-file web app)

`npm run build:artifact` writes one self-contained page, `artifact/dist/index.html`, that runs inside Claude's artifact viewer, so it can be opened from a claude.ai link with nothing to host. It is the same app with these differences:

- **Pages are chosen by the URL hash** (`#bills`, `#reports`, ...), because the viewer passes only a plain `#name` on to the address.
- **Your data is saved to Claude's `db`**, in your own private area (`data/users/<your id>/`), so it follows you between devices. It is split into 60,000-character chunks, because one document holds at most 256 KiB; a new save writes new chunks first and the small "meta" document last, so a reader never sees half of each. Reading waits for a confirmed answer, and if none comes the app shows a retry screen instead of starting empty, so it can never overwrite real data with nothing. If `db` is not available the page falls back to the browser's own storage (with a note at the top), and then to memory only (with a note).
- **Exchange rates** start from a saved copy (`artifact/rates-snapshot.json`, refreshed with `npx tsx artifact/refresh-rates.ts`) and are labelled "offline, last known", because the viewer blocks requests to other sites. Type your own rate in Settings for something newer.
- **Downloads** go through Claude's download prompt; if that is not available a copy-it box appears.
- **Left out:** the install prompt, offline mode, notification reminders, online sync and the AI helpers (all of them need things the viewer does not allow).

`node artifact/e2e.js` runs 59 browser checks of this build against a stand-in for Claude's services.

## Open source release checklist

Done:

- The app's sample data (`src/lib/seed/sample.ts`) is original: invented names and figures.
- The user-facing wording was rewritten in plain, original phrasing, and the product has its own name.
- Browser storage keys, the backup filename and the CSV header use the Paceday name.
- The project has its own repository.
- The unit-test fixture (`tests/fixtures/plannerFixture.ts`) is original, invented data too. It is frozen on purpose: the tests assert exact numbers computed from it, so it does not change when the app's own sample does.
- The browser checks assert the new sample's numbers ($880 to spend, $80 a day, payday in 11 days).

Still to do before publishing:

1. **Name check.** "Paceday" is free on npm, PyPI, crates.io and RubyGems, and no competing budgeting or payments
   product was found (the one existing app with that name is a charity fundraising app). Domains and trademark
   registries have not been checked: search "PaceDay" on the USPTO, EUIPO and WIPO databases and check the domains
   before you rely on the name.
2. **Real devices.** Everything was tested in Chromium. Try it on a phone, in Safari and in Firefox, and with a
   screen reader.

## Status: Phase 3 complete (installable, offline, reminders, goal pictures, CSV import, optional sync)

Working: Overview (safe to spend, daily allowance, quick-add, coming up, balance chart, budgets, goals, latest),
Spending (search, filter by budget, recategorise, remove), Bills (add, repeat monthly, mark paid, overdue),
Budgets (limits, +/-, move money, add/delete), Goals (contribute, per-payday, add/delete), Settings, and a
first-run setup or sample data. Amounts can be shown in USD, EUR or INR with daily exchange rates, and you can
type your own rate. Data is saved in the browser (localStorage). Payday is processed automatically: income arrives,
goals and debts are paid from the bank.

Phase 2 added: Debts (payoff dates, interest, which to pay first, a "what if I paid more?" slider, pay now), Reports (6-month
chart, share of pay kept, month by month with a breakdown, own and owe), a "what if I saved more?" slider on Goals, and
restore from a JSON backup. The sample data now has five months of history so Reports has something to show.

Phase 3a added: the app installs on a phone or computer and opens with no connection, and bill reminders. Everything the
app needs (every page, script, style and font) is saved on first visit by a service worker (`public/sw.js`), so it works
offline; a payment added offline is saved like any other. Bills that are overdue, due today or due within a few days
(your choice, 0 to 14) show at the top of the Overview, and Paceday can show a system notification once per bill,
again only if it becomes more urgent. Settings has the reminder options and an install button.

Later added: goal pictures and CSV import. A goal can have a picture (Goals page: add one in the form, or Change and
Remove picture on an existing goal). The picture is shrunk in the browser to a small JPEG (at most 320 px on the long
side, about 70,000 characters) and kept inside the saved data, so it travels with a backup. Only JPG, PNG and WebP
and other ordinary pictures are accepted; SVG is refused because it can carry scripts. Spending has "Import from a
bank file (CSV)": choose a file, check how the columns were read, see a preview with what will be skipped and why, then
import. It reads commas, semicolons, tabs and pipes; a byte-order mark; day-first and month-first dates (it asks when
the file does not settle it); decimal points or commas; separate debit and credit columns or one signed amount; an
optional budget and currency column; amounts written with DR or CR after the number (DR is money out, CR is money in), a trailing minus, brackets, the
Unicode minus and Swiss apostrophes (1'234.50); a few title lines above the column names (account number, statement period, balance), which are left out and
reported on screen; and the app's own export. Money coming in, future dates and payments already in the
app (same day, name, amount and currency) are skipped. Imported payments are treated as already inside your account
balance, so the balance does not move (tick the box to take them from it instead). Every import can be undone.
Limits: 2 MB and 5,000 rows per file.

Sync across devices is built (optional, see [Sync between devices](#sync-between-devices-optional)), and so are the optional [AI helpers](#ai-helpers-optional). Not built: notifications while the app is
closed (a phone cannot wake a closed web app without a push server).

## The look

"Floating layers": raised cards, sunken fields and a stack of three cards (bank, held back, safe to spend) as the
Overview hero. It comes in a dark and a light theme; the first visit follows the system setting and the toggle in the
header remembers the choice (`paceday_theme` in localStorage).

All of it lives in `src/app/globals.css`: the colours and shadows are CSS variables per theme, and the Tailwind `zinc`
greys are re-tinted there, so changing the look means editing that one file (plus `Nav.tsx` and the hero in
`src/app/page.tsx` for structure). Chart colours follow the theme through the `.chart` rules there.

## Rules worth knowing

- All engine math is integer minor units (cents/paise) of the home currency.
- A transaction keeps the amount and currency as typed. Its home-currency value is locked at entry
  time and is never recomputed when rates change.
- A payday that is today counts as already received. A bill dated on payday is paid from the new pay.
- Rates come from Frankfurter, falling back to open.er-api.com. Google Finance has no public API.
  The providers are written from their public docs and have not been called live yet.

## Phones

Paceday is built for phones first. `e2e/phone.js` runs every page on six emulated screens (iPhone SE, a 360 px Android, iPhone 14, Pixel 7, an iPhone in landscape and a
768 px tablet) with real touch events and each phone's pixel density, in Chromium. For every page it checks: nothing wider than the screen, no text cut off, the last line of
content clear of the floating bottom bar, every button, link and text box at least 44 px (a size a thumb can hit; the WCAG minimum is 24 px), and text boxes at 16 px or larger.
Below 16 px, iPhone Safari zooms into the page when you tap a field. It also taps through quick-add, the "More" menu, a slider, Mark paid and the theme button, and
checks the page allows pinch-zoom. Start the app with `npm run build && npm start`, then `BASE=http://localhost:3000 node e2e/phone.js`
(add `SHOTS=/some/folder` to save a screenshot of every page).

The rules live at the end of `src/app/globals.css` and apply only to touch screens (`pointer: coarse`) and narrow windows, so desktop keeps the compact sizes.
**This is emulation, not a real phone.** It does not cover Safari or Firefox themselves, the install prompt, notifications, the native file and photo picker (including
iPhone HEIC photos), the on-screen keyboard covering a field, or a screen reader. Try those on a real device before you rely on them.

## How it is tested

- `npm test`: unit and property tests (engine, currency, input parsing, reducer, storage). Example-based, plus property-based (fast-check) tests that throw hundreds of random
  schedules, amounts and rates at the engine and check rules that must always hold.
- `npm run oracle`: cross-checks 4,000 random payday / pay-period / recurring-bill cases against Python's
  `dateutil` (needs `python3` with `python-dateutil`).
- `npm run e2e` (after `npm run build && npm start`): drives the real app in Chromium with mocked exchange rates
  (`LIVE=1` calls the real providers). `npm run a11y`: axe-core audit of every page, phone and desktop, light and dark.
  `npm run e2e:extras`: goal pictures and CSV import (real PNG files, 5,000-row files, hostile text, both themes).
  `npm run e2e:deep`: hostile text, two tabs, 2,000 payments, a 320 px screen, 200% text, full storage, double clicks. `npm run e2e:tz`: "today" across 13 time zone and daylight-saving cases, checked against the time-zone database. `npm run e2e:pwa` (after `npm run build`; it starts and stops its own server): the manifest and icons, the service worker, a real offline run with the server stopped, reminders, notifications and the install button. `npm run e2e:look`: the theme toggle, the phone "More" menu, the hero stack, and that the floating nav never hides the end of a page. All need Playwright.
- `npm run e2e:statements`: imports every file in `samples/statements/` (the same 62 invented payments written in 11 bank styles: US, UK,
  Indian lakh grouping, German semicolons and decimal commas, credit card, tab-separated, no header row, month-name dates with
  parentheses, Revolut-like, Paceday's own export, Mint-like) through the real screen and checks each saved payment (date, name,
  amount, currency), the total, the untouched balance, Undo and re-importing the same file against an answer key.
  Regenerate the files with `npx tsx scripts/make-samples.ts`. `npm run e2e:realworld`: title lines, DR/CR amounts, Swiss apostrophes and a semicolon file with a
  title line on top, through the real screen. `npm run e2e:journey`: a first-time user from a blank start, with every
  figure checked against arithmetic done by hand.
- `npm run e2e:security`: attacks on the running app. Security headers on every kind of page, files and paths the server must not give out,
  the policy really blocking fetch, beacon, WebSocket, XHR, image, script, frame, stylesheet, form and `<base>` to another site,
  clickjacking, 13 kinds of script and markup payloads planted in every name field, in saved data, in backups and in bank files, tampered
  or hostile saved data and exchange rates, junk files, data leaving the browser (every request is logged and searched for what the
  tester typed), what the offline cache holds, and service-worker registration from another site. `tests/security.test.ts` adds the same
  at engine level: slow-pattern (ReDoS) inputs on every parser, `__proto__` keys, deep JSON, hostile numbers, spreadsheet formula
  injection both ways, and image data URLs.
- `npm run mutate`: breaks the code in deliberate ways (every one is listed in scripts/mutate.py), one at a time; every one must make the tests fail.
  Run it on a green suite only.
- `npm run coverage`, `npm run live-rates` (calls the real rate providers; needs internet).

## Behaviour worth knowing

- An unpaid bill whose date has passed in the current pay period counts against safe-to-spend and shows as overdue.
  Recording a bill with a past date defaults to "already paid" so it does not.
- Amounts you type in a form are read in the currency currently shown. Payments keep the currency you typed.
- Switching your home currency converts everything once at today's rate; payments keep what you typed.
- Deleting a goal returns what was saved in it to the bank.
- Two tabs stay in step: a change in one shows in the other.
- Double-clicking a destructive or "Mark paid" button acts once, because the next row slides under the pointer after the first click.
- CSV export prefixes text that starts with = + - @ so a spreadsheet cannot run it as a formula. Import removes that guard again, so your own export reads back unchanged.
- A payment imported from a file is marked "settled": it is already in the balance, so removing it later does not give money back to the balance. Payments typed in are the opposite: removing one refunds the balance.
- Importing extends where Reports begin to the earliest imported day. Past months then use your current pay amount, like any other past month.
- A file where spending and income balance out exactly in number (one of each) is read with spending as negative, the usual bank way. The "In the Amount column, spending is" choice in the preview fixes it if that is wrong.

## Security

Out of the box Paceday has no server, no account and no network calls except two exchange-rate lookups, so the aim is that nothing you type can leave your
browser and nothing in a file you import can run. If you turn on [sync](#sync-between-devices-optional), one more host (your own Supabase project) is added to
the policy at build time, and only encrypted data goes there. If you build with the [AI helpers](#ai-helpers-optional), one more host (the AI service) is added the same way, and only what the
*Check before sending* panel showed goes there, after you click.

- **Content-Security-Policy** (`next.config.ts`): scripts, styles, images and fonts only from the app itself; the only outside hosts allowed are
  `api.frankfurter.dev` and `open.er-api.com`; no frames, no plugins, no other `<base>`, no form posts elsewhere, and the app cannot be shown inside
  another page. Also: `X-Content-Type-Options`, `Referrer-Policy: no-referrer`, a locked-down `Permissions-Policy`, and no `X-Powered-By`.
  The policy allows inline scripts, because Next.js's start-up code needs them, so it limits where data can go rather than stopping every injected
  script. Everything typed or imported is shown as plain text (no `dangerouslySetInnerHTML` except the fixed theme script).
- **Bank files** are read as text (UTF-8, UTF-16 or Windows-1252). Binary files are refused. Names lose control characters, zero-width
  characters and text-direction overrides. The reducer re-checks every imported item and refuses one that could make the saved data unreadable.
  Spreadsheet formula characters are guarded on export and unguarded on import.
- **Backups and saved data** go through one strict shape check; anything wrong loads as "no data" and never throws.
- **Pictures** must be `data:image/(jpeg|png|webp);base64,...` under 70,000 characters; SVG is refused. A 46,000 x 46,000 pixel image (8.5 GB
  decoded, 8 MB on disk) is refused by the browser with a clear message and no crash.
- `npm audit` reports 0 vulnerabilities; every dependency in the lockfile has an integrity hash and comes from the npm registry.

To report a problem, open an issue. Do not post real bank data in an issue: the samples in `samples/statements/` are invented.

Not covered: a full audit by a third party; Safari, Firefox and real phones; a determined attacker who can already run code on your device
(they can read the browser's storage, as with any web app); `npm audit signatures` could not run in the build environment.

## Known gaps

- `debtPayoff` assumes 12 periods a year unless the caller passes `periodsPerYear(frequency)` (the rollover and the Debts page do). A payoff longer than 1,200 paydays is reported as "never".
- Reports count pay from when tracking began using your *current* pay amount, so a pay rise is not reflected in past months. A month in progress always looks better than it will end up.
- No plausibility check on fetched rates (a provider returning INR 8500 per USD would be accepted).
- No weekend/holiday shift for paydays. A bill is dated on one day of the month; there is no "last day" rule beyond clamping.
- CSV import has no per-column decimal-mark choice: both 1,234.56 and 1.234,56 are understood from their shape, but a lone "1,234" is read as 1234, not 1.234. It cannot read Excel (.xlsx) files, and it finds the column names only if they sit just above the first payment (title lines above them are skipped, but a note or blank section between the column names and the payments is not); rows marked pending, reversed or declined are skipped, amounts in a currency Paceday does not have (pounds, yen, Swiss francs) are skipped as "unknown currency", and a Type column (debit / credit) is used when amounts are all positive; export as CSV first.
- Goal pictures live in the browser's storage with everything else, so many large pictures can fill it. The app warns when saving fails. A browser allows about 5 MB.
  A simulation of daily use (`tests/longGap.test.ts` covers the payday catch-up; the size figures below came from a one-off run) gave about 130 KB a year at 5 payments a day, so
  ten years of normal use is under half the limit, but 15 payments a day passes it after about seven years. There is no archiving of old years yet; download a backup
  from Settings and remove old payments before then.
- Without sync, data lives only in one browser: download a JSON copy from Settings, and restore it there. With sync, see the limits listed under [Sync](#sync-between-devices-optional). The number of password rounds is fixed at 600,000 for every account; raising it later needs a versioned migration.
- Reminders only show while the app is open or in the background; nothing can notify you with the app fully closed until there is a push server. (A push server is not part of sync.)
- The service worker is registered only in a production build (`npm run build && npm start`). In `npm run dev` the app is not installable and not available offline, on purpose, so edits are never hidden behind a stale copy.
- Installing and notifications cannot be fully driven in automated tests: headless Chromium reports notifications as denied and never offers the install prompt. The tests stand in for those two browser services and check what the app asks of them.

## Commands

```
npm run dev        # http://localhost:3000
npm test           # engine + currency tests
npm run typecheck
npm run lint
npm run build
```
