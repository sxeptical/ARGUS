import { describe, expect, test } from "bun:test";
import { busHistoryKey, normalizeServiceNo, sameServiceNo } from "@/lib/bus-service";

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
});
