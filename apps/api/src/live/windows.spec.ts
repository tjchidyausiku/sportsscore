import { Windows } from './windows';

describe('Windows', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('allows each key its calls in a window, and again in the next', () => {
    const windows = new Windows(1000, 10);
    const hits = (key: string, n: number) => Array.from({ length: n }, () => windows.hit(key, 2));
    expect(hits('a', 3)).toEqual([true, true, false]);
    expect(hits('b', 1)).toEqual([true]);
    jest.advanceTimersByTime(999);
    expect(hits('a', 1)).toEqual([false]);
    jest.advanceTimersByTime(1);
    expect(hits('a', 3)).toEqual([true, true, false]);
  });

  it('keeps nothing of an old window, and never more than maxKeys', () => {
    const windows = new Windows(1000, 3);
    for (const key of ['a', 'b', 'c', 'd', 'e']) windows.hit(key, 1);
    expect(windows.size).toBe(3);
    // Those counted last are still known.
    expect([windows.hit('d', 1), windows.hit('e', 1)]).toEqual([false, false]);
    jest.advanceTimersByTime(1000);
    windows.hit('z', 1);
    expect(windows.size).toBe(1);
  });
});
