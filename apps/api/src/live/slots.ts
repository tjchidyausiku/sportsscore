/** Places under a key, at most `max` for each. A holder has one place, whatever it asks. */
export class Slots {
  private readonly keys = new Map<object, string>();
  private readonly counts = new Map<string, number>();

  constructor(private readonly max: number) {}

  /** False when the key has no place left. A holder's place under another key is given up. */
  take(key: string, holder: object): boolean {
    if (this.keys.get(holder) === key) return true;
    if (this.count(key) >= this.max) return false;
    this.release(holder);
    this.keys.set(holder, key);
    this.counts.set(key, this.count(key) + 1);
    return true;
  }

  release(holder: object): void {
    const key = this.keys.get(holder);
    if (key === undefined) return;
    this.keys.delete(holder);
    const left = this.count(key) - 1;
    if (left > 0) this.counts.set(key, left);
    else this.counts.delete(key);
  }

  has(holder: object): boolean {
    return this.keys.has(holder);
  }

  count(key: string): number {
    return this.counts.get(key) ?? 0;
  }

  holders(): object[] {
    return [...this.keys.keys()];
  }
}
