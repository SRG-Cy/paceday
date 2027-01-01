// Saves today's rates (USD as the base) into rates-snapshot.json. The artifact page cannot reach the rate services,
// so it starts from this copy and shows its date. Run with the proxy settings if your network needs them:
//   npx tsx artifact/refresh-rates.ts
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { fetchRates } from "../src/lib/currency/rates";

(async () => {
  const r = await fetchRates("USD", (u) => fetch(u), Date.now());
  writeFileSync(join(__dirname, "rates-snapshot.json"), JSON.stringify(r, null, 2) + "\n");
  console.log("saved", r.source, r.asOf, JSON.stringify(r.rates));
})().catch((e) => { console.error("could not fetch rates:", e instanceof Error ? e.message : e); process.exit(1); });
