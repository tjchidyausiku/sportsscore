import Link from 'next/link';
import { serverApi } from '@/lib/api';
import { orLogin } from '@/lib/guard';
import { localeParams } from '@/lib/i18n';
import { canManage, loadOrg } from '@/lib/workspace';

type Query = { q?: string | string[]; cursor?: string | string[]; archived?: string | string[] };

const first = (value: string | string[] | undefined): string | undefined =>
  Array.isArray(value) ? value[0] : value;

export default async function PlayersPage({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string; orgId: string }>;
  searchParams: Promise<Query>;
}) {
  const { locale, t } = await localeParams(params);
  const org = await loadOrg(locale, (await params).orgId);
  const query = await searchParams;
  const q = first(query.q)?.trim() || undefined;
  // Opaque: handed back to the API exactly as it came.
  const cursor = first(query.cursor) || undefined;
  const archived = first(query.archived) === '1';
  const manage = canManage(org.roles);
  const base = `/${locale}/orgs/${org.id}/players`;
  /** This page's URL for a search, cursor and archived switch; the cursor only means something for one search. */
  const link = (over: { cursor?: string; archived?: boolean }) => {
    const search = new URLSearchParams();
    if (q) search.set('q', q);
    if ((over.archived ?? archived) === true) search.set('archived', '1');
    if (over.cursor) search.set('cursor', over.cursor);
    const qs = search.toString();
    return qs ? `${base}?${qs}` : base;
  };

  const api = await serverApi();
  const page = await orLogin(locale, () =>
    api.players.list(org.id, { q, cursor, includeArchived: archived || undefined }),
  );

  return (
    <section className="flex flex-col gap-4">
      <div className="flex items-center justify-between gap-4">
        <h2 id="players-heading" className="text-lg font-semibold">
          {t('players.title')}
        </h2>
        <div className="flex items-center gap-3">
          <Link className="text-sm text-emerald-800 underline" href={link({ archived: !archived })}>
            {archived ? t('common.hideArchived') : t('common.showArchived')}
          </Link>
          {manage && (
            <Link className="btn" href={`${base}/new`}>
              {t('players.new')}
            </Link>
          )}
        </div>
      </div>

      <form action={base} method="get" role="search" className="flex gap-2">
        <input
          className="input flex-1"
          type="search"
          name="q"
          defaultValue={q ?? ''}
          aria-label={t('players.searchLabel')}
          placeholder={t('players.searchLabel')}
          maxLength={100}
        />
        {archived && <input type="hidden" name="archived" value="1" />}
        <button type="submit" className="btn">
          {t('common.search')}
        </button>
      </form>

      {page.items.length === 0 ? (
        <p className="text-slate-600">{q ? t('players.noMatches') : t('players.empty')}</p>
      ) : (
        <ul
          aria-labelledby="players-heading"
          className="divide-y divide-slate-200 rounded-lg border border-slate-200 bg-white"
        >
          {page.items.map((player) => (
            <li key={player.id} className="flex items-center justify-between gap-4 px-4 py-3">
              <div className="flex flex-col">
                <Link
                  className="font-medium text-emerald-800 underline"
                  href={`${base}/${player.id}`}
                >
                  {player.firstName} {player.lastName}
                </Link>
                {player.displayName && (
                  <span className="text-sm text-slate-500">
                    {t('players.knownAs', { name: player.displayName })}
                  </span>
                )}
              </div>
              {player.archivedAt && (
                <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-700">
                  {t('common.archived')}
                </span>
              )}
            </li>
          ))}
        </ul>
      )}

      <div className="flex items-center justify-between text-sm">
        {cursor ? (
          <Link className="text-emerald-800 underline" href={link({})}>
            {t('players.firstPage')}
          </Link>
        ) : (
          <span />
        )}
        {page.nextCursor && (
          <Link className="text-emerald-800 underline" href={link({ cursor: page.nextCursor })}>
            {t('players.nextPage')}
          </Link>
        )}
      </div>
    </section>
  );
}
