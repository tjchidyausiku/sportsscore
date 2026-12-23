import { BadRequestException } from '@nestjs/common';
import sharp from 'sharp';

const MAX_PIXELS = 25_000_000;
const MAX_SIDE = 512;
const FORMATS: ReadonlySet<string> = new Set(['png', 'jpeg', 'webp']);

export function invalidImage(): BadRequestException {
  return new BadRequestException({ message: 'media.invalidImage' });
}

/**
 * The first bytes of a PNG, JPEG or WebP. Checked first so no other decoder
 * (SVG, TIFF, ...) ever runs on an upload.
 */
function looksSupported(input: Buffer): boolean {
  const hex = input.subarray(0, 12).toString('hex');
  return (
    hex.startsWith('89504e470d0a1a0a') ||
    hex.startsWith('ffd8ff') ||
    (hex.startsWith('52494646') && hex.slice(16) === '57454250')
  );
}

/**
 * An upload as we store it: WebP, at most 512×512 with the aspect ratio and any
 * transparency kept, turned the right way up and without metadata. Only the
 * first frame of an animation is read.
 */
export async function processLogo(input: Buffer): Promise<Buffer> {
  if (!looksSupported(input)) throw invalidImage();
  try {
    // 'error', not the default 'warning': phone JPEGs often carry harmless warnings.
    const image = sharp(input, { limitInputPixels: MAX_PIXELS, failOn: 'error' });
    // Reads the header only: the size is refused before any pixel is decoded.
    const { format, width = 0, height = 0 } = await image.metadata();
    if (!FORMATS.has(format ?? '') || width * height > MAX_PIXELS) throw invalidImage();
    return await image
      .autoOrient()
      .resize(MAX_SIDE, MAX_SIDE, { fit: 'inside', withoutEnlargement: true })
      .webp()
      .toBuffer();
  } catch {
    throw invalidImage();
  }
}
