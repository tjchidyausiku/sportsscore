import { Controller, Get, Inject, UseGuards } from '@nestjs/common';
import type { SportDefinition, SportRegistry, TableConfig } from '@ss/sport-engine';
import { JwtGuard } from '../auth/jwt.guard';
import { SPORT_REGISTRY } from './sport-registry.provider';

export interface SportView {
  key: string;
  nameKey: string;
  periods: SportDefinition['periods'];
  positions: SportDefinition['positions'];
  actions: { key: string; labelKey: string; requiresPlayer: boolean; secondary: string | null }[];
  sideFields: string[];
  allowsDraw: boolean;
  table: TableConfig;
}

export function toSportView(s: SportDefinition): SportView {
  return {
    key: s.key,
    nameKey: s.nameKey,
    periods: s.periods,
    positions: s.positions,
    actions: s.actions.map((a) => ({
      key: a.key,
      labelKey: a.labelKey,
      requiresPlayer: a.requiresPlayer,
      secondary: a.secondary,
    })),
    sideFields: s.sideFields,
    allowsDraw: s.allowsDraw,
    table: s.table,
  };
}

@Controller('sports')
@UseGuards(JwtGuard)
export class SportsController {
  constructor(@Inject(SPORT_REGISTRY) private readonly registry: SportRegistry) {}

  @Get()
  list(): SportView[] {
    return this.registry.list().map(toSportView);
  }
}
