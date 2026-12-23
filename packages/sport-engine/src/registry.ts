import { validateTableConfig } from './standings';
import type { SideResult, SportDefinition } from './types';

export interface SportRegistry {
  get(key: string): SportDefinition | undefined;
  list(): SportDefinition[];
}

const RESERVED = new Set(['__proto__', 'constructor', 'prototype']);
const BASE_VARIABLES = ['P', 'W', 'D', 'L', 'F', 'A'];
const KEY_PATTERN = /^[a-z]+$/;

function fail(def: { key?: unknown }, msg: string): never {
  throw new Error(`sport definition ${String(def.key)}: ${msg}`);
}

function checkKeys(def: SportDefinition, what: string, keys: readonly string[]): void {
  for (const k of keys) {
    if (RESERVED.has(k)) fail(def, `reserved key "${k}" in ${what}`);
  }
}

function checkUnique(def: SportDefinition, what: string, keys: readonly string[]): void {
  if (new Set(keys).size !== keys.length) fail(def, `duplicate ${what}`);
}

/** Throws when a sport definition is malformed. Pure; safe to call on untrusted definitions. */
export function validateDefinition(def: SportDefinition): void {
  if (typeof def.key !== 'string' || !KEY_PATTERN.test(def.key) || RESERVED.has(def.key)) {
    fail(def, 'key must match ^[a-z]+$');
  }

  const { count, minutes, overtimeMinutes } = def.periods;
  if (!Number.isInteger(count) || count <= 0) fail(def, 'periods.count must be a positive integer');
  if (!Number.isFinite(minutes) || minutes <= 0) fail(def, 'periods.minutes must be positive');
  if (overtimeMinutes !== undefined && (!Number.isFinite(overtimeMinutes) || overtimeMinutes <= 0)) {
    fail(def, 'periods.overtimeMinutes must be positive');
  }

  const positionKeys = def.positions.map((p) => p.key);
  checkKeys(def, 'positions', positionKeys);
  checkUnique(def, 'position', positionKeys);

  checkKeys(def, 'side fields', def.sideFields);
  checkUnique(def, 'side field', def.sideFields);
  if (def.sideFields.includes('score')) fail(def, 'side field "score" is reserved');

  const actionKeys = def.actions.map((a) => a.key);
  checkKeys(def, 'actions', actionKeys);
  checkUnique(def, 'action', actionKeys);
  const positionSet = new Set(positionKeys);
  const sideSet = new Set(def.sideFields);
  for (const a of def.actions) {
    checkKeys(def, `action ${a.key} effects.side`, Object.keys(a.effects.side ?? {}));
    checkKeys(def, `action ${a.key} effects.player`, Object.keys(a.effects.player ?? {}));
    checkKeys(def, `action ${a.key} effects.secondaryPlayer`, Object.keys(a.effects.secondaryPlayer ?? {}));
    for (const k of Object.keys(a.effects.side ?? {})) {
      if (!sideSet.has(k)) fail(def, `action ${a.key} effects.side "${k}" is not a side field`);
    }
    for (const p of a.allowedPositions ?? []) {
      if (!positionSet.has(p)) fail(def, `action ${a.key} allowedPositions names unknown position "${p}"`);
    }
  }

  const playerStats = new Set(
    def.actions.flatMap((a) =>
      Object.keys({ ...a.effects.player, ...a.effects.secondaryPlayer }),
    ),
  );
  for (const l of def.leaders) {
    if (!playerStats.has(l.stat)) fail(def, `leaders stat "${l.stat}" comes from no action`);
  }

  checkKeys(def, 'table columns', def.table.columns.map((c) => c.key));

  const zero = (): SideResult => {
    const s: SideResult = { score: 0 };
    for (const f of def.sideFields) Object.defineProperty(s, f, { value: 0, enumerable: true });
    return s;
  };
  const vars = Object.keys(def.matchVariables(zero(), zero()));
  checkKeys(def, 'matchVariables', vars);
  validateTableConfig(def.table, [...BASE_VARIABLES, ...vars]);
}

export function createSportRegistry(defs: SportDefinition[]): SportRegistry {
  const byKey = new Map<string, SportDefinition>();
  for (const def of defs) {
    validateDefinition(def);
    if (byKey.has(def.key)) throw new Error(`duplicate sport key ${def.key}`);
    byKey.set(def.key, def);
  }
  const sorted = [...byKey.values()].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  return {
    get: (key) => byKey.get(key),
    list: () => [...sorted],
  };
}
