import { isHexColour, validateSlug } from '@ss/core';
import Link from 'next/link';
import { ActionButton } from '@/components/ActionButton';
import { LogoForm } from '@/components/LogoForm';
import { SiteForm } from '@/components/SiteForm';
import { serverApi } from '@/lib/api';
import { siteUrl } from '@/lib/env';
import { orLogin } from '@/lib/guard';
import { localeParams } from '@/lib/i18n';
import { SITE_TEXT_FIELD_NAMES } from '@/lib/site-fields';
import { canManage, loadOrg } from '@/lib/workspace';
import { publishSite, removeSiteLogo, setSiteLogo, unpublishSite, updateSite } from './actions';

export default async function SitePage({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string; orgId: string }>;
  searchParams: Promise<{ unpublish?: string | string[] }>;
}) {
  const { locale, t } = await localeParams(params);
  const org = await loadOrg(locale, (await params).orgId);
  const manage = canManage(org.roles);
  const api = await serverApi();
  const site = await orLogin(locale, () => api.site.get(org.id));
  const here = `/${locale}/orgs/${org.id}/site`;
  // An organisation older than a reserved word may have a slug that is no longer allowed.
  const address = validateSlug(org.slug) === 'ok' ? siteUrl(org.slug) : null;
  const confirming = manage && site.published && (await searchParams).unpublish === '1';
  const logoAlt = t('site.logo.alt', { name: org.name });

  return (
    <div className="flex max-w-xl flex-col gap-8">
      <h2 className="text-lg font-semibold">{t('site.title')}</h2>

      <section aria-labelledby="publishing-heading" className="flex flex-col items-start gap-3">
        <h3 id="publishing-heading" className="font-medium">
          {t('site.publishing')}
        </h3>
        <p className="text-sm font-medium">
          {t(site.published ? 'site.published' : 'site.unpublished')}
        </p>
        {address ? (
          <p className="text-sm">
            {t('site.address')}{' '}
            <a className="break-all text-emerald-800 underline" href={address}>
              {address}
            </a>
          </p>
        ) : (
          <p className="alert">{t('site.addressUnavailable')}</p>
        )}
        <p className="text-sm text-slate-600">{t('site.publishHint')}</p>
        {manage && !site.published && address && (
          <ActionButton
            locale={locale}
            action={publishSite.bind(null, locale, org.id)}
            label={t('site.publish')}
          />
        )}
        {manage && site.published && !confirming && (
          <Link className="btn-secondary" href={`${here}?unpublish=1`}>
            {t('site.unpublish')}
          </Link>
        )}
        {confirming && (
          <section
            aria-labelledby="unpublish-heading"
            className="flex flex-col gap-3 rounded-lg border border-red-200 bg-white p-4"
          >
            <h4 id="unpublish-heading" className="font-medium">
              {t('site.unpublishTitle')}
            </h4>
            <p className="text-sm text-slate-600">{t('site.unpublishWarning')}</p>
            <div className="flex flex-wrap items-start gap-3">
              <ActionButton
                locale={locale}
                action={unpublishSite.bind(null, locale, org.id)}
                label={t('site.unpublishConfirm')}
              />
              <Link className="btn-secondary" href={here}>
                {t('common.cancel')}
              </Link>
            </div>
          </section>
        )}
      </section>

      <section aria-labelledby="news-heading" className="flex flex-col items-start gap-2">
        <h3 id="news-heading" className="font-medium">
          {t('news.title')}
        </h3>
        <Link className="text-sm text-emerald-800 underline" href={`${here}/news`}>
          {t(manage ? 'news.manage' : 'news.view')}
        </Link>
      </section>

      <section aria-labelledby="widgets-heading" className="flex flex-col items-start gap-2">
        <h3 id="widgets-heading" className="font-medium">
          {t('widgets.title')}
        </h3>
        <p className="text-sm text-slate-600">{t('widgets.intro')}</p>
        <Link className="text-sm text-emerald-800 underline" href={`${here}/widgets`}>
          {t('widgets.open')}
        </Link>
      </section>

      <section aria-labelledby="logo-heading" className="flex flex-col gap-3">
        <h3 id="logo-heading" className="font-medium">
          {t('site.logo')}
        </h3>
        {manage ? (
          <LogoForm
            locale={locale}
            upload={setSiteLogo.bind(null, locale, org.id)}
            remove={removeSiteLogo.bind(null, locale, org.id)}
            url={site.logoUrl}
            alt={logoAlt}
            label={t('site.logo')}
            fileLabel={t('site.logo.file')}
            uploadLabel={t('site.logo.upload')}
            removeLabel={t('site.logo.remove')}
          />
        ) : site.logoUrl ? (
          <img
            src={site.logoUrl}
            alt={logoAlt}
            className="h-24 w-24 rounded-md border border-slate-200 bg-white object-contain"
          />
        ) : (
          <p className="text-sm text-slate-600">{t('site.logo.none')}</p>
        )}
      </section>

      <section aria-labelledby="settings-heading" className="flex flex-col gap-3">
        <h3 id="settings-heading" className="font-medium">
          {t('site.settings')}
        </h3>
        {manage ? (
          <SiteForm locale={locale} action={updateSite.bind(null, locale, org.id)} initial={site} />
        ) : (
          <dl className="flex flex-col gap-3 text-sm">
            <div>
              <dt className="text-slate-500">{t('site.showPlayers')}</dt>
              <dd>{t(site.showPlayers ? 'common.yes' : 'common.no')}</dd>
              <dd className="text-slate-600">{t('site.showPlayersHint')}</dd>
            </div>
            {SITE_TEXT_FIELD_NAMES.map((name) => {
              const value = site[name];
              return (
                <div key={name}>
                  <dt className="text-slate-500">{t(`site.field.${name}`)}</dt>
                  <dd className="flex items-center gap-2 whitespace-pre-wrap [overflow-wrap:anywhere]">
                    {name === 'primaryColor' && value && isHexColour(value) && (
                      <span
                        aria-hidden="true"
                        className="h-4 w-4 shrink-0 rounded border border-slate-300"
                        style={{ backgroundColor: value }}
                      />
                    )}
                    {value ?? t('site.notSet')}
                  </dd>
                </div>
              );
            })}
          </dl>
        )}
      </section>
    </div>
  );
}
