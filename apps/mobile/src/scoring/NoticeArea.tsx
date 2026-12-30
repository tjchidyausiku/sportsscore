import { useEffect, useEffectEvent, useState } from 'react';
import { Pressable, ScrollView, View } from 'react-native';
import { useI18n } from '@/i18n';
import { GAP } from '@/theme';
import { Button, Icon, Sheet, SheetSteps, Text, useTone } from '@/ui';
import { NoticeBanners, TakeOverSheet, type Notice } from './MatchNotices';
import { lineHeight } from './room';
import type { MatchView } from './useMatch';

/**
 * The notices of the live page. In full when they fit within `limit`, otherwise one row with the
 * most urgent one, which opens them all: nothing in here has to be found by scrolling. Keep it
 * mounted: a question that is open stays when the notices change.
 */
export function NoticeArea(props: {
  view: MatchView;
  notices: Notice[];
  /** The most that they may take. */
  limit: number;
  /** To keep clear below. */
  bottom: number;
  /** Changes with the size of the screen and of the text. */
  layout: string;
  fontScale: number;
  /** Told how high they are once it is known in which form they are shown. */
  onHeight: (height: number) => void;
}) {
  const { view, notices, limit, bottom, layout, fontScale, onHeight } = props;
  const { sync } = view;
  const { t } = useI18n();
  const [step, setStep] = useState<'details' | 'takeOver' | null>(null);
  /** How high these notices are in full, on this screen. */
  const [full, setFull] = useState({ of: '', height: 0 });
  const [first] = notices;
  const tone = useTone(first?.tone ?? 'info');

  const texts = notices.map((notice) => notice.text);
  const now = [layout, ...texts].join('\n');
  const known = first !== undefined && full.of === now;
  const row = known && full.height > limit;
  const rowHeight = lineHeight(fontScale) + bottom;
  const height = known ? (row ? rowHeight : full.height) : null;
  const tell = useEffectEvent(onHeight);
  useEffect(() => {
    if (height !== null) tell(height);
  }, [height, layout]);

  // What it was about is gone. It does not open again by itself later.
  if (step !== null && (step === 'takeOver' ? sync.takenOverBy === null : !first)) setStep(null);
  if (!first) return null;

  const banners = <NoticeBanners notices={notices} onTakeOver={() => setStep('takeOver')} />;
  const [ground, ink, icon] = tone;
  return (
    <>
      <View
        // Measured anew on another screen, also when the height is the same.
        key={layout}
        testID="notices"
        style={{ flexGrow: 0, flexShrink: 0 }}
      >
        {row ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={texts.join(' ')}
            accessibilityLiveRegion={first.tone === 'error' ? 'assertive' : 'polite'}
            onPress={() => setStep('details')}
            style={{
              height: rowHeight,
              paddingBottom: bottom,
              paddingHorizontal: GAP,
              flexDirection: 'row',
              alignItems: 'center',
              gap: 10,
              backgroundColor: ground,
            }}
          >
            <Icon name={icon} color={ink} />
            <Text
              kind="small"
              color={ink}
              numberOfLines={1}
              style={{ flexGrow: 1, flexShrink: 1, fontWeight: '600' }}
            >
              {first.text}
            </Text>
            {notices.length > 1 && (
              <Text kind="small" color={ink} numberOfLines={1} style={{ fontWeight: '600' }}>
                {`+${notices.length - 1}`}
              </Text>
            )}
            <Icon name="chevron-up-outline" color={ink} />
          </Pressable>
        ) : (
          <ScrollView
            // Other notices of the same height would not be reported.
            key={now}
            style={{ flexGrow: 0, maxHeight: limit }}
            contentContainerStyle={{
              gap: 8,
              paddingHorizontal: GAP,
              paddingTop: 8,
              paddingBottom: 8 + bottom,
            }}
            onContentSizeChange={(_, high) => setFull({ of: now, height: high })}
          >
            {banners}
          </ScrollView>
        )}
      </View>
      {step && (
        <SheetSteps>
          {step === 'takeOver' ? (
            <TakeOverSheet
              sync={sync}
              name={sync.takenOverBy ?? ''}
              onClose={() => setStep(null)}
            />
          ) : (
            <Sheet title={t('workspace.details')} onClose={() => setStep(null)}>
              {banners}
              <Button kind="secondary" label={t('mobile.close')} onPress={() => setStep(null)} />
            </Sheet>
          )}
        </SheetSteps>
      )}
    </>
  );
}
