import { describe, expect, it } from 'vitest';
import { formatInZone } from '../src/index';

describe('formatInZone', () => {
  it('shows Harare local time on a 24-hour clock', () => {
    expect(formatInZone(new Date('2026-12-21T13:00:00Z'), 'Africa/Harare', 'en-ZW')).toContain('15:00');
  });
  it('is zone-aware', () => {
    expect(formatInZone(new Date('2026-12-21T13:00:00Z'), 'UTC', 'en')).toContain('13:00');
  });
});
