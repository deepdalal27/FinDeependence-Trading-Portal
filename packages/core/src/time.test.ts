import { describe, expect, it } from "vitest";
import { addMonths, fromIst, isIsoDate, istDate, isWithinRegularSessionHours, parseNseTimestamp } from "./time.js";

describe("parseNseTimestamp", () => {
  it("parses ISO-like IST timestamps", () => {
    expect(parseNseTimestamp("2026-12-04 16:00:28")?.toISOString()).toBe("2026-12-04T10:30:28.000Z");
  });
  it("parses dd-MMM-yyyy HH:mm[:ss] IST timestamps", () => {
    expect(parseNseTimestamp("04-Dec-2026 15:40:00")?.toISOString()).toBe("2026-12-04T10:10:00.000Z");
    expect(parseNseTimestamp("04-Dec-2026 15:40")?.toISOString()).toBe("2026-12-04T10:10:00.000Z");
  });
  it("returns null for unknown formats instead of guessing", () => {
    expect(parseNseTimestamp("Dec 4 2026")).toBeNull();
    expect(parseNseTimestamp("")).toBeNull();
    expect(parseNseTimestamp(undefined)).toBeNull();
    expect(parseNseTimestamp("04-Xyz-2026 15:40")).toBeNull();
  });
});

describe("IST calendar helpers", () => {
  it("istDate crosses midnight correctly", () => {
    expect(istDate(new Date("2026-12-04T18:29:59Z"))).toBe("2026-12-04");
    expect(istDate(new Date("2026-12-04T18:30:00Z"))).toBe("2026-12-05");
  });
  it("session hours are 09:15–15:30 IST on weekdays", () => {
    expect(isWithinRegularSessionHours(fromIst(2026, 12, 4, 9, 14))).toBe(false);
    expect(isWithinRegularSessionHours(fromIst(2026, 12, 4, 9, 15))).toBe(true);
    expect(isWithinRegularSessionHours(fromIst(2026, 12, 4, 15, 30))).toBe(true);
    expect(isWithinRegularSessionHours(fromIst(2026, 12, 4, 15, 31))).toBe(false);
    expect(isWithinRegularSessionHours(fromIst(2026, 12, 6, 11, 0))).toBe(false); // Sunday
  });
  it("addMonths clamps to month end", () => {
    expect(addMonths("2026-03-31", -1)).toBe("2026-02-28");
    expect(addMonths("2024-03-31", -1)).toBe("2024-02-29");
    expect(addMonths("2026-01-15", -3)).toBe("2025-10-15");
    expect(addMonths("2026-11-30", 2)).toBe("2027-01-30");
  });
  it("isIsoDate rejects impossible dates", () => {
    expect(isIsoDate("2026-02-30")).toBe(false);
    expect(isIsoDate("2026-12-04")).toBe(true);
  });
});
