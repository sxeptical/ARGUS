import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { gzipSync } from "node:zlib";
import path from "node:path";
import { AMENITY_DISPLAY_COORDS } from "@/lib/generated/amenity-index-full";

function walk(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? walk(full) : [full];
  });
}

function bytesOf(dir: string, extensions: ReadonlyArray<string>): number {
  return walk(dir)
    .filter((file) => extensions.some((extension) => file.endsWith(extension)))
    .reduce((sum, file) => sum + statSync(file).size, 0);
}

const GUARDED_BUNDLE_NAMES = [
  "amenities",
  "parks-geometry",
  "park-photos",
  "forecast-areas-geometry",
  "gyms",
  "healthcare",
  "heritage",
  "hotels",
  "libraries",
  "pharmacies",
  "schools",
  "supermarkets",
  "community-clubs",
  "hawker-closures",
] as const;

// Scanner for guarded-bundle imports. The guard's intent is that these big
// data files stay out of the JS bundle entirely: production code fetches
// them by public URL at runtime instead. That intent drives two calls:
// - dynamic import() IS flagged. A bundler still emits and includes the
//   JSON in a chunk for import()/require()/export-from, so those would
//   bundle the data just like a static import; only the public-URL fetch
//   keeps it out. (Verified: no production code dynamically imports a
//   guarded specifier — the one dynamic import in lib/ loads code, the
//   generated amenity index, not a guarded JSON bundle.)
// - type-only imports are NOT flagged: `import type`, `export type`, and
//   `typeof import(...)` are erased by the transpiler and bundle nothing.
const GUARDED_SPECIFIER = `(?:@/public/|[\\w.-]+(?:/[\\w.-]+)*?/public/)(${GUARDED_BUNDLE_NAMES.join("|")})\\.json`;
const GUARDED_IMPORT_PATTERN = new RegExp(
  [
    // import ... from "x" and side-effect import "x" (either quote style)
    `(?<![\\w$.])import\\s+(?!type\\b)(?:[^'";]*?\\bfrom\\s*)?["']${GUARDED_SPECIFIER}["']`,
    // export ... from "x" (re-export bundles the module too)
    `(?<![\\w$.])export\\s+(?!type\\b)(?:\\*(?:\\s+as\\s+[\\w$]+)?|\\{[^}]*\\})\\s*from\\s*["']${GUARDED_SPECIFIER}["']`,
    // require("x")
    `(?<![\\w$.])require\\s*\\(\\s*["']${GUARDED_SPECIFIER}["']\\s*\\)`,
    // import("x") — see the dynamic-import note above
    `(?<![\\w$.])import\\s*\\(\\s*["']${GUARDED_SPECIFIER}["']\\s*\\)`,
  ].join("|"),
  "g",
);

function findGuardedBundleImports(source: string): string[] {
  const found: string[] = [];
  for (const match of source.matchAll(GUARDED_IMPORT_PATTERN)) {
    // A typeof import(...) type query is erased; the lookbehind alone
    // cannot exclude it, so check the preceding token.
    const isDynamicImport = /^import\s*\(/.test(match[0]);
    if (isDynamicImport && match.index !== undefined) {
      const before = source.slice(0, match.index).replace(/\s+$/, "");
      if (/(?:^|[^\w$])typeof$/.test(before)) continue;
    }
    const name = match.slice(1).find((group) => group !== undefined);
    if (name) found.push(name);
  }
  return found;
}

function isScannableSourceFile(file: string): boolean {
  return file.endsWith(".ts") || file.endsWith(".tsx");
}

function scannableSourceFiles(roots: ReadonlyArray<string>): string[] {
  return roots.flatMap((root) => walk(root)).filter(isScannableSourceFile);
}

const SCANNED_ROOTS = ["app", "lib"] as const;

describe("bundle size guard", () => {
  const required = process.env.BUNDLE_SIZE_REQUIRED === "1";
  const buildAvailable = existsSync(".next/BUILD_ID");

  test("amenity and parks bundles are not statically imported", () => {
    const offenders = scannableSourceFiles(SCANNED_ROOTS).filter(
      (file) => findGuardedBundleImports(readFileSync(file, "utf8")).length > 0,
    );
    expect(offenders).toEqual([]);
  });

  test("real-repo scan covers .ts in lib/ and .tsx in app/", () => {
    const files = scannableSourceFiles(SCANNED_ROOTS).map((file) =>
      file.split(path.sep).join("/"),
    );
    expect(files.some((file) => file.startsWith("app/") && file.endsWith(".tsx"))).toBe(true);
    expect(files.some((file) => file.startsWith("lib/") && file.endsWith(".ts"))).toBe(true);
  });

  test("source file predicate accepts .ts and .tsx only", () => {
    expect(isScannableSourceFile("app/page.tsx")).toBe(true);
    expect(isScannableSourceFile("lib/data/parks.ts")).toBe(true);
    expect(isScannableSourceFile("app/components/Map.tsx")).toBe(true);
    expect(isScannableSourceFile("public/gyms.json")).toBe(false);
    expect(isScannableSourceFile("app/globals.css")).toBe(false);
  });

  const detectedCases: Array<{ label: string; source: string; bundle: string }> = [
    {
      label: "double-quoted static import",
      source: `import data from "@/public/gyms.json";`,
      bundle: "gyms",
    },
    {
      label: "single-quoted static import",
      source: `import data from '@/public/parks-geometry.json';`,
      bundle: "parks-geometry",
    },
    {
      label: "side-effect import",
      source: `import "@/public/hotels.json";`,
      bundle: "hotels",
    },
    {
      label: "multiline static import",
      source: "import data\n  from \"@/public/schools.json\";",
      bundle: "schools",
    },
    {
      label: "export default re-export",
      source: `export { default } from "@/public/libraries.json";`,
      bundle: "libraries",
    },
    {
      label: "export star re-export",
      source: `export * from '@/public/pharmacies.json';`,
      bundle: "pharmacies",
    },
    {
      label: "export namespace re-export",
      source: `export * as all from "@/public/supermarkets.json";`,
      bundle: "supermarkets",
    },
    {
      label: "require()",
      source: `const data = require("@/public/healthcare.json");`,
      bundle: "healthcare",
    },
    {
      label: "require() with spaces and single quotes",
      source: `const data = require( '@/public/amenities.json' );`,
      bundle: "amenities",
    },
    {
      label: "awaited dynamic import()",
      source: `const data = await import("@/public/park-photos.json");`,
      bundle: "park-photos",
    },
    {
      label: "dynamic import()",
      source: `import("@/public/forecast-areas-geometry.json");`,
      bundle: "forecast-areas-geometry",
    },
    {
      label: "relative public specifier in tsx-shaped source",
      source: `import data from "../../public/community-clubs.json";\nexport const C = () => <div />;`,
      bundle: "community-clubs",
    },
    {
      label: "static import in tsx-shaped source",
      source: `import data from "@/public/hawker-closures.json";\nexport const C = () => <div />;`,
      bundle: "hawker-closures",
    },
  ];
  for (const { label, source, bundle } of detectedCases) {
    test(`detects ${label}`, () => {
      expect(findGuardedBundleImports(source)).toContain(bundle);
    });
  }

  const undetectedCases: Array<{ label: string; source: string }> = [
    {
      label: "fetch of a guarded bundle by public URL",
      source: `fetch(versionedUrl("/gyms.json", "gyms")); fetch("/parks-geometry.json");`,
    },
    {
      label: "static import of an unguarded bundle",
      source: `import mrt from "@/public/mrt-lines.json"; import idx from "@/public/mall-stores/index.json";`,
    },
    {
      label: "dynamic import of a code module",
      source: `const m = await import("@/lib/generated/amenity-index-full");`,
    },
    {
      label: "type-only import (erased at build time)",
      source: `import type { Gym } from "@/public/gyms.json";`,
    },
    {
      label: "type-only re-export (erased at build time)",
      source: `export type { Gym } from "@/public/gyms.json";`,
    },
    {
      label: "typeof import type query (erased at build time)",
      source: `type GymBundle = typeof import("@/public/gyms.json");`,
    },
    {
      label: "comment and plain string mentioning a guarded bundle",
      source: `// public/gyms.json is fetched lazily\nconst p = "@/public/gyms.json";`,
    },
  ];
  for (const { label, source } of undetectedCases) {
    test(`does not flag ${label}`, () => {
      expect(findGuardedBundleImports(source)).toEqual([]);
    });
  }

  // Plain local `bun test` before a build may skip. CI and `bun run verify`
  // set BUNDLE_SIZE_REQUIRED=1 after a fresh build, and then a missing build
  // is a failure rather than a skip.
  test.skipIf(!required && !buildAvailable)("amenity detail data stays out of first-load chunks", () => {
    expect(existsSync(".next/BUILD_ID")).toBe(true);
    expect(existsSync(".next/diagnostics/route-bundle-stats.json")).toBe(true);
    const routeStats = JSON.parse(
      readFileSync(".next/diagnostics/route-bundle-stats.json", "utf8"),
    ) as Array<{ route: string; firstLoadChunkPaths?: string[] }>;
    const home = routeStats.find((route) => route.route === "/");
    expect(home).toBeDefined();

    const firstLoadNames = new Set(
      (home!.firstLoadChunkPaths ?? []).map((chunk) => path.basename(chunk)),
    );
    const allChunkNames = readdirSync(".next/static/chunks").filter((file) =>
      file.endsWith(".js"),
    );
    const otherChunkNames = allChunkNames.filter((file) => !firstLoadNames.has(file));
    expect(firstLoadNames.size).toBeGreaterThan(0);
    expect(otherChunkNames.length).toBeGreaterThan(0);

    const firstLoadText = [...firstLoadNames]
      .map((file) => readFileSync(path.join(".next/static/chunks", file), "utf8"))
      .join("\n");
    const otherText = otherChunkNames
      .map((file) => readFileSync(path.join(".next/static/chunks", file), "utf8"))
      .join("\n");

    const samples = [0, 146, 512].map((index) => AMENITY_DISPLAY_COORDS[index]!);
    for (const [key, , lng] of samples) {
      expect(firstLoadText).not.toContain(key);
      expect(otherText).toContain(key);
      const longitude = String(lng);
      expect(firstLoadText).not.toContain(longitude);
      expect(otherText).toContain(longitude);
    }
  });

  test.skipIf(!required && !buildAvailable)("production client output stays within budget", () => {
    expect(existsSync(".next/BUILD_ID")).toBe(true);
    expect(existsSync(".next/diagnostics/route-bundle-stats.json")).toBe(true);
    const routeStats = JSON.parse(
      readFileSync(".next/diagnostics/route-bundle-stats.json", "utf8"),
    ) as Array<{
      route: string;
      firstLoadUncompressedJsBytes: number;
      firstLoadChunkPaths?: string[];
    }>;
    const home = routeStats.find((route) => route.route === "/");
    expect(home).toBeDefined();
    expect(home!.firstLoadUncompressedJsBytes).toBeLessThan(1_940_000);
    const homeChunks = home!.firstLoadChunkPaths ?? [];
    expect(homeChunks.length).toBeGreaterThan(0);
    const homeGzip = homeChunks.reduce(
      (sum, chunk) => sum + gzipSync(readFileSync(chunk), { level: 9 }).length,
      0,
    );
    expect(homeGzip).toBeLessThan(548_000);
    expect(bytesOf(".next/static", [".js", ".mjs"])).toBeLessThan(2_260_000);
    expect(bytesOf("public", [".json"])).toBeLessThan(4_050_000);
  });
});
