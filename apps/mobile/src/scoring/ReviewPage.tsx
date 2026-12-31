import type { LineupEntryInput } from '@ss/sdk';
import { Stack, useRouter } from 'expo-router';
import { useI18n } from '@/i18n';
import { Button, Screen, Text } from '@/ui';
import { Completeness } from './Completeness';
import { flagsOn, openFlags } from './flags';
import { MatchNotices } from './MatchNotices';
import { MissingEntries } from './MissingEntries';
import { standingOf } from './report';
import { SIDES, type Side } from './rules';
import { Officials } from './Officials';
import { RefereeStep } from './RefereeStep';
import { seatOf } from './seating';
import { Section } from './Section';
import { Signatures } from './Signatures';
import { entriesOf } from './signing';
import { SignTeams } from './SignTeams';
import { StandingBanner } from './StandingBanner';
import { SyncBadge } from './SyncBadge';
import { TeamRows } from './TeamRows';
import { useEntries } from './useEntries';
import type { MatchView } from './useMatch';
import type { Words } from './words';

/**
 * The match of two teams as both of them sign it, in the order in which it is checked: the
 * score, what is still to settle, every entry, the lineups, and then who says what about it: the
 * referee before the teams.
 */
export function ReviewPage({ view, words }: { view: MatchView; words: Words }) {
  const { t } = useI18n();
  const router = useRouter();
  const { match, closure, pack } = view;
  const { row, question, isMoving } = useEntries(view, words);
  const entries = entriesOf(match);
  const flagged = entries.filter(({ event }) => flagsOn(match, event).open);
  const isOpen = openFlags(match).length > 0;
  return (
    <Screen>
      <Stack.Screen options={{ title: t('mobile.review.title') }} />
      <SyncBadge view={view} words={words} />
      <MatchNotices view={view} closed={closure === 'role' || closure === 'settled'} />
      <TeamRows view={view} words={words} score />
      <StandingBanner standing={standingOf(view)} words={words} />
      <Section title={t('mobile.review.flags')}>
        <Text muted>{t(isOpen ? 'mobile.review.settle' : 'mobile.review.noFlags')}</Text>
        {flagged.map(({ event }) => row(event))}
        <MissingEntries view={view} words={words} isMoving={isMoving} />
      </Section>
      <Section title={t('mobile.review.entries')}>
        {SIDES.map((side) => (
          <Covered key={side} view={view} words={words} side={side} />
        ))}
        {entries.length === 0 && <Text muted>{t('mobile.timeline.none')}</Text>}
        {entries.map(({ event, isDouble }) =>
          row(event, isDouble ? t('mobile.review.same') : undefined),
        )}
      </Section>
      {SIDES.map((side) => (
        <Numbers key={side} view={view} words={words} side={side} />
      ))}
      <Completeness view={view} words={words} />
      <Officials view={view} />
      <RefereeStep view={view} words={words} />
      <Signatures view={view} words={words} />
      <SignTeams view={view} words={words} />
      {question}
      <Button
        kind="secondary"
        label={t('mobile.signOff.back')}
        onPress={() =>
          router.canGoBack()
            ? router.back()
            : router.replace(`/scoring/${pack.orgId}/${pack.fixture.id}/report`)
        }
      />
    </Screen>
  );
}

interface OfSide {
  view: MatchView;
  words: Words;
  side: Side;
}

/** That somebody else stood in for the team. */
function Covered({ view, words, side }: OfSide) {
  const { t } = useI18n();
  const seat = seatOf(view.pack, side);
  if (seat?.kind !== 'covering') return null;
  const name = seat.name || t('mobile.sync.someone');
  return <Text>{t('mobile.review.covered', { name, team: words.team(side) })}</Text>;
}

/** Who was in the lineup, by shirt number, or by name without one. */
function Numbers({ view, words, side }: OfSide) {
  const { t } = useI18n();
  const lineup = view.match.lineups[side];
  const line = (text: string, entries: LineupEntryInput[]) =>
    entries.length > 0 && (
      <Text>
        {t(text, {
          count: entries.length,
          players: entries.map((e) => e.shirtNumber ?? words.player(side, e.playerId)).join(', '),
        })}
      </Text>
    );
  return (
    <Section title={t('mobile.review.lineup', { team: words.team(side) })}>
      {lineup.length === 0 && <Text muted>{t('mobile.report.noLineup')}</Text>}
      {line(
        'mobile.review.starting',
        lineup.filter((e) => e.starter),
      )}
      {line(
        'mobile.review.bench',
        lineup.filter((e) => !e.starter),
      )}
    </Section>
  );
}
