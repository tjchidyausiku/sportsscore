'use client';

import { createTranslator, type Locale } from '@ss/i18n';
import { useState, type FormEvent } from 'react';
import { nextOrDashboard } from '@/lib/next-path';
import { useHydrated } from '@/lib/use-hydrated';

interface Props {
  locale: Locale;
  mode: 'login' | 'register';
  /** Where to go after success; re-validated here, falls back to the dashboard. */
  next?: string | null;
}

/**
 * Posts to our own `/api/session/*` route handler, which talks to the API and
 * sets httpOnly cookies. This component never sees a token.
 */
export function AuthForm({ locale, mode, next }: Props) {
  const t = createTranslator(locale);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const hydrated = useHydrated();

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setPending(true);
    const data = Object.fromEntries(new FormData(event.currentTarget));
    try {
      const res = await fetch(`/api/session/${mode}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ...data, locale }),
        credentials: 'same-origin',
      });
      if (res.ok) {
        window.location.assign(nextOrDashboard(next, locale));
        return;
      }
      const body = (await res.json().catch(() => ({}))) as { error?: unknown };
      setError(typeof body.error === 'string' ? body.error : 'errors.unknown');
    } catch {
      setError('errors.network');
    }
    setPending(false);
  }

  const submitLabel = mode === 'login' ? t('auth.login') : t('auth.register');

  return (
    // method="post": a submit before hydration must never put the password in a URL.
    <form method="post" onSubmit={onSubmit} className="flex flex-col gap-4" noValidate>
      {error && (
        <p role="alert" className="alert">
          {t(error)}
        </p>
      )}
      {mode === 'register' && (
        <label className="field">
          {t('auth.displayName')}
          <input
            className="input"
            name="displayName"
            autoComplete="name"
            required
            maxLength={100}
          />
        </label>
      )}
      <label className="field">
        {t('auth.email')}
        <input
          className="input"
          name="email"
          type="email"
          autoComplete="email"
          required
          maxLength={254}
        />
      </label>
      <label className="field">
        {t('auth.password')}
        <input
          className="input"
          name="password"
          type="password"
          autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
          required
          minLength={mode === 'register' ? 10 : undefined}
          maxLength={200}
          aria-describedby={mode === 'register' ? 'password-hint' : undefined}
        />
        {mode === 'register' && (
          <span id="password-hint" className="text-xs font-normal text-slate-500">
            {t('auth.passwordHint')}
          </span>
        )}
      </label>
      <button type="submit" className="btn" disabled={pending || !hydrated}>
        {submitLabel}
      </button>
    </form>
  );
}
