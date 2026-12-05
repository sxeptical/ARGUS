import { describe, expect, test } from "bun:test";
import {
  busHistoryKey,
  normalizeBusHistoryKeys,
  normalizeServiceNo,
  sameServiceNo,
} from "@/lib/bus-service";

describe("bus service numbers", () => {
  test("are compared case-insensitively and trimmed", () => {
    expect(sameServiceNo("12e", "12E")).toBe(true);
    expect(sameServiceNo(" 12E ", "12e")).toBe(true);
    expect(sameServiceNo("12E", "12")).toBe(false);
    expect(sameServiceNo(null, "12E")).toBe(false);
    expect(normalizeServiceNo("12e")).toBe("12E");
  });

  test("history keys share one bucket for differently-cased polls", () => {
    expect(busHistoryKey("83121", "12e")).toBe(busHistoryKey("83121", "12E"));
    expect(busHistoryKey("83121", "12E")).toBe("83121:12E");
  });

  test("saved lowercase keys are normalised and collisions merged", () => {
    const store = normalizeBusHistoryKeys({
      "83121:12e": [
        { timestamp: "2026-01-01T00:00:00.000Z", nextMinutes: 5 },
      ],
      "83121:12E": [
        { timestamp: "2026-01-01T00:05:00.000Z", nextMinutes: 4 },
        { timestamp: "2026-01-01T00:00:00.000Z", nextMinutes: 6 },
      ],
      unrelated: [{ timestamp: "2026-01-01T00:00:00.000Z" }],
    });
    expect(store["83121:12E"]).toEqual([
      { timestamp: "2026-01-01T00:00:00.000Z", nextMinutes: 6 },
      { timestamp: "2026-01-01T00:05:00.000Z", nextMinutes: 4 },
    ]);
    expect(store["83121:12e"]).toBeUndefined();
    expect(store.unrelated).toHaveLength(1);
  });
});
