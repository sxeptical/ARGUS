/**
 * MapLibre 6 builds its default worker URL with `new URL(..., import.meta.url)`.
 * Turbopack treats that as a request to emit every file in
 * node_modules/maplibre-gl/dist (including the 2.4 MB dev build and its worker,
 * ~5.3 MB in total) as static media, even though the app always calls
 * setWorkerUrl("/maplibre/maplibre-gl-worker.mjs") and never uses the default.
 *
 * This build-time loader removes only the import.meta.url uses that cause the
 * asset emission. The worker URL that the app actually uses is unchanged, and
 * the runtime fallback becomes an inert https URL rather than a bundled file.
 *
 * It fails the build when a MapLibre upgrade changes the source shape, so the
 * ~5.3 MB emission cannot silently come back.
 */
module.exports = function maplibreWorkerUrlLoader(source) {
  const where = this && this.resourcePath ? ` in ${this.resourcePath}` : "";
  if (!source.includes("import.meta.url")) {
    throw new Error(
      `maplibre-worker-url-loader: no import.meta.url found${where}. ` +
        "MapLibre no longer needs the workaround; remove the turbopack rule.",
    );
  }

  const prodReplacements = [
    // Production build: defaultWorkerUrl().
    ["let e=import.meta.url;", 'let e="https://maplibre.invalid/";'],
    // Production build: importAsBlobUrl().
    ["new URL(e,import.meta.url).href", 'new URL(e,"https://maplibre.invalid/").href'],
  ];
  const devReplacements = [
    // Development build.
    ["const moduleUrl = import.meta.url;", 'const moduleUrl = "https://maplibre.invalid/";'],
    ["new URL(url, import.meta.url).href", 'new URL(url, "https://maplibre.invalid/").href'],
  ];
  const replacements = source.includes(prodReplacements[0][0])
    ? prodReplacements
    : source.includes(devReplacements[0][0])
      ? devReplacements
      : null;

  if (!replacements) {
    throw new Error(
      `maplibre-worker-url-loader: unrecognized import.meta.url pattern${where}. ` +
        "The MapLibre bundle changed shape; update this loader or remove the workaround.",
    );
  }

  let output = source;
  for (const [pattern, replacement] of replacements) {
    if (!output.includes(pattern)) {
      throw new Error(
        `maplibre-worker-url-loader: missing expected pattern ${JSON.stringify(pattern)}${where}. ` +
          "The MapLibre bundle changed shape; update this loader.",
      );
    }
    output = output.split(pattern).join(replacement);
  }

  if (output.includes("import.meta.url")) {
    throw new Error(
      `maplibre-worker-url-loader: unrecognized import.meta.url use left${where}. ` +
        "The MapLibre bundle changed shape; update this loader.",
    );
  }
  return output;
};
