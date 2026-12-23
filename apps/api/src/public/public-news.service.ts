import { Injectable } from '@nestjs/common';
import type { Prisma } from '@ss/db';
import { notFound } from '../club/common';
import { invalid } from '../competitions/common';
import { decodeCursor, encodeCursor } from '../competitions/fixtures.service';
import { MAX_NEWS_SLUG } from '../sites/news-slug';
import { parseLimit } from './paging';
import type { PublicSiteCtx } from './public-site.guard';
import {
  PUBLIC_NEWS_SELECT,
  toPublicNewsListItem,
  toPublicNewsPost,
  type PublicNewsPage,
  type PublicNewsPost,
  type PublicNewsRow,
} from './views';

const NEWS_NOT_FOUND = 'news.notFound';
const INVALID_CURSOR = 'news.invalidCursor';
const INVALID_LIMIT = 'news.invalidLimit';

/** What a slug looks like (see newsSlugBase): anything else names no post. */
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** Drafts have no publishedAt: ANDed onto every query here. */
const PUBLISHED = { publishedAt: { not: null } } as const satisfies Prisma.NewsPostWhereInput;

/** The query string as it came: anything may be missing, repeated or nested. */
export type RawNewsQuery = Record<string, unknown>;

/** The fixtures' cursor, holding publishedAt as its time. */
function parseCursor(value: unknown): { publishedAt: Date; id: string } | null {
  if (value === undefined) return null;
  if (typeof value !== 'string') throw invalid(INVALID_CURSOR);
  try {
    const { kickoffAt, id } = decodeCursor(value);
    return { publishedAt: kickoffAt, id };
  } catch {
    throw invalid(INVALID_CURSOR);
  }
}

@Injectable()
export class PublicNewsService {
  /** Newest first; posts published at the same instant are in id order. */
  async list(site: PublicSiteCtx, query: RawNewsQuery): Promise<PublicNewsPage> {
    const limit = parseLimit(query.limit, INVALID_LIMIT);
    const after = parseCursor(query.cursor);
    const and: Prisma.NewsPostWhereInput[] = [PUBLISHED];
    if (after) {
      const { publishedAt, id } = after;
      and.push({ OR: [{ publishedAt: { lt: publishedAt } }, { publishedAt, id: { gt: id } }] });
    }
    const rows = (await site.db.newsPost.findMany({
      where: { AND: and },
      select: PUBLIC_NEWS_SELECT,
      orderBy: [{ publishedAt: 'desc' }, { id: 'asc' }],
      take: limit + 1,
    })) as PublicNewsRow[];
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    return {
      items: page.map(toPublicNewsListItem),
      nextCursor:
        rows.length > limit && last
          ? encodeCursor({ kickoffAt: last.publishedAt, id: last.id })
          : null,
    };
  }

  async get(site: PublicSiteCtx, slug: string): Promise<PublicNewsPost> {
    if (slug.length > MAX_NEWS_SLUG || !SLUG.test(slug)) throw notFound(NEWS_NOT_FOUND);
    const row = await site.db.newsPost.findFirst({
      where: { AND: [{ slug }, PUBLISHED] },
      select: PUBLIC_NEWS_SELECT,
    });
    if (!row) throw notFound(NEWS_NOT_FOUND);
    return toPublicNewsPost(row as PublicNewsRow);
  }
}
