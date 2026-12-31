import { act, fireEvent, screen } from 'expo-router/testing-library';
import { DeviceEventEmitter, Dimensions, StyleSheet, type ViewStyle } from 'react-native';
import {
  footerHeight,
  headerHeight,
  lineHeight,
  minPage,
  noticeLimit,
  pageEnd,
  planOf,
  spaceOf,
  type Phone,
} from '@/scoring/room';
import { network } from './fakes';
import {
  advance,
  button,
  FOOTBALL,
  football,
  goal,
  NOW,
  offline,
  press,
  running,
  start,
  SYNC,
} from './play';
import { serve } from './server';

/** What the live page gets below its title bar: 64 points in portrait, 32 or 44 in landscape. */
const phone = (width: number, height: number, bottom = 0, fontScale = 1): Phone => ({
  width,
  height,
  bottom,
  fontScale,
});
const phones: [string, Phone][] = [
  ['320 x 568', phone(320, 568 - 64)],
  ['320 x 568, text 1.15', phone(320, 568 - 64, 0, 1.15)],
  ['320 x 568, text 2', phone(320, 568 - 64, 0, 2)],
  ['320 x 568, text 3.1', phone(320, 568 - 64, 0, 3.1)],
  ['568 x 320', phone(568, 320 - 32)],
  ['568 x 320, text 1.15', phone(568, 320 - 32, 0, 1.15)],
  ['568 x 320, text 2', phone(568, 320 - 32, 0, 2)],
  ['750 x 390', phone(750, 390 - 44, 21)],
  ['750 x 390, text 1.15', phone(750, 390 - 44, 21, 1.15)],
  ['750 x 390, text 2', phone(750, 390 - 44, 21, 2)],
  ['750 x 390, text 3.1', phone(750, 390 - 44, 21, 3.1)],
  ['390 x 844', phone(390, 844 - 100, 34)],
  ['390 x 844, text 3.1', phone(390, 844 - 100, 34, 3.1)],
];
/** The heights that the review worked out for normal text, and none. */
const notices = { none: 0, unreachable: 160, 'taken over': 196, two: 160 + 8 + 196 };

describe.each(phones)('on a phone of %s', (_, of) => {
  const { fontScale, bottom, height } = of;
  const plan = planOf(of);
  const space = spaceOf(plan, of);
  const button = Math.max(48, 23 * fontScale + 28);

  it.each(Object.entries(notices))('the page keeps a row of buttons, notices: %s', (_, high) => {
    const full = high * fontScale ** 2;
    const row = lineHeight(fontScale) + bottom;
    const taken = high === 0 ? 0 : full <= noticeLimit(space, fontScale) ? full : row;
    const page = space - taken;
    // Its margin, a whole row, the gap, and a part of the next row.
    expect(page).toBeGreaterThanOrEqual(16 + button + 8 + 24);
    expect(page).toBeGreaterThanOrEqual(minPage(fontScale));
    // Nothing runs off the screen.
    expect(headerHeight(plan, fontScale) + page + taken + footerHeight(plan, of)).toBeCloseTo(
      height,
    );
  });

  it('Undo stays below the page with text of a normal size', () => {
    expect(plan.footer).toBe(fontScale <= 1.15);
  });
});

it('header and footer only change where there is no room for them', () => {
  const headers = Object.fromEntries(phones.map(([name, of]) => [name, planOf(of).header]));
  expect(headers).toEqual({
    '320 x 568': 'lines',
    '320 x 568, text 1.15': 'lines',
    '320 x 568, text 2': 'page',
    '320 x 568, text 3.1': 'page',
    '568 x 320': 'row',
    '568 x 320, text 1.15': 'row',
    '568 x 320, text 2': 'page',
    '750 x 390': 'row',
    '750 x 390, text 1.15': 'row',
    '750 x 390, text 2': 'page',
    '750 x 390, text 3.1': 'page',
    '390 x 844': 'lines',
    '390 x 844, text 3.1': 'page',
  });
});

describe('the space at the end of the page', () => {
  const none = { bottom: 21, footer: true, noticed: false, now: 0, most: 0 };

  it('leaves out what footer or notices already keep clear', () => {
    expect(pageEnd(none)).toBe(16);
    expect(pageEnd({ ...none, footer: false })).toBe(16 + 21);
    expect(pageEnd({ ...none, noticed: true, now: 48, most: 48 })).toBe(16);
    expect(pageEnd({ ...none, footer: false, noticed: true, now: 69, most: 69 })).toBe(16);
  });

  it.each([true, false])('never lets the page move when a notice goes, footer: %s', (footer) => {
    // How far a page can be scrolled: its own height and the space at its end, less what is seen.
    const furthest = (end: number, taken: number) => 1000 + end - (300 - taken);
    for (const [now, most] of [
      [48, 48],
      [69, 69],
      [48, 160],
      [10, 10],
    ] as const) {
      const before = furthest(pageEnd({ ...none, footer, noticed: true, now, most }), now);
      const after = furthest(pageEnd({ ...none, footer, noticed: false, now, most }), 0);
      expect(after).toBeGreaterThanOrEqual(before);
    }
  });
});

type Node = ReturnType<typeof button>;
const flat = (node: Node) => (StyleSheet.flatten(node.props.style as ViewStyle) ?? {}) as ViewStyle;
const n = (value: unknown) => (typeof value === 'number' ? value : 0);
/** The height by the styles, where every text takes all its lines and every row that may wrap does. */
function heightOf(node: Node, fontScale: number): number {
  const style = flat(node);
  if (style.height !== undefined) return n(style.height);
  if (node.type === 'Text') {
    const { numberOfLines } = node.props as { numberOfLines?: number };
    return n((style as { lineHeight?: number }).lineHeight) * fontScale * (numberOfLines ?? 1);
  }
  const all = (node.children as Node[]).filter((c) => typeof c !== 'string');
  const heights = all.map((c) => heightOf(c, fontScale));
  const gap = n(style.gap);
  const across = Math.max(0, ...heights);
  let inside = heights.reduce((a, b) => a + b, 0) + gap * Math.max(0, all.length - 1);
  if (style.flexDirection === 'row') {
    const [first = 0, ...rest] = heights;
    inside = style.flexWrap === 'wrap' ? first + gap + Math.max(...rest) : across;
  }
  const padding = 2 * n(style.paddingVertical ?? style.padding);
  const edges = n(style.paddingTop) + n(style.paddingBottom) + padding;
  const border = 2 * n(style.borderWidth) + n(style.borderTopWidth) + n(style.borderBottomWidth);
  return Math.max(n(style.minHeight), inside + edges + border);
}

describe('the live page', () => {
  let size: jest.SpyInstance;
  const screenOf = (width: number, height: number, fontScale = 1) => {
    const window = { width, height, scale: 2, fontScale };
    size.mockReturnValue(window);
    return window;
  };
  const turn = async (width: number, height: number) => {
    const window = screenOf(width, height);
    await act(async () => {
      DeviceEventEmitter.emit('didUpdateDimensions', { window, screen: window });
    });
  };
  beforeEach(() => {
    jest.useFakeTimers({ now: NOW });
    jest.clearAllMocks();
    serve({ fixtures: [FOOTBALL] });
    size = jest.spyOn(Dimensions, 'get');
  });
  afterEach(() => size.mockRestore());

  const lay = (id: string, height: number) =>
    fireEvent(screen.getByTestId(id), 'layout', {
      nativeEvent: { layout: { x: 0, y: 0, width: 320, height } },
    });
  const box = () => screen.getByTestId('notices').children[0] as Node;
  const needs = (height: number) => fireEvent(box(), 'contentSizeChange', 320, height);
  const taken = async () => {
    network.on(SYNC, {
      status: 409,
      body: { message: 'scoring.takenOver', holderName: 'Farai Dube' },
    });
    await goal();
  };
  const room = () => {
    let up: Node | null = screen.getByTestId('teams');
    while (up && up.type !== 'RCTScrollView') up = up.parent;
    return (up?.props.contentContainerStyle as ViewStyle).paddingBottom as number;
  };

  it.each([
    [320, 568, 1],
    [320, 568, 1.15],
    [360, 640, 2],
    [750, 390, 1],
    [640, 360, 1.15],
  ])('is as high as the sums say, %i x %i, text %f', async (width, height, fontScale) => {
    screenOf(width, height, fontScale);
    football(running());
    await start();
    await goal();
    await goal();
    await press(/^Undo/);
    // The highest footer: something undone, and a goal without an assist.
    expect(button('Add assist')).toBeOnTheScreen();
    expect(screen.getByText(/^Undone/)).toBeOnTheScreen();
    const of = phone(width, height, 0, fontScale);
    const plan = planOf(of);
    expect(heightOf(screen.getByTestId('header'), fontScale)).toBeCloseTo(
      headerHeight(plan, fontScale),
    );
    if (!plan.footer) return;
    let footer: Node = button(/^Undo/);
    while (flat(footer).borderTopWidth !== 1) footer = footer.parent as Node;
    expect(heightOf(footer, fontScale)).toBeCloseTo(footerHeight(plan, of));
  });

  it('on a small phone shows one row for the notices, which opens them with "Take over"', async () => {
    screenOf(320, 568);
    football(running());
    await start();
    await taken();
    await lay('between', 185);
    await needs(196);
    expect(screen.queryByRole('button', { name: 'Take over' })).toBeNull();
    expect(flat(box()).height).toBe(48);
    // A screen reader gets all of it.
    await press(/^Farai Dube is now scoring this match.*not sent\.$/);
    await press('Take over');
    expect(screen.getByText('Take over from Farai Dube?')).toBeOnTheScreen();
    await press('Cancel');
    expect(screen.queryByText('Take over from Farai Dube?')).toBeNull();
    // With room, for example after the phone was turned back, they are there in full.
    await lay('between', 500);
    expect(button('Take over')).toBeOnTheScreen();
  });

  it('a question stays open when another notice changes how they are shown', async () => {
    screenOf(390, 844);
    football(running());
    await start();
    await taken();
    await lay('between', 460);
    await needs(196);
    await press('Take over');
    await act(async () => network.change({ isConnected: false }));
    await needs(364);
    expect(flat(box()).height).toBe(48);
    expect(screen.getByText('+1')).toBeOnTheScreen();
    expect(screen.getByText('Take over from Farai Dube?')).toBeOnTheScreen();
  });

  it('forgets the room of the notices when the phone is turned', async () => {
    screenOf(390, 844);
    const server = football(running());
    const normal = network.routes.get(SYNC) as never;
    await start();
    const usual = room();
    network.on(SYNC, { status: 503 });
    await goal();
    await advance(15_000);
    await needs(160);
    network.on(SYNC, normal);
    await advance(30_000);
    expect(server.applied).toHaveLength(1);
    expect(room()).toBe(usual + 160);
    await turn(844, 390);
    expect(room()).toBe(usual);
  });

  it('measures other notices anew, as the phone does not report a height that is the same', async () => {
    screenOf(390, 844);
    football(running());
    await start();
    network.on(SYNC, { status: 503 });
    await goal();
    await advance(15_000);
    await needs(90);
    const first = box();
    await act(async () => network.change({ isConnected: false }));
    expect(screen.getByText(/^No signal/)).toBeOnTheScreen();
    expect(box()).not.toBe(first);
  });

  it('leaves no room at the end for a banner that became one row', async () => {
    screenOf(750, 390);
    football(running());
    await start();
    const usual = room();
    offline();
    await goal();
    await advance(15_000);
    await lay('between', 201);
    // Drawn once in full, as far as it may go.
    await lay('notices', 102);
    await needs(120);
    expect(flat(box()).height).toBe(48);
    await lay('notices', 48);
    expect(room()).toBe(usual);
  });

  it('keeps clock, actions and Undo in landscape without a signal', async () => {
    screenOf(750, 390);
    football(running());
    await start();
    offline();
    await goal();
    await advance(15_000);
    await lay('between', 390 - 64 - 57 - 68);
    await needs(120);
    for (const name of ['Pause', 'Finish match', 'CAPS: Substitution', /^Undo/, /^No signal/]) {
      expect(button(name)).toBeOnTheScreen();
    }
    expect(flat(screen.getByTestId('header')).flexDirection).toBe('row');
  });
});
