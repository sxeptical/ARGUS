import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import path from "node:path";
import nextConfig from "../next.config";

const permissionsPolicy = async (): Promise<string> => {
  const groups = nextConfig.headers ? await nextConfig.headers() : [];
  for (const group of groups) {
    const header = group.headers.find(
      (entry) => entry.key.toLowerCase() === "permissions-policy",
    );
    if (header) return header.value;
  }
  throw new Error("Permissions-Policy header is missing");
};

describe("maplibre worker loader path", () => {
  test("resolves from the config file's directory, not process.cwd()", async () => {
    const repoRoot = process.cwd();
    const elsewhere = path.join(repoRoot, "tmp/scratch");
    let loaders: string[] = [];
    process.chdir(elsewhere);
    try {
      // The cache-busting query forces a fresh evaluation of the config
      // module under the changed cwd (a plain re-import returns the cached
      // module evaluated at the repo root).
      const fresh = (
        await import(`../next.config.ts?chdir=${Date.now()}-${Math.random()}`)
      ).default as typeof nextConfig;
      const rules = (fresh.turbopack?.rules ?? {}) as Record<
        string,
        { loaders?: string[] }
      >;
      loaders = rules["*.mjs"]?.loaders ?? [];
    } finally {
      process.chdir(repoRoot);
    }
    const expected = path.join(repoRoot, "scripts/maplibre-worker-url-loader.cjs");
    expect(loaders).toEqual([expected]);
    expect(existsSync(expected)).toBe(true);
  });
});

describe("security headers", () => {
  test("allows same-origin geolocation for the map while keeping other sensors off", async () => {
    const policy = await permissionsPolicy();
    expect(policy).toContain("geolocation=(self)");
    expect(policy).toContain("microphone=()");
    expect(policy).toContain("camera=()");
    expect(policy).not.toContain("geolocation=()");
  });
});
