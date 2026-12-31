/**
 * Counts calls by key in windows of `ms`: all keys start again together, with the
 * first call after a window's end, so nothing is kept for longer than it counts.
 * At most `maxKeys` are held; then the one held longest starts again.
 */
export class Windows {
  private readonly counts = new Map<string, number>();
  private until = -Infinity;

  constructor(
    private readonly ms: number,
    private readonly maxKeys: number,
  ) {}

  /** Counts a call; false when the key has had more than `limit` in this window. */
  hit(key: string, limit: number): boolean {
    const now = performance.now();
    if (now >= this.until) {
      this.counts.clear();
      this.until = now + this.ms;
    }
    const count = (this.counts.get(key) ?? 0) + 1;
    if (count === 1 && this.counts.size >= this.maxKeys) {
      const [oldest] = this.counts.keys();
      if (oldest !== undefined) this.counts.delete(oldest);
    }
    this.counts.set(key, count);
    return count <= limit;
  }

  get size(): number {
    return this.counts.size;
  }
}
