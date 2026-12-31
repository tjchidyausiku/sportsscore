import type { INestApplication } from '@nestjs/common';
import { PrismaClient } from '@ss/db';
import jwt from 'jsonwebtoken';
import { randomBytes } from 'node:crypto';
import request from 'supertest';
import { createApp } from '../src/app';
import { hashRefreshToken } from '../src/auth/tokens.service';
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
    const refresh = (refreshToken: string) =>
      http().post('/v1/auth/refresh').send({ refreshToken });
    /** Rotates a token that must still be good, returning its replacement. */
    const rotate = async (token: string): Promise<string> =>
      (await refresh(token).expect(200)).body.refreshToken as string;
    const rowOf = (token: string) =>
      db.refreshToken.findUniqueOrThrow({ where: { tokenHash: hashRefreshToken(token) } });
    const liveInFamily = async (token: string): Promise<number> => {
      const { familyId } = await rowOf(token);
      return db.refreshToken.count({ where: { familyId, revokedAt: null } });
    };

    const MINUTE = 60_000;
    const HOUR = 60 * MINUTE;
    /** Makes the first rotation of `token` as long ago as this. */
    const rotatedAgo = (token: string, ms: number) =>
      db.refreshToken.update({
        where: { tokenHash: hashRefreshToken(token) },
        data: { revokedAt: new Date(Date.now() - ms) },
      });

    /**
     * Rotates `token`, or repeats its rotation, in a transaction left open while
     * `during` runs, so that a request can be made to arrive in the middle of it.
     */
    async function whileRotating<T>(token: string, during: () => Promise<T>) {
      const current = await rowOf(token);
      const raw = randomBytes(32).toString('base64url');
      let pending: Promise<T> | undefined;
      await db.$transaction(async (tx) => {
        await tx.refreshToken.update({
          where: { id: current.id },
          data: { revokedAt: current.revokedAt ?? new Date() },
        });
        if (current.replacedById) {
          await tx.refreshToken.update({
            where: { id: current.replacedById },
            data: { revokedAt: new Date() },
          });
        }
        const next = await tx.refreshToken.create({
          data: {
            userId: current.userId,
            familyId: current.familyId,
            tokenHash: hashRefreshToken(raw),
            expiresAt: current.expiresAt,
          },
        });
        await tx.refreshToken.update({
          where: { id: current.id },
          data: { replacedById: next.id },
        });
        pending = during();
        // Long enough for the request to reach the locked row and wait there.
        await new Promise((r) => setTimeout(r, 500));
      });
      return { raw, response: await (pending as Promise<T>) };
    }

    it('rotates the token', async () => {
      const { refreshToken: first } = await register();
      const res = await refresh(first).expect(200);
      expect(typeof res.body.accessToken).toBe('string');
      expect(res.body.refreshToken).not.toBe(first);
    });

    it('a refresh whose answer was lost can be repeated, and only the last answer counts', async () => {
      const { refreshToken: a } = await register();
      const replaced = [await rotate(a)];
      const { revokedAt } = await rowOf(a);
      for (let repeat = 0; repeat < 3; repeat += 1) replaced.push(await rotate(a));
      const last = replaced.pop() as string;

      const [rowA, rowLast] = await Promise.all([rowOf(a), rowOf(last)]);
      expect(rowA.revokedAt).toEqual(revokedAt);
      expect(rowA.replacedById).toBe(rowLast.id);
      expect(rowLast.revokedAt).toBeNull();
      expect(rowLast.familyId).toBe(rowA.familyId);
      for (const row of await Promise.all(replaced.map(rowOf))) {
        expect(row.revokedAt).not.toBeNull();
        expect(row.replacedById).toBeNull();
      }
      await rotate(last);
    });

    it.each([0, 1])('superseded replacement %i signs the family out', async (index) => {
      const { refreshToken: a } = await register();
      const superseded = [await rotate(a), await rotate(a)];
      const last = await rotate(a);
      await refresh(superseded[index] as string).expect(401);
      expect(await liveInFamily(a)).toBe(0);
      await refresh(last).expect(401);
      await refresh(a).expect(401);
    });

    it('after the replacement has been used, the old token signs the family out', async () => {
      const { refreshToken: a } = await register();
      await rotate(a);
      const c = await rotate(a);
      const d = await rotate(c);
      await refresh(a).expect(401);
      await refresh(d).expect(401);
      expect(await liveInFamily(a)).toBe(0);
    });

    it('works until 4 hours after the first rotation, which a repeat does not extend', async () => {
      const { refreshToken: a } = await register();
      await rotate(a);
      await rotatedAgo(a, 3 * HOUR);
      const { revokedAt } = await rowOf(a);
      await rotate(a);
      expect((await rowOf(a)).revokedAt).toEqual(revokedAt);
      await rotatedAgo(a, 3 * HOUR + 59 * MINUTE);
      const last = await rotate(a);
      await rotatedAgo(a, 4 * HOUR);
      await refresh(a).expect(401);
      expect(await liveInFamily(a)).toBe(0);
      await refresh(last).expect(401);
    });

    it('does not repeat a refresh with a token past its own expiry', async () => {
      const { refreshToken: a } = await register();
      await rotate(a);
      await db.refreshToken.update({
        where: { tokenHash: hashRefreshToken(a) },
        data: { expiresAt: new Date(Date.now() - 1000) },
      });
      await refresh(a).expect(401);
      expect(await liveInFamily(a)).toBe(0);
    });

    it('does not repeat a refresh whose replacement has expired', async () => {
      const { refreshToken: a } = await register();
      const b = await rotate(a);
      await db.refreshToken.update({
        where: { tokenHash: hashRefreshToken(b) },
        data: { expiresAt: new Date(Date.now() - 1000) },
      });
      await refresh(a).expect(401);
      expect(await liveInFamily(a)).toBe(0);
    });

    it.each(['the old token', 'its replacement'])(
      'signing out with %s ends the session at once',
      async (which) => {
        const { refreshToken: a } = await register();
        await rotate(a);
        const c = await rotate(a);
        const refreshToken = which === 'the old token' ? a : c;
        await http().post('/v1/auth/logout').send({ refreshToken }).expect(204);
        await refresh(a).expect(401);
        await refresh(c).expect(401);
        expect(await liveInFamily(a)).toBe(0);
      },
    );

    it('a refresh that loses the race to rotate follows the retry rule', async () => {
      const { refreshToken: a } = await register();
      const { raw: b, response } = await whileRotating(a, () => refresh(a).then((r) => r));
      expect(response.status).toBe(200);
      expect((await rowOf(b)).revokedAt).not.toBeNull();
      await rotate(response.body.refreshToken as string);
    });

    it('a repeat that waited for another one follows the retry rule', async () => {
      const { refreshToken: a } = await register();
      await rotate(a);
      const { raw: c, response } = await whileRotating(a, () => refresh(a).then((r) => r));
      expect(response.status).toBe(200);
      expect((await rowOf(c)).revokedAt).not.toBeNull();
      expect(await liveInFamily(a)).toBe(1);
      await rotate(response.body.refreshToken as string);
    });

    it.each([
      ['refreshes', false],
      ['repeats', true],
    ])('lets simultaneous %s through, leaving one token alive that works', async (_, rotated) => {
      for (let run = 0; run < 5; run += 1) {
        const { refreshToken: a } = await register();
        if (rotated) await rotate(a);
        const results = await Promise.all(Array.from({ length: 6 }, () => refresh(a)));
        expect(results.map((r) => r.status)).toEqual(Array(6).fill(200));
        const tokens = results.map((r) => r.body.refreshToken as string);
        const rows = await Promise.all(tokens.map(rowOf));
        const alive = tokens.filter((_token, i) => rows[i]?.revokedAt === null);
        expect(alive).toHaveLength(1);
        expect(await liveInFamily(a)).toBe(1);
        await rotate(alive[0] as string);
      }
    });

    it('lets only one of a repeat and a use of the replacement through', async () => {
      for (let run = 0; run < 10; run += 1) {
        const { refreshToken: a } = await register();
        const b = await rotate(a);
        const results = await Promise.all([refresh(a), refresh(b)]);
        expect(results.map((r) => r.status).sort()).toEqual([200, 401]);
        expect(await liveInFamily(a)).toBe(0);
      }
    });

    it('signing out ends the session whatever repeats are running', async () => {
      for (let run = 0; run < 10; run += 1) {
        const { refreshToken: a } = await register();
        const b = await rotate(a);
        const [signedOut, ...repeats] = await Promise.all([
          http().post('/v1/auth/logout').send({ refreshToken: b }),
          ...Array.from({ length: 4 }, () => refresh(a)),
        ]);
        expect(signedOut?.status).toBe(204);
        for (const { status } of repeats) expect([200, 401]).toContain(status);
        expect(await liveInFamily(a)).toBe(0);
        await refresh(a).expect(401);
      }
    });

    it('signing out during a repeat also revokes the new token', async () => {
      const { refreshToken: a } = await register();
      const b = await rotate(a);
      const { raw: c, response } = await whileRotating(a, () =>
        http()
          .post('/v1/auth/logout')
          .send({ refreshToken: b })
          .then((r) => r.status),
      );
      expect(response).toBe(204);
      expect((await rowOf(c)).revokedAt).not.toBeNull();
      await refresh(a).expect(401);
      expect(await liveInFamily(a)).toBe(0);
    });

    it('a repeat that arrives while signing out is refused', async () => {
      const { refreshToken: a } = await register();
      const b = await rotate(a);
      let pending: Promise<number> | undefined;
      await db.$transaction(async (tx) => {
        await tx.refreshToken.update({
          where: { tokenHash: hashRefreshToken(b) },
          data: { revokedAt: new Date() },
        });
        pending = refresh(a).then((r) => r.status);
        // Long enough for the request to reach the locked row and wait there.
        await new Promise((r) => setTimeout(r, 500));
      });
      expect(await pending).toBe(401);
      expect(await liveInFamily(a)).toBe(0);
    });

    it.each([
      ['reuse', (token: string) => refresh(token).then((r) => r.status), 401],
      [
        'signing out',
        (token: string) =>
          http()
            .post('/v1/auth/logout')
            .send({ refreshToken: token })
            .then((r) => r.status),
        204,
      ],
    ])('%s during a rotation also revokes the new token', async (_label, send, status) => {
      const { refreshToken: a } = await register();
      const b = await rotate(a);
      // `a` may not be repeated, so presenting it now is reuse.
      await db.refreshToken.update({
        where: { tokenHash: hashRefreshToken(a) },
        data: { replacedById: null },
      });
      const { raw: next, response } = await whileRotating(b, () => send(a));
      expect(response).toBe(status);
      expect((await rowOf(next)).revokedAt).not.toBeNull();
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
