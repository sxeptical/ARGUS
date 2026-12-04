import { describe, expect, test } from "bun:test";
import { buildRainMapData } from "@/lib/rain-map";
import type { RainOutlook, WeatherAlerts } from "@/types";

const EMPTY_STORMS: WeatherAlerts = { rain: null, lightning: null };
const EMPTY_OUTLOOK: RainOutlook = { nextTwoHours: null, periods: [] };

describe("rain map availability", () => {
  test("reports an unavailable current feed instead of Dry / All clear", () => {
    expect(buildRainMapData("now", EMPTY_STORMS, EMPTY_OUTLOOK).available).toBe(false);
    expect(
      buildRainMapData(
        "now",
        { rain: null, lightning: { strikes: 0, groundStrikes: 0, lastStrikeAt: null, areas: [] } },
        EMPTY_OUTLOOK,
      ).available,
    ).toBe(false);
    expect(
      buildRainMapData(
        "now",
        {
          rain: { observedAt: "2026-01-01T00:00:00Z", stationCount: 10, rainingStations: 0, peakMm: 0, maxMm: 0, heavyAreas: [], rainingAreas: [] },
          lightning: null,
        },
        EMPTY_OUTLOOK,
      ).available,
    ).toBe(false);
  });

  test("a complete current feed with no rain is available and clear", () => {
    const result = buildRainMapData(
      "now",
      {
        rain: { observedAt: "2026-01-01T00:00:00Z", stationCount: 10, rainingStations: 0, peakMm: 0, maxMm: 0, heavyAreas: [], rainingAreas: [] },
        lightning: { strikes: 0, groundStrikes: 0, lastStrikeAt: null, areas: [] },
      },
      EMPTY_OUTLOOK,
    );
    expect(result.available).toBe(true);
    expect(result.active).toEqual([]);
  });

  test("reports an unavailable two-hour outlook, and Dry only when it is empty but present", () => {
    expect(buildRainMapData("2h", EMPTY_STORMS, EMPTY_OUTLOOK).available).toBe(false);
    const outlook: RainOutlook = {
      nextTwoHours: { validFrom: null, validTo: null, areaCount: 47, rain: [] },
      periods: [],
    };
    const result = buildRainMapData("2h", EMPTY_STORMS, outlook);
    expect(result.available).toBe(true);
    expect(result.active).toEqual([]);
  });
});
