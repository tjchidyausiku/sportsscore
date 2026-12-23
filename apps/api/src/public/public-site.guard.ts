import {
  CanActivate,
  createParamDecorator,
  ExecutionContext,
  Injectable,
  type NotFoundException,
} from '@nestjs/common';
import { validateSlug } from '@ss/core';
import type { Prisma, TenantPrismaClient } from '@ss/db';
import type { Request } from 'express';
import { notFound } from '../club/common';
import { PrismaService } from '../prisma.service';

const SITE_NOT_FOUND = 'sites.notFound';

/** The one answer for every slug without a public site, so none of the reasons shows. */
export const siteNotFound = (): NotFoundException => notFound(SITE_NOT_FOUND);

/** The published organisation a public request is about. */
export interface PublicSiteCtx {
  db: TenantPrismaClient;
  orgId: string;
  slug: string;
  timezone: string;
  showPlayers: boolean;
}

/** What `publicSiteOf` needs of an organisation. */
export const SITE_ORG_SELECT = {
  id: true,
  slug: true,
  country: { select: { timezone: true } },
  siteSettings: { select: { publishedAt: true, showPlayers: true } },
} as const satisfies Prisma.OrganisationSelect;

/**
 * The public site of an organisation, or null when it has none: not published,
 * or its slug is reserved (the organisation can be older than the reservation).
 */
export function publicSiteOf(
  prisma: PrismaService,
  org: Prisma.OrganisationGetPayload<{ select: typeof SITE_ORG_SELECT }>,
): PublicSiteCtx | null {
  if (!org.siteSettings?.publishedAt || validateSlug(org.slug) !== 'ok') return null;
  return {
    db: prisma.forOrg(org.id),
    orgId: org.id,
    slug: org.slug,
    timezone: org.country.timezone,
    showPlayers: org.siteSettings.showPlayers,
  };
}

/** The public site at a slug as somebody sent it, or null. */
export async function publicSiteBySlug(
  prisma: PrismaService,
  slug: unknown,
): Promise<PublicSiteCtx | null> {
  if (typeof slug !== 'string' || validateSlug(slug) !== 'ok') return null;
  // Organisation is not a tenant model; its one settings row comes with it.
  const org = await prisma.organisation.findUnique({ where: { slug }, select: SITE_ORG_SELECT });
  return org && publicSiteOf(prisma, org);
}

type PublicSiteRequest = Request & { site?: PublicSiteCtx };

/**
 * Gate for every `/public/sites/:slug/...` route, which need no login. Use after
 * RateLimitGuard. Sets `req.site` for a published organisation. Any other slug is
 * the same 404: unknown, unpublished, not exactly lower case, malformed, or
 * reserved (an organisation can be older than the reservation of its slug).
 * Handlers reach tenant data only through `site.db` (see @Site()).
 */
@Injectable()
export class PublicSiteGuard implements CanActivate {
  constructor(private readonly prisma: PrismaService) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest<PublicSiteRequest>();
    const site = await publicSiteBySlug(this.prisma, req.params.slug);
    if (!site) throw siteNotFound();

    req.site = site;
    return true;
  }
}

/** The site resolved by PublicSiteGuard. */
export const Site = createParamDecorator((_data: unknown, ctx: ExecutionContext): PublicSiteCtx => {
  const { site } = ctx.switchToHttp().getRequest<PublicSiteRequest>();
  if (!site) throw new Error('@Site() used on a route without PublicSiteGuard');
  return site;
});
