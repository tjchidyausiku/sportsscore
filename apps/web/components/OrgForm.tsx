'use client';

import { createTranslator, type Locale } from '@ss/i18n';
import { ORG_TYPES, type OrgType } from '@ss/sdk';
import { useActionState, useState } from 'react';
import type { CreateOrgState } from '@/app/[locale]/orgs/new/actions';
import { parentsForType, type ParentOption } from '@/lib/parents';

interface Props {
  locale: Locale;
  action: (state: CreateOrgState, form: FormData) => Promise<CreateOrgState>;
  /** Orgs the user may attach a child to (see lib/parents.ts). */
  parents: ParentOption[];
  countries: { code: string; name: string }[];
}

export function OrgForm({ locale, action, parents, countries }: Props) {
  const t = createTranslator(locale);
  const [state, formAction, pending] = useActionState(action, {});
  const [type, setType] = useState<OrgType>('LEAGUE');
  const parentOptions = parentsForType(type, parents);

  return (
    <form action={formAction} className="flex flex-col gap-4" noValidate>
      {state.error && (
        <p role="alert" className="alert">
          {t(state.error)}
        </p>
      )}
      <label className="field">
        {t('orgs.typeLabel')}
        <select
          className="input"
          name="type"
          value={type}
          onChange={(e) => setType(e.target.value as OrgType)}
          required
        >
          {ORG_TYPES.map((type) => (
            <option key={type} value={type}>
              {t(`orgs.type.${type}`)}
            </option>
          ))}
        </select>
      </label>
      <label className="field">
        {t('orgs.name')}
        <input className="input" name="name" required maxLength={120} />
      </label>
      <label className="field">
        {t('orgs.slug')}
        <input
          className="input"
          name="slug"
          required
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
        <select className="input" name="countryCode" defaultValue="ZW" required>
          {countries.map((c) => (
            <option key={c.code} value={c.code}>
              {c.name}
            </option>
          ))}
        </select>
      </label>
      {type !== 'FEDERATION' && (
        <label className="field">
          {t('orgs.parent')}
          {/* Keyed by type: changing the type resets the choice to "None". */}
          <select key={type} className="input" name="parentId" defaultValue="">
            <option value="">{t('orgs.parentNone')}</option>
            {parentOptions.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
      )}
      <button type="submit" className="btn" disabled={pending}>
        {t('orgs.create')}
      </button>
    </form>
  );
}
