"use client";

import { useMemo, useState } from "react";
import type { SourceStatus } from "@/app/hooks/use-dashboard-sources";
import { IntelPanel } from "@/app/components/dashboard/IntelPanel";
import {
  buildTravelTimeCorridors,
  corridorTone,
  extractCheckpointTravelTimes,
  formatJunctionName,
  type SpeedBandTone,
} from "@/lib/traffic";
import type { ExpresswayTravelTimeSegment } from "@/types";

type TravelTimesPanelProps = {
  feedStatus: SourceStatus;
  segments: ReadonlyArray<ExpresswayTravelTimeSegment>;
  speedLayerVisible: boolean;
  onToggleSpeedLayer: () => void;
  /** Active expressway filter ("ALL" or an acronym); also scopes the map's flow layer. */
  selectedExpressway: string;
  onSelectExpressway: (expressway: string) => void;
  onFocusLocation?: (target: { lat: number; lng: number; zoom: number }) => void;
};

const toneTextClass = (tone: SpeedBandTone) =>
  tone === "danger"
    ? "text-danger"
    : tone === "warning"
      ? "text-warning"
      : tone === "success"
        ? "text-success"
        : "text-muted";

const CHIP_CLASS =
  "inline-flex min-h-6 shrink-0 items-center border px-1.5 font-mono text-[10px] uppercase tracking-[0.06em] transition-colors duration-150";

export default function TravelTimesPanel({
  feedStatus,
  segments,
  speedLayerVisible,
  onToggleSpeedLayer,
  selectedExpressway,
  onSelectExpressway,
  onFocusLocation,
}: TravelTimesPanelProps) {
  const [expandedCorridorId, setExpandedCorridorId] = useState<string | null>(null);

  const corridors = useMemo(() => buildTravelTimeCorridors(segments), [segments]);
  const checkpoints = useMemo(
    () => extractCheckpointTravelTimes(corridors),
    [corridors],
  );
  const expressways = useMemo(
    () => [...new Set(corridors.map((corridor) => corridor.expressway))],
    [corridors],
  );

  const effectiveExpressway =
    selectedExpressway === "ALL" || expressways.includes(selectedExpressway)
      ? selectedExpressway
      : "ALL";

  const visibleCorridors = useMemo(
    () =>
      effectiveExpressway === "ALL"
        ? corridors
        : corridors.filter((corridor) => corridor.expressway === effectiveExpressway),
    [corridors, effectiveExpressway],
  );

  const badge =
    feedStatus === "loading"
      ? "Updating"
      : feedStatus === "error"
        ? "Offline"
        : feedStatus === "stale"
          ? "Stale"
          : `${corridors.length} routes`;

  return (
    <IntelPanel
      title="Travel Times"
      badge={badge}
      headerContent={
        <div className="flex items-center justify-between gap-2 pt-2">
          <span className="data-label">Expressway Flow Map</span>
          <button
            type="button"
            aria-pressed={speedLayerVisible}
            onClick={onToggleSpeedLayer}
            className={`inline-flex min-h-6 items-center gap-1.5 rounded-sm border px-2 font-mono text-[10px] uppercase tracking-[0.08em] transition-colors duration-150 ${
              speedLayerVisible
                ? "border-success-line bg-success-soft text-success"
                : "border-line bg-paper text-muted hover:border-line-strong hover:text-ink"
            }`}
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                speedLayerVisible ? "bg-success" : "bg-muted"
              }`}
              aria-hidden="true"
            />
            {speedLayerVisible ? "On map" : "Show on map"}
          </button>
        </div>
      }
    >
      {feedStatus === "loading" ? (
        <div className="text-xs text-muted">Loading expressway travel times…</div>
      ) : feedStatus === "error" && corridors.length === 0 ? (
        <div className="text-xs text-muted">
          Travel time feed unavailable. Retrying on refresh.
        </div>
      ) : corridors.length === 0 ? (
        <div className="text-xs text-muted">
          No expressway travel times reported.
        </div>
      ) : (
        <div className="space-y-2">
          {checkpoints.length > 0 ? (
            <div className="grid grid-cols-2 gap-1.5">
              {checkpoints.map((cp) => {
                const tone = corridorTone(cp.corridor);
                return (
                  <button
                    key={cp.checkpoint}
                    type="button"
                    onClick={() =>
                      onFocusLocation?.({
                        lat: cp.lat,
                        lng: cp.lng,
                        zoom: cp.zoom,
                      })
                    }
                    className="interactive-row flex flex-col items-start gap-0.5 px-2 py-1.5 text-left"
                    title={`Focus ${cp.label} (${cp.expressway})`}
                  >
                    <span className="data-label truncate w-full">
                      {cp.shortLabel}
                    </span>
                    <div className="flex w-full items-baseline justify-between gap-1">
                      <span
                        className={`font-mono text-sm font-semibold ${toneTextClass(tone)}`}
                      >
                        {cp.corridor.totalMinutes} min
                      </span>
                      <span className="font-mono text-[9px] uppercase text-muted">
                        {cp.expressway}
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          ) : null}

          {expressways.length > 1 ? (
            <div
              className="flex flex-wrap gap-1"
              role="group"
              aria-label="Filter expressways"
            >
              <button
                type="button"
                aria-pressed={effectiveExpressway === "ALL"}
                onClick={() => onSelectExpressway("ALL")}
                className={`${CHIP_CLASS} ${
                  effectiveExpressway === "ALL"
                    ? "border-ink bg-ink text-paper"
                    : "border-line text-muted hover:border-line-strong hover:text-ink"
                }`}
              >
                All
              </button>
              {expressways.map((name) => {
                const active = effectiveExpressway === name;
                return (
                  <button
                    key={name}
                    type="button"
                    aria-pressed={active}
                    onClick={() => onSelectExpressway(active ? "ALL" : name)}
                    className={`${CHIP_CLASS} ${
                      active
                        ? "border-ink bg-ink text-paper"
                        : "border-line text-muted hover:border-line-strong hover:text-ink"
                    }`}
                  >
                    {name}
                  </button>
                );
              })}
            </div>
          ) : null}

          <div className="max-h-56 space-y-1 overflow-y-auto pr-0.5">
            {visibleCorridors.map((corridor) => {
              const expanded = expandedCorridorId === corridor.id;
              const tone = corridorTone(corridor);
              const destination = formatJunctionName(corridor.farEndPoint);
              return (
                <div key={corridor.id} className="data-row overflow-hidden">
                  <button
                    type="button"
                    aria-expanded={expanded}
                    onClick={() =>
                      setExpandedCorridorId(expanded ? null : corridor.id)
                    }
                    className="flex w-full items-center justify-between gap-2 px-2 py-1.5 text-left transition-colors duration-150 hover:bg-surface-hover"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="font-mono text-[10px] font-semibold uppercase tracking-[0.06em] text-ink">
                          {corridor.expressway}
                        </span>
                        <span
                          className="truncate text-[11px] text-muted"
                          title={`Towards ${destination}`}
                        >
                          → {destination}
                        </span>
                      </div>
                    </div>
                    <span
                      className={`shrink-0 font-mono text-[11px] font-medium ${toneTextClass(tone)}`}
                    >
                      {corridor.totalMinutes} min
                    </span>
                  </button>
                  {expanded ? (
                    <div className="space-y-1 border-t border-line bg-paper/60 px-2 py-1.5">
                      {corridor.segments.map((seg, idx) => (
                        <div
                          key={`${seg.startPoint}-${seg.endPoint}-${idx}`}
                          className="flex items-baseline justify-between gap-2 font-mono text-[10px]"
                        >
                          <span className="min-w-0 truncate text-muted">
                            {formatJunctionName(seg.startPoint)} →{" "}
                            {formatJunctionName(seg.endPoint)}
                          </span>
                          <span className="shrink-0 text-ink">
                            {seg.estTimeMin}m
                          </span>
                        </div>
                      ))}
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        </div>
      )}
    </IntelPanel>
  );
}
