import {
  CanActivate,
  ExecutionContext,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  Logger,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { createHash, timingSafeEqual } from 'node:crypto';
import { isIPv4, isIPv6 } from 'node:net';
import { CONFIG, type AppConfig } from '../config';
import { RedisService } from '../redis.service';

const RATE_LIMITED = 'rate.limited';
const WINDOW_SECONDS = 60;
/** How long a request waits for Redis before it is simply allowed. */
const REDIS_DEADLINE_MS = 250;

/** The eight 16-bit groups of a valid IPv6 address. */
function ipv6Groups(address: string): number[] {
  // The URL parser writes every spelling the same way: lower case, `::`, no dotted part.
  const canonical = new URL(`http://[${address}]`).hostname.slice(1, -1);
  const [head = '', tail] = canonical.split('::');
  const parse = (part: string): number[] =>
    part === '' ? [] : part.split(':').map((group) => parseInt(group, 16));
  const left = parse(head);
  if (tail === undefined) return left;
  const right = parse(tail);
  return [...left, ...Array<number>(8 - left.length - right.length).fill(0), ...right];
}

/**
 * Who an address counts as: an IPv4 address itself (also when mapped into IPv6),
 * and an IPv6 address its /64, since one subscriber holds a whole /64. Null when
 * it is not an address, which a proxy's header could hold.
 */
export function clientKey(address: string | undefined): string | null {
  const ip = (address ?? '').replace(/%[\w.-]*$/, '');
  if (isIPv4(ip)) return ip;
  if (!isIPv6(ip)) return null;
  const groups = ipv6Groups(ip);
  if (groups.slice(0, 5).every((g) => g === 0) && groups[5] === 0xffff) {
    return groups
      .slice(6)
      .flatMap((g) => [g >> 8, g & 0xff])
      .join('.');
  }
  return `${groups
    .slice(0, 4)
    .map((g) => g.toString(16))
    .join(':')}::/64`;
}

const digest = (value: string): Buffer => createHash('sha256').update(value).digest();

/**
 * PUBLIC_RATE_LIMIT requests a minute per client, counted in Redis. Put it before
 * PublicSiteGuard, so guessing at slugs is limited as well. Our own web server,
 * which asks for every visitor, sends INTERNAL_API_TOKEN and is not counted.
 * Without an answer from Redis requests are allowed: public pages matter more.
 */
@Injectable()
export class RateLimitGuard implements CanActivate {
  private readonly log = new Logger(RateLimitGuard.name);
  private readonly limit: number;
  private readonly prefix: string;
  private readonly token: Buffer | null;
  private warnedAt = -Infinity;

  constructor(
    @Inject(CONFIG) config: AppConfig,
    private readonly redis: RedisService,
  ) {
    this.limit = config.PUBLIC_RATE_LIMIT;
    this.prefix = `${config.QUEUE_PREFIX}:rl`;
    this.token = config.INTERNAL_API_TOKEN ? digest(config.INTERNAL_API_TOKEN) : null;
  }

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest<Request>();
    if (this.isInternal(req.headers['x-internal-token'])) return true;

    const now = Date.now();
    const windowMs = WINDOW_SECONDS * 1000;
    const window = Math.floor(now / windowMs);
    const client = clientKey(req.ip) ?? clientKey(req.socket.remoteAddress) ?? 'unknown';
    const count = await this.hit(`${this.prefix}:${client}:${window}`, now);
    if (count === null || count <= this.limit) return true;

    const retryAfter = Math.ceil(((window + 1) * windowMs - now) / 1000);
    ctx.switchToHttp().getResponse<Response>().setHeader('Retry-After', String(retryAfter));
    throw new HttpException({ message: RATE_LIMITED }, HttpStatus.TOO_MANY_REQUESTS);
  }

  private isInternal(header: string | string[] | undefined): boolean {
    if (this.token === null || typeof header !== 'string') return false;
    // Digests have one length, which timingSafeEqual needs and which hides the token's.
    return timingSafeEqual(digest(header), this.token);
  }

  /** Counts one request and returns the total, or null when Redis gave no usable answer in time. */
  private async hit(key: string, now: number): Promise<number | null> {
    let timer: NodeJS.Timeout | undefined;
    try {
      const deadline = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error('Redis did not answer')), REDIS_DEADLINE_MS);
      });
      // One transaction: a counter can never be left without an expiry.
      const counted = this.redis.multi().incr(key).expire(key, WINDOW_SECONDS).exec();
      const [error, count] = (await Promise.race([counted, deadline]))?.[0] ?? [];
      if (error) throw error;
      if (typeof count !== 'number') throw new Error('Redis returned no count');
      return count;
    } catch (err) {
      // Once a minute, not once a request.
      if (now - this.warnedAt >= WINDOW_SECONDS * 1000) {
        this.warnedAt = now;
        this.log.warn(
          `public requests are not rate limited: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
      return null;
    } finally {
      clearTimeout(timer);
    }
  }
}
