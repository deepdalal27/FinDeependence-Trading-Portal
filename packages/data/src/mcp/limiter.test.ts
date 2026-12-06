import { describe, expect, it } from "vitest";
import { RateLimiter, withRetry } from "./limiter.js";
import { McpToolError } from "./types.js";

describe("RateLimiter", () => {
  it("never exceeds the concurrency limit", async () => {
    const lim = new RateLimiter(100, 2);
    let inFlight = 0;
    let peak = 0;
    await Promise.all(
      Array.from({ length: 8 }, () =>
        lim.schedule(async () => {
          inFlight++;
          peak = Math.max(peak, inFlight);
          await new Promise((r) => setTimeout(r, 5));
          inFlight--;
        }),
      ),
    );
    expect(peak).toBe(2);
  });

  it("spaces call starts to the per-second limit", async () => {
    const lim = new RateLimiter(5, 10);
    const starts: number[] = [];
    const t0 = Date.now();
    await Promise.all(Array.from({ length: 7 }, () => lim.schedule(async () => void starts.push(Date.now() - t0))));
    expect(starts.filter((s) => s < 900).length).toBeLessThanOrEqual(5);
    expect(Math.max(...starts)).toBeGreaterThanOrEqual(900);
  });
});

describe("withRetry", () => {
  const opts = { retries: 3, baseDelayMs: 1, maxDelayMs: 2, sleep: async () => undefined };
  it("retries retryable errors then succeeds", async () => {
    let n = 0;
    const v = await withRetry(async () => {
      if (++n < 3) throw new McpToolError("s", "t", "boom", true);
      return "ok";
    }, { ...opts, isRetryable: (e) => e instanceof McpToolError && e.retryable });
    expect(v).toBe("ok");
    expect(n).toBe(3);
  });
  it("does not retry non-retryable errors", async () => {
    let n = 0;
    await expect(withRetry(async () => { n++; throw new Error("bad"); }, { ...opts, isRetryable: () => false })).rejects.toThrow("bad");
    expect(n).toBe(1);
  });
});
