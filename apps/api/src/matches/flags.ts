import type { FlagOutcome, Prisma } from '@ss/db';
import type { ClubCtx, TenantTx } from '../club/common';

/** What ends a flag, and who. */
export const closeFlag = (
  ctx: ClubCtx,
  outcome: Exclude<FlagOutcome, 'open'>,
): Prisma.MatchFlagUncheckedUpdateManyInput => ({
  outcome,
  decidedById: ctx.userId,
  decidedAt: new Date(),
});

/**
 * An entry is voided, by whomever and for whatever reason: nobody has to disagree with it any
 * more. Call it in the transaction that voids it.
 */
export async function settleFlagsAbout(tx: TenantTx, ctx: ClubCtx, eventId: string): Promise<void> {
  await tx.matchFlag.updateMany({
    where: { aboutId: eventId, outcome: 'open' },
    data: closeFlag(ctx, 'corrected'),
  });
}
