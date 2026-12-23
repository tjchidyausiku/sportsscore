import { Inject, Injectable } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import type { Prisma, RefreshToken } from '@ss/db';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { CONFIG, type AppConfig } from '../config';
import { PrismaService } from '../prisma.service';

export const ACCESS_TOKEN_TTL_SECONDS = 15 * 60;
export const REFRESH_TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000;
/** How long a rotated token may be presented once more, if its answer was lost. */
export const REFRESH_RETRY_MS = 5 * 60_000;

export interface NewRefreshToken {
  /** Sent to the client once; never stored. */
  raw: string;
  /** Columns to persist. */
  data: { familyId: string; tokenHash: string; expiresAt: Date };
}

export type RotateResult = { ok: true; userId: string; refreshToken: string } | { ok: false };

export function hashRefreshToken(raw: string): string {
  return createHash('sha256').update(raw, 'utf8').digest('hex');
}

@Injectable()
export class TokensService {
  constructor(
    private readonly jwt: JwtService,
    private readonly prisma: PrismaService,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  signAccessToken(userId: string): Promise<string> {
    return this.jwt.signAsync(
      { sub: userId },
      {
        secret: this.config.JWT_ACCESS_SECRET,
        algorithm: 'HS256',
        expiresIn: ACCESS_TOKEN_TTL_SECONDS,
      },
    );
  }

  /** Returns the user id, or null for a missing/malformed/expired/forged token. */
  async verifyAccessToken(token: string): Promise<string | null> {
    try {
      const payload = await this.jwt.verifyAsync<{ sub?: unknown }>(token, {
        secret: this.config.JWT_ACCESS_SECRET,
        algorithms: ['HS256'],
      });
      return typeof payload.sub === 'string' && payload.sub.length > 0 ? payload.sub : null;
    } catch {
      return null;
    }
  }

  /** A fresh opaque token; pass familyId to continue an existing family. */
  newRefreshToken(familyId: string = randomUUID()): NewRefreshToken {
    const raw = randomBytes(32).toString('base64url');
    return {
      raw,
      data: {
        familyId,
        tokenHash: hashRefreshToken(raw),
        expiresAt: new Date(Date.now() + REFRESH_TOKEN_TTL_MS),
      },
    };
  }

  async createRefreshToken(userId: string): Promise<string> {
    const token = this.newRefreshToken();
    await this.prisma.refreshToken.create({ data: { userId, ...token.data } });
    return token.raw;
  }

  /**
   * Atomically rotates a refresh token. A token that was just rotated may be
   * presented once more, in case the answer was lost (see `repeat`); any other
   * revoked token is reuse and revokes its family.
   */
  async rotate(raw: string): Promise<RotateResult> {
    const tokenHash = hashRefreshToken(raw);
    const now = new Date();

    const outcome = await this.prisma.$transaction(async (tx) => {
      let current = await tx.refreshToken.findUnique({ where: { tokenHash } });
      if (!current) return { kind: 'invalid' as const };

      if (!current.revokedAt) {
        if (current.expiresAt <= now) return { kind: 'invalid' as const };
        if (await this.claim(tx, current.id, now)) {
          const next = await this.issue(tx, current);
          await tx.refreshToken.update({
            where: { id: current.id },
            data: { replacedById: next.id },
          });
          return { kind: 'rotated' as const, userId: current.userId, raw: next.raw };
        }
        // Lost the race: read what the winner committed.
        current = await tx.refreshToken.findUnique({ where: { tokenHash } });
        if (!current) return { kind: 'invalid' as const };
      }
      return this.repeat(tx, current, now);
    });

    if (outcome.kind === 'rotated') {
      return { ok: true, userId: outcome.userId, refreshToken: outcome.raw };
    }
    if (outcome.kind === 'reuse') {
      // Outside the transaction so the revocation commits even though we reject.
      await this.revokeFamily(outcome.familyId, now);
    }
    return { ok: false };
  }

  /**
   * A revoked token presented again. Allowed only if it was revoked by rotation,
   * less than REFRESH_RETRY_MS ago, and its replacement is still unused: the
   * replacement is then revoked and a new one issued. Neither of the two can
   * qualify again, so whoever else holds one of them ends the family.
   */
  private async repeat(tx: Prisma.TransactionClient, presented: RefreshToken, now: Date) {
    const reuse = { kind: 'reuse' as const, familyId: presented.familyId };
    const { id, revokedAt, replacedById } = presented;
    if (!revokedAt || !replacedById) return reuse;
    if (now.getTime() - revokedAt.getTime() >= REFRESH_RETRY_MS) return reuse;

    // Spend the repeat before touching the replacement: concurrent repeats then
    // queue on the presented row, always locking the two rows in the same order.
    const spent = await tx.refreshToken.updateMany({
      where: { id, replacedById },
      data: { replacedById: null },
    });
    if (spent.count !== 1) return reuse;

    const replacement = await tx.refreshToken.findUnique({ where: { id: replacedById } });
    if (!replacement || replacement.expiresAt <= now) return reuse;
    // Fails if the replacement is, or has just been, used or revoked.
    if (!(await this.claim(tx, replacement.id, now))) return reuse;

    const next = await this.issue(tx, presented);
    return { kind: 'rotated' as const, userId: presented.userId, raw: next.raw };
  }

  /** Conditional revoke: the row lock makes a concurrent claim see count 0. */
  private async claim(tx: Prisma.TransactionClient, id: string, at: Date): Promise<boolean> {
    const claimed = await tx.refreshToken.updateMany({
      where: { id, revokedAt: null },
      data: { revokedAt: at },
    });
    return claimed.count === 1;
  }

  private async issue(
    tx: Prisma.TransactionClient,
    previous: RefreshToken,
  ): Promise<{ id: string; raw: string }> {
    const next = this.newRefreshToken(previous.familyId);
    const { id } = await tx.refreshToken.create({
      data: { userId: previous.userId, ...next.data },
    });
    return { id, raw: next.raw };
  }

  /** Revokes the presented token's whole family. Unknown tokens are ignored. */
  async revoke(raw: string): Promise<void> {
    const current = await this.prisma.refreshToken.findUnique({
      where: { tokenHash: hashRefreshToken(raw) },
      select: { familyId: true },
    });
    if (current) await this.revokeFamily(current.familyId, new Date());
  }

  private async revokeFamily(familyId: string, at: Date): Promise<void> {
    const live = { familyId, revokedAt: null };
    // One update misses a token that a rotation commits while it runs. A new
    // token needs a claim on a live one, so none can follow once none is live.
    do {
      await this.prisma.refreshToken.updateMany({ where: live, data: { revokedAt: at } });
    } while ((await this.prisma.refreshToken.count({ where: live })) > 0);
  }
}
