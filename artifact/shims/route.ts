/** The pages, by the hash that shows them. The viewer only passes plain "#name" hashes on to the address, so these are the routes. */
export const ROUTES = ["overview", "spending", "budgets", "bills", "goals", "debts", "reports", "settings"] as const;
export type RouteName = (typeof ROUTES)[number];

export const hashFor = (href: string): string => {
  const p = href.split(/[?#]/)[0].replace(/^\/+|\/+$/g, "");
  return "#" + (p === "" ? "overview" : p);
};
export const routeFromHash = (hash: string): RouteName => {
  const n = hash.replace(/^#/, "").toLowerCase();
  return (ROUTES as readonly string[]).includes(n) ? (n as RouteName) : "overview";
};
/** The path the rest of the app thinks it is on ("/" for the overview). */
export const pathFor = (r: RouteName): string => (r === "overview" ? "/" : "/" + r);
