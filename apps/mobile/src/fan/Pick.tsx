import { useState } from 'react';
import { Pressable, useWindowDimensions, View } from 'react-native';
import { useI18n } from '@/i18n';
import { TARGET, usePalette } from '@/theme';
import { Button, Icon, ListRow, Sheet, Text } from '@/ui';

export interface PickProps<K extends string> {
  /** What is chosen: the title of the sheet. */
  title: string;
  options: { key: K; label: string }[];
  value: K;
  onChange: (key: K) => void;
  /** The width it wants beside others in a row that wraps. */
  basis: number;
}

/** Shows what is chosen in little room, and opens the choice. */
export function Pick<K extends string>({ title, options, value, onChange, basis }: PickProps<K>) {
  const { t } = useI18n();
  const c = usePalette();
  const { fontScale } = useWindowDimensions();
  const [open, setOpen] = useState(false);
  const name = options.find(({ key }) => key === value)?.label ?? '';
  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t('mobile.org.choice', { what: title, name })}
        onPress={() => setOpen(true)}
        style={({ pressed }) => ({
          flexGrow: 1,
          flexShrink: 1,
          flexBasis: basis * Math.max(1, fontScale),
          minHeight: TARGET,
          minWidth: TARGET,
          flexDirection: 'row',
          alignItems: 'center',
          gap: 6,
          paddingHorizontal: 10,
          paddingVertical: 2,
          borderRadius: 10,
          borderWidth: 2,
          borderColor: c.control,
          backgroundColor: pressed ? c.pressed : c.background,
        })}
      >
        {/* The sheet has the whole of a longer one. */}
        <Text
          kind="small"
          numberOfLines={fontScale > 1 ? undefined : 2}
          style={{ flex: 1, fontWeight: '600' }}
        >
          {name}
        </Text>
        <Icon name="chevron-down" size={16} color={c.text} />
      </Pressable>
      {open && (
        <Sheet title={title} onClose={() => setOpen(false)}>
          <View accessibilityRole="radiogroup">
            {options.map(({ key, label }) => (
              <ListRow
                key={key}
                title={label}
                checked={key === value}
                trailing={key === value && <Icon name="checkmark" color={c.link} />}
                onPress={() => {
                  setOpen(false);
                  onChange(key);
                }}
              />
            ))}
          </View>
          <Button kind="secondary" label={t('common.cancel')} onPress={() => setOpen(false)} />
        </Sheet>
      )}
    </>
  );
}
