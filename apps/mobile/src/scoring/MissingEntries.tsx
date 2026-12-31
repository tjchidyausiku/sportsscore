import type { LocalFlag } from '@ss/scoring';
import { useState } from 'react';
import { View } from 'react-native';
import { useI18n } from '@/i18n';
import { Banner, Button, Text } from '@/ui';
import { FlagLine } from './FlagLine';
import { flagsNow, openFlags, tellFlag } from './flags';
import { useFlagging } from './FlagSheet';
import { MissingSheet } from './MissingSheet';
import { otherSide, takesActions } from './rules';
import { useActionFlow } from './useActionFlow';
import type { MatchView } from './useMatch';
import type { Words } from './words';

/**
 * What a team misses in the entries of the other one. That team can add it, the team that said so
 * can take it back. `isMoving`: whether the rows moved so recently that a tap was meant for
 * another one.
 */
export function MissingEntries(props: { view: MatchView; words: Words; isMoving: () => boolean }) {
  const { view, words, isMoving } = props;
  const { match, def, seat } = view;
  const { t } = useI18n();
  const [asking, setAsking] = useState(false);
  const { press, question, failure } = useActionFlow(view, words);
  const { save, problem } = useFlagging(view, words, () => {});
  const own = flagsNow(view);
  const open = takesActions(view.closure);

  function button({ missing, flagId, opId, bySide }: LocalFlag) {
    if (!missing || !open) return null;
    const side = otherSide(bySide);
    const action = def.actions.find((a) => a.key === missing.type);
    if (seat.records(side) && action && flagId !== null) {
      const { period, clockMs } = missing;
      return (
        <Button
          label={t('mobile.flag.add')}
          accessibilityLabel={t('mobile.flag.addThis', { action: words.missing(missing) })}
          onPress={() => {
            if (!isMoving()) press(action, side, { period, clockMs, answers: flagId });
          }}
        />
      );
    }
    if (bySide !== own) return null;
    return (
      <Button
        kind="secondary"
        label={t('mobile.flag.takeBack')}
        accessibilityLabel={t('mobile.flag.takeBackThis', { action: words.missing(missing) })}
        onPress={() => {
          if (!isMoving()) void save({ kind: 'withdrawFlag', flagOpId: opId });
        }}
      />
    );
  }

  const error = failure ?? problem;
  return (
    <View style={{ gap: 12, paddingTop: 12 }}>
      {openFlags(match).map(
        (flag) =>
          flag.missing && (
            <View key={flag.opId} style={{ gap: 8 }}>
              <FlagLine text={tellFlag(t, words, flag, own)} />
              <Text kind="strong">
                {t('mobile.live.actionFor', {
                  team: words.team(otherSide(flag.bySide)),
                  action: words.missing(flag.missing),
                })}
              </Text>
              {button(flag)}
            </View>
          ),
      )}
      {error !== null && !view.unsaved && <Banner tone="error" text={error} />}
      {own !== null && (match.clock.period > 0 || match.status === 'COMPLETED') && (
        <Button
          kind="secondary"
          label={t('mobile.flag.missing')}
          onPress={() => {
            if (!isMoving()) setAsking(true);
          }}
        />
      )}
      {asking && own !== null && (
        <MissingSheet view={view} words={words} side={own} onClose={() => setAsking(false)} />
      )}
      {question}
    </View>
  );
}
