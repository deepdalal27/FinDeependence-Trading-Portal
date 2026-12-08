import { describe, expect, it } from "vitest";
import { retryOnce } from "./backtest.js";

describe("retryOnce (the backtest's final write)", () => {
  it("writes once when the write succeeds", async () => {
    let calls = 0;
    expect(await retryOnce(async () => ++calls, undefined, 0)).toBe(1);
    expect(calls).toBe(1);
  });

  it("retries a failed write once, logging the database's own message", async () => {
    let calls = 0;
    const logged: string[] = [];
    const write = async () => {
      if (++calls === 1) throw Object.assign(new Error("Failed query: insert into backtest_runs"), { cause: new Error("Connection terminated unexpectedly") });
      return 7;
    };
    expect(await retryOnce(write, (m) => logged.push(m), 0)).toBe(7);
    expect(calls).toBe(2);
    expect(logged).toEqual(["database write failed (Connection terminated unexpectedly); retrying once"]);
  });

  it("gives up after the second failure", async () => {
    let calls = 0;
    await expect(retryOnce(async () => { calls++; throw new Error("still failing"); }, undefined, 0)).rejects.toThrow("still failing");
    expect(calls).toBe(2);
  });
});
