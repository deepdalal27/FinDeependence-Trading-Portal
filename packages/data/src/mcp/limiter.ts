/**
 * Client-side throttle: at most `maxPerSecond` call starts per rolling second and at most
 * `maxConcurrency` calls in flight. Keeps us well inside the public NSE MCP servers' fair use.
 */
export class RateLimiter {
  private inFlight = 0;
  private readonly starts: number[] = [];
  private readonly queue: Array<() => void> = [];
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly maxPerSecond: number,
    private readonly maxConcurrency: number,
    private readonly now: () => number = () => Date.now(),
  ) {
    if (!(maxPerSecond > 0) || !(maxConcurrency > 0)) throw new Error("RateLimiter limits must be positive");
  }

  async schedule<T>(fn: () => Promise<T>): Promise<T> {
    await new Promise<void>((resolve) => {
      this.queue.push(resolve);
      this.pump();
    });
    try {
      return await fn();
    } finally {
      this.inFlight--;
      this.pump();
    }
  }

  private pump(): void {
    while (this.queue.length > 0) {
      const t = this.now();
      while (this.starts.length > 0 && t - this.starts[0]! >= 1000) this.starts.shift();
      if (this.inFlight >= this.maxConcurrency) return;
      if (this.starts.length >= this.maxPerSecond) {
        if (!this.timer) {
          const wait = 1000 - (t - this.starts[0]!) + 1;
          this.timer = setTimeout(() => {
            this.timer = null;
            this.pump();
          }, wait);
        }
        return;
      }
      this.starts.push(t);
      this.inFlight++;
      this.queue.shift()!();
    }
  }
}

export interface RetryOptions {
  retries: number;
  baseDelayMs: number;
  maxDelayMs: number;
  isRetryable: (err: unknown) => boolean;
  sleep?: (ms: number) => Promise<void>;
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Exponential backoff with full jitter. */
export async function withRetry<T>(fn: () => Promise<T>, opts: RetryOptions): Promise<T> {
  const sleep = opts.sleep ?? defaultSleep;
  let attempt = 0;
  for (;;) {
    try {
      return await fn();
    } catch (err) {
      if (attempt >= opts.retries || !opts.isRetryable(err)) throw err;
      const cap = Math.min(opts.maxDelayMs, opts.baseDelayMs * 2 ** attempt);
      await sleep(Math.random() * cap);
      attempt++;
    }
  }
}
