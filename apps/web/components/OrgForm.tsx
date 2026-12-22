'use client';

import { createTranslator, type Locale } from '@ss/i18n';
import { ORG_TYPES, type OrgType } from '@ss/sdk';
import { useActionState, useState } from 'react';
import type { FormState } from '@/lib/forms';
import { parentsForType, type ParentOption } from '@/lib/parents';
import { FormSelect } from './FormSelect';

interface Props {
  locale: Locale;
  action: (state: FormState, form: FormData) => Promise<FormState>;
  /** Orgs the user may attach a child to (see lib/parents.ts). */
  parents: ParentOption[];
  countries: { code: string; name: string }[];
}

export function OrgForm({ locale, action, parents, countries }: Props) {
  const t = createTranslator(locale);
  const [state, formAction, pending] = useActionState(action, {});
  const [type, setType] = useState<OrgType>('LEAGUE');
  const parentOptions = parentsForType(type, parents);
  // After a failed save the form shows what was posted.
  const typed = state.values;
  // A parent belongs to the type it was chosen for: another type starts at "None".
  const parentId = (typed?.type === type && typed.parentId) || '';

  return (
    <form action={formAction} className="flex flex-col gap-4" noValidate>
      {state.error && (
        <p role="alert" className="alert">
          {t(state.error)}
        </p>
      )}
      <label className="field">
        {t('orgs.typeLabel')}
        <FormSelect
          name="type"
          defaultValue={typed?.type ?? 'LEAGUE'}
          onChange={(e) => setType(e.target.value as OrgType)}
          required
        >
          {ORG_TYPES.map((type) => (
            <option key={type} value={type}>
              {t(`orgs.type.${type}`)}
            </option>
          ))}
        </FormSelect>
      </label>
      <label className="field">
        {t('orgs.name')}
        <input
          className="input"
          name="name"
          required
          maxLength={120}
          defaultValue={typed?.name ?? ''}
        />
      </label>
      <label className="field">
        {t('orgs.slug')}
        <input
          className="input"
          name="slug"
          required
          defaultValue={typed?.slug ?? ''}
          minLength={3}
          maxLength={40}
          pattern="[a-z0-9\-]{3,40}"
          aria-describedby="slug-hint"
          autoCapitalize="none"
          spellCheck={false}
        />
        <span id="slug-hint" className="text-xs font-normal text-slate-500">
          {t('orgs.slugHint')}
        </span>
      </label>
      <label className="field">
        {t('orgs.country')}
        <FormSelect name="countryCode" defaultValue={typed?.countryCode ?? 'ZW'} required>
          {countries.map((c) => (
            <option key={c.code} value={c.code}>
              {c.name}
            </option>
          ))}
        </FormSelect>
      </label>
      {type !== 'FEDERATION' && (
        <label className="field">
          {t('orgs.parent')}
          {/* Keyed by type: changing the type resets the choice to "None". */}
          <FormSelect key={type} name="parentId" defaultValue={parentId}>
            <option value="">{t('orgs.parentNone')}</option>
            {parentOptions.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </FormSelect>
        </label>
      )}
      <button type="submit" className="btn" disabled={pending}>
        {t('orgs.create')}
      </button>
    </form>
  );
}
