/** tear property tests for localStorage history merging and capping. */
import { afterEach, expect } from "bun:test";
import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/bun";
import { mergePointLists, mergePointStores, readPointStore, writePointStore, type PointStore } from "@/lib/local-history";

type P = { timestamp: string; v: number };
const ts = (minute: number) => new Date(Date.UTC(2026, 0, 1, 0, minute)).toISOString();

// A sorted list with unique timestamps from a small minute range (0..8) so
// the two sides overlap often; `tag` tells which side a point came from.
const list = (tag: number) =>
  gen.uniqueArray(gen.int({ min: 0, max: 8 }), { maxLength: 6 }).map((mins) =>
    [...mins].sort((a, b) => a - b).map((m): P => ({ timestamp: ts(m), v: tag * 100 + m })),
  );

function expectUnion(merged: readonly P[], left: readonly P[], right: readonly P[]): void {
  const times = merged.map((p) => Date.parse(p.timestamp));
  for (let i = 1; i < times.length; i += 1) expect(times[i], "sorted-strictly").toBeGreaterThan(times[i - 1]);
  const all = new Set([...left, ...right].map((p) => p.timestamp));
  expect(merged.map((p) => p.timestamp).sort(), "union-of-timestamps").toEqual([...all].sort());
  for (const p of right) expect(merged.includes(p), "right-wins").toBe(true);
}

propTest(
  "mergePointLists: sorted union where current wins ties",
  property(list(1), list(2), (persisted, current) => {
    expectUnion(mergePointLists(persisted, current), persisted, current);
  }),
);

const SERIES = ["a", "b", "c"];
const store = (tag: number) =>
  gen.tuple(gen.option(list(tag)), gen.option(list(tag)), gen.option(list(tag))).map((lists) => {
    const out: Record<string, P[]> = {};
    lists.forEach((l, i) => {
      if (l && l.length > 0) out[SERIES[i]] = l;
    });
    return out as PointStore<P>;
  });

propTest(
  "mergePointStores: per-series union, and returns current exactly when persisted adds nothing",
  property(store(1), store(2), (persisted, current) => {
    const merged = mergePointStores(persisted, current);
    const keys = new Set([...Object.keys(persisted), ...Object.keys(current)]);
    expect(Object.keys(merged).sort(), "all-series-kept").toEqual([...keys].sort());
    for (const key of keys) expectUnion(merged[key], persisted[key] ?? [], current[key] ?? []);
    const addsNothing = [...keys].every(
      (key) =>
        current[key] !== undefined &&
        merged[key].length === current[key].length &&
        merged[key].every((p, i) => p === current[key][i]),
    );
    expect(merged === current, "same-ref-iff-nothing-added").toBe(addsNothing);
  }),
);

// writePointStore needs `window.localStorage`; stand in a Map-backed one.
const g = globalThis as { window?: unknown };
afterEach(() => {
  delete g.window;
});

propTest(
  "writePointStore: caps series and points, dropping the least recently updated series",
  property(store(1), gen.int({ min: 1, max: 4 }), gen.int({ min: 1, max: 3 }), (input, maxPoints, maxSeries) => {
    const data = new Map<string, string>();
    g.window = {
      localStorage: {
        getItem: (k: string) => data.get(k) ?? null,
        setItem: (k: string, v: string) => void data.set(k, v),
      },
    };
    writePointStore("k", input, maxPoints, maxSeries);
    const written = readPointStore("k", (v): v is P => typeof v === "object" && v !== null);
    const keys = Object.keys(written);
    expect(keys.length, "series-capped").toBe(Math.min(maxSeries, Object.keys(input).length));
    const last = (points: readonly P[]) => Date.parse(points[points.length - 1].timestamp);
    for (const key of keys) {
      expect(written[key], "keeps-newest-points").toEqual(input[key].slice(-maxPoints));
    }
    for (const dropped of Object.keys(input).filter((k) => !keys.includes(k))) {
      for (const kept of keys) {
        expect(last(input[dropped]), "drops-least-recent").toBeLessThanOrEqual(last(input[kept]));
      }
    }
  }),
);
