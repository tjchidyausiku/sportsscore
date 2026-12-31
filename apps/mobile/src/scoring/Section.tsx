import { Children, type ReactNode } from 'react';
import { View } from 'react-native';
import { ListRow, Text } from '@/ui';

/** A part of a page about the match. `none`: what to say when it has nothing. */
export function Section(props: { title: string; none?: string; children: ReactNode }) {
  const { title, none, children } = props;
  return (
    <View>
      <Text kind="heading" accessibilityRole="header">
        {title}
      </Text>
      {none !== undefined && Children.count(children) === 0 ? <Text muted>{none}</Text> : children}
    </View>
  );
}

/** One line of it, read out in one go. */
export function Fact(props: {
  title: string;
  subtitle?: string;
  note?: ReactNode;
  label?: string;
  trailing?: ReactNode;
}) {
  const { label, ...row } = props;
  return (
    <View accessible accessibilityLabel={label}>
      <ListRow {...row} />
    </View>
  );
}
