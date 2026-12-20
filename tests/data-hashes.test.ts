import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { contentHash, versionedUrl } from "@/lib/data-version";
import { DATA_HASHES } from "@/lib/generated/data-hashes";

const FILES: Record<string, string> = {
  amenities: "public/amenities.json",
  hawkerClosures: "public/hawker-closures.json",
  gyms: "public/gyms.json",
  communityClubs: "public/community-clubs.json",
  pharmacies: "public/pharmacies.json",
  hotels: "public/hotels.json",
  heritage: "public/heritage.json",
  libraries: "public/libraries.json",
  supermarkets: "public/supermarkets.json",
  schools: "public/schools.json",
  healthcare: "public/healthcare.json",
  parks: "public/parks-geometry.json",
  parkPhotos: "public/park-photos.json",
  forecastGeometry: "public/forecast-areas-geometry.json",
};

const sha = (bytes: Buffer) =>
  createHash("sha256").update(bytes).digest("hex").slice(0, 12);

describe("data hashes", () => {
  test("compiled hashes match the committed JSON files", () => {
    for (const [asset, file] of Object.entries(FILES)) {
      expect(DATA_HASHES[asset as keyof typeof DATA_HASHES] as string).toBe(
        sha(readFileSync(file)),
      );
    }
  });

  test("runtime hashing agrees and URLs carry the version", async () => {
    const text = readFileSync("public/gyms.json", "utf8");
    expect(await contentHash(text)).toBe(DATA_HASHES.gyms);
    expect(versionedUrl("/gyms.json", "gyms")).toBe(
      `/gyms.json?v=${DATA_HASHES.gyms}`,
    );
  });

  test("a mismatched response is rejected", async () => {
    const { verifyDataHash } = await import("@/lib/data-version");
    await expect(verifyDataHash('{"wrong":true}', "gyms")).rejects.toThrow(
      /Map data changed/,
    );
  });
});
