import { useWindowDimensions } from 'react-native';
import { fitTitle, useRoom } from './fit';
import { Text } from './Text';

/** The heading of a page. It grows with the text size, but not until it fills the screen. */
export function PageTitle({ children, taken = 0 }: { children: string; taken?: number }) {
  const { fontScale } = useWindowDimensions();
  const { style, ...rest } = fitTitle(children, fontScale, useRoom() - taken);
  return (
    <Text kind="title" accessibilityRole="header" {...rest} style={style}>
      {children}
    </Text>
  );
}
