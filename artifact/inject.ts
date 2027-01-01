// esbuild `inject`: every free reference to these two globals in the bundle now means the in-memory copy from persist.ts.
export { localStorage, sessionStorage } from "./persist";
