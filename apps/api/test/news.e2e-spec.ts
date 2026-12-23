import type { INestApplication } from '@nestjs/common';
import { PrismaClient } from '@ss/db';
import request from 'supertest';
import { createApp } from '../src/app';
import { loadConfig } from '../src/config';
import { bearer, registerUser, uniqueSlug, type RegisteredUser } from './helpers';

interface Post {
  id: string;
  slug: string;
  title: string;
  body: string;
  publishedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

interface PublicList {
  items: { slug: string; title: string; excerpt: string; publishedAt: string }[];
  nextCursor: string | null;
}

describe('News', () => {
  let app: INestApplication;
  let db: PrismaClient;
  let owner: RegisteredUser;
  let orgId: string;
  let slug: string;

  const http = () => request(app.getHttpServer());
  const news = (id = orgId) => `/v1/orgs/${id}/news`;
  const create = (body: object, token = owner.accessToken) =>
    http()
      .post(news())
      .set(...bearer(token))
      .send(body);
  const created = async (title = 'Derby day', body = 'Kick-off at three.'): Promise<Post> =>
    (await create({ title, body }).expect(201)).body as Post;
  const patch = (id: string, body: object, token = owner.accessToken) =>
    http()
      .patch(`${news()}/${id}`)
      .set(...bearer(token))
      .send(body);
  const patched = async (id: string, body: object): Promise<Post> =>
    (await patch(id, body).expect(200)).body as Post;
  const read = (path: string, token = owner.accessToken) =>
    http()
      .get(path)
      .set(...bearer(token));
  const publicNews = (query = '') => http().get(`/v1/public/sites/${slug}/news${query}`);
  const publicList = async (query = ''): Promise<PublicList> =>
    (await publicNews(query).expect(200)).body as PublicList;
  const audits = () =>
    db.auditLog.findMany({
      where: { organisationId: orgId, action: { startsWith: 'news.' } },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
  const actions = async () => (await audits()).map((a) => a.action);

  async function newOrg(orgSlug: string): Promise<string> {
    const res = await http()
      .post('/v1/orgs')
      .set(...bearer(owner.accessToken))
      .send({ type: 'LEAGUE', name: 'News Test', slug: orgSlug, countryCode: 'ZW' })
      .expect(201);
    const id = (res.body as { id: string }).id;
    await http()
      .patch(`/v1/orgs/${id}/site`)
      .set(...bearer(owner.accessToken))
      .send({ published: true })
      .expect(200);
    return id;
  }

  async function member(role: 'SCORER' | 'CLUB_ADMIN'): Promise<RegisteredUser> {
    const user = await registerUser(app);
    await db.membership.create({ data: { userId: user.user.id, organisationId: orgId, role } });
    return user;
  }

  beforeAll(async () => {
    app = await createApp(loadConfig());
    db = new PrismaClient({ datasourceUrl: process.env.DATABASE_URL });
    owner = await registerUser(app);
  });

  beforeEach(async () => {
    slug = uniqueSlug('news');
    orgId = await newOrg(slug);
  });

  afterAll(async () => {
    await db.$disconnect();
    await app.close();
  });

  describe('admin', () => {
    it('creates a draft and reads it back, newest first', async () => {
      const first = await created('  Derby day  ', '  Line one\r\nLine\ttwo  ');
      expect(first).toEqual({
        id: expect.any(String),
        slug: 'derby-day',
        title: 'Derby day',
        body: 'Line one\nLine\ttwo',
        publishedAt: null,
        createdAt: expect.any(String),
        updatedAt: expect.any(String),
      });
      const second = await created('Second');
      expect((await read(`${news()}/${first.id}`).expect(200)).body).toEqual(first);
      expect((await read(news()).expect(200)).body).toEqual([second, first]);
      expect(await actions()).toEqual(['news.create', 'news.create']);
    });

    it('lists at most the 100 newest', async () => {
      const at = Date.now();
      await db.newsPost.createMany({
        data: Array.from({ length: 101 }, (_, i) => ({
          organisationId: orgId,
          slug: `p${i}`,
          title: `p${i}`,
          body: 'b',
          createdAt: new Date(at + i),
        })),
      });
      const list = (await read(news()).expect(200)).body as Post[];
      expect(list).toHaveLength(100);
      expect(list[0]?.slug).toBe('p100');
      expect(list[99]?.slug).toBe('p1');
    });

    it('publishing twice keeps the first date', async () => {
      const post = await created();
      const first = await patched(post.id, { published: true });
      expect(first.publishedAt).not.toBeNull();
      const again = await patched(post.id, { published: true });
      expect(again.publishedAt).toBe(first.publishedAt);
      expect(await actions()).toEqual(['news.create', 'news.publish']);
    });

    it('publishing again after unpublishing sets the new time', async () => {
      const post = await created();
      const first = await patched(post.id, { published: true });
      expect((await patched(post.id, { published: false })).publishedAt).toBeNull();
      expect((await patched(post.id, { published: false })).publishedAt).toBeNull();
      await new Promise((r) => setTimeout(r, 5));
      const second = await patched(post.id, { published: true });
      expect(Date.parse(second.publishedAt ?? '')).toBeGreaterThan(
        Date.parse(first.publishedAt ?? ''),
      );
      expect(await actions()).toEqual([
        'news.create',
        'news.publish',
        'news.unpublish',
        'news.publish',
      ]);
    });

    it('audits one publish for simultaneous requests', async () => {
      const post = await created();
      await Promise.all(
        Array.from({ length: 5 }, () => patch(post.id, { published: true }).expect(200)),
      );
      expect(await actions()).toEqual(['news.create', 'news.publish']);
    });

    it('changes text and publishes at once, keeping the slug', async () => {
      const post = await created();
      const after = await patched(post.id, {
        title: 'New title',
        body: 'New body',
        published: true,
      });
      expect(after).toMatchObject({ slug: 'derby-day', title: 'New title', body: 'New body' });
      expect(after.publishedAt).not.toBeNull();
      const rows = await audits();
      expect(rows.map((r) => r.action).sort()).toEqual([
        'news.create',
        'news.publish',
        'news.update',
      ]);
      expect(rows.find((r) => r.action === 'news.update')?.data).toEqual({
        fields: ['body', 'title'],
      });
      expect(JSON.stringify(rows.map((r) => r.data))).not.toMatch(/New title|New body|Derby/);
    });

    it('changes nothing for an empty PATCH', async () => {
      const post = await created();
      expect(await patched(post.id, {})).toEqual(post);
      expect(await actions()).toEqual(['news.create']);
    });

    it('deletes a post once', async () => {
      const post = await created();
      const remove = () =>
        http()
          .delete(`${news()}/${post.id}`)
          .set(...bearer(owner.accessToken));
      await remove().expect(204);
      expect((await remove().expect(404)).body).toEqual({ message: 'news.notFound' });
      await read(`${news()}/${post.id}`).expect(404);
      await patch(post.id, { published: true }).expect(404);
      await patch(post.id, {}).expect(404);
      expect(await actions()).toEqual(['news.create', 'news.delete']);
    });

    it("never reaches another organisation's post", async () => {
      const post = await created();
      const other = await newOrg(uniqueSlug('news-other'));
      const path = `${news(other)}/${post.id}`;
      for (const call of [
        http().get(path),
        http().patch(path).send({ title: 'Taken', published: true }),
        http().delete(path),
      ]) {
        const res = await call.set(...bearer(owner.accessToken)).expect(404);
        expect(res.body).toEqual({ message: 'news.notFound' });
      }
      expect((await read(`${news()}/${post.id}`).expect(200)).body).toEqual(post);
    });

    it('a scorer can read but not write', async () => {
      const post = await created();
      const { accessToken } = await member('SCORER');
      expect((await read(news(), accessToken).expect(200)).body).toEqual([post]);
      await read(`${news()}/${post.id}`, accessToken).expect(200);
      await create({ title: 'No', body: 'No' }, accessToken).expect(403);
      await patch(post.id, { published: true }, accessToken).expect(403);
      await http()
        .delete(`${news()}/${post.id}`)
        .set(...bearer(accessToken))
        .expect(403);
      expect(await actions()).toEqual(['news.create']);
    });

    it('a club admin can write', async () => {
      const { accessToken } = await member('CLUB_ADMIN');
      await create({ title: 'Yes', body: 'Yes' }, accessToken).expect(201);
    });

    it.each([
      ['no title', { body: 'b' }],
      ['no body', { title: 't' }],
      ['a blank title', { title: '  ', body: 'b' }],
      ['a blank body', { title: 't', body: ' \n\t ' }],
      ['a title of two lines', { title: 'a\nb', body: 'b' }],
      ['a title with a line separator', { title: 'a\u2028b', body: 'b' }],
      ['a title with a tab', { title: 'a\tb', body: 'b' }],
      ['a body with a NUL', { title: 't', body: 'a\u0000b' }],
      ['a body with a lone return', { title: 't', body: 'a\rb' }],
      ['a body with half an emoji', { title: 't', body: 'a\ud800b' }],
      ['a long title', { title: 'a'.repeat(161), body: 'b' }],
      ['a title padded with invisible selectors', { title: `a${'\ufe0f'.repeat(160)}`, body: 'b' }],
      ['a long body', { title: 't', body: 'a'.repeat(20001) }],
      ['a number for a title', { title: 1, body: 'b' }],
      ['an unknown field', { title: 't', body: 'b', slug: 'mine' }],
      ['published on creation', { title: 't', body: 'b', published: true }],
    ])('refuses %s', async (_name, body) => {
      await create(body).expect(400);
      expect(await db.newsPost.count({ where: { organisationId: orgId } })).toBe(0);
    });

    it.each([
      { title: null },
      { title: ' ' },
      { body: null },
      { body: '' },
      { published: null },
      { published: 'yes' },
      { slug: 'mine' },
    ])('refuses the change %j', async (body) => {
      const post = await created();
      await patch(post.id, body).expect(400);
      expect((await read(`${news()}/${post.id}`).expect(200)).body).toEqual(post);
    });

    it('takes a title of 160 and a body of 20000 characters, counted after trimming', async () => {
      for (const char of ['🏆', '漢', 'é']) {
        const post = await created(` ${char.repeat(160)} `, ` ${char.repeat(20000)} `);
        expect(post.title).toBe(char.repeat(160));
        expect(post.body).toBe(char.repeat(20000));
      }
    });
  });

  describe('slugs', () => {
    it('two posts with one title get different slugs', async () => {
      expect((await created()).slug).toBe('derby-day');
      expect((await created()).slug).toBe('derby-day-2');
      expect((await created()).slug).toBe('derby-day-3');
    });

    it('also when created at once', async () => {
      const posts = await Promise.all(Array.from({ length: 20 }, () => created()));
      expect(new Set(posts.map((p) => p.slug)).size).toBe(20);
      expect(await actions()).toHaveLength(20);
    });

    it('is per organisation', async () => {
      await created();
      orgId = await newOrg(uniqueSlug('news-second'));
      expect((await created()).slug).toBe('derby-day');
    });

    it('a title of only emoji works', async () => {
      expect((await created('🎉🏆')).slug).toBe('post');
      expect((await created('⚽')).slug).toBe('post-2');
    });

    it('fits the suffix within 80 characters', async () => {
      const title = 'a'.repeat(120);
      expect((await created(title)).slug).toBe('a'.repeat(80));
      expect((await created(title)).slug).toBe(`${'a'.repeat(78)}-2`);
    });
  });

  describe('public', () => {
    const publish = async (title: string, body = 'Body'): Promise<Post> =>
      patched((await created(title, body)).id, { published: true });
    const one = (postSlug: string) => publicNews(`/${postSlug}`);

    it('shows a published post, with no more than the public fields', async () => {
      const body = `<script>alert(1)</script>\n\n<b>bold</b> ${'word '.repeat(60)}`.trim();
      const post = await publish('Derby day', body);
      const list = await publicNews().expect(200);
      expect(list.headers['cache-control']).toMatch(/^public, max-age=\d+/);
      expect(list.body).toEqual({
        items: [
          {
            slug: 'derby-day',
            title: 'Derby day',
            excerpt: expect.stringMatching(/^<script>alert\(1\)<\/script> <b>bold<\/b> .*word…$/),
            publishedAt: post.publishedAt,
          },
        ],
        nextCursor: null,
      });
      const res = await one('derby-day').expect(200);
      expect(res.headers['content-type']).toMatch(/^application\/json/);
      expect(res.body).toEqual({
        slug: 'derby-day',
        title: 'Derby day',
        body,
        publishedAt: post.publishedAt,
      });
    });

    it('a draft is invisible publicly, by list and by slug', async () => {
      await created();
      expect(await publicList()).toEqual({ items: [], nextCursor: null });
      const res = await one('derby-day').expect(404);
      expect(res.body).toEqual({ message: 'news.notFound' });
      expect(res.headers['cache-control']).toBe('no-store');
    });

    it('unpublishing hides it', async () => {
      const post = await publish('Derby day');
      await one(post.slug).expect(200);
      await patched(post.id, { published: false });
      expect((await publicList()).items).toEqual([]);
      await one(post.slug).expect(404);
    });

    it('gives one 404 for every slug without a public post', async () => {
      const here = orgId;
      orgId = await newOrg(uniqueSlug('news-foreign'));
      await publish('Elsewhere');
      orgId = here;
      for (const bad of [
        'missing',
        'elsewhere',
        'Derby-Day',
        '-x',
        'a--b',
        'a'.repeat(81),
        '%00',
        encodeURIComponent("' OR 1=1 --"),
      ]) {
        expect((await one(bad).expect(404)).body).toEqual({ message: 'news.notFound' });
      }
    });

    it('serves nothing of an unpublished site', async () => {
      await publish('Derby day');
      await http()
        .patch(`/v1/orgs/${orgId}/site`)
        .set(...bearer(owner.accessToken))
        .send({ published: false })
        .expect(200);
      for (const path of ['', '/derby-day']) {
        expect((await publicNews(path).expect(404)).body).toEqual({ message: 'sites.notFound' });
      }
    });

    it('pages newest first, also through equal times', async () => {
      const titles = ['one', 'two', 'three', 'four', 'five'];
      const posts: Post[] = [];
      for (const title of titles) posts.push(await publish(title));
      const tie = new Date('2026-05-01T10:00:00.000Z');
      const tied = posts.slice(0, 3);
      await db.newsPost.updateMany({
        where: { id: { in: tied.map((p) => p.id) } },
        data: { publishedAt: tie },
      });
      const expected = [
        'five',
        'four',
        ...tied.sort((a, b) => (a.id < b.id ? -1 : 1)).map((p) => p.slug),
      ];

      const seen: string[] = [];
      let cursor: string | null = null;
      do {
        const page: PublicList = await publicList(
          `?limit=1${cursor === null ? '' : `&cursor=${cursor}`}`,
        );
        seen.push(...page.items.map((i) => i.slug));
        cursor = page.nextCursor;
      } while (cursor !== null && seen.length < 10);
      expect(seen).toEqual(expected);
      expect((await publicList()).items.map((i) => i.slug)).toEqual(expected);
    });

    it('gives 20 posts unless asked for up to 100', async () => {
      await db.newsPost.createMany({
        data: Array.from({ length: 21 }, (_, i) => ({
          organisationId: orgId,
          slug: `p${i}`,
          title: `p${i}`,
          body: 'b',
          publishedAt: new Date(),
        })),
      });
      expect((await publicList()).items).toHaveLength(20);
      expect((await publicList('?limit=100')).items).toHaveLength(21);
    });

    it.each([
      ['limit=0', 'news.invalidLimit'],
      ['limit=101', 'news.invalidLimit'],
      ['limit=x', 'news.invalidLimit'],
      ['limit=1&limit=2', 'news.invalidLimit'],
      ['cursor=nonsense', 'news.invalidCursor'],
      ['cursor=', 'news.invalidCursor'],
      ['cursor=a&cursor=b', 'news.invalidCursor'],
    ])('answers 400 to %s', async (query, message) => {
      const res = await publicNews(`?${query}`).expect(400);
      expect(res.body).toEqual({ message });
      expect(res.headers['cache-control']).toBe('no-store');
    });
  });
});
