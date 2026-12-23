'use client';

import { useEffect } from 'react';
import { HEIGHT_MESSAGE, MEASURE_MESSAGE } from '@/lib/embed';

/**
 * Tells the page around a widget how tall the widget is, at first and whenever that
 * changes. Any website may read the message: it holds nothing but the number. It is
 * the height of the content, never of the frame, so a growing frame changes nothing.
 */
export function HeightReporter() {
  useEffect(() => {
    const { parent } = window;
    if (parent === window) return;
    const report = () => {
      const height = Math.ceil(document.body.getBoundingClientRect().height);
      parent.postMessage({ type: HEIGHT_MESSAGE, height }, '*');
    };
    const answer = ({ source, data }: MessageEvent<{ type?: unknown } | null>) => {
      if (source === parent && data?.type === MEASURE_MESSAGE) report();
    };
    // Also calls back once at the start.
    const observer = new ResizeObserver(report);
    observer.observe(document.body);
    window.addEventListener('message', answer);
    return () => {
      observer.disconnect();
      window.removeEventListener('message', answer);
    };
  }, []);
  return null;
}
