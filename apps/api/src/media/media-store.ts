import { isMediaKey } from '@ss/core';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

/** Where uploaded images live. Keys are `<uuid>.webp` and their bytes never change. */
export interface MediaStore {
  put(key: string, bytes: Buffer): Promise<void>;
  /** null when there is nothing under the key. */
  get(key: string): Promise<Buffer | null>;
  /** Deleting a missing key is not an error. */
  delete(key: string): Promise<void>;
}

export const MEDIA_STORE = Symbol('MEDIA_STORE');

/** One directory on the API server's disk, created on first use. */
export class DiskMediaStore implements MediaStore {
  constructor(private readonly dir: string) {}

  /** A key is a file name: anything but `<uuid>.webp` could reach outside the directory. */
  private path(key: string): string {
    if (!isMediaKey(key)) throw new Error('Invalid media key');
    return join(this.dir, key);
  }

  /** Written beside the target and renamed, so a half-written file is never served. */
  async put(key: string, bytes: Buffer): Promise<void> {
    const target = this.path(key);
    const temporary = join(this.dir, `.${randomUUID()}.tmp`);
    await mkdir(this.dir, { recursive: true });
    try {
      await writeFile(temporary, bytes);
      await rename(temporary, target);
    } catch (err) {
      await rm(temporary, { force: true });
      throw err;
    }
  }

  async get(key: string): Promise<Buffer | null> {
    const path = this.path(key);
    try {
      return await readFile(path);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw err;
    }
  }

  async delete(key: string): Promise<void> {
    await rm(this.path(key), { force: true });
  }
}
