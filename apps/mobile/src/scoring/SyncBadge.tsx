import { useState } from 'react';
import { Pressable, View } from 'react-native';
import { useI18n } from '@/i18n';
import { TARGET, usePalette } from '@/theme';
import { Button, Icon, Sheet, Text, type IconName } from '@/ui';
import type { MatchView } from './useMatch';
import type { Words } from './words';

/** The texts of the reasons that a phone may be given; others get a general sentence. */
const REASONS = new Set([
  'fixtures.notPlayable',
  'fixtures.notFound',
  'fixtures.teamNotInFixture',
  'orgs.forbidden',
  'players.invalidPosition',
  'players.notFound',
  'results.drawNotAllowed',
  'results.duplicatePlayer',
  'results.eventNotFound',
  'results.invalid',
  'results.invalidPeriod',
  'results.playerNotInLineup',
  'results.playerRequired',
  'results.positionCannotScore',
  'results.positionRequired',
  'results.unknownAction',
  'scoring.finished',
  'scoring.invalid',
  'scoring.notFinished',
  'scoring.resultEntered',
]);

/** Where the scorer's actions are. It only informs: scoring goes on whatever it says. */
export function SyncBadge({ view, words }: { view: MatchView; words: Words }) {
  const { sync, old, broken } = view;
  const { t } = useI18n();
  const c = usePalette();
  const [open, setOpen] = useState(false);
  const attention = sync.problems.length > 0;
  const current = old === null && !broken;
  const saved =
    sync.waiting > 0
      ? t('mobile.sync.waiting', { count: sync.waiting })
      : t(current ? 'mobile.sync.upToDate' : 'mobile.sync.old');
  const line = (text: string, icon: IconName, ink: string) => (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexShrink: 1 }}>
      <Icon name={icon} size={18} color={ink} />
      <Text kind="small" color={ink} style={{ flexShrink: 1, fontWeight: '600' }}>
        {text}
      </Text>
    </View>
  );
  // Also when the last one was dismissed.
  if (!attention) {
    return line(
      saved,
      sync.waiting > 0
        ? 'cloud-upload-outline'
        : current
          ? 'cloud-done-outline'
          : 'cloud-offline-outline',
      c.text,
    );
  }
  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${t('mobile.sync.attention')}. ${sync.waiting > 0 ? saved : ''}`.trim()}
        accessibilityHint={t('mobile.sync.attentionHint')}
        onPress={() => setOpen(true)}
        style={{
          minHeight: TARGET,
          minWidth: TARGET,
          justifyContent: 'center',
          paddingHorizontal: 12,
          borderRadius: 10,
          backgroundColor: c.error,
        }}
      >
        {line(t('mobile.sync.attention'), 'alert-circle-outline', c.onError)}
        {sync.waiting > 0 && line(saved, 'cloud-upload-outline', c.onError)}
      </Pressable>
      {open && (
        <Sheet title={t('mobile.problems.title')} onClose={() => setOpen(false)}>
          <Text>{t('mobile.problems.text')}</Text>
          {sync.problems.map((problem) => {
            const what = words.problem(problem);
            return (
              <View key={problem.opId} style={{ gap: 8 }}>
                <Text kind="strong">{what}</Text>
                <Text>
                  {t(REASONS.has(problem.error) ? problem.error : 'mobile.problems.unknown')}
                </Text>
                <Button
                  kind="secondary"
                  label={t('mobile.problems.dismiss')}
                  accessibilityLabel={t('mobile.problems.dismissThis', { action: what })}
                  onPress={() => void sync.dismiss(problem.opId)}
                />
              </View>
            );
          })}
          <Button label={t('mobile.close')} onPress={() => setOpen(false)} />
        </Sheet>
      )}
    </>
  );
}
