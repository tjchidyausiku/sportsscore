import { Paced } from './paced';

describe('Paced', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  /** A task whose runs end when told to; `seen` is what each run read. */
  function setup() {
    const seen: number[] = [];
    const ends: { resolve: () => void; reject: (err: Error) => void }[] = [];
    const state = { value: 0 };
    const paced = new Paced(
      () => {
        seen.push(state.value);
        return new Promise<void>((resolve, reject) => ends.push({ resolve, reject }));
      },
      250,
      2000,
    );
    const end = async (i: number, err?: Error) => {
      if (err) ends[i]!.reject(err);
      else ends[i]!.resolve();
      await jest.advanceTimersByTimeAsync(0);
    };
    return { paced, seen, state, end };
  }

  it('runs at once, then once more for all the requests of a burst, with the last value', async () => {
    const { paced, seen, state, end } = setup();
    for (let i = 1; i <= 10; i++) {
      state.value = i;
      paced.request();
      if (i === 3) await end(0);
    }
    expect(seen).toEqual([1]);
    await jest.advanceTimersByTimeAsync(249);
    expect(seen).toEqual([1]);
    await jest.advanceTimersByTimeAsync(1);
    expect(seen).toEqual([1, 10]);
    await end(1);
    await jest.advanceTimersByTimeAsync(10_000);
    expect(seen).toEqual([1, 10]);
  });

  it('never runs twice at a time, however long a run takes', async () => {
    const { paced, seen, state, end } = setup();
    paced.request();
    state.value = 1;
    paced.request();
    await jest.advanceTimersByTimeAsync(5000);
    expect(seen).toEqual([0]);
    await end(0);
    expect(seen).toEqual([0, 1]);
  });

  it('runs again at once after a quiet time', async () => {
    const { paced, seen, end } = setup();
    paced.request();
    await end(0);
    await jest.advanceTimersByTimeAsync(250);
    paced.request();
    expect(seen).toHaveLength(2);
  });

  it('repeats a run that failed, later', async () => {
    const { paced, seen, end } = setup();
    paced.request();
    paced.request();
    await end(0, new Error('no database'));
    await jest.advanceTimersByTimeAsync(1999);
    expect(seen).toHaveLength(1);
    await jest.advanceTimersByTimeAsync(1);
    expect(seen).toHaveLength(2);
    await end(1);
    await jest.advanceTimersByTimeAsync(10_000);
    expect(seen).toHaveLength(2);
  });

  it('stop waits for the current run and starts no other', async () => {
    const { paced, seen, end } = setup();
    paced.request();
    paced.request();
    let stopped = false;
    const stopping = paced.stop().then(() => (stopped = true));
    await jest.advanceTimersByTimeAsync(5000);
    expect(stopped).toBe(false);
    await end(0);
    await stopping;
    paced.request();
    await jest.advanceTimersByTimeAsync(5000);
    expect(seen).toHaveLength(1);
    expect(jest.getTimerCount()).toBe(0);
  });
});
