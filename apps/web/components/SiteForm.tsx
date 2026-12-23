'use client';

import { isHexColour } from '@ss/core';
import { createTranslator, type Locale } from '@ss/i18n';
import type { SiteSettingsView } from '@ss/sdk';
import { useActionState } from 'react';
import { SITE_TEXT_FIELD_NAMES, SITE_TEXT_FIELDS, type SiteTextField } from '@/lib/site-fields';
import type { FormState } from '@/lib/forms';
import { FilledInputs, useFilled } from './filled';

interface Props {
  locale: Locale;
  action: (state: FormState, form: FormData) => Promise<FormState>;
  initial: SiteSettingsView;
}

/** Everything about the site but publishing and the logo. A refused save keeps what was typed. */
export function SiteForm({ locale, action, initial }: Props) {
  const t = createTranslator(locale);
  const [state, formAction, pending] = useActionState(action, {});
  const typed = state.values;
  const colour = initial.primaryColor;
  const filled = useFilled(
    state,
    Object.fromEntries(SITE_TEXT_FIELD_NAMES.map((name) => [name, initial[name] ?? ''])),
  );
  // What the box showed when it was drawn: the action saves the box only when it
  // differs, so an old tab can't undo another admin's choice. After a refusal it
  // stays what was submitted, and a new value from the server draws the box anew.
  const namesWere = typed ? typed.showPlayersWas : initial.showPlayers ? 'on' : '';

  /** The attributes and message of one text input. */
  function field(name: SiteTextField) {
    const { type, maxLength, error } = SITE_TEXT_FIELDS[name];
    const invalid = state.invalidFields?.includes(name) ?? false;
    const hint = name === 'primaryColor' ? `${name}-hint` : null;
    const describedBy = [invalid ? `${name}-error` : null, hint].filter(Boolean).join(' ');
    const props = {
      name,
      maxLength,
      defaultValue: typed?.[name] ?? filled[name] ?? '',
      'aria-invalid': invalid ? true : undefined,
      'aria-describedby': describedBy || undefined,
    };
    return (
      <div className="flex min-w-0 flex-col gap-1">
        <label className="field">
          {t(`site.field.${name}`)}
          {type === 'textarea' ? (
            <textarea className="input" rows={6} {...props} />
          ) : (
            <input className="input min-w-0" type={type} {...props} />
          )}
        </label>
        {hint && (
          <p id={hint} className="flex items-center gap-2 text-xs text-slate-500">
            {colour && isHexColour(colour) && (
              <span
                aria-hidden="true"
                className="h-4 w-4 shrink-0 rounded border border-slate-300"
                style={{ backgroundColor: colour }}
              />
            )}
            {t('site.colourHint')}
          </p>
        )}
        {invalid && (
          <p id={`${name}-error`} className="text-sm text-red-800">
            {t(error)}
          </p>
        )}
      </div>
    );
  }

  return (
    <form
      action={formAction}
      aria-label={t('site.settings')}
      className="flex flex-col gap-4"
      noValidate
    >
      <FilledInputs values={filled} typed={typed} />
      {field('primaryColor')}
      {field('tagline')}
      {field('about')}
      <div key={namesWere} className="flex flex-col gap-1">
        <input type="hidden" name="showPlayersWas" value={namesWere} />
        <label className="flex items-center gap-2 text-sm font-medium">
          <input
            type="checkbox"
            name="showPlayers"
            aria-describedby="show-players-hint"
            defaultChecked={typed ? 'showPlayers' in typed : initial.showPlayers}
          />
          {t('site.showPlayers')}
        </label>
        <p id="show-players-hint" className="text-sm text-slate-600">
          {t('site.showPlayersHint')}
        </p>
      </div>
      {field('contactEmail')}
      {field('contactPhone')}
      {field('facebookUrl')}
      {field('instagramUrl')}
      {field('xUrl')}
      {field('youtubeUrl')}
      {/* Next to the button: the top of this long form may be off screen. */}
      {state.error && (
        <p role="alert" className="alert">
          {t(state.error)}
        </p>
      )}
      {state.saved && (
        <p role="status" className="text-sm text-emerald-800">
          {t('common.saved')}
        </p>
      )}
      <div>
        <button type="submit" className="btn" disabled={pending}>
          {t('common.save')}
        </button>
      </div>
    </form>
  );
}
