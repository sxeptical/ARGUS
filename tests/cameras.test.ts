import { describe, expect, test } from "bun:test";
import { findNearestCamera } from "@/lib/cameras";
import type { TrafficCamera } from "@/types";

const cam = (id: string, lat: number, lng: number): TrafficCamera => ({
  CameraID: id,
  Latitude: lat,
  Longitude: lng,
  ImageLink: `https://example.com/${id}.jpg`,
  location: `Camera ${id}`,
});

describe("findNearestCamera", () => {
  const cameras = [
    cam("1001", 1.295, 103.858),
    cam("2701", 1.445, 103.769),
    cam("bad", Number.NaN, 103.8),
  ];

  test("returns the camera closest to the target point", () => {
    expect(findNearestCamera(cameras, 1.3, 103.86)?.CameraID).toBe("1001");
    expect(findNearestCamera(cameras, 1.44, 103.77)?.CameraID).toBe("2701");
  });

  test("respects maxDistanceM and handles empty or invalid inputs", () => {
    expect(findNearestCamera(cameras, 1.35, 103.8, 500)).toBeNull();
    expect(findNearestCamera([], 1.3, 103.85)).toBeNull();
    expect(findNearestCamera(cameras, Number.NaN, 103.85)).toBeNull();
  });
});
