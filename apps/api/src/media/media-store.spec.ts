import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { DiskMediaStore } from './media-store';

describe('DiskMediaStore', () => {
  let root: string;
  let dir: string;
  let store: DiskMediaStore;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'ss-store-'));
    dir = join(root, 'not', 'yet');
    store = new DiskMediaStore(dir);
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it('creates its directory, writes, reads and deletes, leaving no temporary file', async () => {
    const key = `${randomUUID()}.webp`;
    await expect(store.get(key)).resolves.toBeNull();
    await store.put(key, Buffer.from('bytes'));
    await expect(readdir(dir)).resolves.toEqual([key]);
    await expect(readFile(join(dir, key), 'utf8')).resolves.toBe('bytes');
    await expect(store.get(key)).resolves.toEqual(Buffer.from('bytes'));
    await store.delete(key);
    await expect(store.get(key)).resolves.toBeNull();
    await expect(store.delete(key)).resolves.toBeUndefined();
  });

  it.each(['../.env', '..%2f.env', 'a.webp', `${randomUUID()}.png`, `x/${randomUUID()}.webp`, ''])(
    'refuses the key %j',
    async (key) => {
      await expect(store.put(key, Buffer.from('x'))).rejects.toThrow('media key');
      await expect(store.get(key)).rejects.toThrow('media key');
      await expect(store.delete(key)).rejects.toThrow('media key');
      await expect(readdir(root)).resolves.toEqual([]);
    },
  );
});
