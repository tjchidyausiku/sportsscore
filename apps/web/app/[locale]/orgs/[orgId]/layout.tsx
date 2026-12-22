import Link from 'next/link';
import type { ReactNode } from 'react';
import { WorkspaceNav, type NavItem } from '@/components/WorkspaceNav';
import { localeParams } from '@/lib/i18n';
import { loadOrg } from '@/lib/workspace';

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
  const soon = t('workspace.comingSoon');
  const items: NavItem[] = [
    { key: 'overview', href: base, ready: true },
    { key: 'teams', href: `${base}/teams`, ready: true },
    { key: 'players', href: `${base}/players`, ready: true },
    { key: 'venues', href: `${base}/venues`, ready: true },
    // Its pages arrive with the competitions work: shown now, linked then.
    { key: 'competitions', href: `${base}/competitions`, ready: false },
  ].map((item) => ({ ...item, label: t(`workspace.nav.${item.key}`), soon }));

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
