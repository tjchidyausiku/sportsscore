import { Injectable, UnauthorizedException } from '@nestjs/common';
import { validateSlug } from '@ss/core';
import { FollowKind, type TenantPrismaClient } from '@ss/db';
import { randomBytes } from 'node:crypto';
import { isId, prismaCode } from '../club/common';
import { compareText } from '../competitions/common';
import { PrismaService } from '../prisma.service';
import { NOT_ARCHIVED } from '../public/public-matches.service';
import { publicSiteOf, SITE_ORG_SELECT, type PublicSiteCtx } from '../public/public-site.guard';
import { PUBLIC_ENTRY } from '../public/public-teams.service';
import { DeviceAuth, hashSecret } from './device-auth';
import type { FollowDto, RegisterDeviceDto, UpdateDeviceDto } from './dto';

export const UNAUTHORIZED = 'devices.unauthorized';

export interface DeviceRegistration {
  deviceId: string;
  /** Sent to the phone once; only its hash is kept. */
  secret: string;
}

export interface FollowView {
  slug: string;
  kind: FollowKind;
  targetId: string;
}

interface Target {
  kind: FollowKind;
  targetId: string;
}

/** A follow the public site can show, with the organisation it is in. */
type VisibleFollow = Target & { site: PublicSiteCtx };

const unauthorized = (): UnauthorizedException =>
  new UnauthorizedException({ message: UNAUTHORIZED });

/** Which of the ids are teams, competitions or fixtures the public site shows. */
const VISIBLE: Record<FollowKind, (db: TenantPrismaClient, ids: string[]) => Promise<string[]>> = {
  TEAM: async (db, ids) =>
    (
      await db.divisionEntry.findMany({
        where: { ...PUBLIC_ENTRY, teamId: { in: ids } },
        select: { teamId: true },
        distinct: ['teamId'],
      })
    ).map((e) => e.teamId),
  COMPETITION: async (db, ids) =>
    (
      await db.competition.findMany({
        where: { id: { in: ids }, archivedAt: null },
        select: { id: true },
      })
    ).map((c) => c.id),
  FIXTURE: async (db, ids) =>
    (
      await db.fixture.findMany({
        where: { AND: [{ id: { in: ids } }, NOT_ARCHIVED] },
        select: { id: true },
      })
    ).map((f) => f.id),
};

/** Of the targets asked for in one organisation, those it shows, each once. */
async function visibleIn(
  site: PublicSiteCtx,
  targets: readonly Target[],
): Promise<VisibleFollow[]> {
  const byKind = await Promise.all(
    Object.values(FollowKind).map(async (kind) => {
      const ids = targets.filter((t) => t.kind === kind && isId(t.targetId)).map((t) => t.targetId);
      if (ids.length === 0) return [];
      const found = await VISIBLE[kind](site.db, ids);
      return found.map((targetId) => ({ site, kind, targetId }));
    }),
  );
  return byKind.flat();
}

const toViews = (follows: readonly VisibleFollow[]): FollowView[] =>
  follows
    .map(({ site, kind, targetId }) => ({ slug: site.slug, kind, targetId }))
    .sort(
      (a, b) =>
        compareText(a.slug, b.slug) ||
        compareText(a.kind, b.kind) ||
        compareText(a.targetId, b.targetId),
    );

/**
 * Phones and what they follow. A phone's follows span organisations: they are
 * found and removed by `deviceId` on the unscoped client, and written and
 * checked with each organisation's scoped client (docs/architecture/tenancy.md).
 */
@Injectable()
export class DevicesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auth: DeviceAuth,
  ) {}

  async register(dto: RegisterDeviceDto): Promise<DeviceRegistration> {
    const secret = randomBytes(32).toString('base64url');
    const { id } = await this.prisma.device.create({
      data: { platform: dto.platform, locale: dto.locale, secretHash: hashSecret(secret) },
      select: { id: true },
    });
    return { deviceId: id, secret };
  }

  /** A push token belongs to one phone: the last that claimed it. */
  async update(deviceId: string, { pushToken, locale }: UpdateDeviceDto): Promise<void> {
    const change = () =>
      this.prisma.$transaction([
        ...(pushToken
          ? [
              this.prisma.device.updateMany({
                where: { pushToken, id: { not: deviceId } },
                data: { pushToken: null },
              }),
            ]
          : []),
        this.prisma.device.updateMany({ where: { id: deviceId }, data: { pushToken, locale } }),
      ]);
    // Two phones claiming one token at once: the loser of the unique key tries again.
    for (let attempt = 1; ; attempt++) {
      try {
        await change();
        return;
      } catch (err) {
        if (prismaCode(err) !== 'P2002' || attempt >= 3) throw err;
      }
    }
  }

  /** The follows go with it, by the foreign key. */
  async remove(deviceId: string): Promise<void> {
    await this.prisma.device.deleteMany({ where: { id: deviceId } });
    this.auth.forget(deviceId);
  }

  async follows(deviceId: string): Promise<FollowView[]> {
    const rows = await this.prisma.follow.findMany({
      where: { deviceId },
      select: { organisationId: true, kind: true, targetId: true },
    });
    const orgs = await this.prisma.organisation.findMany({
      where: { id: { in: [...new Set(rows.map((r) => r.organisationId))] } },
      select: SITE_ORG_SELECT,
    });
    const visible = await Promise.all(
      orgs.map((org) => {
        const site = publicSiteOf(this.prisma, org);
        return site
          ? visibleIn(
              site,
              rows.filter((r) => r.organisationId === org.id),
            )
          : [];
      }),
    );
    return toViews(visible.flat());
  }

  /** Replaces all of them, or none. */
  async setFollows(deviceId: string, wanted: readonly FollowDto[]): Promise<FollowView[]> {
    const slugs = [...new Set(wanted.map((f) => f.slug))].filter((s) => validateSlug(s) === 'ok');
    const orgs = await this.prisma.organisation.findMany({
      where: { slug: { in: slugs } },
      select: SITE_ORG_SELECT,
    });
    const visible = await Promise.all(
      orgs.map((org) => {
        const site = publicSiteOf(this.prisma, org);
        return site
          ? visibleIn(
              site,
              wanted.filter((f) => f.slug === org.slug),
            )
          : [];
      }),
    );

    try {
      // One transaction of the base client holds the scoped clients' writes too.
      await this.prisma.$transaction([
        // First: locks the phone's row, so two replacements take turns.
        this.prisma.device.update({
          where: { id: deviceId },
          data: { updatedAt: new Date() },
          select: { id: true },
        }),
        this.prisma.follow.deleteMany({ where: { deviceId } }),
        ...visible
          .filter((follows) => follows.length > 0)
          .map((follows) => {
            const { orgId, db } = follows[0]!.site;
            return db.follow.createMany({
              data: follows.map(({ kind, targetId }) => ({
                organisationId: orgId,
                deviceId,
                kind,
                targetId,
              })),
            });
          }),
      ]);
    } catch (err) {
      // Deleted since the guard looked.
      if (prismaCode(err) === 'P2025') throw unauthorized();
      throw err;
    }
    return toViews(visible.flat());
  }
}
