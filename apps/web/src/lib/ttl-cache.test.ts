import { describe, expect, it } from "vitest";
import { TtlCache } from "./ttl-cache";

const clock = () => {
  let t = 0;
  return { now: () => t, advance: (ms: number) => void (t += ms) };
};

describe("TtlCache", () => {
  it("keeps a value for its time to live, then loads again", async () => {
    const c = clock();
    const cache = new TtlCache<number>({ ttlMs: 1_000, failTtlMs: 100, now: c.now });
    let loads = 0;
    const load = async () => ++loads;
    expect(await cache.get("a", load)).toBe(1);
    c.advance(999);
    expect(await cache.get("a", load)).toBe(1);
    c.advance(1);
    expect(await cache.get("a", load)).toBe(2);
  });

  it("shares one running load between callers", async () => {
    const cache = new TtlCache<string>({ ttlMs: 1_000, failTtlMs: 100 });
    let loads = 0;
    let release!: (v: string) => void;
    const load = () => {
      loads++;
      return new Promise<string>((r) => (release = r));
    };
    const a = cache.get("k", load);
    const b = cache.get("k", load);
    release("v");
    expect(await Promise.all([a, b])).toEqual(["v", "v"]);
    expect(loads).toBe(1);
  });

  it("keeps a failed result for the shorter time, and does not cache a thrown error", async () => {
    const c = clock();
    const cache = new TtlCache<string>({ ttlMs: 1_000, failTtlMs: 100, now: c.now });
    let n = 0;
    const down = async () => (++n, "down");
    expect(await cache.get("k", down, (v) => v === "down")).toBe("down");
    c.advance(50);
    expect(await cache.get("k", down, (v) => v === "down")).toBe("down");
    expect(n).toBe(1);
    c.advance(50);
    await cache.get("k", down, (v) => v === "down");
    expect(n).toBe(2);

    let calls = 0;
    const boom = async (): Promise<string> => {
      calls++;
      throw new Error("boom");
    };
    await expect(cache.get("x", boom)).rejects.toThrow("boom");
    await expect(cache.get("x", boom)).rejects.toThrow("boom");
    expect(calls).toBe(2);
  });

  it("drops the oldest entries past its size", async () => {
    const cache = new TtlCache<number>({ ttlMs: 1_000, failTtlMs: 100, maxEntries: 2 });
    await cache.get("a", async () => 1);
    await cache.get("b", async () => 2);
    await cache.get("c", async () => 3);
    expect(cache.size).toBe(2);
    expect(cache.peek("a")).toBeUndefined();
    expect(cache.peek("c")).toBe(3);
  });
});
