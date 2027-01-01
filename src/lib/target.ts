/**
 * True only in the build made for Claude's artifact viewer (`npm run build:artifact`). There the page has no service worker,
 * no notifications, no outside network and no file downloads of its own, so those cards are left out and saving goes through
 * hooks the artifact entry installs. In the normal app none of this is set and every helper here does the ordinary thing.
 */
export const IS_ARTIFACT = process.env.NEXT_PUBLIC_TARGET === "artifact";

interface Hooks { save?: (filename: string, data: string, mime: string) => Promise<void>; flush?: () => Promise<void> }
const hooks = () => (globalThis as { __paceday?: Hooks }).__paceday;

/** Offer a text file to the person. Normal app: a browser download. Artifact: whatever the entry installed. */
export async function saveTextFile(filename: string, data: string, mime: string): Promise<void> {
  const h = hooks();
  if (h?.save) return h.save(filename, data, mime);
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([data], { type: mime }));
  a.download = filename; a.click(); URL.revokeObjectURL(a.href);
}

/** Wait until everything is written, for the moment before the page reloads itself. A no-op in the normal app. */
export async function flushBeforeReload(): Promise<void> {
  try { await hooks()?.flush?.(); } catch { /* the reload goes ahead either way */ }
}
