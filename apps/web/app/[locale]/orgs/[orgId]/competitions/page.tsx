import Link from 'next/link';
import { serverApi } from '@/lib/api';
import { orLogin } from '@/lib/guard';
import { localeParams } from '@/lib/i18n';
import { canManage, loadOrg } from '@/lib/workspace';

export default async function CompetitionsPage({
  params,
}: {
  params: Promise<{ locale: string; orgId: string }>;
}) {
  const { locale, t } = await localeParams(params);
  const org = await loadOrg(locale, (await params).orgId);
  const base = `/${locale}/orgs/${org.id}/competitions`;

  const api = await serverApi();
  const [competitions, sports] = await orLogin(locale, () =>
    Promise.all([api.competitions.list(org.id), api.sports.list()]),
  );
  const sportName = (key: string) => {
    const sport = sports.find((s) => s.key === key);
    return sport ? t(sport.nameKey) : key;
  };

  return (
    <section className="flex flex-col gap-4">
      <div className="flex items-center justify-between gap-4">
        <h2 id="competitions-heading" className="text-lg font-semibold">
          {t('competitions.title')}
        </h2>
        {canManage(org.roles) && (
          <Link className="btn" href={`${base}/new`}>
            {t('competitions.new')}
          </Link>
        )}
      </div>
      {competitions.length === 0 ? (
        <p className="text-slate-600">{t('competitions.empty')}</p>
      ) : (
        <ul
          aria-labelledby="competitions-heading"
          className="divide-y divide-slate-200 rounded-lg border border-slate-200 bg-white"
        >
          {competitions.map((competition) => (
            <li key={competition.id} className="flex flex-col px-4 py-3">
              <Link
                className="font-medium text-emerald-800 underline"
                href={`${base}/${competition.id}`}
              >
                {competition.name}
              </Link>
              <span className="text-sm text-slate-500">{sportName(competition.sport)}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
