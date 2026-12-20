/**
 * tear property tests for the fixed-window rate limiter. The clock is injected
 * by swapping `Date.now` for a counter driven by the generated request gaps.
 */
import { afterEach, expect } from "bun:test";
import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/bun";
import { createRateLimiter } from "@/lib/rate-limit";

const realNow = Date.now;
afterEach(() => {
  Date.now = realNow;
});

const WINDOW_MS = 10;

const scenario = gen.record({
  maxRequests: gen.int({ min: 1, max: 3 }),
  // Gaps between requests in ms; small so window boundaries are hit exactly.
  gaps: gen.array(gen.int({ min: 0, max: 12 }), { minLength: 1, maxLength: 12 }),
  // Requests alternate between a few IPs so buckets must stay independent.
  ips: gen.array(gen.constantFrom("a", "b"), { minLength: 12, maxLength: 12 }),
});

type Hit = { at: number; ip: string; allowed: boolean; remaining: number; resetMs: number };

function drive(maxRequests: number, gaps: number[], ips: string[]): Hit[] {
  const limiter = createRateLimiter();
  let now = 1_000;
  Date.now = () => now;
  const hits: Hit[] = [];
  gaps.forEach((gap, index) => {
    now += gap;
    const ip = ips[index];
    const d = limiter.check(ip, { maxRequests, windowMs: WINDOW_MS, scope: "t" });
    hits.push({ at: now, ip, ...d });
  });
  Date.now = realNow;
  return hits;
}

propTest(
  "rate limiter: decisions are self-consistent and never allow more than max per window",
  property(scenario, ({ maxRequests, gaps, ips }) => {
    const hits = drive(maxRequests, gaps, ips);
    for (const hit of hits) {
      expect(hit.resetMs, "reset-within-window").toBeGreaterThanOrEqual(0);
      expect(hit.resetMs, "reset-within-window").toBeLessThanOrEqual(WINDOW_MS);
      expect(hit.remaining, "remaining-in-range").toBeGreaterThanOrEqual(0);
      expect(hit.remaining, "remaining-in-range").toBeLessThan(maxRequests);
      if (hit.remaining > 0) expect(hit.allowed, "remaining-implies-allowed").toBe(true);
    }
    // Each reply names its window: start = at + resetMs - WINDOW_MS. Group by
    // it and check the window contract from the replies alone.
    for (const ip of ["a", "b"]) {
      const mine = hits.filter((h) => h.ip === ip);
      const starts: number[] = [];
      const byStart = new Map<number, Hit[]>();
      for (const h of mine) {
        const start = h.at + h.resetMs - WINDOW_MS;
        if (!byStart.has(start)) {
          starts.push(start);
          byStart.set(start, []);
        }
        byStart.get(start)!.push(h);
      }
      for (let i = 1; i < starts.length; i += 1) {
        expect(starts[i] - starts[i - 1], "windows-do-not-overlap").toBeGreaterThanOrEqual(WINDOW_MS);
      }
      for (const [start, group] of byStart) {
        expect(group[0].at, "window-starts-at-first-request").toBe(start);
        expect(group.filter((h) => h.allowed).length, "max-per-window").toBeLessThanOrEqual(maxRequests);
        group.forEach((h, n) => {
          expect(h.allowed, "first-max-allowed-rest-denied").toBe(n < maxRequests);
        });
      }
    }
  }),
);

/**
 * The window rolls over at exactly `windowStart + windowMs`, the moment
 * `resetMs` points to, so a client that waits `resetMs` after a 429 is let in.
 * Pinned: the minimal case found before the fix (`>` instead of `>=` in
 * lib/rate-limit.ts), one request allowed, a second at the same ms denied.
 */
propTest(
  "rate limiter: waiting resetMs after a denial is allowed",
  property(
    gen.int({ min: 1, max: 3 }),
    gen.array(gen.int({ min: 0, max: 12 }), { minLength: 1, maxLength: 8 }),
    (maxRequests, gaps, cx) => {
      const limiter = createRateLimiter();
      let now = 1_000;
      Date.now = () => now;
      try {
        for (const gap of gaps) {
          now += gap;
          const d = limiter.check("ip", { maxRequests, windowMs: WINDOW_MS });
          if (!d.allowed) {
            now += d.resetMs;
            const retry = limiter.check("ip", { maxRequests, windowMs: WINDOW_MS });
            expect(retry.allowed, "retry-after-reset-allowed").toBe(true);
            return;
          }
        }
        // No denial happened: nothing to check, so don't count this case.
        cx.assume(false);
      } finally {
        Date.now = realNow;
      }
    },
  ).example([1, [0, 0]]),
);
