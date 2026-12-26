// Writes invented bank statements in ten styles to samples/statements, plus the answer key the browser test checks them against.
// Everything here is made up: no real merchant data, accounts or people. Run: npx tsx scripts/make-samples.ts
import { mkdirSync, writeFileSync } from "node:fs";
import { makeTruth, mintLike, STYLES } from "../tests/fixtures/statementGen";

const OUT = "samples/statements";
mkdirSync(OUT, { recursive: true });
const truth = makeTruth(60, "2026-12-24", 2026);
const slug = (s: string) => s.toLowerCase().replace(/\(.*$/, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40);
const key: Record<string, unknown> = {};
const list: string[] = [];
const spent = truth.filter((t) => t.spending).map((t) => ({ date: t.date, name: t.name, minor: t.minor }));
STYLES.forEach((st, i) => {
  const file = `${String(i + 1).padStart(2, "0")}-${slug(st.id)}.csv`;
  writeFileSync(`${OUT}/${file}`, st.render(truth), "utf8");
  key[file] = { style: st.id, currency: st.currency, spent };
  list.push(`| \`${file}\` | ${st.id} | ${st.currency} |`);
});
const mint = "11-mint-like-positive-amounts-with-type-column.csv";
writeFileSync(`${OUT}/${mint}`, mintLike(truth), "utf8");
key[mint] = { style: "Mint-like (all amounts positive, a Transaction Type column)", currency: "USD", spent };
list.push(`| \`${mint}\` | Mint-like (all amounts positive, a Transaction Type column) | USD |`);
writeFileSync(`${OUT}/expected.json`, JSON.stringify(key, null, 1) + "\n");
writeFileSync(`${OUT}/README.md`, `# Sample bank statements

Invented statements for trying Paceday's bank-file import. Every merchant, amount and date is made up. All files describe the **same ${truth.length} payments** (${spent.length} spending, ${truth.length - spent.length} money in) written the way different banks write them, so each should import the same ${spent.length} payments and skip the ${truth.length - spent.length} credits.

Open **Spending**, choose a file under "Import from a bank file", check the preview and import it. The dates fall in the second half of 2026; if your clock is earlier, Paceday will skip them as future dates.

| File | Style | Currency |
|---|---|---|
${list.join("\n")}

\`expected.json\` is the answer key the browser test (\`npm run e2e:statements\`) checks every file against. Regenerate everything with \`npx tsx scripts/make-samples.ts\`.
`);
console.log(`wrote ${STYLES.length + 1} statements, ${spent.length} spending rows each`);
