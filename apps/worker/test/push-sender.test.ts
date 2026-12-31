import { inspect } from 'node:util';
import { describe, expect, it, vi } from 'vitest';
import { ExpoPushSender, MixedProjectsError, type PushMessage } from '../src/notify/push-sender';

const TOKEN = 'ExponentPushToken[abcdefghijklmnop]';
const message: PushMessage = {
  to: TOKEN,
  title: 'Goal!',
  body: 'A 1–0 B',
  data: { slug: 'cup', fixtureId: 'f1', kind: 'score' },
  sound: 'default',
  priority: 'high',
  ttl: 600,
};

const answering = (status: number, body: unknown) =>
  vi.fn<typeof fetch>(() =>
    Promise.resolve(
      new Response(typeof body === 'string' ? body : JSON.stringify(body), { status }),
    ),
  );
const failing = (err: Error) => vi.fn<typeof fetch>(() => Promise.reject(err));

describe('ExpoPushSender', () => {
  it('posts the messages, and gives a ticket for each', async () => {
    const fetch = answering(200, {
      data: [
        { status: 'ok', id: 't1' },
        {
          status: 'error',
          message: `"${TOKEN}" is not a registered push notification recipient`,
          details: { error: 'DeviceNotRegistered' },
        },
        { status: 'error', message: 'odd' },
      ],
    });
    const tickets = await new ExpoPushSender(fetch, 'secret-1').send([message, message, message]);
    // Expo's text names the token, so only the code is kept.
    expect(tickets).toEqual([
      { status: 'ok', id: 't1' },
      { status: 'error', code: 'DeviceNotRegistered' },
      { status: 'error', code: 'unknown' },
    ]);
    const [url, init] = fetch.mock.calls[0] ?? [];
    expect(url).toBe('https://exp.host/--/api/v2/push/send');
    expect(init?.method).toBe('POST');
    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer secret-1');
    expect(JSON.parse(init?.body as string)).toEqual([message, message, message]);
  });

  it('sends no authorization without an access token', async () => {
    const fetch = answering(200, { data: [{ status: 'ok', id: 't1' }] });
    await new ExpoPushSender(fetch).send([message]);
    expect(new Headers(fetch.mock.calls[0]?.[1]?.headers).has('authorization')).toBe(false);
  });

  it('reads receipts by ticket', async () => {
    const fetch = answering(200, {
      data: { t1: { status: 'ok' }, t2: { status: 'error', details: { error: 'MessageTooBig' } } },
    });
    expect(await new ExpoPushSender(fetch).receipts(['t1', 't2', 't3'])).toEqual({
      t1: { status: 'ok' },
      t2: { status: 'error', code: 'MessageTooBig' },
    });
    expect(fetch.mock.calls[0]?.[0]).toBe('https://exp.host/--/api/v2/push/getReceipts');
    expect(JSON.parse(fetch.mock.calls[0]?.[1]?.body as string)).toEqual({
      ids: ['t1', 't2', 't3'],
    });
  });

  const mixed = (details: unknown) => ({
    errors: [{ code: 'PUSH_TOO_MANY_EXPERIENCE_IDS', message: `mixed ${TOKEN}`, details }],
  });

  it.each([400, 500])('says which projects a refused request mixed (HTTP %i)', async (status) => {
    const projects = { '@club/scores': [TOKEN], '@other/app': ['ExponentPushToken[x]'] };
    const err = await new ExpoPushSender(answering(status, mixed(projects))).send([message]).then(
      () => null,
      (e: unknown) => e as MixedProjectsError,
    );
    expect(err).toBeInstanceOf(MixedProjectsError);
    expect(err?.projects()).toEqual(projects);
    expect(err?.message).toContain('PUSH_TOO_MANY_EXPERIENCE_IDS');
    // Whoever logs the error does not log the tokens.
    expect(
      `${inspect(err, { showHidden: true })} ${JSON.stringify(err)} ${err?.stack}`,
    ).not.toMatch(/abcdefghijklmnop|@club/);
  });

  it.each([undefined, null, [], 'x', { '@a/a': 'x' }, { '@a/a': [1] }])(
    'gives a plain refusal, with the code, when the projects are unreadable (%j)',
    async (details) => {
      const sending = new ExpoPushSender(answering(500, mixed(details))).send([message]);
      await expect(sending).rejects.toMatchObject({
        name: 'PushRequestError',
        outcome: 'never',
        message: 'push request failed: HTTP 500 PUSH_TOO_MANY_EXPERIENCE_IDS',
      });
    },
  );

  const refused = Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } });
  const cutOff = Object.assign(new TypeError(`failed for ${TOKEN}`), {
    cause: { code: 'ECONNRESET' },
  });
  it.each([
    ['429', answering(429, 'slow down'), 'later'],
    ['TOO_MANY_REQUESTS', answering(400, { errors: [{ code: 'TOO_MANY_REQUESTS' }] }), 'later'],
    ['503', answering(503, 'down'), 'later'],
    ['400', answering(400, { errors: [{ message: TOKEN }] }), 'never'],
    ['401', answering(401, 'secret-1'), 'never'],
    ['a refused connection', failing(refused), 'later'],
    ['a connection cut off after sending', failing(cutOff), 'unknown'],
    ['a timeout', failing(new DOMException('timed out', 'TimeoutError')), 'unknown'],
    ['an answer that is not JSON', answering(200, '<html>'), 'unknown'],
    ['tickets missing', answering(200, { data: [] }), 'unknown'],
  ] as const)('%s fails without a secret in the error', async (_name, fetch, outcome) => {
    const err = await new ExpoPushSender(fetch, 'secret-1').send([message]).then(
      () => null,
      (e: unknown) => e as Error,
    );
    expect(err).toMatchObject({ name: 'PushRequestError', outcome });
    expect(`${err?.message} ${err?.stack} ${JSON.stringify(err)}`).not.toMatch(
      /secret-1|abcdefghijklmnop/,
    );
    expect(err?.cause).toBeUndefined();
  });
});
