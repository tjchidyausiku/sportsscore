import { localParts } from '@ss/core';
import type { SignOffRole } from '@ss/sdk';
import { Children, type ReactNode } from 'react';
import { View } from 'react-native';
import { useI18n, writeDate } from '@/i18n';
import { Banner, ListRow, Text } from '@/ui';
import { reportPlayers, scoreByPeriod, statsOf, type ReportPlayer, type Standing } from './report';
import { SIDES } from './rules';
import { TeamRows } from './TeamRows';
import type { MatchView } from './useMatch';
import { sentence, type Words } from './words';

export interface MatchReportProps {
  view: MatchView;
  words: Words;
  standing: Standing;
}

/** The whole match on one page, from what is on the phone. */
export function MatchReport({ view, words, standing }: MatchReportProps) {
  const { t } = useI18n();
  const { match, def } = view;
  /** "Starting · Forward · 90 min · Goals: 1" */
  const factsOf = ({ starter, position, line }: ReportPlayer): string =>
    [
      t(starter ? 'mobile.lineups.starting' : 'mobile.lineups.bench'),
      position !== null && words.position(position),
      line && t('mobile.report.minutes', { count: line.minutesPlayed }),
      line?.sentOff && t('mobile.report.sentOff'),
      ...statsOf(def).map((stat) => {
        const count = line?.stats[stat];
        return count && t('mobile.report.stat', { stat: t(`mobile.stat.${stat}`), count });
      }),
    ]
      .filter(Boolean)
      .join(' · ');
  const periods = scoreByPeriod(def, match);
  const total = (side: 'home' | 'away') => periods.reduce((sum, p) => sum + p[side], 0);
  const logged = { home: total('home'), away: total('away') };
  const differs = logged.home !== match.score.home || logged.away !== match.score.away;
  return (
    <>
      <StandingBanner standing={standing} words={words} />
      <TeamRows view={view} words={words} score />
      {differs && <Text>{t('mobile.report.logged', { score: words.scoreOf(logged) })}</Text>}
      <Section title={t('mobile.report.periods')} none={t('mobile.timeline.none')}>
        {periods.map(({ period, ...score }) => (
          <Fact
            key={period}
            title={words.period(period)}
            label={t('mobile.report.period', {
              period: words.period(period),
              score: words.scoreOf(score),
            })}
            trailing={
              <Text kind="strong" style={{ fontVariant: ['tabular-nums'] }}>
                {t('fixtures.score', score)}
              </Text>
            }
          />
        ))}
      </Section>
      <Section title={t('mobile.timeline.title')} none={t('mobile.timeline.none')}>
        {match.timeline.map((event) => (
          <Fact
            key={event.opId ?? event.eventId ?? event.seq}
            title={words.event(event)}
            subtitle={words.team(event.side)}
          />
        ))}
      </Section>
      {match.summary === null && <Text muted>{t('mobile.report.noStats')}</Text>}
      {SIDES.map((side) => (
        <Section
          key={side}
          title={t('mobile.report.lineup', { team: words.team(side) })}
          none={t('mobile.report.noLineup')}
        >
          {reportPlayers(match, side).map((player) => (
            <Fact
              key={player.playerId}
              title={words.player(side, player.playerId)}
              subtitle={factsOf(player)}
            />
          ))}
        </Section>
      ))}
      <SignOffs view={view} words={words} />
    </>
  );
}

function StandingBanner({ standing, words }: { standing: Standing; words: Words }) {
  const { t } = useI18n();
  switch (standing.kind) {
    case 'official':
      return <Banner tone="info" text={t('mobile.report.official')} />;
    case 'typed':
      return standing.refused ? (
        <Banner tone="error" text={words.reason('scoring.resultEntered')} />
      ) : (
        <Banner tone="info" text={t('mobile.report.typed')} />
      );
    case 'abandoned':
      return <Banner tone="warning" text={t('mobile.report.abandoned')} />;
    case 'notFinished':
      return <Banner tone="warning" text={t('mobile.report.notFinished')} />;
    case 'refused': {
      const reason = sentence(words.reason(standing.problem.error));
      return <Banner tone="error" text={t('mobile.report.refused', { reason })} />;
    }
    case 'waiting': {
      const { count } = standing;
      const text = count === 1 ? 'mobile.report.waiting.one' : 'mobile.report.waiting.many';
      return <Banner tone="warning" text={t(text, { count })} />;
    }
    case 'others': {
      const { count, score } = standing;
      const one = count === 1;
      const text =
        score === null
          ? t(one ? 'mobile.report.othersFinish.one' : 'mobile.report.othersFinish.many', { count })
          : t(one ? 'mobile.report.others.one' : 'mobile.report.others.many', {
              count,
              score: words.scoreOf(score),
            });
      return <Banner tone="warning" text={text} />;
    }
    case 'outdated': {
      const score = words.scoreOf(standing.score);
      return <Banner tone="warning" text={t('mobile.report.outdated', { score })} />;
    }
    case 'changed': {
      const reason = sentence(words.reason(standing.key));
      return <Banner tone="error" text={t('mobile.report.changed', { reason })} />;
    }
  }
}

function Section(props: { title: string; none: string; children: ReactNode }) {
  const { title, none, children } = props;
  return (
    <View>
      <Text kind="heading" accessibilityRole="header">
        {title}
      </Text>
      {Children.count(children) === 0 ? <Text muted>{none}</Text> : children}
    </View>
  );
}

/** One line of the report, read out in one go. */
function Fact(props: { title: string; subtitle?: string; label?: string; trailing?: ReactNode }) {
  const { label, ...row } = props;
  return (
    <View accessible accessibilityLabel={label}>
      <ListRow {...row} />
    </View>
  );
}

/** Who signed the result off, and when. For the staff of the match: a captain may be a child. */
function SignOffs({ view, words }: { view: MatchView; words: Words }) {
  const { match, mine, pack } = view;
  const { t, locale } = useI18n();
  if (match.status !== 'COMPLETED') return null;
  const waits = (role: SignOffRole) => mine.some((op) => op.kind === 'signOff' && op.role === role);
  return (
    <Section title={t('mobile.signOff.list')} none={t('mobile.signOff.none')}>
      {match.signOffs.map(({ role, name, signedAt }) => {
        const { date, time } = localParts(new Date(signedAt), pack.timezone);
        return (
          <Fact
            key={role}
            title={words.role(role)}
            subtitle={[
              name,
              `${writeDate(locale, date)}, ${time}`,
              waits(role) && t('mobile.timeline.unsent'),
            ]
              .filter(Boolean)
              .join(' · ')}
          />
        );
      })}
    </Section>
  );
}
