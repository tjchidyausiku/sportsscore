import type { INestApplication } from '@nestjs/common';
import { PrismaClient, type OrgType, type Role } from '@ss/db';
import request from 'supertest';
import { createApp } from '../src/app';
import { loadConfig, type AppConfig } from '../src/config';
import { MailService } from '../src/mail/mail.service';
import {
  bearer,
  clearMailpit,
  inviteTokenFor,
  mailsTo,
  registerUser,
  uniqueEmail,
  uniqueSlug,
  type RegisteredUser,
} from './helpers';

interface OrgBody {
  id: string;
  type: OrgType;
  name: string;
  slug: string;
  countryCode: string;
  parentId: string | null;
}

describe('Organisations & invitations', () => {
  let app: INestApplication;
  let config: AppConfig;
  let db: PrismaClient;

  const http = () => request(app.getHttpServer());

  async function createOrg(
    owner: RegisteredUser,
    body: Partial<{
      type: OrgType;
      name: string;
      slug: string;
      parentId: string;
      countryCode: string;
    }> = {},
    expected = 201,
  ) {
    const res = await http()
      .post('/v1/orgs')
      .set(...bearer(owner.accessToken))
      .send({ type: 'LEAGUE', name: 'Test League', slug: uniqueSlug(), countryCode: 'ZW', ...body })
      .expect(expected);
    return res.body as OrgBody;
  }

  async function addMember(userId: string, organisationId: string, role: Role) {
    await db.membership.create({ data: { userId, organisationId, role } });
  }

  async function invite(
    inviter: RegisteredUser,
    orgId: string,
    email: string,
    role: Role,
    expected = 201,
    teamIds?: string[],
  ) {
    return http()
      .post(`/v1/orgs/${orgId}/invitations`)
      .set(...bearer(inviter.accessToken))
      .send({ email, role, teamIds })
      .expect(expected);
  }

  const accept = (token: string, user: RegisteredUser) =>
    http()
      .post(`/v1/invitations/${token}/accept`)
      .set(...bearer(user.accessToken));

  beforeAll(async () => {
    config = loadConfig();
    app = await createApp(config);
    db = new PrismaClient({ datasourceUrl: process.env.DATABASE_URL });
    await clearMailpit();
  });

  afterAll(async () => {
    await db.$disconnect();
    await app.close();
  });

  describe('POST /v1/orgs', () => {
    it('creates a league, makes the creator OWNER and writes an audit row', async () => {
      const owner = await registerUser(app);
      const slug = uniqueSlug('league');
      const res = await http()
        .post('/v1/orgs')
        .set(...bearer(owner.accessToken))
        .send({ type: 'LEAGUE', name: '  Harare League ', slug, countryCode: 'ZW' })
        .expect(201);
      expect(res.body).toEqual({
        id: expect.any(String),
        type: 'LEAGUE',
        name: 'Harare League',
        slug,
        countryCode: 'ZW',
        parentId: null,
        logoUrl: null,
        primaryColor: null,
        defaultLocale: 'en',
        timezone: 'Africa/Harare',
        createdAt: expect.any(String),
      });

      const me = await http()
        .get('/v1/me')
        .set(...bearer(owner.accessToken))
        .expect(200);
      expect(me.body.memberships).toEqual([{ organisationId: res.body.id, role: 'OWNER' }]);

      const audit = await db.auditLog.findMany({
        where: { organisationId: res.body.id, action: 'org.create' },
      });
      expect(audit).toHaveLength(1);
      expect(audit[0]).toMatchObject({
        actorUserId: owner.user.id,
        entity: 'Organisation',
        entityId: res.body.id,
      });
    });

    it('creates a club under a league the creator owns', async () => {
      const owner = await registerUser(app);
      const league = await createOrg(owner, { type: 'LEAGUE' });
      const club = await createOrg(owner, { type: 'CLUB', name: 'Dynamos', parentId: league.id });
      expect(club).toMatchObject({ type: 'CLUB', parentId: league.id });
    });

    it('lets a LEAGUE_ADMIN of the league add a club under it', async () => {
      const owner = await registerUser(app);
      const admin = await registerUser(app);
      const league = await createOrg(owner);
      await addMember(admin.user.id, league.id, 'LEAGUE_ADMIN');
      await createOrg(admin, { type: 'CLUB', parentId: league.id }, 201);
    });

    it('creates a league under a federation and a club under a federation', async () => {
      const owner = await registerUser(app);
      const fed = await createOrg(owner, { type: 'FEDERATION' });
      await createOrg(owner, { type: 'LEAGUE', parentId: fed.id }, 201);
      await createOrg(owner, { type: 'CLUB', parentId: fed.id }, 201);
    });

    it.each<[OrgType, OrgType]>([
      ['CLUB', 'CLUB'],
      ['LEAGUE', 'LEAGUE'],
      ['LEAGUE', 'CLUB'],
      ['FEDERATION', 'FEDERATION'],
      ['FEDERATION', 'LEAGUE'],
    ])('rejects a %s with a %s parent (400)', async (type, parentType) => {
      const owner = await registerUser(app);
      const parent = await createOrg(owner, { type: parentType });
      await createOrg(owner, { type, parentId: parent.id }, 400);
    });

    it("returns 404 for a parent the creator isn't a member of", async () => {
      const owner = await registerUser(app);
      const stranger = await registerUser(app);
      const league = await createOrg(owner);
      const res = await http()
        .post('/v1/orgs')
        .set(...bearer(stranger.accessToken))
        .send({
          type: 'CLUB',
          name: 'X',
          slug: uniqueSlug(),
          countryCode: 'ZW',
          parentId: league.id,
        })
        .expect(404);
      expect(res.body).toEqual({ message: 'orgs.notFound' });
      await createOrg(stranger, { type: 'CLUB', parentId: 'does-not-exist' }, 404);
    });

    it('returns 403 for a parent member without an admin role', async () => {
      const owner = await registerUser(app);
      const scorer = await registerUser(app);
      const league = await createOrg(owner);
      await addMember(scorer.user.id, league.id, 'SCORER');
      await createOrg(scorer, { type: 'CLUB', parentId: league.id }, 403);

      const fed = await createOrg(owner, { type: 'FEDERATION' });
      await addMember(scorer.user.id, fed.id, 'LEAGUE_ADMIN');
      // under a FEDERATION only its OWNER may attach orgs
      await createOrg(scorer, { type: 'LEAGUE', parentId: fed.id }, 403);
    });

    it('rejects a parent in a different country (400)', async () => {
      await db.country.upsert({
        where: { code: 'ZA' },
        create: {
          code: 'ZA',
          name: 'South Africa',
          currencies: ['ZAR'],
          defaultCurrency: 'ZAR',
          locales: ['en'],
          timezone: 'Africa/Johannesburg',
          phonePrefix: '+27',
        },
        update: {},
      });
      const owner = await registerUser(app);
      const league = await createOrg(owner, { countryCode: 'ZA' });
      await createOrg(owner, { type: 'CLUB', parentId: league.id, countryCode: 'ZW' }, 400);
    });

    it('rejects an unknown country (400)', async () => {
      const owner = await registerUser(app);
      await createOrg(owner, { countryCode: 'XX' }, 400);
    });

    it.each(['admin', 'www', 'api', 'app', 'static', 'ADMIN', ' Admin '])(
      'rejects reserved slug %p (400)',
      async (slug) => {
        const owner = await registerUser(app);
        const res = await http()
          .post('/v1/orgs')
          .set(...bearer(owner.accessToken))
          .send({ type: 'LEAGUE', name: 'X', slug, countryCode: 'ZW' })
          .expect(400);
        expect(res.body).toMatchObject({ message: 'orgs.slugReserved' });
      },
    );

    it.each(['ab', 'a'.repeat(41), '-abc', 'abc-', 'ab_c', 'ab c', 'abç'])(
      'rejects invalid slug %p (400)',
      async (slug) => {
        const owner = await registerUser(app);
        await createOrg(owner, { slug }, 400);
      },
    );

    it('lowercases and trims the slug', async () => {
      const owner = await registerUser(app);
      const slug = uniqueSlug('mixed');
      const org = await createOrg(owner, { slug: `  ${slug.toUpperCase()} ` });
      expect(org.slug).toBe(slug);
    });

    it('returns 409 for a duplicate slug, ignoring case', async () => {
      const owner = await registerUser(app);
      const other = await registerUser(app);
      const slug = uniqueSlug('dup');
      await createOrg(owner, { slug });
      const res = await http()
        .post('/v1/orgs')
        .set(...bearer(other.accessToken))
        .send({ type: 'LEAGUE', name: 'X', slug: slug.toUpperCase(), countryCode: 'ZW' })
        .expect(409);
      expect(res.body).toEqual({ message: 'orgs.slugTaken' });
    });

    it('returns 409 for exactly one of two concurrent creates with the same slug', async () => {
      const owner = await registerUser(app);
      const body = { type: 'LEAGUE', name: 'Race', slug: uniqueSlug('race'), countryCode: 'ZW' };
      const results = await Promise.all([
        http()
          .post('/v1/orgs')
          .set(...bearer(owner.accessToken))
          .send(body),
        http()
          .post('/v1/orgs')
          .set(...bearer(owner.accessToken))
          .send(body),
      ]);
      expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
      // the loser left no orphan membership behind
      const me = await http()
        .get('/v1/me')
        .set(...bearer(owner.accessToken))
        .expect(200);
      expect(me.body.memberships).toHaveLength(1);
    });

    it.each([
      ['bad type', { type: 'TEAM' }],
      ['missing name', { name: undefined }],
      ['unknown field', { ownerId: 'x' }],
    ])('rejects %s with 400', async (_label, patch) => {
      const owner = await registerUser(app);
      await http()
        .post('/v1/orgs')
        .set(...bearer(owner.accessToken))
        .send({ type: 'LEAGUE', name: 'X', slug: uniqueSlug(), countryCode: 'ZW', ...patch })
        .expect(400);
    });

    it.each([
      ['newline', 'Harare\nLeague'],
      ['carriage return', 'Harare\r\nBcc: x'],
      ['tab', 'Harare\tLeague'],
      ['leading newline', '\nHarare'],
      ['trailing tab', 'Harare\t'],
      ['NUL', 'Harare\u0000'],
      ['C1 control', 'Harare\u0085'],
    ])('rejects a name containing a %s (400)', async (_label, name) => {
      const owner = await registerUser(app);
      await createOrg(owner, { name }, 400);
    });

    it('requires authentication', async () => {
      await http()
        .post('/v1/orgs')
        .send({ type: 'LEAGUE', name: 'X', slug: uniqueSlug(), countryCode: 'ZW' })
        .expect(401);
    });
  });

  describe('GET /v1/orgs and /v1/orgs/:orgId', () => {
    it("lists only the caller's orgs, once each, with their roles", async () => {
      const owner = await registerUser(app);
      const other = await registerUser(app);
      const a = await createOrg(owner);
      const b = await createOrg(owner, { type: 'FEDERATION' });
      await createOrg(other);
      await addMember(owner.user.id, a.id, 'SCORER');

      const res = await http()
        .get('/v1/orgs')
        .set(...bearer(owner.accessToken))
        .expect(200);
      expect(res.body).toHaveLength(2);
      const byId = new Map((res.body as (OrgBody & { roles: Role[] })[]).map((o) => [o.id, o]));
      expect([...(byId.get(a.id)?.roles ?? [])].sort()).toEqual(['OWNER', 'SCORER']);
      expect(byId.get(b.id)?.roles).toEqual(['OWNER']);
      expect(byId.get(a.id)).toMatchObject({ slug: a.slug, type: 'LEAGUE' });
    });

    it('returns the org to a member', async () => {
      const owner = await registerUser(app);
      const org = await createOrg(owner);
      const res = await http()
        .get(`/v1/orgs/${org.id}`)
        .set(...bearer(owner.accessToken))
        .expect(200);
      expect(res.body).toEqual(org);
    });

    it('returns 404 to user B for org A, identical to a nonexistent org', async () => {
      const a = await registerUser(app);
      const b = await registerUser(app);
      const org = await createOrg(a);
      const foreign = await http()
        .get(`/v1/orgs/${org.id}`)
        .set(...bearer(b.accessToken))
        .expect(404);
      const missing = await http()
        .get('/v1/orgs/clnotarealorgid000000000')
        .set(...bearer(b.accessToken))
        .expect(404);
      expect(foreign.body).toEqual({ message: 'orgs.notFound' });
      expect(missing.body).toEqual(foreign.body);
    });
  });

  describe('invitations', () => {
    it('invites no quoted email', async () => {
      const owner = await registerUser(app);
      const org = await createOrg(owner, { name: 'Quoted League' });
      await http()
        .post(`/v1/orgs/${org.id}/invitations`)
        .set(...bearer(owner.accessToken))
        .send({ email: '"b@evil.example "@example.com', role: 'SCORER' })
        .expect(400);
    });

    it('invites by email, accepts, and the member appears in /v1/me', async () => {
      const owner = await registerUser(app);
      const org = await createOrg(owner, { name: 'Highlanders League' });
      const email = uniqueEmail('invitee');

      const res = await invite(owner, org.id, `  ${email.toUpperCase()} `, 'SCORER');
      expect(res.body).toEqual({
        id: expect.any(String),
        organisationId: org.id,
        email,
        role: 'SCORER',
        expiresAt: expect.any(String),
        createdAt: expect.any(String),
      });
      const ttl = new Date(res.body.expiresAt).getTime() - Date.now();
      expect(ttl).toBeGreaterThan(7 * 24 * 3600 * 1000 - 60_000);
      expect(ttl).toBeLessThanOrEqual(7 * 24 * 3600 * 1000);

      const [mail] = await mailsTo(email);
      expect(mail).toContain(`${config.WEB_ORIGIN}/invite/`);
      const token = await inviteTokenFor(email, config.WEB_ORIGIN);
      expect(JSON.stringify(res.body)).not.toContain(token);

      const row = await db.invitation.findUniqueOrThrow({ where: { id: res.body.id } });
      expect(row.tokenHash).not.toBe(token);
      expect(row.tokenHash).toMatch(/^[0-9a-f]{64}$/);

      const invitee = await registerUser(app, email);
      const accepted = await accept(token, invitee).expect(200);
      expect(accepted.body).toEqual({ organisationId: org.id, role: 'SCORER' });
      expect(JSON.stringify(accepted.body)).not.toContain(token);

      const me = await http()
        .get('/v1/me')
        .set(...bearer(invitee.accessToken))
        .expect(200);
      expect(me.body.memberships).toEqual([{ organisationId: org.id, role: 'SCORER' }]);
      await http()
        .get(`/v1/orgs/${org.id}`)
        .set(...bearer(invitee.accessToken))
        .expect(200);

      const audits = await db.auditLog.findMany({
        where: {
          organisationId: org.id,
          action: { in: ['invitation.create', 'invitation.accept'] },
        },
        orderBy: { createdAt: 'asc' },
      });
      expect(audits.map((a) => a.action)).toEqual(['invitation.create', 'invitation.accept']);
      expect(audits[0]).toMatchObject({
        actorUserId: owner.user.id,
        entity: 'Invitation',
        entityId: res.body.id,
      });
      expect(audits[1]).toMatchObject({
        actorUserId: invitee.user.id,
        entity: 'Invitation',
        entityId: res.body.id,
      });
      for (const a of audits) {
        expect(JSON.stringify(a.data)).not.toContain(token);
        expect(JSON.stringify(a.data)).not.toContain(row.tokenHash);
      }
    });

    it('returns 410 when accepting twice', async () => {
      const owner = await registerUser(app);
      const org = await createOrg(owner);
      const email = uniqueEmail('twice');
      await invite(owner, org.id, email, 'FAN');
      const token = await inviteTokenFor(email, config.WEB_ORIGIN);
      const invitee = await registerUser(app, email);
      await accept(token, invitee).expect(200);
      await accept(token, invitee).expect(410);
    });

    it('gives one 200 and one 410 for concurrent accepts', async () => {
      const owner = await registerUser(app);
      const org = await createOrg(owner);
      const email = uniqueEmail('race');
      await invite(owner, org.id, email, 'PLAYER');
      const token = await inviteTokenFor(email, config.WEB_ORIGIN);
      const invitee = await registerUser(app, email);
      const results = await Promise.all([accept(token, invitee), accept(token, invitee)]);
      expect(results.map((r) => r.status).sort()).toEqual([200, 410]);
      const memberships = await db.membership.findMany({
        where: { userId: invitee.user.id, organisationId: org.id },
      });
      expect(memberships).toHaveLength(1);
    });

    it('returns 410 for an expired invitation', async () => {
      const owner = await registerUser(app);
      const org = await createOrg(owner);
      const email = uniqueEmail('expired');
      const res = await invite(owner, org.id, email, 'FAN');
      const token = await inviteTokenFor(email, config.WEB_ORIGIN);
      await db.invitation.update({
        where: { id: res.body.id },
        data: { expiresAt: new Date(Date.now() - 1000) },
      });
      const invitee = await registerUser(app, email);
      await accept(token, invitee).expect(410);
    });

    it('returns 404 for an unknown token', async () => {
      const user = await registerUser(app);
      await accept('A'.repeat(43), user).expect(404);
      await accept('nope', user).expect(404);
    });

    it('returns 403 when the logged-in email differs from the invitation', async () => {
      const owner = await registerUser(app);
      const org = await createOrg(owner);
      const email = uniqueEmail('target');
      await invite(owner, org.id, email, 'LEAGUE_ADMIN');
      const token = await inviteTokenFor(email, config.WEB_ORIGIN);
      const hijacker = await registerUser(app);
      await accept(token, hijacker).expect(403);
      // the rightful invitee can still accept
      const invitee = await registerUser(app, email);
      await accept(token, invitee).expect(200);
    });

    it('accepts without duplicating a role the user already holds', async () => {
      const owner = await registerUser(app);
      const org = await createOrg(owner);
      const email = uniqueEmail('already');
      const invitee = await registerUser(app, email);
      await addMember(invitee.user.id, org.id, 'SCORER');
      await invite(owner, org.id, email, 'SCORER');
      const token = await inviteTokenFor(email, config.WEB_ORIGIN);
      await accept(token, invitee).expect(200);
      const memberships = await db.membership.findMany({
        where: { userId: invitee.user.id, organisationId: org.id },
      });
      expect(memberships).toHaveLength(1);
    });

    it('requires login to accept', async () => {
      await http()
        .post(`/v1/invitations/${'A'.repeat(43)}/accept`)
        .expect(401);
    });

    it('returns 403 when a SCORER member invites', async () => {
      const owner = await registerUser(app);
      const scorer = await registerUser(app);
      const org = await createOrg(owner);
      await addMember(scorer.user.id, org.id, 'SCORER');
      await invite(scorer, org.id, uniqueEmail(), 'FAN', 403);
    });

    it('returns 403 when an admin tries to grant a role above their own', async () => {
      const owner = await registerUser(app);
      const admin = await registerUser(app);
      const league = await createOrg(owner);
      const club = await createOrg(owner, { type: 'CLUB', parentId: league.id });
      await addMember(admin.user.id, club.id, 'CLUB_ADMIN');
      const res = await invite(admin, club.id, uniqueEmail(), 'OWNER', 403);
      expect(res.body).toEqual({ message: 'orgs.roleNotGrantable' });
      await invite(admin, club.id, uniqueEmail(), 'SCORER', 201);
      await invite(admin, club.id, uniqueEmail(), 'CLUB_ADMIN', 201);
      await invite(owner, club.id, uniqueEmail(), 'OWNER', 201);

      // a LEAGUE_ADMIN of a league may not mint another OWNER there
      const leagueAdmin = await registerUser(app);
      await addMember(leagueAdmin.user.id, league.id, 'LEAGUE_ADMIN');
      await invite(leagueAdmin, league.id, uniqueEmail(), 'OWNER', 403);
      await invite(leagueAdmin, league.id, uniqueEmail(), 'LEAGUE_ADMIN', 201);
    });

    it('returns 400 for a role that does not fit the org type', async () => {
      const owner = await registerUser(app);
      const fed = await createOrg(owner, { type: 'FEDERATION' });
      const league = await createOrg(owner, { type: 'LEAGUE', parentId: fed.id });
      const club = await createOrg(owner, { type: 'CLUB', parentId: league.id });

      const res = await invite(owner, club.id, uniqueEmail(), 'LEAGUE_ADMIN', 400);
      expect(res.body).toEqual({ message: 'orgs.roleNotAllowedForOrgType' });
      await invite(owner, league.id, uniqueEmail(), 'CLUB_ADMIN', 400);
      await invite(owner, fed.id, uniqueEmail(), 'CLUB_ADMIN', 400);

      await invite(owner, league.id, uniqueEmail(), 'LEAGUE_ADMIN', 201);
      await invite(owner, fed.id, uniqueEmail(), 'LEAGUE_ADMIN', 201);
      await invite(owner, club.id, uniqueEmail(), 'CLUB_ADMIN', 201);
      expect(
        await db.invitation.count({
          where: { organisationId: club.id, role: 'LEAGUE_ADMIN' },
        }),
      ).toBe(0);
    });

    it('returns 404 when a member of org A invites into org B', async () => {
      const a = await registerUser(app);
      const b = await registerUser(app);
      await createOrg(a);
      const orgB = await createOrg(b);
      const res = await invite(a, orgB.id, uniqueEmail(), 'FAN', 404);
      expect(res.body).toEqual({ message: 'orgs.notFound' });
      expect(await db.invitation.count({ where: { organisationId: orgB.id } })).toBe(0);
    });

    it.each([
      ['bad email', { email: 'nope', role: 'FAN' }],
      ['bad role', { email: 'x@example.com', role: 'GOD' }],
      ['unknown field', { email: 'x@example.com', role: 'FAN', organisationId: 'x' }],
    ])('rejects %s with 400', async (_label, body) => {
      const owner = await registerUser(app);
      const org = await createOrg(owner);
      await http()
        .post(`/v1/orgs/${org.id}/invitations`)
        .set(...bearer(owner.accessToken))
        .send(body)
        .expect(400);
    });
  });

  describe('members and team links', () => {
    interface MemberBody {
      userId: string;
      displayName: string;
      email: string;
      roles: Role[];
      teamIds: string[];
    }
    let owner: RegisteredUser;
    let org: string;
    let foreignTeam: string;

    async function newTeam(orgId: string, u: RegisteredUser, name: string): Promise<string> {
      const res = await http()
        .post(`/v1/orgs/${orgId}/teams`)
        .set(...bearer(u.accessToken))
        .send({ name, sport: 'football', gender: 'MEN' })
        .expect(201);
      return (res.body as { id: string }).id;
    }

    /** A user who holds `roles` in `orgId`. */
    async function member(orgId: string, ...roles: Role[]): Promise<RegisteredUser> {
      const u = await registerUser(app);
      for (const role of roles) await addMember(u.user.id, orgId, role);
      return u;
    }

    const membersOf = async (u: RegisteredUser, orgId = org): Promise<MemberBody[]> =>
      (
        await http()
          .get(`/v1/orgs/${orgId}/members`)
          .set(...bearer(u.accessToken))
          .expect(200)
      ).body as MemberBody[];

    const setTeams = (u: RegisteredUser, userId: string, teamIds: unknown, orgId = org) =>
      http()
        .put(`/v1/orgs/${orgId}/members/${userId}/teams`)
        .set(...bearer(u.accessToken))
        .send({ teamIds });

    const removeRole = (u: RegisteredUser, userId: string, role: string, orgId = org) =>
      http()
        .delete(`/v1/orgs/${orgId}/members/${userId}/roles/${role}`)
        .set(...bearer(u.accessToken));

    const linksOf = async (userId: string, organisationId = org): Promise<string[]> =>
      (await db.teamAssignment.findMany({ where: { userId, organisationId } }))
        .map((l) => l.teamId)
        .sort();

    const audits = (action: string, entityId: string, organisationId = org) =>
      db.auditLog.findMany({ where: { organisationId, action, entityId } });

    beforeAll(async () => {
      owner = await registerUser(app);
      org = (await createOrg(owner)).id;
      const stranger = await registerUser(app);
      foreignTeam = await newTeam((await createOrg(stranger)).id, stranger, 'Foreign FC');
    });

    it('lists each member once, with roles, teams and email, to those who invite', async () => {
      const league = (await createOrg(owner)).id;
      const team = await newTeam(league, owner, 'Listed FC');
      const both = await member(league, 'TEAM_MANAGER', 'TEAM_SCORER');
      await setTeams(owner, both.user.id, [team], league).expect(200);

      const list = await membersOf(owner, league);
      expect(list).toHaveLength(2);
      expect(list.find((m) => m.userId === owner.user.id)).toEqual({
        userId: owner.user.id,
        displayName: 'Test User',
        email: owner.user.email,
        roles: ['OWNER'],
        teamIds: [],
      });
      const listed = list.find((m) => m.userId === both.user.id);
      expect(listed).toEqual({
        userId: both.user.id,
        displayName: 'Test User',
        email: both.user.email,
        roles: ['TEAM_MANAGER', 'TEAM_SCORER'],
        teamIds: [team],
      });

      for (const role of ['TEAM_MANAGER', 'TEAM_SCORER', 'SCORER', 'FAN'] as const) {
        const u = await member(league, role);
        const res = await http()
          .get(`/v1/orgs/${league}/members`)
          .set(...bearer(u.accessToken))
          .expect(403);
        expect(JSON.stringify(res.body)).not.toContain('@');
        await setTeams(u, u.user.id, [team], league).expect(403);
        await removeRole(u, u.user.id, role, league).expect(403);
      }
    });

    it("replaces a member's teams, and tells the member which they are", async () => {
      const [a, b] = [await newTeam(org, owner, 'Link A'), await newTeam(org, owner, 'Link B')];
      const u = await member(org, 'TEAM_SCORER');
      const set = await setTeams(owner, u.user.id, [a, a]).expect(200);
      expect(set.body).toMatchObject({ userId: u.user.id, teamIds: [a] });
      await setTeams(owner, u.user.id, [b]).expect(200);
      expect(await linksOf(u.user.id)).toEqual([b]);

      const orgs = await http()
        .get('/v1/orgs')
        .set(...bearer(u.accessToken))
        .expect(200);
      expect(orgs.body).toMatchObject([{ id: org, roles: ['TEAM_SCORER'], teamIds: [b] }]);

      await setTeams(owner, u.user.id, []).expect(200);
      expect(await linksOf(u.user.id)).toEqual([]);
      expect((await audits('member.teams', u.user.id)).length).toBe(3);
    });

    it('a team of another organisation is refused', async () => {
      const u = await member(org, 'TEAM_SCORER');
      const own = await newTeam(org, owner, 'Own FC');
      for (const id of [foreignTeam, 'missing', "' OR 1=1 --"]) {
        const res = await setTeams(owner, u.user.id, [own, id]).expect(404);
        expect(res.body).toEqual({ message: 'teams.notFound' });
        const invited = await invite(owner, org, uniqueEmail(), 'TEAM_SCORER', 404, [id]);
        expect(invited.body).toEqual({ message: 'teams.notFound' });
      }
      expect(await linksOf(u.user.id)).toEqual([]);
    });

    it('an archived team stays linked but cannot be newly linked', async () => {
      const old = await newTeam(org, owner, 'Old FC');
      const linked = await member(org, 'TEAM_MANAGER');
      const late = await member(org, 'TEAM_MANAGER');
      await setTeams(owner, linked.user.id, [old]).expect(200);
      await http()
        .post(`/v1/orgs/${org}/teams/${old}/archive`)
        .set(...bearer(owner.accessToken))
        .expect(200);
      await setTeams(owner, linked.user.id, [old]).expect(200);
      expect(await linksOf(linked.user.id)).toEqual([old]);
      const res = await setTeams(owner, late.user.id, [old]).expect(400);
      expect(res.body).toEqual({ message: 'teams.archived' });
      const invited = await invite(owner, org, uniqueEmail(), 'TEAM_MANAGER', 400, [old]);
      expect(invited.body).toEqual({ message: 'teams.archived' });
    });

    it('links only members with a team role; anyone else is not found', async () => {
      const team = await newTeam(org, owner, 'Role FC');
      const fan = await member(org, 'FAN', 'SCORER');
      const res = await setTeams(owner, fan.user.id, [team]).expect(400);
      expect(res.body).toEqual({ message: 'members.noTeamRole' });
      const outsider = await registerUser(app);
      for (const id of [outsider.user.id, 'missing', "' OR 1=1 --"]) {
        const missing = await setTeams(owner, encodeURIComponent(id), [team]).expect(404);
        expect(missing.body).toEqual({ message: 'members.notFound' });
      }
      for (const bad of [undefined, null, 'x', [5], Array.from({ length: 65 }, () => team)]) {
        await setTeams(owner, fan.user.id, bad).expect(400);
      }
    });

    it('an invitation with teams links them on acceptance', async () => {
      const [a, b] = [await newTeam(org, owner, 'Inv A'), await newTeam(org, owner, 'Inv B')];
      const closing = await newTeam(org, owner, 'Inv closing');
      const email = uniqueEmail('teams');
      await invite(owner, org, email, 'TEAM_SCORER', 201, [a, b, b, closing]);
      const token = await inviteTokenFor(email, config.WEB_ORIGIN);
      const invitee = await registerUser(app, email);
      expect(await linksOf(invitee.user.id)).toEqual([]);
      // Archived while the invitation was on its way: not linked any more.
      await http()
        .post(`/v1/orgs/${org}/teams/${closing}/archive`)
        .set(...bearer(owner.accessToken))
        .expect(200);
      await accept(token, invitee).expect(200);
      expect(await linksOf(invitee.user.id)).toEqual([a, b].sort());
      const me = (await membersOf(owner)).find((m) => m.userId === invitee.user.id);
      expect(me).toMatchObject({ roles: ['TEAM_SCORER'], email });
      expect([...(me?.teamIds ?? [])].sort()).toEqual([a, b].sort());
      await accept(token, invitee).expect(410);

      // A second invitation adds to the links that are there.
      const c = await newTeam(org, owner, 'Inv C');
      await invite(owner, org, email, 'TEAM_SCORER', 201, [a, c]);
      await accept(await inviteTokenFor(email, config.WEB_ORIGIN), invitee).expect(200);
      expect(await linksOf(invitee.user.id)).toEqual([a, b, c].sort());
    });

    it('teams on an invitation for any other role are refused', async () => {
      const team = await newTeam(org, owner, 'Other role FC');
      for (const role of ['LEAGUE_ADMIN', 'SCORER', 'REFEREE', 'PLAYER', 'FAN'] as const) {
        const res = await invite(owner, org, uniqueEmail(), role, 400, [team]);
        expect(res.body).toEqual({ message: 'orgs.teamsNotForRole' });
      }
      await invite(owner, org, uniqueEmail(), 'FAN', 201, []);
      await invite(owner, org, uniqueEmail(), 'TEAM_MANAGER', 201);
    });

    it('removing the last team role also removes the links', async () => {
      const team = await newTeam(org, owner, 'Leaving FC');
      const u = await member(org, 'TEAM_MANAGER', 'TEAM_SCORER', 'FAN');
      await setTeams(owner, u.user.id, [team]).expect(200);
      await removeRole(owner, u.user.id, 'TEAM_MANAGER').expect(204);
      expect(await linksOf(u.user.id)).toEqual([team]);
      await removeRole(owner, u.user.id, 'TEAM_SCORER').expect(204);
      expect(await linksOf(u.user.id)).toEqual([]);
      expect((await membersOf(owner)).find((m) => m.userId === u.user.id)?.roles).toEqual(['FAN']);
      expect((await audits('member.removeRole', u.user.id)).map((a) => a.data)).toEqual(
        expect.arrayContaining([
          { role: 'TEAM_MANAGER', invitationsCancelled: 0 },
          { role: 'TEAM_SCORER', invitationsCancelled: 0 },
        ]),
      );

      // Gone already, never held, not a role, not a member.
      for (const role of ['TEAM_SCORER', 'SCORER', 'GOD']) {
        const res = await removeRole(owner, u.user.id, role).expect(404);
        expect(res.body).toEqual({ message: 'members.roleNotFound' });
      }
      const outsider = await registerUser(app);
      const res = await removeRole(owner, outsider.user.id, 'FAN').expect(404);
      expect(res.body).toEqual({ message: 'members.notFound' });
    });

    it('the last role takes the member out of the organisation', async () => {
      const u = await member(org, 'FAN');
      await removeRole(owner, u.user.id, 'FAN').expect(204);
      await http()
        .get(`/v1/orgs/${org}`)
        .set(...bearer(u.accessToken))
        .expect(404);
    });

    it('the last owner cannot lose the role', async () => {
      const league = (await createOrg(owner)).id;
      const res = await removeRole(owner, owner.user.id, 'OWNER', league).expect(409);
      expect(res.body).toEqual({ message: 'members.lastOwner' });
      // Two owners who remove each other at once: one of them stays.
      for (let round = 0; round < 5; round++) {
        const other = await member(league, 'OWNER');
        const [mine, theirs] = await Promise.all([
          removeRole(owner, other.user.id, 'OWNER', league),
          removeRole(other, owner.user.id, 'OWNER', league),
        ]);
        const owners = await db.membership.findMany({
          where: { organisationId: league, role: 'OWNER' },
        });
        expect(owners).toHaveLength(1);
        expect([mine.status, theirs.status]).toContain(204);
        await db.membership.deleteMany({ where: { organisationId: league } });
        await addMember(owner.user.id, league, 'OWNER');
      }
    });

    it('nobody removes a role above their own', async () => {
      const admin = await member(org, 'LEAGUE_ADMIN');
      const peer = await member(org, 'LEAGUE_ADMIN');
      const res = await removeRole(admin, owner.user.id, 'OWNER').expect(403);
      expect(res.body).toEqual({ message: 'members.roleAboveYours' });
      await removeRole(admin, peer.user.id, 'LEAGUE_ADMIN').expect(204);
      expect((await membersOf(owner)).find((m) => m.userId === owner.user.id)?.roles).toEqual([
        'OWNER',
      ]);
    });

    describe('invitations that were never used', () => {
      /** Invites and gives the token of this invitation, not of an earlier one. */
      async function sendInvite(
        email: string,
        role: Role,
        { teamIds, orgId = org, by = owner }: Partial<SendOptions> = {},
      ): Promise<string> {
        await clearMailpit();
        await invite(by, orgId, email, role, 201, teamIds);
        return inviteTokenFor(email, config.WEB_ORIGIN);
      }
      interface SendOptions {
        teamIds: string[];
        orgId: string;
        by: RegisteredUser;
      }

      const rolesOf = async (userId: string, organisationId = org): Promise<Role[]> =>
        (await db.membership.findMany({ where: { userId, organisationId } }))
          .map((m) => m.role)
          .sort();

      const refused = async (token: string, u: RegisteredUser) => {
        const res = await accept(token, u).expect(404);
        expect(res.body).toEqual({ message: 'invitations.notFound' });
      };

      it('a second invitation does not bring back a role that was removed', async () => {
        const team = await newTeam(org, owner, 'Twice FC');
        const u = await registerUser(app);
        const used = await sendInvite(u.user.email, 'TEAM_SCORER', { teamIds: [team] });
        const spare = await sendInvite(u.user.email, 'TEAM_SCORER', { teamIds: [team] });
        await accept(used, u).expect(200);
        await removeRole(owner, u.user.id, 'TEAM_SCORER').expect(204);

        await refused(spare, u);
        expect(await rolesOf(u.user.id)).toEqual([]);
        expect(await linksOf(u.user.id)).toEqual([]);
        // The one that was used is still on record.
        await accept(used, u).expect(410);
        const [entry] = await audits('member.removeRole', u.user.id);
        expect(entry?.data).toEqual({ role: 'TEAM_SCORER', invitationsCancelled: 1 });

        // Whoever is invited anew can come back.
        await accept(await sendInvite(u.user.email, 'FAN'), u).expect(200);
        expect(await rolesOf(u.user.id)).toEqual(['FAN']);
      });

      it('an admin who invited their own address stays out once removed', async () => {
        const admin = await member(org, 'LEAGUE_ADMIN');
        const same = await sendInvite(admin.user.email, 'LEAGUE_ADMIN', { by: admin });
        const other = await sendInvite(admin.user.email.toUpperCase(), 'SCORER', { by: admin });
        await removeRole(owner, admin.user.id, 'LEAGUE_ADMIN').expect(204);
        await refused(same, admin);
        await refused(other, admin);
        expect(await rolesOf(admin.user.id)).toEqual([]);
        const [entry] = await audits('member.removeRole', admin.user.id);
        expect(entry?.data).toEqual({ role: 'LEAGUE_ADMIN', invitationsCancelled: 2 });
      });

      it('an older invitation does not bring back a team that was unlinked', async () => {
        const kept = await newTeam(org, owner, 'Kept FC');
        const gone = await newTeam(org, owner, 'Gone FC');
        const u = await member(org, 'TEAM_SCORER');
        const older = await sendInvite(u.user.email, 'TEAM_MANAGER', { teamIds: [gone, kept] });
        await setTeams(owner, u.user.id, [gone, kept]).expect(200);
        await setTeams(owner, u.user.id, [kept]).expect(200);
        await setTeams(owner, u.user.id, []).expect(200);
        await setTeams(owner, u.user.id, [kept]).expect(200);

        await accept(older, u).expect(200);
        expect(await rolesOf(u.user.id)).toEqual(['TEAM_MANAGER', 'TEAM_SCORER']);
        expect(await linksOf(u.user.id)).toEqual([kept]);
        const changed = (await audits('member.teams', u.user.id)).map(
          (a) => (a.data as { invitationsChanged: number }).invitationsChanged,
        );
        expect(changed.sort()).toEqual([0, 0, 1, 1]);
      });

      it("leaves another person's invitation and another organisation's alone", async () => {
        const team = await newTeam(org, owner, 'Bystander FC');
        const league = (await createOrg(owner)).id;
        const elsewhere = await newTeam(league, owner, 'Elsewhere FC');
        const u = await member(org, 'TEAM_SCORER');
        const other = await registerUser(app);
        const others = await sendInvite(other.user.email, 'TEAM_SCORER', { teamIds: [team] });
        const foreign = await sendInvite(u.user.email, 'TEAM_SCORER', {
          teamIds: [elsewhere],
          orgId: league,
        });
        await setTeams(owner, u.user.id, []).expect(200);
        await removeRole(owner, u.user.id, 'TEAM_SCORER').expect(204);
        await accept(others, other).expect(200);
        expect(await linksOf(other.user.id)).toEqual([team]);
        await accept(foreign, u).expect(200);
        expect(await linksOf(u.user.id, league)).toEqual([elsewhere]);
      });

      it('accepting while a role is removed ends as one of the two orders', async () => {
        const team = await newTeam(org, owner, 'Race FC');
        for (let round = 0; round < 8; round++) {
          const u = await member(org, 'FAN');
          const token = await sendInvite(u.user.email, 'TEAM_SCORER', { teamIds: [team] });
          const [accepted, removed] = await Promise.all([
            accept(token, u),
            removeRole(owner, u.user.id, 'FAN'),
          ]);
          expect(removed.status).toBe(204);
          expect([200, 404]).toContain(accepted.status);
          const came = accepted.status === 200;
          expect(await rolesOf(u.user.id)).toEqual(came ? ['TEAM_SCORER'] : []);
          expect(await linksOf(u.user.id)).toEqual(came ? [team] : []);
        }
      });

      it('accepting waits for a change to the members, and goes by what it left', async () => {
        const team = await newTeam(org, owner, 'Waiting FC');
        /** Accepts while another transaction holds the members' lock and changes the invitation. */
        async function acceptDuring(change: 'delete' | 'unlink') {
          const u = await registerUser(app);
          const token = await sendInvite(u.user.email, 'TEAM_SCORER', { teamIds: [team] });
          const where = { organisationId: org, email: u.user.email };
          let answer: Promise<request.Response> | undefined;
          await db.$transaction(async (tx) => {
            await tx.organisation.update({ where: { id: org }, data: { updatedAt: new Date() } });
            answer = accept(token, u).then((res) => res);
            await new Promise((resolve) => setTimeout(resolve, 500));
            if (change === 'delete') await tx.invitation.deleteMany({ where });
            else await tx.invitation.updateMany({ where, data: { teamIds: [] } });
          });
          return { u, res: await answer! };
        }

        const deleted = await acceptDuring('delete');
        expect(deleted.res.status).toBe(404);
        expect(deleted.res.body).toEqual({ message: 'invitations.notFound' });
        expect(await rolesOf(deleted.u.user.id)).toEqual([]);

        const unlinked = await acceptDuring('unlink');
        expect(unlinked.res.status).toBe(200);
        expect(await rolesOf(unlinked.u.user.id)).toEqual(['TEAM_SCORER']);
        expect(await linksOf(unlinked.u.user.id)).toEqual([]);
      });
    });

    it('a team that is deleted takes its links with it', async () => {
      const team = await newTeam(org, owner, 'Deleted FC');
      const u = await member(org, 'TEAM_SCORER');
      await setTeams(owner, u.user.id, [team]).expect(200);
      await db.team.delete({ where: { id: team } });
      expect(await linksOf(u.user.id)).toEqual([]);
    });
  });

  describe('invitation email failure', () => {
    let brokenApp: INestApplication;

    beforeAll(async () => {
      // Nothing listens on port 1: every send fails.
      brokenApp = await createApp({ ...config, SMTP_URL: 'smtp://127.0.0.1:1' });
    });

    afterAll(async () => {
      await brokenApp.close();
    });

    it('returns 502 and leaves no invitation behind', async () => {
      const owner = await registerUser(brokenApp);
      const org = (
        await request(brokenApp.getHttpServer())
          .post('/v1/orgs')
          .set(...bearer(owner.accessToken))
          .send({ type: 'LEAGUE', name: 'X', slug: uniqueSlug(), countryCode: 'ZW' })
          .expect(201)
      ).body as OrgBody;
      const res = await request(brokenApp.getHttpServer())
        .post(`/v1/orgs/${org.id}/invitations`)
        .set(...bearer(owner.accessToken))
        .send({ email: uniqueEmail(), role: 'FAN' })
        .expect(502);
      expect(res.body).toEqual({ message: 'orgs.inviteEmailFailed' });
      expect(await db.invitation.count({ where: { organisationId: org.id } })).toBe(0);
      expect(
        await db.auditLog.count({ where: { organisationId: org.id, action: 'invitation.create' } }),
      ).toBe(0);
    });

    it('returns 502 too when the invitation was cancelled while it was being sent', async () => {
      const owner = await registerUser(app);
      const org = await createOrg(owner);
      const email = uniqueEmail();
      jest.spyOn(brokenApp.get(MailService), 'send').mockImplementationOnce(async () => {
        await db.invitation.deleteMany({ where: { organisationId: org.id, email } });
        throw new Error('no answer');
      });
      const res = await request(brokenApp.getHttpServer())
        .post(`/v1/orgs/${org.id}/invitations`)
        .set(...bearer(owner.accessToken))
        .send({ email, role: 'FAN' })
        .expect(502);
      expect(res.body).toEqual({ message: 'orgs.inviteEmailFailed' });
    });
  });
});
