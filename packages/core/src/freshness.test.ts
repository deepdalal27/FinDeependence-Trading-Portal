import { describe, expect, it } from "vitest";
import { classifyFreshness } from "./freshness.js";
import { fromIst } from "./time.js";

describe("classifyFreshness", () => {
  const retrieved = fromIst(2026, 12, 4, 11, 0);
  it("is DELAYED_LIVE within budget during the session", () => {
    const f = classifyFreshness(fromIst(2026, 12, 4, 10, 58), retrieved, fromIst(2026, 12, 4, 11, 0));
    expect(f.status).toBe("DELAYED_LIVE");
    expect(f.label).toMatch(/Delayed/);
  });
  it("is LAGGING when older than the budget during the session", () => {
    expect(classifyFreshness(fromIst(2026, 12, 4, 10, 40), retrieved, fromIst(2026, 12, 4, 11, 0)).status).toBe("LAGGING");
  });
  it("is LAST_CLOSE on a weekend for Friday's close", () => {
    expect(classifyFreshness(fromIst(2026, 12, 4, 16, 0), retrieved, fromIst(2026, 12, 6, 16, 36)).status).toBe("LAST_CLOSE");
  });
  it("is STALE after the staleness limit, and UNKNOWN without a timestamp", () => {
    expect(classifyFreshness(fromIst(2026, 11, 20, 16, 0), retrieved, fromIst(2026, 12, 6, 12, 0)).status).toBe("STALE");
    expect(classifyFreshness(null, retrieved).status).toBe("UNKNOWN");
  });
});
