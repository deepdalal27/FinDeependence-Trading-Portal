import { describe, expect, it } from "vitest";
import { buildOf, liveBuildDiffers } from "./update";

describe("liveBuildDiffers", () => {
  it("is true only when the live build is another one", () => {
    expect(liveBuildDiffers("a1b2", "c3d4")).toBe(true);
    expect(liveBuildDiffers("a1b2", "a1b2")).toBe(false);
  });

  it("stays quiet when either side does not name a build", () => {
    // A page from a build without an id (local runs) never asks; an answer without one is not a new build.
    expect(liveBuildDiffers("", "c3d4")).toBe(false);
    expect(liveBuildDiffers("a1b2", "")).toBe(false);
    expect(liveBuildDiffers("a1b2", null)).toBe(false);
    expect(liveBuildDiffers("a1b2", 42)).toBe(false);
  });
});

describe("buildOf", () => {
  it("reads the build from an /api/version answer", () => {
    expect(buildOf({ build: "c3d4" })).toBe("c3d4");
    expect(buildOf({ build: "" })).toBe("");
  });

  it("returns null for anything else", () => {
    for (const body of [null, undefined, "c3d4", 7, [], {}, { build: 7 }, { symbols: [] }]) expect(buildOf(body)).toBeNull();
  });
});
