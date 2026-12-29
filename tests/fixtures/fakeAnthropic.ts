// A stand-in for Anthropic's Messages API, strict about what a real call must look like, with a tiny rule-based "model" so features can be tested end to end.
// It is not the real service: nothing here proves how real replies read, only that Paceday sends valid requests and handles any reply safely.

export type Brain = (system: string, user: string) => string;

const WORDS: Array<[RegExp, string]> = [
  [/rewe|aldi|lidl|bakery|baeckerei|restaurant|grocer|supermarket|market/i, "Food"],
  [/shell|bp |fuel|uber|train|bahn|taxi|bus /i, "Transport"],
  [/netflix|cinema|kino|concert|spotify/i, "Fun"],
  [/ikea|hardware|obi |plumber/i, "Home"],
  [/zara|h&m|shoes|boutique/i, "Clothes"],
];
const COLS: Array<[keyof typeof COLMAP, RegExp]> = [
  ["date", /datum|buchungstag|date|fecha/i], ["description", /verwendungszweck|beschreibung|description|text|concepto/i],
  ["amount", /betrag|amount|importe|summe/i], ["debit", /soll|debit/i], ["credit", /haben|credit/i],
];
const COLMAP = { date: -1, description: -1, amount: -1, debit: -1, credit: -1, category: -1, currency: -1, type: -1, status: -1 };

export const defaultBrain: Brain = (system, user) => {
  if (system.startsWith("You sort one person's spending")) {
    const d = JSON.parse(user) as { budgets: string[]; descriptions: string[] };
    const results = d.descriptions.map((t, i) => {
      const hit = WORDS.find(([re]) => re.test(t));
      return { i, budget: hit && d.budgets.includes(hit[1]) ? hit[1] : null };
    });
    return JSON.stringify({ results });
  }
  if (system.startsWith("You help read a bank statement")) {
    const d = JSON.parse(user) as { header: string[] };
    const m = { ...COLMAP };
    d.header.forEach((h, i) => { const hit = COLS.find(([k, re]) => m[k] === -1 && re.test(h)); if (hit) m[hit[0]] = i; });
    return JSON.stringify({ ...m, dateOrder: "dmy", sign: "negative-is-spending" });
  }
  if (system.startsWith("You are a careful helper")) {
    const safe = /Safe to spend until payday: ([\d.]+)/.exec(user)?.[1] ?? "unknown";
    const q = user.split("QUESTION (a JSON string)\n")[1] ?? "";
    return `You have about ${safe} to spend until payday. (Answer to ${q.slice(0, 80)})`;
  }
  if (system.startsWith("You are a friendly helper")) {
    const spent = /spent ([\d.]+) in/.exec(user)?.[1] ?? "unknown";
    return `A calm week: you spent ${spent} in the last 7 days. Keep an eye on the bills due soon.`;
  }
  if (system.startsWith("Reply with the single word OK")) return "OK";
  return "I do not know.";
};

export interface Logged { url: string; method: string; headers: Record<string, string>; text: string; body: Record<string, unknown> | null }

export class FakeAnthropic {
  log: Logged[] = [];
  brain: Brain = defaultBrain;
  /** Statuses (or raw replies) to give to the next requests instead of a normal answer. */
  next: Array<{ status: number; body?: string; headers?: Record<string, string> }> = [];
  delayMs = 0;
  hang = false;

  fetch = async (input: string, init: RequestInit = {}): Promise<Response> => {
    const headers: Record<string, string> = {};
    new Headers(init.headers).forEach((v, k) => { headers[k.toLowerCase()] = v; });
    const text = typeof init.body === "string" ? init.body : "";
    let body: Record<string, unknown> | null = null;
    try { body = JSON.parse(text); } catch { /* recorded as null */ }
    this.log.push({ url: input, method: init.method ?? "GET", headers, text, body });
    if (this.hang) await new Promise<void>((_res, rej) => init.signal?.addEventListener("abort", () => rej(new DOMException("aborted", "AbortError"))));
    if (this.delayMs) await new Promise((r) => setTimeout(r, this.delayMs));
    if (init.signal?.aborted) throw new DOMException("aborted", "AbortError");
    const err = (status: number, type: string, message: string) => new Response(JSON.stringify({ type: "error", error: { type, message } }), { status, headers: { "content-type": "application/json" } });
    const forced = this.next.shift();
    if (forced) return new Response(forced.body ?? JSON.stringify({ type: "error", error: { type: "api_error", message: "forced" } }), { status: forced.status, headers: forced.headers });

    const u = new URL(input);
    if (u.pathname !== "/v1/messages" || (init.method ?? "GET") !== "POST") return err(404, "not_found_error", "not found");
    if (!headers["content-type"]?.includes("application/json")) return err(400, "invalid_request_error", "content-type");
    if (headers["anthropic-version"] !== "2023-06-01") return err(400, "invalid_request_error", "anthropic-version header is required");
    if (headers["anthropic-dangerous-direct-browser-access"] !== "true") return err(401, "authentication_error", "CORS requests must set 'anthropic-dangerous-direct-browser-access' header");
    const key = headers["x-api-key"] ?? "";
    if (!/^sk-ant-/.test(key) || key.includes("bad")) return err(401, "authentication_error", "invalid x-api-key");
    if (!body || typeof body.model !== "string" || !Number.isInteger(body.max_tokens) || (body.max_tokens as number) < 1 || typeof body.system !== "string"
      || !Array.isArray(body.messages) || body.messages.length !== 1 || (body.messages[0] as { role?: string }).role !== "user" || typeof (body.messages[0] as { content?: unknown }).content !== "string")
      return err(400, "invalid_request_error", "bad body");
    if (/nomodel/.test(body.model)) return err(404, "not_found_error", `model: ${body.model}`);
    const reply = this.brain(body.system as string, (body.messages[0] as { content: string }).content);
    return new Response(JSON.stringify({
      id: "msg_fake", type: "message", role: "assistant", model: body.model, content: [{ type: "text", text: reply }],
      stop_reason: "end_turn", stop_sequence: null, usage: { input_tokens: 10, output_tokens: 10 },
    }), { status: 200, headers: { "content-type": "application/json" } });
  };
}
