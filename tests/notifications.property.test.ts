/** tear property tests for the notification diff/merge helpers. */
import { expect } from "bun:test";
import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/bun";
import { diffSignals, mergeActiveSignals, SIGNAL_CATEGORIES, type SeenSignals, type SignalsLoaded } from "@/lib/notifications";
import type { SignalCategory, SignalRow } from "@/lib/signals";

const IDS = ["rail:a", "rail:b", "storm:lightning", "storm:heavy-rain", "road:1", "road:2", "weather:psi-unhealthy"];
const categoryOf = (id: string) => id.split(":")[0] as SignalCategory;
const row = (id: string, text = "t"): SignalRow => ({ id, category: categoryOf(id), tone: "danger", text });

const idSubset = gen.array(gen.bool(), { minLength: IDS.length, maxLength: IDS.length }).map((bits) =>
  IDS.filter((_, i) => bits[i]),
);
const loadedGen = gen
  .array(gen.bool(0.8), { minLength: 4, maxLength: 4 })
  .map((bits) => Object.fromEntries(SIGNAL_CATEGORIES.map((c, i) => [c, bits[i]])) as SignalsLoaded);

const poll = gen.record({ present: idSubset, loaded: loadedGen, unknown: idSubset });

propTest(
  "diffSignals: a signal re-alerts only after its loaded feed showed it cleared",
  property(gen.array(poll, { minLength: 1, maxLength: 6 }), (polls) => {
    let seen: SeenSignals = {};
    // Per id: has it been reported (or baselined) and not cleared since?
    const live = new Set<string>();
    const baselined = new Set<SignalCategory>();
    for (const p of polls) {
      const rows = p.present.map((id) => row(id));
      const result = diffSignals(seen, rows, p.loaded, new Set(p.unknown));
      const freshIds = result.fresh.map((s) => s.id);
      expect(new Set(freshIds).size, "fresh-unique").toBe(freshIds.length);
      for (const id of freshIds) {
        expect(p.loaded[categoryOf(id)], "fresh-only-when-loaded").toBe(true);
        expect(baselined.has(categoryOf(id)), "first-load-is-baseline").toBe(true);
        expect(live.has(id), "no-repeat-alert").toBe(false);
        expect(p.present.includes(id), "fresh-is-present").toBe(true);
      }
      for (const category of SIGNAL_CATEGORIES) {
        const ids = result.seen[category];
        if (ids) expect(new Set(ids).size, "seen-unique").toBe(ids.length);
        if (!p.loaded[category]) {
          expect(result.seen[category], "unloaded-untouched").toEqual(seen[category]);
          continue;
        }
        baselined.add(category);
        for (const id of IDS.filter((i) => categoryOf(i) === category)) {
          if (p.present.includes(id)) live.add(id);
          else if (!p.unknown.includes(id)) live.delete(id);
        }
      }
      // Present signals in loaded categories are now known.
      for (const id of p.present) {
        if (p.loaded[categoryOf(id)]) expect(result.seen[categoryOf(id)], "present-now-seen").toContain(id);
      }
      seen = result.seen;
    }
  }),
);

const text = gen.constantFrom("a", "b");
const rowsGen = gen.array(gen.tuple(gen.constantFrom(...IDS), text), { maxLength: 5 }).map((pairs) => {
  const byId = new Map(pairs.map(([id, t]) => [id, row(id, t)]));
  return [...byId.values()];
});

propTest(
  "mergeActiveSignals: keeps ids unique, keeps fresh, drops cleared, returns current when unchanged",
  property(rowsGen, rowsGen, rowsGen, idSubset, (current, fresh, active, unknownList) => {
    const unknown = new Set(unknownList);
    const merged = mergeActiveSignals(current, fresh, active, unknown);
    const ids = merged.map((s) => s.id);
    expect(new Set(ids).size, "merged-unique").toBe(ids.length);
    for (const s of fresh) expect(ids, "fresh-included").toContain(s.id);
    const activeIds = new Set(active.map((s) => s.id));
    for (const s of current) {
      const kept = ids.includes(s.id);
      if (activeIds.has(s.id) || unknown.has(s.id)) expect(kept, "active-or-unknown-kept").toBe(true);
      else if (!fresh.some((f) => f.id === s.id)) expect(kept, "cleared-dropped").toBe(false);
    }
    for (const s of merged) {
      const a = active.find((x) => x.id === s.id);
      if (a && current.some((c) => c.id === s.id)) expect(s.text, "kept-row-updated").toBe(a.text);
    }
    // Merging the result again with nothing new is a no-op returning the same array.
    const again = mergeActiveSignals(merged, [], [...merged], new Set());
    expect(again, "idempotent-same-ref").toBe(merged);
  }),
);
