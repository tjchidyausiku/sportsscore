import { formatMatchCode, parseMatchCode } from '@ss/core';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useState } from 'react';
import { useOpenMatches, useScoring, useSession } from '@/AppProvider';
import { useI18n } from '@/i18n';
import { NoAccount } from '@/session/NoAccount';
import { ExpiredNotice } from '@/session/SignInPrompt';
import { Banner, Button, Screen, Text, TextField } from '@/ui';

/** What the server says about a code, in the words of this page. */
const REFUSED: Record<string, string> = {
  'scoring.badCode': 'scoring.badCode',
  'scoring.otherTeam': 'scoring.otherTeam',
};

/** That a code was not taken, and why. */
interface Problem {
  key: string;
  count?: number;
}

function problemOf(
  joined: 'unanswered' | 'broken' | { refused: string; retryAfter?: number },
): Problem {
  if (joined === 'unanswered') return { key: 'mobile.join.noAnswer' };
  if (joined === 'broken') return { key: 'mobile.join.broken' };
  const { refused, retryAfter } = joined;
  if (refused !== 'rate.limited') return { key: REFUSED[refused] ?? 'mobile.join.refused' };
  if (retryAfter === undefined) return { key: 'mobile.join.tooMany' };
  const count = Math.max(Math.ceil(retryAfter / 60), 1);
  return { key: count === 1 ? 'mobile.join.tooMany.one' : 'mobile.join.tooMany.many', count };
}

/**
 * Joins a match with a code, typed or from a link. A link only fills it in: whoever opened it
 * has to say so before they record for a team. Signed out, the page waits below the login.
 */
export function JoinMatch() {
  const { t } = useI18n();
  const router = useRouter();
  const { user } = useSession();
  const scoring = useScoring();
  const openMatches = useOpenMatches();
  const params = useLocalSearchParams<{ code?: string }>();
  const [typed, setTyped] = useState(() => {
    const code = parseMatchCode(params.code ?? '');
    return code === null ? '' : formatMatchCode(code);
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Problem | null>(null);

  async function submit(): Promise<void> {
    if (busy) return;
    if (!user) return router.navigate('/sign-in');
    const code = parseMatchCode(typed);
    if (code === null) return setError({ key: 'mobile.join.badShape' });
    setBusy(true);
    setError(null);
    const joined = await scoring.join(code);
    setBusy(false);
    if (typeof joined === 'string' || 'refused' in joined) return setError(problemOf(joined));
    const { orgId, fixtureId } = joined;
    // It may be below this page, and have given up.
    if (openMatches.isOpen(user.id, fixtureId)) {
      void openMatches.get(user.id, orgId, fixtureId).load();
    }
    router.dismissTo(`/scoring/${orgId}/${fixtureId}`);
  }

  return (
    <Screen>
      <ExpiredNotice />
      <Text muted>{t('mobile.join.intro')}</Text>
      {error && <Banner tone="error" text={t(error.key, { count: error.count ?? 0 })} />}
      <TextField
        label={t('mobile.join.code')}
        value={typed}
        onChangeText={(text) => {
          setTyped(text);
          setError(null);
        }}
        placeholder="ABCD-2345"
        autoCapitalize="characters"
        autoComplete="off"
        autoCorrect={false}
        spellCheck={false}
        maxLength={32}
        returnKeyType="go"
        onSubmitEditing={() => void submit()}
      />
      <Button
        label={t(user ? 'mobile.join.join' : 'mobile.join.logIn')}
        busy={busy}
        onPress={() => void submit()}
      />
      {!user && <NoAccount />}
    </Screen>
  );
}
