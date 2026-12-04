import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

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
  test("amenity and parks bundles are not statically imported", () => {
    const offenders = walk("lib")
      .filter((file) => file.endsWith(".ts"))
      .filter((file) => {
        const source = readFileSync(file, "utf8");
        return /from\s+"@\/public\/(amenities|parks-geometry|park-photos|forecast-areas-geometry|gyms|healthcare|heritage|hotels|libraries|pharmacies|schools|supermarkets|community-clubs|hawker-closures)\.json"/.test(source);
      });
    expect(offenders).toEqual([]);
  });

  test.skipIf(!existsSync(".next/BUILD_ID"))("production client output stays within budget", () => {
    const routeStats = JSON.parse(
      readFileSync(".next/diagnostics/route-bundle-stats.json", "utf8"),
    ) as Array<{ route: string; firstLoadUncompressedJsBytes: number }>;
    const home = routeStats.find((route) => route.route === "/");
    expect(home).toBeDefined();
    expect(home!.firstLoadUncompressedJsBytes).toBeLessThan(2_600_000);
    expect(bytesOf(".next/static", [".js", ".mjs"])).toBeLessThan(3_000_000);
    expect(bytesOf("public", [".json"])).toBeLessThan(4_200_000);
  });
});
