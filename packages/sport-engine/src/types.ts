export type SideResult = { score: number } & Record<string, number>;
export type Outcome = 'W' | 'D' | 'L';

export interface ActionType {
  key: string;
  labelKey: string;
  requiresPlayer: boolean;
  secondary: 'assist' | 'subOn' | null;
  substitution?: true;
  sendOff?: true;
  /** When set, the acting player's lineup position must be in this list. */
  allowedPositions?: string[];
  effects: {
    score?: number;
    opponentScore?: number;
    side?: Record<string, number>;
    player?: Record<string, number>;
    secondaryPlayer?: Record<string, number>;
  };
}

export interface Position {
  key: string;
  labelKey: string;
  group: string;
}

export interface TableColumn {
  key: string;
  labelKey: string;
  kind: 'sum' | 'derived' | 'gamesBack';
  expr?: string;
  format: 'int' | 'dec1' | 'dec3';
}

export type SortKey = { column: string; dir: 'asc' | 'desc' } | { tieBreaker: 'h2h' | 'name' };

export interface TableConfig {
  columns: TableColumn[];
  sort: SortKey[];
}

export interface MatchEventInput {
  id: string;
  seq: number;
  type: string;
  side: 'home' | 'away';
  playerId?: string;
  secondaryPlayerId?: string;
  /** Cumulative milliseconds from kickoff. */
  clockMs: number;
  voided?: boolean;
}

export interface LineupInput {
  playerId: string;
  starter: boolean;
  position?: string;
}

export interface PlayerLine {
  playerId: string;
  side: 'home' | 'away';
  position?: string;
  minutesPlayed: number;
  sentOff: boolean;
  stats: Record<string, number>;
}

export interface MatchSummary {
  home: SideResult;
  away: SideResult;
  players: PlayerLine[];
}

export interface FantasyContext {
  group: string | null;
  sideConceded: number;
  outcome: Outcome;
}

export interface SportDefinition {
  key: string;
  version: number;
  nameKey: string;
  periods: { count: number; minutes: number; overtimeMinutes?: number };
  positions: Position[];
  actions: ActionType[];
  sideFields: string[];
  allowsDraw: boolean;
  /**
   * Per-side variables for table equations. Must return the same set of keys for every
   * match (standings throws otherwise); the keys are the sport's equation variable names.
   */
  matchVariables(side: SideResult, opp: SideResult): Record<string, number>;
  table: TableConfig;
  fantasy: { pointsFor(line: PlayerLine, ctx: FantasyContext): number };
}
