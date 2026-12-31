import {
  canGrantRole,
  ROLES,
  roleFitsOrgType,
  TEAM_ROLES,
  type Member,
  type Role,
  type TeamView,
} from '@ss/sdk';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { EntriesForm } from '@/components/EntriesForm';
import { InviteForm } from '@/components/InviteForm';
import { RemoveRole } from '@/components/RemoveRole';
import { serverApi } from '@/lib/api';
import { orLogin } from '@/lib/guard';
import { localeParams } from '@/lib/i18n';
import { teamDetail, teamLabels } from '@/lib/team-names';
import { canSeePeople, loadOrg } from '@/lib/workspace';
import { invitePerson, removeRole, saveMemberTeams } from './actions';

type Query = {
  edit?: string | string[];
  saved?: string | string[];
  sent?: string | string[];
};

const hasTeamRole = (roles: readonly Role[]) =>
  roles.some((r) => (TEAM_ROLES as readonly Role[]).includes(r));

export default async function PeoplePage({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string; orgId: string }>;
  searchParams: Promise<Query>;
}) {
  const { locale, t } = await localeParams(params);
  const org = await loadOrg(locale, (await params).orgId);
  if (!canSeePeople(org.roles)) redirect(`/${locale}/orgs/${org.id}`);
  const { edit, saved, sent } = await searchParams;
  const base = `/${locale}/orgs/${org.id}/people`;

  const api = await serverApi();
  const [me, members, teams, sports] = await orLogin(locale, () =>
    Promise.all([
      api.auth.me(),
      api.orgs.members(org.id),
      // Archived teams stay linked, so they have a name here too.
      api.teams.list(org.id, { includeArchived: true }),
      api.sports.list(),
    ]),
  );
  const labels = teamLabels(teams, t);
  const sportNames = new Map(sports.map((s) => [s.key, t(s.nameKey)]));
  /** The active teams, and the archived ones among `linked`. */
  const choices = (linked: readonly string[]) =>
    teams
      .filter((team) => team.archivedAt === null || linked.includes(team.id))
      .map((team: TeamView) => ({
        id: team.id,
        name: team.name,
        detail: [sportNames.get(team.sport) ?? team.sport, teamDetail(team, t)].join(' · '),
        entered: linked.includes(team.id),
        archived: team.archivedAt !== null,
      }));

  const owners = members.filter((m) => m.roles.includes('OWNER')).length;
  /** Not the last owner's role, nor the admin role that lets the user see this page. */
  const removable = (member: Member, role: Role) =>
    canGrantRole(org.roles, role) &&
    !(role === 'OWNER' && owners === 1) &&
    !(member.userId === me.id && canSeePeople([role]));
  const grantable = ROLES.filter(
    (role) => canGrantRole(org.roles, role) && roleFitsOrgType(role, org.type),
  );
  const notice = saved === '1' ? t('common.saved') : sent === '1' ? t('people.sent') : null;

  return (
    <div className="flex flex-col gap-8">
      <section className="flex flex-col gap-4">
        <h2 id="people-heading" className="text-lg font-semibold">
          {t('people.title')}
        </h2>
        <p className="text-sm text-slate-600">{t('people.intro')}</p>
        {notice && (
          <p role="status" className="text-sm text-emerald-800">
            {notice}
          </p>
        )}
        <ul
          aria-labelledby="people-heading"
          className="divide-y divide-slate-200 rounded-lg border border-slate-200 bg-white"
        >
          {members.map((member) => {
            const name = member.displayName;
            const linkable = hasTeamRole(member.roles);
            const editing = linkable && edit === member.userId;
            return (
              <li key={member.userId} className="flex flex-col gap-3 px-4 py-3">
                <div className="flex flex-col">
                  <span className="font-medium">{name}</span>
                  <span className="text-sm break-all text-slate-500">{member.email}</span>
                </div>
                <div className="flex flex-col items-start gap-2">
                  {member.roles.map((role) => (
                    <div key={role} className="flex flex-wrap items-center gap-3">
                      <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-700">
                        {t(`roles.${role}`)}
                      </span>
                      {removable(member, role) && (
                        <RemoveRole
                          locale={locale}
                          action={removeRole.bind(null, locale, org.id, member.userId, role)}
                          role={t(`roles.${role}`)}
                          name={name}
                          cancelHref={base}
                        />
                      )}
                    </div>
                  ))}
                </div>
                {linkable && !editing && (
                  <div className="flex flex-wrap items-center gap-3 text-sm">
                    <span>
                      <span className="text-slate-500">{t('people.teams')}:</span>{' '}
                      {member.teamIds.length === 0
                        ? t('people.noTeams')
                        : member.teamIds.map((id) => labels.get(id) ?? id).join(', ')}
                    </span>
                    <Link
                      className="btn-secondary"
                      href={`${base}?edit=${member.userId}`}
                      aria-label={t('people.editTeamsFor', { name })}
                    >
                      {t('people.editTeams')}
                    </Link>
                  </div>
                )}
                {editing && (
                  <div className="flex flex-col gap-3">
                    <EntriesForm
                      locale={locale}
                      action={saveMemberTeams.bind(null, locale, org.id, member.userId)}
                      label={t('people.teamsOf', { name })}
                      empty={t('teams.empty')}
                      teams={choices(member.teamIds)}
                      saved={false}
                      hint={member.teamIds.length > 0 ? t('people.codesLeftTeams') : undefined}
                    />
                    <Link className="text-sm text-emerald-800 underline" href={base}>
                      {t('common.cancel')}
                    </Link>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      </section>
      <section className="flex max-w-xl flex-col gap-4">
        <h2 className="text-lg font-semibold">{t('people.invite')}</h2>
        <InviteForm
          locale={locale}
          action={invitePerson.bind(null, locale, org.id)}
          roles={grantable}
          defaultRole="TEAM_SCORER"
          teams={choices([])}
        />
      </section>
    </div>
  );
}
