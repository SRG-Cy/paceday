import type { NextConfig } from "next";
import { aiBuild } from "./src/lib/ai/config";
import { cleanSupabaseUrl } from "./src/lib/sync/supabase";

// A new value on every build: the service worker URL carries it, so each deploy installs a fresh worker and drops old caches.
const BUILD_ID = Date.now().toString(36);

// The app talks to exactly two outside hosts (exchange rates), plus your own sync project if you turn that on, and loads nothing else from the web. The policy says so,
// so a script that somehow got into a page could not send your data anywhere. Inline scripts are allowed because
// Next.js's own start-up code and the theme script are inline; development also needs eval for hot reload.
const dev = process.env.NODE_ENV !== "production";
// Only when online sync is switched on at build time does the policy name one more host: that project's address, and nothing wider.
const SYNC_HOST = cleanSupabaseUrl(process.env.NEXT_PUBLIC_SUPABASE_URL);
// Likewise for the optional AI helpers: only a build made with NEXT_PUBLIC_AI=1 names the AI service, and nothing wider.
const AI_HOST = aiBuild();
const CSP = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${dev ? " 'unsafe-eval'" : ""}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self' data:",
  `connect-src 'self' https://api.frankfurter.dev https://open.er-api.com${SYNC_HOST ? ` ${SYNC_HOST}` : ""}${AI_HOST ? ` ${AI_HOST}` : ""}${dev ? " ws://localhost:* http://localhost:*" : ""}`,
  "manifest-src 'self'",
  "worker-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

const nextConfig: NextConfig = {
  env: { NEXT_PUBLIC_BUILD_ID: BUILD_ID },
  poweredByHeader: false,
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "Content-Security-Policy", value: CSP },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Referrer-Policy", value: "no-referrer" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=(), usb=(), serial=(), bluetooth=()" },
          { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
          { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" },
        ],
      },
      {
        source: "/sw.js",
        headers: [
          { key: "Content-Type", value: "application/javascript; charset=utf-8" },
          { key: "Cache-Control", value: "no-cache, no-store, must-revalidate" },
        ],
      },
    ];
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
