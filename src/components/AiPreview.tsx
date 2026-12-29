"use client";
import { useEffect, useRef } from "react";
import { useAi, type AiCall } from "../lib/ai/useAi";
import { Btn } from "./ui";

/** "Check before sending": the exact instructions and data, the address they go to, and a Send button. Shown for every AI call, no exceptions. */
export default function AiPreview({ call }: { call: AiCall }) {
  const { origin, settings } = useAi();
  const head = useRef<HTMLHeadingElement>(null);
  useEffect(() => { if (call.stage === "preview" || call.stage === "error") head.current?.focus(); }, [call.stage]);
  if (call.stage === "idle" || !call.spec) return null;
  const host = origin ? new URL(origin).host : "";
  return (
    <section aria-label="Check before sending" className="space-y-2 rounded-2xl border border-amber-500/50 p-3 text-sm" data-testid="ai-preview">
      {call.stage === "error" ? (
        <>
          <h3 ref={head} tabIndex={-1} className="font-medium">That did not work</h3>
          <p role="alert" className="text-red-700 dark:text-red-300">{call.error}</p>
          <div className="flex gap-2"><Btn variant="ghost" onClick={call.cancel}>Close</Btn></div>
        </>
      ) : (
        <>
          <h3 ref={head} tabIndex={-1} className="font-medium">Check before sending: {call.spec.title}</h3>
          <p className="text-zinc-600 dark:text-zinc-400">
            This is everything that will be sent to <span className="font-medium">{host}</span> (model <span className="font-mono">{settings.model}</span>). Nothing else leaves your device, and nothing in Paceday changes until you choose.
          </p>
          <div>
            <p className="mb-1 font-medium">Instructions</p>
            <pre tabIndex={0} aria-label="Instructions that will be sent" data-testid="ai-preview-system" className="max-h-40 overflow-auto whitespace-pre-wrap break-words rounded-xl bg-black/5 p-2 text-xs dark:bg-white/5">{call.spec.system}</pre>
          </div>
          <div>
            <p className="mb-1 font-medium">Your data</p>
            <pre tabIndex={0} aria-label="Data that will be sent" data-testid="ai-preview-user" className="max-h-56 overflow-auto whitespace-pre-wrap break-words rounded-xl bg-black/5 p-2 text-xs dark:bg-white/5">{call.spec.user}</pre>
          </div>
          {call.stage === "sending"
            ? <p role="status" aria-live="polite">Waiting for the answer…</p>
            : <p className="text-zinc-600 dark:text-zinc-400">Your key is sent in a header, not shown here.</p>}
          <div className="flex flex-wrap gap-2">
            {call.stage === "preview" && <Btn onClick={call.confirm}>Send to Anthropic</Btn>}
            <Btn variant="ghost" onClick={call.cancel}>{call.stage === "sending" ? "Stop" : "Cancel"}</Btn>
          </div>
        </>
      )}
    </section>
  );
}
