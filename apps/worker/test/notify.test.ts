import { randomBytes, randomUUID } from 'node:crypto';
import { PrismaClient, type Prisma } from '@ss/db';
import {
  NOTIFICATIONS_QUEUE,
  notifyJobId,
  notifyJobOptions,
  type NotifyJob,
  type NotifyKind,
} from '@ss/jobs';
import { SPORTS } from '@ss/sports';
import { Queue } from 'bullmq';
import Redis from 'ioredis';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { startNotifications } from '../src/notify/notify';
import {
  LogPushSender,
  PushRequestError,
  type PushMessage,
  type PushReceipt,
  type PushSender,
  type PushTicket,
} from '../src/notify/push-sender';
import { PUSH_QUEUE, type PushJob } from '../src/notify/send';
import { deleteOwnKeys } from './redis-keys';
import { dropOrgs, run, seedDivision, type Seeded } from './seed';

// A prefix only this suite uses; only its own keys are ever deleted.
const PREFIX = `ss-worker-test-${randomUUID().slice(0, 8)}`;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

const ago = (ms: number): string => new Date(Date.now() - ms).toISOString();
const newToken = (): string => `ExponentPushToken[${randomBytes(11).toString('hex')}]`;

/** Accepts everything, unless a test says otherwise, and remembers what it was given. */
class FakeSender implements PushSender {
  /** What each request held, the failed ones too. */
  requests: PushMessage[][] = [];
  accepted: PushMessage[] = [];
  answer: (messages: PushMessage[]) => PushTicket[] = (messages) =>
    messages.map(() => ({ status: 'ok', id: randomUUID() }));
  receiptOf: (id: string) => PushReceipt = () => ({ status: 'ok' });

  send(messages: PushMessage[]): Promise<PushTicket[]> {
    this.requests.push(messages);
    try {
      const tickets = this.answer(messages);
      this.accepted.push(...messages);
      return Promise.resolve(tickets);
    } catch (err) {
      return Promise.reject(err as Error);
    }
  }

  receipts(ids: string[]): Promise<Record<string, PushReceipt>> {
    return Promise.resolve(Object.fromEntries(ids.map((id) => [id, this.receiptOf(id)])));
  }
}

interface Match extends Seeded {
  slug: string;
  competitionId: string;
  fixtureId: string;
  home: string;
  away: string;
}

describe('match notifications', () => {
  const base = new PrismaClient();
  const orgs: string[] = [];
  const devices: string[] = [];
  let redis: Redis;
  let news: Queue<NotifyJob>;
  let pushes: Queue<PushJob>;
  let sender: FakeSender;
  let logged: string[];
  let running: ReturnType<typeof startNotifications>;

  const start = (with_: PushSender, prisma = base): void => {
    running = startNotifications({
      connection: redis,
      prefix: PREFIX,
      prisma,
      registry: SPORTS,
      sender: with_,
      log: (line) => logged.push(line),
      retryMs: 20,
    });
  };

  beforeAll(() => {
    const url = process.env.REDIS_URL;
    if (!url) throw new Error('REDIS_URL must be set to run the notification tests');
    redis = new Redis(url, { maxRetriesPerRequest: null });
    news = new Queue(NOTIFICATIONS_QUEUE, { connection: redis, prefix: PREFIX });
    pushes = new Queue(PUSH_QUEUE, { connection: redis, prefix: PREFIX });
  });
  beforeEach(() => {
    logged = [];
    sender = new FakeSender();
    start(sender);
  });
  afterEach(async () => {
    await running.close();
    await deleteOwnKeys(redis, PREFIX);
  });
  afterAll(async () => {
    await news.close();
    await pushes.close();
    await deleteOwnKeys(redis, PREFIX);
    redis.disconnect();
    await base.device.deleteMany({ where: { id: { in: devices } } });
    await dropOrgs(base, orgs);
    await base.$disconnect();
  });

  /** A published match between Dynamos and CAPS, being played. */
  async function match(sport = 'football', state: object = {}): Promise<Match> {
    const s = await seedDivision(base, { sport, teams: ['Dynamos', 'CAPS'] });
    orgs.push(s.orgId);
    const [home, away] = [s.teams.Dynamos as string, s.teams.CAPS as string];
    await base.siteSettings.create({
      data: { organisationId: s.orgId, publishedAt: new Date(), showPlayers: true },
    });
    const org = await base.organisation.findUniqueOrThrow({ where: { id: s.orgId } });
    const season = await base.season.findUniqueOrThrow({ where: { id: s.seasonId } });
    const fixture = await base.fixture.create({
      data: {
        organisationId: s.orgId,
        divisionId: s.divisionId,
        round: 1,
        homeTeamId: home,
        awayTeamId: away,
        kickoffAt: new Date(),
        status: 'LIVE',
      },
    });
    await base.matchState.create({
      data: { organisationId: s.orgId, fixtureId: fixture.id, period: 1, running: true, ...state },
    });
    return {
      ...s,
      slug: org.slug,
      competitionId: season.competitionId,
      fixtureId: fixture.id,
      home,
      away,
    };
  }

  const setState = (m: Match, data: Prisma.MatchStateUpdateInput) =>
    base.matchState.update({ where: { fixtureId: m.fixtureId }, data });
  const setScore = (m: Match, homeScore: number, awayScore: number) =>
    setState(m, { homeScore, awayScore });
  const finish = (m: Match, home: number, away: number) =>
    base.fixture.update({
      where: { id: m.fixtureId },
      data: {
        status: 'COMPLETED',
        homeResult: { score: home },
        awayResult: { score: away },
        resultSource: 'EVENTS',
      },
    });

  let seq = 0;
  async function event(m: Match, fields: Partial<Prisma.MatchEventUncheckedCreateInput> = {}) {
    await base.matchEvent.create({
      data: {
        organisationId: m.orgId,
        fixtureId: m.fixtureId,
        seq: ++seq,
        type: 'goal',
        teamId: m.home,
        clockMs: 22 * MINUTE,
        period: 1,
        ...fields,
      },
    });
  }

  type Target = 'home' | 'away' | 'competition' | 'match';
  /** A phone with notifications on that follows these; by default the home team. */
  async function phone(m: Match, follows: Target[] = ['home'], locale = 'en') {
    const pushToken = newToken();
    const { id } = await base.device.create({
      data: { platform: 'android', secretHash: 'x', locale, pushToken },
    });
    devices.push(id);
    await base.follow.createMany({
      data: follows.map((f) => ({
        organisationId: m.orgId,
        deviceId: id,
        kind: f === 'competition' ? 'COMPETITION' : f === 'match' ? 'FIXTURE' : 'TEAM',
        targetId:
          f === 'competition' ? m.competitionId : f === 'match' ? m.fixtureId : (m[f] as string),
      })),
    });
    return { id, pushToken };
  }
  /** Many phones that follow the home team. */
  async function crowd(m: Match, count: number): Promise<void> {
    const ids = Array.from({ length: count }, () => randomUUID());
    devices.push(...ids);
    await base.device.createMany({
      data: ids.map((id) => ({
        id,
        platform: 'ios' as const,
        secretHash: 'x',
        locale: 'en',
        pushToken: newToken(),
      })),
    });
    await base.follow.createMany({
      data: ids.map((deviceId) => ({
        organisationId: m.orgId,
        deviceId,
        kind: 'TEAM' as const,
        targetId: m.home,
      })),
    });
  }
  const tokenOf = async (id: string) =>
    (await base.device.findUniqueOrThrow({ where: { id } })).pushToken;

  const newsOf = (m: Match, kind: NotifyKind, marker = 'once', at = ago(0)): NotifyJob => ({
    organisationId: m.orgId,
    fixtureId: m.fixtureId,
    kind,
    marker,
    at,
  });
  /** Queues them like the API does, but without the delay. */
  const queueNow = (...jobs: NotifyJob[]) =>
    news.addBulk(
      jobs.map((data) => ({
        name: 'notify',
        data,
        opts: { ...notifyJobOptions(data), delay: 0 },
      })),
    );

  /** Waits until nothing is left to do but receipts. */
  async function settled(): Promise<void> {
    const deadline = Date.now() + 15_000;
    let calm = 0;
    while (calm < 3) {
      if (Date.now() > deadline) throw new Error(`jobs did not finish: ${logged.join('\n')}`);
      const open = await news.getJobs(['waiting', 'active', 'delayed']);
      const sends = (await pushes.getJobs(['waiting', 'active', 'delayed'])).filter(
        (j) => j?.name === 'send',
      );
      calm = open.length + sends.length === 0 ? calm + 1 : 0;
      await new Promise((r) => setTimeout(r, 20));
    }
  }
  const tell = async (...jobs: NotifyJob[]) => {
    await queueNow(...jobs);
    await settled();
  };
  const receiptJobs = async () =>
    (await pushes.getJobs(['delayed'])).filter((j) => j.name === 'receipts');
  const readReceipts = async () => {
    for (const job of await receiptJobs()) await job.promote();
    await expect
      .poll(async () => (await pushes.getJobs(['waiting', 'active', 'delayed'])).length)
      .toBe(0);
  };
  const said = () => sender.accepted.map((m) => `${m.title} ${m.body}`);

  describe('what is announced', () => {
    it('a goal, with the score, the minute and what opens the match', async () => {
      const m = await match();
      const { pushToken } = await phone(m);
      await event(m);
      await setScore(m, 1, 0);
      await tell(newsOf(m, 'score', '1-0'));
      expect(sender.accepted).toEqual([
        expect.objectContaining({
          to: pushToken,
          title: 'Goal!',
          body: "Dynamos 1–0 CAPS (23')",
          data: { slug: m.slug, fixtureId: m.fixtureId, kind: 'score' },
        }),
      ]);
      // Too late to be news, the phone need not show it any more.
      expect(sender.accepted[0]?.ttl).toBeGreaterThan(590);
      expect(sender.accepted[0]?.ttl).toBeLessThanOrEqual(600);
    });

    it('a goal undone before the job runs is not announced', async () => {
      const m = await match();
      await phone(m);
      await setScore(m, 0, 0);
      await tell(newsOf(m, 'score', '1-0'));
      expect(sender.requests).toEqual([]);

      // And the same score is, when it does come.
      await event(m);
      await setScore(m, 1, 0);
      await expect.poll(() => news.getJob(notifyJobId(newsOf(m, 'score', '1-0')))).toBeUndefined();
      await tell(newsOf(m, 'score', '1-0'));
      expect(said()).toEqual(["Goal! Dynamos 1–0 CAPS (23')"]);
      // Once.
      await tell(newsOf(m, 'score', '1-0'));
      expect(sender.requests).toHaveLength(1);
    });

    it('two quick goals announce 2–0 only', async () => {
      const m = await match();
      await phone(m);
      await event(m);
      await event(m, { clockMs: 46 * MINUTE });
      await setScore(m, 2, 0);
      await tell(newsOf(m, 'score', '1-0'), newsOf(m, 'score', '2-0'));
      expect(said()).toEqual(["Goal! Dynamos 2–0 CAPS (45+2')"]);
    });

    it('basketball scores are not announced; period ends are', async () => {
      const m = await match('basketball');
      await phone(m);
      await event(m, { type: 'twoPointer', clockMs: MINUTE });
      await setScore(m, 2, 0);
      await tell(newsOf(m, 'score', '2-0'));
      expect(sender.requests).toEqual([]);

      await setState(m, { running: false, periodEnded: true, homeScore: 18, awayScore: 20 });
      await tell(newsOf(m, 'periodEnd', '1'));
      expect(said()).toEqual(['End of quarter 1 Dynamos 18–20 CAPS']);
    });

    it('a period end is not announced once the next period runs', async () => {
      const m = await match('football', { period: 2 });
      await phone(m);
      await tell(newsOf(m, 'periodEnd', '1'));
      expect(sender.requests).toEqual([]);
    });

    it('a match synced hours later announces only full time', async () => {
      const m = await match('football', { period: 2, homeScore: 1 });
      await phone(m);
      await event(m);
      await finish(m, 1, 0);
      await tell(
        newsOf(m, 'kickoff', 'once', ago(5 * HOUR)),
        newsOf(m, 'score', '1-0', ago(4.5 * HOUR)),
        newsOf(m, 'periodEnd', '1', ago(4 * HOUR)),
        newsOf(m, 'periodEnd', '2', ago(3 * HOUR)),
        newsOf(m, 'fullTime', 'once', ago(3 * HOUR)),
      );
      expect(said()).toEqual(['Full time Dynamos 1–0 CAPS']);
    });

    it('skips what is more than 10 minutes old, and a full time more than 12 hours old', async () => {
      const m = await match('football', { homeScore: 1 });
      await phone(m);
      await event(m);
      await tell(newsOf(m, 'kickoff', 'once', ago(10 * MINUTE + 1000)));
      await tell(newsOf(m, 'score', '1-0', ago(10 * MINUTE + 1000)));
      expect(sender.requests).toEqual([]);
      await tell(newsOf(m, 'kickoff', 'once', ago(9 * MINUTE)));
      expect(said()).toEqual(['The match has started Dynamos v CAPS']);

      await finish(m, 1, 0);
      await tell(newsOf(m, 'fullTime', 'once', ago(12 * HOUR + 1000)));
      expect(sender.requests).toHaveLength(1);
      await tell(newsOf(m, 'fullTime', 'once', ago(11 * HOUR)));
      expect(sender.requests).toHaveLength(2);
    });

    it('lineups once both teams have one, and only before the match', async () => {
      const m = await match();
      await phone(m);
      const pick = async (teamId: string) => {
        const player = await base.player.create({
          data: { organisationId: m.orgId, firstName: 'A', lastName: 'B', gender: 'MALE' },
        });
        await base.lineupEntry.create({
          data: {
            organisationId: m.orgId,
            fixtureId: m.fixtureId,
            teamId,
            playerId: player.id,
            starter: true,
          },
        });
      };
      const status = (s: 'SCHEDULED' | 'LIVE') =>
        base.fixture.update({ where: { id: m.fixtureId }, data: { status: s } });
      await status('SCHEDULED');
      await pick(m.home);
      await tell(newsOf(m, 'lineups'));
      await pick(m.away);
      await status('LIVE');
      await tell(newsOf(m, 'lineups'));
      expect(sender.requests).toEqual([]);
      await status('SCHEDULED');
      await tell(newsOf(m, 'lineups'));
      expect(said()).toEqual(['Lineups are out Dynamos v CAPS']);
    });

    it('a match that finishes again announces only a result that changed', async () => {
      const m = await match();
      await phone(m);
      await finish(m, 1, 0);
      await tell(newsOf(m, 'fullTime'));
      await tell(newsOf(m, 'fullTime'));
      expect(said()).toEqual(['Full time Dynamos 1–0 CAPS']);

      // Reopened before the job ran: nothing.
      await base.fixture.update({ where: { id: m.fixtureId }, data: { status: 'LIVE' } });
      await tell(newsOf(m, 'fullTime'));
      expect(sender.requests).toHaveLength(1);

      await finish(m, 1, 1);
      await tell(newsOf(m, 'fullTime'));
      expect(said()).toEqual(['Full time Dynamos 1–0 CAPS', 'Full time Dynamos 1–1 CAPS']);
    });

    it('nobody hears a full time again because the list of phones has grown', async () => {
      const m = await match();
      await crowd(m, 100);
      await finish(m, 1, 0);
      await tell(newsOf(m, 'fullTime'));
      await crowd(m, 5);
      await tell(newsOf(m, 'fullTime'));
      expect(sender.requests.map((r) => r.length)).toEqual([100]);
    });
  });

  describe('who gets it', () => {
    it('someone following both teams gets one message', async () => {
      const m = await match();
      await phone(m, ['home', 'away', 'competition', 'match']);
      await tell(newsOf(m, 'kickoff'));
      expect(sender.accepted).toHaveLength(1);
    });

    it('followers of a team, the competition or the match, with notifications on', async () => {
      const m = await match();
      const wanted = [
        await phone(m, ['home']),
        await phone(m, ['away']),
        await phone(m, ['competition']),
        await phone(m, ['match']),
      ];
      const silent = await phone(m);
      await base.device.update({ where: { id: silent.id }, data: { pushToken: null } });
      // Another organisation's follower, who names this team.
      const other = await match();
      const stranger = await phone(other, []);
      await base.follow.create({
        data: {
          organisationId: other.orgId,
          deviceId: stranger.id,
          kind: 'TEAM',
          targetId: m.home,
        },
      });
      await tell(newsOf(m, 'kickoff'));
      expect(sender.accepted.map((x) => x.to).sort()).toEqual(
        wanted.map((p) => p.pushToken).sort(),
      );
    });

    it('each phone gets its own language', async () => {
      const m = await match();
      const titles = new Map<string, string>();
      for (const locale of ['en', 'sn', 'nd', 'fr']) {
        titles.set((await phone(m, ['home'], locale)).pushToken, locale);
      }
      await tell(newsOf(m, 'kickoff'));
      expect(Object.fromEntries(sender.accepted.map((x) => [titles.get(x.to), x.title]))).toEqual({
        en: 'The match has started',
        sn: 'Mutambo watanga',
        nd: 'Umdlalo usuqalile',
        fr: 'The match has started',
      });
    });

    it('an unpublished site announces nothing', async () => {
      const m = await match();
      await phone(m, ['home', 'competition', 'match']);
      await base.siteSettings.update({
        where: { organisationId: m.orgId },
        data: { publishedAt: null },
      });
      await tell(newsOf(m, 'kickoff'));
      expect(sender.requests).toEqual([]);
    });

    it('nor does an archived competition, whatever is followed', async () => {
      const m = await match();
      await phone(m, ['home', 'competition', 'match']);
      await base.competition.update({
        where: { id: m.competitionId },
        data: { archivedAt: new Date() },
      });
      await tell(newsOf(m, 'kickoff'));
      expect(sender.requests).toEqual([]);
    });

    it('followers of a team hidden since get nothing; those of its opponent do', async () => {
      const m = await match();
      await phone(m, ['home']);
      const opponent = await phone(m, ['away']);
      await base.team.update({ where: { id: m.home }, data: { archivedAt: new Date() } });
      await tell(newsOf(m, 'kickoff'));
      expect(sender.accepted.map((x) => x.to)).toEqual([opponent.pushToken]);
    });

    it("never announces another organisation's match", async () => {
      const [m, other] = [await match(), await match()];
      await phone(m);
      await phone(other);
      await tell({ ...newsOf(m, 'kickoff'), organisationId: other.orgId });
      expect(sender.requests).toEqual([]);
    });
  });

  describe('sending', () => {
    const goneFor = (id: string) => (): PushTicket[] | never => {
      throw new Error(id);
    };

    it('250 phones make 3 requests, and a failed one is retried alone', async () => {
      const m = await match();
      await crowd(m, 250);
      const accept = sender.answer;
      let failures = 0;
      sender.answer = (messages) => {
        // The second request, twice.
        if ((sender.requests.length === 2 || failures === 1) && failures < 2) {
          failures += 1;
          throw new PushRequestError('HTTP 503', 'later');
        }
        return accept(messages);
      };
      await tell(newsOf(m, 'kickoff'));
      expect(failures).toBe(2);
      expect(sender.requests).toHaveLength(5);
      expect(Math.max(...sender.requests.map((r) => r.length))).toBe(100);
      // Each phone once.
      expect(sender.accepted).toHaveLength(250);
      expect(new Set(sender.accepted.map((x) => x.to)).size).toBe(250);
    });

    it.each(['never', 'unknown'] as const)(
      'a request that failed with outcome "%s" is not sent again',
      async (outcome) => {
        const m = await match();
        await phone(m);
        sender.answer = () => {
          throw new PushRequestError('no', outcome);
        };
        await tell(newsOf(m, 'kickoff'));
        expect(sender.requests).toHaveLength(1);
      },
    );

    it('a retry says nothing when the match has moved on', async () => {
      const m = await match('football', { homeScore: 1 });
      await phone(m);
      await event(m);
      sender.answer = () => {
        throw new PushRequestError('HTTP 503', 'later');
      };
      // Undone while the first attempt is under way.
      const send = sender.send.bind(sender);
      sender.send = async (messages) => {
        await setScore(m, 0, 0);
        return send(messages);
      };
      await tell(newsOf(m, 'score', '1-0'));
      expect(sender.requests).toHaveLength(1);
    });

    it('nor does a retry of a full time whose result was changed', async () => {
      const m = await match();
      await phone(m);
      await finish(m, 1, 0);
      sender.answer = () => {
        throw new PushRequestError('HTTP 503', 'later');
      };
      const send = sender.send.bind(sender);
      sender.send = async (messages) => {
        await finish(m, 1, 1);
        return send(messages);
      };
      await tell(newsOf(m, 'fullTime'));
      expect(sender.requests).toHaveLength(1);
    });

    it('an error of the database that names a token is neither logged nor kept', async () => {
      const m = await match();
      const { pushToken } = await phone(m);
      sender.answer = () => [{ status: 'error', code: 'DeviceNotRegistered' }];
      // A client of its own: a spy on Prisma's cannot be taken off again.
      const failing = new PrismaClient();
      const update = vi
        .spyOn(failing.device, 'updateMany')
        .mockRejectedValue(new Error(`where: { pushToken: "${pushToken}" }`));
      await running.close();
      start(sender, failing);
      await tell(newsOf(m, 'kickoff'));
      await failing.$disconnect();
      expect(update).toHaveBeenCalled();
      // The phones had their message, so it is not sent again.
      expect(sender.requests).toHaveLength(1);
      const jobs = await pushes.getJobs();
      expect(jobs).toHaveLength(1);
      const text = JSON.stringify([logged, jobs.map((j) => [j.failedReason, j.stacktrace])]);
      expect(text).toContain('failed (attempt 1): Error');
      expect(text).not.toContain(pushToken);
    });

    it('a send that a crash cut off is not repeated', async () => {
      const m = await match();
      const { id } = await phone(m);
      await running.close();
      const job = await pushes.add('send', {
        news: newsOf(m, 'kickoff'),
        version: 'once',
        deviceIds: [id],
      });
      await job.updateProgress('sending');
      start(sender);
      await settled();
      expect(sender.requests).toEqual([]);
      expect(await job.getState()).toBe('completed');
    });

    it('a phone whose app was removed loses its token', async () => {
      const m = await match();
      const [atOnce, later, kept] = [await phone(m), await phone(m), await phone(m)];
      const ids = new Map<string, string>();
      sender.answer = (messages) =>
        messages.map((x) => {
          if (x.to === atOnce.pushToken) return { status: 'error', code: 'DeviceNotRegistered' };
          const id = randomUUID();
          ids.set(id, x.to);
          return { status: 'ok', id };
        });
      sender.receiptOf = (id) =>
        ids.get(id) === later.pushToken
          ? { status: 'error', code: 'DeviceNotRegistered' }
          : { status: 'error', code: 'MessageRateExceeded' };
      await tell(newsOf(m, 'kickoff'));
      expect(await tokenOf(atOnce.id)).toBeNull();
      expect(await tokenOf(later.id)).toBe(later.pushToken);

      const [receipts] = await receiptJobs();
      expect(receipts?.opts.delay).toBe(15 * MINUTE);
      await readReceipts();
      expect(await tokenOf(later.id)).toBeNull();
      expect(await tokenOf(kept.id)).toBe(kept.pushToken);
    });

    it('a token replaced meanwhile stays, in a ticket and in a receipt', async () => {
      const m = await match();
      const [a, b] = [await phone(m), await phone(m)];
      const [newA, newB] = [newToken(), newToken()];
      const send = sender.send.bind(sender);
      sender.answer = (messages) =>
        messages.map((x) =>
          x.to === a.pushToken
            ? { status: 'error', code: 'DeviceNotRegistered' }
            : { status: 'ok', id: 'ticket-b' },
        );
      sender.receiptOf = () => ({ status: 'error', code: 'DeviceNotRegistered' });
      sender.send = async (messages) => {
        await base.device.update({ where: { id: a.id }, data: { pushToken: newA } });
        return send(messages);
      };
      await tell(newsOf(m, 'kickoff'));
      await base.device.update({ where: { id: b.id }, data: { pushToken: newB } });
      await readReceipts();
      expect(await tokenOf(a.id)).toBe(newA);
      expect(await tokenOf(b.id)).toBe(newB);
    });

    it('tokens are never logged, nor kept in Redis', async () => {
      const m = await match();
      const { pushToken } = await phone(m);
      sender.answer = goneFor(`"${pushToken}" is not a registered recipient`);
      await tell(newsOf(m, 'kickoff'));
      expect(sender.requests).toHaveLength(1);
      sender.answer = () => [{ status: 'ok', id: 'ticket' }];
      await event(m);
      await setScore(m, 1, 0);
      await tell(newsOf(m, 'score', '1-0'));
      expect(await receiptJobs()).toHaveLength(1);
      expect(sender.requests).toHaveLength(2);

      expect(logged.length).toBeGreaterThan(2);
      const kept: string[] = [];
      for (const key of await redis.keys(`${PREFIX}:*`)) {
        kept.push(key);
        if ((await redis.type(key)) === 'hash') {
          kept.push(...Object.values(await redis.hgetall(key)));
        }
        if ((await redis.type(key)) === 'stream') {
          kept.push(JSON.stringify(await redis.xrange(key, '-', '+')));
        }
      }
      expect(kept.join('\n')).toContain('ticket');
      const inner = pushToken.slice(pushToken.indexOf('[') + 1, -1);
      expect(`${logged.join('\n')}\n${kept.join('\n')}`).not.toContain(inner);
    });

    it('the log sender sends nothing and writes counts only', async () => {
      const m = await match();
      const { pushToken } = await phone(m);
      await running.close();
      start(new LogPushSender((line) => logged.push(line)));
      await tell(newsOf(m, 'kickoff'));
      expect(logged).toContain('push provider "log": 1 message(s) not sent');
      expect(logged.join('\n')).not.toContain(pushToken);
      expect(await receiptJobs()).toEqual([]);
    });
  });

  it('with a named scorer, no message contains the name', async () => {
    const m = await match('football', { homeScore: 1 });
    await phone(m);
    const player = await base.player.create({
      data: {
        organisationId: m.orgId,
        firstName: 'Tawanda',
        lastName: `Chigumba${run}`,
        displayName: 'Tawi',
        dateOfBirth: new Date('1990-01-01'),
        gender: 'MALE',
      },
    });
    for (const [teamId, playerId] of [[m.home, player.id]] as const) {
      await base.lineupEntry.create({
        data: { organisationId: m.orgId, fixtureId: m.fixtureId, teamId, playerId, starter: true },
      });
    }
    await event(m, { playerId: player.id });
    await tell(newsOf(m, 'kickoff'), newsOf(m, 'score', '1-0'));
    await setState(m, { periodEnded: true, running: false });
    await tell(newsOf(m, 'periodEnd', '1'));
    await finish(m, 1, 0);
    await tell(newsOf(m, 'fullTime'));
    expect(sender.accepted).toHaveLength(4);
    const everything = JSON.stringify([sender.accepted, logged]);
    for (const secret of ['Tawanda', 'Chigumba', 'Tawi', player.id]) {
      expect(everything).not.toContain(secret);
    }
    expect(sender.accepted.map((x) => Object.keys(x.data).sort())).toEqual(
      Array(4).fill(['fixtureId', 'kind', 'slug']),
    );
  });
});
