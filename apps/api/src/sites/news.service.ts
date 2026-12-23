import { ConflictException, Injectable } from '@nestjs/common';
import { Prisma } from '@ss/db';
import { randomBytes } from 'node:crypto';
import { audit, fieldNames, isId, notFound, type ClubCtx, type TenantTx } from '../club/common';
import type { CreateNewsPostDto, UpdateNewsPostDto } from './dto';
import { MAX_NEWS_SLUG, newsSlugBase, nextFreeSlug, withSuffix } from './news-slug';

const NEWS_NOT_FOUND = 'news.notFound';
/** The admin list is not paged: it holds the newest posts only. */
const LIST_LIMIT = 100;
/** Attempts at a free slug; the last ones use a random suffix, which hardly can collide. */
const SLUG_ATTEMPTS = 8;
const NUMBERED_ATTEMPTS = 5;

export interface NewsPostView {
  id: string;
  slug: string;
  title: string;
  body: string;
  publishedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

type NewsRow = Prisma.NewsPostGetPayload<object>;

function toView(row: NewsRow): NewsPostView {
  return {
    id: row.id,
    slug: row.slug,
    title: row.title,
    body: row.body,
    publishedAt: row.publishedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** A unique violation of the slug, and of nothing else. */
function isSlugTaken(err: unknown): boolean {
  if (!(err instanceof Prisma.PrismaClientKnownRequestError) || err.code !== 'P2002') return false;
  const target = err.meta?.target;
  return Array.isArray(target) && target.includes('slug');
}

@Injectable()
export class NewsService {
  async list(ctx: ClubCtx): Promise<NewsPostView[]> {
    const rows = await ctx.db.newsPost.findMany({
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: LIST_LIMIT,
    });
    return rows.map(toView);
  }

  async get(ctx: ClubCtx, id: string): Promise<NewsPostView> {
    if (!isId(id)) throw notFound(NEWS_NOT_FOUND);
    const row = await ctx.db.newsPost.findUnique({ where: { id } });
    if (!row) throw notFound(NEWS_NOT_FOUND);
    return toView(row);
  }

  /**
   * A new draft. Another post may take the slug between looking and writing;
   * that aborts the transaction, so the whole of it is tried again.
   */
  async create(ctx: ClubCtx, dto: CreateNewsPostDto): Promise<NewsPostView> {
    const base = newsSlugBase(dto.title);
    for (let attempt = 1; attempt <= SLUG_ATTEMPTS; attempt += 1) {
      try {
        return await ctx.db.$transaction(async (tx) => {
          const slug =
            attempt <= NUMBERED_ATTEMPTS
              ? await this.freeSlug(tx, base)
              : withSuffix(base, randomBytes(4).toString('hex'));
          const row = await tx.newsPost.create({
            data: { organisationId: ctx.orgId, slug, title: dto.title, body: dto.body },
          });
          await audit(tx, ctx, 'news.create', 'NewsPost', row.id);
          return toView(row);
        });
      } catch (err) {
        if (!isSlugTaken(err)) throw err;
      }
    }
    throw new ConflictException({ message: 'news.duplicate' });
  }

  async update(ctx: ClubCtx, id: string, dto: UpdateNewsPostDto): Promise<NewsPostView> {
    const { published, ...rest } = dto;
    const changes = Object.fromEntries(
      Object.entries(rest).filter(([, value]) => value !== undefined),
    ) as Omit<UpdateNewsPostDto, 'published'>;
    const fields = fieldNames(changes);
    if (!isId(id) || (published === undefined && fields.length === 0)) return this.get(ctx, id);

    await ctx.db.$transaction(async (tx) => {
      if (published !== undefined) await this.setPublished(tx, ctx, id, published);
      if (fields.length === 0) return;
      const changed = await tx.newsPost.updateMany({ where: { id }, data: changes });
      if (changed.count === 0) throw notFound(NEWS_NOT_FOUND);
      await audit(tx, ctx, 'news.update', 'NewsPost', id, { fields });
    });
    // 404 for a post that does not exist, which nothing above has written to.
    return this.get(ctx, id);
  }

  async remove(ctx: ClubCtx, id: string): Promise<void> {
    if (!isId(id)) throw notFound(NEWS_NOT_FOUND);
    await ctx.db.$transaction(async (tx) => {
      const removed = await tx.newsPost.deleteMany({ where: { id } });
      if (removed.count === 0) throw notFound(NEWS_NOT_FOUND);
      await audit(tx, ctx, 'news.delete', 'NewsPost', id);
    });
  }

  /** The first slug for `base` that no post of the organisation has now. */
  private async freeSlug(tx: TenantTx, base: string): Promise<string> {
    // Every numbered form of `base` starts like this, however long the number.
    const rows = await tx.newsPost.findMany({
      where: { slug: { startsWith: base.slice(0, MAX_NEWS_SLUG - 12) } },
      select: { slug: true },
    });
    return nextFreeSlug(base, new Set(rows.map((r) => r.slug)));
  }

  /**
   * Only a real change writes and is audited: the first publishedAt is kept, also
   * when two requests publish at once (the second finds nothing left to change).
   */
  private async setPublished(
    tx: TenantTx,
    ctx: ClubCtx,
    id: string,
    published: boolean,
  ): Promise<void> {
    const changed = await tx.newsPost.updateMany({
      where: { id, publishedAt: published ? null : { not: null } },
      data: { publishedAt: published ? new Date() : null },
    });
    if (changed.count === 0) return;
    await audit(tx, ctx, published ? 'news.publish' : 'news.unpublish', 'NewsPost', id);
  }
}
