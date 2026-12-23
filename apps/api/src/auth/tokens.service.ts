import { Inject, Injectable } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { CONFIG, type AppConfig } from '../config';
import { PrismaService } from '../prisma.service';

export const ACCESS_TOKEN_TTL_SECONDS = 15 * 60;
export const REFRESH_TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000;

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
   * Atomically rotates a refresh token. Presenting a token that is already
   * revoked (reuse, or losing a concurrent rotation race) revokes its family.
   */
  async rotate(raw: string): Promise<RotateResult> {
    const tokenHash = hashRefreshToken(raw);
    const now = new Date();

    const outcome = await this.prisma.$transaction(async (tx) => {
      const current = await tx.refreshToken.findUnique({ where: { tokenHash } });
      if (!current) return { kind: 'invalid' as const };
      if (current.revokedAt) return { kind: 'reuse' as const, familyId: current.familyId };
      if (current.expiresAt <= now) return { kind: 'invalid' as const };

      // Conditional claim: the row lock makes a concurrent rotation see count 0.
      const claimed = await tx.refreshToken.updateMany({
        where: { id: current.id, revokedAt: null },
        data: { revokedAt: now },
      });
      if (claimed.count !== 1) return { kind: 'reuse' as const, familyId: current.familyId };

      const next = this.newRefreshToken(current.familyId);
      const created = await tx.refreshToken.create({
        data: { userId: current.userId, ...next.data },
      });
      await tx.refreshToken.update({
        where: { id: current.id },
        data: { replacedById: created.id },
      });
      return { kind: 'rotated' as const, userId: current.userId, raw: next.raw };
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

  /** Revokes the presented token's whole family. Unknown tokens are ignored. */
  async revoke(raw: string): Promise<void> {
    const current = await this.prisma.refreshToken.findUnique({
      where: { tokenHash: hashRefreshToken(raw) },
      select: { familyId: true },
    });
    if (current) await this.revokeFamily(current.familyId, new Date());
  }

  private async revokeFamily(familyId: string, at: Date): Promise<void> {
    await this.prisma.refreshToken.updateMany({
      where: { familyId, revokedAt: null },
      data: { revokedAt: at },
    });
  }
}
