/** tear property tests: every planned MRT route is a real, consistent path. */
import { expect } from "bun:test";
import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/bun";
import { MRT_OPERATIONAL_LINE_STATIONS } from "@/lib/mrt-network";
import { MRT_ROUTE_MODES, MRT_STATION_NAMES, planMrtRoute, type MrtRoutePlan } from "@/lib/mrt-routing";
import type { TrainServiceAlert } from "@/types";

const adjacent = new Set<string>();
for (const [line, stations] of Object.entries(MRT_OPERATIONAL_LINE_STATIONS)) {
  for (let i = 0; i < stations.length - 1; i += 1) {
    adjacent.add(`${line}|${stations[i]}|${stations[i + 1]}`);
    adjacent.add(`${line}|${stations[i + 1]}|${stations[i]}`);
  }
}
const LINES = Object.keys(MRT_OPERATIONAL_LINE_STATIONS);

const station = gen.constantFrom(...MRT_STATION_NAMES);
const mode = gen.constantFrom(...MRT_ROUTE_MODES);

function expectWellFormed(plan: MrtRoutePlan, start: string, end: string): void {
  expect(plan.start, "plan-start").toBe(start);
  expect(plan.end, "plan-end").toBe(end);
  expect(plan.stations[0], "stations-start").toBe(start);
  expect(plan.stations.at(-1), "stations-end").toBe(end);
  for (let i = 1; i < plan.stations.length; i += 1) {
    expect(plan.stations[i], "no-repeated-station").not.toBe(plan.stations[i - 1]);
  }
  if (start === end) return;
  expect(plan.segments.length, "has-segments").toBeGreaterThan(0);
  expect(plan.segments[0].from, "first-segment-from-start").toBe(start);
  expect(plan.segments.at(-1)!.to, "last-segment-to-end").toBe(end);
  expect(plan.transfers, "transfers-match-segments").toBe(plan.segments.length - 1);
  const flattened: string[] = [];
  plan.segments.forEach((seg, index) => {
    if (index > 0) expect(seg.from, "segments-chain").toBe(plan.segments[index - 1].to);
    expect(seg.stations[0], "segment-from").toBe(seg.from);
    expect(seg.stations.at(-1), "segment-to").toBe(seg.to);
    expect(seg.stops, "stops-count").toBe(seg.stations.length - 1);
    expect(seg.stops, "segment-rides").toBeGreaterThan(0);
    for (let i = 0; i < seg.stations.length - 1; i += 1) {
      const hop = `${seg.line}|${seg.stations[i]}|${seg.stations[i + 1]}`;
      expect(adjacent.has(hop), `hop-adjacent ${hop}`).toBe(true);
    }
    flattened.push(...(index === 0 ? seg.stations : seg.stations.slice(1)));
  });
  expect(flattened, "stations-follow-segments").toEqual(plan.stations);
  expect(plan.estimatedMinutes, "minutes-positive").toBeGreaterThan(0);
}

propTest(
  "mrt routing: plans are well-formed paths in every mode",
  property(station, station, mode, (start, end, m) => {
    const plan = planMrtRoute(start, end, { mode: m });
    expect(plan, "route-exists").not.toBeNull();
    expectWellFormed(plan!, start, end);
  }),
);

propTest(
  "mrt routing: fastest is symmetric and no mode beats it on time; fewest-transfers never has more transfers",
  property(station, station, (a, b) => {
    const there = planMrtRoute(a, b, { mode: "fastest" })!;
    const back = planMrtRoute(b, a, { mode: "fastest" })!;
    expect(there.estimatedMinutes, "fastest-symmetric").toBeCloseTo(back.estimatedMinutes, 9);
    const fewest = planMrtRoute(a, b, { mode: "fewest-transfers" })!;
    expect(fewest.transfers, "fewest-transfers-minimal").toBeLessThanOrEqual(there.transfers);
    expect(fewest.estimatedMinutes + 1e-9, "fastest-is-fastest").toBeGreaterThanOrEqual(there.estimatedMinutes);
    const quiet = planMrtRoute(a, b, { mode: "less-crowded" })!;
    // With no crowd readings, less-crowded has nothing to trade time for.
    expect(quiet.estimatedMinutes, "less-crowded-without-data-is-fastest").toBeCloseTo(there.estimatedMinutes, 9);
  }),
);

const alert = gen
  .record({
    lines: gen.array(gen.constantFrom(...LINES), { minLength: 1, maxLength: 2 }),
  })
  .map(
    ({ lines }): TrainServiceAlert => ({
      status: "disrupted",
      message: "Disrupted",
      affectedLines: lines,
      affectedStations: [],
      startTime: null,
      endTime: null,
    }),
  );

propTest(
  "mrt routing: avoiding disruptions never rides a disrupted line unless unavoidable",
  property(station, station, mode, alert, (start, end, m, a) => {
    const plan = planMrtRoute(start, end, { mode: m, trainAlerts: [a], avoidDisruptions: true });
    expect(plan, "route-exists").not.toBeNull();
    expectWellFormed(plan!, start, end);
    const ridesDisrupted = plan!.segments.some((s) => a.affectedLines.includes(s.line));
    expect(ridesDisrupted, "disrupted-iff-flagged").toBe(plan!.segments.some((s) => s.disrupted === true));
    expect(ridesDisrupted, "unavoidable-flag-matches").toBe(plan!.disruptionUnavoidable);
    if (plan!.detouredForDisruption) {
      expect(ridesDisrupted, "detour-is-clean").toBe(false);
      expect(plan!.extraMinutesVsNormal, "detour-extra-nonnegative").toBeGreaterThanOrEqual(0);
    }
    // Whatever was chosen, the plan with disruptions ignored is never slower.
    const ignored = planMrtRoute(start, end, { mode: m, trainAlerts: [a], avoidDisruptions: false })!;
    if (m === "fastest") {
      expect(plan!.estimatedMinutes + 1e-9, "avoid-costs-time").toBeGreaterThanOrEqual(ignored.estimatedMinutes);
    }
  }),
);

const PREFIXES = ["NS", "EW", "CG", "NE", "CC", "CE", "DT", "TE", "BP", "SE", "SW", "PE", "PW"];
const stationAlert = gen
  .record({
    lines: gen.array(gen.constantFrom(...LINES, "SLRT", "PLRT"), { minLength: 0, maxLength: 2 }),
    codes: gen.array(
      gen.oneOf(
        gen.tuple(gen.constantFrom(...PREFIXES), gen.int({ min: 0, max: 35 })).map(([p, n]) => `${p}${n}`),
        gen.constantFrom("STC", "PTC"),
      ),
      { minLength: 1, maxLength: 3 },
    ),
  })
  .map(
    ({ lines, codes }): TrainServiceAlert => ({
      status: "disrupted",
      message: "Disrupted",
      affectedLines: lines,
      affectedStations: codes,
      startTime: null,
      endTime: null,
    }),
  );

propTest(
  "mrt routing: station-level disruptions are flagged consistently with the chosen route",
  property(station, station, mode, stationAlert, (start, end, m, a) => {
    const plan = planMrtRoute(start, end, { mode: m, trainAlerts: [a] })!;
    expect(plan, "route-exists").not.toBeNull();
    expectWellFormed(plan, start, end);
    const disruptedSegments = plan.segments.filter((s) => s.disrupted);
    expect(disruptedSegments.length > 0, "unavoidable-iff-disrupted-segment").toBe(plan.disruptionUnavoidable);
    expect([...plan.disruption.lines].sort(), "disruption-lines-match-segments").toEqual(
      [...new Set(disruptedSegments.map((s) => s.line))].sort(),
    );
    if (plan.detouredForDisruption) {
      expect(plan.avoidedDisruptedLines.length, "detour-names-avoided-lines").toBeGreaterThan(0);
    }
  }),
);
