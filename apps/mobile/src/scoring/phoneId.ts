import type { ScoringStore } from '@ss/scoring';
import { randomUUID } from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';
import type { KeyValue } from '@/db/key-value';

const KEY = 'scoringPhone';
const OPTIONS: SecureStore.SecureStoreOptions = {
  // As for the session: readable while the phone is locked, never copied to another phone.
  keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
};
/** For `purge`: also what is saved for matches that are still to come. */
const KEEP_NOTHING = -3650;

/**
 * This phone's id for scoring, by which the server knows who holds a match. The databases can
 * come from the backup of another phone, which may still be used: with one id for both, neither
 * would hear that the other has taken over. So the id is also in SecureStore, which no backup
 * brings to another phone. When the two differ, this phone gets an id of its own.
 *
 * The saved matches of the other phone then go, with the names in them, except those with
 * something unsent or refused. Sending the same operation from both phones is harmless.
 */
export async function openPhoneId(kv: KeyValue, store: ScoringStore): Promise<string> {
  let id = await kv.get<string>('deviceId');
  const marked = await kv.get<boolean>('deviceMarked');
  if (id !== null && marked) {
    let found: string | null;
    try {
      found = await SecureStore.getItemAsync(KEY, OPTIONS);
    } catch {
      // That says nothing. The next start looks again.
      return id;
    }
    if (found === id) return id;
    id = null;
  }
  if (id === null) {
    id = randomUUID();
    await kv.set('deviceId', id);
    if (marked) {
      try {
        await store.purge(null, KEEP_NOTHING);
      } catch {
        // Without the mark the next start takes it for a copy again, and deletes them.
        return id;
      }
    }
  }
  try {
    // Over that of an install before this one: iOS keeps it when the app is deleted.
    await SecureStore.setItemAsync(KEY, id, OPTIONS);
    // Only now does a missing one mean something.
    await kv.set('deviceMarked', true);
  } catch {
    // Tried again at the next start.
  }
  return id;
}
