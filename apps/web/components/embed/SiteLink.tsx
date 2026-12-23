import type { Translator } from '@ss/i18n';
import type { ReactNode } from 'react';
import { NEW_TAB } from '@/lib/embed';
import { siteUrl } from '@/lib/env';

/** A link from a widget to a page of the full site, in a new tab. */
export function SiteLink({
  slug,
  path,
  className,
  t,
  children,
}: {
  slug: string;
  path: string;
  className: string;
  t: Translator;
  children: ReactNode;
}) {
  return (
    <a href={siteUrl(slug, path)} {...NEW_TAB} className={className}>
      {children}
      <span className="sr-only"> {t('embed.newTab')}</span>
    </a>
  );
}
