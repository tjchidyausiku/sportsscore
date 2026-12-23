import { Inject, Injectable, Logger } from '@nestjs/common';
import { mediaKeyFromUrl, mediaUrl } from '@ss/core';
import { randomUUID } from 'node:crypto';
import { audit, isId, notFound, type ClubCtx, type TenantTx } from '../club/common';
import { processLogo } from './images';
import { MEDIA_STORE, type MediaStore } from './media-store';

export interface LogoView {
  logoUrl: string | null;
}

/** The row a logo belongs to. */
interface LogoTarget {
  entity: 'Organisation' | 'Team';
  id: string;
  action: 'site' | 'team';
  /** The current logoUrl; 404 when there is no such row. */
  read(): Promise<string | null>;
  /**
   * Locks the row until the transaction ends and returns its logoUrl, so of two
   * changes at once the second sees what the first wrote.
   */
  lock(tx: TenantTx): Promise<string | null>;
  write(tx: TenantTx, logoUrl: string | null): Promise<unknown>;
}

const TEAM_NOT_FOUND = 'teams.notFound';

/** Organisation is not tenant-scoped: only ever the guarded org's own id. */
function orgTarget(ctx: ClubCtx): LogoTarget {
  const where = { id: ctx.orgId };
  const select = { logoUrl: true } as const;
  return {
    entity: 'Organisation',
    id: ctx.orgId,
    action: 'site',
    read: async () => (await ctx.db.organisation.findUniqueOrThrow({ where, select })).logoUrl,
    lock: async (tx) =>
      (await tx.organisation.update({ where, data: { updatedAt: new Date() }, select })).logoUrl,
    write: (tx, logoUrl) => tx.organisation.update({ where, data: { logoUrl } }),
  };
}

function teamTarget(ctx: ClubCtx, id: string): LogoTarget {
  if (!isId(id)) throw notFound(TEAM_NOT_FOUND);
  const current = async (db: ClubCtx['db'] | TenantTx): Promise<string | null> => {
    const team = await db.team.findUnique({ where: { id }, select: { logoUrl: true } });
    if (!team) throw notFound(TEAM_NOT_FOUND);
    return team.logoUrl;
  };
  return {
    entity: 'Team',
    id,
    action: 'team',
    read: () => current(ctx.db),
    lock: async (tx) => {
      await tx.team.updateMany({ where: { id }, data: { updatedAt: new Date() } });
      return current(tx);
    },
    write: (tx, logoUrl) => tx.team.update({ where: { id }, data: { logoUrl } }),
  };
}

@Injectable()
export class LogosService {
  private readonly logger = new Logger(LogosService.name);

  constructor(@Inject(MEDIA_STORE) private readonly store: MediaStore) {}

  setOrgLogo(ctx: ClubCtx, image: Buffer): Promise<LogoView> {
    return this.set(ctx, orgTarget(ctx), image);
  }

  removeOrgLogo(ctx: ClubCtx): Promise<LogoView> {
    return this.remove(ctx, orgTarget(ctx));
  }

  async setTeamLogo(ctx: ClubCtx, teamId: string, image: Buffer): Promise<LogoView> {
    return this.set(ctx, teamTarget(ctx, teamId), image);
  }

  async removeTeamLogo(ctx: ClubCtx, teamId: string): Promise<LogoView> {
    return this.remove(ctx, teamTarget(ctx, teamId));
  }

  /** New file first, then the row, then the old file: the row never points at nothing. */
  private async set(ctx: ClubCtx, target: LogoTarget, image: Buffer): Promise<LogoView> {
    await target.read();
    const bytes = await processLogo(image);
    const key = `${randomUUID()}.webp`;
    const logoUrl = mediaUrl(key);
    await this.store.put(key, bytes);
    let previous: string | null;
    try {
      previous = await this.replace(ctx, target, logoUrl);
    } catch (err) {
      await this.discard(key);
      throw err;
    }
    await this.discard(mediaKeyFromUrl(previous));
    return { logoUrl };
  }

  private async remove(ctx: ClubCtx, target: LogoTarget): Promise<LogoView> {
    if ((await target.read()) !== null) {
      const previous = await this.replace(ctx, target, null);
      await this.discard(mediaKeyFromUrl(previous));
    }
    return { logoUrl: null };
  }

  /** Returns the logoUrl this change replaced. Only a real change is audited. */
  private replace(ctx: ClubCtx, target: LogoTarget, logoUrl: string | null) {
    return ctx.db.$transaction(async (tx) => {
      const previous = await target.lock(tx);
      if (previous === null && logoUrl === null) return previous;
      await target.write(tx, logoUrl);
      const action = `${target.action}.${logoUrl === null ? 'logoRemove' : 'logoSet'}`;
      await audit(tx, ctx, action, target.entity, target.id);
      return previous;
    });
  }

  /** A file that stays behind is only wasted space, so a failure is logged, not raised. */
  private async discard(key: string | null): Promise<void> {
    if (key === null) return;
    try {
      await this.store.delete(key);
    } catch (err) {
      this.logger.warn(`Could not delete media file ${key}: ${String(err)}`);
    }
  }
}
