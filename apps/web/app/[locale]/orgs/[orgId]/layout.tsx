import Link from 'next/link';
import type { ReactNode } from 'react';
import { WorkspaceNav, type NavItem } from '@/components/WorkspaceNav';
import { localeParams } from '@/lib/i18n';
import { canManage, canSeePeople, loadOrg } from '@/lib/workspace';

export default async function OrgWorkspaceLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ locale: string; orgId: string }>;
}) {
  const { locale, t } = await localeParams(params);
  const org = await loadOrg(locale, (await params).orgId);
  const base = `/${locale}/orgs/${org.id}`;
  const items: NavItem[] = [
    { key: 'overview', href: base },
    { key: 'teams', href: `${base}/teams` },
    { key: 'players', href: `${base}/players` },
    { key: 'venues', href: `${base}/venues` },
    {
      key: 'competitions',
      href: `${base}/competitions`,
      // Seasons, divisions and fixtures are reached through a competition.
      also: [`${base}/seasons`, `${base}/divisions`, `${base}/fixtures`],
    },
    ...(canManage(org.roles)
      ? [
          { key: 'officials', href: `${base}/officials` },
          { key: 'waiting', href: `${base}/waiting` },
        ]
      : []),
    ...(canSeePeople(org.roles) ? [{ key: 'people', href: `${base}/people` }] : []),
    { key: 'website', href: `${base}/site` },
  ].map((item) => ({ ...item, label: t(`workspace.nav.${item.key}`) }));

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-1">
        <Link className="text-sm text-emerald-800 underline" href={`/${locale}/dashboard`}>
          {t('workspace.back')}
        </Link>
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="text-2xl font-semibold">{org.name}</h1>
          <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-xs font-medium text-emerald-800">
            {t(`orgs.type.${org.type}`)}
          </span>
        </div>
      </div>
      <WorkspaceNav items={items} label={t('workspace.nav.label')} />
      {children}
    </div>
  );
}
