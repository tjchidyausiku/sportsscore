import type { Translator } from '@ss/i18n';
import { useState } from 'react';
import { AccessibilityInfo, View } from 'react-native';
import { useI18n } from '@/i18n';
import { Banner, Button, ConfirmSheet, Text } from '@/ui';
import type { Side } from './rules';
import { isToSign, signatureOf, whyNotSign, type SignAnswer } from './signing';
import { useOnce } from './useOnce';
import type { MatchView } from './useMatch';
import type { Words } from './words';

/** The button to sign for each team that the person is linked to. */
export function SignTeams({ view, words }: { view: MatchView; words: Words }) {
  const { t } = useI18n();
  const { teamSides } = view.pack;
  if (!isToSign(view)) return null;
  if (teamSides.length === 0) return <Text muted>{t('mobile.review.onlyTeams')}</Text>;
  return teamSides.map((side) => <SignTeam key={side} view={view} words={words} side={side} />);
}

/** The record that the question is about, as it was on the page. */
interface Asking {
  hash: string;
  score: string;
}
/** What came of it, other than the signature. `heardAt`: `SeatView.heardAt` at that time. */
interface Outcome {
  answer: Exclude<SignAnswer, 'signed'>;
  heardAt: number;
}

/** What to say about it now. */
function tellOutcome(
  t: Translator,
  words: Words,
  { answer, heardAt }: Outcome,
  view: MatchView,
): string | null {
  if (typeof answer === 'object') return words.reason(answer.refused);
  if (answer === 'lost') return t('mobile.review.lost');
  // Once the server has answered, the page itself shows it.
  return view.seat.heardAt > heardAt ? null : t('mobile.review.unknown');
}

function SignTeam({ view, words, side }: { view: MatchView; words: Words; side: Side }) {
  const { match, sign, seat } = view;
  const { t } = useI18n();
  const once = useOnce();
  const [asking, setAsking] = useState<Asking | null>(null);
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const team = words.team(side);
  const why = whyNotSign(t, words, view, side);
  const { hash } = match.record;

  // Nobody signs what is no longer on the page. Once it is sent, the server sees to that.
  if (asking && !busy && (hash !== asking.hash || why !== null)) {
    setAsking(null);
    if (hash !== asking.hash) {
      setOutcome({ answer: { refused: 'scoring.recordChanged' }, heardAt: seat.heardAt });
    }
  }

  async function confirm({ hash: signed }: Asking): Promise<void> {
    await once('sign', async () => {
      setBusy(true);
      const answer = await sign(side, signed);
      setBusy(false);
      setAsking(null);
      if (answer !== 'signed') return setOutcome({ answer, heardAt: Date.now() });
      AccessibilityInfo.announceForAccessibility(t('mobile.review.signed', { team }));
    });
  }

  const isSigned = signatureOf(match, side) !== undefined;
  const told = outcome && !isSigned && tellOutcome(t, words, outcome, view);
  return (
    <View style={{ gap: 8 }}>
      {told && <Banner tone="error" text={told} />}
      <Button
        label={t('mobile.review.sign', { team })}
        disabled={why !== null}
        onPress={() => {
          if (hash === null) return;
          setOutcome(null);
          setAsking({ hash, score: t('fixtures.score', match.score) });
        }}
      />
      {why !== null && <Text>{why}</Text>}
      <ConfirmSheet
        visible={asking !== null}
        title={t('mobile.review.askTitle')}
        text={t('mobile.review.askText', { team, score: asking?.score ?? '' })}
        busy={busy}
        locked={busy}
        choices={[
          {
            label: t('mobile.review.askYes'),
            busy,
            onPress: () => {
              if (asking) void confirm(asking);
            },
          },
        ]}
        cancelLabel={t('common.cancel')}
        onCancel={() => setAsking(null)}
      />
    </View>
  );
}
