import type { INestApplication } from '@nestjs/common';
import { PrismaClient, type Role } from '@ss/db';
import request from 'supertest';
import { createApp } from '../src/app';
import { loadConfig } from '../src/config';
import { bearer, registerUser, uniqueEmail, uniqueSlug, type RegisteredUser } from './helpers';

/**
 * Review Focus #2: a member of org A asking for /orgs/{B}/... gets 404, the
 * same answer as for an org that doesn't exist, so B's existence never leaks.
 */
describe('Tenancy (OrgAccessGuard)', () => {
  let app: INestApplication;
  let db: PrismaClient;
  let ownerA: RegisteredUser;
  let ownerB: RegisteredUser;
  let orgA: string;
  let orgB: string;

  const http = () => request(app.getHttpServer());

  async function newOrg(owner: RegisteredUser): Promise<string> {
    const res = await http()
      .post('/v1/orgs')
      .set(...bearer(owner.accessToken))
      .send({ type: 'LEAGUE', name: 'T', slug: uniqueSlug('ten'), countryCode: 'ZW' })
      .expect(201);
    return (res.body as { id: string }).id;
  }

  /** Every org-scoped route; add new ones here as later phases add them. */
  const routes: [string, (orgId: string, token: string) => request.Test][] = [
    [
      'GET /v1/orgs/:orgId',
      (orgId, token) =>
        http()
          .get(`/v1/orgs/${orgId}`)
          .set(...bearer(token)),
    ],
    [
      'POST /v1/orgs/:orgId/invitations',
      (orgId, token) =>
        http()
          .post(`/v1/orgs/${orgId}/invitations`)
          .set(...bearer(token))
          .send({ email: uniqueEmail('ten'), role: 'FAN' }),
    ],
  ];

  beforeAll(async () => {
    app = await createApp(loadConfig());
    db = new PrismaClient({ datasourceUrl: process.env.DATABASE_URL });
    ownerA = await registerUser(app);
    ownerB = await registerUser(app);
    orgA = await newOrg(ownerA);
    orgB = await newOrg(ownerB);
  });

  afterAll(async () => {
    await db.$disconnect();
    await app.close();
  });

  describe.each(routes)('%s', (_name, call) => {
    it("returns 404 orgs.notFound for another tenant's org", async () => {
      const res = await call(orgB, ownerA.accessToken).expect(404);
      expect(res.body).toEqual({ message: 'orgs.notFound' });
    });

    it('returns the identical 404 for a nonexistent org id', async () => {
      const foreign = await call(orgB, ownerA.accessToken).expect(404);
      for (const id of ['clnotarealorgid000000000', 'x', encodeURIComponent("' OR 1=1 --")]) {
        const missing = await call(id, ownerA.accessToken).expect(404);
        expect(missing.body).toEqual(foreign.body);
      }
    });

    it('requires authentication (401, before any tenancy check)', async () => {
      const res = await call(orgA, 'not-a-token');
      expect(res.status).toBe(401);
    });

    it('lets the owner through', async () => {
      const res = await call(orgA, ownerA.accessToken);
      expect([200, 201]).toContain(res.status);
    });
  });

  it('gives a non-member 404 (not 403) even on a role-restricted route', async () => {
    const outsider = await registerUser(app);
    await http()
      .post(`/v1/orgs/${orgA}/invitations`)
      .set(...bearer(outsider.accessToken))
      .send({ email: uniqueEmail(), role: 'FAN' })
      .expect(404);
  });

  it.each<Role>(['TEAM_MANAGER', 'SCORER', 'REFEREE', 'PLAYER', 'FAN'])(
    'lets a %s member read the org but not invite (403)',
    async (role) => {
      const member = await registerUser(app);
      await db.membership.create({ data: { userId: member.user.id, organisationId: orgA, role } });
      await http()
        .get(`/v1/orgs/${orgA}`)
        .set(...bearer(member.accessToken))
        .expect(200);
      await http()
        .post(`/v1/orgs/${orgA}/invitations`)
        .set(...bearer(member.accessToken))
        .send({ email: uniqueEmail(), role: 'FAN' })
        .expect(403);
    },
  );

  it('loses access once the membership is removed', async () => {
    const member = await registerUser(app);
    const m = await db.membership.create({
      data: { userId: member.user.id, organisationId: orgA, role: 'FAN' },
    });
    await http()
      .get(`/v1/orgs/${orgA}`)
      .set(...bearer(member.accessToken))
      .expect(200);
    await db.membership.delete({ where: { id: m.id } });
    await http()
      .get(`/v1/orgs/${orgA}`)
      .set(...bearer(member.accessToken))
      .expect(404);
  });

  it("does not list another tenant's org", async () => {
    const res = await http()
      .get('/v1/orgs')
      .set(...bearer(ownerA.accessToken))
      .expect(200);
    const ids = (res.body as { id: string }[]).map((o) => o.id);
    expect(ids).toContain(orgA);
    expect(ids).not.toContain(orgB);
  });

  it('pins invitations created through the guard to the guarded org', async () => {
    const res = await http()
      .post(`/v1/orgs/${orgA}/invitations`)
      .set(...bearer(ownerA.accessToken))
      .send({ email: uniqueEmail('pin'), role: 'FAN' })
      .expect(201);
    const row = await db.invitation.findUniqueOrThrow({ where: { id: res.body.id } });
    expect(row.organisationId).toBe(orgA);
  });
});
