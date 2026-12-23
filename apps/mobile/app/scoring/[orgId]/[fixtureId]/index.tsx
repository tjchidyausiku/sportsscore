import type { StoredPack } from '@ss/scoring';
import { ApiError } from '@ss/sdk';
import { localParts } from '@ss/core';
import { useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, View } from 'react-native';
import { useScoring, useSession, useStore } from '@/AppProvider';
import { useI18n, writeDate } from '@/i18n';
import { SignInPrompt } from '@/session/SignInPrompt';
import { usePalette } from '@/theme';
import { Banner, Empty, ListRow, Screen, TeamBadge, Text } from '@/ui';

export default function MatchScreen() {
  const { user } = useSession();
  const { orgId, fixtureId } = useLocalSearchParams<{ orgId: string; fixtureId: string }>();
  return user ? (
    <Match key={fixtureId} userId={user.id} orgId={orgId} fixtureId={fixtureId} />
  ) : (
    <SignInPrompt />
  );
}

/** The match as it is on this phone. Opening it with a connection keeps it for later. */
function Match(props: { userId: string; orgId: string; fixtureId: string }) {
  const { userId, orgId, fixtureId } = props;
  const { t, locale } = useI18n();
  const c = usePalette();
  const store = useStore();
  const { savePack } = useScoring();
  const [pack, setPack] = useState<StoredPack | null>(null);
  const [failure, setFailure] = useState<'offline' | 'forbidden' | null>(null);

  const load = useCallback(async () => {
    setFailure(null);
    // Another user of this phone may have matches here too.
    const read = async () =>
      setPack((await store.packs(userId)).find((p) => p.fixture.id === fixtureId) ?? null);
    await read();
    try {
      await savePack(orgId, fixtureId);
      await read();
    } catch (err) {
      const refused = err instanceof ApiError && (err.status === 403 || err.status === 404);
      setFailure(refused ? 'forbidden' : 'offline');
    }
  }, [store, savePack, userId, orgId, fixtureId]);
  useEffect(() => void load(), [load]);

  if (!pack) {
    return (
      <Screen>
        {failure === null ? (
          <ActivityIndicator
            size="large"
            color={c.link}
            accessibilityLabel={t('mobile.working')}
            style={{ padding: 48 }}
          />
        ) : failure === 'forbidden' ? (
          <Banner tone="error" text={t('mobile.match.forbidden')} />
        ) : (
          <Empty
            icon="cloud-offline-outline"
            title={t('mobile.match.notSaved')}
            text={t('mobile.match.notSavedText')}
            action={{ label: t('mobile.tryAgain'), onPress: () => void load() }}
          />
        )}
      </Screen>
    );
  }

  const { fixture, timezone, squads } = pack;
  const { date, time } = localParts(new Date(fixture.kickoffAt), timezone);
  return (
    <Screen>
      {failure === 'forbidden' && <Banner tone="error" text={t('mobile.match.forbidden')} />}
      {[fixture.home, fixture.away].map((team) => (
        <View key={team.id} style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
          <TeamBadge name={team.name} size={48} />
          <Text kind="title" style={{ flex: 1 }}>
            {team.name}
          </Text>
        </View>
      ))}
      <View>
        <ListRow
          title={t('mobile.match.kickoff')}
          subtitle={[`${writeDate(locale, date)}, ${time}`, fixture.venue?.name]
            .filter(Boolean)
            .join(' · ')}
        />
        <ListRow
          title={t('mobile.match.squads')}
          subtitle={t('mobile.match.players', {
            home: fixture.home.name,
            homeCount: squads.home.length,
            away: fixture.away.name,
            awayCount: squads.away.length,
          })}
        />
      </View>
      <Banner tone="info" text={t('mobile.match.saved')} />
      <Text muted>{t('mobile.match.scoringSoon')}</Text>
    </Screen>
  );
}
