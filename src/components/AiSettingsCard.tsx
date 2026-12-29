"use client";
import { useState } from "react";
import { MODELS, validModel } from "../lib/ai/client";
import { testSpec } from "../lib/ai/prompts";
import { isOk } from "../lib/ai/results";
import { FEATURES, FEATURE_LABEL } from "../lib/ai/settings";
import { useAi, useAiCall } from "../lib/ai/useAi";
import AiPreview from "./AiPreview";
import { Btn, Card, Field, inputCls } from "./ui";

const KEY_TEXT = "sk-ant-…";

export default function AiSettingsCard() {
  const ai = useAi();
  const { settings: s } = ai;
  const [draft, setDraft] = useState(""); const [keyMsg, setKeyMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [result, setResult] = useState<string | null>(null);
  const call = useAiCall((text) => setResult(isOk(text) ? "The key works." : "The key was accepted, but the answer was not what was expected. It should still work."));
  const known = MODELS.some((m) => m.id === s.model);
  const [pickedCustom, setPickedCustom] = useState(false); const [customDraft, setCustomDraft] = useState<string | null>(null);
  const showCustom = pickedCustom || !known; const custom = customDraft ?? (known ? "" : s.model);

  if (!ai.origin) {
    return (
      <Card title="AI helpers">
        <p className="text-sm text-zinc-600 dark:text-zinc-400">AI helpers are not switched on in this copy of Paceday, so nothing is ever sent to an AI service. To turn them on, follow &ldquo;AI helpers&rdquo; in the README.</p>
      </Card>
    );
  }
  const host = new URL(ai.origin).host;
  return (
    <Card title="AI helpers">
      <div className="space-y-4">
        <p className="text-sm text-zinc-600 dark:text-zinc-400">
          Optional. Paceday sends text to {host} only when you press an AI button <em>and</em> then confirm, after seeing exactly what will be sent. Answers are suggestions: nothing changes until you click.
        </p>
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" className="mt-1" checked={s.enabled} onChange={(e) => ai.update({ enabled: e.target.checked })} />
          <span className="font-medium">Turn on AI helpers</span>
        </label>

        {s.enabled && (
          <div className="space-y-4 border-t border-zinc-200 pt-4 dark:border-zinc-800">
            <div className="space-y-2">
              {ai.hasKey ? (
                <p className="text-sm" role="status">Key saved {s.remember ? "on this device" : "for this tab only"}: <span className="font-mono">sk-ant-…{ai.keyTail}</span></p>
              ) : (
                <p className="text-sm text-zinc-600 dark:text-zinc-400">No key yet. Make one in the Anthropic console, ideally only for Paceday and with a low spend limit, and paste it here.</p>
              )}
              <form className="flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); if (ai.setKey(draft.trim())) { setDraft(""); setKeyMsg({ ok: true, text: "Key saved." }); } else setKeyMsg({ ok: false, text: `That does not look like an Anthropic key. It starts with ${KEY_TEXT} and has no spaces.` }); }}>
                <div className="min-w-56 flex-1">
                  <Field label={ai.hasKey ? "Replace the key" : "Your Anthropic key"} error={keyMsg && !keyMsg.ok ? keyMsg.text : null}>
                    <input type="password" className={inputCls} value={draft} onChange={(e) => { setDraft(e.target.value); setKeyMsg(null); }} autoComplete="off" spellCheck={false} autoCapitalize="off" maxLength={400} data-testid="ai-key" />
                  </Field>
                </div>
                <Btn type="submit" disabled={!draft.trim()}>Save key</Btn>
                {ai.hasKey && <Btn variant="danger" onClick={() => { ai.forgetKey(); setKeyMsg(null); call.cancel(); setResult(null); }}>Forget key</Btn>}
              </form>
              {keyMsg?.ok && <p role="status" className="text-sm text-emerald-800 dark:text-emerald-300">{keyMsg.text}</p>}
              <label className="flex items-start gap-2 text-sm">
                <input type="checkbox" className="mt-1" checked={s.remember} onChange={(e) => ai.update({ remember: e.target.checked })} />
                <span>Remember the key on this device. Off: it is forgotten when you close this tab.</span>
              </label>
              <p className="text-sm text-zinc-600 dark:text-zinc-400">
                The key is kept only in this browser and is never in backups, exports or sync. Anyone who can run code in this browser could read it, so use a key made for Paceday with a low spend limit, and delete it in the Anthropic console if you stop using it.
              </p>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Model">
                <select className={inputCls} value={showCustom ? "custom" : s.model}
                  onChange={(e) => { if (e.target.value === "custom") setPickedCustom(true); else { setPickedCustom(false); setCustomDraft(null); ai.update({ model: e.target.value }); } }}>
                  {MODELS.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
                  <option value="custom">Another model name…</option>
                </select>
              </Field>
              {showCustom && (
                <Field label="Model name" error={custom && !validModel(custom) ? "Letters, digits, dots and hyphens only." : null}>
                  <input className={inputCls} value={custom} spellCheck={false} maxLength={64} onChange={(e) => { setCustomDraft(e.target.value); if (validModel(e.target.value)) ai.update({ model: e.target.value }); }} />
                </Field>
              )}
            </div>

            <fieldset className="space-y-2">
              <legend className="mb-1 text-sm font-medium">What the helpers may do</legend>
              {FEATURES.map((f) => (
                <label key={f} className="flex items-start gap-2 text-sm">
                  <input type="checkbox" className="mt-1" checked={s.features[f]} onChange={(e) => ai.update({ features: { ...s.features, [f]: e.target.checked } })} />
                  <span>{FEATURE_LABEL[f]}</span>
                </label>
              ))}
              <label className="flex items-start gap-2 text-sm">
                <input type="checkbox" className="mt-1" checked={s.sharePayments} onChange={(e) => ai.update({ sharePayments: e.target.checked })} />
                <span>Include payment descriptions in questions and the weekly note. Off: only totals per budget are sent, plus the names of your budgets, bills, goals and debts.</span>
              </label>
            </fieldset>

            <div className="space-y-2">
              <Btn variant="ghost" disabled={!ai.ready("test") || call.stage !== "idle"} onClick={() => { setResult(null); call.start(testSpec()); }}>Check that the key works</Btn>
              {!ai.hasKey && <span className="ml-2 text-sm text-zinc-600 dark:text-zinc-400">Save a key first.</span>}
              <AiPreview call={call} />
              {result && <p role="status" className="text-sm text-emerald-800 dark:text-emerald-300">{result} <button type="button" className="link underline" onClick={() => setResult(null)}>Close</button></p>}
            </div>
          </div>
        )}
      </div>
    </Card>
  );
}
