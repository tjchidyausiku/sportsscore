import { ConflictException, Injectable, UnauthorizedException } from '@nestjs/common';
import { DEFAULT_LOCALE } from '@ss/i18n';
import { Prisma, type Role } from '@ss/db';
import * as argon2 from 'argon2';
import { randomBytes } from 'node:crypto';
import { PrismaService } from '../prisma.service';
import type { LoginDto, RegisterDto } from './dto';
import { normaliseEmail } from './email';
import { TokensService } from './tokens.service';

export interface PublicUser {
  id: string;
  email: string;
  displayName: string;
  locale: string;
}

export interface AuthResult {
  user: PublicUser;
  accessToken: string;
  refreshToken: string;
}

export interface TokenPair {
  accessToken: string;
  refreshToken: string;
}

export interface Me extends PublicUser {
  memberships: { organisationId: string; role: Role }[];
}

const ARGON2_OPTIONS = { type: argon2.argon2id } as const;

/** Explicit public shape: never spread a User row into a response. */
const PUBLIC_USER_SELECT = { id: true, email: true, displayName: true, locale: true } as const;

const INVALID_CREDENTIALS = { message: 'auth.invalidCredentials' };
const INVALID_REFRESH = { message: 'auth.invalidRefreshToken' };

function toPublicUser(u: PublicUser): PublicUser {
  return { id: u.id, email: u.email, displayName: u.displayName, locale: u.locale };
}

@Injectable()
export class AuthService {
  /** Verified against for unknown emails so login timing doesn't reveal them. */
  private dummyHash?: Promise<string>;

  constructor(
    private readonly prisma: PrismaService,
    private readonly tokens: TokensService,
  ) {}

  async register(dto: RegisterDto): Promise<AuthResult> {
    const passwordHash = await argon2.hash(dto.password, ARGON2_OPTIONS);
    const refresh = this.tokens.newRefreshToken();
    let user: PublicUser;
    try {
      // The unique index on email is the guard; no racy pre-check.
      user = await this.prisma.user.create({
        data: {
          email: normaliseEmail(dto.email),
          passwordHash,
          displayName: dto.displayName,
          locale: dto.locale ?? DEFAULT_LOCALE,
          refreshTokens: { create: refresh.data },
        },
        select: PUBLIC_USER_SELECT,
      });
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        throw new ConflictException({ message: 'auth.emailTaken' });
      }
      throw err;
    }
    return {
      user: toPublicUser(user),
      accessToken: await this.tokens.signAccessToken(user.id),
      refreshToken: refresh.raw,
    };
  }

  async login(dto: LoginDto): Promise<AuthResult> {
    const found = await this.prisma.user.findUnique({
      where: { email: normaliseEmail(dto.email) },
      select: { ...PUBLIC_USER_SELECT, passwordHash: true },
    });
    if (!found) {
      await argon2.verify(await this.getDummyHash(), dto.password).catch(() => false);
      throw new UnauthorizedException(INVALID_CREDENTIALS);
    }
    const ok = await argon2.verify(found.passwordHash, dto.password).catch(() => false);
    if (!ok) throw new UnauthorizedException(INVALID_CREDENTIALS);

    return {
      user: toPublicUser(found),
      accessToken: await this.tokens.signAccessToken(found.id),
      refreshToken: await this.tokens.createRefreshToken(found.id),
    };
  }

  async refresh(refreshToken: string): Promise<TokenPair> {
    const result = await this.tokens.rotate(refreshToken);
    if (!result.ok) throw new UnauthorizedException(INVALID_REFRESH);
    return {
      accessToken: await this.tokens.signAccessToken(result.userId),
      refreshToken: result.refreshToken,
    };
  }

  logout(refreshToken: string): Promise<void> {
    return this.tokens.revoke(refreshToken);
  }

  async me(userId: string): Promise<Me> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        ...PUBLIC_USER_SELECT,
        memberships: {
          select: { organisationId: true, role: true },
          orderBy: { createdAt: 'asc' },
        },
      },
    });
    if (!user) throw new UnauthorizedException({ message: 'auth.unauthorized' });
    return {
      ...toPublicUser(user),
      memberships: user.memberships.map((m) => ({
        organisationId: m.organisationId,
        role: m.role,
      })),
    };
  }

  private getDummyHash(): Promise<string> {
    this.dummyHash ??= argon2.hash(randomBytes(32).toString('hex'), ARGON2_OPTIONS);
    return this.dummyHash;
  }
}
