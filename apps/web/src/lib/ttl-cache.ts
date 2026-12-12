/**
 * A small in-memory cache with a time to live per entry, and one load at a time per key: callers who ask while a
 * load is running share its result. A failed load is kept for a shorter time, so a feed that is down is not asked
 * again on every request. Each server instance has its own cache.
 */
export class TtlCache<V> {
  private readonly entries = new Map<string, { at: number; ttl: number; value: V }>();
  private readonly pending = new Map<string, Promise<V>>();

  constructor(
    private readonly opts: { ttlMs: number; failTtlMs: number; maxEntries?: number; now?: () => number },
  ) {}

  private now() {
    return this.opts.now?.() ?? Date.now();
  }

  /** The cached value, if it is still fresh. */
  peek(key: string): V | undefined {
    const e = this.entries.get(key);
    if (!e) return undefined;
    if (this.now() - e.at >= e.ttl) {
      this.entries.delete(key);
      return undefined;
    }
    return e.value;
  }

  /**
   * The fresh value for `key`, or the result of `load`. `isFailure` marks a result to keep only for the shorter time
   * (a result, not a thrown error: a load that throws is not cached at all, and the error reaches every waiting caller).
   */
  async get(key: string, load: () => Promise<V>, isFailure: (v: V) => boolean = () => false): Promise<V> {
    const fresh = this.peek(key);
    if (fresh !== undefined) return fresh;
    const running = this.pending.get(key);
    if (running) return running;
    const p = load()
      .then((value) => {
        this.set(key, value, isFailure(value) ? this.opts.failTtlMs : this.opts.ttlMs);
        return value;
      })
      .finally(() => this.pending.delete(key));
    this.pending.set(key, p);
    return p;
  }

  private set(key: string, value: V, ttl: number) {
    this.entries.delete(key);
    this.entries.set(key, { at: this.now(), ttl, value });
    const max = this.opts.maxEntries ?? 2_000;
    // Map keeps insertion order: the first keys are the oldest
    while (this.entries.size > max) this.entries.delete(this.entries.keys().next().value!);
  }

  /** Forgets `key`, so the next `get` loads it again. */
  delete(key: string) {
    this.entries.delete(key);
  }

  get size() {
    return this.entries.size;
  }
}
