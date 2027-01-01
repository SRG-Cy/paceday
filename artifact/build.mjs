// Builds the single-file page for Claude's artifact viewer: artifact/dist/index.html
//   npm run build:artifact
// The same React components as the normal app, with three differences: pages are chosen by the URL hash ("#bills"),
// `localStorage` is an in-memory copy saved to Claude's db (see persist.ts), and there is no service worker or outside network.
import { build } from "esbuild";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");
const dist = resolve(here, "dist");
mkdirSync(dist, { recursive: true });

execFileSync(resolve(root, "node_modules/.bin/tailwindcss"), ["-i", resolve(root, "src/app/globals.css"), "-o", resolve(dist, "app.css"), "--minify"], { cwd: root, stdio: "inherit" });

const undef = (names) => Object.fromEntries(names.map((n) => [`process.env.${n}`, "undefined"]));
const result = await build({
  entryPoints: [resolve(here, "entry.tsx")],
  bundle: true, write: false, format: "iife", platform: "browser", target: "es2020", minify: true, legalComments: "none",
  tsconfig: resolve(root, "tsconfig.json"),
  alias: { "next/link": resolve(here, "shims/next-link.tsx"), "next/navigation": resolve(here, "shims/next-navigation.ts") },
  inject: [resolve(here, "inject.ts")],
  define: {
    "process.env.NODE_ENV": '"production"',
    "process.env.NEXT_PUBLIC_TARGET": '"artifact"',
    ...undef(["NEXT_PUBLIC_AI", "NEXT_PUBLIC_AI_BASE_URL", "NEXT_PUBLIC_SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_ANON_KEY", "NEXT_PUBLIC_BUILD_ID"]),
  },
  logLevel: "warning",
});
// a page's own script must not be able to close its tag or open an HTML comment
const js = result.outputFiles[0].text.replace(/<\/(script)/gi, "<\\/$1").replace(/<!--/g, "<\\!--");
const css = readFileSync(resolve(dist, "app.css"), "utf8").replace(/<\/(style)/gi, "<\\/$1");
const html = readFileSync(resolve(here, "index.template.html"), "utf8").replace("/*__CSS__*/", () => css).replace("/*__JS__*/", () => js);
writeFileSync(resolve(dist, "index.html"), html);
console.log(`artifact/dist/index.html  ${(html.length / 1024).toFixed(0)} KiB  (js ${(js.length / 1024).toFixed(0)} KiB, css ${(css.length / 1024).toFixed(0)} KiB)`);
