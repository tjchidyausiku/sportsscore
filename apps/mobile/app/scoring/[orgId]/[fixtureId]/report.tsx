import { localParts } from '@ss/core';
import { useRouter } from 'expo-router';
import { useState } from 'react';
import { useI18n, writeFullDate } from '@/i18n';
import { matchScreen } from '@/scoring/MatchGate';
import { MatchNotices } from '@/scoring/MatchNotices';
import { MatchReport } from '@/scoring/MatchReport';
import { scoringTimes, standingOf } from '@/scoring/report';
import type { ResultCardData } from '@/scoring/ResultCard';
import { isTyped, takesActions } from '@/scoring/rules';
import { shareResult } from '@/scoring/share';
import { SyncBadge } from '@/scoring/SyncBadge';
import { useMatch, type MatchView } from '@/scoring/useMatch';
import { useOnce } from '@/scoring/useOnce';
import { useWords, type Words } from '@/scoring/words';
import { Banner, Button, ConfirmSheet, Screen } from '@/ui';

export default matchScreen(Report);

/** The match after the final whistle: how it went, whether it is official, and what is left to do. */
function Report({ fixtureId }: { fixtureId: string }) {
  const { t } = useI18n();
  const router = useRouter();
  const view = useMatch(fixtureId);
  const words = useWords(view);
  const { match, closure, pack } = view;
  const standing = standingOf(view);
  const page = `/scoring/${pack.orgId}/${fixtureId}` as const;
  // Nobody signs or forwards a result that this phone does not know.
  const known = standing.kind !== 'typed' || !standing.unknown;
  return (
    <Screen>
      <SyncBadge view={view} words={words} />
      <MatchNotices view={view} closed={false} />
      <MatchReport view={view} words={words} standing={standing} />
      {match.status === 'COMPLETED' && closure !== 'role' && known && (
        <Button
          label={t('mobile.signOff.button')}
          onPress={() => router.navigate(`${page}/sign-off`)}
        />
      )}
      {known && (
        <ShareButton
          view={view}
          words={words}
          official={standing.kind === 'official' || standing.kind === 'typed'}
        />
      )}
      {takesActions(closure) && (
        <Button
          kind="secondary"
          label={t(closure === null ? 'mobile.match.score' : 'mobile.match.correct')}
          onPress={() => router.navigate(`${page}/live`)}
        />
      )}
    </Screen>
  );
}

function ShareButton(props: { view: MatchView; words: Words; official: boolean }) {
  const { view, words, official } = props;
  const { t, locale } = useI18n();
  const once = useOnce();
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  async function share(): Promise<void> {
    setBusy(true);
    setFailed(false);
    const done = await once(
      'share',
      () => shareResult(cardOf(view, words, (date) => writeFullDate(locale, date))),
      () => setFailed(true),
    );
    setBusy(false);
    // The share sheet of iOS closes together with the panel it stands on, so that stays until now.
    if (done) setAsking(false);
  }
  const press = () => (official ? void share() : setAsking(true));
  const error = failed ? t('mobile.share.failed') : null;
  return (
    <>
      {error && !asking && (
        <Banner
          tone="error"
          text={error}
          action={{ label: t('mobile.tryAgain'), onPress: press }}
        />
      )}
      <Button kind="secondary" label={t('mobile.share.button')} busy={busy} onPress={press} />
      <ConfirmSheet
        visible={asking}
        title={t('mobile.share.askTitle')}
        text={t('mobile.share.askText')}
        error={error}
        busy={busy}
        locked={busy}
        choices={[{ label: t('mobile.share.askYes'), busy, onPress: () => void share() }]}
        cancelLabel={t('common.cancel')}
        onCancel={() => {
          setAsking(false);
          setFailed(false);
        }}
      />
    </>
  );
}

/** The picture of the result. Nothing in it names a player: see `ResultCardData`. */
function cardOf(
  { match, pack, def }: MatchView,
  words: Words,
  writeDay: (date: string) => string,
): ResultCardData {
  const { fixture, timezone } = pack;
  const { home, away, competitionName, divisionName, venue, kickoffAt } = fixture;
  // The actions need not make the result that an admin typed.
  const typed = isTyped(match);
  return {
    competition: `${competitionName} · ${divisionName}`,
    home: { name: home.name, logoUrl: home.logoUrl ?? null },
    away: { name: away.name, logoUrl: away.logoUrl ?? null },
    homeScore: match.score.home,
    awayScore: match.score.away,
    date: writeDay(localParts(new Date(kickoffAt), timezone).date),
    venue: venue?.name ?? null,
    scoringTimes: typed ? { home: [], away: [] } : scoringTimes(def, match, words.minute),
  };
}
