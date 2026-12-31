import { useI18n } from '@/i18n';
import { Text } from '@/ui';
import { OthersNotice } from './MatchNotices';
import { reportPlayers, scoreByPeriod, statsOf, type ReportPlayer, type Standing } from './report';
import { SIDES } from './rules';
import { Fact, Section } from './Section';
import { Signatures } from './Signatures';
import { StandingBanner } from './StandingBanner';
import { TeamRows } from './TeamRows';
import type { MatchView } from './useMatch';
import type { Words } from './words';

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
      <OthersNotice view={view} />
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
      <Signatures view={view} words={words} />
    </>
  );
}
