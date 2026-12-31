import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { validateSlug } from '@ss/core';
import { Prisma, type OrgType, type Role } from '@ss/db';
import { PrismaService } from '../prisma.service';
import type { CreateOrgDto } from './dto';
import { ORG_NOT_FOUND } from './org-access.guard';

/** What is read from the database; `toOrgView` turns it into the public shape. */
export const ORG_SELECT = {
  id: true,
  type: true,
  name: true,
  slug: true,
  countryCode: true,
  parentId: true,
  logoUrl: true,
  primaryColor: true,
  defaultLocale: true,
  createdAt: true,
  country: { select: { timezone: true } },
} as const satisfies Prisma.OrganisationSelect;

type OrgRow = Prisma.OrganisationGetPayload<{ select: typeof ORG_SELECT }>;

/** Public organisation shape; `timezone` is the country's. Never spread an Organisation row into a response. */
export type OrgView = Omit<OrgRow, 'country'> & { timezone: string };
/** `teamIds`: the teams the user is linked to, for a team role. */
export type OrgWithRoles = OrgView & { roles: Role[]; teamIds: string[] };

export function toOrgView({ country, ...org }: OrgRow): OrgView {
  return { ...org, timezone: country.timezone };
}

/** Which parent types each org type may hang under (none = top level only). */
const ALLOWED_PARENTS: Record<OrgType, readonly OrgType[]> = {
  FEDERATION: [],
  LEAGUE: ['FEDERATION'],
  CLUB: ['LEAGUE', 'FEDERATION'],
};

/** Roles in the parent that may attach a child org to it. */
const PARENT_ATTACH_ROLES: Record<OrgType, readonly Role[]> = {
  FEDERATION: ['OWNER'],
  LEAGUE: ['OWNER', 'LEAGUE_ADMIN'],
  CLUB: [],
};

@Injectable()
export class OrgsService {
  constructor(private readonly prisma: PrismaService) {}

  async create(userId: string, dto: CreateOrgDto): Promise<OrgView> {
    const slugCheck = validateSlug(dto.slug);
    if (slugCheck === 'invalid') throw new BadRequestException({ message: 'orgs.slugInvalid' });
    if (slugCheck === 'reserved') throw new BadRequestException({ message: 'orgs.slugReserved' });

    const country = await this.prisma.country.findUnique({
      where: { code: dto.countryCode },
      select: { code: true },
    });
    if (!country) throw new BadRequestException({ message: 'orgs.unknownCountry' });

    // Top-level orgs of any type are allowed; only a given parent is constrained.
    if (dto.parentId !== undefined) {
      await this.assertCanAttach(userId, dto.type, dto.countryCode, dto.parentId);
    }

    try {
      // Org, OWNER membership and audit row commit together or not at all.
      // Trusted system work: the org doesn't exist yet, so there's no tenant client.
      return await this.prisma.$transaction(async (tx) => {
        const org = await tx.organisation.create({
          data: {
            type: dto.type,
            name: dto.name,
            slug: dto.slug,
            countryCode: dto.countryCode,
            parentId: dto.parentId ?? null,
          },
          select: ORG_SELECT,
        });
        await tx.membership.create({
          data: { userId, organisationId: org.id, role: 'OWNER' },
        });
        await tx.auditLog.create({
          data: {
            organisationId: org.id,
            actorUserId: userId,
            action: 'org.create',
            entity: 'Organisation',
            entityId: org.id,
            data: { type: org.type, name: org.name, slug: org.slug, parentId: org.parentId },
          },
        });
        return toOrgView(org);
      });
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        throw new ConflictException({ message: 'orgs.slugTaken' });
      }
      throw err;
    }
  }

  /**
   * A child may only be attached by someone with authority in the parent:
   * not a member -> 404 (parent existence isn't revealed), wrong role -> 403.
   */
  private async assertCanAttach(
    userId: string,
    type: OrgType,
    countryCode: string,
    parentId: string,
  ): Promise<void> {
    if (ALLOWED_PARENTS[type].length === 0) {
      throw new BadRequestException({ message: 'orgs.invalidParent' });
    }
    const memberships = await this.prisma.membership.findMany({
      where: { userId, organisationId: parentId },
      select: { role: true, organisation: { select: { type: true, countryCode: true } } },
    });
    const parent = memberships[0]?.organisation;
    if (!parent) throw new NotFoundException(ORG_NOT_FOUND);
    if (!ALLOWED_PARENTS[type].includes(parent.type)) {
      throw new BadRequestException({ message: 'orgs.invalidParent' });
    }
    const allowed = PARENT_ATTACH_ROLES[parent.type];
    if (!memberships.some((m) => allowed.includes(m.role))) {
      throw new ForbiddenException({ message: 'orgs.forbidden' });
    }
    if (parent.countryCode !== countryCode) {
      throw new BadRequestException({ message: 'orgs.parentCountryMismatch' });
    }
  }

  /** Orgs the user belongs to, once each, with all of the user's roles and teams there. */
  async listForUser(userId: string): Promise<OrgWithRoles[]> {
    const memberships = await this.prisma.membership.findMany({
      where: { userId },
      select: { role: true, organisation: { select: ORG_SELECT } },
      orderBy: { createdAt: 'asc' },
    });
    const byId = new Map<string, OrgWithRoles>();
    for (const m of memberships) {
      const existing = byId.get(m.organisation.id);
      if (existing) existing.roles.push(m.role);
      else {
        byId.set(m.organisation.id, {
          ...toOrgView(m.organisation),
          roles: [m.role],
          teamIds: [],
        });
      }
    }
    const links = await this.prisma.teamAssignment.findMany({
      where: { userId },
      select: { organisationId: true, teamId: true },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    for (const link of links) byId.get(link.organisationId)?.teamIds.push(link.teamId);
    return [...byId.values()];
  }

  /** Only call for an org already resolved by OrgAccessGuard. */
  async get(orgId: string): Promise<OrgView> {
    const org = await this.prisma.organisation.findUnique({
      where: { id: orgId },
      select: ORG_SELECT,
    });
    if (!org) throw new NotFoundException(ORG_NOT_FOUND);
    return toOrgView(org);
  }
}
