// Cleaning text that goes to, or comes back from, the model.

/** Control characters, zero-width characters and text-direction overrides: none of these belong in a name or an answer. */
const HIDDEN = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff\ufff9-\ufffb\ud800-\udfff]/g;

/** One line of plain text, at most `max` characters. */
export function oneLine(s: unknown, max: number): string {
  const t = typeof s === "string" ? s : "";
  return t.replace(HIDDEN, " ").replace(/\s+/g, " ").trim().slice(0, max);
}

/** Long digit runs (account and card numbers) and e-mail addresses are blanked before sample rows of a bank file are sent. */
export function maskSample(s: unknown, max = 60): string {
  let t = oneLine(s, 400);
  t = t.replace(/[^\s@]+@[^\s@]+\.[^\s@]+/g, "[email]");
  t = t.replace(/(?<!\d)\d(?:[ -]?\d){11,}(?!\d)/g, "[number]").replace(/\d{9,}/g, "[number]"); // also numbers written in groups, like an IBAN or a card
  return t.slice(0, max);
}

/** An answer from the model, made safe to show as plain text: no hidden characters, at most two blank lines in a row, at most `max` characters. */
export function cleanAnswer(s: string, max = 1500): string {
  const t = s.replace(/\r\n?/g, "\n").replace(HIDDEN, (c) => (c === "\u2028" || c === "\u2029" ? "\n" : " ")).replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  return t.length > max ? t.slice(0, max - 1).trimEnd() + "…" : t; // the ellipsis counts toward the cap
}
