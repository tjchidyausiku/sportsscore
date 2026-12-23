/** One choice among a few, as links that work without JavaScript. Nothing when there is no choice. */
export function FilterLinks({
  label,
  options,
}: {
  label: string;
  options: { href: string; label: string; current: boolean }[];
}) {
  if (options.length < 2) return null;
  return (
    <nav aria-label={label} className="flex min-w-0 flex-col gap-2">
      <span aria-hidden="true" className="text-sm font-semibold text-slate-700">
        {label}
      </span>
      <ul className="flex flex-wrap gap-2">
        {options.map((option) => (
          <li key={option.href} className="min-w-0">
            <a
              href={option.href}
              aria-current={option.current ? 'true' : undefined}
              className={`inline-block rounded-lg border px-3 py-1.5 text-sm font-medium [overflow-wrap:anywhere] ${
                option.current
                  ? 'border-slate-900/30 bg-(--brand) text-(--brand-text) underline underline-offset-4'
                  : 'border-slate-300 bg-white text-slate-800 hover:border-slate-500'
              }`}
            >
              {option.label}
            </a>
          </li>
        ))}
      </ul>
    </nav>
  );
}
