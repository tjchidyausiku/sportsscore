import type { ReactNode } from 'react';
import { useWindowDimensions, View } from 'react-native';
import { PageTitle, TeamBadge } from '@/ui';

const BADGE = 56;
const SPACE = 12;

/** What a page is about: its crest and name, and a line or two about it. */
export function PageHead(props: { name: string; logoUrl: string | null; children: ReactNode }) {
  const { name, logoUrl, children } = props;
  const { fontScale } = useWindowDimensions();
  // Large names need the whole width.
  const stacked = fontScale > 1.4;
  return (
    <View
      style={{
        flexDirection: stacked ? 'column' : 'row',
        alignItems: stacked ? 'flex-start' : 'center',
        gap: SPACE,
      }}
    >
      <TeamBadge name={name} logoUrl={logoUrl} size={BADGE} />
      <View style={stacked ? undefined : { flex: 1 }}>
        <PageTitle taken={stacked ? 0 : BADGE + SPACE}>{name}</PageTitle>
        {children}
      </View>
    </View>
  );
}
