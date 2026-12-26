import { IMAGE_MAX_CHARS, IMAGE_MAX_PX, IMAGE_SOURCE_MAX_BYTES, fitSize, isValidImage } from "./engine/image";
import type { Check } from "./engine/validate";

/** Browser only: shrink a chosen picture to a small JPEG data URL that is safe to keep in the saved data. */
export async function fileToGoalImage(file: File): Promise<Check<string>> {
  if (!file.type.startsWith("image/") || file.type === "image/svg+xml") return { ok: false, error: "Choose a photo or picture file (JPG, PNG or WebP)." };
  if (file.size > IMAGE_SOURCE_MAX_BYTES) return { ok: false, error: "That picture is too big. Choose one under 15 MB." };
  let bmp: ImageBitmap;
  try { bmp = await createImageBitmap(file, { imageOrientation: "from-image" }); } catch { return { ok: false, error: "I could not read that picture. Try a JPG or PNG." }; }
  try {
    let max = IMAGE_MAX_PX;
    for (let attempt = 0; attempt < 4; attempt++) {
      const size = fitSize(bmp.width, bmp.height, max);
      if (!size) return { ok: false, error: "That picture has no size." };
      const c = document.createElement("canvas"); c.width = size.w; c.height = size.h;
      const g = c.getContext("2d");
      if (!g) return { ok: false, error: "This browser cannot resize pictures." };
      g.fillStyle = "#ffffff"; g.fillRect(0, 0, size.w, size.h); // transparent pixels would turn black in a JPEG
      g.drawImage(bmp, 0, 0, size.w, size.h);
      for (const q of [0.82, 0.7, 0.55, 0.4]) {
        const url = c.toDataURL("image/jpeg", q);
        if (url.length <= IMAGE_MAX_CHARS && isValidImage(url)) return { ok: true, value: url };
      }
      max = Math.round(max * 0.75);
    }
    return { ok: false, error: "I could not make that picture small enough. Try another." };
  } finally { bmp.close(); }
}
