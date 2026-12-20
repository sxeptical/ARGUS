import type { MrtRouteSegment } from "@/lib/mrt-routing";

/** A map camera target, kept in a dependency-free module so page.tsx does not
 * import the (large, lazily loaded) Map component just for its type. */
export type MapSearchTarget = {
  lat: number;
  lng: number;
  zoom: number;
};

/** Stable empty array so an unplanned route does not retrigger map effects. */
export const EMPTY_MRT_ROUTE_SEGMENTS: MrtRouteSegment[] = [];
