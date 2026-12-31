import { ConflictException } from '@nestjs/common';
import type { Verification } from '@ss/db';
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
 * The only place that writes `Fixture.verification`. Call it after every write that changes
 * the result or its source, the sign-offs, or whether two teams record the match.
 */
export async function refreshVerification(tx: TenantTx, fixtureId: string): Promise<void> {
  const fixture = await tx.fixture.findUnique({
    where: { id: fixtureId },
    select: { status: true, resultSource: true, verification: true },
  });
  if (!fixture) return;
  const { status, resultSource, verification: before } = fixture;
  const counts = status === 'COMPLETED' && resultSource === 'EVENTS';
  const now = counts ? await verificationOf(tx, fixtureId) : null;
  if (now !== before) {
    await tx.fixture.update({ where: { id: fixtureId }, data: { verification: now } });
  }
}

async function verificationOf(tx: TenantTx, fixtureId: string): Promise<Verification | null> {
  const signOffs = await tx.matchSignOff.findMany({
    where: { fixtureId },
    select: { role: true, method: true, recordHash: true },
  });
  const state = await tx.matchState.findUnique({
    where: { fixtureId },
    select: { twoTeam: true },
  });
  if (!state?.twoTeam) return signOffs.some((s) => s.method === 'typed') ? 'onePhone' : null;
  if (signOffs.some((s) => s.method === 'league')) return 'league';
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
  await clearSignOffs(tx, fixtureId);
  await markStale(tx, fixtureId);
  await refreshVerification(tx, fixtureId);
}

async function markStale(tx: TenantTx, fixtureId: string): Promise<void> {
  const fixture = await tx.fixture.findUnique({
    where: { id: fixtureId },
    select: { status: true, resultSource: true },
  });
  if (fixture?.status !== 'COMPLETED' || fixture.resultSource !== 'EVENTS') return;
  await tx.matchState.updateMany({
    where: { fixtureId, twoTeam: true },
    data: { resultStale: true, resultProblem: null },
  });
}

/**
 * After an admin has confirmed the result, people with limited teams change nothing any more.
 * `all`: the caller may act for every team.
 */
export async function assertNotSettled(
  tx: TenantTx,
  fixtureId: string,
  { all }: { all: boolean },
): Promise<void> {
  if (all) return;
  const fixture = await tx.fixture.findUnique({
    where: { id: fixtureId },
    select: { verification: true },
  });
  if (fixture?.verification === 'league') throw new ConflictException({ message: FINISHED });
}
