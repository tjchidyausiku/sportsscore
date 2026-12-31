import { Missing } from '@/fan/Missing';
import { Screen } from '@/ui';

/** A link that this version of the app does not know. */
export default function NotFound() {
  return (
    <Screen>
      <Missing what="link" />
    </Screen>
  );
}
