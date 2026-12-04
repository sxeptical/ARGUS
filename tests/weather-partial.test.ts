import { describe, expect, test } from "bun:test";
import { buildSignalDigest } from "@/lib/signals";
import { PARTIAL_WEATHER_POLL_MS, weatherRefreshInterval } from "@/lib/weather-poll";
import type { WeatherData } from "@/types";

const baseWeather = {
  psi: null,
  psiStatus: "Unknown",
  psiRegions: { north: null, south: null, east: null, west: null, central: null },
} as unknown as WeatherData;

describe("partial weather", () => {
  test("polls sooner while any feed is missing", () => {
    expect(weatherRefreshInterval(false, 300_000)).toBe(300_000);
    expect(weatherRefreshInterval(false, 300_000)).toBe(300_000);
    expect(weatherRefreshInterval(true, 300_000)).toBe(
      PARTIAL_WEATHER_POLL_MS,
    );
    expect(PARTIAL_WEATHER_POLL_MS).toBe(30_000);
  });

  test("missing readings do not create weather or storm signals", () => {
    expect(
      buildSignalDigest({
        trainAlerts: [],
        incidents: [],
        weather: { ...baseWeather, missingFeeds: ["psi", "temperature", "uv"] },
        weatherAlerts: { rain: null, lightning: null },
      }),
    ).toEqual([]);
  });

  test("known unhealthy PSI still alerts while another feed is missing", () => {
    const digest = buildSignalDigest({
      trainAlerts: [],
      incidents: [],
      weather: {
        ...baseWeather,
        psi: 151,
        psiStatus: "Unhealthy",
        missingFeeds: ["temperature"],
      },
    });
    expect(digest.map((signal) => signal.id)).toEqual(["weather:psi-unhealthy"]);
  });
});
