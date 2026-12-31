import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { INestApplication } from '@nestjs/common';
import { PrismaClient } from '@ss/db';
import request from 'supertest';
import { createApp } from '../src/app';
import { loadConfig } from '../src/config';
import { bearer, registerUser, uniqueSlug, type RegisteredUser } from './helpers';

/**
 * `@ss/scoring` shows a match on a phone before the server has seen it, so both must agree.
 * Neither can import the other. Instead both are held to the same recorded matches: this
 * test replays each recording's operations through the real route and compares the answers;
 * the package's tests compare its projection with those same answers.
 *
 * After a deliberate change of the server's behaviour, record again:
 *   UPDATE_RECORDINGS=1 pnpm --filter @ss/api test:e2e -- scoring-recordings
 *
 * The squads and the `typed`, `sentAt` and `ops` of the batches are written by hand. All else is
 * recorded.
 *
 * In the recordings of two phones, each team's scorer records their own side. The same batches
 * reach the server in two orders, because a phone without a signal sends late. There `batch`,
 * `phone` and the names of the orders are written by hand too.
 */
const DIR = join(__dirname, '../../../packages/scoring/test/recordings');
const RECORDINGS = ['football', 'rugby', 'netball', 'basketball', 'typed-result'];
const TWO_PHONES = RECORDINGS.slice(0, 4).map((sport) => `${sport}-two-phones`);
const UPDATE = process.env.UPDATE_RECORDINGS === '1';

/** Kick-off, in the recording's own time. */
const KICKOFF = Date.UTC(2027, 3, 3, 13, 0, 0);
/** Times that depend on when the test runs, and that the recording holds relative to kick-off. */
const MOMENTS = ['serverNow', 'anchorAt', 'voidedAt', 'signedAt', 'decidedAt', 'doneAt'];

type Side = 'home' | 'away';
interface RecordedPlayer {
  playerId: string;
  name: string;
  shirtNumber: number;
  position: string;
}
interface Batch {
  /** The result an admin types on the web just before. The recording then also holds the fixture. */
  typed?: { home: object; away: object };
  /** The phone's time, as every `at`. */
  sentAt: number;
  ops: ({ at: number } & Record<string, unknown>)[];
}
interface Recording {
  sport: string;
  /** How far the phone's clock is ahead of the server's. */
  phoneAheadMs: number;
  pack: { squads: Record<Side, RecordedPlayer[]> };
  batches: Batch[];
}

interface TwoPhoneRecording {
  sport: string;
  phoneAheadMs: Record<Side, number>;
  squads: Record<Side, RecordedPlayer[]>;
  batches: { phone: Side; ops: Batch['ops'] }[];
  orders: { name: string; sent: { batch: number; sentAt: number }[] }[];
}

type Json = string | number | boolean | null | Json[] | { [key: string]: Json };

function mapJson(value: Json, change: (value: Json, key: string) => Json, key = ''): Json {
  if (Array.isArray(value)) return value.map((v) => mapJson(v, change, key));
  if (typeof value === 'object' && value !== null) {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, mapJson(v, change, k)]));
  }
  return change(value, key);
}

/** JSON with whatever fits on a line kept on one, so that a recording can be read. */
function print(value: Json, indent = ''): string {
  const flat = JSON.stringify(value);
  if (typeof value !== 'object' || value === null || flat.length <= 360) {
    return flat;
  }
  const inner = `${indent}  `;
  const [open, close, items] = Array.isArray(value)
    ? ['[', ']', value.map((v) => print(v, inner))]
    : ['{', '}', Object.entries(value).map(([k, v]) => `${JSON.stringify(k)}: ${print(v, inner)}`)];
  return `${open}\n${items.map((item) => inner + item).join(',\n')}\n${indent}${close}`;
}

describe('Scoring: the recorded matches', () => {
  jest.setTimeout(60000);
  let app: INestApplication;
  let db: PrismaClient;
  let user: RegisteredUser;
  let scorers: Record<Side, RegisteredUser>;
  let kickoff: number;

  beforeAll(async () => {
    app = await createApp(loadConfig());
    db = new PrismaClient({ datasourceUrl: process.env.DATABASE_URL });
    user = await registerUser(app, undefined, 'Scorer');
    scorers = {
      home: await registerUser(app, undefined, 'Home Scorer'),
      away: await registerUser(app, undefined, 'Away Scorer'),
    };
    // The server's date is set by hand, so that its answers do not depend on how fast it is.
    // The matches lie in the past: the access token must still be valid.
    kickoff = Date.now() - 6 * 3_600_000;
    jest.useFakeTimers({
      now: kickoff,
      doNotFake: [
        'hrtime',
        'nextTick',
        'performance',
        'queueMicrotask',
        'setImmediate',
        'clearImmediate',
        'setInterval',
        'clearInterval',
        'setTimeout',
        'clearTimeout',
      ],
    });
  });

  afterAll(async () => {
    jest.useRealTimers();
    await db.$disconnect();
    await app.close();
  });

  async function call(
    method: 'get' | 'post' | 'put',
    path: string,
    body?: object,
    as = user,
  ): Promise<Json> {
    const http = request(app.getHttpServer());
    const res = await http[method](`/v1/orgs${path}`)
      .set(...bearer(as.accessToken))
      .send(body);
    if (res.status >= 300) throw new Error(`${path}: ${res.status} ${JSON.stringify(res.body)}`);
    return res.body as Json;
  }
  const create = async (path: string, body: object) =>
    ((await call('post', path, body)) as { id: string }).id;

  /** A new match of these squads, and the way between its ids and the recording's names. */
  async function mkMatch(sport: string, squads: Record<Side, RecordedPlayer[]>) {
    jest.setSystemTime(kickoff - 3_600_000);
    const org = await create('', {
      type: 'LEAGUE',
      name: 'League',
      slug: uniqueSlug('rec'),
      countryCode: 'ZW',
    });
    const competitionId = await create(`/${org}/competitions`, { name: 'Cup', sport });
    const seasonId = await create(`/${org}/competitions/${competitionId}/seasons`, {
      name: '2027',
      startsOn: '2027-03-01',
      endsOn: '2027-11-30',
    });
    const divisionId = await create(`/${org}/seasons/${seasonId}/divisions`, { name: 'First' });
    /** The recording's name for each id of this run, and back. */
    const names = new Map<string, string>([
      [seasonId, 'season'],
      [divisionId, 'division'],
    ]);
    const ids = new Map<string, string>();
    const name = (id: string, as: string) => {
      names.set(id, as);
      ids.set(as, id);
      return id;
    };
    const teamIds: string[] = [];
    for (const side of ['home', 'away'] as const) {
      const team = { name: side === 'home' ? 'Home' : 'Away', sport, gender: 'WOMEN' };
      teamIds.push(name(await create(`/${org}/teams`, team), side));
    }
    await call('put', `/${org}/divisions/${divisionId}/teams`, { teamIds });
    for (const side of ['home', 'away'] as const) {
      const members = [];
      for (const { playerId, name: shown, shirtNumber, position } of squads[side]) {
        const [firstName, lastName] = shown.split(' ');
        const player = { firstName, lastName, gender: 'FEMALE' };
        const id = name(await create(`/${org}/players`, player), playerId);
        members.push({ playerId: id, shirtNumber, position });
      }
      await call('put', `/${org}/seasons/${seasonId}/teams/${ids.get(side)}/squad`, { members });
    }
    const fixtureId = await create(`/${org}/divisions/${divisionId}/fixtures`, {
      round: 1,
      homeTeamId: ids.get('home'),
      awayTeamId: ids.get('away'),
      kickoffDate: '2027-04-03',
      kickoffTime: '15:00',
    });
    names.set(fixtureId, 'fixture');

    const toRun = (value: Json) =>
      mapJson(value, (v, key) =>
        // A side has the name that the recordings give its team.
        typeof v === 'string' && key !== 'side' ? (ids.get(v) ?? v) : v,
      );
    const toRecording = (value: Json) =>
      mapJson(value, (v, key) => {
        if (typeof v !== 'string') return v;
        // The database sets this one, with the real time.
        if (key === 'createdAt') return new Date(KICKOFF).toISOString();
        if (MOMENTS.includes(key)) {
          return new Date(Date.parse(v) - kickoff + KICKOFF).toISOString();
        }
        // It is made of ids, which are others in every run.
        if (key === 'recordHash') return 'record-hash';
        return names.get(v) ?? v;
      });

    const path = `/${org}/scoring/fixtures/${fixtureId}`;
    const teams = { home: ids.get('home') as string, away: ids.get('away') as string };

    /** Sends a batch as it is recorded, and gives the answer as it is recorded. */
    async function send(
      { sentAt, ops }: Pick<Batch, 'sentAt' | 'ops'>,
      { deviceId, aheadMs, as }: { deviceId: string; aheadMs: number; as?: RegisteredUser },
    ): Promise<object> {
      jest.setSystemTime(sentAt - aheadMs - KICKOFF + kickoff);
      const phone = (at: number) => at - KICKOFF + kickoff;
      const body = {
        deviceId,
        sentAt: phone(sentAt),
        ops: ops.map((op) => ({ ...(toRun(op as Json) as object), at: phone(op.at) })),
      };
      const answer = (await call('post', `${path}/sync`, body, as)) as {
        results: Json;
        state: { events: { id: string; seq: number }[]; flags: { id: string }[] } & Json;
      };
      for (const e of answer.state.events) names.set(e.id, `event-${e.seq}`);
      // Later batches may name these.
      for (const [i, flag] of answer.state.flags.entries()) name(flag.id, `flag-${i + 1}`);
      return toRecording(answer) as object;
    }

    /** What the match came to. */
    async function resultOf(): Promise<Json> {
      const fixture = await db.fixture.findUniqueOrThrow({ where: { id: fixtureId } });
      const stats = await db.playerMatchStat.findMany({ where: { fixtureId } });
      const players = stats
        .map(({ playerId, position, minutesPlayed, stats }) => ({
          playerId: names.get(playerId) as string,
          position,
          minutesPlayed,
          stats: stats as Json,
        }))
        .sort((a, b) => (a.playerId < b.playerId ? -1 : 1));
      return { home: fixture.homeResult as Json, away: fixture.awayResult as Json, players };
    }
    return { org, fixtureId, teams, path, toRecording, send, resultOf };
  }

  async function record(input: Recording): Promise<Json> {
    const { sport, phoneAheadMs, pack, batches } = input;
    const { org, fixtureId, path, toRecording, send, resultOf } = await mkMatch(sport, pack.squads);
    const recordedPack = toRecording(await call('get', path));
    const recorded: Json[] = [];
    for (const { typed, sentAt, ops } of batches) {
      jest.setSystemTime(sentAt - phoneAheadMs - KICKOFF + kickoff);
      if (typed) await call('put', `/${org}/fixtures/${fixtureId}/result`, typed);
      const answer = await send({ sentAt, ops }, { deviceId: 'phone', aheadMs: phoneAheadMs });
      const web = typed && {
        typed,
        fixture: toRecording(((await call('get', path)) as { fixture: Json }).fixture),
      };
      recorded.push({ ...web, sentAt, ops: ops as Json, ...answer } as Json);
    }
    return {
      sport,
      phoneAheadMs,
      pack: recordedPack,
      batches: recorded,
      result: await resultOf(),
    };
  }

  async function recordTwo(input: TwoPhoneRecording): Promise<Json> {
    const { sport, phoneAheadMs, squads, batches, orders } = input;
    let packs: Json = null;
    const recorded: Json[] = [];
    for (const { name, sent } of orders) {
      const { org, teams, path, toRecording, send, resultOf } = await mkMatch(sport, squads);
      for (const side of ['home', 'away'] as const) {
        const member = { organisationId: org, userId: scorers[side].user.id };
        await db.membership.create({ data: { ...member, role: 'TEAM_SCORER' } });
        await db.teamAssignment.create({ data: { ...member, teamId: teams[side] } });
      }
      const packOf = async (side: Side) =>
        toRecording(await call('get', path, undefined, scorers[side]));
      // The same in every order.
      packs = { home: await packOf('home'), away: await packOf('away') };
      const answers: Json[] = [];
      for (const { batch, sentAt } of sent) {
        const { phone, ops } = batches[batch] as TwoPhoneRecording['batches'][number];
        const answer = await send(
          { sentAt, ops },
          { deviceId: `${phone}-phone`, aheadMs: phoneAheadMs[phone], as: scorers[phone] },
        );
        answers.push({ batch, sentAt, ...answer } as Json);
      }
      recorded.push({ name, sent: answers, result: await resultOf() });
    }
    return { ...input, packs, orders: recorded } as object as Json;
  }

  it.each(RECORDINGS)('%s: the server still answers as recorded', async (recorded) => {
    const file = join(DIR, `${recorded}.json`);
    const recording = JSON.parse(readFileSync(file, 'utf8')) as Recording;
    const now = await record(recording);
    if (UPDATE) writeFileSync(file, `${print(now)}\n`);
    else expect(now).toEqual(recording);
  });

  it.each(TWO_PHONES)('%s: the server still answers as recorded', async (recorded) => {
    const file = join(DIR, `${recorded}.json`);
    const recording = JSON.parse(readFileSync(file, 'utf8')) as TwoPhoneRecording;
    const now = await recordTwo(recording);
    if (UPDATE) writeFileSync(file, `${print(now)}\n`);
    else expect(now).toEqual(recording);
  });
});
