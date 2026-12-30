import type { NotifyKind } from '@ss/jobs';
import { z } from 'zod';

/** A message as Expo's push service takes it. */
export interface PushMessage {
  /** The phone's push token. It is a secret: never log it, nor put it in a job. */
  to: string;
  title: string;
  body: string;
  /** All the app needs to open the match. */
  data: { slug: string; fixtureId: string; kind: NotifyKind };
  sound: 'default';
  priority: 'high';
  /** Seconds after which a phone that was off need not show it any more. */
  ttl: number;
}

/** `code` is Expo's word for what went wrong. */
type Failed = { status: 'error'; code: string };
/** Expo's answer to one message; `id` is what its receipt is asked by. */
export type PushTicket = { status: 'ok'; id?: string } | Failed;
/** What became of a message that Expo had accepted. */
export type PushReceipt = { status: 'ok' } | Failed;

/** The code for a phone that no longer has the app. */
export const NOT_REGISTERED = 'DeviceNotRegistered';

export interface PushSender {
  /** One request, so at most 100 messages. Gives a ticket for each, in order. */
  send(messages: PushMessage[]): Promise<PushTicket[]>;
  /** By ticket id. One that is missing is not known yet. */
  receipts(ids: string[]): Promise<Record<string, PushReceipt>>;
}

/**
 * A request failed as a whole. The message is safe to log.
 * - 'later': Expo did not take it, and may the next time;
 * - 'never': Expo refused it, and will again;
 * - 'unknown': there was no answer that says whether Expo took it.
 */
export class PushRequestError extends Error {
  constructor(
    message: string,
    readonly outcome: 'later' | 'never' | 'unknown',
  ) {
    super(`push request failed: ${message}`);
    this.name = 'PushRequestError';
  }
}

/** Expo's code for a request whose tokens belong to more than one project. */
const MIXED_PROJECTS = 'PUSH_TOO_MANY_EXPERIENCE_IDS';

/** Expo took none of the messages, since their tokens belong to several projects. */
export class MixedProjectsError extends PushRequestError {
  /** Private, so that no log of the error shows a token. */
  readonly #projects: Record<string, string[]>;

  constructor(projects: Record<string, string[]>) {
    super(MIXED_PROJECTS, 'never');
    this.#projects = projects;
  }

  /** The tokens by the name of their project, such as `@owner/app`. */
  projects(): Record<string, string[]> {
    return this.#projects;
  }
}

/** The default: nothing leaves this machine. */
export class LogPushSender implements PushSender {
  constructor(private readonly log: (line: string) => void) {}

  send(messages: PushMessage[]): Promise<PushTicket[]> {
    this.log(`push provider "log": ${messages.length} message(s) not sent`);
    return Promise.resolve(messages.map(() => ({ status: 'ok' })));
  }

  receipts(): Promise<Record<string, PushReceipt>> {
    return Promise.resolve({});
  }
}

const EXPO_PUSH = 'https://exp.host/--/api/v2/push';
/** Well within the time a shutdown waits for running jobs. */
const TIMEOUT_MS = 10_000;

/** The connection was never made, so nothing was sent. */
const NOT_CONNECTED: readonly unknown[] = [
  'ECONNREFUSED',
  'ENOTFOUND',
  'EAI_AGAIN',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'UND_ERR_CONNECT_TIMEOUT',
];

/** Expo's own text may name the token, so only the code is taken. */
const failed = z
  .object({
    status: z.literal('error'),
    details: z
      .object({ error: z.string().regex(/^\w{1,64}$/) })
      .nullish()
      .catch(null),
  })
  .transform(({ details }): Failed => ({ status: 'error', code: details?.error ?? 'unknown' }));
const ticketsSchema = z.object({
  data: z.array(z.union([z.object({ status: z.literal('ok'), id: z.string() }), failed])),
});
const receiptsSchema = z.object({
  data: z.record(z.union([z.object({ status: z.literal('ok') }), failed])),
});

/** A request that failed as a whole. Only the code may be logged: the rest can name tokens. */
const errorsSchema = z.object({
  errors: z
    .array(z.object({ code: z.string().regex(/^\w{1,64}$/), details: z.unknown() }))
    .nonempty(),
});
const projectsSchema = z.record(z.array(z.string()));

/** By Expo's code; by the HTTP status when it gives none that is known. */
function refusal(status: number, body: unknown): PushRequestError {
  const parsed = errorsSchema.safeParse(body);
  const errors = parsed.success ? parsed.data.errors : [];
  const mixed = errors.find((e) => e.code === MIXED_PROJECTS);
  if (mixed) {
    const projects = projectsSchema.safeParse(mixed.details);
    return projects.success
      ? new MixedProjectsError(projects.data)
      : new PushRequestError(`HTTP ${status} ${MIXED_PROJECTS}`, 'never');
  }
  const later =
    status === 429 || status >= 500 || errors.some((e) => e.code === 'TOO_MANY_REQUESTS');
  const code = errors[0] ? ` ${errors[0].code}` : '';
  return new PushRequestError(`HTTP ${status}${code}`, later ? 'later' : 'never');
}

/** Sends through Expo, which passes the messages on to Apple and Google. */
export class ExpoPushSender implements PushSender {
  constructor(
    private readonly fetch: typeof globalThis.fetch,
    private readonly accessToken?: string,
  ) {}

  async send(messages: PushMessage[]): Promise<PushTicket[]> {
    const parsed = ticketsSchema.safeParse(await this.post('send', messages));
    if (!parsed.success || parsed.data.data.length !== messages.length) {
      throw new PushRequestError('unexpected answer', 'unknown');
    }
    return parsed.data.data;
  }

  async receipts(ids: string[]): Promise<Record<string, PushReceipt>> {
    const parsed = receiptsSchema.safeParse(await this.post('getReceipts', { ids }));
    if (!parsed.success) throw new PushRequestError('unexpected answer', 'unknown');
    return parsed.data.data;
  }

  /** Errors of `fetch` can hold what was sent, so none of them leaves here, not even as a cause. */
  private async post(path: 'send' | 'getReceipts', body: unknown): Promise<unknown> {
    let response: Response;
    try {
      // Not `this.fetch(...)`: fetch must not be called as a method of something else.
      const { fetch } = this;
      response = await fetch(`${EXPO_PUSH}/${path}`, {
        method: 'POST',
        headers: {
          accept: 'application/json',
          'content-type': 'application/json',
          ...(this.accessToken ? { authorization: `Bearer ${this.accessToken}` } : {}),
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (err) {
      const { cause } = err as { cause?: { code?: unknown } };
      throw NOT_CONNECTED.includes(cause?.code)
        ? new PushRequestError('no connection', 'later')
        : new PushRequestError('no answer', 'unknown');
    }
    if (!response.ok) {
      const body: unknown = await response.json().catch(() => null);
      throw refusal(response.status, body);
    }
    try {
      return await response.json();
    } catch {
      throw new PushRequestError('unreadable answer', 'unknown');
    }
  }
}
