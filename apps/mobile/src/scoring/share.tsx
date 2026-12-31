import { isAvailableAsync, shareAsync } from 'expo-sharing';
import { useCallback, useEffect, useRef, useState, type ComponentRef, type RefObject } from 'react';
import { PixelRatio, Platform, View } from 'react-native';
import { captureRef, releaseCapture } from 'react-native-view-shot';
import { useKeyValue } from '@/AppProvider';
import type { KeyValue } from '@/db/key-value';
import { rememberPicture } from './pictures';
import type { ShareNote } from './report';
import { CARD, ResultCard, type ResultCardData } from './ResultCard';

/** So long the picture waits for the crests; letters stand in for one that is not there. */
export const LOGO_MS = 4000;

/** A picture to be made. */
interface Job {
  card: ResultCardData;
  note: ShareNote;
  done: (uri: string) => void;
  fail: (err: unknown) => void;
}

/** Set while a `ShareStage` is mounted. */
let draw: ((job: Job) => void) | null = null;

/**
 * Makes a picture of the result and opens the phone's share sheet with it. The picture
 * says what `note` is. Calls `onOpen` when it hands over to the share
 * sheet, and resolves when that is closed, which not every phone reports. Rejects when the
 * picture could not be made or shared. The file is deleted either way, or by `deletePictures`.
 */
export async function shareResult(
  card: ResultCardData,
  note: ShareNote,
  onOpen: () => void,
): Promise<void> {
  if (!(await isAvailableAsync())) throw new Error('This phone cannot share files');
  const file = await new Promise<string>((done, fail) => {
    if (draw) draw({ card, note, done, fail });
    else fail(new Error('shareResult needs a ShareStage'));
  });
  try {
    // iOS gives a path, Android an address.
    const url = file.startsWith('file://') ? file : `file://${file}`;
    onOpen();
    await shareAsync(url, { mimeType: 'image/png', UTI: 'public.png' });
  } finally {
    releaseCapture(file);
  }
}

/** Where pictures are drawn, beside the screen. The app has one. */
export function ShareStage() {
  const [job, setJob] = useState<Job | null>(null);
  const busy = useRef(false);
  const kv = useKeyValue();
  useEffect(() => {
    draw = (next) => {
      if (busy.current) return next.fail(new Error('Another picture is being made'));
      busy.current = true;
      setJob(next);
    };
    return () => {
      draw = null;
    };
  }, []);
  const end = useCallback(() => {
    busy.current = false;
    setJob(null);
  }, []);
  return job && <Shot job={job} kv={kv} onEnd={end} />;
}

function Shot({ job, kv, onEnd }: { job: Job; kv: KeyValue; onEnd: () => void }) {
  const view = useRef<ComponentRef<typeof View>>(null);
  const [ready, setReady] = useState(false);
  const settled = useCallback(() => setReady(true), []);
  useEffect(() => {
    const timer = setTimeout(settled, LOGO_MS);
    return () => clearTimeout(timer);
  }, [settled]);
  useEffect(() => {
    if (!ready) return;
    // By the second frame the phone has drawn what React has rendered.
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        void take(view)
          .then(async (file) => {
            await rememberPicture(kv, file);
            job.done(file);
          })
          .catch(job.fail)
          .finally(onEnd);
      });
    });
    return () => cancelAnimationFrame(frame);
  }, [ready, job, kv, onEnd]);
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      pointerEvents="none"
      style={{ position: 'absolute', top: 0, left: -2 * CARD.width }}
    >
      {/* Without `collapsable` Android leaves out a view that draws nothing itself. */}
      <View ref={view} testID="result-picture" collapsable={false}>
        <ResultCard card={job.card} note={job.note} onSettled={settled} />
      </View>
    </View>
  );
}

/** A picture of exactly `CARD`: view-shot counts in points on iOS and in pixels on Android. */
async function take(view: RefObject<ComponentRef<typeof View> | null>): Promise<string> {
  const scale = Platform.OS === 'ios' ? PixelRatio.get() : 1;
  const size = { width: CARD.width / scale, height: CARD.height / scale };
  return captureRef(view, { format: 'png', result: 'tmpfile', ...size });
}
