import { useState } from 'react';
import { Pressable, useWindowDimensions, View } from 'react-native';
import { useI18n } from '@/i18n';
import { TARGET, usePalette } from '@/theme';
import { Button, Icon, Sheet, Text, type IconName } from '@/ui';
import { lineHeight } from './room';
import type { MatchView } from './useMatch';
import type { Words } from './words';

/**
 * Where the scorer's actions are. It only informs: scoring goes on whatever it says. It changes
 * after every action, so it is one line of one height, and moves nothing around it.
 */
export function SyncBadge({ view, words }: { view: MatchView; words: Words }) {
  const { sync, old, broken } = view;
  const { t } = useI18n();
  const c = usePalette();
  const { fontScale } = useWindowDimensions();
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
      {/* Where the line is too long, its letters get smaller. */}
      <Text
        kind="small"
        color={ink}
        numberOfLines={1}
        adjustsFontSizeToFit
        minimumFontScale={0.4}
        style={{ flexShrink: 1, fontWeight: '600' }}
      >
        {text}
      </Text>
    </View>
  );
  const row = {
    height: lineHeight(fontScale),
    flexDirection: 'row',
    alignItems: 'center',
  } as const;
  // Also when the last one was dismissed.
  if (!attention) {
    const icon =
      sync.waiting > 0
        ? 'cloud-upload-outline'
        : current
          ? 'cloud-done-outline'
          : 'cloud-offline-outline';
    return <View style={row}>{line(saved, icon, c.text)}</View>;
  }
  return (
    <View style={row}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${t('mobile.sync.attention')}. ${sync.waiting > 0 ? saved : ''}`.trim()}
        accessibilityHint={t('mobile.sync.attentionHint')}
        onPress={() => setOpen(true)}
        style={{
          minHeight: TARGET,
          minWidth: TARGET,
          flexShrink: 1,
          justifyContent: 'center',
          paddingHorizontal: 12,
          borderRadius: 10,
          backgroundColor: c.error,
        }}
      >
        {line(t('mobile.sync.attention'), 'alert-circle-outline', c.onError)}
      </Pressable>
      {open && (
        <Sheet title={t('mobile.problems.title')} onClose={() => setOpen(false)}>
          <Text>{t('mobile.problems.text')}</Text>
          {sync.waiting > 0 && <Text>{saved}</Text>}
          {sync.problems.map((problem) => {
            const what = words.problem(problem);
            return (
              <View key={problem.opId} style={{ gap: 8 }}>
                <Text kind="strong">{what}</Text>
                <Text>{words.reason(problem.error)}</Text>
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
    </View>
  );
}
