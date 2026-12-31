import { useState } from 'react';
import { View } from 'react-native';
import { useI18n } from '@/i18n';
import { Banner, Button, ListRow } from '@/ui';
import { SIDES, type Side } from './rules';
import { Section } from './Section';
import { isPlayed } from './signing';
import { useOnce } from './useOnce';
import type { MatchView } from './useMatch';
import type { Words } from './words';

/**
 * Whether each team has entered everything, and the button to say so for the sides of this
 * phone. It works without a connection, and arrives behind the entries of its side.
 */
export function Completeness({ view, words }: { view: MatchView; words: Words }) {
  const { match, mine, seat, act } = view;
  const { t } = useI18n();
  const once = useOnce();
  const [error, setError] = useState<string | null>(null);
  const isDone = (side: Side) => match.done.includes(side);
  const waits = (side: Side) => mine.some((op) => op.kind === 'done' && op.side === side);
  const here = SIDES.filter(seat.records);
  const open = isPlayed(view) ? here.filter((side) => !isDone(side)) : [];

  async function say(side: Side): Promise<void> {
    setError(null);
    await once(
      `done ${side}`,
      () => act({ kind: 'done', side }),
      (err) => setError(words.failure(err)),
    );
  }
  return (
    <Section title={t('mobile.review.done')}>
      {SIDES.map((side) => {
        const text = isDone(side) ? 'mobile.review.doneYes' : 'mobile.review.doneNo';
        const told = [
          t(text, { team: words.team(side) }),
          waits(side) && t('mobile.timeline.unsent'),
        ];
        return <ListRow key={side} title={told.filter(Boolean).join(' · ')} />;
      })}
      {/* A row ends with a line. */}
      <View style={{ gap: 12, paddingTop: open.length > 0 || error ? 12 : 0 }}>
        {error && <Banner tone="error" text={error} />}
        {open.map((side) => (
          <Button
            key={side}
            kind="secondary"
            label={
              here.length === 1
                ? t('mobile.review.doneButton')
                : t('mobile.review.doneFor', { team: words.team(side) })
            }
            onPress={() => void say(side)}
          />
        ))}
      </View>
    </Section>
  );
}
