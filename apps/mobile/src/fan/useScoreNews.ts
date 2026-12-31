import { useIsFocused } from 'expo-router';
import { useEffect, useRef } from 'react';
import { AccessibilityInfo } from 'react-native';

/**
 * Tells a screen reader when the score of the match on screen changes, after what it is
 * saying. Nothing else on the page speaks by itself, least of all the clock.
 */
export function useScoreNews(score: string | null): void {
  const focused = useIsFocused();
  const last = useRef<string | null>(null);
  useEffect(() => {
    const before = last.current;
    if (score === null) return;
    last.current = score;
    if (before === null || before === score || !focused) return;
    AccessibilityInfo.announceForAccessibilityWithOptions(score, { queue: true });
  }, [score, focused]);
}
