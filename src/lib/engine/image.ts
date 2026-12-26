/** Goal pictures are stored inside the saved data as small JPEG data URLs, so they are validated hard and kept tiny. */
export const IMAGE_MAX_PX = 320;
export const IMAGE_MAX_CHARS = 70_000;
export const IMAGE_SOURCE_MAX_BYTES = 15_000_000;

const IMAGE_RE = /^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}$/;

/** Only a short base64 data URL of a jpeg, png or webp. SVG is refused on purpose: it can carry scripts. */
export function isValidImage(x: unknown): x is string {
  return typeof x === "string" && x.length <= IMAGE_MAX_CHARS && IMAGE_RE.test(x);
}

/** The size to draw at: the longest side at most `max`, never larger than the original, never below 1px. Null for a bad size. */
export function fitSize(w: number, h: number, max = IMAGE_MAX_PX): { w: number; h: number } | null {
  if (![w, h, max].every((n) => Number.isFinite(n) && n > 0)) return null;
  const k = Math.min(1, max / Math.max(w, h));
  return { w: Math.max(1, Math.round(w * k)), h: Math.max(1, Math.round(h * k)) };
}
