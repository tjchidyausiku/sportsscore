import type { Translator } from '@ss/i18n';
import { useRef } from 'react';
import { PixelRatio, Text as NativeText, View, type TextStyle } from 'react-native';
import { useI18n } from '@/i18n';
import { palettes } from '@/theme';
import { TeamBadge } from '@/ui';
import type { ShareNote } from './report';

/**
 * All that is on the picture of a result. It is forwarded without limit and players may be
 * children, so nothing in it can hold the name of a person. Keep it that way.
 */
export interface ResultCardData {
  competition: string;
  home: { name: string; logoUrl: string | null };
  away: { name: string; logoUrl: string | null };
  homeScore: number;
  awayScore: number;
  date: string;
  venue: string | null;
  /** Minutes only. */
  scoringTimes: { home: string[]; away: string[] };
}

/** The size of the picture, in pixels. */
export const CARD = { width: 1080, height: 1350 };

/** What the crest and the margins leave for a name and its score. */
const ROOM = 732;
/** About how wide a digit of the score is. */
const DIGIT = 95;
/** About how wide a bold letter is, for its size. */
const LETTER = 0.62;

/** The size of text with which a name fits on two lines beside its score. It may still end in "…" if very long. */
function nameSize(name: string, score: number): number {
  const longest = Math.max(...name.split(/\s+/).map((word) => word.length));
  // Lines break between words, so they are not all full.
  const line = Math.max(longest, (name.length / 2) * 1.15);
  return Math.round(
    Math.min(68, Math.max(30, (ROOM - DIGIT * String(score).length) / (line * LETTER))),
  );
}

/** So many characters of the scoring times fit on their two lines. */
const TIMES = 80;

/** The scoring times, or as many as fit and how many more there are. */
function timesLine(times: string[], t: Translator): string {
  const all = times.join('  ');
  if (all.length <= TIMES) return all;
  for (let shown = times.length - 1; shown > 0; shown--) {
    const more = t('mobile.share.moreTimes', { count: times.length - shown });
    const text = [...times.slice(0, shown), more].join('  ');
    if (text.length <= TIMES) return text;
  }
  return all;
}

/**
 * The picture of a result. It looks the same on every phone: its size is in pixels, and it
 * follows neither the phone's size of text nor its dark mode.
 */
export function ResultCard(props: {
  card: ResultCardData;
  /** What the picture says about the result, wherever it ends up; null for the official one. */
  note: ShareNote;
  onSettled?: () => void;
}) {
  const { card, note, onSettled } = props;
  const { t } = useI18n();
  const c = palettes.light;
  const px = (n: number) => n / PixelRatio.get();
  const settled = useRef(new Set<string>());
  /** A crest is there or will not come. */
  const settle = (side: 'home' | 'away') => () => {
    settled.current.add(side);
    if (settled.current.size === 2) onSettled?.();
  };

  const line = (
    text: string | number,
    size: number,
    { lines = 2, ...style }: TextStyle & { lines?: number } = {},
  ) => (
    <NativeText
      allowFontScaling={false}
      numberOfLines={lines}
      ellipsizeMode="tail"
      adjustsFontSizeToFit
      minimumFontScale={0.75}
      style={{ fontSize: px(size), lineHeight: px(size * 1.2), color: c.text, ...style }}
    >
      {text}
    </NativeText>
  );
  const team = (side: 'home' | 'away', score: number) => (
    <View style={{ gap: px(20) }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: px(32) }}>
        <TeamBadge {...card[side]} size={px(140)} palette={c} onSettled={settle(side)} />
        <View style={{ flex: 1 }}>
          {line(card[side].name, nameSize(card[side].name, score), { fontWeight: '700' })}
        </View>
        {line(score, 150, { lines: 1, fontWeight: '800', fontVariant: ['tabular-nums'] })}
      </View>
      {card.scoringTimes[side].length > 0 &&
        line(timesLine(card.scoringTimes[side], t), 34, { color: c.muted })}
    </View>
  );
  return (
    <View style={{ width: px(CARD.width), height: px(CARD.height), backgroundColor: c.background }}>
      <View style={{ gap: px(16), padding: px(72), backgroundColor: c.brand }}>
        {line(card.competition, 52, { color: c.onBrand, fontWeight: '700' })}
        {line([card.date, card.venue].filter(Boolean).join(' · '), 36, { color: c.onBrand })}
      </View>
      {note && (
        <View
          style={{ paddingHorizontal: px(72), paddingVertical: px(24), backgroundColor: c.text }}
        >
          {line(t(note === 'provisional' ? 'public.provisional' : 'mobile.share.notOfficial'), 44, {
            color: c.background,
            fontWeight: '700',
          })}
        </View>
      )}
      <View style={{ flex: 1, justifyContent: 'space-evenly', paddingHorizontal: px(72) }}>
        {team('home', card.homeScore)}
        <View style={{ height: px(3), backgroundColor: c.line }} />
        {team('away', card.awayScore)}
      </View>
      <View style={{ paddingHorizontal: px(72), paddingBottom: px(56) }}>
        {line('SportsScore', 34, { lines: 1, color: c.link, fontWeight: '700' })}
      </View>
    </View>
  );
}
