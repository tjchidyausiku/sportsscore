import { Slots } from './slots';

describe('Slots', () => {
  it('gives each key its places, and one to a holder', () => {
    const slots = new Slots(2);
    const [a, b, c] = [{}, {}, {}];
    expect([slots.take('k', a), slots.take('k', a), slots.take('k', b)]).toEqual([
      true,
      true,
      true,
    ]);
    expect(slots.count('k')).toBe(2);
    expect(slots.take('k', c)).toBe(false);
    expect([slots.has(a), slots.has(c)]).toEqual([true, false]);
    expect(slots.take('other', c)).toBe(true);
    slots.release(a);
    slots.release(a);
    expect(slots.take('k', c)).toBe(true);
    expect([slots.count('k'), slots.count('other')]).toEqual([2, 0]);
  });
});
