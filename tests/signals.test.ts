import { describe, expect, test } from "bun:test";
import { buildSignalDigest } from "@/lib/signals";
import type { WeatherData } from "@/types";

const weather = (psiStatus: WeatherData["psiStatus"], psi: number | null = 42) =>
  ({ psiStatus, psi } as WeatherData);

describe("buildSignalDigest", () => {
  test("orders rail, road, then weather signals", () => {
    const digest = buildSignalDigest({
      trainAlerts: [{ status: "disrupted", affectedLines: ["EWL", "NSL"], message: "No service. Use buses.", affectedStations: [], startTime: null, endTime: null }],
      incidents: [{ id: "1", type: "Accident", lat: 1, lng: 103, message: "Road blocked" }],
      weather: weather("Unhealthy", 151),
    });
    expect(digest.map((row) => row.category)).toEqual(["rail", "road", "weather"]);
    expect(digest[0]?.text).toBe("EWL, NSL: No service");
    expect(digest[2]?.text).toBe("PSI 151 (Unhealthy)");
    expect(digest[2]?.tone).toBe("danger");
  });

  test("maps incident tones and preserves the full road digest", () => {
    const digest = buildSignalDigest({
      trainAlerts: [],
      incidents: [
        { id: "1", type: "Accident", lat: 1, lng: 103, message: "a" },
        { id: "2", type: "Vehicle Breakdown", lat: 1, lng: 103, message: "b" },
        { id: "3", type: "Other", lat: 1, lng: 103, message: "c" },
      ],
      weather: weather("Good"),
    });
    expect(digest.map((row) => row.tone)).toEqual(["danger", "warning", "muted"]);
  });

  test("returns an empty digest for nominal empty inputs", () => {
    expect(buildSignalDigest({ trainAlerts: [], incidents: [], weather: weather("Good") })).toEqual([]);
  });

  test("only emits a weather signal above PSI 100", () => {
    expect(buildSignalDigest({ trainAlerts: [], incidents: [], weather: weather("Moderate", 100) })).toEqual([]);
    expect(
      buildSignalDigest({ trainAlerts: [], incidents: [], weather: weather("Very Unhealthy", 250) }),
    ).toEqual([{ id: "weather:psi-unhealthy", category: "weather", tone: "danger", text: "PSI 250 (Very Unhealthy)" }]);
  });

  test("keeps ids stable when a signal's wording or reading changes", () => {
    const build = (message: string, psi: number) =>
      buildSignalDigest({
        trainAlerts: [{ status: "disrupted", affectedLines: ["NSL", "EWL"], message, affectedStations: [], startTime: "2026-11-02T08:00", endTime: null }],
        incidents: [{ id: "abc", type: "Accident", lat: 1, lng: 103, message: "Road blocked" }],
        weather: weather("Unhealthy", psi),
      }).map((row) => row.id);
    expect(build("Delays.", 120)).toEqual(build("Service restored soon.", 180));
    expect(build("Delays.", 120)).toEqual([
      "rail:EWL,NSL:2026-11-02T08:00",
      "road:abc",
      "weather:psi-unhealthy",
    ]);
  });

  test("gives a disruption that spreads to another line a new id", () => {
    const railId = (affectedLines: string[]) =>
      buildSignalDigest({
        trainAlerts: [{ status: "disrupted", affectedLines, message: "Delays.", affectedStations: [], startTime: null, endTime: null }],
        incidents: [],
        weather: weather("Good"),
      })[0]?.id;
    expect(railId(["EWL"])).not.toBe(railId(["EWL", "NSL"]));
    expect(railId([])).toBe("rail:network:unknown");
  });

  test("attaches map locations for road, rail, storm, and regional PSI signals", () => {
    const digest = buildSignalDigest({
      trainAlerts: [
        {
          status: "disrupted",
          affectedLines: ["East West Line"],
          affectedStations: ["EW13"],
          message: "Delays at City Hall.",
          startTime: null,
          endTime: null,
        },
        {
          status: "disrupted",
          affectedLines: ["North South Line"],
          affectedStations: ["NS1", "NS2"],
          message: "Delays between Jurong East and Bukit Batok.",
          startTime: "2026-12-01T08:00",
          endTime: null,
        },
      ],
      incidents: [
        { id: "inc-1", type: "Accident", lat: 1.334, lng: 103.856, message: "PIE crash" },
        { id: "inc-bad", type: "Other", lat: Number.NaN, lng: 103.85, message: "No coords" },
      ],
      weather: {
        psi: 145,
        psiStatus: "Unhealthy",
        psiRegions: { north: 90, south: 110, east: 145, west: 88, central: 105 },
      } as WeatherData,
      weatherAlerts: {
        lightning: {
          strikes: 6,
          groundStrikes: 2,
          areas: ["Bishan", "Toa Payoh"],
          lastStrikeAt: "2026-12-01T03:00:00Z",
        },
        rain: {
          observedAt: "2026-12-01T03:00:00Z",
          stationCount: 40,
          rainingStations: 5,
          maxMm: 8.5,
          peakMm: 10.2,
          rainingAreas: ["Tampines", "Bedok"],
          heavyAreas: ["Tampines"],
        },
      },
    });

    const singleStation = digest.find((row) => row.id === "rail:East West Line:unknown");
    expect(singleStation?.location?.zoom).toBe(15);
    expect(singleStation?.location?.lat).toBeGreaterThan(1.28);
    expect(singleStation?.location?.lng).toBeGreaterThan(103.84);

    const multiStation = digest.find((row) => row.id === "rail:North South Line:2026-12-01T08:00");
    expect(multiStation?.location?.zoom).toBe(13.5);
    expect(multiStation?.location?.lat).toBeGreaterThan(1.32);

    const lightning = digest.find((row) => row.id === "storm:lightning");
    expect(lightning?.location).toEqual({ lat: 1.350772, lng: 103.839, zoom: 13 });

    const heavyRain = digest.find((row) => row.id === "storm:heavy-rain");
    expect(heavyRain?.location).toEqual({ lat: 1.345, lng: 103.944, zoom: 13 });

    const road = digest.find((row) => row.id === "road:inc-1");
    expect(road?.location).toEqual({ lat: 1.334, lng: 103.856, zoom: 15 });

    const roadNoCoords = digest.find((row) => row.id === "road:inc-bad");
    expect(roadNoCoords?.location).toBeUndefined();

    const psi = digest.find((row) => row.id === "weather:psi-unhealthy");
    expect(psi?.location).toEqual({ lat: 1.35735, lng: 103.94, zoom: 12 });
  });
});
