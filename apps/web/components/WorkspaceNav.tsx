'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';

export interface NavItem {
  key: string;
  label: string;
  href: string;
  /** False while the section's pages don't exist yet: shown, but not a link. */
  ready: boolean;
  /** Text shown beside an item that is not ready. */
  soon: string;
}

export function WorkspaceNav({ items, label }: { items: NavItem[]; label: string }) {
  const pathname = usePathname();
  // The first item is the overview: the only one that must match its path exactly.
  const base = items[0]?.href ?? '';
  const isActive = (href: string) =>
    href === base ? pathname === href : pathname === href || pathname.startsWith(`${href}/`);

  return (
    <nav aria-label={label} className="border-b border-slate-200">
      <ul className="flex flex-wrap gap-x-6 gap-y-1">
        {items.map((item) =>
          item.ready ? (
            <li key={item.key}>
              <Link
                href={item.href}
                aria-current={isActive(item.href) ? 'page' : undefined}
                className={`inline-block border-b-2 py-2 text-sm font-medium ${
                  isActive(item.href)
                    ? 'border-emerald-700 text-emerald-800'
                    : 'border-transparent text-slate-600 hover:text-slate-900'
                }`}
              >
                {item.label}
              </Link>
            </li>
          ) : (
            <li key={item.key}>
              <span
                aria-disabled="true"
                className="inline-flex items-center gap-2 border-b-2 border-transparent py-2 text-sm font-medium text-slate-400"
              >
                {item.label}
                <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs font-normal text-slate-500">
                  {item.soon}
                </span>
              </span>
            </li>
          ),
        )}
      </ul>
    </nav>
  );
}
