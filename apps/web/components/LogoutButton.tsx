'use client';

import { useState } from 'react';

export function LogoutButton({ locale, label }: { locale: string; label: string }) {
  const [pending, setPending] = useState(false);

  async function onClick() {
    setPending(true);
    await fetch('/api/session/logout', { method: 'POST', credentials: 'same-origin' }).catch(
      () => undefined,
    );
    window.location.assign(`/${locale}/login`);
  }

  return (
    <button type="button" className="btn-secondary" onClick={onClick} disabled={pending}>
      {label}
    </button>
  );
}
