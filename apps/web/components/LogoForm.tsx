'use client';

import { createTranslator, type Locale } from '@ss/i18n';
import { useActionState, useState, type FormEvent } from 'react';
import type { FormState } from '@/lib/forms';
import { ActionButton } from './ActionButton';

/** The API's limit. Checked here too: a much larger file would not even reach the server action. */
const MAX_BYTES = 2 * 1024 * 1024;

interface Props {
  locale: Locale;
  upload: (state: FormState, form: FormData) => Promise<FormState>;
  remove: () => Promise<FormState>;
  /** The current image, or null. */
  url: string | null;
  /** All already translated. */
  alt: string;
  label: string;
  fileLabel: string;
  uploadLabel: string;
  removeLabel: string;
}

/** An organisation logo or a team crest: the current one, an upload, and remove. */
export function LogoForm(props: Props) {
  const { locale, url } = props;
  const t = createTranslator(locale);
  const [state, formAction, pending] = useActionState(props.upload, {});
  const [tooLarge, setTooLarge] = useState(false);
  const error = tooLarge ? 'media.tooLarge' : state.error;

  function checkSize(event: FormEvent<HTMLFormElement>) {
    const input = event.currentTarget.elements.namedItem('logo') as HTMLInputElement;
    const large = (input.files?.[0]?.size ?? 0) > MAX_BYTES;
    setTooLarge(large);
    // A prevented submit does not run the form's action.
    if (large) event.preventDefault();
  }

  return (
    <div className="flex flex-col items-start gap-3">
      {url && (
        <img
          src={url}
          alt={props.alt}
          className="h-24 w-24 rounded-md border border-slate-200 bg-white object-contain"
        />
      )}
      <form
        action={formAction}
        onSubmit={checkSize}
        aria-label={props.label}
        className="flex w-full flex-col items-start gap-2"
      >
        <label className="field w-full">
          {props.fileLabel}
          <input
            className="input w-full text-sm"
            type="file"
            name="logo"
            accept="image/png,image/jpeg,image/webp"
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? 'logo-error logo-hint' : 'logo-hint'}
            onChange={() => setTooLarge(false)}
          />
        </label>
        <p id="logo-hint" className="text-xs text-slate-500">
          {t('site.logo.hint')}
        </p>
        {error && (
          <p id="logo-error" role="alert" className="alert">
            {t(error)}
          </p>
        )}
        {/* An upload's "Saved" says nothing once the image is gone. */}
        {state.saved && url && !error && (
          <p role="status" className="text-sm text-emerald-800">
            {t('common.saved')}
          </p>
        )}
        <button type="submit" className="btn" disabled={pending}>
          {props.uploadLabel}
        </button>
      </form>
      {url && <ActionButton locale={locale} action={props.remove} label={props.removeLabel} />}
    </div>
  );
}
