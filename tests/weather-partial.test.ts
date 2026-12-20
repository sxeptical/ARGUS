import { describe, expect, test } from "bun:test";
import { buildSignalDigest, unknownSignalIds } from "@/lib/signals";
import { diffSignals, mergeActiveSignals } from "@/lib/notifications";
import { PARTIAL_WEATHER_POLL_MS, weatherRefreshInterval } from "@/lib/weather-poll";
import type { WeatherAlerts, WeatherData, WeatherFeed } from "@/types";

const baseWeather = {
  psi: null,
  psiStatus: "Unknown",
  psiRegions: { north: null, south: null, east: null, west: null, central: null },
} as unknown as WeatherData;

describe("partial weather", () => {
  test("polls sooner while any feed is missing", () => {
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

  // The lifecycle the dashboard runs: digest + unknown ids through diffSignals.
  const ALL_LOADED = { rail: true, road: true, weather: true, storm: true };
  const calmAlerts: WeatherAlerts = {
    lightning: { strikes: 0, groundStrikes: 0, areas: [], lastStrikeAt: null },
    rain: {
      observedAt: "x",
      stationCount: 80,
      rainingStations: 0,
      maxMm: 0,
      peakMm: 0,
      rainingAreas: [],
      heavyAreas: [],
    },
  };
  const healthyPsi: WeatherData = { ...baseWeather, psi: 151, psiStatus: "Unhealthy" };
  const step = (seen: Parameters<typeof diffSignals>[0], weather: WeatherData) =>
    diffSignals(
      seen,
      buildSignalDigest({ trainAlerts: [], incidents: [], weather, weatherAlerts: calmAlerts }),
      ALL_LOADED,
      unknownSignalIds(calmAlerts, weather),
    );

  test("missing PSI feed holds the unhealthy signal instead of re-alerting on return", () => {
    const missingPsi: WeatherData = {
      ...baseWeather,
      psi: null,
      psiStatus: "Unknown",
      missingFeeds: ["psi"],
    };
    expect([...unknownSignalIds(calmAlerts, missingPsi)]).toContain("weather:psi-unhealthy");

    const baseline = step({}, healthyPsi);
    expect(baseline.seen.weather).toEqual(["weather:psi-unhealthy"]);

    const whileMissing = step(baseline.seen, missingPsi);
    expect(whileMissing.seen.weather).toEqual(["weather:psi-unhealthy"]);
    // The retained toast/bell row is likewise kept while PSI is unknown.
    const row = buildSignalDigest({
      trainAlerts: [],
      incidents: [],
      weather: healthyPsi,
      weatherAlerts: calmAlerts,
    })[0];
    expect(
      mergeActiveSignals([row!], [], [], unknownSignalIds(calmAlerts, missingPsi)),
    ).toEqual([row]);

    const returned = step(whileMissing.seen, healthyPsi);
    expect(returned.fresh).toEqual([]);
  });

  test("a genuinely cleared PSI signal still drops its seen id and re-alerts on recurrence", () => {
    const calmPsi: WeatherData = { ...baseWeather, psi: 60, psiStatus: "Moderate" };
    const baseline = step({}, healthyPsi);

    const cleared = step(baseline.seen, calmPsi);
    expect(cleared.seen.weather).toEqual([]);

    const recurred = step(cleared.seen, healthyPsi);
    expect(recurred.fresh.map((signal) => signal.id)).toEqual(["weather:psi-unhealthy"]);
  });

  test("missing non-PSI weather feeds do not hold the PSI signal", () => {
    const calmPsi: WeatherData = { ...baseWeather, psi: 60, psiStatus: "Moderate" };
    const otherFeeds: WeatherFeed[] = [
      "forecast",
      "temperature",
      "humidity",
      "uv",
      "pm25",
      "fourDay",
      "twentyFourHour",
    ];
    for (const feed of otherFeeds) {
      const weather: WeatherData = { ...calmPsi, missingFeeds: [feed] };
      expect(unknownSignalIds(calmAlerts, weather).has("weather:psi-unhealthy")).toBe(false);
      // PSI data itself says the signal cleared, so the seen id still drops.
      expect(step({ weather: ["weather:psi-unhealthy"] }, weather).seen.weather).toEqual([]);
    }
  });

  test("missing lightning or rain feeds hold their storm signals through diffSignals", () => {
    const stormy: WeatherAlerts = {
      lightning: { strikes: 3, groundStrikes: 1, areas: ["Bedok"], lastStrikeAt: "x" },
      rain: { ...calmAlerts.rain!, heavyAreas: ["Bedok"], peakMm: 7 },
    };
    const digestFor = (alerts: WeatherAlerts) =>
      buildSignalDigest({
        trainAlerts: [],
        incidents: [],
        weather: healthyPsi,
        weatherAlerts: alerts,
      });
    const baseline = diffSignals({}, digestFor(stormy), ALL_LOADED, unknownSignalIds(stormy, healthyPsi));
    expect(baseline.seen.storm).toEqual(["storm:lightning", "storm:heavy-rain"]);

    const lightningGone: WeatherAlerts = { ...stormy, lightning: null };
    const held = diffSignals(
      baseline.seen,
      digestFor(lightningGone),
      ALL_LOADED,
      unknownSignalIds(lightningGone, healthyPsi),
    );
    expect(held.seen.storm).toContain("storm:lightning");

    const rainGone: WeatherAlerts = { ...stormy, rain: null };
    const heldRain = diffSignals(
      baseline.seen,
      digestFor(rainGone),
      ALL_LOADED,
      unknownSignalIds(rainGone, healthyPsi),
    );
    expect(heldRain.seen.storm).toContain("storm:heavy-rain");
    expect(
      diffSignals(held.seen, digestFor(stormy), ALL_LOADED, unknownSignalIds(stormy, healthyPsi)).fresh
        .filter((signal) => signal.category === "storm"),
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
