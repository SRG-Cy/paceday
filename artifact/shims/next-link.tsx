import type { AnchorHTMLAttributes, MouseEvent, ReactNode } from "react";
import { hashFor } from "./route";

type Props = Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "href"> & { href: string; prefetch?: boolean; children?: ReactNode };

/** next/link for a page that has no paths: "/bills" becomes the hash "#bills". */
export default function Link({ href, onClick, children, ...rest }: Props) {
  const h = hashFor(href);
  const go = (e: MouseEvent<HTMLAnchorElement>) => {
    onClick?.(e);
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    if (location.hash !== h) location.hash = h; // set it ourselves: a plain "#x" link could resolve against a base address
  };
  const { prefetch, ...anchor } = rest as typeof rest & { prefetch?: boolean }; // next/link takes this; a plain <a> must not see it
  void prefetch;
  return <a href={h} onClick={go} {...anchor}>{children}</a>;
}
