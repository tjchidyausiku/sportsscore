import type { INestApplication } from '@nestjs/common';
import { PrismaClient } from '@ss/db';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { createApp } from '../src/app';
import { loadConfig } from '../src/config';
import { PASSWORD, registerUser, uniqueEmail } from './helpers';

describe('Auth', () => {
  let app: INestApplication;
  let db: PrismaClient;

  const http = () => request(app.getHttpServer());
  const register = (email = uniqueEmail()) => registerUser(app, email);

  beforeAll(async () => {
    app = await createApp(loadConfig());
    db = new PrismaClient({ datasourceUrl: process.env.DATABASE_URL });
  });

  afterAll(async () => {
    await db.$disconnect();
    await app.close();
  });

  describe('POST /v1/auth/register', () => {
    it('creates a user and returns tokens', async () => {
      const email = uniqueEmail();
      const res = await http()
        .post('/v1/auth/register')
        .send({ email, password: PASSWORD, displayName: 'Taka', locale: 'sn' })
        .expect(201);
      expect(res.body.user).toEqual({
        id: expect.any(String),
        email,
        displayName: 'Taka',
        locale: 'sn',
      });
      expect(typeof res.body.accessToken).toBe('string');
      expect(typeof res.body.refreshToken).toBe('string');
      expect(JSON.stringify(res.body)).not.toContain('passwordHash');
      expect(JSON.stringify(res.body)).not.toContain('tokenHash');
    });

    it('defaults locale to en', async () => {
      const { user } = await register();
      expect(user).toMatchObject({ locale: 'en' });
    });

    it('stores an argon2id hash, never the password', async () => {
      const { user } = await register();
      const row = await db.user.findUniqueOrThrow({ where: { id: user.id } });
      expect(row.passwordHash.startsWith('$argon2id$')).toBe(true);
      expect(row.passwordHash).not.toContain(PASSWORD);
    });

    it('rejects the same email after trim/lowercase with 409', async () => {
      const local = `taka${Date.now()}`;
      await register(`${local}@example.com`);
      await http()
        .post('/v1/auth/register')
        .send({
          email: ` ${local.replace('t', 'T')}@Example.com `,
          password: PASSWORD,
          displayName: 'T',
        })
        .expect(409);
    });

    it('normalises the stored email', async () => {
      const local = `mixed${Date.now()}`;
      const res = await http()
        .post('/v1/auth/register')
        .send({
          email: `  ${local.toUpperCase()}@Example.COM `,
          password: PASSWORD,
          displayName: 'M',
        })
        .expect(201);
      expect(res.body.user.email).toBe(`${local}@example.com`);
    });

    it('returns 409 for exactly one of two concurrent registrations', async () => {
      const email = uniqueEmail();
      const body = { email, password: PASSWORD, displayName: 'Race' };
      const results = await Promise.all([
        http().post('/v1/auth/register').send(body),
        http().post('/v1/auth/register').send(body),
      ]);
      expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    });

    it.each([
      ['short password', { email: 'a@example.com', password: 'short', displayName: 'X' }],
      ['long password', { email: 'a@example.com', password: 'x'.repeat(201), displayName: 'X' }],
      ['bad email', { email: 'not-an-email', password: PASSWORD, displayName: 'X' }],
      [
        // Some mail servers deliver this to b@evil.example.
        'a quoted email',
        { email: '"b@evil.example "@example.com', password: PASSWORD, displayName: 'X' },
      ],
      ['missing displayName', { email: 'a@example.com', password: PASSWORD }],
      [
        'bad locale',
        { email: 'a@example.com', password: PASSWORD, displayName: 'X', locale: 'fr' },
      ],
      [
        'unknown field',
        { email: 'a@example.com', password: PASSWORD, displayName: 'X', role: 'OWNER' },
      ],
    ])('rejects %s with 400', async (_label, body) => {
      await http().post('/v1/auth/register').send(body).expect(400);
    });
  });

  describe('POST /v1/auth/login', () => {
    it('logs in with a differently-cased, padded email', async () => {
      const local = `login${Date.now()}`;
      await register(`${local}@example.com`);
      const res = await http()
        .post('/v1/auth/login')
        .send({ email: `  ${local.toUpperCase()}@EXAMPLE.com `, password: PASSWORD })
        .expect(200);
      expect(res.body.user.email).toBe(`${local}@example.com`);
      expect(typeof res.body.accessToken).toBe('string');
      expect(typeof res.body.refreshToken).toBe('string');
      expect(JSON.stringify(res.body)).not.toContain('passwordHash');
    });

    it('still logs in someone who registered with a quoted email', async () => {
      const user = await register();
      const email = `"q ${Date.now()}"@example.com`;
      await db.user.update({ where: { id: user.user.id }, data: { email } });
      await http().post('/v1/auth/login').send({ email, password: PASSWORD }).expect(200);
    });

    it('returns the same 401 for wrong password and unknown email', async () => {
      const { user } = await register();
      const wrong = await http()
        .post('/v1/auth/login')
        .send({ email: user.email, password: 'wrong-password-123' })
        .expect(401);
      const unknown = await http()
        .post('/v1/auth/login')
        .send({ email: `nobody${Date.now()}@example.com`, password: PASSWORD })
        .expect(401);
      expect(wrong.body).toEqual({ message: 'auth.invalidCredentials' });
      expect(unknown.body).toEqual(wrong.body);
    });
  });

  describe('GET /v1/me', () => {
    it('returns 401 without a token', async () => {
      await http().get('/v1/me').expect(401);
    });

    it('returns 401 for a malformed token', async () => {
      await http().get('/v1/me').set('Authorization', 'Bearer not.a.jwt').expect(401);
    });

    it('returns 401 for a token signed with the wrong secret', async () => {
      const { user } = await register();
      const forged = jwt.sign({ sub: user.id }, 'x'.repeat(40), { expiresIn: '15m' });
      await http().get('/v1/me').set('Authorization', `Bearer ${forged}`).expect(401);
    });

    it('returns 401 for an expired token', async () => {
      const { user } = await register();
      const expired = jwt.sign(
        { sub: user.id, exp: Math.floor(Date.now() / 1000) - 60 },
        process.env.JWT_ACCESS_SECRET as string,
      );
      await http().get('/v1/me').set('Authorization', `Bearer ${expired}`).expect(401);
    });

    it('returns 401 for a deleted user', async () => {
      const { user, accessToken } = await register();
      await db.user.delete({ where: { id: user.id } });
      await http().get('/v1/me').set('Authorization', `Bearer ${accessToken}`).expect(401);
    });

    it('returns the current user with memberships', async () => {
      const { user, accessToken } = await register();
      const country = await db.country.findFirstOrThrow();
      const org = await db.organisation.create({
        data: {
          name: 'Me Test FC',
          slug: `me-test-${Date.now()}`,
          type: 'CLUB',
          countryCode: country.code,
        },
      });
      await db.membership.create({
        data: { userId: user.id, organisationId: org.id, role: 'CLUB_ADMIN' },
      });
      const res = await http()
        .get('/v1/me')
        .set('Authorization', `Bearer ${accessToken}`)
        .expect(200);
      expect(res.body).toEqual({
        id: user.id,
        email: user.email,
        displayName: 'Test User',
        locale: 'en',
        memberships: [{ organisationId: org.id, role: 'CLUB_ADMIN' }],
      });
      expect(JSON.stringify(res.body)).not.toContain('passwordHash');
    });

    it('issues an access token with payload {sub} expiring in 15 minutes', async () => {
      const { user, accessToken } = await register();
      const decoded = jwt.verify(accessToken, process.env.JWT_ACCESS_SECRET as string, {
        algorithms: ['HS256'],
      }) as jwt.JwtPayload;
      expect(decoded.sub).toBe(user.id);
      expect((decoded.exp as number) - (decoded.iat as number)).toBe(15 * 60);
    });
  });

  describe('POST /v1/auth/refresh', () => {
    it('rotates; reusing the old token revokes the family', async () => {
      const { refreshToken: first } = await register();
      const rotated = await http()
        .post('/v1/auth/refresh')
        .send({ refreshToken: first })
        .expect(200);
      const second = rotated.body.refreshToken as string;
      expect(typeof rotated.body.accessToken).toBe('string');
      expect(second).not.toBe(first);

      // Reuse of the rotated token → 401 and the whole family is revoked.
      await http().post('/v1/auth/refresh').send({ refreshToken: first }).expect(401);
      await http().post('/v1/auth/refresh').send({ refreshToken: second }).expect(401);
    });

    it('lets exactly one of two concurrent refreshes with the same token succeed', async () => {
      const { refreshToken } = await register();
      const results = await Promise.all([
        http().post('/v1/auth/refresh').send({ refreshToken }),
        http().post('/v1/auth/refresh').send({ refreshToken }),
      ]);
      expect(results.map((r) => r.status).sort()).toEqual([200, 401]);
    });

    it('rejects an unknown token', async () => {
      await http()
        .post('/v1/auth/refresh')
        .send({ refreshToken: 'definitely-not-a-real-token' })
        .expect(401);
    });

    it('rejects an expired token', async () => {
      const { user, refreshToken } = await register();
      await db.refreshToken.updateMany({
        where: { userId: user.id },
        data: { expiresAt: new Date(Date.now() - 1000) },
      });
      await http().post('/v1/auth/refresh').send({ refreshToken }).expect(401);
    });

    it('stores only a sha256 hash with a 30 day expiry', async () => {
      const { user, refreshToken } = await register();
      const rows = await db.refreshToken.findMany({ where: { userId: user.id } });
      expect(rows).toHaveLength(1);
      const [row] = rows as [(typeof rows)[number]];
      expect(row.tokenHash).not.toBe(refreshToken);
      expect(row.tokenHash).toMatch(/^[0-9a-f]{64}$/);
      const days = (row.expiresAt.getTime() - Date.now()) / 86_400_000;
      expect(days).toBeGreaterThan(29.9);
      expect(days).toBeLessThanOrEqual(30);
    });
  });

  describe('POST /v1/auth/logout', () => {
    it('revokes the token so refresh fails', async () => {
      const { refreshToken } = await register();
      await http().post('/v1/auth/logout').send({ refreshToken }).expect(204);
      await http().post('/v1/auth/refresh').send({ refreshToken }).expect(401);
    });

    it('revokes the whole family', async () => {
      const { refreshToken: first } = await register();
      const rotated = await http()
        .post('/v1/auth/refresh')
        .send({ refreshToken: first })
        .expect(200);
      await http().post('/v1/auth/logout').send({ refreshToken: first }).expect(204);
      await http()
        .post('/v1/auth/refresh')
        .send({ refreshToken: rotated.body.refreshToken })
        .expect(401);
    });

    it('returns 204 for an unknown token', async () => {
      await http().post('/v1/auth/logout').send({ refreshToken: 'unknown-token' }).expect(204);
    });
  });
});
