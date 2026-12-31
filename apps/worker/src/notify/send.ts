import { newsUntil, type NotifyJob } from '@ss/jobs';
import { UnrecoverableError, type Job, type JobsOptions, type Queue } from 'bullmq';
import { buildMessage } from './message';
import { readNews } from './news';
import type { NotificationOptions } from './notify';
import {
  MixedProjectsError,
  NOT_REGISTERED,
  PushRequestError,
  type PushMessage,
  type PushSender,
  type PushTicket,
} from './push-sender';
import { forgetToken, RECEIPTS_DELAY_MS, tokenHash, type ReceiptsJob } from './receipts';

/** Name of the BullMQ queue of the requests to the push service. Only the worker uses it. */
export const PUSH_QUEUE = 'push';
/** The most messages Expo takes in one request. */
export const PHONES_PER_REQUEST = 100;
/** Expo takes 600 messages a second for a project, and full requests come to 500. */
export const REQUESTS_PER_SECOND = 5;
/**
 * The most requests that one with tokens of several projects is split into. Anyone can
 * register a phone, so it must not be up to them how many we make.
 */
const MAX_PROJECTS = 5;

/** One request: some news, to at most 100 phones. */
export type SendJob = {
  news: NotifyJob;
  /** `News.version` when it was decided to send it. */
  version: string;
  /**
   * The result was provisional then. When its score changes, nobody is told, so this is still
   * the only news of it. Not in a job from before results had to be confirmed.
   */
  provisional?: boolean;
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
  // Requests that failed together do not all come back together.
  backoff: { type: 'exponential', delay: retryMs, jitter: 0.5 },
  removeOnComplete: KEEP,
  removeOnFail: KEEP,
});

/** What a send returns that told nobody, so that it may still run again. */
export const SKIPPED = 'skipped';

/** What `job.progress` says of a send whose request has begun. */
const SENDING = 'sending';

interface Letter {
  phone: { id: string; token: string };
  message: PushMessage;
}
interface Delivery {
  answers: { phone: Letter['phone']; ticket: PushTicket }[];
  /** Phones with a token of another project than ours. */
  foreign: Letter['phone'][];
  /** What went wrong with a part of it, for the log. */
  problems: string[];
}

async function request(sender: PushSender, letters: Letter[]): Promise<Delivery['answers']> {
  const tickets = await sender.send(letters.map((l) => l.message));
  return letters.flatMap(({ phone }, i) => {
    const ticket = tickets[i];
    return ticket ? [{ phone, ticket }] : [];
  });
}

/**
 * Sends the messages. Expo refuses all of them when their tokens belong to several projects,
 * so then each project's are sent apart, or only ours when `project` says which that is.
 * Throws only when no phone can have got a message, unless the error's outcome is 'unknown'.
 */
async function deliver(
  sender: PushSender,
  letters: Letter[],
  project: string | undefined,
): Promise<Delivery> {
  let mixed: MixedProjectsError;
  try {
    return { answers: await request(sender, letters), foreign: [], problems: [] };
  } catch (err) {
    if (!(err instanceof MixedProjectsError)) throw err;
    mixed = err;
  }
  const groups = Object.entries(mixed.projects()).map(([name, tokens]) => {
    const listed = new Set(tokens);
    return { name, letters: letters.filter((l) => listed.has(l.phone.token)) };
  });
  const all = groups
    .filter((g) => g.letters.length > 0)
    .sort((a, b) => b.letters.length - a.letters.length);
  const ours = project === undefined ? all : all.filter((g) => g.name === project);
  // Also when our project's name is wrong: nobody loses a token for that.
  if (ours.length === 0) throw mixed;

  const result: Delivery = {
    answers: [],
    foreign: all.filter((g) => !ours.includes(g)).flatMap((g) => g.letters.map((l) => l.phone)),
    problems: [],
  };
  // Another project's name is not ours to log.
  const drop = (count: number, why: string) => result.problems.push(`, ${count} dropped (${why})`);
  for (const [i, group] of ours.entries()) {
    const count = group.letters.length;
    if (i >= MAX_PROJECTS) {
      drop(count, 'too many projects');
      continue;
    }
    try {
      result.answers.push(...(await request(sender, group.letters)));
    } catch (err) {
      // While Expo has taken nothing, all of it can be tried again. After that, a part that
      // fails is dropped: a retry would tell the others twice.
      if (i === 0 && err instanceof PushRequestError && err.outcome === 'later') throw err;
      drop(count, err instanceof PushRequestError ? err.message : 'push sender failed');
    }
  }
  return result;
}

/**
 * Sends one request, and returns what to log. A phone that may have got the message does
 * not get it again: once the request has begun, the job runs again only if Expo certainly
 * did not take it. So a crash or a lost answer in that moment drops the messages.
 */
export async function sendNews(
  { prisma, registry, sender, retryMs, project }: NotificationOptions,
  queue: Queue<PushJob>,
  job: Job<SendJob>,
): Promise<string> {
  if (job.progress === SENDING) return 'not repeated: an earlier attempt was cut off';
  const { news: source, version, provisional, deviceIds } = job.data;
  // Again, since a retry can come minutes later.
  const news = await readNews(prisma, registry, source);
  // A provisional result can be confirmed and then corrected while this waits for a retry. Then
  // phones get the new score twice: from here, and from the news of the correction. To look for
  // the send job of that version first would not prevent it: the correction waits for
  // `NOTIFY_DELAY_MS` before it has one, and retries come sooner. Rather twice than not at all.
  if (!news || (news.version !== version && !provisional)) return SKIPPED;

  // Device is not a tenant model. The ids come from this organisation's own follows.
  const devices = await prisma.device.findMany({
    where: { id: { in: deviceIds }, pushToken: { not: null } },
    select: { id: true, pushToken: true, locale: true },
  });
  const phones = devices.flatMap(({ id, pushToken, locale }) =>
    pushToken === null ? [] : [{ id, token: pushToken, locale }],
  );
  if (phones.length === 0) return SKIPPED;
  const { fixtureId, kind } = source;
  const ttl = Math.max(0, Math.ceil((newsUntil(source) - Date.now()) / 1000));
  const letters = phones.map(({ id, token, locale }): Letter => ({
    phone: { id, token },
    message: {
      to: token,
      ...buildMessage(kind, news.match, locale),
      data: { slug: news.slug, fixtureId, kind },
      sound: 'default',
      priority: 'high',
      ttl,
    },
  }));

  await job.updateProgress(SENDING);
  const sent = await deliver(sender, letters, project).catch(async (err: unknown) => {
    if (!(err instanceof PushRequestError)) throw new UnrecoverableError('push sender failed');
    if (err.outcome !== 'later') throw new UnrecoverableError(err.message);
    await job.updateProgress('waiting');
    throw err;
  });

  const accepted: ReceiptsJob['tickets'] = [];
  const refused = [...sent.foreign];
  const codes = new Map<string, number>();
  for (const { phone, ticket } of sent.answers) {
    if (ticket.status === 'ok') {
      if (ticket.id === undefined) continue;
      accepted.push({ id: ticket.id, deviceId: phone.id, tokenHash: tokenHash(phone.token) });
      continue;
    }
    codes.set(ticket.code, (codes.get(ticket.code) ?? 0) + 1);
    if (ticket.code === NOT_REGISTERED) refused.push(phone);
  }
  if (accepted.length > 0) {
    await queue.add(
      'receipts',
      { tickets: accepted },
      { ...pushJobOptions(`receipts-${job.id}`, retryMs), delay: RECEIPTS_DELAY_MS },
    );
  }
  for (const { id, token } of refused) await forgetToken(prisma, id, token);
  const problems = [...codes].map(([code, count]) => `, ${count} refused (${code})`);
  if (sent.foreign.length > 0) problems.push(`, ${sent.foreign.length} of another project`);
  return `${letters.length} message(s)${[...problems, ...sent.problems].join('')}`;
}
