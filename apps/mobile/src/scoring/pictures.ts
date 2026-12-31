import { releaseCapture } from 'react-native-view-shot';
import type { KeyValue } from '@/db/key-value';

/**
 * The files of the result pictures. Each is deleted once it was shared, but the app may end
 * before that.
 */

/** For `deletePictures`. */
export async function rememberPicture(kv: KeyValue, file: string): Promise<void> {
  try {
    await kv.set('pictures', [...((await kv.get<string[]>('pictures')) ?? []), file]);
  } catch {
    // The picture can be shared all the same.
  }
}

/** Deletes the pictures that were left behind when the app ended. For its start. */
export async function deletePictures(kv: KeyValue): Promise<void> {
  for (const file of (await kv.get<string[]>('pictures')) ?? []) releaseCapture(file);
  await kv.remove('pictures');
}
