import { describe, expect, test } from "bun:test";
import { buildRainMapData, quietRainSummary } from "@/lib/rain-map";
import type { RainOutlook, WeatherAlerts } from "@/types";

const EMPTY_STORMS: WeatherAlerts = { rain: null, lightning: null };
const EMPTY_OUTLOOK: RainOutlook = { nextTwoHours: null, periods: [] };
const DRY_RAIN = {
  observedAt: "2026-01-01T00:00:00Z",
  stationCount: 10,
  rainingStations: 0,
  peakMm: 0,
  maxMm: 0,
  heavyAreas: [],
  rainingAreas: [],
};
const QUIET_LIGHTNING = {
  strikes: 0,
  groundStrikes: 0,
  lastStrikeAt: null,
  areas: [],
};

describe("rain map availability", () => {
  test("tracks each feed independently", () => {
    expect(buildRainMapData("now", EMPTY_STORMS, EMPTY_OUTLOOK).available).toEqual({
      rain: false,
      lightning: false,
      outlook: false,
    });
    expect(
      buildRainMapData("now", { rain: null, lightning: QUIET_LIGHTNING }, EMPTY_OUTLOOK).available,
    ).toEqual({ rain: false, lightning: true, outlook: false });
    expect(
      buildRainMapData("now", { rain: DRY_RAIN, lightning: null }, EMPTY_OUTLOOK).available,
    ).toEqual({ rain: true, lightning: false, outlook: false });
  });

  test("a complete current feed with no rain is available and clear", () => {
    const result = buildRainMapData(
      "now",
      { rain: DRY_RAIN, lightning: QUIET_LIGHTNING },
      EMPTY_OUTLOOK,
    );
    expect(result.available).toEqual({ rain: true, lightning: true, outlook: false });
    expect(result.active).toEqual([]);
  });

  test("tracks the two-hour outlook independently of the current feeds", () => {
    expect(buildRainMapData("2h", EMPTY_STORMS, EMPTY_OUTLOOK).available).toEqual({
      rain: false,
      lightning: false,
      outlook: false,
    });
    const outlook: RainOutlook = {
      nextTwoHours: { validFrom: null, validTo: null, areaCount: 47, rain: [] },
      periods: [],
    };
    const result = buildRainMapData("2h", EMPTY_STORMS, outlook);
    expect(result.available).toEqual({ rain: false, lightning: false, outlook: true });
    expect(result.active).toEqual([]);
  });
});

describe("rain row when nothing is active", () => {
  const all = { rain: true, lightning: true, outlook: true };

  test("says Dry when every feed is present", () => {
    expect(quietRainSummary(all)).toBe("Dry");
  });

  test("keeps a valid dry 2-hour outlook when both current feeds are missing", () => {
    expect(quietRainSummary({ rain: false, lightning: false, outlook: true })).toBe(
      "2h dry · rain & lightning unavailable",
    );
  });

  test("names only the missing feeds and never calls missing rain dry", () => {
    expect(quietRainSummary({ ...all, rain: false })).toBe("No lightning · rain unavailable");
    expect(quietRainSummary({ ...all, lightning: false })).toBe("Dry · lightning unavailable");
    expect(quietRainSummary({ ...all, outlook: false })).toBe("Dry · 2h unavailable");
  });

  test("says Unavailable only when every feed is missing", () => {
    expect(quietRainSummary({ rain: false, lightning: false, outlook: false })).toBe("Unavailable");
  });
});
