import 'server-only';
import type { SportDefinition } from '@ss/sport-engine';
import { SPORTS } from '@ss/sports';

/** A sport's rules; undefined for one that is no longer registered. */
export const sportOf = (key: string): SportDefinition | undefined =>
  SPORTS.list().find((sport) => sport.key === key);
