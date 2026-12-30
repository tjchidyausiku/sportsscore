import { newsUntil, type NotifyJob } from '@ss/jobs';
import { UnrecoverableError, type Job, type JobsOptions, type Queue } from 'bullmq';
import { buildMessage } from './message';
import { readNews } from './news';
import type { NotificationOptions } from './notify';
import { NOT_REGISTERED, PushRequestError, type PushMessage } from './push-sender';
import { forgetToken, RECEIPTS_DELAY_MS, tokenHash, type ReceiptsJob } from './receipts';

/** Name of the BullMQ queue of the requests to the push service. Only the worker uses it. */
export const PUSH_QUEUE = 'push';
/** The most messages Expo takes in one request. */
export const PHONES_PER_REQUEST = 100;

/** One request: some news, to at most 100 phones. */
export type SendJob = {
  news: NotifyJob;
  /** `News.version` when it was decided to send it. */
  version: string;
  /** Not their tokens: those stay in the database. */
  deviceIds: string[];
};
export type PushJob = SendJob | ReceiptsJob;

const RETRY_MS = 5000;
/**
 * Finished jobs are kept for longer than a full time is news, so that a match that
 * finishes again with the same score does not announce it twice. BullMQ applies the age
 * of the job that finishes to all of the queue, so every job here must have the same.
 */
const KEEP = { age: 13 * 60 * 60 };

/** The same for the same news, so that no phone gets it twice. */
export const sendJobId = (
  { fixtureId, kind }: NotifyJob,
  version: string,
  request: number,
): string => `send-${fixtureId}-${kind}-${version}-${request}`;

export const pushJobOptions = (jobId: string, retryMs = RETRY_MS): JobsOptions => ({
  jobId,
  attempts: 5,
  backoff: { type: 'exponential', delay: retryMs },
  removeOnComplete: KEEP,
  removeOnFail: KEEP,
});

/** What `job.progress` says of a send whose request has begun. */
const SENDING = 'sending';

/**
 * Sends one request, and returns what to log. A phone that may have got the message does
 * not get it again: once the request has begun, the job runs again only if Expo certainly
 * did not take it. So a crash or a lost answer in that moment drops the messages.
 */
export async function sendNews(
  { prisma, registry, sender, retryMs }: NotificationOptions,
  queue: Queue<PushJob>,
  job: Job<SendJob>,
): Promise<string> {
  if (job.progress === SENDING) return 'not repeated: an earlier attempt was cut off';
  const { news: source, version, deviceIds } = job.data;
  // Again, since a retry can come minutes later.
  const news = await readNews(prisma, registry, source);
  if (news?.version !== version) return 'skipped';

  // Device is not a tenant model. The ids come from this organisation's own follows.
  const devices = await prisma.device.findMany({
    where: { id: { in: deviceIds }, pushToken: { not: null } },
    select: { id: true, pushToken: true, locale: true },
  });
  const phones = devices.flatMap(({ id, pushToken, locale }) =>
    pushToken === null ? [] : [{ id, token: pushToken, locale }],
  );
  if (phones.length === 0) return 'skipped';
  const { fixtureId, kind } = source;
  const ttl = Math.max(0, Math.ceil((newsUntil(source) - Date.now()) / 1000));
  const messages = phones.map(({ token, locale }): PushMessage => ({
    to: token,
    ...buildMessage(kind, news.match, locale),
    data: { slug: news.slug, fixtureId, kind },
    sound: 'default',
    priority: 'high',
    ttl,
  }));

  await job.updateProgress(SENDING);
  const tickets = await sender.send(messages).catch(async (err: unknown) => {
    if (!(err instanceof PushRequestError)) throw new UnrecoverableError('push sender failed');
    if (err.outcome !== 'later') throw new UnrecoverableError(err.message);
    await job.updateProgress('waiting');
    throw err;
  });

  const accepted: ReceiptsJob['tickets'] = [];
  const refused: { id: string; token: string }[] = [];
  const problems = new Map<string, number>();
  tickets.forEach((ticket, i) => {
    const phone = phones[i];
    if (!phone) return;
    if (ticket.status === 'ok') {
      if (ticket.id === undefined) return;
      accepted.push({ id: ticket.id, deviceId: phone.id, tokenHash: tokenHash(phone.token) });
      return;
    }
    problems.set(ticket.code, (problems.get(ticket.code) ?? 0) + 1);
    if (ticket.code === NOT_REGISTERED) refused.push(phone);
  });
  if (accepted.length > 0) {
    await queue.add(
      'receipts',
      { tickets: accepted },
      { ...pushJobOptions(`receipts-${job.id}`, retryMs), delay: RECEIPTS_DELAY_MS },
    );
  }
  for (const { id, token } of refused) await forgetToken(prisma, id, token);
  const refusals = [...problems].map(([code, count]) => `, ${count} refused (${code})`).join('');
  return `${messages.length} message(s)${refusals}`;
}
