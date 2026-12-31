import { Injectable } from '@nestjs/common';
import { createHash, timingSafeEqual } from 'node:crypto';
import { PrismaService } from '../prisma.service';

/** How long a credential that passed is not looked up again. */
export const REMEMBER_MS = 60_000;
/** How many are remembered at most; then the oldest goes. */
export const MAX_REMEMBERED = 10_000;
/** `lastSeenAt` is written no more often than this. */
export const SEEN_EVERY_MS = 60 * 60_000;

/** `<deviceId>.<secret>`; the secret is 32 bytes in base64url. */
const CREDENTIAL = /^([A-Za-z0-9_-]{1,64})\.([A-Za-z0-9_-]{43})$/;

export function hashSecret(secret: string): string {
  return createHash('sha256').update(secret, 'utf8').digest('hex');
}

/**
 * Who a phone is, from its `x-device` header. Phones are anonymous: this says
 * nothing about a user. Never log the header.
 */
@Injectable()
export class DeviceAuth {
  /** By the hash of the whole credential, so a wrong secret cannot touch the right one. */
  private readonly remembered = new Map<string, { deviceId: string; until: number }>();
  private forgotten = 0;

  constructor(private readonly prisma: PrismaService) {}

  /** The device id, or null for a missing, malformed or wrong credential. */
  async verify(header: unknown): Promise<string | null> {
    if (typeof header !== 'string') return null;
    const match = CREDENTIAL.exec(header);
    if (!match) return null;
    const [, deviceId = '', secret = ''] = match;

    const now = Date.now();
    const key = hashSecret(header);
    const known = this.remembered.get(key);
    if (known && known.until > now) return known.deviceId;
    this.remembered.delete(key);

    const forgotten = this.forgotten;
    const device = await this.prisma.device.findUnique({
      where: { id: deviceId },
      select: { secretHash: true, lastSeenAt: true },
    });
    // Both are SHA-256 in hex, so of one length.
    if (
      !device ||
      !timingSafeEqual(Buffer.from(hashSecret(secret)), Buffer.from(device.secretHash))
    )
      return null;
    if (now - device.lastSeenAt.getTime() >= SEEN_EVERY_MS) await this.seen(deviceId, now);

    // A phone deleted while we looked must not be remembered.
    if (forgotten === this.forgotten) {
      if (this.remembered.size >= MAX_REMEMBERED) {
        const [oldest] = this.remembered.keys();
        if (oldest !== undefined) this.remembered.delete(oldest);
      }
      this.remembered.set(key, { deviceId, until: now + REMEMBER_MS });
    }
    return deviceId;
  }

  /** Call when a phone is deleted. Other processes forget it within REMEMBER_MS. */
  forget(deviceId: string): void {
    this.forgotten += 1;
    for (const [key, entry] of this.remembered) {
      if (entry.deviceId === deviceId) this.remembered.delete(key);
    }
  }

  private async seen(deviceId: string, now: number): Promise<void> {
    // Only bookkeeping: it never fails the request.
    await this.prisma.device
      .updateMany({
        where: { id: deviceId, lastSeenAt: { lte: new Date(now - SEEN_EVERY_MS) } },
        data: { lastSeenAt: new Date(now) },
      })
      .catch(() => undefined);
  }
}
