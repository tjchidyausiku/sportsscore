import { formatInZone } from '@ss/core';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { serverApi } from '@/lib/api';
import { orLogin } from '@/lib/guard';
import { localeParams } from '@/lib/i18n';
import { waitsFor } from '@/lib/waiting';
import { canManage, loadOrg } from '@/lib/workspace';

/** The results that nobody has confirmed, for admins: what each one waits for. */
export default async function WaitingPage({
  params,
}: {
  params: Promise<{ locale: string; orgId: string }>;
}) {
  const { locale, t } = await localeParams(params);
  const org = await loadOrg(locale, (await params).orgId);
  const base = `/${locale}/orgs/${org.id}`;
  if (!canManage(org.roles)) redirect(base);
  const api = await serverApi();
  const { items, more } = await orLogin(locale, () => api.scoring.waiting(org.id));
  return (
    <section className="flex max-w-3xl flex-col gap-4">
      <h2 className="text-lg font-semibold">{t('waiting.title')}</h2>
      {items.length === 0 ? (
        <p className="text-slate-600">{t('waiting.none')}</p>
      ) : (
        <>
          <p className="text-slate-600">{t('waiting.intro')}</p>
          <ul className="flex flex-col divide-y divide-slate-200">
            {items.map((match) => {
              const { home, away, homeResult, awayResult } = match;
              const about = [
                formatInZone(new Date(match.kickoffAt), org.timezone),
                match.competitionName,
                match.divisionName,
              ];
              return (
                <li
                  key={match.id}
                  className="flex flex-col gap-1 py-4 [overflow-wrap:anywhere] first:pt-0"
                >
                  <Link
                    className="font-semibold text-emerald-800 underline"
                    href={`${base}/fixtures/${match.id}`}
                  >
                    {homeResult && awayResult
                      ? `${home.name} ${t('fixtures.score', { home: homeResult.score, away: awayResult.score })} ${away.name}`
                      : t('fixtures.versus', { home: home.name, away: away.name })}
                  </Link>
                  <span className="text-sm text-slate-600">{about.join(' · ')}</span>
                  <ul className="flex list-disc flex-col gap-1 pl-5 text-sm">
                    {waitsFor(match, { home: home.name, away: away.name }, t).map((text) => (
                      <li key={text}>{text}</li>
                    ))}
                  </ul>
                </li>
              );
            })}
          </ul>
          {more && <p className="text-slate-600">{t('waiting.more')}</p>}
        </>
      )}
    </section>
  );
}
