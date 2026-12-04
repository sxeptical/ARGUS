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

describe("bundle size guard", () => {
  const required = process.env.BUNDLE_SIZE_REQUIRED === "1";
  const buildAvailable = existsSync(".next/BUILD_ID");

  test("amenity and parks bundles are not statically imported", () => {
    const offenders = walk("lib")
      .filter((file) => file.endsWith(".ts"))
      .filter((file) => {
        const source = readFileSync(file, "utf8");
        return /from\s+"@\/public\/(amenities|parks-geometry|park-photos|forecast-areas-geometry|gyms|healthcare|heritage|hotels|libraries|pharmacies|schools|supermarkets|community-clubs|hawker-closures)\.json"/.test(source);
      });
    expect(offenders).toEqual([]);
  });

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
