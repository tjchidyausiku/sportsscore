import type { ReactNode } from 'react';

/** A titled box of a public page. `id` is the heading's, unique on the page. */
export function Section({
  id,
  title,
  more,
  children,
}: {
  id: string;
  title: string;
  more?: { href: string; label: string };
  children: ReactNode;
}) {
  return (
    <section
      aria-labelledby={id}
      className="flex min-w-0 flex-col gap-4 rounded-xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 border-b-4 border-(--brand) pb-2">
        <h2 id={id} className="min-w-0 text-lg font-bold [overflow-wrap:anywhere]">
          {title}
        </h2>
        {more && (
          <a href={more.href} className="text-sm font-medium underline underline-offset-4">
            {more.label}
          </a>
        )}
      </div>
      {children}
    </section>
  );
}
