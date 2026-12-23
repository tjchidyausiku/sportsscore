'use client';

import { createTranslator, type Locale } from '@ss/i18n';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { REFRESH_EVERY_MS, refreshStep } from '@/lib/stale';

/**
 * Shown while the table is behind the division's results (the worker is still
 * recomputing it). It re-reads the page every couple of seconds; after 30 s it
 * stops and says the table is slow, rather than claiming to update forever.
 */
export function StandingsRefresher({ locale }: { locale: Locale }) {
  const t = createTranslator(locale);
  const router = useRouter();
  const [gaveUp, setGaveUp] = useState(false);

  useEffect(() => {
    const startedAt = Date.now();
    const timer = setInterval(() => {
      if (refreshStep(Date.now() - startedAt) === 'giveUp') {
        clearInterval(timer);
        setGaveUp(true);
      } else {
        router.refresh();
      }
    }, REFRESH_EVERY_MS);
    return () => clearInterval(timer);
  }, [router]);

  return (
    <p role="status" className="rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900">
      {gaveUp ? t('standings.stuck') : t('standings.updating')}
    </p>
  );
}
