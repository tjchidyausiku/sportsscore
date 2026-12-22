import { createSportRegistry } from '@ss/sport-engine';
import type { SportRegistry } from '@ss/sport-engine';
import { basketball } from '@ss/sport-basketball';
import { football } from '@ss/sport-football';
import { netball } from '@ss/sport-netball';
import { rugby } from '@ss/sport-rugby';

export const SPORTS: SportRegistry = createSportRegistry([football, rugby, netball, basketball]);
export { basketball, football, netball, rugby };
