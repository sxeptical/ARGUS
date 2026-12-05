#!/usr/bin/env bun
/**
 * Regenerates tests/fixtures/parks-rounding-expected.json from the
 * unrounded master bundle at commit 6a91572:
 *
 *   bun scripts/generate-parks-rounding-fixture.ts
 *
 * The fixture records, for every park area in the master, the label the app
 * displays (via buildParksData + describeParkFeature) and the derived size,
 * plus park radius counts (via countParkAreas) for a spread of centres and
 * radii. tests/parks-rounding.test.ts compares the rounded committed bundle
 * against it, so regenerating from the rounded data would defeat the check:
 * always derive it from the master commit above.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { buildParksData, countParkAreas } from "@/lib/data/parks";
import { describeParkFeature } from "@/lib/parks";
import type { ParksGeoJson } from "@/types";

const SOURCE_COMMIT = "6a91572";
const SOURCE_FILE = "public/parks-geometry.json";

// Ten centres spread across Singapore, including its edges.
const CENTRES: ReadonlyArray<readonly [number, number]> = [
  [103.82, 1.357], // central
  [103.9, 1.35], // east-central
  [103.7, 1.33], // southwest
  [103.82, 1.44], // north (Woodlands)
  [103.68, 1.42], // northwest
  [103.63, 1.36], // west (Jurong)
  [103.99, 1.42], // northeast
  [103.99, 1.3], // southeast (Changi)
  [103.85, 1.28], // south (Marina)
  [103.81, 1.39], // central-north (MacRitchie)
];
const RADII_M = [500, 1_000, 2_000, 5_000, 10_000] as const;

const masterText = execFileSync(
  "git",
  ["show", `${SOURCE_COMMIT}:${SOURCE_FILE}`],
  { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
);
const master = JSON.parse(masterText) as ParksGeoJson;
const data = buildParksData(master);

const parks: Record<string, { label: string | null; areaHa: number }> = {};
for (const feature of data.parkFeatures) {
  const { name, areaHa } = feature.properties;
  if (name in parks) throw new Error(`Duplicate formatted park name: ${name}`);
  const label =
    describeParkFeature(feature.properties).find((line) => line.kind === "count")
      ?.text ?? null;
  parks[name] = { label, areaHa: areaHa ?? 0 };
}
const sortedParks = Object.fromEntries(
  Object.entries(parks).sort(([a], [b]) => a.localeCompare(b, "en-SG")),
);

const radiusCounts = CENTRES.flatMap((center) =>
  RADII_M.map((radiusM) => ({
    center: [center[0], center[1]] as const,
    radiusM,
    count: countParkAreas(data, { center, radiusM }),
  })),
);

const fixture = {
  sourceCommit: SOURCE_COMMIT,
  sourceFile: SOURCE_FILE,
  parks: sortedParks,
  radiusCounts,
};
mkdirSync("tests/fixtures", { recursive: true });
writeFileSync(
  "tests/fixtures/parks-rounding-expected.json",
  `${JSON.stringify(fixture, null, 2)}\n`,
);
console.log(
  `Parks rounding fixture: ${Object.keys(sortedParks).length} parks, ` +
    `${radiusCounts.length} radius counts from ${SOURCE_COMMIT}:${SOURCE_FILE}`,
);
