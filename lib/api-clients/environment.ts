/**
 * Zero-key data.gov.sg real-time clients for NEA Heat Stress (WBGT),
 * NEA Wind Vectors (speed + direction), and LTA/data.gov.sg Taxi Availability.
 */
import { cache } from "@/lib/cache";
import {
  normalizeHeatStress,
  normalizeTaxiAvailability,
  normalizeWindStations,
} from "@/lib/environment";
import {
  DataGovTaxiAvailabilityResponseSchema,
  DataGovWbgtResponseSchema,
  DataGovWindResponseSchema,
} from "@/types/schemas";
import type { HeatStressStation, TaxiAvailability, WindStation } from "@/types";
import { DEFAULT_TIMEOUT_MS, httpGetJson } from "./http";

const DATA_GOV_V1_BASE_URL = "https://api.data.gov.sg/v1";
const DATA_GOV_V2_BASE_URL = "https://api-open.data.gov.sg/v2/real-time/api";

const HEAT_STRESS_CACHE_TTL_MS = 5 * 60 * 1000;
const WIND_CACHE_TTL_MS = 2 * 60 * 1000;
const TAXIS_CACHE_TTL_MS = 60 * 1000;

export const getHeatStress = (signal?: AbortSignal): Promise<HeatStressStation[]> =>
  cache.get(
    "heat-stress-wbgt",
    HEAT_STRESS_CACHE_TTL_MS,
    async () => {
      const response = await httpGetJson(
        "data.gov.sg",
        `${DATA_GOV_V2_BASE_URL}/weather?api=wbgt`,
        { Accept: "application/json" },
        DataGovWbgtResponseSchema,
        DEFAULT_TIMEOUT_MS,
      );
      return normalizeHeatStress(response);
    },
    { signal, staleWhileRevalidateMs: 15_000 },
  );

export const getWindStations = (signal?: AbortSignal): Promise<WindStation[]> =>
  cache.get(
    "wind-stations",
    WIND_CACHE_TTL_MS,
    async () => {
      const [speed, direction] = await Promise.all([
        httpGetJson(
          "data.gov.sg",
          `${DATA_GOV_V2_BASE_URL}/wind-speed`,
          { Accept: "application/json" },
          DataGovWindResponseSchema,
          DEFAULT_TIMEOUT_MS,
        ),
        httpGetJson(
          "data.gov.sg",
          `${DATA_GOV_V2_BASE_URL}/wind-direction`,
          { Accept: "application/json" },
          DataGovWindResponseSchema,
          DEFAULT_TIMEOUT_MS,
        ),
      ]);
      return normalizeWindStations(speed, direction);
    },
    { signal, staleWhileRevalidateMs: 15_000 },
  );

export const getTaxiAvailability = (signal?: AbortSignal): Promise<TaxiAvailability> =>
  cache.get(
    "taxi-availability",
    TAXIS_CACHE_TTL_MS,
    async () => {
      const response = await httpGetJson(
        "data.gov.sg",
        `${DATA_GOV_V1_BASE_URL}/transport/taxi-availability`,
        { Accept: "application/json" },
        DataGovTaxiAvailabilityResponseSchema,
        DEFAULT_TIMEOUT_MS,
      );
      return normalizeTaxiAvailability(response);
    },
    { signal, staleWhileRevalidateMs: 15_000 },
  );
