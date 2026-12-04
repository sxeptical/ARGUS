"use client";

import Image from "next/image";
import { useEffect, useRef } from "react";
import { useFocusTrap } from "@/app/hooks/use-focus-trap";
import {
  CAMERA_GROUP_LABEL,
  cameraGroup,
  formatCameraDistance,
  type CameraIncidentMatch,
} from "@/lib/cameras";
import { googleMapsUrl } from "@/lib/maps-links";
import type { TrafficCamera } from "@/types";

export default function CameraModal({
  camera,
  incident,
  onClose,
}: {
  camera: TrafficCamera;
  incident: CameraIncidentMatch | undefined;
  onClose: () => void;
}) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);

  useFocusTrap(dialogRef, true, { initialFocusRef: closeButtonRef });

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      // Claim Escape so the radius-picking handler does not also cancel.
      event.preventDefault();
      onClose();
    };
    document.addEventListener("keydown", handleKeyDown);
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
      document.body.style.overflow = previousOverflow;
    };
  }, [onClose]);

  return (
    <div
      className="fixed inset-0 z-50 grid place-items-center bg-overlay p-3 sm:p-4"
      onClick={onClose}
      role="presentation"
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label={camera.location}
        className="w-full max-w-4xl border border-line-strong bg-surface-raised p-2"
        onClick={(event) => event.stopPropagation()}
      >
        <Image
          src={camera.ImageLink}
          alt={camera.location}
          width={1280}
          height={720}
          className="max-h-[75vh] h-auto w-full object-contain"
          unoptimized
        />
        {incident ? (
          <div className="mt-2 border border-danger/50 bg-danger/8 px-2.5 py-1.5 font-mono text-[11px] text-danger">
            <span className="uppercase tracking-[0.08em]">
              {incident.incident.type} ·{" "}
              {formatCameraDistance(incident.distanceM)} away:
            </span>{" "}
            <span className="text-ink">{incident.incident.message}</span>
          </div>
        ) : null}
        <div className="flex items-center justify-between p-2">
          <div className="min-w-0">
            <a
              href={
                googleMapsUrl({
                  lat: camera.Latitude,
                  lng: camera.Longitude,
                }) ?? undefined
              }
              target="_blank"
              rel="noopener noreferrer"
              aria-label={`Open ${camera.location} camera location in Google Maps`}
              title={`Open ${camera.location} camera location in Google Maps`}
              className="block truncate text-sm text-info underline decoration-info/40 underline-offset-2 hover:decoration-info"
            >
              {camera.location}
              <span aria-hidden="true" className="ml-1 text-[10px]">
                ↗
              </span>
            </a>
            <div className="font-mono text-[10px] uppercase tracking-[0.08em] text-muted">
              {CAMERA_GROUP_LABEL[cameraGroup(camera.CameraID)]} · ID {camera.CameraID}
            </div>
          </div>
          <button
            ref={closeButtonRef}
            type="button"
            className="action-button ml-3"
            onClick={onClose}
          >
            Close [Esc]
          </button>
        </div>
      </div>
    </div>
  );
}
