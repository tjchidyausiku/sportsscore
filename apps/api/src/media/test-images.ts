/** Images made on the fly for the media tests (excluded from the build). */
import { crc32 } from 'node:zlib';
import sharp, { type Sharp } from 'sharp';

export function solid(width: number, height: number, red = 200): Sharp {
  return sharp({ create: { width, height, channels: 3, background: { r: red, g: 30, b: 30 } } });
}

/** A tiny PNG whose header claims another size: a decompression bomb. */
export async function declaredSize(width: number, height: number): Promise<Buffer> {
  const png = await solid(1, 1).png().toBuffer();
  // Signature (8), IHDR length (4), "IHDR" (4), width, height, 5 more bytes, CRC.
  png.writeUInt32BE(width, 16);
  png.writeUInt32BE(height, 20);
  png.writeUInt32BE(crc32(png.subarray(12, 29)), 29);
  return png;
}
