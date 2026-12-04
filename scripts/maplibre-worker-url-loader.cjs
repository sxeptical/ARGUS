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
 */
module.exports = function maplibreWorkerUrlLoader(source) {
  if (!source.includes("import.meta.url")) return source;
  return source
    // Production build: defaultWorkerUrl() and importAsBlobUrl().
    .replace("let e=import.meta.url;", 'let e="https://maplibre.invalid/";')
    .replace("new URL(e,import.meta.url).href", 'new URL(e,"https://maplibre.invalid/").href')
    // Development build (kept for `next dev`, where the same rule applies).
    .replace("const moduleUrl = import.meta.url;", 'const moduleUrl = "https://maplibre.invalid/";')
    .replace("new URL(url, import.meta.url).href", 'new URL(url, "https://maplibre.invalid/").href');
};
