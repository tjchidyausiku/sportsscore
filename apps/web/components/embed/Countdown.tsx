'use client';

import { useEffect, useState } from 'react';

const UNITS = ['days', 'hours', 'minutes', 'seconds'] as const;

/**
 * The time left until `target`. Nothing on the server and before hydration: a
 * number there would be wrong by the time it is read, and would stay so without
 * JavaScript. The kickoff's date and time stand beside it.
 */
export function Countdown({
  target,
  labels,
  started,
}: {
  /** UTC instant (ISO). */
  target: string;
  /** Already translated. */
  labels: Record<(typeof UNITS)[number], string>;
  started: string;
}) {
  const [left, setLeft] = useState<number | null>(null);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const tick = () => {
      const ms = Math.max(0, Date.parse(target) - Date.now());
      setLeft(Math.ceil(ms / 1000));
      // At the next whole second, so that none is skipped.
      if (ms > 0) timer = setTimeout(tick, ms % 1000 || 1000);
    };
    tick();
    return () => clearTimeout(timer);
  }, [target]);

  const values = left
    ? {
        days: Math.floor(left / 86_400),
        hours: Math.floor(left / 3600) % 24,
        minutes: Math.floor(left / 60) % 60,
        seconds: left % 60,
      }
    : null;
  return (
    <div>
      {/* Always there, so that its one change is announced. The ticking timer is not. */}
      <p role="status" className="text-center text-lg font-bold">
        {left === 0 && started}
      </p>
      {values && (
        <div role="timer" className="grid grid-cols-4 gap-2 text-center">
          {UNITS.map((unit) => (
            <div key={unit} className="min-w-0 rounded-lg bg-(--brand) py-2 text-(--brand-text)">
              <div className="text-2xl leading-tight font-bold tabular-nums">{values[unit]}</div>
              <div className="text-xs">{labels[unit]}</div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
