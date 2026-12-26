"use client";
import { useRef, useState } from "react";
import { fileToGoalImage } from "../lib/imageResize";
import { Btn } from "./ui";

/** A goal's picture (or a placeholder), shown small. The goal's name sits next to it, so the picture itself is decorative. */
export function Thumb({ src, size = 48 }: { src?: string; size?: number }) {
  return src
    // eslint-disable-next-line @next/next/no-img-element -- a small data URL kept in the saved data; next/image cannot optimise it
    ? <img src={src} alt="" width={size} height={size} className="shrink-0 rounded-xl object-cover" style={{ width: size, height: size }} />
    : <span aria-hidden="true" className="inline-flex shrink-0 items-center justify-center rounded-xl bg-zinc-200 text-lg dark:bg-zinc-800" style={{ width: size, height: size }}>★</span>;
}

/** Choose, change or remove a picture. `onPick` gets a small, safe JPEG data URL; `onRemove` clears it. */
export default function GoalPicture({ name, image, onPick, onRemove, preview = true }: { name: string; image?: string; onPick: (dataUrl: string) => void; onRemove?: () => void; preview?: boolean }) {
  const input = useRef<HTMLInputElement>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const choose = async (f: File | undefined) => {
    if (!f) return;
    setBusy(true); setErr(null);
    const r = await fileToGoalImage(f);
    setBusy(false);
    if (input.current) input.current.value = ""; // choosing the same file again must work
    if (r.ok) onPick(r.value); else setErr(r.error);
  };
  return (
    <div className="flex flex-wrap items-center gap-2">
      {preview && <Thumb src={image} size={56} />}
      <input ref={input} type="file" accept="image/jpeg,image/png,image/webp,image/gif,image/bmp" className="sr-only" tabIndex={-1} aria-label={`Picture file for ${name || "the new goal"}`} data-testid="goal-picture-input" onChange={(e) => void choose(e.target.files?.[0])} />
      <Btn variant="ghost" disabled={busy} aria-label={`${image ? "Change" : "Add"} picture for ${name || "the new goal"}`} onClick={() => input.current?.click()}>{busy ? "Working…" : image ? "Change picture" : "Add picture"}</Btn>
      {image && onRemove && <Btn variant="ghost" aria-label={`Remove picture from ${name || "the new goal"}`} onClick={() => { setErr(null); onRemove(); }}>Remove picture</Btn>}
      {err && <span role="alert" className="basis-full text-sm text-red-700 dark:text-red-300">{err}</span>}
    </div>
  );
}
