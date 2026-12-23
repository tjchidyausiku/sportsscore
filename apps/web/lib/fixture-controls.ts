import type { FixtureStatus } from '@ss/sdk';

/** A status an admin can move a fixture to by hand, and the label of its button. */
export interface StatusAction {
  to: FixtureStatus;
  labelKey: string;
}

const POSTPONE = { to: 'POSTPONED', labelKey: 'fixtures.action.postpone' } as const;
const CANCEL = { to: 'CANCELLED', labelKey: 'fixtures.action.cancel' } as const;
const ABANDON = { to: 'ABANDONED', labelKey: 'fixtures.action.abandon' } as const;
const REINSTATE = { to: 'SCHEDULED', labelKey: 'fixtures.action.reinstate' } as const;

/**
 * The moves the API's PATCH allows from each status (anything else is 400
 * `fixtures.invalidStatus`). A result moves a fixture to and from COMPLETED
 * instead, so a completed fixture has none until its result is cleared.
 */
const ACTIONS: Record<FixtureStatus, readonly StatusAction[]> = {
  SCHEDULED: [POSTPONE, CANCEL, ABANDON],
  POSTPONED: [REINSTATE, CANCEL],
  CANCELLED: [REINSTATE],
  LIVE: [ABANDON],
  COMPLETED: [],
  ABANDONED: [REINSTATE],
};

export function statusActions(status: FixtureStatus): readonly StatusAction[] {
  return ACTIONS[status];
}

/** Postponed and cancelled fixtures refuse a result (409 `fixtures.notPlayable`); abandoned ones take one. */
export function acceptsResult(status: FixtureStatus): boolean {
  return status !== 'POSTPONED' && status !== 'CANCELLED';
}
