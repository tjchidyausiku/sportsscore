import { formatInZone, isStandIn } from '@ss/core';
import { refereeSigned, type Locale, type Translator } from '@ss/i18n';
import type { ScoringState, SideKey, SignOff } from '@ss/sdk';
import type { FormState } from '@/lib/forms';
import { waitingOf, waitsFor } from '@/lib/waiting';
import { ConfirmResult } from './ConfirmResult';

const VERIFICATION = {
  provisional: 'mobile.review.provisional',
  confirmed: 'mobile.review.confirmed',
  league: 'mobile.review.league',
} as const;

/**
 * Who agreed to the match, for its staff: a captain may be a child. For a match of two teams also
 * on whose phone the referee signed, and for a provisional result what it waits for. `confirm`:
 * only for who may confirm it in place of the teams.
 */
export function MatchSignatures(props: {
  locale: Locale;
  state: ScoringState;
  teams: Record<SideKey, string>;
  timezone: string;
  confirm: ((state: FormState, form: FormData) => Promise<FormState>) | null;
  t: Translator;
}) {
  const { locale, state, teams, timezone, confirm, t } = props;
  const { signOffs, verification, twoTeam, officialScore, recordHash, resultStale } = state;
  const isProvisional = verification === 'provisional';
  const waiting = waitingOf(state);
  const waits = isProvisional ? waitsFor(waiting, teams, t) : [];
  if (isProvisional && resultStale && state.resultProblem === null) {
    // The result of one phone follows only when somebody finishes the match again.
    waits.unshift(t(twoTeam ? 'fixtures.waits.updating' : 'scoring.finishAgain'));
  }
  const roleOf = (role: SignOff['role']): string => {
    switch (role) {
      case 'REFEREE':
        return t('mobile.signOff.referee');
      case 'HOME_CAPTAIN':
        return t('mobile.signOff.captain', { team: teams.home });
      case 'AWAY_CAPTAIN':
        return t('mobile.signOff.captain', { team: teams.away });
      case 'HOME_TEAM':
        return teams.home;
      case 'AWAY_TEAM':
        return teams.away;
      case 'LEAGUE':
        return t('mobile.review.admin');
    }
  };
  const lineOf = ({ role, name, side, signedAt }: SignOff): string => {
    const time = formatInZone(new Date(signedAt), timezone);
    // Each team is to see on whose phone the referee's name was typed.
    if (twoTeam && role === 'REFEREE') {
      const who = refereeSigned(t, { name, team: side && teams[side] });
      return t('fixtures.refereeSigned', { who, time });
    }
    return t('fixtures.signed', {
      role: roleOf(role),
      name: name || t('mobile.review.noName'),
      time,
    });
  };
  return (
    <section
      aria-labelledby="sign-offs"
      className="flex max-w-2xl flex-col gap-3 [overflow-wrap:anywhere]"
    >
      <h3 id="sign-offs" className="font-medium">
        {t(twoTeam ? 'mobile.review.signatures' : 'mobile.signOff.list')}
      </h3>
      {verification && verification !== 'onePhone' && (
        <p>
          {t(
            isProvisional && !twoTeam ? 'mobile.report.refereeMissing' : VERIFICATION[verification],
          )}
        </p>
      )}
      {signOffs.length > 0 ? (
        <ul className="flex flex-col gap-1 text-sm">
          {signOffs.map((signOff) => (
            <li key={signOff.role}>
              {lineOf(signOff)}
              {isStandIn(signOff) && (
                <p>{t('officials.signed.appointed', { name: signOff.appointedName ?? '' })}</p>
              )}
              {signOff.reason !== null && (
                <p>{t('mobile.review.reason', { reason: signOff.reason })}</p>
              )}
            </li>
          ))}
        </ul>
      ) : (
        !isProvisional && <p className="text-slate-600">{t('mobile.signOff.none')}</p>
      )}
      {waits.length > 0 && (
        <>
          <h4 className="text-sm font-medium">{t('fixtures.waitsTitle')}</h4>
          <ul className="flex list-disc flex-col gap-1 pl-5 text-sm">
            {waits.map((text) => (
              <li key={text}>{text}</li>
            ))}
          </ul>
        </>
      )}
      {confirm && isProvisional && waiting.openFlags > 0 && (
        <p className="text-sm text-slate-600">{t('fixtures.confirmFlags')}</p>
      )}
      {confirm && isProvisional && waiting.openFlags === 0 && recordHash && officialScore && (
        <ConfirmResult
          locale={locale}
          action={confirm}
          recordHash={recordHash}
          onePhone={!twoTeam}
          result={`${teams.home} ${t('fixtures.score', officialScore)} ${teams.away}`}
        />
      )}
    </section>
  );
}
