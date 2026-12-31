import { useEffect, useState, type ReactElement } from 'react';
import { RefreshControl, type RefreshControlProps } from 'react-native';
import { usePalette } from '@/theme';

/** Pulling the page down asks anew. The sign turns only for somebody who pulled. */
export function usePull(loading: boolean, refresh: () => void): ReactElement<RefreshControlProps> {
  const c = usePalette();
  const [pulled, setPulled] = useState(false);
  useEffect(() => {
    if (!loading) setPulled(false);
  }, [loading]);
  return (
    <RefreshControl
      refreshing={pulled && loading}
      tintColor={c.link}
      colors={[c.link]}
      onRefresh={() => {
        setPulled(true);
        refresh();
      }}
    />
  );
}
