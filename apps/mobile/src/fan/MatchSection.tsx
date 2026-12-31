import type { PublicFixture } from '@ss/sdk';
import { View } from 'react-native';
import { useI18n } from '@/i18n';
import { GAP } from '@/theme';
import { Button, Text } from '@/ui';
import { Unloaded, Waiting } from './Freshness';
import { MatchCard } from './MatchCard';
import { useMatchList } from './useLive';
import type { Pages } from './usePages';

/** The matches of a team or an organisation, with more of them on demand. */
export function MatchSection(props: {
  slug: string;
  timezone: string;
  pages: Pages<PublicFixture>;
  now: number;
  /** In place of the matches when there are none. */
  none: string;
  title?: string;
}) {
  const { slug, timezone, pages, now, none, title } = props;
  const { t } = useI18n();
  const matches = useMatchList(slug, pages.items, now);
  const { data, failure } = pages.first;
  return (
    <View style={{ gap: 8 }}>
      {title && (
        <Text kind="heading" accessibilityRole="header">
          {title}
        </Text>
      )}
      {data === null &&
        (failure === null ? <Waiting /> : <Unloaded onRetry={pages.first.refresh} />)}
      {data !== null && matches.length === 0 && <Text muted>{none}</Text>}
      {/* The cards reach the sides of the page. */}
      <View style={{ marginHorizontal: -GAP }}>
        {matches.map((match) => (
          <MatchCard
            key={match.fixture.id}
            slug={slug}
            timezone={timezone}
            match={match}
            now={now}
          />
        ))}
      </View>
      <MoreButton more={pages.more} onPress={pages.loadMore} />
      {pages.more === 'failed' && <Text muted>{t('mobile.find.moreFailed')}</Text>}
    </View>
  );
}

export function MoreButton({
  more,
  onPress,
}: {
  more: Pages<unknown>['more'];
  onPress: () => void;
}) {
  const { t } = useI18n();
  if (more === 'none') return null;
  return (
    <Button
      kind="secondary"
      label={t(more === 'failed' ? 'mobile.tryAgain' : 'mobile.fan.more')}
      busy={more === 'loading'}
      onPress={onPress}
    />
  );
}
