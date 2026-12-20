"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import useSWR from "swr";
import { useFocusTrap } from "@/app/hooks/use-focus-trap";
import { useParkPhotos } from "@/app/hooks/use-park-photos";
import { apiFetch } from "@/lib/api-fetch";
import { KeyProse, KeyValue } from "@/app/components/dashboard/IntelPanel";
import { displayUrl, ExternalLinkRow, MapLocationLink } from "@/app/components/dashboard/MapLocationLink";
import { hasStoreDirectory, MallStoreDirectory } from "@/app/components/dashboard/MallDirectory";
import { PlacePhotoGallery } from "@/app/components/dashboard/PlacePhotoGallery";
import { describeHawkerClosure, formatOpeningHours } from "@/lib/amenities";
import { AMENITY_LAYER_BY_TYPE, type SelectedAmenity } from "@/lib/amenity-layers";
import { GYM_CATEGORY_LABEL, GYM_SOURCE_HINT } from "@/lib/gyms";
import { COMMUNITY_CLUB_KIND_LABEL, COMMUNITY_CLUB_SOURCE_HINT } from "@/lib/community-clubs";
import { PHARMACY_SOURCE_HINT } from "@/lib/pharmacies";
import { HOTEL_SOURCE_HINT } from "@/lib/hotels";
import { HERITAGE_KIND_LABEL, HERITAGE_SOURCE_HINT } from "@/lib/heritage";
import { HEALTHCARE_KIND_LABEL, HEALTHCARE_SOURCE_HINT } from "@/lib/healthcare";
import { LIBRARY_SOURCE_HINT } from "@/lib/libraries";
import { SUPERMARKET_SOURCE_HINT } from "@/lib/supermarkets";
import { isHigherLearning, SCHOOL_LEVEL_LABEL, schoolSourceHint } from "@/lib/schools";
import {
  adsbGlobeUrl,
  describeAircraftCategory,
  describeSquawk,
  formatDistanceFromChangi,
  formatFlightAltitude,
  formatFlightSpeed,
  formatFlightTrack,
  formatVerticalRate,
} from "@/lib/flights";
import { formatSgTime } from "@/lib/formatters";
import { PARK_KIND_TITLE } from "@/lib/parks";
import type {
  AmenityType,
  FlightRouteEndpoint,
  FlightRouteInfo,
  FlightState,
  ParksGeoJson,
} from "@/types";

type ParkDetails = ParksGeoJson["features"][number]["properties"];

/**
 * Focus mode: whatever the map, search or flight list locked onto opens in a
 * centred dialog (same look as the map search). Esc, the close button or a
 * click outside clears the selection. Malls with a store directory get a
 * wide two-column layout: details beside the directory.
 */
export function FocusDialog({
  flight,
  park,
  amenity,
  alsoHere = [],
  onSelectAmenity,
  onClose,
}: {
  flight: FlightState | null;
  park: ParkDetails | null;
  amenity: SelectedAmenity | null;
  /** Other places sharing the amenity's spot on the map. */
  alsoHere?: ReadonlyArray<SelectedAmenity>;
  onSelectAmenity?: (target: { type: AmenityType; id: string }) => void;
  onClose: () => void;
}) {
  if (flight) {
    return <FlightFocus flight={flight} onClose={onClose} />;
  }

  if (park) {
    return <ParkFocus park={park} onClose={onClose} />;
  }

  return amenity ? (
    <AmenityFocus amenity={amenity} alsoHere={alsoHere} onSelectAmenity={onSelectAmenity} onClose={onClose} />
  ) : null;
}

/** Park focus loads its photo credits only when a park dialog actually opens. */
function ParkFocus({ park, onClose }: { park: ParkDetails; onClose: () => void }) {
  const { photos } = useParkPhotos();
  return (
    <FocusShell kind={PARK_KIND_TITLE[park.kind]} title={park.name} onClose={onClose}>
      <div className="space-y-2 p-4 text-xs">
        {park.kind === "park" ? <PlacePhotoGallery key={park.name} name={park.name} photos={photos?.get(park.name) ?? []} /> : null}
        <div>
          {park.kind === "park" && park.areaHa ? <KeyValue label="Size" value={`${park.areaHa.toLocaleString("en-SG")} ha`} /> : null}
          {park.kind === "pcn" ? <KeyValue label="Use" value="Walking, running, cycling" /> : null}
          {park.kind === "trail" && park.park ? <KeyValue label="Park" value={park.park} /> : null}
          {park.kind === "trail" ? <KeyValue label="Access" value={park.cycle ? "Walking and cycling" : "Walking only"} /> : null}
          {park.kind === "trail" && park.type ? <KeyValue label="Type" value={park.type} /> : null}
        </div>
      </div>
    </FocusShell>
  );
}

type AmenityDetails = {
  /** Dialog header, e.g. "Hawker Centre". */
  kind: string;
  rows?: ReactNode;
  website?: { href: string; label?: string; text?: string };
  /** Data source credit shown under the details. */
  source?: string;
};

const hours = (raw: string | null) =>
  raw ? <KeyValue label="Hours" value={formatOpeningHours(raw) ?? raw} /> : null;

/** What is specific to each amenity; AmenityFocus lays every one out the same way. */
function amenityDetails(amenity: SelectedAmenity): AmenityDetails {
  switch (amenity.type) {
    case "mall": {
      const mall = amenity.place;
      return {
        kind: "Shopping Mall",
        rows: (
          <>
            {mall.stores !== null ? <KeyValue label="Shops" value={mall.stores.toLocaleString("en-SG")} /> : null}
            {mall.fnb !== null ? <KeyValue label="Food & Drink" value={mall.fnb.toLocaleString("en-SG")} /> : null}
            {mall.nearestMrt ? <KeyValue label="Nearest MRT" value={mall.nearestMrt} /> : null}
            {hours(mall.openingHours)}
          </>
        ),
      };
    }
    case "hawker": {
      const hawker = amenity.place;
      const closure = describeHawkerClosure(hawker.closures);
      return {
        kind: "Hawker Centre",
        rows: (
          <>
            <KeyValue
              label="Status"
              value={hawker.status === "planned" ? (hawker.expectedYear ? `Under construction · expected ${hawker.expectedYear}` : "Under construction") : "In operation"}
            />
            {closure ? <KeyValue label="Closure" value={closure.text} /> : null}
            {hawker.stalls !== null ? <KeyValue label="Stalls" value={`${hawker.stalls.toLocaleString("en-SG")} cooked food`} /> : null}
          </>
        ),
      };
    }
    case "gym": {
      const gym = amenity.place;
      return {
        kind: "Gym",
        rows: (
          <>
            <KeyValue label="Type" value={GYM_CATEGORY_LABEL[gym.category]} />
            {gym.brand !== "Independent" ? <KeyValue label="Brand" value={gym.brand} /> : null}
            {hours(gym.openingHours)}
          </>
        ),
        website: gym.website ? { href: gym.website } : undefined,
        source: GYM_SOURCE_HINT[gym.source],
      };
    }
    case "community-club": {
      const kind = COMMUNITY_CLUB_KIND_LABEL[amenity.place.kind];
      return { kind, rows: <KeyValue label="Type" value={kind} />, source: COMMUNITY_CLUB_SOURCE_HINT };
    }
    case "pharmacy":
      return { kind: "Pharmacy", source: PHARMACY_SOURCE_HINT };
    case "hotel": {
      const { rooms } = amenity.place;
      return {
        kind: "Hotel",
        rows: rooms !== null ? <KeyValue label="Licensed rooms" value={rooms.toLocaleString("en-SG")} /> : null,
        source: HOTEL_SOURCE_HINT,
      };
    }
    case "heritage": {
      const site = amenity.place;
      return {
        kind: HERITAGE_KIND_LABEL[site.kind],
        rows: site.description ? <KeyProse label="About" value={site.description} /> : null,
        website: site.website
          ? site.source === "nhb"
            ? { href: site.website, label: "Roots.sg", text: "More on Roots.sg" }
            : { href: site.website }
          : undefined,
        source: HERITAGE_SOURCE_HINT[site.source],
      };
    }
    case "healthcare": {
      const site = amenity.place;
      return {
        kind: HEALTHCARE_KIND_LABEL[site.kind],
        rows: (
          <>
            {site.programmes.length ? <KeyValue label="Schemes" value={site.programmes.join(" · ")} /> : null}
            {site.phone ? <KeyValue label="Telephone" value={site.phone} /> : null}
          </>
        ),
        source: HEALTHCARE_SOURCE_HINT[site.source],
      };
    }
    case "library": {
      const library = amenity.place;
      return {
        kind: "Public Library",
        rows: library.branch ? <KeyValue label="Branch" value={library.branch} /> : null,
        source: LIBRARY_SOURCE_HINT[library.source],
      };
    }
    case "supermarket": {
      const market = amenity.place;
      return {
        kind: "Supermarket",
        rows: (
          <>
            {market.brand !== "Other" ? <KeyValue label="Brand" value={market.brand} /> : null}
            {hours(market.openingHours)}
          </>
        ),
        website: market.website ? { href: market.website } : undefined,
        source: SUPERMARKET_SOURCE_HINT,
      };
    }
    case "school": {
      const school = amenity.place;
      return {
        kind: isHigherLearning(school.level) ? SCHOOL_LEVEL_LABEL[school.level] : `${SCHOOL_LEVEL_LABEL[school.level]} School`,
        rows: (
          <>
            {school.phone ? <KeyValue label="Telephone" value={school.phone} /> : null}
            {school.mrt ? <KeyValue label="MRT" value={school.mrt} /> : null}
            {school.bus ? <KeyValue label="Bus" value={school.bus} /> : null}
          </>
        ),
        website: school.website ? { href: school.website } : undefined,
        source: schoolSourceHint(school),
      };
    }
  }
}

/** Rows listed before "Show all" when many places share one spot. */
const ALSO_HERE_PREVIEW = 5;

/**
 * The other markers ringed around this one on the map. Each row switches
 * the focus to that place, so the dialog still details one place at a time.
 */
function AlsoHere({
  places,
  onSelect,
}: {
  places: ReadonlyArray<SelectedAmenity>;
  onSelect?: (target: { type: AmenityType; id: string }) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  if (places.length === 0 || !onSelect) return null;
  const shown = expanded ? places : places.slice(0, ALSO_HERE_PREVIEW);
  return (
    <section aria-labelledby="focus-also-here" className="border-t border-line pt-3">
      <h3 id="focus-also-here" className="data-label mb-1">Also here ({places.length})</h3>
      <ul>
        {shown.map((other) => (
          <li key={`${other.type}:${other.place.id}`}>
            <button
              type="button"
              onClick={() => onSelect({ type: other.type, id: other.place.id })}
              className="flex w-full items-center gap-2 rounded px-1 py-1.5 text-left hover:bg-surface-hover"
            >
              <span
                aria-hidden
                className="h-2 w-2 shrink-0 rounded-full"
                style={{ backgroundColor: AMENITY_LAYER_BY_TYPE.get(other.type)?.color }}
              />
              <span className="data-label w-28 shrink-0 truncate">{amenityDetails(other).kind}</span>
              <span className="min-w-0 flex-1 truncate text-ink">{other.place.name}</span>
              <span aria-hidden className="text-muted">›</span>
            </button>
          </li>
        ))}
      </ul>
      {places.length > shown.length ? (
        <button type="button" onClick={() => setExpanded(true)} className="mt-1 text-info underline decoration-info/40 hover:decoration-info">
          Show all {places.length}
        </button>
      ) : null}
    </section>
  );
}

/**
 * Every amenity reads the same way: photos, its facts, the address (linked
 * to Google Maps), its website, then the data source, then any other places
 * at the same spot. Malls with a store directory put that beside the details
 * in a wide two-column layout.
 */
function AmenityFocus({
  amenity,
  alsoHere,
  onSelectAmenity,
  onClose,
}: {
  amenity: SelectedAmenity;
  alsoHere: ReadonlyArray<SelectedAmenity>;
  onSelectAmenity?: (target: { type: AmenityType; id: string }) => void;
  onClose: () => void;
}) {
  const { place } = amenity;
  const { kind, rows, website, source } = amenityDetails(amenity);
  const withDirectory = amenity.type === "mall" && hasStoreDirectory(place.id);
  const details = (
    <div className="space-y-2 p-4 text-xs">
      {"photos" in place ? <PlacePhotoGallery key={place.id} name={place.name} photos={place.photos} /> : null}
      <div>
        {rows}
        <MapLocationLink name={place.name} address={place.address} lat={place.lat} lng={place.lng} />
        {website ? (
          <ExternalLinkRow
            label={website.label ?? "Website"}
            href={website.href}
            text={website.text ?? displayUrl(website.href)}
            title={`Open ${website.text ?? displayUrl(website.href)} in a new tab`}
          />
        ) : null}
      </div>
      {source ? <p className="text-[11px] leading-relaxed text-muted">{source}</p> : null}
      <AlsoHere places={alsoHere} onSelect={onSelectAmenity} />
    </div>
  );
  return (
    <FocusShell kind={kind} title={place.name} wide={withDirectory} onClose={onClose}>
      {withDirectory ? (
        <div className="md:grid md:h-full md:min-h-0 md:grid-cols-[minmax(0,20rem)_minmax(0,1fr)]">
          <div className="border-b border-line md:min-h-0 md:overflow-y-auto md:border-b-0 md:border-r">{details}</div>
          <MallStoreDirectory key={place.id} mallId={place.id} mallName={place.name} />
        </div>
      ) : (
        details
      )}
    </FocusShell>
  );
}

function formatEndpointCode(endpoint: FlightRouteEndpoint | null): string {
  if (!endpoint) return "—";
  return endpoint.iata || endpoint.icao || endpoint.name || "—";
}

function formatEndpointPlace(endpoint: FlightRouteEndpoint | null): string {
  if (!endpoint) return "";
  return endpoint.city || endpoint.name || endpoint.country || "";
}

function FlightFocus({
  flight,
  onClose,
}: {
  flight: FlightState;
  onClose: () => void;
}) {
  const callsignKey =
    flight.callsign && /^[A-Za-z0-9-]{2,12}$/.test(flight.callsign.trim())
      ? `/api/flight-route?callsign=${encodeURIComponent(flight.callsign.trim())}`
      : null;
  const { data: route, isLoading: routeLoading } = useSWR<FlightRouteInfo | null>(
    callsignKey,
    apiFetch,
    {
      revalidateOnFocus: false,
      dedupingInterval: 60_000,
      // A flight-route lookup is advisory. Provider failures (502/504) and
      // rate limits (429) should not poll forever while the dialog is open.
      errorRetryCount: 2,
      errorRetryInterval: 5_000,
      onErrorRetry: (error, _key, _config, revalidate, { retryCount }) => {
        if (retryCount > 2) return;
        const rateLimited = /\b429\b|rate.?limit/i.test(error.message);
        window.setTimeout(
          () => revalidate({ retryCount }),
          rateLimited ? 30_000 : 5_000,
        );
      },
    },
  );

  const categoryLabel = describeAircraftCategory(flight.category);
  const aircraftParts = [
    flight.aircraftType,
    flight.aircraftDesc,
    categoryLabel,
  ].filter(Boolean);
  const squawkLabel = describeSquawk(flight.squawk);
  const airlineName = route?.airline || flight.operator || null;
  const title =
    route?.iataFlight && route.iataFlight !== flight.callsign
      ? `${flight.callsign} (${route.iataFlight})`
      : flight.callsign;
  const subtitle =
    airlineName && airlineName !== flight.originCountry
      ? airlineName
      : flight.originCountry;
  const directionTone =
    flight.direction === "inbound"
      ? "text-success"
      : flight.direction === "outbound"
        ? "text-danger"
        : "text-info";

  const hasOriginDest = Boolean(route?.origin || route?.destination);
  const fallbackRouteLabel =
    flight.departureAirport && flight.arrivalAirport
      ? `${flight.departureAirport} → ${flight.arrivalAirport}`
      : flight.departureAirport || flight.arrivalAirport || null;

  return (
    <FocusShell kind="Flight" title={title} subtitle={subtitle} onClose={onClose}>
      <div className="space-y-3 p-4 text-xs">
        {flight.emergency ? (
          <div className="border border-danger/50 bg-danger/10 px-2.5 py-1.5 text-[11px] font-medium uppercase tracking-[0.08em] text-danger">
            Emergency status: {flight.emergency}
          </div>
        ) : null}

        {hasOriginDest ? (
          <div className="flex items-center justify-between gap-2 border border-line bg-paper px-3 py-2">
            <div className="min-w-0">
              <div className="data-label">From</div>
              <div className="font-mono text-sm font-semibold text-ink">
                {formatEndpointCode(route?.origin ?? null)}
              </div>
              {formatEndpointPlace(route?.origin ?? null) ? (
                <div className="truncate text-[11px] text-muted">
                  {formatEndpointPlace(route?.origin ?? null)}
                </div>
              ) : null}
            </div>
            <div className="shrink-0 font-mono text-sm text-muted" aria-hidden="true">
              →
            </div>
            <div className="min-w-0 text-right">
              <div className="data-label">To</div>
              <div className="font-mono text-sm font-semibold text-ink">
                {formatEndpointCode(route?.destination ?? null)}
              </div>
              {formatEndpointPlace(route?.destination ?? null) ? (
                <div className="truncate text-[11px] text-muted">
                  {formatEndpointPlace(route?.destination ?? null)}
                </div>
              ) : null}
            </div>
          </div>
        ) : fallbackRouteLabel ? (
          <div className="border border-line bg-paper px-3 py-2">
            <div className="data-label">Route</div>
            <div className="mt-0.5 font-mono text-xs text-ink">{fallbackRouteLabel}</div>
          </div>
        ) : routeLoading ? (
          <div className="border border-line bg-paper px-3 py-2 text-[11px] text-muted">
            Looking up origin &amp; destination…
          </div>
        ) : null}

        <div className="grid grid-cols-2 gap-1.5">
          <div className="border border-line bg-paper px-2.5 py-1.5">
            <div className="data-label">Direction</div>
            <div className={`mt-0.5 font-mono text-xs font-medium ${directionTone}`}>
              {flight.direction.toUpperCase()}
            </div>
          </div>
          <div className="border border-line bg-paper px-2.5 py-1.5">
            <div className="data-label">Altitude</div>
            <div className="mt-0.5 font-mono text-xs font-medium text-ink">
              {formatFlightAltitude(flight.altitude)}
            </div>
          </div>
          <div className="border border-line bg-paper px-2.5 py-1.5">
            <div className="data-label">Ground speed</div>
            <div className="mt-0.5 font-mono text-xs font-medium text-ink">
              {formatFlightSpeed(flight.velocity, flight.mach)}
            </div>
          </div>
          <div className="border border-line bg-paper px-2.5 py-1.5">
            <div className="data-label">Track</div>
            <div className="mt-0.5 font-mono text-xs font-medium text-ink">
              {formatFlightTrack(flight.track)}
            </div>
          </div>
        </div>

        <div className="space-y-0.5">
          <KeyValue label="Vertical" value={formatVerticalRate(flight.verticalRate)} />
          {flight.selectedAltitude !== null && flight.selectedAltitude !== undefined ? (
            <KeyValue label="Target alt" value={formatFlightAltitude(flight.selectedAltitude)} />
          ) : null}
          <KeyValue
            label="Position"
            value={formatDistanceFromChangi(flight.latitude, flight.longitude)}
          />
          {aircraftParts.length > 0 ? (
            <KeyValue label="Aircraft" value={aircraftParts.join(" · ")} />
          ) : null}
          {flight.registration ? (
            <KeyValue label="Registration" value={flight.registration} />
          ) : null}
          <KeyValue label="ICAO24" value={flight.icao24} />
          {squawkLabel ? <KeyValue label="Squawk" value={squawkLabel} /> : null}
          {flight.lastContact !== null ? (
            <KeyValue
              label="Last signal"
              value={formatSgTime(new Date(flight.lastContact * 1000).toISOString())}
            />
          ) : null}
        </div>

        <ExternalLinkRow
          href={adsbGlobeUrl(flight.icao24)}
          label="Live radar"
          text="Track on adsb.lol"
        />
      </div>
    </FocusShell>
  );
}

function FocusShell({
  kind,
  title,
  subtitle,
  wide = false,
  onClose,
  children,
}: {
  kind: string;
  title: string;
  subtitle?: string;
  wide?: boolean;
  onClose: () => void;
  children: ReactNode;
}) {
  const panelRef = useRef<HTMLDivElement>(null);
  // The dashboard re-renders on every live poll; read the latest onClose
  // through a ref so focus and the Esc listener are set up once per open.
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  // Focuses the panel on open, traps Tab inside it and restores the trigger on close.
  useFocusTrap(panelRef, true);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      // Claim Escape so other document listeners (e.g. radius picking) back off.
      event.preventDefault();
      onCloseRef.current();
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, []);

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-scrim p-3 pt-[calc(env(safe-area-inset-top)+0.75rem)] backdrop-blur-[2px] sm:items-center sm:p-4"
      onClick={onClose}
      role="presentation"
    >
      <div
        ref={panelRef}
        tabIndex={-1}
        className={`flex max-h-[calc(100dvh-1.5rem)] w-full flex-col overflow-hidden rounded-xl border border-line-strong bg-surface shadow-2xl shadow-elevation outline-none ${
          wide ? "max-w-4xl md:h-[min(85vh,44rem)]" : "max-w-md sm:max-h-[min(85vh,44rem)]"
        }`}
        role="dialog"
        aria-modal="true"
        aria-labelledby="focus-dialog-title"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex items-start gap-3 border-b border-line px-4 py-3.5">
          <div className="min-w-0 flex-1">
            <div className="font-mono text-[10px] uppercase tracking-[0.12em] text-muted">Focus · {kind}</div>
            <h2 id="focus-dialog-title" className="truncate font-mono text-base font-medium text-ink">{title}</h2>
            {subtitle ? <div className="data-label">{subtitle}</div> : null}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="shrink-0 rounded border border-line px-3 py-2 font-mono text-[10px] uppercase tracking-[0.1em] text-muted hover:border-line-strong hover:text-ink sm:px-2 sm:py-1"
            aria-label={`Close ${title}`}
          >
            <span className="sm:hidden">Close</span>
            <span className="hidden sm:inline">Esc</span>
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto md:overflow-hidden">
          {/* Narrow layouts scroll here; the wide mall layout scrolls per column. */}
          <div className={wide ? "md:h-full" : "md:h-full md:overflow-y-auto"}>{children}</div>
        </div>
      </div>
    </div>
  );
}
