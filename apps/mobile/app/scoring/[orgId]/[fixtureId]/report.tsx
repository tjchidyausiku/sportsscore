import { localParts } from '@ss/core';
import { useRouter } from 'expo-router';
import { useRef, useState } from 'react';
import { useI18n, writeFullDate } from '@/i18n';
import { FinishMatch } from '@/scoring/FinishMatch';
import { matchScreen } from '@/scoring/MatchGate';
import { MatchNotices } from '@/scoring/MatchNotices';
import { MatchReport } from '@/scoring/MatchReport';
import {
  canSign,
  needsFinish,
  scoringTimes,
  shareNoteOf,
  standingOf,
  type ShareNote,
} from '@/scoring/report';
import type { ResultCardData } from '@/scoring/ResultCard';
import { isTyped, takesActions } from '@/scoring/rules';
import { shareResult } from '@/scoring/share';
import { canReview, owesSignature } from '@/scoring/signing';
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
  // While the match waits for this person's signature, or for the referee's, that is what to do next.
  const isNext = owesSignature(view) || standing.kind === 'referee';
  const sign = (canReview(view) || canSign(standing, view)) && (
    <Button
      label={t(match.twoTeam ? 'mobile.review.title' : 'mobile.signOff.button')}
      onPress={() => router.navigate(`${page}/sign-off`)}
    />
  );
  return (
    <Screen>
      <SyncBadge view={view} words={words} />
      <MatchNotices view={view} closed={false} others={false} />
      <MatchReport view={view} words={words} standing={standing} next={isNext && sign} />
      {needsFinish(standing, view) && (
        <FinishMatch view={view} words={words} main again={closure === 'finished'} extra={null} />
      )}
      {!isNext && sign}
      {match.status === 'COMPLETED' && (
        <ShareButton view={view} words={words} note={shareNoteOf(standing, view)} />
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

function ShareButton(props: { view: MatchView; words: Words; note: ShareNote }) {
  const { view, words, note } = props;
  const { t, locale } = useI18n();
  const once = useOnce();
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  /** The attempt that the screen is about. An older one may still answer, or never. */
  const attempt = useRef(0);

  async function share(): Promise<void> {
    const card = cardOf(view, words, (date) => writeFullDate(locale, date));
    let own = 0;
    const isCurrent = () => attempt.current === own;
    await once('share', () => {
      own = attempt.current += 1;
      setBusy(true);
      setFailed(false);
      return new Promise<void>((opened) => {
        // From then on it can be closed or shared again: not every phone says that it is done.
        const free = () => {
          opened();
          if (isCurrent()) setBusy(false);
        };
        shareResult(card, note, free)
          .then(
            // The share sheet of iOS closes together with the panel it stands on, so that stays
            // until now.
            () => isCurrent() && setAsking(false),
            () => isCurrent() && setFailed(true),
          )
          .finally(free);
      });
    });
  }
  const press = () => (note === null ? void share() : setAsking(true));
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
        text={t(note === 'provisional' ? 'mobile.share.askProvisional' : 'mobile.share.askText')}
        error={error}
        busy={busy}
        locked={busy}
        choices={[{ label: t('mobile.share.askYes'), busy, onPress: () => void share() }]}
        cancelLabel={t('common.cancel')}
        onCancel={() => {
          attempt.current += 1;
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
    home: { name: home.name, logoUrl: home.logoUrl },
    away: { name: away.name, logoUrl: away.logoUrl },
    homeScore: match.score.home,
    awayScore: match.score.away,
    date: writeDay(localParts(new Date(kickoffAt), timezone).date),
    venue: venue?.name ?? null,
    scoringTimes: typed ? { home: [], away: [] } : scoringTimes(def, match, words.minute),
  };
}
