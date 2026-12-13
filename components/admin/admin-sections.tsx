"use client";

import { usePathname, useRouter } from "next/navigation";
import { PendingLink } from "@/components/pending-link";
import { NAVIGATION_SECTIONS, navigationMatches } from "@/lib/navigation";

const sections = NAVIGATION_SECTIONS.find(section => section.key === "platform")!.items;

export function AdminSections() {
  const path = usePathname();
  const router = useRouter();
  const active = sections.find(item => navigationMatches(path, item.href));
  return (
    <nav aria-label="Administration" className="shrink-0 border-b border-border bg-surface px-4 py-2 sm:px-6">
      <select className="input min-h-11 w-full lg:hidden" aria-label="Administration section"
        value={active?.href ?? ""} onChange={event => router.push(event.currentTarget.value)}>
        {sections.map(item => <option key={item.href} value={item.href}>{item.label}</option>)}
      </select>
      <div className="hidden flex-wrap gap-1 lg:flex">
        {sections.map(item => (
          <PendingLink key={item.href} href={item.href} prefetch={false}
            aria-current={item === active ? "page" : undefined}
            className="inline-flex min-h-11 items-center rounded-lg px-3 text-sm font-medium text-muted-foreground hover:bg-muted aria-[current=page]:bg-accent-soft aria-[current=page]:text-accent-strong">
            {item.label}
          </PendingLink>
        ))}
      </div>
    </nav>
  );
}
