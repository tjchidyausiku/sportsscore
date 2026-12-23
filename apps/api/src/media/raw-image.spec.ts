import { PassThrough } from 'node:stream';
import { readImageBody } from './raw-image.interceptor';

const status = (p: Promise<unknown>): Promise<unknown> =>
  p.then(
    () => 'read',
    (e: { getStatus(): number; getResponse(): unknown }) => [e.getStatus(), e.getResponse()],
  );

const INVALID = [400, { message: 'media.invalidImage' }];
const TOO_LARGE = [413, { message: 'media.tooLarge' }];

describe('readImageBody', () => {
  it('returns every byte up to 2 MB', async () => {
    const stream = new PassThrough();
    const read = readImageBody(stream);
    stream.write(Buffer.alloc(1024 * 1024, 1));
    stream.end(Buffer.alloc(1024 * 1024, 2));
    await expect(read).resolves.toHaveLength(2 * 1024 * 1024);
  });

  it('refuses one byte more', async () => {
    const stream = new PassThrough();
    const read = status(readImageBody(stream));
    stream.end(Buffer.alloc(2 * 1024 * 1024 + 1));
    await expect(read).resolves.toEqual(TOO_LARGE);
  });

  it('takes no more than 3 MB of a body that is too large', async () => {
    const stream = new PassThrough();
    const read = status(readImageBody(stream));
    const chunk = Buffer.alloc(1024 * 1024);
    // Slightly too large: all of it is taken, so that the sender gets the answer.
    for (let i = 0; i < 3; i++) stream.write(chunk);
    await expect(read).resolves.toEqual(TOO_LARGE);
    expect(stream.destroyed).toBe(false);
    stream.write('x');
    await new Promise((done) => stream.once('close', done));
    expect(stream.destroyed).toBe(true);
  });

  it('refuses an empty body', async () => {
    const stream = new PassThrough();
    const read = status(readImageBody(stream));
    stream.end();
    await expect(read).resolves.toEqual(INVALID);
  });

  it('refuses an aborted body, whether it breaks off during or before the read', async () => {
    const during = new PassThrough();
    const read = status(readImageBody(during));
    during.write('part');
    during.destroy();
    await expect(read).resolves.toEqual(INVALID);

    const before = new PassThrough();
    before.destroy();
    await expect(status(readImageBody(before))).resolves.toEqual(INVALID);
  });
});
