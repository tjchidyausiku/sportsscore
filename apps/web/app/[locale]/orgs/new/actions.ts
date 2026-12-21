'use server';

import { isLocale } from '@ss/i18n';
import { ApiError, ORG_TYPES, type OrgType } from '@ss/sdk';
import { redirect } from 'next/navigation';
import { serverApi } from '@/lib/api';

export interface CreateOrgState {
  error?: string;
}

function field(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * Server Action. Next checks the Origin header against Host for every Server
 * Action POST, which (with SameSite=Lax cookies) covers CSRF here.
 */
export async function createOrg(
  locale: string,
  _prev: CreateOrgState,
  form: FormData,
): Promise<CreateOrgState> {
  const lang = isLocale(locale) ? locale : 'en';
  const type = field(form, 'type');
  if (!(ORG_TYPES as readonly string[]).includes(type)) return { error: 'errors.validation' };
  const parentId = field(form, 'parentId');

  const api = await serverApi({ canSetCookies: true });
  try {
    await api.orgs.create({
      type: type as OrgType,
      name: field(form, 'name'),
      slug: field(form, 'slug'),
      countryCode: field(form, 'countryCode'),
      ...(parentId ? { parentId } : {}),
    });
  } catch (err) {
    if (err instanceof ApiError) {
      if (err.status === 401) redirect(`/${lang}/login`);
      return { error: err.message };
    }
    throw err;
  }
  redirect(`/${lang}/dashboard`);
}
