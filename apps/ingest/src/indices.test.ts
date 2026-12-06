import { describe, expect, it } from "vitest";
import recorded from "../../../packages/data/src/__fixtures__/nse-index-names.json" with { type: "json" };
import { BENCHMARK_INDEX, TRACKED_INDICES } from "./indices.js";

describe("tracked indices", () => {
  const known = new Set(recorded.names.map((n) => n.toLowerCase()));
  it.each(TRACKED_INDICES.map((i) => i.name))("%s is a name NSE's bhavcopy server actually publishes", (name) => {
    expect(known.has(name.toLowerCase())).toBe(true);
  });
  it("has no duplicates and includes the benchmark", () => {
    const names = TRACKED_INDICES.map((i) => i.name.toLowerCase());
    expect(new Set(names).size).toBe(names.length);
    expect(names).toContain(BENCHMARK_INDEX.toLowerCase());
  });
});
