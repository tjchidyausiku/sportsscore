import type { Metadata } from 'next';
import { Crest } from '@/components/site/Crest';
import { Notice } from '@/components/site/Notice';
import { siteText } from '@/lib/i18n';
import { loadSite, siteApi } from '@/lib/public-api';
import { pageMetadata } from '@/lib/site-metadata';
import { pageParts } from '@/lib/site-parts';
import { sportName } from '@/lib/sport-text';
import { teamDetail } from '@/lib/team-names';

type Params = Promise<{ slug: string }>;

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const site = await loadSite((await params).slug);
  const { t } = siteText(site);
  return pageMetadata(site, {
    title: t('public.teams'),
    description: t('public.description.teams', { name: site.name }),
    path: '/teams',
  });
}

export default async function TeamsPage({ params }: { params: Params }) {
  const { slug } = await params;
  const { t } = siteText(await loadSite(slug));
  const teams = await pageParts(slug, 'teams').load('teams', siteApi(slug).teams());

  return (
    <div className="flex flex-col gap-6">
      <h1 className="text-2xl font-bold sm:text-3xl">{t('public.teams')}</h1>
      {(!teams || teams.length === 0) && (
        <Notice>{t(teams ? 'public.noTeams' : 'public.incomplete')}</Notice>
      )}
      {teams && teams.length > 0 && (
        <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {teams.map((team) => (
            <li key={team.id} className="min-w-0">
              <a
                href={`/teams/${encodeURIComponent(team.id)}`}
                className="flex h-full items-center gap-3 rounded-xl border border-slate-200 bg-white p-4 shadow-sm hover:border-slate-400"
              >
                <Crest name={team.name} logoUrl={team.logoUrl} className="h-12 w-12 text-sm" />
                <span className="flex min-w-0 flex-col [overflow-wrap:anywhere]">
                  <span className="font-semibold">{team.name}</span>
                  {/* Always there, so teams of one name can be told apart. */}
                  <span className="text-sm text-slate-600">
                    {[sportName(team.sport, t), teamDetail(team, t)].filter(Boolean).join(' · ')}
                  </span>
                </span>
              </a>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
