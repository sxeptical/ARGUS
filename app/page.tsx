"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import BusPanel from "@/app/components/BusPanel";
import Map from "@/app/components/Map";
import CameraPanel from "@/app/components/CameraPanel";
import FeedbackWidget from "@/app/components/FeedbackWidget";
import { EMPTY_MRT_ROUTE_SEGMENTS, type MapSearchTarget } from "@/app/components/map-types";
import MapSearch from "@/app/components/MapSearch";
import MrtRoutePanel from "@/app/components/MrtRoutePanel";
import NewsPanel from "@/app/components/NewsPanel";
import NotificationToasts from "@/app/components/NotificationToasts";
import TravelTimesPanel from "@/app/components/TravelTimesPanel";
import UpdateAvailableToast from "@/app/components/UpdateAvailableToast";
import { DashboardFooter } from "@/app/components/dashboard/DashboardFooter";
import { DashboardHeader } from "@/app/components/dashboard/DashboardHeader";
import { LazyFeature, preloadFeature } from "@/app/components/lazy-feature";
import { GeoFilterPanel } from "@/app/components/dashboard/GeoFilterPanel";
import {
  IntelPanel,
  LegendDot,
  LegendSwatch,
  SignalBar,
} from "@/app/components/dashboard/IntelPanel";
import { LayersSidebar } from "@/app/components/dashboard/LayersSidebar";
import { MobileLayersDrawer } from "@/app/components/dashboard/MobileLayersDrawer";
import { NotificationBell } from "@/app/components/dashboard/NotificationBell";
import { useDashboardState } from "@/app/hooks/use-dashboard-state";
import { useForecastGeometry } from "@/app/hooks/use-forecast-geometry";
import { useHydrated } from "@/app/hooks/use-hydrated";
import { useNotifications } from "@/app/hooks/use-notifications";
import { useTheme } from "@/app/hooks/use-theme";
import { isTypingTarget } from "@/lib/keyboard";
import { AMENITY_LAYER_BY_TYPE, AMENITY_LAYERS, buildAmenitySearchResults } from "@/lib/amenity-layers";
import { findNearestCamera } from "@/lib/cameras";
import { formatRadius, withinRadius } from "@/lib/geo-filter";
import { isDataChangedMessage } from "@/lib/data-version";
import { buildBusStopSearchResults, isSearchResultShown, MRT_STATION_SEARCH_RESULTS } from "@/lib/map-search";
import { LAYER_BY_KEY } from "@/lib/layers";
import { MRT_STATION_NAMES } from "@/lib/mrt-routing";
import { buildSignalDigest, unknownSignalIds, type SignalRow } from "@/lib/signals";
import { speedBandMatchesExpressway } from "@/lib/traffic";
import {
  buildViewLinkUrl,
  DEFAULT_MAP_CAMERA,
  parseViewLinkParams,
  type MapCameraView,
} from "@/lib/view-link";
import {
  loadCameraModal,
  loadFeedbackDialog,
  loadFocusDialog,
  loadMobileLayersDrawerPanel,
} from "@/app/lazy-features";
import type { AirQualityOverlay, AmenityType, RainOverlay } from "@/types";

type MobileTab = "transit" | "signals" | "cameras" | "tools";

export default function Home() {
  const {
    activeSources,
    allBusStops,
    allCameras,
    allIncidents,
    applySharedView,
    feeds,
    busRouteOverlay,
    busRouteState,
    busStops,
    cameras,
    carparks,
    clearBusRoute,
    clearGeoFilter,
    clearSelection,
    coLocatedWithSelection,
    disruptedMrtLines,
    error,
    evChargers,
    flights,
    heatStress,
    wind,
    taxiCoordinates,
    geoFilter,
    geoFilterPicking,
    geoFilterRadiusM,
    amenityFilters,
    amenityVersion,
    amenityErrors,
    amenityStatuses,
    retryAmenity,
    incidents,
    trafficSpeeds,
    travelTimes,
    handleSelectStop,
    mrtAvoidDisruptions,
    mrtDetourAvailable,
    mrtEndStation,
    mrtMapPickTarget,
    mrtPlansByMode,
    mrtRouteMode,
    mrtRoutePlan,
    mrtStartStation,
    news,
    notificationPrefs,
    onlineSourceCount,
    parkPhotosError,
    parkPhotosStatus,
    parks,
    parksError,
    parksStatus,
    retryParkPhotos,
    retryParks,
    pickGeoFilterCenter,
    pickMrtStation,
    resetMrtRoute,
    revealAmenity,
    selectBusRouteDirection,
    selectedAmenity,
    selectedCamera,
    selectedFlight,
    selectedPark,
    selectedStop,
    sensorRows,
    sensorStatsRows,
    sensorVisibility,
    setGeoFilterPicking,
    setGeoFilterRadiusM,
    setMrtAvoidDisruptions,
    setMrtEndStation,
    setMrtMapPickTarget,
    setMrtRouteMode,
    setMrtStartStation,
    setNotificationPrefs,
    setSelectedCamera,
    setSelectedAmenity,
    setSelectedFlight,
    setSelectedPark,
    setSensorVisibility,
    showBusRoute,
    signalsLoaded,
    systemStatus,
    trainAlerts,
    trainCrowds,
    visibleSensorCount,
    weather,
    weatherAlerts,
    weatherHistory,
  } = useDashboardState();

  const [selectedExpressway, setSelectedExpressway] = useState<string>("ALL");
  const forecastGeometry = useForecastGeometry();

  // Search entries only exist for loaded layers (hidden layers were never
  // searchable); the version changes when any amenity bundle arrives.
  const placeSearchResults = useMemo(() => {
    // Rebuild when any amenity layer finishes loading.
    void amenityVersion;
    return [...buildAmenitySearchResults(), ...(parks?.searchResults ?? [])];
  }, [amenityVersion, parks]);

  // Search only contains loaded layers. While a visible one is still arriving
  // (or failed), tell the user instead of claiming there are no matches.
  const searchDataStatus = useMemo<"loading" | "error" | null>(() => {
    const statuses = AMENITY_LAYERS.filter(
      (amenity) => sensorVisibility[amenity.layer],
    ).map((amenity) => amenityStatuses[amenity.type]);
    if (sensorVisibility.parks) statuses.push(parksStatus);
    if (statuses.some((status) => status === "idle" || status === "loading")) {
      return "loading";
    }
    if (statuses.some((status) => status === "error")) return "error";
    return null;
  }, [amenityStatuses, parksStatus, sensorVisibility]);

  const signalDigest = useMemo(
    () => buildSignalDigest({ trainAlerts, incidents, weather, weatherAlerts }),
    [trainAlerts, incidents, weather, weatherAlerts],
  );

  // The travel times panel's expressway filter also scopes the map's flow
  // layer. A selection that no longer exists in the live feed (a refresh
  // dropped the corridor) falls back to showing every expressway, matching
  // the chip row's own fallback.
  const effectiveExpressway = useMemo(() => {
    if (selectedExpressway === "ALL") return "ALL";
    return travelTimes.some(
      (segment) => segment.expressway === selectedExpressway,
    )
      ? selectedExpressway
      : "ALL";
  }, [selectedExpressway, travelTimes]);
  const mapTrafficSpeeds = useMemo(
    () =>
      effectiveExpressway === "ALL"
        ? trafficSpeeds
        : trafficSpeeds.filter((band) =>
            speedBandMatchesExpressway(band, effectiveExpressway),
          ),
    [trafficSpeeds, effectiveExpressway],
  );
  const allSignals = useMemo(
    () => buildSignalDigest({ trainAlerts, incidents: allIncidents, weather, weatherAlerts }),
    [trainAlerts, allIncidents, weather, weatherAlerts],
  );
  const unknownIds = useMemo(() => unknownSignalIds(weatherAlerts), [weatherAlerts]);
  const {
    alerts,
    dismissToast,
    expireToast,
    markAlertsRead,
    toasts,
    unreadCount,
  } = useNotifications({
    signals: allSignals,
    scopedSignals: signalDigest,
    loaded: signalsLoaded,
    unknownIds,
    prefs: notificationPrefs,
  });
  const [searchTarget, setSearchTarget] = useState<MapSearchTarget | null>(null);
  const [airQualityOverlay, setAirQualityOverlay] =
    useState<AirQualityOverlay | null>(null);
  const [rainOverlay, setRainOverlay] = useState<RainOverlay | null>(null);
  const [mapFocus, setMapFocus] = useState(false);
  const [initialCamera, setInitialCamera] = useState<MapCameraView | null>(null);
  const cameraRef = useRef<MapCameraView>(DEFAULT_MAP_CAMERA);
  const urlHydratedRef = useRef(false);
  const [theme, toggleTheme] = useTheme();
  const mapReady = useHydrated();
  const [mapIdle, setMapIdle] = useState(false);

  useEffect(() => {
    if (!mapIdle) return;
    const run = () => {
      preloadFeature(loadFocusDialog);
      preloadFeature(loadFeedbackDialog);
      preloadFeature(loadCameraModal);
      preloadFeature(loadMobileLayersDrawerPanel);
    };
    if (typeof window.requestIdleCallback === "function") {
      const id = window.requestIdleCallback(run, { timeout: 2000 });
      return () => window.cancelIdleCallback(id);
    }
    const id = window.setTimeout(run, 800);
    return () => window.clearTimeout(id);
  }, [mapIdle]);

  const handleCameraChange = useCallback((camera: MapCameraView) => {
    cameraRef.current = camera;
  }, []);

  const handleFocusSignal = useCallback(
    (signal: SignalRow) => {
      if (!signal.location) return;
      setSearchTarget({ ...signal.location });
      if (signal.category === "road") {
        setSensorVisibility((previous) =>
          previous.incidents ? previous : { ...previous, incidents: true },
        );
      } else if (signal.category === "rail") {
        setSensorVisibility((previous) =>
          previous.mrt ? previous : { ...previous, mrt: true },
        );
      }
      const nearestCamera = findNearestCamera(
        allCameras,
        signal.location.lat,
        signal.location.lng,
      );
      if (nearestCamera) {
        setSelectedCamera(nearestCamera);
      }
    },
    [allCameras, setSelectedCamera, setSensorVisibility],
  );

  // Hydrate URL view params on initial mount so shared links override stored
  // preferences without mutating persistent storage unless the user changes them.
  useEffect(() => {
    if (urlHydratedRef.current) return;
    urlHydratedRef.current = true;
    const shared = parseViewLinkParams(window.location.search);
    applySharedView(shared);
    if (shared.camera) {
      cameraRef.current = shared.camera;
      queueMicrotask(() => setInitialCamera(shared.camera!));
    }
    if (shared.mapFocus) {
      queueMicrotask(() => setMapFocus(true));
    }
  }, [applySharedView]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const modalOpen = document.querySelector('[aria-modal="true"]') !== null;
      const notificationOpen =
        document.querySelector('[data-notification-open="true"]') !== null;
      if (
        event.key.toLowerCase() === "f" &&
        !isTypingTarget(event.target) &&
        !modalOpen &&
        !notificationOpen &&
        !event.defaultPrevented &&
        !event.altKey &&
        !event.ctrlKey &&
        !event.metaKey
      ) {
        event.preventDefault();
        setMapFocus((prev) => !prev);
      } else if (
        event.key === "Escape" &&
        mapFocus &&
        !event.defaultPrevented &&
        !geoFilterPicking &&
        !modalOpen &&
        !notificationOpen
      ) {
        event.preventDefault();
        setMapFocus(false);
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [geoFilterPicking, mapFocus]);

  const handleCopyViewLink = useCallback(async () => {
    const url = buildViewLinkUrl(
      `${window.location.origin}${window.location.pathname}`,
      {
        camera: cameraRef.current,
        sensorVisibility,
        geoFilter,
        mapFocus,
      },
    );
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(url);
        return true;
      }
    } catch {
      // Fallback below when Clipboard API is unavailable or blocked.
    }
    try {
      const textarea = document.createElement("textarea");
      textarea.value = url;
      textarea.setAttribute("readonly", "");
      textarea.style.position = "fixed";
      textarea.style.opacity = "0";
      document.body.appendChild(textarea);
      textarea.select();
      const copied = document.execCommand("copy");
      textarea.remove();
      return copied;
    } catch {
      return false;
    }
  }, [geoFilter, mapFocus, sensorVisibility]);
  const [mobileTab, setMobileTab] = useState<MobileTab>("transit");
  const [mobileLegendOpen, setMobileLegendOpen] = useState(false);
  const [mapExpanded, setMapExpanded] = useState(false);
  // Scope station search and pickers to the active radius filter.
  const mrtStationsInRadius = useMemo(
    () =>
      withinRadius(MRT_STATION_SEARCH_RESULTS, geoFilter, (result) => [
        result.lng,
        result.lat,
      ]),
    [geoFilter],
  );
  // Search only what the map is drawing: hidden layers and unchecked sub-filters drop out.
  const mapSearchResults = useMemo(
    () =>
      [
        ...mrtStationsInRadius,
        ...withinRadius(placeSearchResults, geoFilter, (result) => [result.lng, result.lat]),
        ...buildBusStopSearchResults(busStops),
      ].filter((result) => isSearchResultShown(result, sensorVisibility, amenityFilters)),
    [amenityFilters, busStops, geoFilter, mrtStationsInRadius, placeSearchResults, sensorVisibility],
  );
  const mrtRouterStations = useMemo(() => {
    if (!geoFilter) return MRT_STATION_NAMES;
    const inside = new Set(mrtStationsInRadius.map((result) => result.name));
    return MRT_STATION_NAMES.filter((station) => inside.has(station));
  }, [geoFilter, mrtStationsInRadius]);
  const searchScope = geoFilter
    ? `${formatRadius(geoFilter.radiusM)} radius`
    : undefined;
  const failedAmenityTypes = (Object.keys(amenityErrors) as AmenityType[]).filter(
    (type) => sensorVisibility[AMENITY_LAYER_BY_TYPE.get(type)!.layer],
  );
  // A changed bundle needs a reload, so it wins over failures a retry can fix.
  const changedAmenityType = failedAmenityTypes.find((type) =>
    isDataChangedMessage(amenityErrors[type]),
  );
  const failedAmenityType = changedAmenityType ?? failedAmenityTypes[0];
  const amenityDataChanged = changedAmenityType !== undefined;
  const forecastDataChanged = isDataChangedMessage(forecastGeometry.error);
  const parksDataChanged =
    isDataChangedMessage(parksError) || isDataChangedMessage(parkPhotosError);
  const signalToneClass = (tone: "danger" | "warning" | "info" | "muted") =>
    tone === "danger" ? "text-danger" : tone === "warning" ? "text-warning" : tone === "info" ? "text-info" : "text-muted";
  const radiusFilterPanel = (
    <GeoFilterPanel
      filter={geoFilter}
      radiusM={geoFilterRadiusM}
      picking={geoFilterPicking}
      onRadiusChange={setGeoFilterRadiusM}
      onPickingChange={setGeoFilterPicking}
      onClear={clearGeoFilter}
    />
  );

  const signalFeeds = [feeds.trainAlerts, feeds.incidents, feeds.weather, feeds.weatherAlerts];
  const signalsPending = signalFeeds.some((feed) => feed.status === "loading");
  const signalsIncomplete = signalFeeds.some((feed) => feed.status === "error" || feed.status === "stale");
  const legendItems = sensorRows.flatMap((row) => {
    if (!sensorVisibility[row.key]) return [];
    const legend = LAYER_BY_KEY.get(row.key)?.legend ?? [];
    return legend.map((item) => ({ key: `${row.key}-${item.label}`, item }));
  });

  return (
    <div
      className={`flex min-h-dvh flex-col gap-2 bg-paper p-2 pl-[max(0.5rem,env(safe-area-inset-left))] pr-[max(0.5rem,env(safe-area-inset-right))] pb-[max(0.5rem,env(safe-area-inset-bottom))] sm:gap-3 sm:p-3 xl:h-dvh xl:overflow-hidden ${
        mapFocus ? "h-dvh overflow-hidden" : ""
      }`}
    >
      <UpdateAvailableToast />
      <NotificationToasts
        toasts={toasts}
        onDismiss={dismissToast}
        onDismissAll={markAlertsRead}
        onExpire={expireToast}
        onSelectSignal={handleFocusSignal}
      />
      <DashboardHeader
        activeSourceCount={activeSources.length}
        notificationBell={
          <NotificationBell
            alerts={alerts}
            unreadCount={unreadCount}
            onMarkRead={markAlertsRead}
            onSelectSignal={handleFocusSignal}
            prefs={notificationPrefs}
            setPrefs={setNotificationPrefs}
          />
        }
        onCopyViewLink={handleCopyViewLink}
        onToggleTheme={toggleTheme}
        onlineSourceCount={onlineSourceCount}
        systemStatus={systemStatus}
        theme={theme}
      />

      {error ? (
        <div
          role="status"
          className="border border-warning/40 bg-warning/8 px-3 py-2 text-xs text-warning"
        >
          {error}
        </div>
      ) : null}

      {failedAmenityType ? (
        <div
          role="status"
          className="flex flex-wrap items-center gap-x-3 gap-y-1 border border-warning/40 bg-warning/8 px-3 py-2 text-xs text-warning"
        >
          <span>{amenityErrors[failedAmenityType]}</span>
          <button
            type="button"
            onClick={() =>
              amenityDataChanged
                ? window.location.reload()
                : retryAmenity(failedAmenityType)
            }
            className="underline decoration-warning/40 underline-offset-2 hover:decoration-warning"
          >
            {amenityDataChanged ? "Reload" : "Retry"}
          </button>
        </div>
      ) : null}

      {forecastGeometry.status === "error" ? (
        <div
          role="status"
          className="flex flex-wrap items-center gap-x-3 gap-y-1 border border-warning/40 bg-warning/8 px-3 py-2 text-xs text-warning"
        >
          <span>Weather area outlines could not load. {forecastGeometry.error}</span>
          <button
            type="button"
            onClick={
              forecastDataChanged
                ? () => window.location.reload()
                : forecastGeometry.retry
            }
            className="underline decoration-warning/40 underline-offset-2 hover:decoration-warning"
          >
            {forecastDataChanged ? "Reload" : "Retry"}
          </button>
        </div>
      ) : null}

      {(sensorVisibility.parks || geoFilter !== null) &&
      (parksStatus === "error" || parkPhotosStatus === "error") ? (
        <div
          role="status"
          className="flex flex-wrap items-center gap-x-3 gap-y-1 border border-warning/40 bg-warning/8 px-3 py-2 text-xs text-warning"
        >
          <span>
            {parksStatus === "error"
              ? "Park geometry could not load."
              : "Park photos could not load."}
            {parksStatus === "error" && parksError ? ` ${parksError}` : null}
            {parksStatus !== "error" && parkPhotosError ? ` ${parkPhotosError}` : null}
          </span>
          <button
            type="button"
            onClick={() => {
              if (parksDataChanged) {
                window.location.reload();
                return;
              }
              if (parksStatus === "error") retryParks();
              if (parkPhotosStatus === "error") retryParkPhotos();
            }}
            className="underline decoration-warning/40 underline-offset-2 hover:decoration-warning"
          >
            {parksDataChanged ? "Reload" : "Retry"}
          </button>
        </div>
      ) : null}

      <main
        className={
          mapFocus
            ? "flex min-h-0 min-w-0 flex-1 flex-col"
            : "grid min-w-0 grid-cols-1 gap-2 sm:gap-3 xl:min-h-0 xl:flex-1 xl:grid-cols-[248px_minmax(0,1fr)_292px]"
        }
      >
        <LayersSidebar
          className={mapFocus ? "hidden" : undefined}
          flights={flights}
          selectedFlight={selectedFlight}
          sensorRows={sensorRows}
          sensorStatsRows={sensorStatsRows}
          sensorVisibility={sensorVisibility}
          setSelectedFlight={setSelectedFlight}
          setSensorVisibility={setSensorVisibility}
          visibleSensorCount={visibleSensorCount}
          weatherStatus={feeds.weather.status}
          weather={weather}
          weatherAlerts={weatherAlerts}
          weatherHistory={weatherHistory}
          geoFilter={geoFilter}
          onAirQualityOverlayChange={setAirQualityOverlay}
          onRainOverlayChange={setRainOverlay}
          onFocusLocation={setSearchTarget}
          mobileVisible={mobileTab === "signals"}
        />

        <section
          className={
            mapFocus
              ? "flex min-h-0 min-w-0 flex-1 flex-col"
              : "contents xl:order-2 xl:grid xl:min-w-0 xl:gap-3 xl:min-h-0 xl:grid-rows-[minmax(0,1fr)_minmax(236px,38%)]"
          }
        >
          <section
            className={
              mapFocus
                ? "relative min-h-0 flex-1 overflow-hidden border border-line bg-surface"
                : `relative order-1 h-[45dvh] min-h-72 overflow-hidden border border-line bg-surface transition-[height] duration-200 xl:order-none xl:h-auto xl:min-h-0 ${
                    mapExpanded ? "max-sm:h-[75dvh] max-sm:min-h-96" : ""
                  }`
            }
          >
            {mapReady ? (
            <Map
              key={theme}
              theme={theme}
              busStops={busStops}
              allBusStops={allBusStops}
              cameras={cameras}
              flights={flights}
              incidents={incidents}
              trafficSpeeds={mapTrafficSpeeds}
              carparks={carparks}
              evChargers={evChargers}
              heatStress={heatStress}
              wind={wind}
              taxiCoordinates={taxiCoordinates}
              airQualityOverlay={airQualityOverlay}
              rainOverlay={rainOverlay}
              sensorVisibility={sensorVisibility}
              amenityFilters={amenityFilters}
              parks={parks}
              onStopClick={(stop) => {
                handleSelectStop(stop);
                setMobileTab("transit");
              }}
              onCameraClick={(camera) => {
                setSelectedCamera(camera);
                setMobileTab("cameras");
              }}
              onFlightClick={setSelectedFlight}
              onParkClick={setSelectedPark}
              onAmenityClick={setSelectedAmenity}
              onMrtStationClick={(stationName) => {
                pickMrtStation(stationName);
                setMobileTab("transit");
              }}
              mrtRouteSegments={
                mrtRoutePlan?.segments ?? EMPTY_MRT_ROUTE_SEGMENTS
              }
              busRouteOverlay={busRouteOverlay}
              disruptedMrtLines={disruptedMrtLines}
              searchTarget={searchTarget}
              initialCamera={initialCamera}
              onCameraChange={handleCameraChange}
              geoFilter={geoFilter}
              geoFilterPicking={geoFilterPicking}
              onGeoFilterPick={pickGeoFilterCenter}
              onIdle={() => setMapIdle(true)}
            />
            ) : (
              <div className="h-full w-full" aria-hidden="true" />
            )}
            <MapSearch
              results={mapSearchResults}
              scope={searchScope}
              dataStatus={searchDataStatus}
              onSelect={(result) => {
                setSearchTarget({
                  lat: result.lat,
                  lng: result.lng,
                  zoom: result.zoom,
                });
                if (result.type === "bus-stop") {
                  const stop = busStops.find((item) => item.BusStopCode === result.id);
                  if (stop) {
                    handleSelectStop(stop);
                    setMobileTab("transit");
                  }
                } else if (AMENITY_LAYER_BY_TYPE.has(result.type as AmenityType)) {
                  // Open it in focus mode, not just on the map, and make sure
                  // the searched place is actually drawn when we get there.
                  revealAmenity({ type: result.type as AmenityType, id: result.id });
                } else if (result.type === "park") {
                  const park = parks?.geojson.features.find(
                    (feature) => `park:${feature.properties.name}` === result.id,
                  );
                  if (park) setSelectedPark(park.properties);
                  setSensorVisibility((previous) => ({ ...previous, parks: true }));
                }
              }}
            />
            <MobileLayersDrawer
              sensorRows={sensorRows}
              sensorVisibility={sensorVisibility}
              setSensorVisibility={setSensorVisibility}
              visibleSensorCount={visibleSensorCount}
              alwaysShow={mapFocus}
            />
            <button
              type="button"
              onClick={() => setMapFocus((prev) => !prev)}
              aria-pressed={mapFocus}
              aria-label={mapFocus ? "Exit map focus" : "Expand map focus"}
              title={mapFocus ? "Exit map focus (F / Esc)" : "Expand map (F)"}
              className={`absolute left-[6.75rem] top-2 z-10 h-10 w-10 place-items-center border bg-overlay transition-colors duration-150 hover:border-line-strong hover:text-ink active:bg-surface-hover sm:left-[6.75rem] sm:top-11 sm:grid sm:h-9 sm:w-9 ${
                mapFocus
                  ? "grid border-info/60 text-info"
                  : "hidden border-line text-muted xl:left-12"
              }`}
            >
              {mapFocus ? (
                <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" className="h-3.5 w-3.5" aria-hidden="true">
                  <path d="M6 2v4H2M10 2v4h4M6 14v-4H2M10 14v-4h4" />
                </svg>
              ) : (
                <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" className="h-3.5 w-3.5" aria-hidden="true">
                  <path d="M2 6V2h4M14 6V2h-4M2 10v4h4M14 10v4h-4" />
                </svg>
              )}
            </button>
            <div className="pointer-events-none absolute left-2 top-2 hidden border border-line bg-overlay px-2.5 py-1.5 text-[10px] uppercase tracking-[0.12em] text-ink sm:block">
              Live map <span className="ml-2 text-muted">Singapore</span>
              {mapFocus ? (
                <span className="ml-2 text-info">· Focus</span>
              ) : null}
              {geoFilter ? (
                <span className="ml-2 text-info">· {formatRadius(geoFilter.radiusM)} radius</span>
              ) : null}
            </div>
            {geoFilter && !geoFilterPicking ? (
              <div className="pointer-events-none absolute left-2 top-14 z-10 border border-info/40 bg-overlay px-2 py-1 font-mono text-[10px] uppercase tracking-[0.08em] text-info sm:hidden">
                {formatRadius(geoFilter.radiusM)} radius
              </div>
            ) : null}
            {geoFilterPicking ? (
              <div className="absolute inset-x-2 top-2 z-20 flex items-center justify-between gap-2 border border-info/50 bg-overlay px-2.5 py-2 text-[10px] uppercase tracking-[0.1em] text-info sm:inset-x-auto sm:left-1/2 sm:-translate-x-1/2 sm:py-1.5">
                <span className="whitespace-nowrap">
                  <span className="sm:hidden">Tap map to set centre</span>
                  <span className="hidden sm:inline">Click map to set centre</span>
                </span>
                <button
                  type="button"
                  onClick={() => setGeoFilterPicking(false)}
                  className="shrink-0 text-muted transition-colors duration-150 hover:text-ink"
                >
                  <span className="sm:hidden">Cancel</span>
                  <span className="hidden sm:inline">Esc</span>
                </button>
              </div>
            ) : null}
            <div className="absolute bottom-2 left-2 z-10 flex items-center gap-1.5 xl:hidden">
              {legendItems.length > 0 ? (
                <button
                  type="button"
                  onClick={() => setMobileLegendOpen((previous) => !previous)}
                  aria-expanded={mobileLegendOpen}
                  className={`inline-flex h-8 items-center gap-1.5 border bg-overlay px-2.5 font-mono text-[10px] uppercase tracking-[0.1em] transition-colors duration-150 sm:hidden ${
                    mobileLegendOpen
                      ? "border-line-strong text-ink"
                      : "border-line text-muted hover:border-line-strong hover:text-ink"
                  }`}
                >
                  <span>Legend</span>
                  <span aria-hidden="true">{mobileLegendOpen ? "−" : "+"}</span>
                </button>
              ) : null}
              <button
                type="button"
                onClick={() => setMapExpanded((previous) => !previous)}
                aria-pressed={mapExpanded}
                aria-label={mapExpanded ? "Shrink map" : "Expand map"}
                className="inline-flex h-8 items-center gap-1.5 border border-line bg-overlay px-2.5 font-mono text-[10px] uppercase tracking-[0.1em] text-muted transition-colors duration-150 hover:border-line-strong hover:text-ink active:bg-surface-hover sm:hidden"
              >
                {mapExpanded ? "Compact" : "Expand"}
              </button>
            </div>
            {legendItems.length > 0 ? (
              <div
                className={`absolute bottom-12 left-2 right-2 z-10 flex-wrap gap-x-3 gap-y-1 border border-line bg-overlay px-2.5 py-2 text-[10px] uppercase tracking-[0.1em] text-muted sm:pointer-events-none sm:bottom-2 sm:right-auto sm:flex sm:max-w-[calc(100%-27rem)] sm:py-1.5 sm:text-[9px] ${
                  mobileLegendOpen ? "flex" : "hidden"
                }`}
              >
                {/* Legend entries come from the layer registry so a new layer's
                    legend appears here without further edits. */}
                {legendItems.map(({ key, item }) =>
                  item.kind === "dot" ? (
                    <LegendDot
                      key={key}
                      tone={item.tone}
                      label={item.label}
                    />
                  ) : (
                    <LegendSwatch
                      key={key}
                      shape={item.shape}
                      tone={item.tone}
                      label={item.label}
                    />
                  ),
                )}
              </div>
            ) : null}
          </section>

          <nav
            aria-label="Dashboard sections"
            className={`order-2 grid grid-cols-4 gap-1 border border-line bg-surface p-1 xl:hidden ${
              mapFocus ? "hidden" : ""
            }`}
          >
            {(
              [
                { id: "transit", label: "Transit" },
                {
                  id: "signals",
                  label: "Signals",
                  badge: signalDigest.length > 0 ? String(signalDigest.length) : undefined,
                },
                { id: "cameras", label: "Cameras" },
                {
                  id: "tools",
                  label: "Tools",
                  dot: Boolean(geoFilter),
                },
              ] as ReadonlyArray<{
                id: MobileTab;
                label: string;
                badge?: string;
                dot?: boolean;
              }>
            ).map((tab) => {
              const active = mobileTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setMobileTab(tab.id)}
                  className={`inline-flex min-h-9 items-center justify-center gap-1.5 rounded-sm border px-2 font-mono text-[10px] font-medium uppercase tracking-[0.1em] transition-colors duration-150 ${
                    active
                      ? "border-line-strong bg-surface-raised text-ink"
                      : "border-transparent text-muted hover:text-ink"
                  }`}
                >
                  <span>{tab.label}</span>
                  {tab.badge ? (
                    <span className="rounded-sm bg-danger/15 px-1 py-px text-[9px] leading-none text-danger">
                      {tab.badge}
                    </span>
                  ) : null}
                  {tab.dot ? (
                    <span className="h-1.5 w-1.5 rounded-full bg-info" aria-hidden="true" />
                  ) : null}
                </button>
              );
            })}
          </nav>

          <section
            className={`order-5 grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-2 sm:gap-3 xl:order-none xl:grid 2xl:grid-cols-4 ${
              mapFocus ? "hidden" : mobileTab === "tools" ? "max-xl:hidden" : ""
            }`}
          >
            <div
              className={`min-h-0 xl:overflow-auto ${
                mobileTab === "transit" ? "" : "max-xl:hidden"
              }`}
            >
              <MrtRoutePanel
                route={mrtRoutePlan}
                plansByMode={mrtPlansByMode}
                routeMode={mrtRouteMode}
                onRouteModeChange={setMrtRouteMode}
                avoidDisruptions={mrtAvoidDisruptions}
                onAvoidDisruptionsChange={setMrtAvoidDisruptions}
                detourAvailable={mrtDetourAvailable}
                disruptedLines={disruptedMrtLines}
                startStation={mrtStartStation}
                endStation={mrtEndStation}
                onStartChange={setMrtStartStation}
                onEndChange={setMrtEndStation}
                mapPickTarget={mrtMapPickTarget}
                onMapPickTargetChange={setMrtMapPickTarget}
                onReset={resetMrtRoute}
                stations={mrtRouterStations}
                stationScope={searchScope}
                trainCrowds={trainCrowds}
              />
            </div>
            <div
              className={`min-h-0 xl:overflow-auto ${
                mobileTab === "transit" ? "" : "max-xl:hidden"
              }`}
            >
              <BusPanel
                feedStatus={feeds.busStops.status}
                busStops={busStops}
                searchScope={searchScope}
                selectedStop={selectedStop}
                onSelectStop={handleSelectStop}
                routeState={busRouteState}
                onShowRoute={showBusRoute}
                onClearRoute={clearBusRoute}
                onSelectRouteDirection={selectBusRouteDirection}
              />
            </div>
            <div
              className={`min-h-0 xl:overflow-auto ${
                mobileTab === "signals" ? "sm:col-span-2 xl:col-span-1" : "max-xl:hidden"
              }`}
            >
              <NewsPanel feedStatus={feeds.news.status} news={news} />
            </div>
            <div
              className={`min-h-0 sm:col-span-2 xl:overflow-auto 2xl:col-span-1 ${
                mobileTab === "cameras" ? "" : "max-xl:hidden"
              }`}
            >
              <CameraPanel
                feedStatus={feeds.cameras.status}
                cameras={cameras}
                incidents={incidents}
                selectedCamera={selectedCamera}
              />
            </div>
          </section>
        </section>

        <aside
          className={`order-3 flex min-w-0 flex-col gap-2 sm:gap-3 xl:order-3 xl:flex xl:min-h-0 xl:overflow-y-auto xl:pr-1 ${
            mapFocus
              ? "hidden"
              : mobileTab === "signals" || mobileTab === "tools"
                ? ""
                : "max-xl:hidden"
          }`}
        >
          <div className={`flex flex-col gap-2 sm:gap-3 ${mobileTab === "signals" ? "" : "max-xl:hidden"}`}>
            <IntelPanel title="Intelligence" badge={signalsPending ? "Updating" : signalsIncomplete ? "Partial" : `${signalDigest.length} signals`}>
              {signalDigest.length > 0 ? (
                <div className="space-y-1">
                  {signalDigest.filter((signal, index) => signal.category !== "road" || signalDigest.slice(0, index).filter((item) => item.category === "road").length < 8).map((signal, index) =>
                    signal.location ? (
                      <button
                        key={`${signal.id}-${index}`}
                        type="button"
                        onClick={() => handleFocusSignal(signal)}
                        title={`Fly to on map: ${signal.text}`}
                        className="group -mx-1 flex w-[calc(100%+0.5rem)] min-w-0 items-center gap-2 rounded-sm px-1 py-0.5 text-left font-mono text-[11px] transition-colors duration-150 hover:bg-surface-hover sm:text-[10px]"
                      >
                        <span className={`shrink-0 text-[10px] uppercase tracking-[0.1em] sm:text-[9px] ${signalToneClass(signal.tone)}`}>{signal.category}</span>
                        <span className="min-w-0 flex-1 truncate text-muted transition-colors duration-150 group-hover:text-ink">{signal.text}</span>
                        <span
                          aria-hidden="true"
                          className="shrink-0 text-[9px] text-muted opacity-0 transition-opacity duration-150 group-hover:opacity-100 group-focus-visible:opacity-100"
                        >
                          ↗
                        </span>
                      </button>
                    ) : (
                      <div key={`${signal.id}-${index}`} className="flex min-w-0 items-center gap-2 py-0.5 font-mono text-[11px] sm:text-[10px]">
                        <span className={`shrink-0 text-[10px] uppercase tracking-[0.1em] sm:text-[9px] ${signalToneClass(signal.tone)}`}>{signal.category}</span>
                        <span className="truncate text-muted" title={signal.text}>{signal.text}</span>
                      </div>
                    ),
                  )}
                  {incidents.length > 8 ? <div className="font-mono text-[9px] uppercase tracking-[0.1em] text-muted">+{incidents.length - 8} MORE ROAD INCIDENTS</div> : null}
                </div>
              ) : <div className="text-xs leading-relaxed text-muted">
                {signalsPending ? "Checking rail, road, weather and storm feeds…" :
                  signalsIncomplete ? "No active signals in the available data. Some feeds could not refresh." :
                  <>NO ACTIVE SIGNALS<br />Rail, road, weather and storm feeds nominal.</>}
              </div>}
            </IntelPanel>

            <TravelTimesPanel
              feedStatus={feeds.travelTimes.status}
              segments={travelTimes}
              speedLayerVisible={sensorVisibility.trafficSpeeds}
              selectedExpressway={effectiveExpressway}
              onSelectExpressway={setSelectedExpressway}
              onToggleSpeedLayer={() =>
                setSensorVisibility((previous) => ({
                  ...previous,
                  trafficSpeeds: !previous.trafficSpeeds,
                }))
              }
              onFocusLocation={setSearchTarget}
            />
          </div>

          <div className={`flex flex-col gap-2 sm:gap-3 ${mobileTab === "tools" ? "" : "max-xl:hidden"}`}>
            {radiusFilterPanel}

            <IntelPanel
              title="Source Health"
              badge={`${onlineSourceCount}/${activeSources.length}`}
            >
              <div className="space-y-2">
                {activeSources.map((item) => (
                  <SignalBar
                    key={item.label}
                    label={item.label}
                    status={item.status}
                  />
                ))}
              </div>
            </IntelPanel>
          </div>
        </aside>
      </main>

      {mapFocus ? null : <DashboardFooter left={<FeedbackWidget />} />}

      {selectedFlight || selectedPark || selectedAmenity ? (
        <LazyFeature
          load={loadFocusDialog}
          render={(FocusDialog) => (
            <FocusDialog
              key={selectedFlight?.id ?? selectedPark?.name ?? (selectedAmenity ? `${selectedAmenity.type}:${selectedAmenity.place.id}` : "none")}
              flight={selectedFlight}
              park={selectedPark}
              amenity={selectedAmenity}
              alsoHere={coLocatedWithSelection}
              onSelectAmenity={setSelectedAmenity}
              onClose={clearSelection}
            />
          )}
          fallback={(retry) => (
            <div
              role="status"
              className="fixed bottom-3 left-1/2 z-50 -translate-x-1/2 border border-warning/50 bg-overlay px-3 py-2 text-xs text-warning"
            >
              Details could not load.{" "}
              <button type="button" onClick={retry} className="underline underline-offset-2">
                Retry
              </button>
            </div>
          )}
        />
      ) : null}
    </div>
  );
}
