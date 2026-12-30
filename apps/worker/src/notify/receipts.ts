import { createHash } from 'node:crypto';
import type { PrismaClient } from '@ss/db';
import { NOT_REGISTERED, type PushSender } from './push-sender';

/** Expo knows by then what became of a message. */
export const RECEIPTS_DELAY_MS = 15 * 60_000;

/** The messages of one request whose receipts are to be read. */
export type ReceiptsJob = {
  tickets: {
    id: string;
    deviceId: string;
    /** `tokenHash` of the token it went to, since tokens are not kept in Redis. */
    tokenHash: string;
  }[];
};

export const tokenHash = (token: string): string =>
  createHash('sha256').update(token).digest('hex');

/** Forgets a phone's token, unless the phone has given another one since. */
export async function forgetToken(
  prisma: PrismaClient,
  deviceId: string,
  token: string,
): Promise<void> {
  // Device is not a tenant model: a phone belongs to no organisation.
  await prisma.device.updateMany({
    where: { id: deviceId, pushToken: token },
    data: { pushToken: null },
  });
}

/** Forgets the tokens of phones that no longer have the app. Gives how many Expo reported. */
export async function readReceipts(
  prisma: PrismaClient,
  sender: PushSender,
  { tickets }: ReceiptsJob,
): Promise<number> {
  const receipts = await sender.receipts(tickets.map((t) => t.id));
  const refused = tickets.filter((t) => {
    const receipt = receipts[t.id];
    return receipt?.status === 'error' && receipt.code === NOT_REGISTERED;
  });
  if (refused.length === 0) return 0;
  // Device is not a tenant model. Only phones this job wrote to.
  const devices = await prisma.device.findMany({
    where: { id: { in: refused.map((t) => t.deviceId) }, pushToken: { not: null } },
    select: { id: true, pushToken: true },
  });
  for (const { id, pushToken } of devices) {
    const ticket = refused.find((t) => t.deviceId === id);
    if (pushToken !== null && ticket?.tokenHash === tokenHash(pushToken)) {
      await forgetToken(prisma, id, pushToken);
    }
  }
  return refused.length;
}
