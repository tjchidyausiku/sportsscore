/**
 * Runs one task on request: at most once every `gapMs`, never two at a time. A
 * request during a run or a pause leads to one more run after it, so the last
 * request is always followed by a whole run. A run that fails is repeated.
 */
export class Paced {
  private running: Promise<void> | null = null;
  private again = false;
  private timer: NodeJS.Timeout | undefined;
  private startedAt = -Infinity;
  private stopped = false;

  constructor(
    private readonly task: () => Promise<void>,
    private readonly gapMs: number,
    private readonly retryMs: number,
  ) {}

  request(): void {
    if (this.running) this.again = true;
    else if (this.timer === undefined) this.after(this.startedAt + this.gapMs - performance.now());
  }

  /** No run starts after this. Resolves when the current one is over. */
  async stop(): Promise<void> {
    this.stopped = true;
    clearTimeout(this.timer);
    await this.running;
  }

  private after(ms: number): void {
    if (this.stopped) return;
    if (ms <= 0) this.run();
    else this.timer = setTimeout(() => this.run(), ms);
  }

  private run(): void {
    this.timer = undefined;
    this.startedAt = performance.now();
    this.again = false;
    this.running = this.task().then(
      () => {
        this.running = null;
        if (this.again) this.request();
      },
      () => {
        this.running = null;
        this.after(this.retryMs);
      },
    );
  }
}
