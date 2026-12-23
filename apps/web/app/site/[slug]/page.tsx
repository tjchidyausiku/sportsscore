import type { PublicCompetition, PublicSite, PublicStandings } from '@ss/sdk';
import type { ReactNode } from 'react';
import { FixtureList } from '@/components/site/FixtureList';
import { StandingsTable } from '@/components/site/StandingsTable';
import { mailtoHref, telHref } from '@/lib/contact';
import { siteText } from '@/lib/i18n';
import { loadSite, siteApi } from '@/lib/public-api';

const MATCHES = 5;
const TABLE_ROWS = 5;
const POSTS = 3;

/** The first division of a competition's current season, in the API's order. */
function firstCurrentDivision(competitions: PublicCompetition[]): string | undefined {
  return competitions
    .flatMap((c) => c.seasons)
    .filter((s) => s.current)
    .flatMap((s) => s.divisions)[0]?.id;
}

/** The top of the first current division's table, or null when it has no table yet. */
async function topOfTable(slug: string): Promise<PublicStandings | null> {
  const api = siteApi(slug);
  const divisionId = firstCurrentDivision(await api.competitions());
  if (!divisionId) return null;
  const standings = await api.standings(divisionId);
  const { tables } = standings;
  if (!tables || tables.overall.length === 0) return null;
  return { ...standings, tables: { ...tables, overall: tables.overall.slice(0, TABLE_ROWS) } };
}

function Section({
  id,
  title,
  more,
  children,
}: {
  id: string;
  title: string;
  more?: { href: string; label: string };
  children: ReactNode;
}) {
  return (
    <section
      aria-labelledby={id}
      className="flex min-w-0 flex-col gap-4 rounded-xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 border-b-4 border-(--brand) pb-2">
        <h2 id={id} className="text-lg font-bold">
          {title}
        </h2>
        {more && (
          <a href={more.href} className="text-sm font-medium underline underline-offset-4">
            {more.label}
          </a>
        )}
      </div>
      {children}
    </section>
  );
}

/** Social links the site has set; anything but https is not a link to follow. */
function socialLinks(site: PublicSite) {
  return (['facebook', 'instagram', 'x', 'youtube'] as const).flatMap((name) => {
    const href = site.links[name];
    return href?.startsWith('https://') ? [{ name, href }] : [];
  });
}

const COLUMNS = ['', '', 'md:grid-cols-2', 'md:grid-cols-2 lg:grid-cols-3'];

export default async function SiteHomePage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const site = await loadSite(slug);
  const { locale, t } = siteText(site);
  const { timezone } = site;
  const api = siteApi(slug);

  // One part that fails is left out; the rest of the page still shows.
  let failed = false;
  const part = async <T,>(name: string, load: Promise<T>): Promise<T | null> => {
    try {
      return await load;
    } catch (err) {
      failed = true;
      console.error(`[site] ${slug}: ${name} left out of the home page`, err);
      return null;
    }
  };
  const [upcoming, results, standings, news] = await Promise.all([
    part('next matches', api.fixtures({ view: 'upcoming', limit: MATCHES })),
    part('latest results', api.fixtures({ view: 'results', limit: MATCHES })),
    part('table', topOfTable(slug)),
    part('news', api.news({ limit: POSTS })),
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
  const newsDate = new Intl.DateTimeFormat(locale, { timeZone: timezone, dateStyle: 'medium' });

  return (
    <div className="flex flex-col gap-6">
      <h1 className="sr-only">{site.name}</h1>

      {sport === 0 && posts.length === 0 && (
        <p className="rounded-xl border border-slate-200 bg-white px-4 py-10 text-center text-slate-700 shadow-sm">
          {t(failed ? 'public.incomplete' : 'public.comingSoon')}
        </p>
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
              <li key={post.slug} className="flex min-w-0 flex-col gap-1 [overflow-wrap:anywhere]">
                <time dateTime={post.publishedAt} className="text-xs text-slate-600">
                  {newsDate.format(new Date(post.publishedAt))}
                </time>
                <h3 className="font-semibold">
                  <a
                    href={`/news/${encodeURIComponent(post.slug)}`}
                    className="underline decoration-slate-300 underline-offset-4 hover:decoration-current"
                  >
                    {post.title}
                  </a>
                </h3>
                <p className="text-sm text-slate-700">{post.excerpt}</p>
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
