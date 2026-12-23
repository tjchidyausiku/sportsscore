import type { PublicSite, PublicStandings } from '@ss/sdk';
import type { Metadata } from 'next';
import { FixtureList } from '@/components/site/FixtureList';
import { NewsItem } from '@/components/site/NewsItem';
import { Notice } from '@/components/site/Notice';
import { Section } from '@/components/site/Section';
import { StandingsTable } from '@/components/site/StandingsTable';
import { mailtoHref, telHref } from '@/lib/contact';
import { siteText } from '@/lib/i18n';
import { loadSite, siteApi } from '@/lib/public-api';
import { siteDates } from '@/lib/site-dates';
import { currentDivisions } from '@/lib/site-divisions';
import { pageMetadata } from '@/lib/site-metadata';
import { pageParts } from '@/lib/site-parts';

const MATCHES = 5;
const TABLE_ROWS = 5;
const POSTS = 3;

/** The top of the first current division's table, or null when it has no table yet. */
async function topOfTable(slug: string): Promise<PublicStandings | null> {
  const api = siteApi(slug);
  const divisionId = currentDivisions(await api.competitions())[0]?.division.id;
  if (!divisionId) return null;
  const standings = await api.standings(divisionId);
  const { tables } = standings;
  if (!tables || tables.overall.length === 0) return null;
  return { ...standings, tables: { ...tables, overall: tables.overall.slice(0, TABLE_ROWS) } };
}

/** Social links the site has set; anything but https is not a link to follow. */
function socialLinks(site: PublicSite) {
  return (['facebook', 'instagram', 'x', 'youtube'] as const).flatMap((name) => {
    const href = site.links[name];
    return href?.startsWith('https://') ? [{ name, href }] : [];
  });
}

const COLUMNS = ['', '', 'md:grid-cols-2', 'md:grid-cols-2 lg:grid-cols-3'];

type Params = Promise<{ slug: string }>;

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const site = await loadSite((await params).slug);
  const { t } = siteText(site);
  return pageMetadata(site, {
    description: site.tagline ?? site.about ?? t('public.description.home', { name: site.name }),
    path: '/',
  });
}

export default async function SiteHomePage({ params }: { params: Params }) {
  const { slug } = await params;
  const site = await loadSite(slug);
  const { locale, t } = siteText(site);
  const { timezone } = site;
  const api = siteApi(slug);

  const parts = pageParts(slug, 'home');
  const [upcoming, results, standings, news] = await Promise.all([
    parts.load('next matches', api.fixtures({ view: 'upcoming', limit: MATCHES })),
    parts.load('latest results', api.fixtures({ view: 'results', limit: MATCHES })),
    parts.load('table', topOfTable(slug)),
    parts.load('news', api.news({ limit: POSTS })),
  ]);
  const next = upcoming?.items ?? [];
  const latest = results?.items ?? [];
  const posts = news?.items ?? [];
  const sport = [next.length > 0, latest.length > 0, standings !== null].filter(Boolean).length;

  const links = socialLinks(site);
  const { about, contactEmail, contactPhone } = site;
  const dial = contactPhone && telHref(contactPhone);
  const hasContact = Boolean(contactEmail || contactPhone || links.length > 0);
  const link = 'font-medium underline underline-offset-4 [overflow-wrap:anywhere]';
  const dates = siteDates(locale, timezone);

  return (
    <div className="flex flex-col gap-6">
      <h1 className="sr-only">{site.name}</h1>

      {sport === 0 && posts.length === 0 && (
        <Notice>{t(parts.failed() ? 'public.incomplete' : 'public.comingSoon')}</Notice>
      )}

      {sport > 0 && (
        <div className={`grid items-start gap-6 ${COLUMNS[sport]}`}>
          {next.length > 0 && (
            <Section
              id="next-matches"
              title={t('public.nextMatches')}
              more={{ href: '/fixtures', label: t('public.allFixtures') }}
            >
              <FixtureList fixtures={next} timezone={timezone} locale={locale} t={t} />
            </Section>
          )}
          {latest.length > 0 && (
            <Section
              id="latest-results"
              title={t('public.latestResults')}
              more={{ href: '/results', label: t('public.allResults') }}
            >
              <FixtureList fixtures={latest} timezone={timezone} locale={locale} t={t} />
            </Section>
          )}
          {standings && (
            <Section
              id="table"
              title={t('public.table')}
              more={{ href: '/tables', label: t('public.allTables') }}
            >
              <p className="text-sm text-slate-600 [overflow-wrap:anywhere]">
                {standings.division.competitionName} · {standings.division.name}
              </p>
              <StandingsTable standings={standings} view="overall" compact t={t} />
            </Section>
          )}
        </div>
      )}
      {(next.length > 0 || latest.length > 0) && (
        <p className="text-sm text-slate-600">{t('fixtures.timezoneHint', { timezone })}</p>
      )}

      {posts.length > 0 && (
        <Section
          id="news"
          title={t('public.news')}
          more={{ href: '/news', label: t('public.allNews') }}
        >
          <ul className={`grid gap-6 ${COLUMNS[posts.length]}`}>
            {posts.map((post) => (
              <li key={post.slug} className="min-w-0">
                <NewsItem post={post} day={dates.day(post.publishedAt)} heading="h3" />
              </li>
            ))}
          </ul>
        </Section>
      )}

      {(about || hasContact) && (
        <div className={`grid items-start gap-6 ${about && hasContact ? 'md:grid-cols-2' : ''}`}>
          {about && (
            <Section id="about" title={t('public.about')}>
              <p className="whitespace-pre-line text-slate-700 [overflow-wrap:anywhere]">{about}</p>
            </Section>
          )}
          {hasContact && (
            <Section id="contact" title={t('public.contact')}>
              <dl className="flex flex-col gap-3 text-sm">
                {contactEmail && (
                  <div>
                    <dt className="text-slate-600">{t('public.email')}</dt>
                    <dd>
                      <a href={mailtoHref(contactEmail)} className={link}>
                        {contactEmail}
                      </a>
                    </dd>
                  </div>
                )}
                {contactPhone && (
                  <div>
                    <dt className="text-slate-600">{t('public.phone')}</dt>
                    <dd className="[overflow-wrap:anywhere]">
                      {dial ? (
                        <a href={dial} className={link}>
                          {contactPhone}
                        </a>
                      ) : (
                        contactPhone
                      )}
                    </dd>
                  </div>
                )}
                {links.length > 0 && (
                  <div>
                    <dt className="text-slate-600">{t('public.follow')}</dt>
                    <dd className="flex flex-wrap gap-x-4 gap-y-1">
                      {links.map(({ name, href }) => (
                        <a key={name} href={href} rel="noopener noreferrer" className={link}>
                          {t(`public.link.${name}`)}
                        </a>
                      ))}
                    </dd>
                  </div>
                )}
              </dl>
            </Section>
          )}
        </div>
      )}
    </div>
  );
}
