"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

export function NavLink({ href, children }: { href: string; children: React.ReactNode }) {
  const path = usePathname();
  const active = href === "/painel" ? path === "/painel" : path.startsWith(href);
  return (
    <Link
      href={href}
      aria-current={active ? "page" : undefined}
      className={`whitespace-nowrap rounded-lg px-3 py-2 text-paper no-underline ${active ? "bg-mustard font-bold text-ink" : "hover:bg-white/10"}`}
    >
      {children}
    </Link>
  );
}
