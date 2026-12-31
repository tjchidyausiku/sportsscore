import { ConflictException, createParamDecorator, type ExecutionContext } from '@nestjs/common';
import type { Request } from 'express';
import type { TenantTx } from '../club/common';
import { invalid } from '../competitions/common';

/**
 * How a match stood when somebody decided to change it: `state.revision` in the scoring pack.
 * It also rises when another phone takes a side or the clock.
 */
export interface ExpectedMatch {
  revision?: number;
}

const REVISION = /^\d{1,9}$/;

/**
 * The optional `?ifRevision=12` of a request. Without it a change goes through whatever
 * happened before it. A value that can't be read is refused, not left out.
 */
export const Expected = createParamDecorator((_: unknown, http: ExecutionContext) => {
  const { ifRevision } = http.switchToHttp().getRequest<Request>().query;
  const expected: ExpectedMatch = {};
  if (ifRevision !== undefined) {
    if (typeof ifRevision !== 'string' || !REVISION.test(ifRevision)) {
      throw invalid('fixtures.invalidCondition');
    }
    expected.revision = Number(ifRevision);
  }
  return expected;
});

/** 409 when the match is no longer as expected. Call it with the fixture's row locked. */
export async function assertExpected(
  tx: TenantTx,
  fixtureId: string,
  { revision }: ExpectedMatch,
): Promise<void> {
  if (revision === undefined) return;
  const state = await tx.matchState.findUnique({
    where: { fixtureId },
    select: { revision: true },
  });
  if (revision !== (state?.revision ?? 0)) {
    throw new ConflictException({ message: 'fixtures.changed' });
  }
}
