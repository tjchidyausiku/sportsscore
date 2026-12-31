import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import Redis from 'ioredis';
import { PrismaClient, type Role } from '@ss/db';
import request from 'supertest';
import { createApp } from '../src/app';
import { loadConfig } from '../src/config';
import { bearer, registerUser, uniqueSlug, type RegisteredUser } from './helpers';

interface OfficialBody {
  id: string;
  fullName: string;
  phone: string | null;
  email: string | null;
  archivedAt: string | null;
}
type Method = 'get' | 'post' | 'put' | 'patch';

const PHONE = '+263 77 555 0199';
const EMAIL = 'Zqreferee@example.com';
const HASH = 'a'.repeat(64);

describe('Officials', () => {
  jest.setTimeout(60000);
  let app: INestApplication;
  let db: PrismaClient;
  let owner: RegisteredUser;
  let scorer: RegisteredUser;
  let fan: RegisteredUser;
  /** Empty until the organisation is there. */
  let orgId = '';
  let slug: string;
  let competitionId: string;
  let divisionId: string;
  let teams: [string, string];
  let round = 0;

  const call = (method: Method, path: string, body?: object, u = owner, org = orgId) => {
    const req = request(app.getHttpServer())[method](`/v1/orgs${org && `/${org}`}${path}`);
    return req.set(...bearer(u.accessToken)).send(body);
  };
  const create = async (path: string, body: object): Promise<string> =>
    ((await call('post', path, body).expect(201)).body as { id: string }).id;
  const official = (fullName: string, fields: object = {}) =>
    create('/officials', { fullName, ...fields });
  const list = async (query = '') =>
    (await call('get', `/officials${query}`).expect(200)).body as OfficialBody[];
  const patch = (id: string, body: object) => call('patch', `/officials/${id}`, body);
  const mkMatch = () =>
    create(`/divisions/${divisionId}/fixtures`, {
      ...{ round: ++round, homeTeamId: teams[0], awayTeamId: teams[1] },
      ...{ kickoffDate: '2027-04-03', kickoffTime: '15:00' },
    });
  const appoint = (fixtureId: string, body: unknown, u = owner) =>
    call('put', `/fixtures/${fixtureId}/officials`, body as object, u);
  const appointed = async (fixtureId: string, u = owner) =>
    (await call('get', `/fixtures/${fixtureId}/officials`, undefined, u).expect(200)).body as {
      role: string;
      officialId: string;
      name: string;
    }[];
  const says = (message: string) => (res: request.Response) => {
    expect(res.body).toMatchObject({ message });
  };
  const member = async (role: Role) => {
    const u = await registerUser(app);
    await db.membership.create({ data: { userId: u.user.id, organisationId: orgId, role } });
    return u;
  };

  beforeAll(async () => {
    app = await createApp(loadConfig());
    db = new PrismaClient({ datasourceUrl: process.env.DATABASE_URL });
    owner = await registerUser(app);
    slug = uniqueSlug('off');
    orgId = await create('', { type: 'LEAGUE', name: 'Officials', slug, countryCode: 'ZW' });
    scorer = await member('SCORER');
    fan = await member('FAN');
    competitionId = await create('/competitions', { name: 'Cup', sport: 'football' });
    const seasonId = await create(`/competitions/${competitionId}/seasons`, {
      ...{ name: '2027', startsOn: '2027-03-01', endsOn: '2027-11-30' },
    });
    divisionId = await create(`/seasons/${seasonId}/divisions`, { name: 'Premier' });
    const team = (name: string) => create('/teams', { name, sport: 'football', gender: 'MEN' });
    teams = [await team('Dynamos'), await team('CAPS')];
    await call('put', `/divisions/${divisionId}/teams`, { teamIds: teams }).expect(200);
  });

  afterEach(() => jest.restoreAllMocks());

  afterAll(async () => {
    await db.$disconnect();
    await app.close();
  });

  describe('the register', () => {
    it('keeps a trimmed name and contact details, and null for an empty one', async () => {
      const res = await call('post', '/officials', {
        ...{ fullName: '  Tatenda Moyo ', phone: ` ${PHONE} `, email: '  ' },
      }).expect(201);
      expect(res.body).toEqual({
        ...{ id: expect.any(String) as string, fullName: 'Tatenda Moyo', phone: PHONE },
        ...{ email: null, archivedAt: null },
      });
      // The same name again is another person.
      await official('Tatenda Moyo');
      expect((await list()).filter((o) => o.fullName === 'Tatenda Moyo')).toHaveLength(2);
    });

    it.each<[string, object]>([
      ['no name', {}],
      ['a blank name', { fullName: '   ' }],
      ['a name that is too long', { fullName: 'x'.repeat(121) }],
      ['a line break in the name', { fullName: 'A\nB' }],
      ['an address that is none', { fullName: 'A', email: 'nobody' }],
      ['a phone number that is too long', { fullName: 'A', phone: '1'.repeat(41) }],
      ['something unknown', { fullName: 'A', idNumber: '63-123' }],
    ])('refuses %s', async (_, body) => {
      await call('post', '/officials', body).expect(400);
    });

    it('changes only what is given', async () => {
      const id = await official('S Dube', { phone: PHONE, email: EMAIL });
      expect((await patch(id, { fullName: ' S. Dube ' }).expect(200)).body).toMatchObject({
        ...{ fullName: 'S. Dube', phone: PHONE, email: EMAIL },
      });
      expect((await patch(id, { phone: '' }).expect(200)).body).toMatchObject({
        ...{ fullName: 'S. Dube', phone: null, email: EMAIL },
      });
      expect((await patch(id, {}).expect(200)).body).toMatchObject({ fullName: 'S. Dube' });
      await patch(id, { fullName: null }).expect(400);
      await patch('nobody', { fullName: 'X' }).expect(404).expect(says('officials.notFound'));
    });

    it('archives and brings back; archived ones come last, and only when asked for', async () => {
      const [b, a] = [await official('Zz B'), await official('Zz A')];
      const names = async (query?: string) =>
        (await list(query)).map((o) => o.fullName).filter((name) => name.startsWith('Zz'));
      expect(await names()).toEqual(['Zz A', 'Zz B']);
      const first = (await patch(a, { archived: true }).expect(200)).body as OfficialBody;
      expect(first.archivedAt).toEqual(expect.any(String));
      const again = (await patch(a, { archived: true }).expect(200)).body as OfficialBody;
      expect(again.archivedAt).toBe(first.archivedAt);
      expect(await names()).toEqual(['Zz B']);
      expect(await names('?includeArchived=true')).toEqual(['Zz B', 'Zz A']);
      const back = await patch(a, { archived: false }).expect(200);
      expect(back.body).toMatchObject({ archivedAt: null });
      await patch(b, { archived: 'yes' }).expect(400);
    });

    it('is for admins only', async () => {
      const id = await official('T Admin');
      for (const u of [scorer, fan, await member('TEAM_MANAGER'), await member('REFEREE')]) {
        await call('get', '/officials', undefined, u).expect(403);
        await call('post', '/officials', { fullName: 'X' }, u).expect(403);
        await call('patch', `/officials/${id}`, { fullName: 'X' }, u).expect(403);
        await appoint(await mkMatch(), [], u).expect(403);
      }
    });
  });

  describe('appointments', () => {
    it('replaces all of them, and every member reads names and roles', async () => {
      const fixtureId = await mkMatch();
      const [moyo, dube, zhou] = [
        await official('T Moyo', { phone: PHONE }),
        await official('S Dube', { email: EMAIL }),
        await official('R Zhou'),
      ];
      const res = await appoint(fixtureId, [
        { role: 'FOURTH', officialId: zhou },
        { role: 'REFEREE', officialId: moyo },
        { role: 'ASSISTANT_1', officialId: dube },
      ]).expect(200);
      expect(res.body).toEqual([
        { role: 'REFEREE', officialId: moyo, name: 'T Moyo' },
        { role: 'ASSISTANT_1', officialId: dube, name: 'S Dube' },
        { role: 'FOURTH', officialId: zhou, name: 'R Zhou' },
      ]);
      expect(await appointed(fixtureId, fan)).toEqual(res.body);
      // The two change places, which no order of single writes would allow.
      await appoint(fixtureId, [
        { role: 'REFEREE', officialId: dube },
        { role: 'ASSISTANT_1', officialId: moyo },
      ]).expect(200);
      expect((await appointed(fixtureId)).map((o) => `${o.role} ${o.name}`)).toEqual([
        'REFEREE S Dube',
        'ASSISTANT_1 T Moyo',
      ]);
      await appoint(fixtureId, []).expect(200);
      expect(await appointed(fixtureId)).toEqual([]);
    });

    it('takes one person for a role, and one role for a person', async () => {
      const fixtureId = await mkMatch();
      const [a, b] = [await official('A'), await official('B')];
      const both = [
        [
          { role: 'REFEREE', officialId: a },
          { role: 'REFEREE', officialId: b },
        ],
        [
          { role: 'REFEREE', officialId: a },
          { role: 'FOURTH', officialId: a },
        ],
      ];
      for (const body of both) {
        await appoint(fixtureId, body).expect(400).expect(says('officials.duplicateRole'));
      }
      for (const body of [{}, [{ role: 'VAR', officialId: a }], [{ role: 'REFEREE' }], [null]]) {
        await appoint(fixtureId, body).expect(400);
      }
      expect(await appointed(fixtureId)).toEqual([]);
    });

    it('refuses unknown and foreign officials and matches', async () => {
      const fixtureId = await mkMatch();
      const theirs = await registerUser(app);
      const { id: otherOrg } = (
        await request(app.getHttpServer())
          .post('/v1/orgs')
          .set(...bearer(theirs.accessToken))
          .send({ type: 'LEAGUE', name: 'Other', slug: uniqueSlug('oth'), countryCode: 'ZW' })
          .expect(201)
      ).body as { id: string };
      const foreign = (
        await call('post', '/officials', { fullName: 'F' }, theirs, otherOrg).expect(201)
      ).body as OfficialBody;
      for (const officialId of [foreign.id, 'nobody', '../x']) {
        await appoint(fixtureId, [{ role: 'REFEREE', officialId }])
          .expect(404)
          .expect(says('officials.notFound'));
      }
      await appoint('nothing', []).expect(404).expect(says('fixtures.notFound'));
      await call('get', '/fixtures/nothing/officials').expect(404);
    });

    it('an archived official stays on past matches and cannot be appointed', async () => {
      const [past, next] = [await mkMatch(), await mkMatch()];
      const [old, other] = [await official('Old Hand'), await official('Other')];
      const asReferee = [{ role: 'REFEREE', officialId: old }];
      await appoint(past, asReferee).expect(200);
      await patch(old, { archived: true }).expect(200);
      expect(await appointed(past)).toMatchObject([{ role: 'REFEREE', name: 'Old Hand' }]);
      await appoint(next, asReferee).expect(404).expect(says('officials.notFound'));
      // Whoever changes another role of the past match keeps them.
      await appoint(past, [...asReferee, { role: 'FOURTH', officialId: other }]).expect(200);
      expect(await appointed(past)).toHaveLength(2);
      await appoint(past, []).expect(200);
      await appoint(past, asReferee).expect(404);
    });

    it('one who is archived in the same moment is not appointed', async () => {
      const fixtureId = await mkMatch();
      const id = await official('Leaving');
      let answer: Promise<request.Response> | undefined;
      await db.$transaction(async (tx) => {
        await tx.official.update({ where: { id }, data: { archivedAt: new Date() } });
        answer = appoint(fixtureId, [{ role: 'REFEREE', officialId: id }]).then((res) => res);
        // Time for the request to come to the official who is being archived.
        await new Promise((r) => setTimeout(r, 500));
      });
      expect((await answer)?.status).toBe(404);
      expect(await appointed(fixtureId)).toEqual([]);
    });

    it('the same officials for two matches at once, in another order: no deadlock', async () => {
      const matches = [await mkMatch(), await mkMatch()];
      const ids = [await official('R'), await official('S')];
      for (let round = 0; round < 5; round++) {
        const answers = await Promise.all(
          matches.map((fixtureId, i) => {
            const [a, b] = (i + round) % 2 === 0 ? ids : [...ids].reverse();
            return appoint(fixtureId, [
              { role: 'REFEREE', officialId: a },
              { role: 'FOURTH', officialId: b },
            ]);
          }),
        );
        expect(answers.map((res) => res.status)).toEqual([200, 200]);
      }
    });

    it('works in every status of a match, and shows the name as it is now', async () => {
      const fixtureId = await mkMatch();
      const id = await official('Before');
      await call('put', `/fixtures/${fixtureId}/result`, {
        ...{ home: { score: 1 }, away: { score: 0 } },
      }).expect(200);
      await appoint(fixtureId, [{ role: 'REFEREE', officialId: id }]).expect(200);
      await patch(id, { fullName: 'After' }).expect(200);
      expect(await appointed(fixtureId)).toMatchObject([{ name: 'After' }]);
      const off = await mkMatch();
      await call('patch', `/fixtures/${off}`, { status: 'CANCELLED' }).expect(200);
      await appoint(off, [{ role: 'REFEREE', officialId: id }]).expect(200);
    });

    it('two admins at once: one whole list stays', async () => {
      const fixtureId = await mkMatch();
      const ids = [await official('P'), await official('Q')];
      const lists = [ids, [...ids].reverse()].map(([a, b]) => [
        { role: 'REFEREE', officialId: a },
        { role: 'FOURTH', officialId: b },
      ]);
      const answers = await Promise.all(lists.map((body) => appoint(fixtureId, body)));
      expect(answers.map((res) => res.status)).toEqual([200, 200]);
      const now = (await appointed(fixtureId)).map(({ role, officialId }) => ({
        role,
        officialId,
      }));
      expect(lists).toContainEqual(now);
    });
  });

  describe('the setting of a competition', () => {
    it('is off, and an admin switches it', async () => {
      const path = `/competitions/${competitionId}`;
      expect((await call('get', path).expect(200)).body).toMatchObject({ refereeMustSign: false });
      const on = await call('patch', path, { refereeMustSign: true }).expect(200);
      expect(on.body).toMatchObject({ id: competitionId, name: 'Cup', refereeMustSign: true });
      await call('patch', path, { refereeMustSign: 'yes' }).expect(400);
      await call('patch', path, { refereeMustSign: null }).expect(400);
      await call('patch', path, { refereeMustSign: false }, scorer).expect(403);
      await call('patch', '/competitions/none', { refereeMustSign: false }).expect(404);
      await call('patch', path, { refereeMustSign: false }).expect(200);
      const made = await call('post', '/competitions', {
        ...{ name: 'Strict', sport: 'football', refereeMustSign: true },
      }).expect(201);
      expect(made.body).toMatchObject({ refereeMustSign: true });
    });
  });

  it('contact details appear only on the officials routes', async () => {
    const fixtureId = await mkMatch();
    const written: string[] = [];
    for (const stream of [process.stdout, process.stderr]) {
      jest.spyOn(stream, 'write').mockImplementation((text) => {
        written.push(String(text));
        return true;
      });
    }
    const listener = new Redis(loadConfig().REDIS_URL, { maxRetriesPerRequest: null });
    const heard: string[] = [];
    listener.on('pmessage', (_pattern, _channel, text: string) => heard.push(text));
    const answers: string[] = [];
    const keep = async (made: request.Test, status = 200) => {
      const res = await made;
      expect(res.status).toBe(status);
      answers.push(res.text);
    };
    const scoring = `/scoring/fixtures/${fixtureId}`;
    const op = (kind: string, fields: object = {}) => ({
      ...{ opId: randomUUID(), at: Date.now(), kind },
      ...fields,
    });
    try {
      await listener.psubscribe('*');
      const id = await official('Zqofficial', { phone: PHONE, email: EMAIL });
      await patch(id, { phone: `${PHONE} 1`, email: EMAIL }).expect(200);
      await keep(appoint(fixtureId, [{ role: 'REFEREE', officialId: id }]));
      await keep(appoint(fixtureId, [{ role: 'REFEREE', officialId: 'none' }]), 404);
      await keep(call('get', `/fixtures/${fixtureId}/officials`, undefined, fan));
      const ops = [
        op('clock', { period: 1, running: true, periodEnded: false, elapsedMs: 0 }),
        op('finish'),
        op('signOff', { role: 'REFEREE', name: 'Zqofficial', homeScore: 0, awayScore: 0 }),
      ];
      await keep(
        call('post', `${scoring}/sync`, { deviceId: 'p', sentAt: Date.now(), ops }, scorer),
      );
      await keep(call('get', scoring, undefined, scorer));
      await keep(call('get', `${scoring}/state`, undefined, scorer));
      await keep(call('post', `${scoring}/referee-sign`, { name: 'X', recordHash: HASH }), 409);
      await keep(call('get', '/scoring/waiting'));
      await keep(call('get', `/fixtures/${fixtureId}`, undefined, fan));
      await patch(id, { archived: true }).expect(200);
      await call('patch', '/site', { published: true }).expect(200);
      for (const path of [`/fixtures/${fixtureId}`, '']) {
        const res = await request(app.getHttpServer())
          .get(`/v1/public/sites/${slug}${path}`)
          .expect(200);
        answers.push(res.text);
        // Not even the name.
        expect(res.text).not.toContain('Zqofficial');
      }
      await new Promise((r) => setTimeout(r, 200));
    } finally {
      listener.disconnect();
      jest.restoreAllMocks();
    }
    expect(answers.some((text) => text.includes('Zqofficial'))).toBe(true);
    const audits = await db.auditLog.findMany({ where: { organisationId: orgId } });
    expect(audits.map((a) => a.action)).toEqual(
      expect.arrayContaining(['official.create', 'official.update', 'fixture.officials']),
    );
    const elsewhere = JSON.stringify([audits, heard, written]);
    expect(elsewhere).not.toContain('Zqofficial');
    for (const secret of ['555 0199', EMAIL]) {
      expect(answers.join('\n')).not.toContain(secret);
      expect(elsewhere).not.toContain(secret);
    }
    expect(JSON.stringify(await list('?includeArchived=true'))).toContain(EMAIL);
  });
});
