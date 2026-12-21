'use client';

import { createTranslator, type Locale } from '@ss/i18n';
import { useState } from 'react';
import { useHydrated } from '@/lib/use-hydrated';

/**
 * Only leaves the page once the server confirmed the cookies were cleared;
 * otherwise the user would think they're signed out while still signed in.
 */
export function LogoutButton({ locale }: { locale: Locale }) {
  const t = createTranslator(locale);
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const hydrated = useHydrated();

  async function onClick() {
    setPending(true);
    setFailed(false);
    const ok = await fetch('/api/session/logout', { method: 'POST', credentials: 'same-origin' })
      .then((res) => res.ok)
      .catch(() => false);
    if (ok) {
      window.location.assign(`/${locale}/login`);
      return;
    }
    setFailed(true);
    setPending(false);
  }

  return (
    <div className="flex flex-col items-end gap-2">
      <button
        type="button"
        className="btn-secondary"
        onClick={onClick}
        disabled={pending || !hydrated}
      >
        {t('auth.logout')}
      </button>
      {failed && (
        <p role="alert" className="alert">
          {t('errors.logoutFailed')}
        </p>
      )}
    </div>
  );
}
