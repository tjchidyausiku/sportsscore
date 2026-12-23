import { Injectable } from '@nestjs/common';
import { audit, fieldNames, type ClubCtx, type TenantTx } from '../club/common';
import type { UpdateSiteSettingsDto } from './dto';

export interface SiteSettingsView {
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

@Injectable()
export class SiteSettingsService {
  /** An organisation that never saved anything has no row and reads as the defaults. */
  async get(ctx: ClubCtx): Promise<SiteSettingsView> {
    const [row, org] = await Promise.all([
      ctx.db.siteSettings.findUnique({ where: { organisationId: ctx.orgId } }),
      // Organisation is not tenant-scoped: only ever the guarded org's own id.
      ctx.db.organisation.findUniqueOrThrow({
        where: { id: ctx.orgId },
        select: { primaryColor: true, logoUrl: true },
      }),
    ]);
    return {
      published: row?.publishedAt != null,
      showPlayers: row?.showPlayers ?? false,
      primaryColor: org.primaryColor,
      logoUrl: org.logoUrl,
      tagline: row?.tagline ?? null,
      about: row?.about ?? null,
      contactEmail: row?.contactEmail ?? null,
      contactPhone: row?.contactPhone ?? null,
      facebookUrl: row?.facebookUrl ?? null,
      instagramUrl: row?.instagramUrl ?? null,
      xUrl: row?.xUrl ?? null,
      youtubeUrl: row?.youtubeUrl ?? null,
    };
  }

  async update(ctx: ClubCtx, dto: UpdateSiteSettingsDto): Promise<SiteSettingsView> {
    const { published, ...rest } = dto;
    const changes = Object.fromEntries(
      Object.entries(rest).filter(([, value]) => value !== undefined),
    ) as Omit<UpdateSiteSettingsDto, 'published'>;
    const fields = fieldNames(changes);
    if (published === undefined && fields.length === 0) return this.get(ctx);

    const { primaryColor, ...settings } = changes;
    await ctx.db.$transaction(async (tx) => {
      // INSERT ... ON CONFLICT DO NOTHING: two first saves at once both succeed,
      // the second waiting here until the first has committed.
      await tx.siteSettings.createMany({
        data: [{ organisationId: ctx.orgId }],
        skipDuplicates: true,
      });
      const { id } = await tx.siteSettings.findUniqueOrThrow({
        where: { organisationId: ctx.orgId },
        select: { id: true },
      });
      if (published !== undefined) await this.setPublished(tx, ctx, id, published);
      if (fields.length === 0) return;
      if (Object.keys(settings).length > 0) {
        await tx.siteSettings.update({ where: { id }, data: settings });
      }
      if (primaryColor !== undefined) {
        await tx.organisation.update({ where: { id: ctx.orgId }, data: { primaryColor } });
      }
      await audit(tx, ctx, 'site.update', 'SiteSettings', id, { fields });
    });
    return this.get(ctx);
  }

  /** Only a real change writes and is audited: the first publishedAt is kept. */
  private async setPublished(
    tx: TenantTx,
    ctx: ClubCtx,
    id: string,
    published: boolean,
  ): Promise<void> {
    const changed = await tx.siteSettings.updateMany({
      where: { id, publishedAt: published ? null : { not: null } },
      data: { publishedAt: published ? new Date() : null },
    });
    if (changed.count === 0) return;
    await audit(tx, ctx, published ? 'site.publish' : 'site.unpublish', 'SiteSettings', id);
  }
}
