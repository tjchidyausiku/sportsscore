import { GAP, TARGET } from '@/theme';

/**
 * How the live page shares the screen. Header, footer and notices keep their height; the page
 * with the clock and action buttons gets what is left. These sums see to it that this is never
 * too little, whatever notices there are. They follow the styles in `live.tsx`, `LastAction` and
 * `NoticeArea`.
 */

/** From this size of text on, half the screen is too narrow for a button. */
const LARGE_TEXT = 1.15;
/** So wide that score, clock and state of sending fit beside each other. */
const WIDE = 480;
/** Of the room between header and footer, the most that notices take. */
const NOTICES = 0.6;

export interface Phone {
  /** What the page gets below the title bar. */
  height: number;
  width: number;
  fontScale: number;
  /** Kept clear for the home indicator. */
  bottom: number;
}

export interface Plan {
  /** Lines below each other, all on one row, or at the top of the page that scrolls. */
  header: 'lines' | 'row' | 'page';
  /** Whether the last action stays below the page, or scrolls with it. */
  footer: boolean;
  /** The teams below each other. */
  stacked: boolean;
}

/** The state of sending, and the row that stands for the notices. */
export const lineHeight = (fontScale: number) => Math.max(TARGET, 24 * fontScale);
const button = (fontScale: number) => Math.max(TARGET, 23 * fontScale + 2 * (12 + 2));

/** A whole row of buttons, and so much of the next that one sees that there is more. */
export const minPage = (fontScale: number) => GAP + button(fontScale) + 8 + 24;

export function headerHeight({ header, stacked }: Plan, fontScale: number): number {
  if (header === 'page') return 0;
  if (header === 'row') return 2 * 4 + 1 + Math.max(lineHeight(fontScale), 40 * fontScale);
  // In large letters the status may come below the clock.
  const lines = 20 + 40 + 40 + (stacked ? 2 * 20 : 0);
  return 2 * 8 + 1 + 2 * 6 + lines * fontScale + lineHeight(fontScale);
}

/** At most: with the longest names and all its buttons. */
export function footerHeight({ header, footer }: Plan, { fontScale, bottom }: Phone): number {
  if (!footer) return 0;
  const around = 2 * 8 + 1 + bottom;
  if (header === 'row') return around + Math.max(button(fontScale), (23 + 20) * fontScale);
  return around + (2 * 23 + 20) * fontScale + 8 + button(fontScale);
}

/** What is left between header and footer, at least. */
export const spaceOf = (plan: Plan, phone: Phone) =>
  phone.height - headerHeight(plan, phone.fontScale) - footerHeight(plan, phone);

/** The first of these that leaves a page of some use beside a notice. */
export function planOf(phone: Phone): Plan {
  const { fontScale, width, bottom } = phone;
  const stacked = fontScale > LARGE_TEXT;
  const plans: Plan[] = [
    { header: 'lines', footer: !stacked, stacked },
    ...(width >= WIDE && !stacked ? [{ header: 'row', footer: true, stacked } as const] : []),
    { header: 'page', footer: !stacked, stacked },
    { header: 'page', footer: false, stacked },
  ];
  const needed = minPage(fontScale) + lineHeight(fontScale) + bottom;
  return plans.find((plan) => spaceOf(plan, phone) >= needed) ?? (plans.at(-1) as Plan);
}

/** Notices higher than this are one row, which opens them. */
export const noticeLimit = (space: number, fontScale: number) =>
  Math.max(0, Math.min(space - minPage(fontScale), space * NOTICES));

/**
 * The space after the last line of the page. The home indicator counts only where nothing below
 * the page keeps it clear. When a notice goes, the page gets its room: without as much more to
 * scroll, a page that was scrolled to its end would then move down.
 */
export function pageEnd(on: {
  bottom: number;
  footer: boolean;
  noticed: boolean;
  /** How high the notices are, or were last, and how high they have been at most. */
  now: number;
  most: number;
}): number {
  if (on.noticed) return GAP + on.most - on.now;
  return GAP + Math.max(on.footer ? 0 : on.bottom, on.most);
}
