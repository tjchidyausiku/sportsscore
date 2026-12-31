import { isSignOffName } from '@ss/scoring';
import { SIGN_OFF_ROLES, type SignOffRole } from '@ss/sdk';
import { useRouter } from 'expo-router';
import { useState } from 'react';
import { AccessibilityInfo, View } from 'react-native';
import { useI18n } from '@/i18n';
import { matchScreen } from '@/scoring/MatchGate';
import { MatchNotices } from '@/scoring/MatchNotices';
import { canSign, maySign, standingOf } from '@/scoring/report';
import { appointedReferee } from '@/scoring/RefereeStep';
import { ReviewPage } from '@/scoring/ReviewPage';
import { useMatch, type MatchView } from '@/scoring/useMatch';
import { useOnce } from '@/scoring/useOnce';
import { useWords, type Words } from '@/scoring/words';
import { usePalette } from '@/theme';
import { Banner, Button, Icon, ListRow, Screen, Text, TextField } from '@/ui';

export default matchScreen(SignOff);

/**
 * Where the captains and the referee confirm the result, one after the other, on the one phone
 * that recorded the match. Two teams check and sign it with their accounts instead.
 */
function SignOff({ fixtureId }: { fixtureId: string }) {
  const { t } = useI18n();
  const router = useRouter();
  const view = useMatch(fixtureId);
  const words = useWords(view);
  const { match, closure, pack, seat } = view;
  if (match.twoTeam) return <ReviewPage view={view} words={words} />;
  return (
    <Screen>
      <MatchNotices view={view} closed={closure === 'role'} />
      {match.status !== 'COMPLETED' ? (
        <Banner tone="warning" text={t('mobile.signOff.notYet')} />
      ) : closure === 'role' ? null : canSign(standingOf(view), view) ? (
        <Form view={view} words={words} />
      ) : maySign(view) ? (
        <Banner tone="warning" text={t('mobile.signOff.notOfficial')} />
      ) : (
        // With names of theirs on this phone, the notice above says it.
        seat.strandedOf('signOffs') === 0 && (
          <Banner tone="info" text={t('mobile.signOff.notYou')} />
        )
      )}
      <Button
        kind="secondary"
        label={t('mobile.signOff.back')}
        onPress={() =>
          router.canGoBack()
            ? router.back()
            : router.replace(`/scoring/${pack.orgId}/${fixtureId}/report`)
        }
      />
    </Screen>
  );
}

function Form({ view, words }: { view: MatchView; words: Words }) {
  const { t } = useI18n();
  const c = usePalette();
  const once = useOnce();
  const { match, act, pack } = view;
  const [role, setRole] = useState<SignOffRole | null>(null);
  /** What was typed for each role, so that nobody signs with the name of another one. */
  const [typed, setTyped] = useState<Partial<Record<SignOffRole | 'none', string>>>({});
  const own = typed[role ?? 'none'];
  const name = own ?? (role === 'REFEREE' ? appointedReferee(view) : null) ?? '';
  const setName = (text: string | undefined) =>
    setTyped((all) => ({ ...all, [role ?? 'none']: text }));

  function choose(of: SignOffRole): void {
    // A name that was typed before anybody was chosen is for this one.
    if (role === null) {
      setTyped(({ none, ...all }) => (none ? { ...all, [of]: none } : all));
    }
    setRole(of);
  }
  const [error, setError] = useState<string | null>(null);

  async function sign(): Promise<void> {
    if (role === null) return setError(t('mobile.signOff.needsRole'));
    if (!isSignOffName(name)) return setError(t('mobile.signOff.needsName'));
    setError(null);
    // What the statement on screen says.
    const { home: homeScore, away: awayScore } = match.score;
    const signed = await once(
      'signOff',
      () => act({ kind: 'signOff', role, name: name.trim(), homeScore, awayScore }),
      (err) => setError(words.failure(err)),
    );
    if (signed !== true) return;
    AccessibilityInfo.announceForAccessibility(
      t('mobile.signOff.done', { role: words.role(role), name: name.trim() }),
    );
    // For the next one.
    setName(undefined);
    setRole(null);
  }

  const needed = (of: SignOffRole) =>
    of === 'REFEREE' && pack.state.refereeMustSign ? t('mobile.signOff.mustSign') : undefined;
  return (
    <>
      <Text>{t('mobile.signOff.intro')}</Text>
      <View accessibilityRole="radiogroup">
        {SIGN_OFF_ROLES.map((of) => {
          const signed = match.signOffs.find((s) => s.role === of);
          return (
            <ListRow
              key={of}
              title={words.role(of)}
              subtitle={signed ? t('mobile.signOff.signed', { name: signed.name }) : needed(of)}
              checked={role === of}
              onPress={() => choose(of)}
              trailing={role === of && <Icon name="checkmark" color={c.link} />}
            />
          );
        })}
      </View>
      <TextField
        label={t('mobile.signOff.name')}
        value={name}
        onChangeText={setName}
        maxLength={120}
        autoCapitalize="words"
        autoComplete="off"
        autoCorrect={false}
        importantForAutofill="no"
        textContentType="none"
      />
      <Text kind="strong">{t('mobile.signOff.statement', { score: words.score })}</Text>
      <Text muted>{t('mobile.signOff.privacy')}</Text>
      {error && <Banner tone="error" text={error} />}
      <Button label={t('mobile.signOff.button')} onPress={() => void sign()} />
    </>
  );
}
