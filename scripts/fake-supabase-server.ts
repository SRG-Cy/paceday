// A local stand-in for Supabase's sign-in and database, over real HTTP, so the browser tests can exercise the whole sync path.
// It is for testing only: it keeps everything in memory and is not secure. Run:  npx tsx scripts/fake-supabase-server.ts [port]
import http from "node:http";
import { FakeSupabase } from "../tests/fixtures/fakeSupabase";

const port = Number(process.argv[2] ?? 54399);
const fake = new FakeSupabase();
const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "apikey, authorization, content-type, prefer, x-client-info", "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS", "Access-Control-Expose-Headers": "Content-Range" };

http.createServer(async (req, res) => {
  try {
    if (req.method === "OPTIONS") { res.writeHead(204, CORS); return res.end(); }
    const chunks: Buffer[] = []; for await (const c of req) chunks.push(c as Buffer);
    const body = Buffer.concat(chunks).toString("utf8");
    // test controls, never part of Supabase
    if (req.url?.startsWith("/__control")) {
      const c = body ? JSON.parse(body) : {};
      if (c.failNext) fake.failNext.push(...c.failNext);
      if (typeof c.confirmEmail === "boolean") fake.confirmEmail = c.confirmEmail;
      if (typeof c.signupOpen === "boolean") fake.signupOpen = c.signupOpen;
      if (c.expireTokens) for (const a of fake.access.values()) a.expires = 0;
      if (c.reset) { fake.users.clear(); fake.rows.clear(); fake.access.clear(); fake.refresh.clear(); fake.log.length = 0; fake.failNext.length = 0; fake.confirmEmail = false; fake.signupOpen = true; }
      res.writeHead(200, { ...CORS, "Content-Type": "application/json" });
      return res.end(JSON.stringify({ rows: [...fake.rows.values()], users: [...fake.users.values()].map((u) => ({ email: u.email, deleted: !!u.deleted })), log: fake.log }));
    }
    const r = await fake.fetch("http://localhost:" + port + req.url, { method: req.method, headers: req.headers as Record<string, string>, body: req.method === "GET" || req.method === "HEAD" ? undefined : body });
    res.writeHead(r.status, { ...CORS, "Content-Type": r.headers.get("content-type") ?? "application/json" });
    res.end(Buffer.from(await r.arrayBuffer()));
  } catch (e) {
    if (e instanceof TypeError && /network down/.test(e.message)) { req.socket.destroy(); return; } // a real outage drops the connection, it does not answer
    res.writeHead(500, CORS); res.end(JSON.stringify({ message: String(e) }));
  }
}).listen(port, "127.0.0.1", () => console.log("fake supabase on " + port));
