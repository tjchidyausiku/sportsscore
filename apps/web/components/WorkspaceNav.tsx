'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';

export interface NavItem {
  key: string;
  label: string;
  href: string;
  /** Other paths that belong to this section, so it stays current on them. */
  also?: string[];
}

export function WorkspaceNav({ items, label }: { items: NavItem[]; label: string }) {
  const pathname = usePathname();
  // The first item is the overview: the only one that must match its path exactly.
  const base = items[0]?.href ?? '';
  const within = (path: string) => pathname === path || pathname.startsWith(`${path}/`);
  const isActive = (item: NavItem) =>
    item.href === base ? pathname === base : [item.href, ...(item.also ?? [])].some(within);

  return (
    <nav aria-label={label} className="border-b border-slate-200">
      <ul className="flex flex-wrap gap-x-6 gap-y-1">
        {items.map((item) => (
          <li key={item.key}>
            <Link
              href={item.href}
              aria-current={isActive(item) ? 'page' : undefined}
              className={`inline-block border-b-2 py-2 text-sm font-medium ${
                isActive(item)
                  ? 'border-emerald-700 text-emerald-800'
                  : 'border-transparent text-slate-600 hover:text-slate-900'
              }`}
            >
              {item.label}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
