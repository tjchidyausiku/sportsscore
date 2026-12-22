import { BadRequestException, type Provider } from '@nestjs/common';
import type { SportDefinition, SportRegistry } from '@ss/sport-engine';
import { SPORTS } from '@ss/sports';

/** Injection token for the sport registry; tests may override it with extra sports. */
export const SPORT_REGISTRY = Symbol('SPORT_REGISTRY');

export const sportRegistryProvider: Provider<SportRegistry> = {
  provide: SPORT_REGISTRY,
  useValue: SPORTS,
};

/**
 * The sport whose key is exactly `key`, else 400 sports.unknown. The key is
 * untrusted input, so it is compared against the listed keys rather than used
 * as a property name (`constructor` and `__proto__` are just unknown keys).
 */
export function requireSport(registry: SportRegistry, key: string): SportDefinition {
  const sport = registry.list().find((s) => s.key === key);
  if (!sport) throw new BadRequestException({ message: 'sports.unknown' });
  return sport;
}
