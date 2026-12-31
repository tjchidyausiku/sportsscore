import { formatInZone, localParts } from '@ss/core';
import Link from 'next/link';
import { ActionButton } from '@/components/ActionButton';
import { Breadcrumb } from '@/components/Breadcrumb';
import { FieldsForm } from '@/components/FieldsForm';
import { MatchActionButton } from '@/components/MatchActionButton';
import { MatchCode } from '@/components/MatchCode';
import { MatchFlags } from '@/components/MatchFlags';
import { MatchOfficials } from '@/components/MatchOfficials';
import { MatchSignatures } from '@/components/MatchSignatures';
import { ResultForm } from '@/components/ResultForm';
import { Timeline } from '@/components/site/Timeline';
import { serverApi } from '@/lib/api';
import { loadDivision } from '@/lib/competitions';
import { acceptsResult, statusActions } from '@/lib/fixture-controls';
import { orLogin, orMissing } from '@/lib/guard';
import { localeParams } from '@/lib/i18n';
import { matchEvents } from '@/lib/match-events';
import { matchFlags } from '@/lib/match-flags';
import { recordersOf } from '@/lib/match-guard';
import { scorerText } from '@/lib/scorer-text';
import { seenResult } from '@/lib/seen-result';
import { teamLabels } from '@/lib/team-names';
import { canEnterResults, canGiveCodes, canManage, canSeeScoring, loadOrg } from '@/lib/workspace';
import {
  abandonMatch,
  appointOfficials,
  changeMatchCode,
  changeStatus,
  clearResult,
  confirmResult,
  decideFlag,
  rescheduleFixture,
  saveResult,
} from '../actions';

export default async function FixturePage({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string; orgId: string; fixtureId: string }>;
  searchParams: Promise<{ saved?: string | string[] }>;
}) {
  const { locale, t } = await localeParams(params);
  const { orgId, fixtureId } = await params;
  const org = await loadOrg(locale, orgId);
  const { saved } = await searchParams;
  const base = `/${locale}/orgs/${org.id}`;

  const api = await serverApi();
  const fixture = await orMissing(locale, () => api.fixtures.get(org.id, fixtureId));
  const { division, season, competition } = await loadDivision(
    api,
    locale,
    org.id,
    fixture.divisionId,
  );
  const manage = canManage(org.roles);
  const [sports, venues, entries, appointed, officials] = await orLogin(locale, () =>
    Promise.all([
      api.sports.list(),
      manage ? api.venues.list(org.id) : Promise.resolve([]),
      api.competitions.entries(org.id, division.id),
      api.officials.ofFixture(org.id, fixture.id),
      manage ? api.officials.list(org.id) : Promise.resolve([]),
    ]),
  );
  // Who scores and who signed off are people's names, which not every member may see.
  const scoring = canSeeScoring(org, [fixture.home.id, fixture.away.id])
    ? await orMissing(locale, () => api.scoring.pack(org.id, fixture.id))
    : null;
  const codes = canGiveCodes(org, [fixture.home.id, fixture.away.id])
    ? await orMissing(locale, () => api.scoring.codes(org.id, fixture.id))
    : [];
  // Moving the match may give it codes again.
  const codesOver = codes.every(({ expiresAt }) => new Date(expiresAt).getTime() <= Date.now());
  const recorders = scoring ? recordersOf('save', scoring.state) : [];
  const labels = teamLabels(entries, t);
  const home = labels.get(fixture.home.id) ?? fixture.home.name;
  const away = labels.get(fixture.away.id) ?? fixture.away.name;
  // The score first, then the sport's own fields (a rugby side's tries).
  const sideFields = ['score', ...(sports.find((s) => s.key === fixture.sport)?.sideFields ?? [])];

  const versus = t('fixtures.versus', { home, away });
  const entering = canEnterResults(org.roles) && acceptsResult(fixture.status);
  const hasResult = fixture.homeResult !== null && fixture.awayResult !== null;
  const kickoff = localParts(new Date(fixture.kickoffAt), org.timezone);
  const actions = manage ? statusActions(fixture.status) : [];
  const sides = [
    { side: 'home', team: home, result: fixture.homeResult, key: 'fixtures.sideHome' },
    { side: 'away', team: away, result: fixture.awayResult, key: 'fixtures.sideAway' },
  ] as const;
  const here = `${base}/fixtures/${fixture.id}`;
  const seen = seenResult(fixture);
  const label = (field: string) => t(`sports.${fixture.sport}.side.${field}`);

  const resultSides = sides.map(({ side, team, result, key }) => ({
    side,
    legend: t(key, { team }),
    fields: sideFields.map((field) => ({
      name: field,
      label: label(field),
      value: result?.[field] === undefined ? '' : String(result[field]),
    })),
  }));

  return (
    <section className="flex flex-col gap-6">
      <Breadcrumb
        label={t('common.breadcrumb')}
        items={[
          { label: t('competitions.title'), href: `${base}/competitions` },
          { label: competition.name, href: `${base}/competitions/${competition.id}` },
          { label: season.name, href: `${base}/seasons/${season.id}` },
          { label: division.name, href: `${base}/divisions/${division.id}` },
          { label: t('fixtures.title'), href: `${base}/divisions/${division.id}/fixtures` },
          { label: versus },
        ]}
      />
      <div className="flex flex-col gap-1">
        <div className="flex flex-wrap items-center gap-3">
          <h2 className="text-lg font-semibold">{versus}</h2>
          <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-700">
            {t(`fixtures.status.${fixture.status}`)}
          </span>
        </div>
        <span className="text-sm text-slate-500">
          {[formatInZone(new Date(fixture.kickoffAt), org.timezone), fixture.venue?.name]
            .filter(Boolean)
            .join(' · ')}
        </span>
        <Link
          className="text-sm text-emerald-800 underline"
          href={`${base}/divisions/${division.id}/standings`}
        >
          {t('fixtures.viewStandings')}
        </Link>
        {recorders.length > 0 && (
          <p className="text-sm font-medium">
            {scorerText(
              recorders.map((r) => r.name),
              t,
            )}
          </p>
        )}
      </div>

      <div className="flex max-w-2xl flex-col gap-3">
        <h3 className="font-medium">{t('fixtures.result')}</h3>
        {entering ? (
          <>
            <ResultForm
              locale={locale}
              action={saveResult.bind(null, locale, org.id, fixture.id)}
              label={t('fixtures.result')}
              submitLabel={t('fixtures.saveResult')}
              seen={seen}
              cancelHref={here}
              saved={saved === '1'}
              sides={resultSides}
            />
            {hasResult && (
              <div>
                <MatchActionButton
                  locale={locale}
                  action={clearResult.bind(null, locale, org.id, fixture.id)}
                  change="clear"
                  label={t('fixtures.clearResult')}
                  seen={seen}
                  sides={resultSides}
                  cancelHref={here}
                />
              </div>
            )}
          </>
        ) : !acceptsResult(fixture.status) ? (
          <p className="text-slate-600">
            {t(manage ? 'fixtures.notPlayableHint' : 'fixtures.notPlayableReadOnly')}
          </p>
        ) : hasResult ? (
          <ul className="grid gap-3 sm:grid-cols-2">
            {sides.map(({ side, team, result }) => (
              <li key={side} className="rounded-lg border border-slate-200 bg-white p-4">
                <p className="text-sm font-semibold">{team}</p>
                <dl className="mt-2 flex flex-col gap-1 text-sm">
                  {sideFields.map((field) => (
                    <div key={field} className="flex justify-between gap-4">
                      <dt className="text-slate-600">{label(field)}</dt>
                      <dd>{result?.[field]}</dd>
                    </div>
                  ))}
                </dl>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-slate-600">{t('fixtures.noResult')}</p>
        )}
      </div>

      <MatchOfficials
        locale={locale}
        appointed={appointed}
        register={officials}
        registerHref={`${base}/officials`}
        save={manage ? appointOfficials.bind(null, locale, org.id, fixture.id) : null}
        t={t}
      />
      {codes.length > 0 && (
        <section aria-labelledby="match-codes" className="flex max-w-2xl flex-col gap-3">
          <h3 id="match-codes" className="font-medium">
            {t('matchCode.title')}
          </h3>
          <p className="text-sm text-slate-600">
            {t(codesOver ? 'scoring.codeTooLate' : 'matchCode.hint')}
          </p>
          {!codesOver &&
            codes.map(({ teamId, hasCode, joined, expiresAt }) => (
              <MatchCode
                key={teamId}
                locale={locale}
                action={changeMatchCode.bind(null, locale, org.id, fixture.id, teamId)}
                team={teamId === fixture.home.id ? home : away}
                match={versus}
                until={formatInZone(new Date(expiresAt), org.timezone)}
                hasCode={hasCode}
                joined={joined}
              />
            ))}
        </section>
      )}
      {scoring && (
        <section aria-labelledby="match-events" className="flex max-w-2xl flex-col gap-3">
          <h3 id="match-events" className="font-medium">
            {t('fixtures.events')}
          </h3>
          {scoring.state.events.length > 0 ? (
            <Timeline events={matchEvents(scoring)} home={home} away={away} t={t} />
          ) : (
            <p className="text-slate-600">{t('fixtures.noEvents')}</p>
          )}
        </section>
      )}
      {scoring && scoring.state.flags.length > 0 && (
        <MatchFlags
          locale={locale}
          flags={matchFlags(scoring, { home, away }, org.timezone, t)}
          decide={
            manage ? (flagId) => decideFlag.bind(null, locale, org.id, fixture.id, flagId) : null
          }
          t={t}
        />
      )}
      {scoring && (
        <MatchSignatures
          locale={locale}
          state={scoring.state}
          teams={{ home, away }}
          timezone={org.timezone}
          confirm={manage ? confirmResult.bind(null, locale, org.id, fixture.id) : null}
          t={t}
        />
      )}

      {manage && (
        <div className="flex max-w-md flex-col gap-3">
          <h3 className="font-medium">{t('fixtures.schedule')}</h3>
          <FieldsForm
            locale={locale}
            action={rescheduleFixture.bind(null, locale, org.id, fixture.id)}
            label={t('fixtures.schedule')}
            submitLabel={t('fixtures.saveSchedule')}
            postFilled
            hint={[
              t('fixtures.timezoneHint', { timezone: org.timezone }),
              fixture.status === 'POSTPONED' && t('fixtures.rescheduleHint'),
            ]
              .filter(Boolean)
              .join(' ')}
            fields={[
              {
                kind: 'date',
                name: 'kickoffDate',
                label: t('fixtures.kickoffDate'),
                defaultValue: kickoff.date,
              },
              {
                kind: 'time',
                name: 'kickoffTime',
                label: t('fixtures.kickoffTime'),
                defaultValue: kickoff.time,
              },
              {
                kind: 'select',
                name: 'venueId',
                label: t('fixtures.venue'),
                options: [
                  { value: '', label: t('fixtures.venueNone') },
                  ...venues.map((v) => ({ value: v.id, label: v.name })),
                ],
                defaultValue: fixture.venue?.id,
              },
            ]}
          />
        </div>
      )}

      {actions.length > 0 && (
        <div className="flex flex-col gap-3">
          <h3 className="font-medium">{t('fixtures.statusTitle')}</h3>
          <div className="flex flex-wrap items-start gap-3">
            {actions.map((action) =>
              action.to === 'ABANDONED' ? (
                <MatchActionButton
                  key={action.to}
                  locale={locale}
                  action={abandonMatch.bind(null, locale, org.id, fixture.id)}
                  change="abandon"
                  label={t(action.labelKey)}
                  seen={seen}
                  sides={resultSides}
                  cancelHref={here}
                />
              ) : (
                <ActionButton
                  key={action.to}
                  locale={locale}
                  action={changeStatus.bind(null, locale, org.id, fixture.id, action.to)}
                  label={t(action.labelKey)}
                />
              ),
            )}
          </div>
        </div>
      )}
    </section>
  );
}
