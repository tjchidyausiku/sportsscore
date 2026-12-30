import { openStore, type ScoringStore } from '@ss/scoring';
import { randomUUID } from 'expo-crypto';
import { openDatabaseAsync } from 'expo-sqlite';
import { apiUrl, projectId } from './config';
import { openKeyValue, type KeyValue } from './db/key-value';
import { openFan, type Fan } from './fan/fan';
import type { LanguageChoice } from './i18n';
import { createOpenMatches, mayScoreIn, type OpenMatches } from './scoring/openMatch';
import { deletePictures } from './scoring/pictures';
import { createSender, type Sender } from './scoring/sender';
import { createScoringSync, type ScoringSync } from './scoring/sync';
import { createSession, type Session } from './session/session';

export interface Booted {
  store: ScoringStore;
  kv: KeyValue;
  session: Session;
  scoring: ScoringSync;
  openMatches: OpenMatches;
  sender: Sender;
  fan: Fan;
  language: LanguageChoice;
}

/**
 * All that has to be ready before the first screen. Needs no connection. Rejects when a
 * database cannot be opened.
 *
 * There are two, because nothing else may write on the scoring store's connection: what is
 * sent while one of its transactions is open would be lost with it.
 */
export async function boot(): Promise<Booted> {
  const store = await openStore(await openDatabaseAsync('scoring.db'), { newId: randomUUID });
  const db = await openDatabaseAsync('app.db');
  const kv = await openKeyValue(db);
  // Nothing waits for it, and what fails is tried at the next start.
  void deletePictures(kv).catch(() => {});
  let deviceId = await kv.get<string>('deviceId');
  if (deviceId === null) {
    deviceId = randomUUID();
    await kv.set('deviceId', deviceId);
  }
  const baseUrl = apiUrl();
  const session = createSession({ store, kv, baseUrl });
  await session.restore();
  const scoring = createScoringSync({ session, store, baseUrl, deviceId });
  const openMatches = createOpenMatches({
    store,
    scoring,
    mayScore: (orgId) => mayScoreIn(session.state().orgs, orgId),
  });
  return {
    store,
    kv,
    session,
    scoring,
    openMatches,
    sender: createSender({ session, scoring, openMatches }),
    fan: await openFan({ db, kv, baseUrl, projectId: projectId() }),
    language: (await kv.get<LanguageChoice>('language')) ?? 'system',
  };
}
