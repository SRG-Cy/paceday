import { useSyncExternalStore } from "react";
import { pathFor, routeFromHash } from "./route";

const subscribe = (cb: () => void) => { window.addEventListener("hashchange", cb); return () => window.removeEventListener("hashchange", cb); };
export const usePathname = () => useSyncExternalStore(subscribe, () => pathFor(routeFromHash(location.hash)), () => "/");
