import { CanActivate, ExecutionContext, Injectable, UnauthorizedException } from '@nestjs/common';
import { PrismaService } from '../prisma.service';
import type { AuthedRequest } from './current-user.decorator';
import { TokensService } from './tokens.service';

const UNAUTHORIZED = { message: 'auth.unauthorized' };

/** Requires a valid Bearer access token for a user that still exists. */
@Injectable()
export class JwtGuard implements CanActivate {
  constructor(
    private readonly tokens: TokensService,
    private readonly prisma: PrismaService,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest<AuthedRequest>();
    const header = req.headers.authorization;
    const match = typeof header === 'string' ? /^Bearer ([^\s]+)$/.exec(header) : null;
    if (!match?.[1]) throw new UnauthorizedException(UNAUTHORIZED);

    const userId = await this.tokens.verifyAccessToken(match[1]);
    if (!userId) throw new UnauthorizedException(UNAUTHORIZED);

    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { id: true } });
    if (!user) throw new UnauthorizedException(UNAUTHORIZED);

    req.user = { id: user.id };
    return true;
  }
}
