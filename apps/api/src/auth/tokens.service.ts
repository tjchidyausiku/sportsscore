import { Inject, Injectable } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import type { Prisma, RefreshToken } from '@ss/db';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { CONFIG, type AppConfig } from '../config';
import { PrismaService } from '../prisma.service';

export const ACCESS_TOKEN_TTL_SECONDS = 15 * 60;
export const REFRESH_TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000;
/**
 * How long after its first rotation a token may be presented again, in case the
 * answer was lost. Long enough for a match without a signal.
 */
export const REFRESH_RETRY_MS = 4 * 60 * 60_000;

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
   * Atomically rotates a refresh token. A rotated token may be presented again
   * while its answer may have been lost (see `supersede`); any other revoked
   * token is reuse and revokes its family.
   *
   * Locks the presented token first, then its replacement, so requests with the
   * same token run one after another and none can deadlock.
   */
  async rotate(raw: string): Promise<RotateResult> {
    const tokenHash = hashRefreshToken(raw);

    const outcome = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM "RefreshToken" WHERE "tokenHash" = ${tokenHash} FOR UPDATE`;
      // Read only now: whoever held the lock may have changed it.
      const presented = await tx.refreshToken.findUnique({ where: { tokenHash } });
      if (!presented) return { kind: 'invalid' as const };

      const now = new Date();
      if (!presented.revokedAt) {
        if (presented.expiresAt <= now) return { kind: 'invalid' as const };
      } else if (!(await this.supersede(tx, presented, now))) {
        return { kind: 'reuse' as const, familyId: presented.familyId };
      }

      const next = await this.issue(tx, presented);
      await tx.refreshToken.update({
        where: { id: presented.id },
        // The first rotation's time stays, so repeats do not extend the window.
        data: { revokedAt: presented.revokedAt ?? now, replacedById: next.id },
      });
      return { kind: 'rotated' as const, userId: presented.userId, raw: next.raw };
    });

    if (outcome.kind === 'rotated') {
      return { ok: true, userId: outcome.userId, refreshToken: outcome.raw };
    }
    if (outcome.kind === 'reuse') {
      // Outside the transaction so the revocation commits even though we reject.
      await this.revokeFamily(outcome.familyId, new Date());
    }
    return { ok: false };
  }

  /**
   * Revokes the unused replacement of a token that is presented again, so that
   * another can be issued. False if that is not allowed: the token must have been
   * revoked by rotation less than REFRESH_RETRY_MS ago and not have expired, and
   * its replacement must never have been used, revoked or expired. A superseded
   * one gets no replacement of its own, so whoever presents it ends the family.
   */
  private async supersede(
    tx: Prisma.TransactionClient,
    { revokedAt, replacedById, expiresAt }: RefreshToken,
    now: Date,
  ): Promise<boolean> {
    if (!revokedAt || !replacedById || expiresAt <= now) return false;
    if (now.getTime() - revokedAt.getTime() >= REFRESH_RETRY_MS) return false;
    // Conditional: waits for a use or a sign-out that is running, then sees it.
    const superseded = await tx.refreshToken.updateMany({
      where: { id: replacedById, revokedAt: null, expiresAt: { gt: now } },
      data: { revokedAt: now },
    });
    return superseded.count === 1;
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
    // token takes the place of a live one, so none can follow once none is live.
    do {
      await this.prisma.refreshToken.updateMany({ where: live, data: { revokedAt: at } });
    } while ((await this.prisma.refreshToken.count({ where: live })) > 0);
  }
}
