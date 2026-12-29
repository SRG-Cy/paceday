// A small, strict client for Anthropic's Messages API, called straight from the browser with the person's own key.
// It sends exactly what it is given, to exactly one host, and returns text. It never logs, and no error it throws can contain the key.

export type AiErrorCode =
  | "no_key" | "bad_key" | "bad_model" | "unauthorized" | "forbidden" | "not_found" | "rate_limited" | "overloaded" | "too_big"
  | "bad_request" | "server" | "offline" | "timeout" | "bad_reply" | "not_ready" | "too_fast" | "cancelled";

export class AiError extends Error {
  code: AiErrorCode; status: number; retryAfter?: number;
  constructor(code: AiErrorCode, status = 0, retryAfter?: number) { super(code); this.code = code; this.status = status; this.retryAfter = retryAfter; }
}

export const API_VERSION = "2023-06-01";
export const MAX_REPLY_CHARS = 40_000;      // the raw reply, before any parsing
export const MAX_INPUT_CHARS = 30_000;      // instructions plus data, in one request
export const TIMEOUT_MS = 45_000;

export interface ModelChoice { id: string; label: string }
export const MODELS: ModelChoice[] = [
  { id: "claude-haiku-5-5", label: "Haiku 5.5: fastest and cheapest (default)" },
  { id: "claude-sonnet-5-6", label: "Sonnet 5.6: better at questions" },
];
export const DEFAULT_MODEL = MODELS[0].id;

/** Anthropic keys look like sk-ant-api03-…: letters, digits, hyphen and underscore. Anything else (spaces, line breaks, quotes) could break out of a header. */
export const validKey = (k: unknown): k is string => typeof k === "string" && /^sk-ant-[A-Za-z0-9_-]{16,300}$/.test(k);
export const validModel = (m: unknown): m is string => typeof m === "string" && /^[a-z0-9][a-z0-9._-]{2,63}$/.test(m);

export interface AiRequest {
  model: string;
  system: string;
  user: string;
  maxTokens: number;
}

/** The exact JSON body that is sent. The preview screen shows `system` and `user` from the same request, so what you see is what goes. */
export function requestBody(r: AiRequest): string {
  return JSON.stringify({ model: r.model, max_tokens: r.maxTokens, system: r.system, messages: [{ role: "user", content: r.user }] });
}

export type Fetch = (input: string, init: RequestInit) => Promise<Response>;

export interface Anthropic {
  origin: string;
  send(key: string, r: AiRequest, signal?: AbortSignal): Promise<string>;
}

export function makeAnthropic(origin: string, fetcher: Fetch = (i, o) => fetch(i, o), timeoutMs = TIMEOUT_MS): Anthropic {
  return {
    origin,
    async send(key, r, signal) {
      if (!validKey(key)) throw new AiError("bad_key");
      if (!validModel(r.model)) throw new AiError("bad_model");
      if (!Number.isInteger(r.maxTokens) || r.maxTokens < 1 || r.maxTokens > 2000) throw new AiError("bad_request");
      if (r.system.length + r.user.length > MAX_INPUT_CHARS) throw new AiError("too_big");
      const ctl = new AbortController();
      let timedOut = false;
      const timer = setTimeout(() => { timedOut = true; ctl.abort(); }, timeoutMs);
      const onAbort = () => ctl.abort();
      if (signal) { if (signal.aborted) { clearTimeout(timer); throw new AiError("cancelled"); } signal.addEventListener("abort", onAbort, { once: true }); }
      try {
        let res: Response;
        try {
          res = await fetcher(`${origin}/v1/messages`, {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "x-api-key": key,
              "anthropic-version": API_VERSION,
              "anthropic-dangerous-direct-browser-access": "true", // the API refuses browser calls without this; it is why the key must be your own
            },
            body: requestBody(r),
            credentials: "omit", redirect: "error", referrerPolicy: "no-referrer", cache: "no-store",
            signal: ctl.signal,
          });
        } catch {
          if (timedOut) throw new AiError("timeout");
          if (signal?.aborted) throw new AiError("cancelled");
          throw new AiError("offline");
        }
        if (!res.ok) {
          const ra = Number(res.headers.get("retry-after"));
          throw new AiError(codeFor(res.status), res.status, Number.isFinite(ra) && ra > 0 && ra < 3600 ? Math.ceil(ra) : undefined);
        }
        let text: string;
        try { text = await res.text(); } catch { throw new AiError(timedOut ? "timeout" : signal?.aborted ? "cancelled" : "offline"); }
        if (text.length > MAX_REPLY_CHARS) throw new AiError("bad_reply", res.status);
        return replyText(text, res.status);
      } finally {
        clearTimeout(timer); signal?.removeEventListener("abort", onAbort);
      }
    },
  };
}

function codeFor(status: number): AiErrorCode {
  if (status === 401) return "unauthorized";
  if (status === 403) return "forbidden";
  if (status === 404) return "not_found";
  if (status === 413) return "too_big";
  if (status === 429) return "rate_limited";
  if (status === 529) return "overloaded";
  if (status === 400 || status === 422) return "bad_request";
  return "server";
}

/** The text of the reply: the text blocks joined, and nothing else. Anything that is not the documented shape is refused. */
export function replyText(raw: string, status = 200): string {
  let j: unknown;
  try { j = JSON.parse(raw); } catch { throw new AiError("bad_reply", status); }
  if (!j || typeof j !== "object" || Array.isArray(j)) throw new AiError("bad_reply", status);
  const o = j as Record<string, unknown>;
  if (o.type !== "message" || o.role !== "assistant" || !Array.isArray(o.content) || o.content.length === 0 || o.content.length > 20) throw new AiError("bad_reply", status);
  let out = "";
  for (const b of o.content) {
    if (!b || typeof b !== "object") throw new AiError("bad_reply", status);
    const blk = b as Record<string, unknown>;
    if (blk.type === "text" && typeof blk.text === "string") out += blk.text;
    // any other block type (thinking, tool use, …) is ignored: nothing here can act
  }
  if (!out.trim()) throw new AiError("bad_reply", status);
  return out;
}

/** What the person is told. Fixed sentences only: nothing from the service is ever shown as it came. */
export function aiMessage(e: unknown): string {
  const code = e instanceof AiError ? e.code : "server";
  const wait = e instanceof AiError && e.retryAfter ? ` Try again in ${e.retryAfter} seconds.` : "";
  switch (code) {
    case "no_key": return "Add your Anthropic key in Settings first.";
    case "bad_key": return "That does not look like an Anthropic key (it starts with sk-ant- and has no spaces).";
    case "bad_model": return "That model name is not valid. Pick one from the list in Settings.";
    case "unauthorized": return "Anthropic did not accept your key. Check it in Settings, or make a new one.";
    case "forbidden": return "Your key is not allowed to do that (check its permissions and spend limit).";
    case "not_found": return "Anthropic does not know that model. Pick another in Settings.";
    case "rate_limited": return "Anthropic says you are sending too many requests." + (wait || " Wait a minute and try again.");
    case "overloaded": return "Anthropic is busy right now. Try again in a minute.";
    case "too_big": return "That is too much text to send. Try a smaller file or a shorter question.";
    case "bad_request": return "Anthropic could not use that request. Nothing was changed.";
    case "offline": return "Could not reach Anthropic. Check your connection. Nothing was changed.";
    case "timeout": return "Anthropic took too long to answer. Nothing was changed. Try again.";
    case "bad_reply": return "The answer came back in a form Paceday cannot use, so it was ignored.";
    case "not_ready": return "AI helpers are not switched on, or no key is saved.";
    case "too_fast": return "One moment: wait a second between requests.";
    case "cancelled": return "Cancelled. Nothing was sent or changed.";
    default: return "Something went wrong talking to Anthropic. Nothing was changed.";
  }
}
