import { verificationOf, type PublicFixture } from '@ss/sdk';
import { useIsFocused } from 'expo-router';
import { useEffect, useRef } from 'react';
import { AccessibilityInfo } from 'react-native';
import { useI18n } from '@/i18n';
import { scoreWords } from './words';

/**
 * Tells a screen reader when the score of the match on screen changes, after what it is
 * saying. Nothing else on the page speaks by itself, least of all the clock. As with the
 * messages to followers, whatever becomes of a provisional result is no news.
 */
export function useScoreNews(fixture: PublicFixture | null): void {
  const { t } = useI18n();
  const focused = useIsFocused();
  const score = fixture && scoreWords(t, fixture);
  const provisional = fixture !== null && verificationOf(fixture) === 'provisional';
  const last = useRef<{ score: string; provisional: boolean } | null>(null);
  useEffect(() => {
    const before = last.current;
    if (score === null) return;
    last.current = { score, provisional };
    if (before === null || before.score === score || before.provisional || !focused) return;
    AccessibilityInfo.announceForAccessibilityWithOptions(score, { queue: true });
  }, [score, provisional, focused]);
}
