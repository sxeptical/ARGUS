"use client";

import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { useAmenityData } from "@/app/hooks/use-amenity-data";
import { useBusRoute } from "@/app/hooks/use-bus-route";
import { useDashboardSources } from "@/app/hooks/use-dashboard-sources";
import { useMrtRoutePlans, useMrtSelection } from "@/app/hooks/use-mrt-planner";
import { useParkPhotos } from "@/app/hooks/use-park-photos";
import { useParksData } from "@/app/hooks/use-parks-data";
import { usePersistentState } from "@/app/hooks/use-persistent-state";
import { useWeatherHistory } from "@/app/hooks/use-weather-history";
import { FLIGHTS_ENABLED } from "@/lib/features";
import { summarizeFlights } from "@/lib/flights";
import {
  GEO_FILTER_DEFAULT_RADIUS_M,
  withinRadius,
  type GeoFilter,
} from "@/lib/geo-filter";
import {
  AMENITY_LAYER_BY_TYPE,
  AMENITY_LAYERS,
  findAmenity,
  parseAmenityFilters,
  passesSubFilter,
  type AmenityFilters,
  type AmenityLayerKey,
  type LayerOption,
  type OptionSelection,
} from "@/lib/amenity-layers";
import {
  coLocatedAmenities,
  countVisiblePlaces,
  getAmenityIndexSnapshot,
  loadAmenityIndex,
  retryAmenityIndex,
  subscribeAmenityIndex,
} from "@/lib/amenity-index";
import { getAmenityPlace } from "@/lib/amenity-data";
import { LAYERS, DEFAULT_SENSOR_VISIBILITY, SensorKey } from "@/lib/layers";
import { MRT_DISPLAY_LINE_COUNT } from "@/lib/mrt-network";
import { DEFAULT_NOTIFICATION_PREFS } from "@/lib/notifications";
import { PARK_AREA_COUNT } from "@/lib/generated/park-stats";
import { countParkAreas } from "@/lib/data/parks";
import {
  AMENITY_FILTERS_KEY,
  GEO_FILTER_CENTER_KEY,
  GEO_FILTER_RADIUS_KEY,
  NOTIFICATION_PREFS_KEY,
  parseGeoFilterCenter,
  parseGeoFilterRadius,
  parseNotificationPrefs,
  parseSensorVisibility,
  SENSOR_VISIBILITY_KEY,
} from "@/lib/ui-preferences";
import type {
  AmenityType,
  FlightState,
  ParkFeatureKind,
  TrafficCamera,
} from "@/types";

/** A layer's sub-filter chips (e.g. gym brands), ready to render. */
export type SensorRowFilter = {
  readonly label: string;
  readonly options: ReadonlyArray<LayerOption>;
  readonly selected: OptionSelection;
  readonly onChange: (next: Record<string, boolean>) => void;
};

export type SensorRow = {
  readonly key: SensorKey;
  readonly label: string;
  readonly note: string;
  /** Number when known; "…" while loading and "—" when unavailable. */
  readonly value: number | string;
  readonly tone: string;
  /** Background tone class for the layer dot in the mobile drawer. */
  readonly dot: string;
  /** Present on layers that can be narrowed further while visible. */
  readonly filter?: SensorRowFilter;
};

export type SensorStatsRow = Omit<SensorRow, "key" | "dot" | "filter">;

/** Which static amenity the map (or search) picked, by its bundle id. */
export type AmenitySelectionTarget = { type: AmenityType; id: string };

const NO_AMENITY_FILTERS: AmenityFilters = {};

export function useDashboardState() {
  // Declared before the sources: carparks and EV chargers only load while
  // their layer is on.
  const [sensorVisibility, setSensorVisibility, overrideSensorVisibility] = usePersistentState<
    Record<SensorKey, boolean>
  >(
    SENSOR_VISIBILITY_KEY,
    DEFAULT_SENSOR_VISIBILITY,
    (stored) => parseSensorVisibility(stored, DEFAULT_SENSOR_VISIBILITY),
  );
  // Park geometry and photos are large and no default-on layer needs them;
  // fetch on the first enable and cache the promise at module level.
  const enabledAmenityTypes = useMemo(
    () => AMENITY_LAYERS.filter((amenity) => sensorVisibility[amenity.layer]).map((amenity) => amenity.type),
    [sensorVisibility],
  );
  const amenityData = useAmenityData(enabledAmenityTypes);
  const amenityVersion = amenityData.version;
  // Also declared before the sources: browser alerts need background polling.
  const [notificationPrefs, setNotificationPrefs] = usePersistentState(
    NOTIFICATION_PREFS_KEY,
    DEFAULT_NOTIFICATION_PREFS,
    parseNotificationPrefs,
  );
  const [amenityFilters, setAmenityFilters] = usePersistentState(
    AMENITY_FILTERS_KEY,
    NO_AMENITY_FILTERS,
    parseAmenityFilters,
  );
  // Declared before the sources: train crowds only load once a station is picked.
  const mrtSelection = useMrtSelection();
  const data = useDashboardSources(
    {
      carparks: sensorVisibility.carparks,
      evChargers: sensorVisibility.evChargers,
      trafficSpeeds: sensorVisibility.trafficSpeeds,
      trainCrowds: mrtSelection.hasSelection,
      heatStress: sensorVisibility.heatStress,
      wind: sensorVisibility.wind,
      taxis: sensorVisibility.taxis,
    },
    notificationPrefs.browser,
  );
  const busRoute = useBusRoute();
  const mrt = {
    ...mrtSelection,
    ...useMrtRoutePlans(mrtSelection, {
      trainAlerts: data.trainAlerts,
      trainCrowds: data.trainCrowds,
    }),
  };
  const weatherHistory = useWeatherHistory(data.weather);
  const [selectedCameraId, setSelectedCameraId] = useState<string | null>(null);
  const [selectedFlightId, setSelectedFlightId] = useState<string | null>(null);
  const [selectedParkId, setSelectedParkId] = useState<string | null>(null);
  const [selectedAmenityId, setSelectedAmenityId] =
    useState<AmenitySelectionTarget | null>(null);
  // Keep the radius when clearing and re-picking the filter centre.
  const [geoFilterCenter, setGeoFilterCenter, overrideGeoFilterCenter] = usePersistentState<
    readonly [number, number] | null
  >(GEO_FILTER_CENTER_KEY, null, parseGeoFilterCenter);
  const [geoFilterRadiusM, setGeoFilterRadiusM, overrideGeoFilterRadiusM] = usePersistentState(
    GEO_FILTER_RADIUS_KEY,
    GEO_FILTER_DEFAULT_RADIUS_M,
    parseGeoFilterRadius,
  );
  const [geoFilterPicking, setGeoFilterPicking] = useState(false);
  const geoFilter = useMemo<GeoFilter | null>(
    () =>
      geoFilterCenter
        ? { center: geoFilterCenter, radiusM: geoFilterRadiusM }
        : null,
    [geoFilterCenter, geoFilterRadiusM],
  );
  // Radius counts need the per-place index, but totals and chip counts do not.
  // Only import it when a radius is actually active; a failed import is
  // retried the next time the radius changes.
  const amenityIndexSnapshot = useSyncExternalStore(
    subscribeAmenityIndex,
    getAmenityIndexSnapshot,
    getAmenityIndexSnapshot,
  );
  const amenityIndexVersion = amenityIndexSnapshot.version;
  const amenityIndexFailed = amenityIndexSnapshot.status === "error";
  const retryAmenityIndexData = useCallback(() => {
    void retryAmenityIndex().catch(() => undefined);
  }, []);
  useEffect(() => {
    if (geoFilter) void loadAmenityIndex().catch(() => undefined);
  }, [geoFilter]);
  // The count is geometry-aware, so load parks whenever a radius filter is
  // active even if the layer itself is off; otherwise the panel would show
  // the island-wide total instead of the filtered count.
  const parks = useParksData(sensorVisibility.parks || geoFilter !== null);
  const parkPhotos = useParkPhotos(sensorVisibility.parks);
  const pickGeoFilterCenter = useCallback((center: [number, number]) => {
    setGeoFilterCenter(center);
    setGeoFilterPicking(false);
  }, [setGeoFilterCenter]);
  const clearGeoFilter = useCallback(() => {
    setGeoFilterCenter(null);
    setGeoFilterPicking(false);
  }, [setGeoFilterCenter]);
  // A shared link applies its layers and radius for this visit only; the
  // recipient's saved preferences change only once they edit them.
  const applySharedView = useCallback(
    (shared: {
      sensorVisibility?: Record<SensorKey, boolean>;
      geoFilter?: GeoFilter | null;
    }) => {
      if (shared.sensorVisibility) overrideSensorVisibility(shared.sensorVisibility);
      if (shared.geoFilter !== undefined) {
        if (shared.geoFilter) {
          overrideGeoFilterCenter(shared.geoFilter.center);
          overrideGeoFilterRadiusM(shared.geoFilter.radiusM);
        } else {
          // An explicit "no radius" link clears only for this visit; the saved
          // radius comes back if the recipient later picks a new centre.
          overrideGeoFilterCenter(null);
        }
      }
    },
    [overrideGeoFilterCenter, overrideGeoFilterRadiusM, overrideSensorVisibility],
  );

  // Display filtered feeds, but keep unfiltered data for search and selection.
  const busStops = useMemo(
    () => withinRadius(data.busStops, geoFilter, (s) => [s.Longitude, s.Latitude]),
    [data.busStops, geoFilter],
  );
  const cameras = useMemo(
    () => withinRadius(data.cameras, geoFilter, (c) => [c.Longitude, c.Latitude]),
    [data.cameras, geoFilter],
  );
  const flights = useMemo(
    () => withinRadius(data.flights, geoFilter, (f) => [f.longitude, f.latitude]),
    [data.flights, geoFilter],
  );
  const incidents = useMemo(
    () => withinRadius(data.incidents, geoFilter, (i) => [i.lng, i.lat]),
    [data.incidents, geoFilter],
  );
  const trafficSpeeds = useMemo(
    () =>
      withinRadius(data.trafficSpeeds, geoFilter, (band) => [
        (band.startLng + band.endLng) / 2,
        (band.startLat + band.endLat) / 2,
      ]),
    [data.trafficSpeeds, geoFilter],
  );
  const parkCount: number | string = useMemo(
    () => {
      if (parks.data) return countParkAreas(parks.data, geoFilter);
      // With a radius active the island-wide total is not a useful answer:
      // show loading/unknown until the geometry arrives, and let the banner
      // below carry the failure state.
      if (geoFilter) return parks.status === "error" ? "—" : "…";
      return PARK_AREA_COUNT;
    },
    [geoFilter, parks.data, parks.status],
  );
  const carparks = useMemo(
    () => withinRadius(data.carparks, geoFilter, (c) => [c.lng, c.lat]),
    [data.carparks, geoFilter],
  );
  const evChargers = useMemo(
    () => withinRadius(data.evChargers, geoFilter, (e) => [e.lng, e.lat]),
    [data.evChargers, geoFilter],
  );
  const heatStress = useMemo(
    () => withinRadius(data.heatStress, geoFilter, (s) => [s.lng, s.lat]),
    [data.heatStress, geoFilter],
  );
  const wind = useMemo(
    () => withinRadius(data.wind, geoFilter, (s) => [s.lng, s.lat]),
    [data.wind, geoFilter],
  );
  const taxiCoordinates = useMemo(
    () => withinRadius(data.taxis.coordinates, geoFilter, (coord) => coord),
    [data.taxis.coordinates, geoFilter],
  );
  const amenityCounts = useMemo(
    () => {
      void amenityIndexVersion;
      return Object.fromEntries(
        AMENITY_LAYERS.map((amenity) => [
          amenity.layer,
          countVisiblePlaces(amenity, amenityFilters, geoFilter) ??
            (amenityIndexFailed ? "—" : "…"),
        ]),
      ) as Record<AmenityLayerKey, number | string>;
    },
    [amenityIndexFailed, geoFilter, amenityFilters, amenityIndexVersion],
  );

  const selectedCamera = useMemo(
    () =>
      data.cameras.find((camera) => camera.CameraID === selectedCameraId) ??
      null,
    [data.cameras, selectedCameraId],
  );
  const selectedFlight = useMemo(
    () => data.flights.find((flight) => flight.id === selectedFlightId) ?? null,
    [data.flights, selectedFlightId],
  );
  const selectCamera = useCallback(
    (camera: TrafficCamera) => setSelectedCameraId(camera.CameraID),
    [],
  );
  const selectFlight = useCallback((flight: FlightState) => {
    setSelectedParkId(null);
    setSelectedAmenityId(null);
    setSelectedFlightId(flight.id);
  }, []);
  const selectedPark = useMemo(
    () =>
      parks.data?.geojson.features.find(
        (feature) =>
          `${feature.properties.kind}:${feature.properties.name}` ===
          selectedParkId,
      )?.properties ?? null,
    [parks.data, selectedParkId],
  );
  const selectPark = useCallback(
    (feature: {
      kind: ParkFeatureKind;
      name: string;
      park?: string;
      type?: string;
      cycle?: boolean;
    }) => {
      setSelectedFlightId(null);
      setSelectedAmenityId(null);
      setSelectedParkId(`${feature.kind}:${feature.name}`);
    },
    [],
  );
  const selectAmenity = useCallback((target: AmenitySelectionTarget) => {
    setSelectedFlightId(null);
    setSelectedParkId(null);
    setSelectedAmenityId(target);
  }, []);
  const clearSelection = useCallback(() => {
    setSelectedFlightId(null);
    setSelectedParkId(null);
    setSelectedAmenityId(null);
  }, []);
  /**
   * Select an amenity that may not be drawn yet (a search hit): switch its
   * layer on, and its sub-filter option back on if that was hiding it.
   */
  const revealAmenity = useCallback(
    (target: AmenitySelectionTarget) => {
      selectAmenity(target);
      const amenity = AMENITY_LAYER_BY_TYPE.get(target.type);
      const place = getAmenityPlace(target.type, target.id);
      if (!amenity || !place) return;
      setSensorVisibility((previous) => ({ ...previous, [amenity.layer]: true }));
      const option = amenity.filter?.of(place);
      if (option === undefined) return;
      setAmenityFilters((previous) =>
        previous[target.type]?.[option] === false
          ? { ...previous, [target.type]: { ...previous[target.type], [option]: true } }
          : previous,
      );
    },
    [selectAmenity, setAmenityFilters, setSensorVisibility],
  );
  const selectedAmenity = useMemo(() => {
    // Re-read the store when any amenity layer finishes loading.
    void amenityVersion;
    return selectedAmenityId
      ? findAmenity(selectedAmenityId.type, selectedAmenityId.id)
      : null;
  }, [selectedAmenityId, amenityVersion]);
  // The other markers ringed with the selection that the map is drawing:
  // layer on, sub-filter option on and inside the radius.
  const coLocatedWithSelection = useMemo(() => {
    // Group members may arrive after the selection; reload them on a version bump.
    void amenityVersion;
    void amenityIndexVersion;
    return selectedAmenityId
      ? coLocatedAmenities(
            selectedAmenityId.type,
            selectedAmenityId.id,
            (amenity, place) =>
              sensorVisibility[amenity.layer] &&
              passesSubFilter(amenity, amenityFilters, place) &&
              withinRadius([place], geoFilter, (p) => [p.lng, p.lat]).length > 0,
          )
        : [];
  }, [selectedAmenityId, sensorVisibility, amenityFilters, geoFilter, amenityVersion, amenityIndexVersion]);
  const flightSummary = useMemo(
    () => summarizeFlights(flights),
    [flights],
  );
  const disruptedAlerts = useMemo(
    () => data.trainAlerts.filter((alert) => alert.status === "disrupted"),
    [data.trainAlerts],
  );
  const disruptedMrtLines = useMemo(
    () =>
      [
        ...new Set(disruptedAlerts.flatMap((alert) => alert.affectedLines)),
      ].sort((a, b) => a.localeCompare(b, "en-SG")),
    [disruptedAlerts],
  );

  // Exhaustive by design: a new registry layer without a count here is a
  // type error, not a silently empty panel.
  const layerCounts = useMemo<Record<SensorKey, number | string>>(
    () => ({
      flights: flights.length,
      cameras: cameras.length,
      busStops: busStops.length,
      taxis: taxiCoordinates.length,
      mrt: MRT_DISPLAY_LINE_COUNT,
      parks: parkCount,
      incidents: incidents.length,
      trafficSpeeds: trafficSpeeds.length,
      carparks: carparks.length,
      evChargers: evChargers.length,
      heatStress: heatStress.length,
      wind: wind.length,
      ...amenityCounts,
    }),
    [
      amenityCounts,
      busStops,
      cameras,
      carparks,
      evChargers,
      flights,
      heatStress,
      incidents,
      parkCount,
      taxiCoordinates,
      trafficSpeeds,
      wind,
    ],
  );
  const rowFilters = useMemo(
    () =>
      new Map<SensorKey, SensorRowFilter>(
        AMENITY_LAYERS.flatMap(({ type, layer, filter }) =>
          filter
            ? [[layer, {
                label: filter.label,
                options: filter.choices,
                selected: amenityFilters[type] ?? {},
                onChange: (next: Record<string, boolean>) =>
                  setAmenityFilters((previous) => ({ ...previous, [type]: next })),
              }]]
            : [],
        ),
      ),
    [amenityFilters, setAmenityFilters],
  );
  const sensorRows = useMemo<SensorRow[]>(
    () =>
      LAYERS.map((layer) => ({
        key: layer.key,
        label: layer.label,
        note: layer.note,
        tone: layer.tone,
        dot: layer.dot,
        value: layerCounts[layer.key],
        filter: rowFilters.get(layer.key),
      })),
    [layerCounts, rowFilters],
  );
  const sensorStatsRows = useMemo<SensorStatsRow[]>(
    () => [
      {
        label: "Inbound Flights",
        note: "approach vector",
        value: flightSummary.inbound,
        tone: "text-signal-inbound",
      },
      {
        label: "Outbound Flights",
        note: "departure vector",
        value: flightSummary.outbound,
        tone: "text-signal-outbound",
      },
      {
        label: "OSINT Feed",
        note: "news stream",
        value: data.news.length,
        tone: "text-ink",
      },
    ],
    [data.news, flightSummary],
  );
  // Hide permanently empty controls when flights are disabled upstream.
  const visibleSensorRows = useMemo(
    () =>
      FLIGHTS_ENABLED
        ? sensorRows
        : sensorRows.filter((row) => row.key !== "flights"),
    [sensorRows],
  );
  const visibleSensorStatsRows = useMemo(
    () =>
      FLIGHTS_ENABLED
        ? sensorStatsRows
        : sensorStatsRows.filter((row) => !row.label.includes("Flights")),
    [sensorStatsRows],
  );
  const visibleSensorCount = visibleSensorRows.filter(
    (row) => sensorVisibility[row.key],
  ).length;
  const systemStatus = data.error ? "Degraded"
    : data.onlineSourceCount < data.activeSources.length ? "Connecting" : "Live";

  return {
    activeSources: data.activeSources,
    feeds: data.feeds,
    busRouteOverlay: busRoute.overlay,
    busRouteState: busRoute.state,
    allBusStops: data.busStops,
    allCameras: data.cameras,
    allIncidents: data.incidents,
    busStops,
    cameras,
    incidents,
    trafficSpeeds,
    travelTimes: data.travelTimes,
    carparks,
    evChargers,
    heatStress,
    wind,
    taxiCoordinates,
    clearBusRoute: busRoute.clear,
    error: data.error,
    flights,
    geoFilter,
    geoFilterPicking,
    geoFilterRadiusM,
    amenityFilters,
    amenityVersion: amenityData.version,
    amenityIndexError: amenityIndexSnapshot.error,
    amenityIndexStatus: amenityIndexSnapshot.status,
    amenityStatuses: amenityData.statuses,
    amenityErrors: amenityData.errors,
    retryAmenity: amenityData.retry,
    retryAmenityIndex: retryAmenityIndexData,
    applySharedView,
    clearGeoFilter,
    pickGeoFilterCenter,
    setGeoFilterPicking,
    setGeoFilterRadiusM,
    handleSelectStop: busRoute.selectStop,
    mrtAvoidDisruptions: mrt.avoidDisruptions,
    mrtDetourAvailable: mrt.detourAvailable,
    mrtEndStation: mrt.end,
    mrtMapPickTarget: mrt.mapPickTarget,
    mrtPlansByMode: mrt.plansByMode,
    mrtRouteMode: mrt.routeMode,
    mrtRoutePlan: mrt.plan,
    mrtStartStation: mrt.start,
    news: data.news,
    notificationPrefs,
    onlineSourceCount: data.onlineSourceCount,
    pickMrtStation: mrt.pickStation,
    resetMrtRoute: mrt.reset,
    selectBusRouteDirection: busRoute.selectDirection,
    clearSelection,
    coLocatedWithSelection,
    selectedAmenity,
    selectedCamera,
    selectedFlight,
    selectedPark,
    parks: parks.data,
    parksStatus: parks.status,
    parksError: parks.error,
    retryParks: parks.retry,
    parkPhotosStatus: parkPhotos.status,
    parkPhotosError: parkPhotos.error,
    retryParkPhotos: parkPhotos.retry,
    selectedStop: busRoute.selectedStop,
    disruptedMrtLines,
    trainAlerts: data.trainAlerts,
    trainCrowds: data.trainCrowds,
    sensorRows: visibleSensorRows,
    sensorStatsRows: visibleSensorStatsRows,
    sensorVisibility,
    setMrtAvoidDisruptions: mrt.setAvoidDisruptions,
    setMrtEndStation: mrt.setEnd,
    setMrtMapPickTarget: mrt.setMapPickTarget,
    setMrtRouteMode: mrt.setRouteMode,
    setMrtStartStation: mrt.setStart,
    setNotificationPrefs,
    setSelectedCamera: selectCamera,
    setSelectedAmenity: selectAmenity,
    setSelectedFlight: selectFlight,
    setSelectedPark: selectPark,
    setSensorVisibility,
    revealAmenity,
    showBusRoute: busRoute.show,
    signalsLoaded: data.signalsLoaded,
    systemStatus,
    visibleSensorCount,
    weather: data.weather,
    weatherAlerts: data.weatherAlerts,
    weatherHistory,
  };
}
