import { Injectable, NotFoundException } from '@nestjs/common';
import { PUBLIC_FIXTURE } from '@ss/db';
import { isId } from '../club/common';
import { PrismaService } from '../prisma.service';
import { PublicMatchesService, type PublicMatchDetail } from '../public/public-matches.service';
import { publicSiteOf, SITE_ORG_SELECT, type PublicSiteCtx } from '../public/public-site.guard';

/** A match as its watchers get it: only the public views, like the routes under /v1/public. */
export interface LiveMatch extends PublicMatchDetail {
  slug: string;
}

@Injectable()
export class LiveViewService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly matches: PublicMatchesService,
  ) {}

  /** Which of the ids are matches this site shows. */
  async visible(site: PublicSiteCtx, ids: readonly string[]): Promise<string[]> {
    const rows = await site.db.fixture.findMany({
      where: { AND: [{ id: { in: ids.filter(isId) } }, PUBLIC_FIXTURE] },
      select: { id: true },
    });
    return rows.map((r) => r.id);
  }

  /** The match as it is now, or null when the public may not see it (any more). */
  async build(orgId: string, fixtureId: string): Promise<LiveMatch | null> {
    const org = await this.prisma.organisation.findUnique({
      where: { id: orgId },
      select: SITE_ORG_SELECT,
    });
    const site = org && publicSiteOf(this.prisma, org);
    if (!site) return null;
    try {
      const { fixture, lineups, timeline } = await this.matches.detail(site, fixtureId);
      return { slug: site.slug, fixture, lineups, timeline };
    } catch (err) {
      if (err instanceof NotFoundException) return null;
      throw err;
    }
  }
}
