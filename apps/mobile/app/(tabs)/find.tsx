import { useRouter } from 'expo-router';
import { useState } from 'react';
import { FlatList, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Waiting } from '@/fan/Freshness';
import { MAX_QUERY, useDirectory } from '@/fan/useDirectory';
import { usePull } from '@/fan/usePull';
import { useI18n } from '@/i18n';
import { GAP } from '@/theme';
import { Banner, Empty, ListRow, Screen, TeamBadge, TextField } from '@/ui';
import { useOnline } from '@/useOnline';

/** Looks up a club or league by its name. */
export default function Find() {
  const { t } = useI18n();
  const router = useRouter();
  const online = useOnline();
  const { bottom } = useSafeAreaInsets();
  const [text, setText] = useState('');
  const { items, current, query, state, more, retry, refresh } = useDirectory(text);
  const pull = usePull(state === 'loading', refresh);
  const failed = state === 'failed';
  // Without a connection the last list would answer another question.
  const shown = failed && !current ? [] : items;

  let empty = <Waiting />;
  if (failed) {
    empty = (
      <Empty
        icon="cloud-offline-outline"
        title={t(online ? 'mobile.find.failed' : 'mobile.find.offline')}
        text={t(online ? 'mobile.fan.neverLoadedText' : 'mobile.find.offlineText')}
        action={{ label: t('mobile.tryAgain'), onPress: retry }}
      />
    );
  } else if (current && state === 'idle') {
    empty = query ? (
      <Empty title={t('mobile.find.none')} text={t('mobile.find.noneText', { query })} />
    ) : (
      <Empty title={t('mobile.find.nobody')} text={t('mobile.find.nobodyText')} />
    );
  }
  return (
    <Screen scroll={false}>
      <View style={{ padding: GAP }}>
        <TextField
          label={t('mobile.find.search')}
          value={text}
          onChangeText={(next) => setText(next.slice(0, MAX_QUERY))}
          maxLength={MAX_QUERY}
          autoCorrect={false}
          autoCapitalize="none"
          returnKeyType="search"
          clearButtonMode="while-editing"
        />
      </View>
      <FlatList
        data={shown}
        keyExtractor={({ slug }) => slug}
        renderItem={({ item: { slug, name, type, logoUrl } }) => (
          <ListRow
            title={name}
            subtitle={t(`orgs.type.${type}`)}
            leading={<TeamBadge name={name} logoUrl={logoUrl} />}
            onPress={() => router.push(`/org/${slug}`)}
          />
        )}
        ListEmptyComponent={empty}
        ListFooterComponent={
          shown.length === 0 ? undefined : failed ? (
            <View style={{ padding: GAP }}>
              <Banner
                tone="warning"
                text={t('mobile.find.moreFailed')}
                action={{ label: t('mobile.tryAgain'), onPress: retry }}
              />
            </View>
          ) : state === 'loading' ? (
            <Waiting />
          ) : undefined
        }
        onEndReached={more}
        onEndReachedThreshold={0.5}
        refreshControl={pull}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        automaticallyAdjustKeyboardInsets
        style={{ flex: 1 }}
        contentContainerStyle={{ flexGrow: 1, paddingBottom: GAP + bottom }}
      />
    </Screen>
  );
}
