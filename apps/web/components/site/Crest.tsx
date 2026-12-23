import { initials } from '@/lib/initials';

/** A logo or crest, or initials when there is none. Decorative: the name always stands beside it. */
export function Crest({
  name,
  logoUrl,
  className,
}: {
  name: string;
  logoUrl: string | null;
  /** Size, and the text size of the initials. */
  className: string;
}) {
  if (logoUrl) {
    return <img src={logoUrl} alt="" className={`shrink-0 object-contain ${className}`} />;
  }
  return (
    <span
      aria-hidden="true"
      className={`inline-flex shrink-0 items-center justify-center rounded-full bg-slate-200 font-bold text-slate-700 ${className}`}
    >
      {initials(name)}
    </span>
  );
}
