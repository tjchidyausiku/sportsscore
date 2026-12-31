'use client';

import { formatMatchCode, parseMatchCode } from '@ss/core';
import { createTranslator, type Locale } from '@ss/i18n';
import { useSyncExternalStore } from 'react';

function subscribe(tell: () => void): () => void {
  window.addEventListener('hashchange', tell);
  return () => window.removeEventListener('hashchange', tell);
}

/** The match code behind the `#`, which only the browser knows: '' if that is none. */
function codeInAddress(): string {
  return parseMatchCode(window.location.hash.slice(1)) ?? '';
}

/** Opens the app with the code of the address, or shows the code to type. */
export function JoinLink({ locale }: { locale: Locale }) {
  const t = createTranslator(locale);
  const code = useSyncExternalStore(subscribe, codeInAddress, () => null);
  if (code === null) return null;
  if (code === '') {
    return (
      <p role="alert" className="alert">
        {t('matchCode.linkWithout')}
      </p>
    );
  }
  return (
    <>
      <p className="font-mono text-4xl font-semibold tracking-wider">{formatMatchCode(code)}</p>
      <div>
        <a className="btn min-h-12 px-6 text-base" href={`sportsscore://join/${code}`}>
          {t('matchCode.openApp')}
        </a>
      </div>
      <p>{t('matchCode.typeIt')}</p>
    </>
  );
}
