import { useEffect, useState } from 'react';
import { AppState, useWindowDimensions, View } from 'react-native';
import { useI18n } from '@/i18n';
import { Icon, Text } from '@/ui';
import { usePalette } from '@/theme';
import { lineHeight } from './room';
import { otherSide, type Side } from './rules';
import { holderOf } from './seating';
import type { MatchView } from './useMatch';

/** Without news for so long, a phone that follows the clock may go on with its own. */
export const QUIET_AFTER_MS = 60_000;
const TICK_MS = 5000;

/** The phone's time, now and then, while the app is in front. */
function useNow(): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const tick = () => setNow(Date.now());
    let timer = setInterval(tick, TICK_MS);
    const subscription = AppState.addEventListener('change', (status) => {
      if (status === 'inactive') return;
      clearInterval(timer);
      if (status !== 'active') return;
      tick();
      timer = setInterval(tick, TICK_MS);
    });
    return () => {
      clearInterval(timer);
      subscription.remove();
    };
  }, []);
  return now;
}

/** Whether the server has not said for a minute how the match stands. */
export function useQuiet({ seat: { heardAt } }: MatchView): boolean {
  return useNow() - heardAt >= QUIET_AFTER_MS;
}

/** Who records the other team, and since when this phone may be behind. */
function useOtherPhone({ seat, pack }: MatchView, sides: readonly Side[]): string | null {
  const { t } = useI18n();
  const now = useNow();
  const [own] = sides;
  if (own === undefined || sides.length !== 1) return null;
  const side = otherSide(own);
  const team = pack.fixture[side].name;
  const holder = holderOf(pack, seat.deviceId, side);
  const who =
    holder === null
      ? t('mobile.other.notJoined', { team })
      : t('mobile.other.joined', { team, name: holder || t('mobile.other.phone') });
  // The phone's clock can be set back.
  const seconds = Math.max(0, Math.floor((now - seat.heardAt) / 1000));
  const minutes = Math.floor(seconds / 60);
  const when =
    seconds < 10
      ? t('mobile.other.now')
      : seconds < 60
        ? t('mobile.other.seconds', { count: Math.floor(seconds / 10) * 10 })
        : minutes < 60
          ? t('mobile.other.minutes', { count: minutes })
          : t('mobile.other.hours', { count: Math.floor(minutes / 60) });
  return `${who} · ${when}`;
}

/**
 * The line about the other phone, where this one records one team. It changes by itself all the
 * time, so it has one height, and is not read out unasked. Whether it is there follows from
 * `sides` alone: where nothing may move, they are those that the page was opened with.
 */
export function OtherPhone({ view, sides }: { view: MatchView; sides: readonly Side[] }) {
  const text = useOtherPhone(view, sides);
  const c = usePalette();
  const { fontScale } = useWindowDimensions();
  if (text === null) return null;
  // In large letters it takes two lines.
  const lines = fontScale > 1.15 ? 2 : 1;
  return (
    <View
      testID="otherPhone"
      style={{
        height: lines === 1 ? lineHeight(fontScale) : 2 * 20 * fontScale + 8,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
      }}
    >
      <Icon name="phone-portrait-outline" size={18} color={c.text} />
      <Text
        kind="small"
        numberOfLines={lines}
        adjustsFontSizeToFit
        minimumFontScale={0.4}
        style={{ flexShrink: 1 }}
      >
        {text}
      </Text>
    </View>
  );
}
