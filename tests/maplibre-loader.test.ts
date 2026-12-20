import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const loader = require("../scripts/maplibre-worker-url-loader.cjs") as (
  this: { resourcePath?: string },
  source: string,
) => string;

function run(source: string, resourcePath = "fixture.mjs"): string {
  return loader.call({ resourcePath }, source);
}

describe("maplibre worker URL loader", () => {
  test("rewrites both production import.meta.url uses", () => {
    const output = run(
      "function el(){let e=import.meta.url;return new URL(`./w.mjs`,e)}" +
        "function il(e){return new URL(e,import.meta.url).href}",
    );
    expect(output).not.toContain("import.meta.url");
    expect(output).toContain('let e="https://maplibre.invalid/";');
    expect(output).toContain('new URL(e,"https://maplibre.invalid/").href');
  });

  test("rewrites both development import.meta.url uses", () => {
    const output = run(
      "function a(){const moduleUrl = import.meta.url;}" +
        "function b(url){return new URL(url, import.meta.url).href}",
    );
    expect(output).not.toContain("import.meta.url");
    expect(output).toContain('const moduleUrl = "https://maplibre.invalid/";');
  });

  test("fails clearly when an expected pattern disappears", () => {
    expect(() =>
      run(
        "function el(){let e=import.meta.url; return 1}" +
          "function il(e){return new URL(e,location.href).href}",
      ),
    ).toThrow(/missing expected pattern/);
  });

  test("fails clearly when MapLibre no longer uses import.meta.url", () => {
    expect(() => run("function el(){return '/worker.mjs'}")).toThrow(
      /no import\.meta\.url found/,
    );
  });

  test("the installed maplibre-gl bundles are fully rewritten", () => {
    for (const file of [
      "node_modules/maplibre-gl/dist/maplibre-gl.mjs",
      "node_modules/maplibre-gl/dist/maplibre-gl-dev.mjs",
    ]) {
      const source = readFileSync(file, "utf8");
      const output = run(source, file);
      expect(output).not.toContain("import.meta.url");
    }
  });
});
