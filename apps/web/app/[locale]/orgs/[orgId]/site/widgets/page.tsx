import { validateSlug } from '@ss/core';
import type { PublicCompetition, PublicSite, PublicTeamRef } from '@ss/sdk';
import Link from 'next/link';
import { Breadcrumb } from '@/components/Breadcrumb';
import { WidgetBuilder } from '@/components/WidgetBuilder';
import { serverApi } from '@/lib/api';
import { isWidget, WIDGETS, type Widget } from '@/lib/embed';
import { siteUrl } from '@/lib/env';
import { orLogin } from '@/lib/guard';
import { localeParams, siteText } from '@/lib/i18n';
import { findItem, findSite, siteApi } from '@/lib/public-api';
import { one, type SearchParams } from '@/lib/site-query';
import { teamLabels } from '@/lib/team-names';
import { loadOrg } from '@/lib/workspace';

interface PublicData {
  site: PublicSite;
  competitions: PublicCompetition[];
  teams: PublicTeamRef[];
}

/** What the builder needs, or null when the site is not public (any more). */
async function publicData(slug: string): Promise<PublicData | 'failed' | null> {
  const api = siteApi(slug);
  try {
    const site = await findSite(slug);
    if (!site) return null;
    const lists = await findItem(Promise.all([api.competitions(), api.teams()]));
    return lists && { site, competitions: lists[0], teams: lists[1] };
  } catch (err) {
    console.error(`[site] ${slug}: no widgets page`, err);
    return 'failed';
  }
}

export default async function WidgetsPage({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string; orgId: string }>;
  searchParams: SearchParams;
}) {
  const { locale, t } = await localeParams(params);
  const org = await loadOrg(locale, (await params).orgId);
  const api = await serverApi();
  const { published } = await orLogin(locale, () => api.site.get(org.id));
  const website = `/${locale}/orgs/${org.id}/site`;
  // The public data, as the widgets see it: only what is in it can be shown.
  const data = published && validateSlug(org.slug) === 'ok' ? await publicData(org.slug) : null;

  return (
    <section className="flex flex-col gap-4">
      <Breadcrumb
        label={t('common.breadcrumb')}
        items={[{ label: t('site.title'), href: website }, { label: t('widgets.title') }]}
      />
      <h2 className="text-lg font-semibold">{t('widgets.title')}</h2>
      <p className="text-sm text-slate-600">{t('widgets.intro')}</p>
      {data === 'failed' ? (
        <p role="alert" className="alert">
          {t('public.incomplete')}
        </p>
      ) : data ? (
        await builder(data)
      ) : (
        <p className="text-sm">
          {t('widgets.unpublished')}{' '}
          <Link className="text-emerald-800 underline" href={website}>
            {t('widgets.toWebsite')}
          </Link>
        </p>
      )}
    </section>
  );

  async function builder({ site, competitions, teams }: PublicData) {
    const query = await searchParams;
    const divisions = competitions.flatMap((competition) =>
      competition.seasons
        .filter((season) => season.divisions.length > 0)
        .map((season) => ({
          label: `${competition.name} · ${season.name}`,
          options: season.divisions,
        })),
    );
    const names = teamLabels(teams, t);
    const [widget, division, team] = [one(query.widget), one(query.division), one(query.team)];
    // The title is for the visitors of the other website, so in the site's language.
    const { t: siteT } = siteText(site);
    const titles = Object.fromEntries(
      WIDGETS.map((name) => [
        name,
        siteT('embed.title', { widget: siteT(`embed.${name}`), name: org.name }),
      ]),
    ) as Record<Widget, string>;
    return (
      <WidgetBuilder
        locale={locale}
        siteUrl={siteUrl(org.slug)}
        divisions={divisions}
        teams={teams.map(({ id, name }) => ({ id, name: names.get(id) ?? name }))}
        titles={titles}
        initial={{
          widget: widget && isWidget(widget) ? widget : 'table',
          division:
            divisions.flatMap((group) => group.options).find((d) => d.id === division)?.id ?? '',
          team: teams.find((candidate) => candidate.id === team)?.id ?? '',
        }}
      />
    );
  }
}
