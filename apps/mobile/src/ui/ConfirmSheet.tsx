import { Banner } from './Banner';
import { Button, type ButtonProps } from './Button';
import { Sheet } from './Sheet';
import { Text } from './Text';

export interface ConfirmSheetProps {
  visible: boolean;
  title: string;
  text: string;
  choices: ButtonProps[];
  cancelLabel: string;
  /** Also called by the phone's back button. */
  onCancel: () => void;
  /** A choice is being carried out: only Cancel can be pressed. */
  busy?: boolean;
  /** Too late for Cancel as well. */
  locked?: boolean;
  /** Why a choice failed. */
  error?: string | null;
}

/** Asks before something is done. */
export function ConfirmSheet(props: ConfirmSheetProps) {
  const { visible, title, text, choices, cancelLabel, onCancel, error } = props;
  const { busy = false, locked = false } = props;
  if (!visible) return null;
  return (
    <Sheet
      title={title}
      onClose={() => {
        if (!locked) onCancel();
      }}
    >
      <Text>{text}</Text>
      {error && <Banner tone="error" text={error} />}
      {choices.map((choice) => (
        <Button key={choice.label} {...choice} disabled={busy || choice.disabled} />
      ))}
      <Button kind="secondary" label={cancelLabel} onPress={onCancel} disabled={locked} />
    </Sheet>
  );
}
