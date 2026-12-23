import { BadRequestException } from '@nestjs/common';
import sharp from 'sharp';
import { processLogo } from './images';
import { declaredSize, solid } from './test-images';

const refuses = async (input: Buffer): Promise<void> => {
  const error: unknown = await processLogo(input).then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(BadRequestException);
  expect((error as BadRequestException).getResponse()).toEqual({ message: 'media.invalidImage' });
};

describe('processLogo', () => {
  it('shrinks a 2000×1000 PNG to 512×256 WebP', async () => {
    const out = await processLogo(await solid(2000, 1000).png().toBuffer());
    expect(await sharp(out).metadata()).toMatchObject({ format: 'webp', width: 512, height: 256 });
  });

  it.each(['png', 'jpeg', 'webp'] as const)(
    'accepts %s and does not enlarge it',
    async (format) => {
      const out = await processLogo(await solid(40, 20).toFormat(format).toBuffer());
      expect(await sharp(out).metadata()).toMatchObject({ format: 'webp', width: 40, height: 20 });
    },
  );

  it('keeps transparency', async () => {
    const clear = await sharp({
      create: { width: 8, height: 8, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } },
    })
      .png()
      .toBuffer();
    const { data, info } = await sharp(await processLogo(clear))
      .raw()
      .toBuffer({ resolveWithObject: true });
    expect(info.channels).toBe(4);
    expect(data[3]).toBe(0);
  });

  it('drops EXIF', async () => {
    const input = await solid(20, 10)
      .withExif({ IFD0: { Copyright: 'private note' } })
      .jpeg()
      .toBuffer();
    expect((await sharp(input).metadata()).exif).toBeDefined();
    const meta = await sharp(await processLogo(input)).metadata();
    expect(meta.exif).toBeUndefined();
    expect(meta.icc).toBeUndefined();
    expect(meta.xmp).toBeUndefined();
  });

  it('applies the EXIF orientation before dropping it', async () => {
    const sideways = await solid(100, 50).withMetadata({ orientation: 6 }).jpeg().toBuffer();
    const meta = await sharp(await processLogo(sideways)).metadata();
    expect(meta).toMatchObject({ width: 50, height: 100 });
    expect(meta.orientation).toBeUndefined();
  });

  it('keeps only the first frame of an animation', async () => {
    const frames = [await solid(16, 16).png().toBuffer(), await solid(16, 16, 9).png().toBuffer()];
    const animated = await sharp(frames, { join: { animated: true } })
      .webp()
      .toBuffer();
    expect((await sharp(animated).metadata()).pages).toBe(2);
    const meta = await sharp(await processLogo(animated), { animated: true }).metadata();
    expect(meta.pages ?? 1).toBe(1);
    expect(meta.height).toBe(16);
  });

  it('refuses what is not a PNG, JPEG or WebP inside', async () => {
    await refuses(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>'));
    await refuses(Buffer.from('just some text'));
    await refuses(await solid(10, 10).gif().toBuffer());
    await refuses(await solid(10, 10).tiff().toBuffer());
    await refuses(Buffer.alloc(0));
  });

  it.each(['png', 'jpeg', 'webp'] as const)('refuses a truncated %s', async (format) => {
    const whole = await solid(300, 300).toFormat(format).toBuffer();
    await refuses(whole.subarray(0, Math.floor(whole.length / 2)));
  });

  it('refuses a decompression bomb', async () => {
    await refuses(await declaredSize(30000, 30000));
    await refuses(await declaredSize(5001, 5000));
  });
});
