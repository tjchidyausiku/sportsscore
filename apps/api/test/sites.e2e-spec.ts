import type { INestApplication } from '@nestjs/common';
import { PrismaClient } from '@ss/db';
import request from 'supertest';
import { createApp } from '../src/app';
import { loadConfig } from '../src/config';
import { bearer, registerUser, uniqueEmail, uniqueSlug, type RegisteredUser } from './helpers';

interface SiteBody {
  published: boolean;
  showPlayers: boolean;
  primaryColor: string | null;
  logoUrl: string | null;
  tagline: string | null;
  about: string | null;
  contactEmail: string | null;
  contactPhone: string | null;
  facebookUrl: string | null;
  instagramUrl: string | null;
  xUrl: string | null;
  youtubeUrl: string | null;
}

const DEFAULTS: SiteBody = {
  published: false,
  showPlayers: false,
  primaryColor: null,
  logoUrl: null,
  tagline: null,
  about: null,
  contactEmail: null,
  contactPhone: null,
  facebookUrl: null,
  instagramUrl: null,
  xUrl: null,
  youtubeUrl: null,
};

const LINK_FIELDS = ['facebookUrl', 'instagramUrl', 'xUrl', 'youtubeUrl'] as const;

describe('Site settings', () => {
  let app: INestApplication;
  let db: PrismaClient;
  let owner: RegisteredUser;
  let orgId: string;

  const http = () => request(app.getHttpServer());
  const site = (id = orgId) => `/v1/orgs/${id}/site`;
  const get = async (id = orgId): Promise<SiteBody> =>
    (
      await http()
        .get(site(id))
        .set(...bearer(owner.accessToken))
        .expect(200)
    ).body as SiteBody;
  const patch = (body: object, id = orgId) =>
    http()
      .patch(site(id))
      .set(...bearer(owner.accessToken))
      .send(body);
  const audits = (id = orgId) =>
    db.auditLog.findMany({
      where: { organisationId: id, action: { startsWith: 'site.' } },
      orderBy: { createdAt: 'asc' },
    });

  async function newOrg(): Promise<string> {
    const res = await http()
      .post('/v1/orgs')
      .set(...bearer(owner.accessToken))
      .send({ type: 'LEAGUE', name: 'Site Test', slug: uniqueSlug('site'), countryCode: 'ZW' })
      .expect(201);
    return (res.body as { id: string }).id;
  }

  beforeAll(async () => {
    app = await createApp(loadConfig());
    db = new PrismaClient({ datasourceUrl: process.env.DATABASE_URL });
    owner = await registerUser(app);
  });

  beforeEach(async () => {
    orgId = await newOrg();
  });

  afterAll(async () => {
    await db.$disconnect();
    await app.close();
  });

  it('defaults before anything is saved', async () => {
    expect(await get()).toEqual(DEFAULTS);
    expect(await db.siteSettings.count({ where: { organisationId: orgId } })).toBe(0);
  });

  it('saves every field, and null or blank clears text', async () => {
    const input = {
      showPlayers: true,
      primaryColor: '#0b3d91',
      tagline: 'Football in Harare',
      about: 'First line\nSecond line',
      contactEmail: 'info@example.com',
      contactPhone: '+263 77 000 0000',
      facebookUrl: 'https://facebook.com/league',
      instagramUrl: 'https://instagram.com/league',
      xUrl: 'https://x.com/league',
      youtubeUrl: 'https://youtube.com/@league',
    };
    const res = await patch(input).expect(200);
    expect(res.body).toEqual({ ...DEFAULTS, ...input });
    expect(await get()).toEqual({ ...DEFAULTS, ...input });

    await patch({
      primaryColor: null,
      tagline: '   ',
      about: ' \r\n ',
      contactEmail: null,
      contactPhone: '',
      facebookUrl: '',
      instagramUrl: null,
      xUrl: null,
      youtubeUrl: null,
    }).expect(200);
    expect(await get()).toEqual({ ...DEFAULTS, showPlayers: true });
  });

  it('stores colours lower case on the organisation', async () => {
    const res = await patch({ primaryColor: ' #AbCdEf ' }).expect(200);
    expect((res.body as SiteBody).primaryColor).toBe('#abcdef');
    const org = await db.organisation.findUniqueOrThrow({ where: { id: orgId } });
    expect(org.primaryColor).toBe('#abcdef');
  });

  it('shows the organisation logo but does not let PATCH set it', async () => {
    await patch({ logoUrl: 'https://example.com/a.png' }).expect(400);
    await db.organisation.update({ where: { id: orgId }, data: { logoUrl: '/media/logo.png' } });
    expect((await get()).logoUrl).toBe('/media/logo.png');
  });

  it('normalises line breaks in about and keeps the length limits', async () => {
    const res = await patch({ about: 'a\r\nb\r\n\r\nc' }).expect(200);
    expect((res.body as SiteBody).about).toBe('a\nb\n\nc');
    await patch({ about: 'x'.repeat(4000) }).expect(200);
    await patch({ about: 'x'.repeat(4001) }).expect(400);
    await patch({ tagline: 'x'.repeat(160) }).expect(200);
    await patch({ tagline: 'x'.repeat(161) }).expect(400);
    await patch({ contactPhone: '1'.repeat(40) }).expect(200);
    await patch({ contactPhone: '1'.repeat(41) }).expect(400);
    const link = (length: number) => `https://x.com/${'a'.repeat(length - 14)}`;
    await patch({ xUrl: link(300) }).expect(200);
    await patch({ xUrl: link(301) }).expect(400);
  });

  it.each([
    ['tab in about', { about: 'a\tb' }],
    ['lone carriage return in about', { about: 'a\rb' }],
    ['NUL in about', { about: 'a\u0000b' }],
    ['line break in tagline', { tagline: 'a\nb' }],
    ['line break in phone', { contactPhone: '1\n2' }],
    ['null published', { published: null }],
    ['null showPlayers', { showPlayers: null }],
    ['text as a boolean', { published: 'true' }],
  ])('rejects %s', async (_label, body) => {
    await patch(body).expect(400);
    expect(await get()).toEqual(DEFAULTS);
  });

  it('rejects a colour, link or email that is not safe', async () => {
    for (const primaryColor of ['red', '#fff', '#12345g', '#123456;x']) {
      await patch({ primaryColor }).expect(400);
    }
    const links = [
      'http://x.com',
      'javascript:alert(1)',
      'https://user:secret@x.com',
      'https://user@x.com',
      'https:x.com',
      'https://',
      'https://x.com/a b',
      'https://x.com/\nb',
      '//x.com',
    ];
    for (const field of LINK_FIELDS) {
      for (const url of links) await patch({ [field]: url }).expect(400);
    }
    for (const contactEmail of [
      'not-an-email',
      '"a\r\nBcc: e@evil.com"@example.com',
      '"john smith"@example.com',
      '"<script>"@example.com',
    ]) {
      await patch({ contactEmail }).expect(400);
    }
    expect(await get()).toEqual(DEFAULTS);
    expect(await audits()).toEqual([]);
  });

  it('accepts an ordinary contact address', async () => {
    const res = await patch({ contactEmail: 'info+league@example.co.zw' }).expect(200);
    expect((res.body as SiteBody).contactEmail).toBe('info+league@example.co.zw');
  });

  it('publishing and unpublishing are audited', async () => {
    const publishedAt = async () =>
      (await db.siteSettings.findUniqueOrThrow({ where: { organisationId: orgId } })).publishedAt;

    expect(((await patch({ published: true }).expect(200)).body as SiteBody).published).toBe(true);
    const first = await publishedAt();
    expect(first).not.toBeNull();
    await patch({ published: true }).expect(200);
    expect(await publishedAt()).toEqual(first);
    expect((await audits()).map((a) => a.action)).toEqual(['site.publish']);

    expect(((await patch({ published: false }).expect(200)).body as SiteBody).published).toBe(
      false,
    );
    expect(await publishedAt()).toBeNull();
    await patch({ published: false }).expect(200);
    const rows = await audits();
    expect(rows.map((a) => a.action)).toEqual(['site.publish', 'site.unpublish']);
    expect(rows[0]).toMatchObject({ entity: 'SiteSettings', actorUserId: owner.user.id });
  });

  it('audits other changes by field name only', async () => {
    await patch({ tagline: 'Secret words', primaryColor: '#000000', published: true }).expect(200);
    const rows = await audits();
    expect(rows.map((a) => a.action).sort()).toEqual(['site.publish', 'site.update']);
    const update = rows.find((a) => a.action === 'site.update');
    expect(update?.data).toEqual({ fields: ['primaryColor', 'tagline'] });
  });

  it('an empty PATCH changes nothing and writes no audit row', async () => {
    expect((await patch({}).expect(200)).body).toEqual(DEFAULTS);
    expect(await db.siteSettings.count({ where: { organisationId: orgId } })).toBe(0);
    expect(await audits()).toEqual([]);
  });

  it('survives first saves that arrive together', async () => {
    for (let round = 0; round < 3; round++) {
      const id = await newOrg();
      const results = await Promise.all(
        Array.from({ length: 6 }, () => patch({ published: true, tagline: 'Race' }, id)),
      );
      expect(results.map((r) => r.status)).toEqual([200, 200, 200, 200, 200, 200]);
      expect(await db.siteSettings.count({ where: { organisationId: id } })).toBe(1);
      expect((await audits(id)).filter((a) => a.action === 'site.publish')).toHaveLength(1);
    }
  });

  it('a scorer can read but not change', async () => {
    const scorer = await registerUser(app, uniqueEmail('scorer'));
    await db.membership.create({
      data: { userId: scorer.user.id, organisationId: orgId, role: 'SCORER' },
    });
    await http()
      .get(site())
      .set(...bearer(scorer.accessToken))
      .expect(200);
    const res = await http()
      .patch(site())
      .set(...bearer(scorer.accessToken))
      .send({ published: true })
      .expect(403);
    expect(res.body).toMatchObject({ message: 'orgs.forbidden' });
    expect(await get()).toEqual(DEFAULTS);
  });

  it('hiding a player round-trips', async () => {
    const players = `/v1/orgs/${orgId}/players`;
    const auth = bearer(owner.accessToken);
    const created = await http()
      .post(players)
      .set(...auth)
      .send({ firstName: 'Hide', lastName: 'Me', gender: 'FEMALE' })
      .expect(201);
    const { id } = created.body as { id: string };
    expect(created.body).toMatchObject({ hiddenFromPublic: false });
    for (const hiddenFromPublic of [true, false]) {
      await http()
        .patch(`${players}/${id}`)
        .set(...auth)
        .send({ hiddenFromPublic })
        .expect(200);
      const read = await http()
        .get(`${players}/${id}`)
        .set(...auth)
        .expect(200);
      expect(read.body).toMatchObject({ hiddenFromPublic });
    }
    await http()
      .patch(`${players}/${id}`)
      .set(...auth)
      .send({ hiddenFromPublic: null })
      .expect(400);
    const audit = await db.auditLog.findFirstOrThrow({
      where: { entityId: id, action: 'player.update' },
    });
    expect(audit.data).toEqual({ fields: ['hiddenFromPublic'] });
  });

  it('a team has no logo until one is uploaded', async () => {
    const res = await http()
      .post(`/v1/orgs/${orgId}/teams`)
      .set(...bearer(owner.accessToken))
      .send({ name: 'Logo FC', sport: 'football', gender: 'MEN' })
      .expect(201);
    expect(res.body).toMatchObject({ logoUrl: null });
  });

  it('a new organisation cannot take a reserved web address', async () => {
    const res = await http()
      .post('/v1/orgs')
      .set(...bearer(owner.accessToken))
      .send({ type: 'LEAGUE', name: 'Blog', slug: 'blog', countryCode: 'ZW' })
      .expect(400);
    expect(res.body).toMatchObject({ message: 'orgs.slugReserved' });
  });
});
