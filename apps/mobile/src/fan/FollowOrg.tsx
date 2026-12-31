import type { Follow, PublicCompetition } from '@ss/sdk';
import { useState } from 'react';
import { Pressable, View } from 'react-native';
import { useI18n } from '@/i18n';
import { AskPush } from '@/push/AskPush';
import { TARGET, usePalette } from '@/theme';
import { Banner, Button, Icon, Sheet, SheetSteps, Text } from '@/ui';
import { FollowButton } from './FollowButton';
import { useFollowing } from './useFollowing';

/**
 * An organisation is followed by its competitions. The only one is followed at once; of several
 * one chooses in a sheet, so that they do not push the page down.
 */
export function FollowOrg(props: {
  slug: string;
  name: string;
  competitions: readonly PublicCompetition[];
}) {
  const { slug, name, competitions } = props;
  const { t } = useI18n();
  const { isOn, press, error, asking, asked } = useFollowing();
  const [open, setOpen] = useState(false);
  const all = competitions.map(({ id, name: title }): { title: string; follow: Follow } => ({
    title,
    follow: { slug, kind: 'COMPETITION', targetId: id },
  }));
  const [first] = all;
  if (!first) return <Text muted>{t('mobile.follow.nothing')}</Text>;
  if (all.length === 1) return <FollowButton name={name} follow={first.follow} />;

  const count = all.filter(({ follow }) => isOn([follow])).length;
  const state =
    count === 0
      ? t('mobile.follow.start')
      : count === all.length
        ? t('mobile.follow.on')
        : t('mobile.follow.some', { count, all: all.length });
  const rows = [
    { title: t('mobile.follow.all'), follows: all.map(({ follow }) => follow) },
    ...all.map(({ title, follow }) => ({ title, follows: [follow] })),
  ];
  return (
    <View style={{ alignItems: 'flex-start' }}>
      <Button
        kind={count > 0 ? 'secondary' : 'primary'}
        label={state}
        accessibilityLabel={
          count === 0
            ? t('mobile.follow.startThis', { name })
            : t('mobile.follow.change', { name, state })
        }
        onPress={() => setOpen(true)}
      />
      {open && (
        <SheetSteps>
          {asking ? (
            <AskPush onDone={asked} />
          ) : (
            <Sheet title={t('mobile.follow.which')} onClose={() => setOpen(false)}>
              {error && <Banner tone="error" text={error} />}
              <View>
                {rows.map(({ title, follows }, i) => (
                  <Tick
                    key={i}
                    title={title}
                    checked={isOn(follows)}
                    onPress={() => press(follows)}
                  />
                ))}
              </View>
              <Button kind="secondary" label={t('mobile.close')} onPress={() => setOpen(false)} />
            </Sheet>
          )}
        </SheetSteps>
      )}
    </View>
  );
}

function Tick(props: { title: string; checked: boolean; onPress: () => void }) {
  const { title, checked, onPress } = props;
  const c = usePalette();
  return (
    <Pressable
      accessibilityRole="checkbox"
      accessibilityLabel={title}
      accessibilityState={{ checked }}
      onPress={onPress}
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
      <Icon name={checked ? 'checkbox' : 'square-outline'} color={checked ? c.link : c.control} />
      <Text style={{ flex: 1 }}>{title}</Text>
    </Pressable>
  );
}
