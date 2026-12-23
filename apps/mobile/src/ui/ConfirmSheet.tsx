import { Modal, ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { GAP, usePalette } from '@/theme';
import { Banner } from './Banner';
import { Button, type ButtonProps } from './Button';
import { Text } from './Text';

export interface ConfirmSheetProps {
  visible: boolean;
  title: string;
  text: string;
  choices: ButtonProps[];
  cancelLabel: string;
  /** Also called by the phone's back button. */
  onCancel: () => void;
  /** A choice is being carried out: nothing can be pressed. */
  busy?: boolean;
  /** Why a choice failed. */
  error?: string | null;
}

/** Asks at the bottom of the screen, in reach of a thumb. */
export function ConfirmSheet(props: ConfirmSheetProps) {
  const { visible, title, text, choices, cancelLabel, onCancel, busy = false, error } = props;
  const c = usePalette();
  const { bottom } = useSafeAreaInsets();
  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={() => {
        if (!busy) onCancel();
      }}
      supportedOrientations={['portrait', 'landscape']}
    >
      <View style={{ flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(2, 6, 23, 0.6)' }}>
        <View
          accessibilityViewIsModal
          style={{
            maxHeight: '90%',
            borderTopLeftRadius: 16,
            borderTopRightRadius: 16,
            backgroundColor: c.background,
          }}
        >
          <ScrollView
            style={{ flexGrow: 0 }}
            contentContainerStyle={{ gap: GAP, padding: 20, paddingBottom: 20 + bottom }}
          >
            <Text kind="title" accessibilityRole="header">
              {title}
            </Text>
            <Text>{text}</Text>
            {error && <Banner tone="error" text={error} />}
            {choices.map((choice) => (
              <Button key={choice.label} {...choice} disabled={busy || choice.disabled} />
            ))}
            <Button kind="secondary" label={cancelLabel} onPress={onCancel} disabled={busy} />
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}
