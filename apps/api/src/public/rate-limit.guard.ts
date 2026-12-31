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
import type { IncomingMessage } from 'node:http';
import { isIPv4, isIPv6 } from 'node:net';
import { CONFIG, type AppConfig } from '../config';
import type { AuthedRequest } from '../auth/current-user.decorator';
import { DeviceAuth } from '../devices/device-auth';
import { RedisService } from '../redis.service';

export const RATE_LIMITED = 'rate.limited';
const WINDOW_SECONDS = 60;
const HOUR_SECONDS = 60 * 60;
/** Attempts a minute to join a match with a code. This is what makes guessing one hopeless. */
const JOINS_PER_ACCOUNT = 10;
/**
 * An hour. Whole mobile networks share one address here, so a low limit would let one person
 * keep everybody else out. It only stops somebody who makes account after account.
 */
const JOINS_PER_ADDRESS = 600;
/**
 * All the phones of one address together may make this many times
 * PUBLIC_RATE_LIMIT: a mobile network puts thousands behind one, but registering
 * phone after phone must not lift the limit altogether.
 */
export const PHONE_ADDRESS_CEILING = 60;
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

/**
 * Who a request counts as that did not come through Express, such as a socket's:
 * the same as `address` below. `trustProxy` is TRUST_PROXY.
 */
export function clientOf(req: IncomingMessage, trustProxy: number): string {
  // From the nearest: each trusted proxy vouches for the address before it.
  const forwarded = String(req.headers['x-forwarded-for'] ?? '').split(',');
  const hops = [req.socket.remoteAddress, ...forwarded.map((a) => a.trim()).reverse()].filter(
    Boolean,
  );
  const ip = hops[Math.min(trustProxy, hops.length - 1)];
  return clientKey(ip) ?? clientKey(req.socket.remoteAddress) ?? 'unknown';
}

const digest = (value: string): Buffer => createHash('sha256').update(value).digest();

const address = (req: Request): string =>
  clientKey(req.ip) ?? clientKey(req.socket.remoteAddress) ?? 'unknown';

/**
 * Fixed windows counted in Redis. Without an answer from Redis requests are
 * allowed: public pages matter more.
 */
abstract class RedisLimit {
  protected readonly log: Logger;
  protected readonly prefix: string;
  private warnedAt = -Infinity;

  constructor(
    config: AppConfig,
    private readonly redis: RedisService,
  ) {
    this.log = new Logger(new.target.name);
    this.prefix = `${config.QUEUE_PREFIX}:rl`;
  }

  /**
   * Counts the request under `key` and refuses it with 429 once the window holds
   * more than `limit`. False when Redis could not count it.
   */
  protected async count(
    ctx: ExecutionContext,
    key: string,
    limit: number,
    windowSeconds: number,
  ): Promise<boolean> {
    const now = Date.now();
    const windowMs = windowSeconds * 1000;
    const window = Math.floor(now / windowMs);
    const count = await this.hit(`${this.prefix}:${key}:${window}`, windowSeconds, now);
    if (count === null) return false;
    if (count <= limit) return true;

    const retryAfter = Math.ceil(((window + 1) * windowMs - now) / 1000);
    ctx.switchToHttp().getResponse<Response>().setHeader('Retry-After', String(retryAfter));
    throw new HttpException({ message: RATE_LIMITED }, HttpStatus.TOO_MANY_REQUESTS);
  }

  /** Counts one request and returns the total, or null when Redis gave no usable answer in time. */
  private async hit(key: string, windowSeconds: number, now: number): Promise<number | null> {
    let timer: NodeJS.Timeout | undefined;
    try {
      const deadline = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error('Redis did not answer')), REDIS_DEADLINE_MS);
      });
      // One transaction: a counter can never be left without an expiry.
      const counted = this.redis.multi().incr(key).expire(key, windowSeconds).exec();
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

/**
 * PUBLIC_RATE_LIMIT requests a minute per client. A client is a phone that sends
 * its `x-device` credential, else the address. Put it before PublicSiteGuard, so
 * guessing at slugs is limited as well. Our own web server, which asks for every
 * visitor, sends INTERNAL_API_TOKEN and is not counted.
 */
@Injectable()
export class RateLimitGuard extends RedisLimit implements CanActivate {
  private readonly limit: number;
  private readonly token: Buffer | null;
  private deviceWarnedAt = -Infinity;

  constructor(
    @Inject(CONFIG) config: AppConfig,
    redis: RedisService,
    private readonly devices: DeviceAuth,
  ) {
    super(config, redis);
    this.limit = config.PUBLIC_RATE_LIMIT;
    this.token = config.INTERNAL_API_TOKEN ? digest(config.INTERNAL_API_TOKEN) : null;
  }

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest<Request>();
    if (this.isInternal(req.headers['x-internal-token'])) return true;

    // A phone that cannot be checked is just an address: it never fails a request.
    const device = await this.devices.verify(req.headers['x-device']).catch((err: unknown) => {
      this.warnUnchecked(err);
      return null;
    });
    if (device === null) {
      await this.count(ctx, address(req), this.limit, WINDOW_SECONDS);
    } else if (await this.count(ctx, `device:${device}`, this.limit, WINDOW_SECONDS)) {
      // Counted only once the phone is within its own limit.
      const ceiling = this.limit * PHONE_ADDRESS_CEILING;
      await this.count(ctx, `phones:${address(req)}`, ceiling, WINDOW_SECONDS);
    }
    return true;
  }

  /** Once a minute. Only the kind of error: its message could quote what was sent. */
  private warnUnchecked(err: unknown): void {
    const now = Date.now();
    if (now - this.deviceWarnedAt < WINDOW_SECONDS * 1000) return;
    this.deviceWarnedAt = now;
    const kind = err instanceof Error ? err.name : typeof err;
    const code = (err as { code?: unknown } | null)?.code;
    this.log.warn(
      `phones are limited by address, as they cannot be checked: ${kind}${typeof code === 'string' ? ` ${code}` : ''}`,
    );
  }

  private isInternal(header: string | string[] | undefined): boolean {
    if (this.token === null || typeof header !== 'string') return false;
    // Digests have one length, which timingSafeEqual needs and which hides the token's.
    return timingSafeEqual(digest(header), this.token);
  }
}

/** DEVICE_REGISTRATION_LIMIT new phones an hour per address. */
@Injectable()
export class RegistrationLimitGuard extends RedisLimit implements CanActivate {
  private readonly limit: number;

  constructor(@Inject(CONFIG) config: AppConfig, redis: RedisService) {
    super(config, redis);
    this.limit = config.DEVICE_REGISTRATION_LIMIT;
  }

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest<Request>();
    const key = `register:${address(req)}`;
    await this.count(ctx, key, this.limit, HOUR_SECONDS);
    return true;
  }
}

/**
 * Attempts to join a match, successful ones too: 10 a minute per account and 600 an hour per
 * address. Use it after JwtGuard.
 */
@Injectable()
export class JoinLimitGuard extends RedisLimit implements CanActivate {
  constructor(@Inject(CONFIG) config: AppConfig, redis: RedisService) {
    super(config, redis);
  }

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest<AuthedRequest>();
    if (!req.user) throw new Error('JoinLimitGuard must run after JwtGuard');
    await this.count(ctx, `join:user:${req.user.id}`, JOINS_PER_ACCOUNT, WINDOW_SECONDS);
    await this.count(ctx, `join:${address(req)}`, JOINS_PER_ADDRESS, HOUR_SECONDS);
    return true;
  }
}
