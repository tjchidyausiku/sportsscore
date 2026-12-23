import { Controller, Get, Inject, Param, Res, StreamableFile, UseGuards } from '@nestjs/common';
import { isMediaKey } from '@ss/core';
import type { Response } from 'express';
import { notFound } from '../club/common';
import { RateLimitGuard } from '../public/rate-limit.guard';
import { MEDIA_STORE, type MediaStore } from './media-store';

const NOT_FOUND = 'media.notFound';
const IMAGE_HEADERS = {
  // A key's bytes never change (a new upload gets a new key), so cache for a year.
  'Cache-Control': 'public, max-age=31536000, immutable',
  'X-Content-Type-Options': 'nosniff',
};

/** Uploaded images, public by design (logos and crests). */
@Controller('public/media')
@UseGuards(RateLimitGuard)
export class MediaController {
  constructor(@Inject(MEDIA_STORE) private readonly store: MediaStore) {}

  @Get(':key')
  async get(
    @Param('key') key: string,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile> {
    res.setHeader('Cache-Control', 'no-store');
    const bytes = isMediaKey(key) ? await this.store.get(key) : null;
    if (!bytes) throw notFound(NOT_FOUND);
    res.set(IMAGE_HEADERS);
    return new StreamableFile(bytes, { type: 'image/webp', length: bytes.length });
  }
}
