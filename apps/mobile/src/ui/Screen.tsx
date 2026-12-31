import { HeaderHeightContext } from 'expo-router/react-navigation';
import { useContext, type ReactNode } from 'react';
import {
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  View,
  type ScrollViewProps,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { GAP, usePalette } from '@/theme';

export interface ScreenProps {
  children: ReactNode;
  /** False when the content scrolls by itself. */
  scroll?: boolean;
  /** Space above, where no navigator's header keeps clear of the status bar. */
  top?: number;
  /** For a page that can be pulled down. */
  refreshControl?: ScrollViewProps['refreshControl'];
}

/** A page: its margins, clear of notches and of the keyboard. */
export function Screen({ children, scroll = true, top = 0, refreshControl }: ScreenProps) {
  const c = usePalette();
  const { left, right, bottom } = useSafeAreaInsets();
  const header = useContext(HeaderHeightContext) ?? 0;
  const sides = { paddingLeft: left, paddingRight: right };
  if (!scroll) {
    return (
      <View style={[{ flex: 1, paddingTop: top, backgroundColor: c.background }, sides]}>
        {children}
      </View>
    );
  }
  const page = (
    <ScrollView
      style={{ flex: 1, backgroundColor: c.background }}
      contentContainerStyle={[
        { flexGrow: 1, gap: GAP, paddingTop: GAP + top },
        { paddingLeft: GAP + left, paddingRight: GAP + right, paddingBottom: GAP + bottom },
      ]}
      keyboardShouldPersistTaps="handled"
      automaticallyAdjustKeyboardInsets
      refreshControl={refreshControl}
    >
      {children}
    </ScrollView>
  );
  if (Platform.OS !== 'android') return page;
  // Android draws the app behind the keyboard, and has no inset of its own for it.
  return (
    <KeyboardAvoidingView
      behavior="padding"
      keyboardVerticalOffset={header}
      style={{ flex: 1, backgroundColor: c.background }}
    >
      {page}
    </KeyboardAvoidingView>
  );
}
