import { useState } from 'react';
import { AccessibilityInfo, View } from 'react-native';
import { useI18n } from '@/i18n';
import { Banner, Button, ConfirmSheet, Text } from '@/ui';
import type { SignAnswer } from './signing';
import { useOnce } from './useOnce';
import type { MatchView } from './useMatch';
import type { Words } from './words';

/** What the button asks, once, and what is done after a yes. */
export interface SignQuestion {
  title: string;
  text: string;
  send: (recordHash: string) => Promise<SignAnswer>;
  /** What a screen reader says once it is signed. */
  done: string;
}

/** The question on screen, and the record that it is about, as it was on the page. */
interface Asking extends SignQuestion {
  hash: string;
}
/** What came of it, other than the signature. `heardAt`: `SeatView.heardAt` at that time. */
interface Outcome {
  answer: Exclude<SignAnswer, 'signed'>;
  heardAt: number;
}

export interface SignStepProps {
  view: MatchView;
  words: Words;
  label: string;
  /** Why it cannot be signed yet. */
  why: string | null;
  /** The signature is there, so what came of an earlier attempt no longer matters. */
  isSigned: boolean;
  /** `score`: that of the page. Gives a text alone when something is still to be entered. */
  ask: (score: string) => SignQuestion | string;
  /** What to say when no answer came: the server does not have it, or nobody knows. */
  texts: { lost: string; unknown: string };
  /** What to say when the server refused it, if not the usual text for that reason. */
  refused?: (key: string) => string | null;
  onSigned?: () => void;
}

/** The button for one signature, with its question and what became of it. */
export function SignStep(props: SignStepProps) {
  const { view, words, label, why, isSigned, ask, texts, refused, onSigned } = props;
  const { match, seat } = view;
  const { t } = useI18n();
  const once = useOnce();
  const [asking, setAsking] = useState<Asking | null>(null);
  const [busy, setBusy] = useState(false);
  const [missing, setMissing] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const { hash } = match.record;

  // Nobody signs what is no longer on the page. Once it is sent, the server sees to that.
  if (asking && !busy && (hash !== asking.hash || why !== null)) {
    setAsking(null);
    if (hash !== asking.hash) {
      setOutcome({ answer: { refused: 'scoring.recordChanged' }, heardAt: seat.heardAt });
    }
  }

  async function confirm({ hash: signed, send, done }: Asking): Promise<void> {
    await once('sign', async () => {
      setBusy(true);
      const answer = await send(signed);
      setBusy(false);
      setAsking(null);
      if (answer !== 'signed') return setOutcome({ answer, heardAt: Date.now() });
      AccessibilityInfo.announceForAccessibility(done);
      onSigned?.();
    });
  }

  /** What to say now about how the last attempt ended. */
  function tellOutcome({ answer, heardAt }: Outcome): string | null {
    if (typeof answer === 'object') {
      return refused?.(answer.refused) ?? words.reason(answer.refused);
    }
    if (answer === 'lost') return texts.lost;
    // Once the server has answered, the page itself shows it.
    return seat.heardAt > heardAt ? null : texts.unknown;
  }

  const told = missing ?? (outcome && !isSigned && tellOutcome(outcome));
  return (
    <View style={{ gap: 8 }}>
      {told && <Banner tone="error" text={told} />}
      <Button
        label={label}
        disabled={why !== null}
        onPress={() => {
          if (hash === null) return;
          setOutcome(null);
          const question = ask(t('fixtures.score', match.score));
          const isText = typeof question === 'string';
          setMissing(isText ? question : null);
          if (!isText) setAsking({ ...question, hash });
        }}
      />
      {why !== null && <Text>{why}</Text>}
      <ConfirmSheet
        visible={asking !== null}
        title={asking?.title ?? ''}
        text={asking?.text ?? ''}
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
