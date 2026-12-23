import type { ReactNode } from 'react';

/** A sentence in a box of its own: nothing to show yet, or something that failed. */
export function Notice({ children }: { children: ReactNode }) {
  return (
    <p className="rounded-xl border border-slate-200 bg-white px-4 py-10 text-center text-slate-700 shadow-sm">
      {children}
    </p>
  );
}
