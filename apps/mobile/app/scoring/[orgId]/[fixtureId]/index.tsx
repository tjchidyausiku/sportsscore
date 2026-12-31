import { localParts } from '@ss/core';
import { useRouter } from 'expo-router';
import { View } from 'react-native';
import { useI18n, writeDate } from '@/i18n';
import { matchScreen } from '@/scoring/MatchGate';
import { MatchNotices } from '@/scoring/MatchNotices';
import { SIDES, takesActions } from '@/scoring/rules';
import { ChangeSide, optionsOf, SideChooser, SideOptions, useChoose } from '@/scoring/SideChooser';
import { SyncBadge } from '@/scoring/SyncBadge';
import { TeamRows } from '@/scoring/TeamRows';
import { useMatch, type MatchView } from '@/scoring/useMatch';
import { canReview } from '@/scoring/signing';
import { OtherPhone } from '@/scoring/useOtherPhone';
import { useWords } from '@/scoring/words';
import { Button, ListRow, Screen } from '@/ui';

export default matchScreen(Match);

/** The match as it is on this phone, and what can be done with it. */
function Match({ fixtureId }: { fixtureId: string }) {
  const { t, locale } = useI18n();
  const router = useRouter();
  const view = useMatch(fixtureId);
  const words = useWords(view);
  const { match, pack, closure } = view;
  const { fixture, timezone, orgId } = pack;
  const { date, time } = localParts(new Date(fixture.kickoffAt), timezone);
  const started = match.status !== 'SCHEDULED' || match.clock.period > 0;

  const lineups = SIDES.map((side) => {
    const entries = match.lineups[side];
    const starting = entries.filter((e) => e.starter).length;
    return entries.length === 0
      ? t('mobile.match.lineupNone', { team: words.team(side) })
      : t('mobile.match.lineup', {
          team: words.team(side),
          starting,
          bench: entries.length - starting,
        });
  }).join('\n');

  const over = match.status === 'COMPLETED';
  const report = (
    <Button
      kind={over ? 'primary' : 'secondary'}
      label={t('mobile.report.title')}
      onPress={() => router.navigate(`/scoring/${orgId}/${fixtureId}/report`)}
    />
  );

  return (
    <Screen>
      <SyncBadge view={view} words={words} />
      <MatchNotices view={view} />
      <TeamRows view={view} words={words} score={started} />
      {over && report}
      {canReview(view) && (
        <Button
          kind="secondary"
          label={t('mobile.review.title')}
          onPress={() => router.navigate(`/scoring/${orgId}/${fixtureId}/sign-off`)}
        />
      )}
      {takesActions(closure) && (
        <Recording
          view={view}
          over={over}
          onOpen={() => router.navigate(`/scoring/${orgId}/${fixtureId}/live`)}
        />
      )}
      {started && !over && report}
      <View>
        <ListRow
          title={t('mobile.match.lineups')}
          subtitle={lineups}
          onPress={() => router.navigate(`/scoring/${orgId}/${fixtureId}/lineups`)}
        />
        <ListRow
          title={t('mobile.match.kickoff')}
          subtitle={[`${writeDate(locale, date)}, ${time}`, fixture.venue?.name]
            .filter(Boolean)
            .join(' · ')}
        />
      </View>
    </Screen>
  );
}

/** Opens the page with the buttons, once it is known for which team. */
function Recording(props: { view: MatchView; over: boolean; onOpen: () => void }) {
  const { view, over, onOpen } = props;
  const { t } = useI18n();
  const { closure, pack, seat } = view;
  const { choose, error, question } = useChoose(view, onOpen);
  const { sides } = seat;
  if (sides === null) return <SideChooser view={view} onChosen={onOpen} />;
  if (closure !== null) {
    return (
      <Button
        kind={over ? 'secondary' : 'primary'}
        label={t('mobile.match.correct')}
        onPress={onOpen}
      />
    );
  }
  const [side] = sides;
  const label =
    side !== undefined && sides.length === 1
      ? t('mobile.side.recordFor', { team: pack.fixture[side].name })
      : t('mobile.match.score');
  const neutral = pack.mySides.length === 2;
  const covers = sides.some((of) => !pack.mySides.includes(of));
  return (
    <>
      <OtherPhone view={view} sides={sides} />
      {error}
      {/* Only the first time is it a choice. What another phone took since then is no reason to
          keep anybody from the rest: the live page says what can be done about it. */}
      <Button label={label} onPress={() => (seat.chosen ? onOpen() : choose([...sides]))} />
      {neutral || covers ? (
        <ChangeSide view={view} />
      ) : (
        <SideOptions view={view} options={optionsOf(view)} onChoose={choose} />
      )}
      {question}
    </>
  );
}
