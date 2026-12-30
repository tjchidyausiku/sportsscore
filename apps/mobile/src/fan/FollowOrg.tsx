import type { Follow, PublicCompetition } from '@ss/sdk';
import { Pressable, View } from 'react-native';
import { useI18n } from '@/i18n';
import { TARGET, usePalette } from '@/theme';
import { Banner, Button, Icon, Text } from '@/ui';
import { useFollowing } from './useFollowing';

/** An organisation is followed by its competitions: all of them, or some. */
export function FollowOrg(props: {
  slug: string;
  name: string;
  competitions: readonly PublicCompetition[];
}) {
  const { slug, name, competitions } = props;
  const { t } = useI18n();
  const c = usePalette();
  const { isOn, press, error } = useFollowing();
  const all = competitions.map(({ id }): Follow => ({ slug, kind: 'COMPETITION', targetId: id }));
  if (all.length === 0) return <Text muted>{t('mobile.follow.nothing')}</Text>;
  const on = isOn(all);
  const several = all.length > 1;
  const start = several ? 'mobile.follow.startAll' : 'mobile.follow.start';
  return (
    <View style={{ gap: 12 }}>
      <Button
        kind={on ? 'secondary' : 'primary'}
        label={t(on ? 'mobile.follow.on' : start)}
        accessibilityLabel={t(on ? 'mobile.follow.stopThis' : 'mobile.follow.startThis', { name })}
        onPress={() => press(all)}
      />
      {error && <Banner tone="error" text={error} />}
      {several && (
        <View accessibilityLabel={t('mobile.follow.which')}>
          <Text kind="small" muted>
            {t('mobile.follow.which')}
          </Text>
          {competitions.map((competition, i) => {
            const follow = all[i] as Follow;
            const checked = isOn([follow]);
            return (
              <Pressable
                key={competition.id}
                accessibilityRole="checkbox"
                accessibilityLabel={competition.name}
                accessibilityState={{ checked }}
                onPress={() => press([follow])}
                style={({ pressed }) => ({
                  minHeight: TARGET,
                  minWidth: TARGET,
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: 12,
                  paddingVertical: 8,
                  backgroundColor: pressed ? c.pressed : undefined,
                })}
              >
                <Icon
                  name={checked ? 'checkbox' : 'square-outline'}
                  color={checked ? c.link : c.control}
                />
                <Text style={{ flex: 1 }}>{competition.name}</Text>
              </Pressable>
            );
          })}
        </View>
      )}
    </View>
  );
}
