import type {
  BusArrival as BusArrivalContract,
  BusRouteDirection as BusRouteDirectionContract,
  BusRouteResponse as BusRouteResponseContract,
  BusRouteStop as BusRouteStopContract,
  BusStop as BusStopContract,
  RawTrafficImage,
} from "./schemas";

export type BusStop = BusStopContract;
export type BusArrival = BusArrivalContract;
export type BusRouteStop = BusRouteStopContract;
export type BusRouteDirection = BusRouteDirectionContract;
export type BusRouteResponse = BusRouteResponseContract;

export type AirRegionKey = "north" | "south" | "east" | "west" | "central";

export type RegionalAirReadings = Record<AirRegionKey, number | null>;

/** NEA PSI health descriptor. */
export type PsiStatus =
  | "Good"
  | "Moderate"
  | "Unhealthy"
  | "Very Unhealthy"
  | "Hazardous"
  | "Unknown";

/** NEA 1-hr PM2.5 concentration band (I–IV). */
export type Pm25Band = "Normal" | "Elevated" | "High" | "Very High" | "Unknown";

export type AirQualityTone = "success" | "warning" | "danger" | "muted";

/** Per-region values and colour tones drawn by the map's air-quality overlay. */
export type AirQualityOverlay = Record<
  AirRegionKey,
  { value: number | null; tone: AirQualityTone }
>;

export type RainMapWindow = "now" | "2h";

export type RainMapTone = "info" | "warning" | "danger";

export interface RainMapAreaPoint {
  name: string;
  lat: number;
  lng: number;
  tone: RainMapTone;
  /** Concise status label, e.g. "Raining", "Heavy rain", "Lightning", "Thundery Showers". */
  label: string;
  /** True when lightning strikes or thundery showers apply to this area. */
  lightning: boolean;
}

/** Active rain/storm areas drawn by the main map's weather overlay. */
export interface RainOverlay {
  window: RainMapWindow;
  areas: RainMapAreaPoint[];
}

export interface WeatherData {
  temperature: number | null;
  humidity: number | null;
  /** NEA 24-hr PSI for the worst region. */
  psi: number | null;
  psiStatus: PsiStatus;
  psiRegions: RegionalAirReadings;
  /** NEA 1-hr PM2.5 (µg/m³) for the worst region. */
  pm25OneHour: number | null;
  pm25OneHourBand: Pm25Band;
  pm25OneHourRegions: RegionalAirReadings;
  uv: number | null;
  uvStatus: "Low" | "Moderate" | "High" | "Very High" | "Extreme" | "Unknown";
  fourDay: Array<{
    day: string;
    text: string;
    tempLow: number;
    tempHigh: number;
  }>;
  forecast: string;
  rainOutlook: RainOutlook;
  lastUpdated: string;
  /**
   * Feeds that failed in this snapshot. Omitted when every feed succeeded, so
   * existing consumers keep the complete shape.
   */
  missingFeeds?: WeatherFeed[];
}

export type WeatherFeed =
  | "forecast"
  | "psi"
  | "temperature"
  | "humidity"
  | "uv"
  | "pm25"
  | "fourDay"
  | "twentyFourHour";

/** A place NEA expects rain, in NEA's own words ("Thundery Showers"). */
export interface RainForecast {
  place: string;
  forecast: string;
}

/**
 * NEA's chance of rain, as worded forecasts: NEA publishes no percentages.
 * `nextTwoHours` is the 47-area forecast; `periods` the 24-hour forecast by
 * region (north, south, east, west, central).
 */
export interface RainOutlook {
  nextTwoHours: {
    validFrom: string | null;
    validTo: string | null;
    areaCount: number;
    /** Only the areas expecting rain. */
    rain: RainForecast[];
  } | null;
  periods: Array<{
    label: string;
    start: string;
    end: string;
    regionCount: number;
    /** Only the regions expecting rain. */
    rain: RainForecast[];
  }>;
}

export interface WeatherHistoryPoint {
  timestamp: string;
  temperature: number | null;
  humidity: number | null;
  psi: number | null;
}

export interface NewsItem {
  title: string;
  source: string;
  url: string;
  publishedAt: string;
}

export type TrafficCamera = RawTrafficImage & { readonly location: string };

export interface TrafficIncident {
  id: string;
  type: string;
  lat: number;
  lng: number;
  message: string;
}

/** One expressway road link from LTA TrafficSpeedBands (band 1 = 0–9 km/h … 8 = 70+ km/h). */
export interface TrafficSpeedBand {
  id: string;
  roadName: string;
  roadCategory: string;
  speedBand: number;
  minSpeedKmh: number;
  maxSpeedKmh: number;
  startLat: number;
  startLng: number;
  endLat: number;
  endLng: number;
}

/** One expressway segment from LTA EstTravelTimes. */
export interface ExpresswayTravelTimeSegment {
  expressway: string;
  /** 1 = East→West or South→North; 2 = West→East or North→South. */
  direction: 1 | 2;
  farEndPoint: string;
  startPoint: string;
  endPoint: string;
  estTimeMin: number;
}

/**
 * One LTA carpark with its live free lots per vehicle class, merged from the
 * per-lot-type DataMall rows. A class the carpark doesn't serve is `null`.
 */
export interface CarparkAvailability {
  id: string;
  name: string;
  area: string;
  agency: string;
  lat: number;
  lng: number;
  carLots: number | null;
  motorcycleLots: number | null;
  heavyLots: number | null;
}

/**
 * One EV charging location, with live connector counts summed across all of
 * its charging points. Connectors that are neither available nor occupied
 * (status unknown or offline) count towards `total` only.
 */
export interface EvChargingLocation {
  id: string;
  name: string;
  address: string;
  lat: number;
  lng: number;
  available: number;
  occupied: number;
  total: number;
  maxPowerKw: number | null;
  hasDc: boolean;
  operators: string[];
  plugTypes: string[];
}

/**
 * Normalized LTA alert with display line names where known. Times are
 * LTA-supplied strings in Singapore local time.
 */
export interface TrainServiceAlert {
  status: "normal" | "disrupted";
  message: string;
  affectedLines: string[];
  affectedStations: string[];
  startTime: string | null;
  endTime: string | null;
}

export type CrowdLevel = "low" | "moderate" | "high";

/** One station code's platform crowd level, as LTA reports it per line. */
export interface StationLineCrowd {
  code: string;
  line: string;
  level: CrowdLevel;
}

/**
 * LTA platform crowd density for one station, merged across its line codes;
 * `level` is the busiest of them. Codes LTA has no reading for are omitted.
 */
export interface StationCrowd {
  station: string;
  level: CrowdLevel;
  lines: StationLineCrowd[];
}

export interface TrainCrowds {
  /** Start of LTA's 10-minute reading window, ISO with offset. */
  updatedAt: string | null;
  stations: StationCrowd[];
  /** Line display names whose feed failed this round. */
  missingLines: string[];
}

/** Lightning near Singapore over the last 30 minutes (NEA via data.gov.sg). */
export interface LightningStats {
  strikes: number;
  /** Cloud-to-ground strikes, the dangerous kind. */
  groundStrikes: number;
  /** Nearest NEA forecast areas, most strikes first. */
  areas: string[];
  lastStrikeAt: string | null;
}

/** Rain gauge totals over the last 15 minutes. */
export interface RainStats {
  observedAt: string;
  stationCount: number;
  rainingStations: number;
  /** Highest gauge total over the window, in mm. */
  maxMm: number;
  /** Highest 15-minute gauge total in the last 30 minutes, in mm. */
  peakMm: number;
  /** Nearest NEA forecast areas with any rain, wettest first. */
  rainingAreas: string[];
  /**
   * Areas whose wettest 15 minutes in the last 30 reached the heavy-rain
   * threshold, wettest first. The 30 minutes keep a storm one alert.
   */
  heavyAreas: string[];
}

/** Each is null when its feed failed or stalled this round. */
export interface WeatherAlerts {
  lightning: LightningStats | null;
  rain: RainStats | null;
}

export type FlightDirection = "inbound" | "outbound" | "transit";

export interface FlightState {
  id: string;
  icao24: string;
  callsign: string;
  originCountry: string;
  latitude: number;
  longitude: number;
  altitude: number | null;
  velocity: number | null;
  track: number | null;
  verticalRate: number | null;
  onGround: boolean;
  direction: FlightDirection;
  lastContact: number | null;
  registration?: string | null;
  aircraftType?: string | null;
  aircraftDesc?: string | null;
  operator?: string | null;
  category?: string | null;
  squawk?: string | null;
  emergency?: string | null;
  mach?: number | null;
  /** Autopilot-selected target altitude in metres. */
  selectedAltitude?: number | null;
  departureAirport?: string | null;
  arrivalAirport?: string | null;
}

export interface FlightRouteEndpoint {
  iata: string | null;
  icao: string | null;
  name: string | null;
  city: string | null;
  country: string | null;
}

export interface FlightRouteInfo {
  callsign: string;
  iataFlight: string | null;
  airline: string | null;
  origin: FlightRouteEndpoint | null;
  destination: FlightRouteEndpoint | null;
}

export interface MRTGeoJson {
  type: "FeatureCollection";
  features: Array<{
    type: "Feature";
    properties: {
      name: string;
      color: string;
      status?: "operational" | "future";
      /** LRT lines are drawn thinner than MRT. */
      mode?: "mrt" | "lrt";
    };
    geometry: {
      type: "LineString";
      coordinates: number[][];
    };
  }>;
}

export type ParkFeatureKind = "park" | "pcn" | "trail";
export interface ParksGeoJson {
  type: "FeatureCollection";
  features: Array<{
    type: "Feature";
    geometry: {
      type: "Polygon" | "MultiPolygon" | "LineString" | "MultiLineString";
      coordinates: unknown;
    };
    properties: {
      kind: ParkFeatureKind;
      name: string;
      park?: string;
      type?: string;
      cycle?: boolean;
      /** Park areas only, derived at load from the polygon. */
      areaHa?: number;
    };
  }>;
}

/**
 * NEA hawker centre from the static amenities bundle. `planned` centres are
 * under construction; `expectedYear` is NEA's estimated completion year.
 * `closures` are the NEA cleaning/other-works periods from
 * public/hawker-closures.json, joined by hawker id (empty when the centre
 * has no closure row, e.g. new/planned centres).
 */
export type HawkerClosureKind = "cleaning" | "other-works";

export interface HawkerClosure {
  kind: HawkerClosureKind;
  /** ISO calendar dates (YYYY-MM-DD), inclusive on both ends. */
  start: string;
  end: string;
  remarks: string | null;
}

export interface HawkerCentre {
  id: string;
  name: string;
  address: string | null;
  lat: number;
  lng: number;
  stalls: number | null;
  status: "open" | "planned";
  expectedYear: number | null;
  photos: PlacePhoto[];
  closures: HawkerClosure[];
}

/**
 * A place photo with the credit it requires: a freely licensed Wikimedia
 * Commons file (`license` set), or NEA's own hawker centre photo.
 */
export interface PlacePhoto {
  thumb: string;
  page: string | null;
  author: string;
  license: string | null;
  source: "commons" | "nea";
  /** Year the photo was taken (Commons DateTimeOriginal), when known. */
  year?: number | null;
}

/**
 * Licensed hotel from the static hotel bundle (Hotels Licensing Board via
 * data.gov.sg). The dataset carries no street address, so `address` is the
 * bare postcode; `rooms` is the licensed room count when known.
 */
export interface Hotel {
  id: string;
  name: string;
  address: string | null;
  rooms: number | null;
  lat: number;
  lng: number;
  /** Wikimedia Commons photos (credited per file), when the hotel has an item. */
  photos: PlacePhoto[];
}

/**
 * Shopping mall from the static amenities bundle (OpenStreetMap location).
 * `stores`, `fnb`, and `nearestMrt` come from the curated mall dataset and
 * are `null` for malls it doesn't cover.
 */
export interface Mall {
  id: string;
  name: string;
  address: string | null;
  lat: number;
  lng: number;
  openingHours: string | null;
  stores: number | null;
  fnb: number | null;
  nearestMrt: string | null;
  photos: PlacePhoto[];
}

/**
 * Fitness facility from the static gym bundle (All The Places, OpenStreetMap,
 * SportSG via data.gov.sg, or a small curated ActiveSG list). `category` is
 * a display hint derived from the source activity tags; `public` gyms are
 * ActiveSG / SportSG facilities.
 * `brand` is normalised at build time to the operator, or "Independent"
 * for chains without a known operator.
 */
export const GYM_CATEGORIES = [
  "gym",
  "yoga",
  "pilates",
  "martial-arts",
  "crossfit",
  "climbing",
  "public",
] as const;
export type GymCategory = (typeof GYM_CATEGORIES)[number];

export const GYM_BRANDS = [
  "ActiveSG",
  "Anytime Fitness",
  "Snap Fitness",
  "F45 Training",
  "Virgin Active",
  "CrossFit",
  "Fitness First",
  "True Fitness",
  "Pure Fitness",
  "UFIT",
  "GymmBoxx",
  "24/7 Fitness",
  "Gold's Gym",
  "EnergyOne",
  "GoFit",
  "Homeground",
  "Spartans",
  "Independent",
] as const;
export type GymBrand = (typeof GYM_BRANDS)[number];

export const GYM_SOURCES = ["alltheplaces", "osm", "sportsg", "curated"] as const;
export type GymSource = (typeof GYM_SOURCES)[number];

export interface Gym {
  id: string;
  name: string;
  brand: GymBrand;
  category: GymCategory;
  address: string | null;
  lat: number;
  lng: number;
  openingHours: string | null;
  website: string | null;
  /** Extra strings map search matches (e.g. "OTH" for Tampines ActiveSG Gym). */
  aliases?: string[];
  source: GymSource;
}

/**
 * People's Association outlet from the static community-club bundle
 * (data.gov.sg). `passionwave` outlets are PA's sea-sports facilities.
 */
export type CommunityClubKind = "community-club" | "passionwave";

export interface CommunityClub {
  id: string;
  name: string;
  kind: CommunityClubKind;
  address: string | null;
  lat: number;
  lng: number;
  /** Wikimedia Commons photos (credited per file), when the club has an item. */
  photos: PlacePhoto[];
}

/**
 * Heritage place from the static heritage bundle: NHB historic sites and
 * national monuments (data.gov.sg), plus OpenStreetMap museums. `website`
 * is the Roots.sg article for NHB records (only when it resolves) or the
 * OSM `website` tag for museums; `description` is the NHB blurb.
 */
export const HERITAGE_KINDS = ["historic-site", "monument", "museum"] as const;
export type HeritageKind = (typeof HERITAGE_KINDS)[number];

export type HeritageSource = "nhb" | "osm";

export interface HeritageSite {
  id: string;
  name: string;
  kind: HeritageKind;
  address: string | null;
  description: string | null;
  website: string | null;
  lat: number;
  lng: number;
  /** Wikimedia Commons photos (credited per file), when the site has an item. */
  photos: PlacePhoto[];
  source: HeritageSource;
}

/**
 * Healthcare point from the static healthcare bundle: MOH CHAS GP clinics
 * (data.gov.sg, content vintage September 2021) plus OpenStreetMap
 * hospitals and dental clinics. `programmes` is the CHAS/CDMP/ISP
 * participation recorded for CHAS clinics (empty for OSM records).
 */
export const HEALTHCARE_KINDS = ["gp", "hospital", "dental"] as const;
export type HealthcareKind = (typeof HEALTHCARE_KINDS)[number];

export type HealthcareSource = "chas" | "osm";

export interface HealthcareSite {
  id: string;
  name: string;
  kind: HealthcareKind;
  address: string | null;
  phone: string | null;
  programmes: string[];
  lat: number;
  lng: number;
  /** Wikimedia Commons photos (hospitals only), credited per file. */
  photos: PlacePhoto[];
  source: HealthcareSource;
}

/**
 * Public library branch from the static library bundle: NLB's 2019 register
 * (data.gov.sg, content as of 2019) plus OpenStreetMap branches that
 * postdate it (Punggol Regional Library). `branch` is the NLB branch code
 * (SRPL, OCPL, ...), null for OSM-added branches.
 */
export interface PublicLibrary {
  id: string;
  name: string;
  branch: string | null;
  address: string | null;
  lat: number;
  lng: number;
  /** Wikimedia Commons photos (credited per file), when the branch has an item. */
  photos: PlacePhoto[];
  source: "nlb" | "osm";
}

/**
 * Supermarket from the static supermarket bundle (OpenStreetMap
 * `shop=supermarket`), with `brand` normalised to the operator at build
 * time ("Other" for chains without a known operator).
 */
export const SUPERMARKET_BRANDS = [
  "NTUC FairPrice",
  "Cold Storage",
  "Sheng Siong",
  "Giant",
  "Prime",
  "Don Don Donki",
  "Ang Mo",
  "U Stars",
  "Hao Mart",
  "Scarlett",
  "Other",
] as const;
export type SupermarketBrand = (typeof SUPERMARKET_BRANDS)[number];

export interface Supermarket {
  id: string;
  name: string;
  brand: SupermarketBrand;
  address: string | null;
  lat: number;
  lng: number;
  openingHours: string | null;
  website: string | null;
}

/**
 * School from the static schools bundle: MOE schools (data.gov.sg), plus
 * the autonomous universities and polytechnics from a curated list.
 * `level` is the MOE `mainlevel_code` mapping, or "university" /
 * "polytechnic", and drives the level sub-filter; `coordsSource` records
 * how coordinates were found (OneMap search, OpenStreetMap name join).
 * Staff names are never stored.
 */
export const SCHOOL_LEVELS = ["primary", "secondary", "jc", "mixed", "polytechnic", "university"] as const;
export type SchoolLevel = (typeof SCHOOL_LEVELS)[number];

export interface School {
  id: string;
  name: string;
  level: SchoolLevel;
  address: string | null;
  postalCode: string | null;
  phone: string | null;
  website: string | null;
  /** Nearest MRT station name, as listed by MOE. */
  mrt: string | null;
  /** Bus services serving the school, as listed by MOE. */
  bus: string | null;
  lat: number;
  lng: number;
  coordsSource: "onemap" | "osm";
}

/**
 * Retail pharmacy from the static pharmacy bundle (HSA via data.gov.sg).
 */
export interface Pharmacy {
  id: string;
  name: string;
  address: string | null;
  lat: number;
  lng: number;
}

/**
 * One shop in a mall's directory (public/mall-stores/<mallId>.json). `level`
 * is a normalized key ("B2", "L1", "B2M") or a named area ("Tower 3").
 */
export interface MallStore {
  name: string;
  unit: string | null;
  level: string | null;
  category: string | null;
  fnb: boolean;
  halal: boolean;
  website: string | null;
}

/** public/mall-stores/index.json: which map malls have a store directory. */
export interface MallStoreIndex {
  fetchedAt: string;
  malls: Record<string, { stores: number; listName: string }>;
}

export interface AmenitiesBundle {
  hawkers: HawkerCentre[];
  malls: Mall[];
}

/**
 * Every static point amenity and its record shape. The key is the amenity's
 * search-result and selection type; lib/amenity-layers.ts must describe each.
 */
export type AmenityPlaces = {
  mall: Mall;
  hawker: HawkerCentre;
  gym: Gym;
  "community-club": CommunityClub;
  pharmacy: Pharmacy;
  hotel: Hotel;
  heritage: HeritageSite;
  healthcare: HealthcareSite;
  library: PublicLibrary;
  supermarket: Supermarket;
  school: School;
};
export type AmenityType = keyof AmenityPlaces;

export type SearchResultType = "bus-stop" | "mrt" | "park" | AmenityType;

export interface MapSearchResult {
  id: string;
  type: SearchResultType;
  name: string;
  lat: number;
  lng: number;
  zoom: number;
  keywords: string[];
  /** Secondary line under the name, e.g. an address. */
  detail?: string;
  /** Coloured pills in place of the detail line, e.g. the MRT lines a station serves. */
  badges?: { label: string; color: string }[];
}

export type HeatStressLevel = "low" | "moderate" | "high";

/** One NEA Wet-Bulb Globe Temperature (WBGT) monitoring station reading. */
export interface HeatStressStation {
  id: string;
  name: string;
  lat: number;
  lng: number;
  /** Wet-Bulb Globe Temperature in °C. */
  wbgt: number;
  level: HeatStressLevel;
  observedAt: string | null;
}

/** One NEA wind sensor station pairing speed and direction. */
export interface WindStation {
  id: string;
  name: string;
  lat: number;
  lng: number;
  speedKnots: number;
  speedKmh: number;
  /** Meteorological wind direction (degrees clockwise from north, blowing FROM). */
  directionDeg: number;
  compass: string;
  observedAt: string | null;
}

/** Live available taxi positions from data.gov.sg / LTA DataMall. */
export interface TaxiAvailability {
  timestamp: string | null;
  count: number;
  /** GeoJSON `[lng, lat]` pairs for each available taxi. */
  coordinates: Array<[number, number]>;
}
