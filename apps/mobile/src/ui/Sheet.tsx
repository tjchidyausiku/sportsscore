import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { KeyboardAvoidingView, Modal, ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { GAP, usePalette } from '@/theme';
import { Text } from './Text';

/**
 * So long a new question takes no answer: a tap that comes sooner was meant for what was there
 * before. Nobody has read it by then.
 */
export const QUIET_MS = 400;

export interface SheetProps {
  /** Names the question. Another title is another question. */
  title: string;
  children: ReactNode;
  /** The phone's back button. */
  onClose: () => void;
}

/** Tells the panel around what the back button does now. Null when there is none around. */
const Host = createContext<((onClose: () => void) => void) | null>(null);

/**
 * A panel at the bottom of the screen, in reach of a thumb and clear of the keyboard. Only
 * one at a time: see `SheetSteps` for questions that follow each other.
 */
export function Sheet(props: SheetProps) {
  const host = useContext(Host);
  if (host) return <Panel {...props} />;
  return (
    <SheetSteps>
      <Panel {...props} />
    </SheetSteps>
  );
}

/**
 * Keeps one panel open while the `Sheet` in it changes. iOS does not reliably show a panel
 * that opens at the moment when another one closes.
 */
export function SheetSteps({ children }: { children: ReactNode }) {
  const close = useRef(() => {});
  const setClose = useMemo(
    () => (onClose: () => void) => {
      close.current = onClose;
    },
    [],
  );
  return (
    <Modal
      visible
      transparent
      animationType="fade"
      onRequestClose={() => close.current()}
      supportedOrientations={['portrait', 'landscape']}
    >
      <KeyboardAvoidingView
        behavior="padding"
        style={{ flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(2, 6, 23, 0.6)' }}
      >
        <Host.Provider value={setClose}>{children}</Host.Provider>
      </KeyboardAvoidingView>
    </Modal>
  );
}

function Panel({ title, children, onClose }: SheetProps) {
  const c = usePalette();
  const { bottom } = useSafeAreaInsets();
  const setClose = useContext(Host);
  useEffect(() => setClose?.(onClose), [setClose, onClose]);
  /** The question that has been there long enough. */
  const [ready, setReady] = useState<string | null>(null);
  useEffect(() => {
    const timer = setTimeout(() => setReady(title), QUIET_MS);
    return () => clearTimeout(timer);
  }, [title]);
  return (
    <View
      accessibilityViewIsModal
      pointerEvents={ready === title ? 'auto' : 'none'}
      style={{
        maxHeight: '90%',
        borderTopLeftRadius: 16,
        borderTopRightRadius: 16,
        backgroundColor: c.background,
      }}
    >
      <ScrollView
        // The next question starts at its top.
        key={title}
        style={{ flexGrow: 0 }}
        contentContainerStyle={{ gap: GAP, padding: 20, paddingBottom: 20 + bottom }}
        keyboardShouldPersistTaps="handled"
      >
        <Text kind="title" accessibilityRole="header">
          {title}
        </Text>
        {children}
      </ScrollView>
    </View>
  );
}
