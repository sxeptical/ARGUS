/**
 * LTA DataMall clients: bus stops, bus arrivals, traffic cameras, train
 * service alerts, platform crowd density, carpark availability, and EV
 * charging points.
 */
import { createHash } from "node:crypto";
import type { z } from "zod";
import { cache } from "@/lib/cache";
import { ExternalApiError } from "@/lib/errors";
import {
  LtaBusArrivalsResponseSchema,
  LtaBusStopsResponseSchema,
  LtaCarparkAvailabilityResponseSchema,
  LtaEstTravelTimesResponseSchema,
  LtaEvBatchFileSchema,
  LtaEvcBatchResponseSchema,
  LtaPlatformCrowdResponseSchema,
  LtaTrafficImagesResponseSchema,
  LtaTrafficIncidentsResponseSchema,
  LtaTrafficSpeedBandsResponseSchema,
  LtaTrainServiceAlertsResponseSchema,
} from "@/types/schemas";
import type {
  LtaPlatformCrowdResponse,
  LtaTrainServiceAlert,
  RawCarparkAvailability,
  RawEstTravelTime,
  RawEvLocation,
  LtaTrainServiceAlertsResponse,
  RawTrafficImage,
  RawTrafficIncident,
  RawTrafficSpeedBand,
} from "@/types/schemas";
import type {
  BusArrival,
  BusStop,
  CarparkAvailability,
  EvChargingLocation,
  ExpresswayTravelTimeSegment,
  TrafficCamera,
  TrafficIncident,
  TrafficSpeedBand,
  TrainCrowds,
  TrainServiceAlert,
} from "@/types";
import { DEFAULT_TIMEOUT_MS, httpGetJson, withTimeout } from "./http";
import { cameraLocationLabel } from "@/lib/cameras";
import { LTA_LINE_CODE_TO_DISPLAY_NAME } from "@/lib/mrt-network";
import { isExpresswaySpeedBand } from "@/lib/traffic";
import {
  mergeStationCrowds,
  parseCrowdLevel,
  PCD_TRAIN_LINES,
  type PlatformCrowdRow,
} from "@/lib/train-crowds";

const LTA_BASE_URL = "https://datamall2.mytransport.sg/ltaodataservice";
const BUS_STOPS_TIMEOUT_MS = 35_000;
const BUS_STOPS_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
/** Camera images must come from one of the known LTA hosts. */
const SAFE_CAMERA_IMAGE_URL_RE =
  /^https:\/\/(?:images\.data\.gov\.sg|datamall2\.mytransport\.sg|dm-traffic-camera-itsc\.s3\.ap-southeast-1\.amazonaws\.com)\//i;
/** The EV batch link must point at LTA's dataset bucket before we follow it. */
const SAFE_EV_BATCH_URL_RE =
  /^https:\/\/dmprod-datasets\.s3\.ap-southeast-1\.amazonaws\.com\//i;

const getLtaApiKey = (): string => {
  const apiKey = process.env.LTA_API_KEY?.trim();
  if (!apiKey || apiKey.toLowerCase().includes("your_lta_datamall_key")) {
    throw new ExternalApiError({
      service: "lta",
      message: "Missing or placeholder LTA_API_KEY",
      status: 401,
    });
  }
  return apiKey;
};

/** Authenticated GET against the LTA OData base URL, schema-validated. */
const ltaGet = async <A>(
  endpoint: string,
  schema: z.ZodType<A>,
  timeoutMs: number = DEFAULT_TIMEOUT_MS,
  signal?: AbortSignal,
): Promise<A> =>
  httpGetJson(
    "lta",
    `${LTA_BASE_URL}${endpoint}`,
    { AccountKey: getLtaApiKey(), Accept: "application/json" },
    schema,
    timeoutMs,
    signal,
  );

/** A 404 from an LTA endpoint means "nothing here", not an outage. */
const nullOn404 = (error: unknown): null => {
  if (error instanceof ExternalApiError && error.status === 404) return null;
  throw error;
};

type LtaPage<T> = { readonly value: ReadonlyArray<T> } | null;

/**
 * Fail at the page cap rather than return a truncated dataset. When `signal`
 * aborts (the enclosing deadline fired), no further batches are requested.
 */
export const collectLtaPages = async <A>(
  fetchPage: (skip: number, signal?: AbortSignal) => Promise<LtaPage<A>>,
  options: {
    readonly pageSize: number;
    readonly maxPages: number;
    readonly service: string;
    readonly concurrency?: number;
    readonly signal?: AbortSignal;
  },
): Promise<A[]> => {
  const { pageSize, maxPages, service, signal } = options;
  const concurrency = Math.max(1, options.concurrency ?? 1);
  const allRows: A[] = [];
  let pagesProcessed = 0;
  let reachedEnd = false;

  while (pagesProcessed < maxPages && !reachedEnd) {
    signal?.throwIfAborted();
    const batchSize = Math.min(concurrency, maxPages - pagesProcessed);
    const batch = await Promise.all(
      Array.from({ length: batchSize }, (_, i) =>
        fetchPage((pagesProcessed + i) * pageSize, signal),
      ),
    );
    signal?.throwIfAborted();

    for (const page of batch) {
      pagesProcessed += 1;
      if (!page || !Array.isArray(page.value)) {
        reachedEnd = true;
        break;
      }
      allRows.push(...page.value);
      if (page.value.length < pageSize) {
        reachedEnd = true;
        break;
      }
    }
  }

  if (!reachedEnd) {
    throw new ExternalApiError({
      service,
      status: 502,
      message: `${service} pagination hit the ${maxPages}-page safety cap without an end marker; refusing to use a truncated dataset`,
    });
  }

  return allRows;
};

export const collectLtaEndpoint = <A>(
  endpoint: string,
  schema: z.ZodType<{ value: A[] }>,
  options: {
    readonly pageSize: number;
    readonly maxPages: number;
    readonly concurrency?: number;
    readonly signal?: AbortSignal;
  },
): Promise<A[]> =>
  collectLtaPages(
    (skip, signal) =>
      ltaGet(`${endpoint}?$skip=${skip}`, schema, undefined, signal).catch(
        (error) => {
          // A 404 on the first page is a real "endpoint missing" failure, not
          // an empty dataset: caching [] for 24h would hide the outage.
          if (skip === 0) throw error;
          return nullOn404(error);
        },
      ),
    { ...options, service: "lta" },
  );

export const getBusStops = (signal?: AbortSignal): Promise<BusStop[]> =>
  cache.get(
    "bus-stops",
    BUS_STOPS_CACHE_TTL_MS,
    () =>
      // Aggregate timeout across the whole multi-page walk.
      withTimeout("lta-bus-stops", BUS_STOPS_TIMEOUT_MS, (pageSignal) =>
        collectLtaEndpoint("/BusStops", LtaBusStopsResponseSchema, {
          pageSize: 500,
          maxPages: 20,
          concurrency: 4,
          signal: pageSignal,
        }),
      ),
    { signal, staleWhileRevalidateMs: 60_000 },
  );

// `stopId` is validated by the route handler (see `BUS_STOP_ID_RE` in
// `@/lib/route-utils`). The v3 endpoint returns `Services: []` for stops with
// no live arrivals: a valid, successful response, not an error.
export const getBusArrivals = (
  stopId: string,
  signal?: AbortSignal,
): Promise<BusArrival[]> =>
  cache.get(
    `bus-arrivals-${stopId}`,
    15_000,
    async () => {
      const response = await ltaGet(
        `/v3/BusArrival?BusStopCode=${encodeURIComponent(stopId)}`,
        LtaBusArrivalsResponseSchema,
      );
      return response.Services;
    },
    { signal, staleWhileRevalidateMs: 5_000 },
  );

export const getTrafficCameras = (
  signal?: AbortSignal,
): Promise<TrafficCamera[]> =>
  cache.get(
    "traffic-cameras",
    60 * 1000,
    async () => {
      const payload = await ltaGet(
        "/Traffic-Imagesv2",
        LtaTrafficImagesResponseSchema,
      ).catch(nullOn404);

      // The endpoint returns one of two shapes depending on the upstream
      // wrapper version; both are schema-validated, normalize here.
      const flat: RawTrafficImage[] = (payload?.value ?? []).flatMap((entry) =>
        "Cameras" in entry ? entry.Cameras : [entry],
      );

      return flat
        .filter(
          (camera) =>
            Number.isFinite(camera.Latitude) &&
            Number.isFinite(camera.Longitude) &&
            SAFE_CAMERA_IMAGE_URL_RE.test(camera.ImageLink),
        )
        .map((camera) => ({
          ...camera,
          location: cameraLocationLabel(camera.CameraID),
        }));
    },
    { signal, staleWhileRevalidateMs: 15_000 },
  );

export const getTrafficIncidents = (
  signal?: AbortSignal,
): Promise<TrafficIncident[]> =>
  cache.get(
    "incidents",
    60_000,
    async () => {
      const payload = await ltaGet(
        "/TrafficIncidents",
        LtaTrafficIncidentsResponseSchema,
      );
      return normalizeTrafficIncidents(payload.value);
    },
    { signal, staleWhileRevalidateMs: 15_000 },
  );

/**
 * LTA incidents carry no stable public ID, only type, coordinates, and free
 * text. Derive the ID from type plus a ~11 m coordinate cell (4-decimal floor),
 * never the message: rewording keeps an incident's id, and membership or feed
 * order changes do not renumber unrelated incidents.
 *
 * The remaining ambiguity is unavoidable without a real incident id: two
 * same-type incidents inside the same ~11 m cell collide, so they get an
 * occurrence suffix; if upstream reorders or removes one of those exact
 * co-located rows their ids can swap. Jitter across a cell boundary can also
 * change an id. Every valid row is still returned with a unique id.
 */
const INCIDENT_COORD_DECIMALS = 4;

export const normalizeTrafficIncidents = (
  rows: ReadonlyArray<RawTrafficIncident>,
): TrafficIncident[] => {
  const occurrences = new Map<string, number>();
  return rows.flatMap((incident) => {
    if (
      !Number.isFinite(incident.Latitude) ||
      !Number.isFinite(incident.Longitude)
    ) {
      return [];
    }
    const type = incident.Type.trim().toUpperCase();
    const scale = 10 ** INCIDENT_COORD_DECIMALS;
    // Floating-point multiplication can land just below an exact 4-decimal
    // value (1.3013 * 10000 = 13012.999…), so nudge before flooring.
    const quantize = (value: number): number =>
      Math.floor(value * scale + 1e-6);
    const base = `${type}|${quantize(incident.Latitude)}|${quantize(incident.Longitude)}`;
    const occurrence = occurrences.get(base) ?? 0;
    occurrences.set(base, occurrence + 1);
    const id = createHash("sha256")
      .update(`${base}|${occurrence}`)
      .digest("hex")
      .slice(0, 16);
    return [
      {
        id,
        type: incident.Type,
        lat: incident.Latitude,
        lng: incident.Longitude,
        message: incident.Message,
      },
    ];
  });
};

const TRAIN_ALERTS_CACHE_TTL_MS = 60 * 1000;

/** Status 1 = normal service, 2 = disrupted (LTA DataMall). */
const DISRUPTED_STATUS = 2;

const normalizeAlertMessage = (alert: LtaTrainServiceAlert): string => {
  const contents = (alert.Message ?? [])
    .map((entry) => entry.Content?.trim() ?? "")
    .filter(Boolean);
  return contents.join(" ");
};

const normalizeLineCode = (code: string): string =>
  LTA_LINE_CODE_TO_DISPLAY_NAME[code] ?? code;

/** LTA documents `Stations` as "NE9,NE8"; arrays are accepted as well. */
const parseStationCodes = (
  stations: string | readonly string[] | null | undefined,
): string[] =>
  (typeof stations === "string" ? stations.split(",") : (stations ?? []))
    .map((code) => code.trim())
    .filter(Boolean);

export const normalizeTrainServiceAlerts = (
  payload: LtaTrainServiceAlertsResponse,
): TrainServiceAlert[] => {
  const rows: readonly LtaTrainServiceAlert[] = Array.isArray(payload.value)
    ? payload.value
    : [payload.value];

  return rows.map((row) => {
    const segments = row.AffectedSegments ?? [];
    const statusValue =
      typeof row.Status === "string" ? Number(row.Status) : row.Status;
    const lineNames = [
      ...new Set(
        segments
          .flatMap((segment) =>
            segment.Line?.trim() ? [segment.Line.trim()] : [],
          )
          .map(normalizeLineCode),
      ),
    ].sort((a, b) => a.localeCompare(b, "en-SG"));
    const stations = [
      ...new Set(
        segments.flatMap((segment) => parseStationCodes(segment.Stations)),
      ),
    ];

    return {
      status: statusValue === DISRUPTED_STATUS ? "disrupted" : "normal",
      message: normalizeAlertMessage(row),
      affectedLines: lineNames,
      affectedStations: stations,
      startTime: row.Start_time ?? null,
      endTime: row.End_time ?? null,
    };
  });
};

export const getTrainServiceAlerts = (
  signal?: AbortSignal,
): Promise<TrainServiceAlert[]> =>
  cache.get(
    "train-service-alerts",
    TRAIN_ALERTS_CACHE_TTL_MS,
    async () =>
      normalizeTrainServiceAlerts(
        await ltaGet("/TrainServiceAlerts", LtaTrainServiceAlertsResponseSchema),
      ),
    { signal, staleWhileRevalidateMs: 15_000 },
  );

// LTA publishes platform crowd density in 10-minute windows.
const TRAIN_CROWDS_CACHE_TTL_MS = 10 * 60 * 1000;
const TRAIN_CROWDS_PARTIAL_TTL_MS = 2 * 60 * 1000;
const TRAIN_CROWDS_STALE_FALLBACK_MS = 30 * 60 * 1000;
const TRAIN_CROWDS_BATCH_SIZE = 3;
const TRAIN_CROWDS_BATCH_DELAY_MS = 100;

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    if (ms <= 0) {
      resolve();
      return;
    }
    setTimeout(resolve, ms);
  });

/** Merge per-line PCDRealTime payloads; a null payload is a failed line. */
export const normalizeTrainCrowds = (
  payloads: ReadonlyArray<{ readonly line: string; readonly payload: LtaPlatformCrowdResponse | null }>,
): TrainCrowds => {
  const rows: PlatformCrowdRow[] = [];
  let updatedAt: string | null = null;
  for (const { line, payload } of payloads) {
    for (const row of payload?.value ?? []) {
      const level = parseCrowdLevel(row.CrowdLevel);
      if (!level || !row.Station.trim()) continue;
      rows.push({ line, code: row.Station.trim().toUpperCase(), level });
      const start = row.StartTime?.trim();
      if (start && (!updatedAt || Date.parse(start) > Date.parse(updatedAt))) updatedAt = start;
    }
  }
  return {
    updatedAt,
    stations: mergeStationCrowds(rows),
    missingLines: payloads.filter((entry) => entry.payload === null).map((entry) => entry.line),
  };
};

export const getTrainCrowds = (signal?: AbortSignal): Promise<TrainCrowds> =>
  cache.get(
    "train-crowds",
    TRAIN_CROWDS_CACHE_TTL_MS,
    async () => {
      const lines = Object.entries(PCD_TRAIN_LINES);
      const payloads = new globalThis.Map<string, LtaPlatformCrowdResponse | null>();
      const pending: Array<[string, string]> = [];

      // Reuse lines that already succeeded within the 10-minute publish window
      // so a partial refresh only fetches the missing lines.
      for (const [code, displayName] of lines) {
        const cached = cache.peek<LtaPlatformCrowdResponse>(
          `train-crowds-line:${code}`,
          TRAIN_CROWDS_CACHE_TTL_MS,
        );
        if (cached) {
          payloads.set(code, cached);
        } else {
          pending.push([code, displayName]);
        }
      }

      let firstFailure: unknown = null;
      let rateLimited = false;

      // Pace requests in small batches instead of bursting all 11 lines at
      // once. The delay is producer-owned: a caller disconnect must not change
      // the shared producer's request pacing. Stop early if LTA's gateway
      // signals a rate-limit quota violation.
      for (let i = 0; i < pending.length && !rateLimited; i += TRAIN_CROWDS_BATCH_SIZE) {
        if (i > 0) await sleep(TRAIN_CROWDS_BATCH_DELAY_MS);
        const batch = pending.slice(i, i + TRAIN_CROWDS_BATCH_SIZE);
        const settled = await Promise.allSettled(
          batch.map(([code]) =>
            ltaGet(`/PCDRealTime?TrainLine=${code}`, LtaPlatformCrowdResponseSchema),
          ),
        );
        for (let j = 0; j < settled.length; j += 1) {
          const [code] = batch[j];
          const result = settled[j];
          if (result.status === "fulfilled") {
            payloads.set(code, result.value);
            cache.set(`train-crowds-line:${code}`, result.value);
          } else {
            payloads.set(code, null);
            if (firstFailure === null) firstFailure = result.reason;
            if (
              result.reason instanceof ExternalApiError &&
              result.reason.status === 429
            ) {
              rateLimited = true;
            }
          }
        }
      }

      const entries = lines.map(([code, line]) => ({
        line,
        payload: payloads.get(code) ?? null,
      }));
      const anySucceeded = entries.some((entry) => entry.payload !== null);
      if (!anySucceeded) {
        const lastGood = cache.peek<TrainCrowds>(
          "train-crowds:last-good",
          TRAIN_CROWDS_STALE_FALLBACK_MS,
        );
        if (lastGood && rateLimited) return lastGood;
        throw firstFailure;
      }

      const normalized = normalizeTrainCrowds(entries);
      cache.set("train-crowds:last-good", normalized);
      return normalized;
    },
    {
      signal,
      ttlForValue: (value) =>
        value.missingLines.length > 0 ? TRAIN_CROWDS_PARTIAL_TTL_MS : TRAIN_CROWDS_CACHE_TTL_MS,
    },
  );

// LTA refreshes carpark availability every minute.
const CARPARKS_CACHE_TTL_MS = 60 * 1000;
const CARPARKS_TIMEOUT_MS = 30_000;

/**
 * Merge the per-lot-type DataMall rows into one entry per carpark. Rows with
 * an unparseable `Location` are dropped; lot types other than car (C),
 * motorcycle (Y), and heavy vehicle (H) are ignored.
 */
export const normalizeCarparkAvailability = (
  rows: ReadonlyArray<RawCarparkAvailability>,
): CarparkAvailability[] => {
  const byId = new globalThis.Map<string, CarparkAvailability>();
  for (const row of rows) {
    const [lat, lng] = row.Location.trim().split(/\s+/).map(Number);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;
    const id = `${row.Agency}:${row.CarParkID}`;
    let carpark = byId.get(id);
    if (!carpark) {
      carpark = {
        id,
        name: row.Development.trim() || `Carpark ${row.CarParkID}`,
        area: row.Area.trim(),
        agency: row.Agency,
        lat,
        lng,
        carLots: null,
        motorcycleLots: null,
        heavyLots: null,
      };
      byId.set(id, carpark);
    }
    if (row.LotType === "C") carpark.carLots = row.AvailableLots;
    else if (row.LotType === "Y") carpark.motorcycleLots = row.AvailableLots;
    else if (row.LotType === "H") carpark.heavyLots = row.AvailableLots;
  }
  return [...byId.values()];
};

export const getCarparkAvailability = (
  signal?: AbortSignal,
): Promise<CarparkAvailability[]> =>
  cache.get(
    "carpark-availability",
    CARPARKS_CACHE_TTL_MS,
    () =>
      withTimeout("lta-carparks", CARPARKS_TIMEOUT_MS, async (pageSignal) =>
        normalizeCarparkAvailability(
          await collectLtaPages(
            (skip, batchSignal) =>
              ltaGet(
                `/CarParkAvailabilityv2?$skip=${skip}`,
                LtaCarparkAvailabilityResponseSchema,
                undefined,
                batchSignal,
              ),
            {
              pageSize: 500,
              maxPages: 12,
              service: "lta",
              concurrency: 3,
              signal: pageSignal,
            },
          ),
        ),
      ),
    { signal, staleWhileRevalidateMs: 15_000 },
  );

// LTA regenerates the EV batch snapshot every five minutes.
const EV_CHARGERS_CACHE_TTL_MS = 5 * 60 * 1000;
const EV_BATCH_FILE_TIMEOUT_MS = 30_000;

/** Connector status codes in the EV batch file. */
const EV_AVAILABLE = "1";
const EV_OCCUPIED = "0";

export const normalizeEvChargingLocations = (
  rows: ReadonlyArray<RawEvLocation>,
): EvChargingLocation[] =>
  rows.flatMap((row) => {
    const lat = row.latitude;
    const lng = row.longtitude ?? row.longitude;
    if (typeof lat !== "number" || typeof lng !== "number" || !Number.isFinite(lat) || !Number.isFinite(lng)) return [];
    let available = 0;
    let occupied = 0;
    let total = 0;
    let maxPowerKw: number | null = null;
    let hasDc = false;
    const operators = new Set<string>();
    const plugTypes = new Set<string>();
    for (const point of row.chargingPoints) {
      if (point.operator?.trim()) operators.add(point.operator.trim());
      for (const plug of point.plugTypes) {
        if (plug.plugType?.trim()) plugTypes.add(plug.plugType.trim());
        if (plug.current?.toUpperCase() === "DC") hasDc = true;
        const power = Number(plug.powerRating);
        if (plug.powerRating && Number.isFinite(power) && power > (maxPowerKw ?? 0)) maxPowerKw = power;
        for (const charger of plug.evIds) {
          total += 1;
          if (charger.status === EV_AVAILABLE) available += 1;
          else if (charger.status === EV_OCCUPIED) occupied += 1;
        }
      }
    }
    const id = createHash("sha256").update(`${row.name}|${row.address}|${lat}|${lng}`).digest("hex").slice(0, 16);
    return [{
      id,
      name: row.name.trim(),
      address: row.address.trim(),
      lat,
      lng,
      available,
      occupied,
      total,
      maxPowerKw,
      hasDc,
      operators: [...operators],
      plugTypes: [...plugTypes],
    }];
  });

export const getEvChargingLocations = (
  signal?: AbortSignal,
): Promise<EvChargingLocation[]> =>
  cache.get(
    "ev-charging-locations",
    EV_CHARGERS_CACHE_TTL_MS,
    async () => {
      const batch = await ltaGet("/EVCBatch", LtaEvcBatchResponseSchema);
      const link = batch.value[0]?.Link;
      if (!link || !SAFE_EV_BATCH_URL_RE.test(link)) {
        throw new ExternalApiError({
          service: "lta",
          status: 502,
          message: "EVCBatch did not return a trusted snapshot link",
        });
      }
      // The presigned link carries its own auth; never forward AccountKey.
      const file = await httpGetJson(
        "lta-ev-batch",
        link,
        { Accept: "application/json" },
        LtaEvBatchFileSchema,
        EV_BATCH_FILE_TIMEOUT_MS,
      );
      return normalizeEvChargingLocations(file.evLocationsData);
    },
    { signal, staleWhileRevalidateMs: 15_000 },
  );

// LTA refreshes TrafficSpeedBands and EstTravelTimes every five minutes.
// v4/TrafficSpeedBands spans ~288 pages (~144k links); 16-way concurrency
// walks the full set in ~4s, well inside the 20s route deadline.
const TRAFFIC_SPEEDS_CACHE_TTL_MS = 5 * 60 * 1000;
const TRAFFIC_SPEEDS_STALE_FALLBACK_MS = 20 * 60 * 1000;
const TRAFFIC_SPEEDS_TIMEOUT_MS = 18_000;
const TRAVEL_TIMES_CACHE_TTL_MS = 5 * 60 * 1000;
const TRAVEL_TIMES_TIMEOUT_MS = 18_000;

/**
 * Filter TrafficSpeedBands rows to valid expressway links. Keeps the map
 * payload compact and focused on expressway congestion.
 */
export const normalizeTrafficSpeedBands = (
  rows: ReadonlyArray<RawTrafficSpeedBand>,
): TrafficSpeedBand[] =>
  rows.flatMap((row) => {
    const roadName = row.RoadName.trim();
    const roadCategory = row.RoadCategory.trim();
    if (!roadName || !isExpresswaySpeedBand(roadCategory, roadName)) return [];
    if (
      !Number.isFinite(row.StartLat) ||
      !Number.isFinite(row.StartLon) ||
      !Number.isFinite(row.EndLat) ||
      !Number.isFinite(row.EndLon) ||
      !Number.isFinite(row.SpeedBand) ||
      !Number.isFinite(row.MinimumSpeed) ||
      !Number.isFinite(row.MaximumSpeed)
    ) {
      return [];
    }
    if (row.StartLat === row.EndLat && row.StartLon === row.EndLon) return [];
    return [
      {
        id: row.LinkID.trim(),
        roadName,
        roadCategory,
        speedBand: Math.max(1, Math.min(8, Math.round(row.SpeedBand))),
        minSpeedKmh: Math.max(0, Math.round(row.MinimumSpeed)),
        maxSpeedKmh: Math.max(0, Math.round(row.MaximumSpeed)),
        startLat: row.StartLat,
        startLng: row.StartLon,
        endLat: row.EndLat,
        endLng: row.EndLon,
      },
    ];
  });

const collectTrafficSpeedBandsFrom = (
  endpoint: "/v4/TrafficSpeedBands" | "/v3/TrafficSpeedBands",
  signal?: AbortSignal,
): Promise<RawTrafficSpeedBand[]> =>
  collectLtaPages(
    (skip, batchSignal) =>
      ltaGet(
        `${endpoint}?$skip=${skip}`,
        LtaTrafficSpeedBandsResponseSchema,
        undefined,
        batchSignal,
      ).catch((error) => {
        // On skip > 0 a 404 marks end-of-pagination; on skip === 0 propagate 404
        // so the caller can fall back from v4 to v3 if needed.
        if (skip > 0) return nullOn404(error);
        throw error;
      }),
    {
      pageSize: 500,
      maxPages: 400,
      service: "lta",
      concurrency: 16,
      signal,
    },
  );

export const getTrafficSpeedBands = (
  signal?: AbortSignal,
): Promise<TrafficSpeedBand[]> =>
  cache.get(
    "traffic-speed-bands",
    TRAFFIC_SPEEDS_CACHE_TTL_MS,
    async () => {
      try {
        const rows = await withTimeout(
          "lta-traffic-speeds",
          TRAFFIC_SPEEDS_TIMEOUT_MS,
          async (pageSignal) => {
            try {
              return await collectTrafficSpeedBandsFrom("/v4/TrafficSpeedBands", pageSignal);
            } catch (error) {
              if (error instanceof ExternalApiError && error.status === 404) {
                return await collectTrafficSpeedBandsFrom("/v3/TrafficSpeedBands", pageSignal);
              }
              throw error;
            }
          },
        );
        const normalized = normalizeTrafficSpeedBands(rows);
        cache.set("traffic-speed-bands:last-good", normalized);
        return normalized;
      } catch (error) {
        if (error instanceof ExternalApiError && error.status === 429) {
          const lastGood = cache.peek<TrafficSpeedBand[]>(
            "traffic-speed-bands:last-good",
            TRAFFIC_SPEEDS_STALE_FALLBACK_MS,
          );
          if (lastGood) return lastGood;
        }
        throw error;
      }
    },
    { signal, staleWhileRevalidateMs: 15_000 },
  );

export const normalizeTravelTimes = (
  rows: ReadonlyArray<RawEstTravelTime>,
): ExpresswayTravelTimeSegment[] =>
  rows.flatMap((row) => {
    const expressway = row.Name.trim().toUpperCase();
    const startPoint = row.StartPoint.trim();
    const endPoint = row.EndPoint.trim();
    const farEndPoint = (row.FarEndPoint ?? row.Gantry ?? endPoint).trim();
    if (
      !expressway ||
      !startPoint ||
      !endPoint ||
      !Number.isFinite(row.EstTime) ||
      row.EstTime < 0
    ) {
      return [];
    }
    const direction: 1 | 2 = row.Direction === 2 ? 2 : 1;
    return [
      {
        expressway,
        direction,
        farEndPoint,
        startPoint,
        endPoint,
        estTimeMin: Math.round(row.EstTime),
      },
    ];
  });

export const getTravelTimes = (
  signal?: AbortSignal,
): Promise<ExpresswayTravelTimeSegment[]> =>
  cache.get(
    "est-travel-times",
    TRAVEL_TIMES_CACHE_TTL_MS,
    () =>
      withTimeout("lta-travel-times", TRAVEL_TIMES_TIMEOUT_MS, async (pageSignal) =>
        normalizeTravelTimes(
          await collectLtaEndpoint(
            "/EstTravelTimes",
            LtaEstTravelTimesResponseSchema,
            {
              pageSize: 500,
              maxPages: 5,
              concurrency: 2,
              signal: pageSignal,
            },
          ),
        ),
      ),
    { signal, staleWhileRevalidateMs: 15_000 },
  );
