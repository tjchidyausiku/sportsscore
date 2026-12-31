import { useWindowDimensions, type TextStyle } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { GAP } from '@/theme';

/** Widths of the bold letters of iOS, in parts of the font size, rounded up. Android's are narrower. */
const DIGIT = 0.66;
const DASH = 0.6;
const THIN = 0.26;
/** The mean of a word; none of the usual ones is wider. */
const LETTER = 0.62;

/** How wide a number such as "120:00" or "2 – 1" is, in parts of the font size. */
export const numberWidth = (text: string): number =>
  [...text].reduce(
    (sum, sign) => sum + (/\d/.test(sign) ? DIGIT : /[:.' ]/.test(sign) ? THIN : DASH),
    0,
  );

/** How wide the longest word is, which would be broken in a narrower place. */
const wordWidth = (text: string): number =>
  Math.max(1, ...text.split(/[\s-]+/).map((word) => word.length)) * LETTER;

interface Fit {
  /** The size of the letters at normal text size. */
  size: number;
  /** The text size chosen on the phone, */
  fontScale: number;
  /** which counts up to this much. */
  most: number;
  /** The width there is. */
  room: number;
  /** The width that is needed, in parts of the font size. */
  width: number;
}

/** As large as the reader wants, but no larger than what fits. */
export const fitted = ({ size, fontScale, most, room, width }: Fit): number =>
  Math.min(size * Math.min(fontScale, most), room / width);

/** For a `Text` that is sized here: it must not be scaled once more. */
const sized = (fontSize: number) => ({
  allowFontScaling: false,
  style: { fontSize, lineHeight: Math.ceil(fontSize * 1.2) } satisfies TextStyle,
});

/** The width between the margins of a page. */
export function useRoom(): number {
  const { width } = useWindowDimensions();
  const { left, right } = useSafeAreaInsets();
  return width - left - right - 2 * GAP;
}

/** A number that is never cut: props for its `Text`. */
export function fitNumber(text: string, size: number, fontScale: number, room: number) {
  return sized(fitted({ size, fontScale, most: 2, room, width: numberWidth(text) }));
}

/** Of the title of a page. A long one is smaller, so that it leaves room for the page. */
export function fitTitle(text: string, fontScale: number, room: number) {
  const size = text.length <= 24 ? 24 : text.length <= 60 ? 20 : 18;
  return sized(fitted({ size, fontScale, most: 1.6, room, width: wordWidth(text) }));
}
