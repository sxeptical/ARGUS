import type { Theme } from "@/lib/theme";

export const MAP_STYLE_URLS: Record<Theme, string> = {
  dark: "https://tiles.openfreemap.org/styles/dark",
  light: "https://tiles.openfreemap.org/styles/positron",
};

/** The vector source inside both styles. Fetched before MapLibre asks for it. */
export const MAP_TILEJSON_URL = "https://tiles.openfreemap.org/planet";

export function mapStyleUrl(theme: Theme): string {
  return MAP_STYLE_URLS[theme];
}

/**
 * Preload the style JSON before React and the Map chunk execute. The style
 * request otherwise starts only after MapLibre has parsed and constructed the
 * map, which is a visible-map bottleneck on slow CPUs. The theme is already
 * written by the preceding inline script, so only one style is fetched.
 */
export const MAP_STYLE_PRELOAD_SCRIPT = `try{var t=document.documentElement.getAttribute("data-theme")==="light"?"light":"dark";var u=${JSON.stringify(
  MAP_STYLE_URLS,
)};var l=document.createElement("link");l.rel="preload";l.as="fetch";l.crossOrigin="anonymous";l.fetchPriority="high";l.href=u[t];document.head.appendChild(l);}catch(e){}`;
