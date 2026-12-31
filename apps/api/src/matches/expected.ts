import { ConflictException, createParamDecorator, type ExecutionContext } from '@nestjs/common';
import type { Request } from 'express';
import type { TenantTx } from '../club/common';
import { invalid } from '../competitions/common';

/**
 * How a match stood when somebody decided to change it: `state.revision` and the id of
 * `state.holder` in the scoring pack ('' for nobody). A takeover does not raise the revision.
 */
export interface ExpectedMatch {
  revision?: number;
  holder?: string;
}

const REVISION = /^\d{1,9}$/;

/**
 * The optional `?ifRevision=12&ifHolder=<deviceId>` of a request. Without them a change goes
 * through whatever happened before it. A value that can't be read is refused, not left out.
 */
export const Expected = createParamDecorator((_: unknown, http: ExecutionContext) => {
  const { ifRevision, ifHolder } = http.switchToHttp().getRequest<Request>().query;
  const expected: ExpectedMatch = {};
  if (ifRevision !== undefined) {
    if (typeof ifRevision !== 'string' || !REVISION.test(ifRevision)) {
      throw invalid('fixtures.invalidCondition');
    }
    expected.revision = Number(ifRevision);
  }
  if (ifHolder !== undefined) {
    if (typeof ifHolder !== 'string') throw invalid('fixtures.invalidCondition');
    expected.holder = ifHolder;
  }
  return expected;
});

/** 409 when the match is no longer as expected. Call it with the fixture's row locked. */
export async function assertExpected(
  tx: TenantTx,
  fixtureId: string,
  { revision, holder }: ExpectedMatch,
): Promise<void> {
  if (revision === undefined && holder === undefined) return;
  const state = await tx.matchState.findUnique({
    where: { fixtureId },
    select: { revision: true, deviceId: true },
  });
  if (
    (revision !== undefined && revision !== (state?.revision ?? 0)) ||
    (holder !== undefined && holder !== (state?.deviceId ?? ''))
  ) {
    throw new ConflictException({ message: 'fixtures.changed' });
  }
}
