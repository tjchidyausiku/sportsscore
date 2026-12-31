import { Injectable } from '@nestjs/common';
import { RESERVED_SLUGS } from '@ss/core';
import type { Prisma } from '@ss/db';
import { invalid } from '../competitions/common';
import { PrismaService } from '../prisma.service';
import { parseLimit } from './paging';
import { publicSiteOf, SITE_ORG_SELECT } from './public-site.guard';
import { PUBLIC_DIRECTORY_SELECT, toPublicDirectoryItem, type PublicDirectoryPage } from './views';

const INVALID_QUERY = 'directory.invalidQuery';
const INVALID_CURSOR = 'directory.invalidCursor';
const INVALID_LIMIT = 'directory.invalidLimit';
const MAX_QUERY = 100;
const MAX_LIMIT = 50;

/** The query string as it came: anything may be missing, repeated or nested. */
export type RawDirectoryQuery = Record<string, unknown>;

/** Where a page ended. Both are public: only listed organisations get into a cursor. */
interface After {
  name: string;
  slug: string;
}

/**
 * A string the database can take: Postgres refuses the NUL character, Prisma half
 * a surrogate pair. Nothing read from the database holds either.
 */
const isText = (value: unknown): value is string =>
  typeof value === 'string' && !/[\0\p{Cs}]/u.test(value);

/** The words of `q`, each with the wildcards of LIKE made plain characters. */
function parseWords(value: unknown): string[] {
  if (value === undefined) return [];
  if (!isText(value) || value.trim().length > MAX_QUERY) throw invalid(INVALID_QUERY);
  return value
    .split(/\s+/)
    .filter((word) => word !== '')
    .map((word) => word.replace(/[\\%_]/g, '\\$&'));
}

const encodeCursor = ({ name, slug }: After): string =>
  Buffer.from(JSON.stringify({ n: name, s: slug })).toString('base64url');

function parseCursor(value: unknown): After | null {
  if (value === undefined) return null;
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,2000}$/.test(value)) {
    throw invalid(INVALID_CURSOR);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
  } catch {
    throw invalid(INVALID_CURSOR);
  }
  const { n, s } = (parsed ?? {}) as { n?: unknown; s?: unknown };
  if (!isText(n) || !isText(s)) throw invalid(INVALID_CURSOR);
  return { name: n, slug: s };
}

/** Every organisation with a public site, so that fans can find them. */
@Injectable()
export class PublicDirectoryService {
  constructor(private readonly prisma: PrismaService) {}

  /** By name, then slug. */
  async list(query: RawDirectoryQuery): Promise<PublicDirectoryPage> {
    const words = parseWords(query.q);
    const limit = parseLimit(query.limit, INVALID_LIMIT, MAX_LIMIT);
    const after = parseCursor(query.cursor);

    const and: Prisma.OrganisationWhereInput[] = words.map((word) => ({
      name: { contains: word, mode: 'insensitive' },
    }));
    if (after) {
      const { name, slug } = after;
      and.push({ OR: [{ name: { gt: name } }, { name, slug: { gt: slug } }] });
    }
    // Organisation is not a tenant model. The query leaves out what certainly has
    // no site, to keep pages full; publicSiteOf decides.
    const rows = await this.prisma.organisation.findMany({
      where: {
        siteSettings: { is: { publishedAt: { not: null } } },
        slug: { notIn: [...RESERVED_SLUGS] },
        AND: and,
      },
      select: { ...SITE_ORG_SELECT, ...PUBLIC_DIRECTORY_SELECT },
      orderBy: [{ name: 'asc' }, { slug: 'asc' }],
      take: limit + 1,
    });
    const page = rows.slice(0, limit).filter((org) => publicSiteOf(this.prisma, org) !== null);
    const last = page[page.length - 1];
    return {
      items: page.map(toPublicDirectoryItem),
      nextCursor: rows.length > limit && last ? encodeCursor(last) : null,
    };
  }
}
