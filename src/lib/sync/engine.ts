// The decision at the heart of syncing, with no network or screen in it so it can be tested exhaustively.
//
// A device remembers two things from its last successful sync: the server's version number, and a fingerprint of its own data.
// From those and what the server says now, exactly one of five things is right.

export interface SyncFacts {
  /** The server has no copy yet. */
  serverEmpty: boolean;
  serverVersion: number;
  /** The version this device last synced at (0 = never). */
  lastVersion: number;
  /** Is this device's data different from what it last synced? */
  localChanged: boolean;
  /** Is the server's copy identical to this device's data? (Only known after downloading and decrypting it.) */
  sameAsLocal?: boolean;
}
export type SyncAction =
  | "nothing"   // both sides agree and nothing changed
  | "push"      // only this device changed: send it
  | "pull"      // only the server changed: take it
  | "adopt"     // the server moved on but holds the very same data: just note the new version
  | "conflict"; // both changed (or a first sign-in with data on both sides): the person decides

export function decide(f: SyncFacts): SyncAction {
  if (f.serverEmpty) return "push";
  if (f.serverVersion === f.lastVersion) return f.localChanged ? "push" : "nothing";
  if (f.sameAsLocal) return "adopt";
  if (f.serverVersion < f.lastVersion) return "conflict"; // the server is behind what this device saw: never silently go back
  if (f.lastVersion === 0) return "conflict";   // never synced here, yet both sides have data
  return f.localChanged ? "conflict" : "pull";
}

/** Whether the server version must be downloaded to decide (cheap checks first). */
export const needsDownload = (f: Omit<SyncFacts, "sameAsLocal">): boolean => !f.serverEmpty && f.serverVersion !== f.lastVersion;
