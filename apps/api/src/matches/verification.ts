import { ConflictException } from '@nestjs/common';
import {
  publicVerification,
  type Fixture,
  type PublicVerification,
  type Verification,
} from '@ss/db';
import type { TenantTx } from '../club/common';

export const FINISHED = 'scoring.finished';

/**
 * How far the result of a match is agreed to. All of it works in the caller's transaction,
 * which must hold the fixture's row lock.
 */

/** A sign-off agrees to the match as it was, so whatever changes the match removes them. */
export async function clearSignOffs(tx: TenantTx, fixtureId: string): Promise<void> {
  await tx.matchSignOff.deleteMany({ where: { fixtureId } });
}

/**
 * The signatures by account, of the teams or the league. The referee's stays: use it where the
 * record is still the one that the referee signed.
 */
export async function clearAccountSignOffs(tx: TenantTx, fixtureId: string): Promise<void> {
  await tx.matchSignOff.deleteMany({
    where: { fixtureId, method: { in: ['account', 'league'] } },
  });
}

/** The setting "The referee must sign" of the competition that a division belongs to. */
async function settingOf(db: TenantTx, divisionId: string): Promise<boolean> {
  const division = await db.division.findUnique({
    where: { id: divisionId },
    select: { seasonId: true },
  });
  const season = division
    ? await db.season.findUnique({
        where: { id: division.seasonId },
        select: { competition: { select: { refereeMustSign: true } } },
      })
    : null;
  return season?.competition.refereeMustSign ?? false;
}

/**
 * Whether the referee has to sign the match. One with a result keeps the setting that it got its
 * result with. A result that an admin typed needs nobody.
 */
export async function needsReferee(
  db: TenantTx,
  {
    divisionId,
    resultSource,
    refereeMustSign,
  }: Pick<Fixture, 'divisionId' | 'resultSource' | 'refereeMustSign'>,
): Promise<boolean> {
  if (resultSource === 'MANUAL') return false;
  return refereeMustSign ?? settingOf(db, divisionId);
}

/**
 * The match has a result now, and takes over the setting, unless it did so with an earlier one.
 * Whatever removes the result sets it to null.
 */
export async function keepSetting(tx: TenantTx, fixtureId: string): Promise<void> {
  const fixture = await tx.fixture.findUniqueOrThrow({
    where: { id: fixtureId },
    select: { divisionId: true, refereeMustSign: true },
  });
  if (fixture.refereeMustSign !== null) return;
  const refereeMustSign = await settingOf(tx, fixture.divisionId);
  await tx.fixture.update({ where: { id: fixtureId }, data: { refereeMustSign } });
}

/**
 * The only place that writes `Fixture.verification`. Call it after every write that changes
 * the result or its source, the sign-offs, or whether two teams record the match.
 */
export async function refreshVerification(tx: TenantTx, fixtureId: string): Promise<void> {
  const fixture = await tx.fixture.findUnique({
    where: { id: fixtureId },
    select: {
      status: true,
      divisionId: true,
      resultSource: true,
      refereeMustSign: true,
      verification: true,
    },
  });
  if (!fixture) return;
  const { status, resultSource, verification: before } = fixture;
  const counts = status === 'COMPLETED' && resultSource === 'EVENTS';
  const now = counts ? await verificationOf(tx, fixtureId, await needsReferee(tx, fixture)) : null;
  if (now !== before) {
    await tx.fixture.update({ where: { id: fixtureId }, data: { verification: now } });
  }
}

/** What the public sees of it: whoever changes that tells the open pages. */
export async function publicVerificationOf(
  tx: TenantTx,
  fixtureId: string,
): Promise<PublicVerification | null> {
  const fixture = await tx.fixture.findUnique({
    where: { id: fixtureId },
    select: { status: true, verification: true },
  });
  return fixture && publicVerification(fixture);
}

async function verificationOf(
  tx: TenantTx,
  fixtureId: string,
  needed: boolean,
): Promise<Verification | null> {
  const signOffs = await tx.matchSignOff.findMany({
    where: { fixtureId },
    select: { role: true, method: true, recordHash: true },
  });
  const state = await tx.matchState.findUnique({
    where: { fixtureId },
    select: { twoTeam: true },
  });
  if (signOffs.some((s) => s.method === 'league')) return 'league';
  if (!state?.twoTeam) {
    if (needed && !signOffs.some((s) => s.role === 'REFEREE')) return 'provisional';
    return signOffs.some((s) => s.method === 'typed') ? 'onePhone' : null;
  }
  const by = (role: string) => signOffs.find((s) => s.role === role && s.method === 'account');
  const [home, away] = [by('HOME_TEAM'), by('AWAY_TEAM')];
  return home && away && home.recordHash === away.recordHash ? 'confirmed' : 'provisional';
}

/**
 * An entry or a lineup has changed, by whatever route. The signatures go, and the result of a
 * match of two teams has to be made again: see `ResultRenewalService`. One that an admin typed
 * stands, and one phone finishes its match again itself.
 */
export async function recordChanged(tx: TenantTx, fixtureId: string): Promise<void> {
  await markStale(tx, fixtureId);
  await clearSignOffs(tx, fixtureId);
  await refreshVerification(tx, fixtureId);
}

/** Call it before the verification changes. */
async function markStale(tx: TenantTx, fixtureId: string): Promise<void> {
  const fixture = await tx.fixture.findUnique({
    where: { id: fixtureId },
    select: { status: true, resultSource: true, verification: true },
  });
  if (fixture?.status !== 'COMPLETED' || fixture.resultSource !== 'EVENTS') return;
  if (fixture.verification !== 'provisional') {
    // It stays so until the score changes, whatever else arrives before that.
    await tx.matchState.updateMany({ where: { fixtureId }, data: { tellCorrection: true } });
  }
  await tx.matchState.updateMany({
    where: { fixtureId, twoTeam: true },
    data: { resultStale: true, resultProblem: null },
  });
}

/**
 * Whether followers hear of it when the entries make another score now. What counts is what they
 * were told: who read "provisional" knows that it may change, and hears nothing. Who read the
 * score as final hears once that it changed, also when the result has become provisional since,
 * with the same score. A result that is typed or cleared starts anew.
 */
export async function tellsCorrection(tx: TenantTx, fixtureId: string): Promise<boolean> {
  const state = await tx.matchState.findUnique({
    where: { fixtureId },
    select: { tellCorrection: true },
  });
  if (state?.tellCorrection) return true;
  return (await publicVerificationOf(tx, fixtureId)) !== 'provisional';
}

/**
 * After an admin has confirmed the result, people with limited teams change nothing any more.
 * `all`: the caller may act for every team.
 */
export async function isSettled(
  tx: TenantTx,
  fixtureId: string,
  { all }: { all: boolean },
): Promise<boolean> {
  if (all) return false;
  const fixture = await tx.fixture.findUnique({
    where: { id: fixtureId },
    select: { verification: true },
  });
  return fixture?.verification === 'league';
}

/** Refuses a change of a match that is settled for the caller: see `isSettled`. */
export async function assertNotSettled(
  tx: TenantTx,
  fixtureId: string,
  who: { all: boolean },
): Promise<void> {
  if (await isSettled(tx, fixtureId, who)) throw new ConflictException({ message: FINISHED });
}
