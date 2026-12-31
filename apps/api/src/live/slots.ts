/** Places under a key, at most `max` for each. A holder has one place, whatever it asks. */
export class Slots {
  private readonly keys = new Map<object, string>();
  private readonly holders = new Map<string, Set<object>>();

  constructor(private readonly max: number) {}

  /** False when the key has no place left. A holder's place under another key is given up. */
  take(key: string, holder: object): boolean {
    if (this.keys.get(holder) === key) return true;
    if (this.count(key) >= this.max) return false;
    this.release(holder);
    this.keys.set(holder, key);
    this.holders.set(key, (this.holders.get(key) ?? new Set()).add(holder));
    return true;
  }

  release(holder: object): void {
    const key = this.keys.get(holder);
    if (key === undefined) return;
    this.keys.delete(holder);
    const others = this.holders.get(key);
    others?.delete(holder);
    if (others?.size === 0) this.holders.delete(key);
  }

  count(key: string): number {
    return this.holders.get(key)?.size ?? 0;
  }

  /** Who took a place under the key first, of those who still have one. */
  oldest(key: string): object | undefined {
    return this.holders.get(key)?.values().next().value;
  }
}
