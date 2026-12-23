import { Logger, type INestApplication } from '@nestjs/common';
import { PrismaClient } from '@ss/db';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { Agent, request as httpRequest, type Server } from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import request from 'supertest';
import { createApp } from '../src/app';
import { loadConfig } from '../src/config';
import { MEDIA_STORE, type MediaStore } from '../src/media/media-store';
import { declaredSize, solid } from '../src/media/test-images';
import { PrismaService } from '../src/prisma.service';
import { bearer, registerUser, uniqueSlug, type RegisteredUser } from './helpers';

const MB = 1024 * 1024;
const LOGO_URL = /^\/media\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.webp$/;

describe('Logo and crest uploads', () => {
  let app: INestApplication;
  let db: PrismaClient;
  let store: MediaStore;
  let dir: string;
  let owner: RegisteredUser;
  let png: Buffer;

  const http = () => request(app.getHttpServer());

  async function newOrg(): Promise<string> {
    const res = await http()
      .post('/v1/orgs')
      .set(...bearer(owner.accessToken))
      .send({ type: 'LEAGUE', name: 'M', slug: uniqueSlug('media'), countryCode: 'ZW' })
      .expect(201);
    return (res.body as { id: string }).id;
  }

  async function newTeam(orgId: string): Promise<string> {
    const res = await http()
      .post(`/v1/orgs/${orgId}/teams`)
      .set(...bearer(owner.accessToken))
      .send({ name: uniqueSlug('crest'), sport: 'football', gender: 'MEN' })
      .expect(201);
    return (res.body as { id: string }).id;
  }

  const siteLogo = (orgId: string) => `/v1/orgs/${orgId}/site/logo`;
  const teamLogo = (orgId: string, teamId: string) => `/v1/orgs/${orgId}/teams/${teamId}/logo`;

  const put = (url: string, body: Buffer, type = 'image/png', token = owner.accessToken) =>
    http()
      .put(url)
      .set(...bearer(token))
      .set('Content-Type', type)
      .send(body);

  const remove = (url: string) =>
    http()
      .delete(url)
      .set(...bearer(owner.accessToken));

  /** Announces a body and never sends it: an answer means it was not waited for. */
  const statusBeforeBody = (path: string, token: string, size = MB): Promise<number | undefined> =>
    new Promise((resolve, reject) => {
      const { port } = app.getHttpServer().address() as AddressInfo;
      const call = httpRequest({
        port,
        path,
        method: 'PUT',
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'image/png',
          'content-length': size,
        },
        timeout: 3000,
      });
      call.on('response', (res) => {
        resolve(res.statusCode);
        call.destroy();
      });
      call.on('timeout', () => call.destroy(new Error('the server waited for the body')));
      call.on('error', reject);
      call.flushHeaders();
    });

  const upload = async (url: string): Promise<string> => {
    const res = await put(url, png).expect(200);
    const { logoUrl } = res.body as { logoUrl: string };
    expect(logoUrl).toMatch(LOGO_URL);
    return logoUrl;
  };

  const files = async (): Promise<string[]> => readdir(dir).catch(() => []);
  const fileOf = (logoUrl: string) => logoUrl.slice('/media/'.length);
  const orgLogo = async (id: string) =>
    (await db.organisation.findUniqueOrThrow({ where: { id } })).logoUrl;
  const audits = (orgId: string) =>
    db.auditLog.findMany({
      where: { organisationId: orgId, action: { contains: 'logo' } },
      orderBy: { createdAt: 'asc' },
    });

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'ss-media-e2e-'));
    app = await createApp(loadConfig({ ...process.env, MEDIA_DIR: dir }));
    // Listening, so statusBeforeBody can reach it.
    await app.listen(0);
    store = app.get<MediaStore>(MEDIA_STORE);
    db = new PrismaClient({ datasourceUrl: process.env.DATABASE_URL });
    owner = await registerUser(app);
    png = await solid(600, 300).png().toBuffer();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  afterAll(async () => {
    await db.$disconnect();
    await app.close();
    await rm(dir, { recursive: true, force: true });
  });

  it('uploads the organisation logo and serves it publicly, cached for a year', async () => {
    const orgId = await newOrg();
    const logoUrl = await upload(siteLogo(orgId));

    const site = await http()
      .get(`/v1/orgs/${orgId}/site`)
      .set(...bearer(owner.accessToken))
      .expect(200);
    expect(site.body).toMatchObject({ logoUrl });

    const res = await http().get(`/v1/public${logoUrl}`).expect(200);
    expect(res.headers['content-type']).toBe('image/webp');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['cache-control']).toBe('public, max-age=31536000, immutable');
    expect(await sharp(res.body as Buffer).metadata()).toMatchObject({
      format: 'webp',
      width: 512,
      height: 256,
    });
    expect((await audits(orgId)).map((a) => [a.action, a.entity, a.entityId])).toEqual([
      ['site.logoSet', 'Organisation', orgId],
    ]);
  });

  it.each(['image/jpeg', 'image/webp', 'IMAGE/PNG; charset=binary'])(
    'takes a body labelled %s',
    async (type) => {
      const orgId = await newOrg();
      // The decoded format decides, so the PNG bytes are fine under any allowed label.
      await put(siteLogo(orgId), png, type).expect(200);
    },
  );

  it('uploads a team crest, also for an archived team', async () => {
    const orgId = await newOrg();
    const teamId = await newTeam(orgId);
    const logoUrl = await upload(teamLogo(orgId, teamId));
    const team = await http()
      .get(`/v1/orgs/${orgId}/teams/${teamId}`)
      .set(...bearer(owner.accessToken))
      .expect(200);
    expect(team.body).toMatchObject({ logoUrl });
    await http()
      .post(`/v1/orgs/${orgId}/teams/${teamId}/archive`)
      .set(...bearer(owner.accessToken))
      .expect(200);
    await upload(teamLogo(orgId, teamId));
    expect((await audits(orgId)).map((a) => [a.action, a.entity, a.entityId])).toEqual([
      ['team.logoSet', 'Team', teamId],
      ['team.logoSet', 'Team', teamId],
    ]);
  });

  it('replacing a logo deletes the old file', async () => {
    const orgId = await newOrg();
    const first = await upload(siteLogo(orgId));
    const second = await upload(siteLogo(orgId));
    expect(second).not.toBe(first);
    expect(await files()).not.toContain(fileOf(first));
    expect(await files()).toContain(fileOf(second));
    await http().get(`/v1/public${first}`).expect(404);
  });

  it.each(['site', 'team'])('removing clears logoUrl (%s), once', async (kind) => {
    const orgId = await newOrg();
    const url = kind === 'site' ? siteLogo(orgId) : teamLogo(orgId, await newTeam(orgId));
    const logoUrl = await upload(url);
    await expect(remove(url).expect(200)).resolves.toMatchObject({ body: { logoUrl: null } });
    expect(await files()).not.toContain(fileOf(logoUrl));
    await expect(remove(url).expect(200)).resolves.toMatchObject({ body: { logoUrl: null } });
    expect((await audits(orgId)).map((a) => a.action)).toEqual([
      `${kind}.logoSet`,
      `${kind}.logoRemove`,
    ]);
  });

  it('refuses what is not a PNG, JPEG or WebP inside', async () => {
    const orgId = await newOrg();
    const before = await files();
    for (const body of [
      Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'),
      Buffer.from('just some text'),
      png.subarray(0, Math.floor(png.length / 2)),
      Buffer.alloc(0),
    ]) {
      const res = await put(siteLogo(orgId), body).expect(400);
      expect(res.body).toEqual({ message: 'media.invalidImage' });
    }
    expect(await files()).toEqual(before);
    expect(await orgLogo(orgId)).toBeNull();
  });

  it('refuses a decompression bomb', async () => {
    const orgId = await newOrg();
    const bomb = await declaredSize(30000, 30000);
    expect(bomb.length).toBeLessThan(1000);
    const res = await put(siteLogo(orgId), bomb).expect(400);
    expect(res.body).toEqual({ message: 'media.invalidImage' });
  });

  it('refuses more than 2 MB', async () => {
    const orgId = await newOrg();
    const res = await put(siteLogo(orgId), Buffer.alloc(2 * MB + 1)).expect(413);
    expect(res.body).toEqual({ message: 'media.tooLarge' });
    // Exactly 2 MB is read; it just is not an image.
    await put(siteLogo(orgId), Buffer.alloc(2 * MB)).expect(400);
  });

  describe('a body that is too large', () => {
    let url: string;
    // Connections of its own, kept open: others are hung up on once answered.
    let agent: Agent;
    beforeEach(async () => {
      url = siteLogo(await newOrg());
      agent = new Agent({ keepAlive: true });
    });
    afterEach(() => agent.destroy());

    /** Without `size` the body is sent in chunks and its size not announced. */
    const open = (size?: number) =>
      httpRequest({
        agent,
        port: (app.getHttpServer().address() as AddressInfo).port,
        path: url,
        method: 'PUT',
        headers: {
          authorization: `Bearer ${owner.accessToken}`,
          'content-type': 'image/png',
          ...(size !== undefined && { 'content-length': size }),
        },
      });

    it('is refused before it comes when its size is announced', async () => {
      await expect(statusBeforeBody(url, owner.accessToken, 2 * MB + 1)).resolves.toBe(413);
    });

    it.each(['announced', 'not announced'])(
      'gets the message up to 3 MB, its size %s',
      async (how) => {
        for (const size of [2 * MB + 1, 2.5 * MB, 3 * MB, 3 * MB, 3 * MB]) {
          const answer = await new Promise((resolve, reject) => {
            const call = open(how === 'announced' ? size : undefined);
            call.on('error', reject);
            call.on('response', (res) => {
              let body = '';
              res.on('data', (chunk: Buffer) => (body += chunk.toString()));
              res.on('error', reject);
              res.on('end', () => resolve([res.statusCode, JSON.parse(body)]));
            });
            call.end(Buffer.alloc(size));
          });
          expect(answer).toEqual([413, { message: 'media.tooLarge' }]);
        }
      },
    );

    // Whether the answer still reaches such a sender is up to the network, and so is how
    // much it can write before it notices: what counts is how much the API took.
    it.each([200 * MB, undefined])('is not taken without end, announced as %s', async (size) => {
      const connected = new Promise<Socket>((done) =>
        (app.getHttpServer() as Server).once('connection', done),
      );
      const call = open(size);
      call.on('error', () => undefined);
      call.on('response', (res) => res.on('error', () => undefined).resume());
      let gone = false;
      const closed = new Promise<void>((done) =>
        call.once('close', () => {
          gone = true;
          done();
        }),
      );
      for (let sent = 0; !gone && sent < 200; sent++) {
        const written = new Promise((done) => call.write(Buffer.alloc(MB), done));
        await Promise.race([written, closed]);
        // Failed writes call back at once: let the close event through between them.
        await new Promise((done) => setImmediate(done));
      }
      const socket = await connected;
      expect(socket.bytesRead).toBeLessThan(4 * MB);
      await closed;
      expect(socket.destroyed).toBe(true);
    });
  });

  it('refuses a missing or unsupported Content-Type with a key', async () => {
    const orgId = await newOrg();
    const calls = [
      put(siteLogo(orgId), png, 'image/gif'),
      put(siteLogo(orgId), png, 'application/octet-stream'),
      put(siteLogo(orgId), Buffer.from('{}'), 'application/json'),
      http()
        .put(siteLogo(orgId))
        .set(...bearer(owner.accessToken)),
    ];
    for (const call of calls) {
      const res = await call.expect(415);
      expect(res.body).toEqual({ message: 'media.unsupportedType' });
    }
  });

  it('checks who is asking before it reads the body', async () => {
    const orgId = await newOrg();
    const teamId = await newTeam(orgId);
    const manager = await registerUser(app);
    await db.membership.create({
      data: { userId: manager.user.id, organisationId: orgId, role: 'TEAM_MANAGER' },
    });
    const before = await files();
    for (const url of [siteLogo(orgId), teamLogo(orgId, teamId)]) {
      await put(url, png, 'image/png', manager.accessToken).expect(403);
      await expect(statusBeforeBody(url, 'not-a-token')).resolves.toBe(401);
      await expect(statusBeforeBody(url, manager.accessToken)).resolves.toBe(403);
      await http()
        .delete(url)
        .set(...bearer(manager.accessToken))
        .expect(403);
    }
    expect(await files()).toEqual(before);
  });

  it("does not touch another organisation's team or a missing one", async () => {
    const mine = await newOrg();
    const theirs = await newTeam(await newOrg());
    const before = await files();
    for (const id of [theirs, 'clnotarealteamid00000000', encodeURIComponent("' OR 1=1")]) {
      for (const call of [put(teamLogo(mine, id), png), remove(teamLogo(mine, id))]) {
        const res = await call.expect(404);
        expect(res.body).toEqual({ message: 'teams.notFound' });
      }
    }
    expect(await files()).toEqual(before);
  });

  it('a failed save leaves the old logo in place', async () => {
    const orgId = await newOrg();
    const logoUrl = await upload(siteLogo(orgId));
    const before = await files();
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);

    jest.spyOn(store, 'put').mockRejectedValueOnce(new Error('disk full'));
    await put(siteLogo(orgId), png).expect(500);
    expect(await orgLogo(orgId)).toBe(logoUrl);

    const prisma = app.get(PrismaService);
    const forOrg = prisma.forOrg.bind(prisma);
    jest.spyOn(prisma, 'forOrg').mockImplementation(
      (id: string) =>
        new Proxy(forOrg(id), {
          get: (target, property) =>
            property === '$transaction'
              ? () => Promise.reject(new Error('database down'))
              : (Reflect.get(target, property) as unknown),
        }),
    );
    await put(siteLogo(orgId), png).expect(500);
    expect(await orgLogo(orgId)).toBe(logoUrl);
    // The new file was stored, then taken away again.
    expect(await files()).toEqual(before);
  });

  it('keeps the new logo when the old file cannot be deleted, and logs it', async () => {
    const orgId = await newOrg();
    await upload(siteLogo(orgId));
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(store, 'delete').mockRejectedValueOnce(new Error('busy'));
    const second = await upload(siteLogo(orgId));
    expect(await orgLogo(orgId)).toBe(second);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it.each([
    'https://example.com/crest.png',
    '/media/../../.env',
    '/media/logo.webp',
    '/elsewhere/0b9f6c1e-1111-4222-8333-444455556666.webp',
  ])('never deletes a file for the older logoUrl %s', async (old) => {
    const orgId = await newOrg();
    await db.organisation.update({ where: { id: orgId }, data: { logoUrl: old } });
    const del = jest.spyOn(store, 'delete');
    await upload(siteLogo(orgId));
    await db.organisation.update({ where: { id: orgId }, data: { logoUrl: old } });
    await remove(siteLogo(orgId)).expect(200);
    expect(del).not.toHaveBeenCalled();
    expect(await orgLogo(orgId)).toBeNull();
  });

  it.each(['site', 'team'])(
    'simultaneous uploads (%s) leave one file, the one the row points at',
    async (kind) => {
      const orgId = await newOrg();
      const teamId = await newTeam(orgId);
      const url = kind === 'site' ? siteLogo(orgId) : teamLogo(orgId, teamId);
      const before = await files();
      const urls = await Promise.all(Array.from({ length: 6 }, () => upload(url)));
      const current =
        kind === 'site'
          ? await orgLogo(orgId)
          : (await db.team.findUniqueOrThrow({ where: { id: teamId } })).logoUrl;
      expect(urls).toContain(current);
      const added = (await files()).filter((f) => !before.includes(f));
      expect(added).toEqual([fileOf(current ?? '')]);
    },
  );

  it.each([
    'nope',
    'logo.webp',
    '0b9f6c1e-1111-4222-8333-444455556666.png',
    '0B9F6C1E-1111-4222-8333-444455556666.webp',
    '..%2f..%2f.env',
    '%00',
    // A well-formed key with no file.
    '0b9f6c1e-1111-4222-8333-444455556666.webp',
  ])('a key that is not a stored uuid.webp is 404: %s', async (key) => {
    const res = await http().get(`/v1/public/media/${key}`).expect(404);
    expect(res.body).toEqual({ message: 'media.notFound' });
    expect(res.headers['cache-control']).toBe('no-store');
  });
});
