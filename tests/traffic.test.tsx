import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import TravelTimesPanel from "@/app/components/TravelTimesPanel";
import {
  buildTravelTimeCorridors,
  corridorTone,
  describeSpeedBand,
  extractCheckpointTravelTimes,
  formatJunctionName,
  isExpresswaySpeedBand,
  speedBandMatchesExpressway,
  speedBandTone,
} from "@/lib/traffic";
import type { ExpresswayTravelTimeSegment, TrafficSpeedBand } from "@/types";

const sampleSegments: ExpresswayTravelTimeSegment[] = [
  {
    expressway: "BKE",
    direction: 1,
    farEndPoint: "WOODLANDS CHECKPOINT",
    startPoint: "BKE/PIE INTERCHANGE",
    endPoint: "DAIRY FARM RD",
    estTimeMin: 4,
  },
  {
    expressway: "BKE",
    direction: 1,
    farEndPoint: "WOODLANDS CHECKPOINT",
    startPoint: "DAIRY FARM RD",
    endPoint: "WOODLANDS CHECKPOINT",
    estTimeMin: 8,
  },
  {
    expressway: "AYE",
    direction: 1,
    farEndPoint: "TUAS CHECKPOINT",
    startPoint: "AYE/MCE INTERCHANGE",
    endPoint: "CLEMENTI AVE 2",
    estTimeMin: 7,
  },
  {
    expressway: "AYE",
    direction: 1,
    farEndPoint: "TUAS CHECKPOINT",
    startPoint: "CLEMENTI AVE 2",
    endPoint: "TUAS CHECKPOINT",
    estTimeMin: 11,
  },
  {
    expressway: "PIE",
    direction: 2,
    farEndPoint: "CHANGI AIRPORT",
    startPoint: "TUAS",
    endPoint: "CHANGI AIRPORT",
    estTimeMin: 24,
  },
];

describe("traffic speed band helpers", () => {
  test("detects expressway links across v3 and v4 road categories", () => {
    expect(isExpresswaySpeedBand("A", "PIE")).toBe(true);
    expect(isExpresswaySpeedBand("1", "AYE")).toBe(true);
    expect(isExpresswaySpeedBand("C", "SERANGOON ROAD")).toBe(false);
    expect(isExpresswaySpeedBand("", "CTE")).toBe(true);
    expect(isExpresswaySpeedBand("", "ORCHARD ROAD")).toBe(false);
  });

  test("matches speed bands to the selected expressway across acronym and full road names", () => {
    expect(speedBandMatchesExpressway({ roadName: "BKE" }, "ALL")).toBe(true);
    expect(speedBandMatchesExpressway({ roadName: "BKE" }, "BKE")).toBe(true);
    expect(speedBandMatchesExpressway({ roadName: "PIE" }, "BKE")).toBe(false);
    // v4-style full names, with either hyphen or space variants.
    expect(
      speedBandMatchesExpressway({ roadName: "BUKIT TIMAH EXPRESSWAY" }, "BKE"),
    ).toBe(true);
    expect(
      speedBandMatchesExpressway({ roadName: "KALLANG-PAYA LEBAR EXPRESSWAY" }, "KPE"),
    ).toBe(true);
    expect(
      speedBandMatchesExpressway({ roadName: "NORTH-SOUTH CORRIDOR" }, "NSC"),
    ).toBe(true);
    expect(
      speedBandMatchesExpressway({ roadName: "PAN ISLAND EXPRESSWAY" }, "BKE"),
    ).toBe(false);
    expect(speedBandMatchesExpressway({ roadName: "AYE" }, "all")).toBe(true);
  });

  test("maps LTA 1–8 speed bands to congestion tones and popup descriptions", () => {
    expect(speedBandTone(1)).toBe("danger");
    expect(speedBandTone(2)).toBe("danger");
    expect(speedBandTone(3)).toBe("warning");
    expect(speedBandTone(5)).toBe("warning");
    expect(speedBandTone(6)).toBe("success");
    expect(speedBandTone(8)).toBe("success");
    expect(speedBandTone(0)).toBe("muted");

    const congested: TrafficSpeedBand = {
      id: "1",
      roadName: "CTE",
      roadCategory: "A",
      speedBand: 2,
      minSpeedKmh: 10,
      maxSpeedKmh: 19,
      startLat: 1.33,
      startLng: 103.85,
      endLat: 1.34,
      endLng: 103.85,
    };
    const lines = describeSpeedBand(congested);
    expect(lines[0]).toEqual({ text: "CTE", kind: "name" });
    expect(lines[1]).toEqual({ text: "Heavy congestion", kind: "status", tone: "danger" });
    expect(lines[2]).toEqual({ text: "10–19 km/h · Band 2", kind: "count" });

    const freeFlow: TrafficSpeedBand = {
      ...congested,
      speedBand: 8,
      minSpeedKmh: 70,
      maxSpeedKmh: 79,
    };
    expect(describeSpeedBand(freeFlow)[2]).toEqual({
      text: "70+ km/h · Band 8",
      kind: "count",
    });
  });
});

describe("travel time corridors & checkpoints", () => {
  test("sums consecutive segments per corridor and extracts Woodlands & Tuas checkpoints", () => {
    const corridors = buildTravelTimeCorridors(sampleSegments);
    expect(corridors).toHaveLength(3);

    const bke = corridors.find((c) => c.expressway === "BKE");
    expect(bke?.totalMinutes).toBe(12);
    expect(bke?.segments).toHaveLength(2);

    const checkpoints = extractCheckpointTravelTimes(corridors);
    expect(checkpoints.map((cp) => [cp.checkpoint, cp.expressway, cp.corridor.totalMinutes])).toEqual([
      ["woodlands", "BKE", 12],
      ["tuas", "AYE", 18],
    ]);
    expect(corridorTone(bke!)).toBe("danger");
  });

  test("formats ALL-CAPS junction names while preserving expressway acronyms", () => {
    expect(formatJunctionName("BKE/PIE INTERCHANGE")).toBe("BKE/PIE Interchange");
    expect(formatJunctionName("TUAS CHECKPOINT")).toBe("Tuas Checkpoint");
  });
});

describe("TravelTimesPanel", () => {
  test("renders checkpoint cards, expressway filter chips, and map toggle", () => {
    const markup = renderToStaticMarkup(
      <TravelTimesPanel
        feedStatus="ok"
        segments={sampleSegments}
        speedLayerVisible={false}
        onToggleSpeedLayer={() => {}}
        selectedExpressway="ALL"
        onSelectExpressway={() => {}}
      />,
    );

    expect(markup).toContain("Travel Times");
    expect(markup).toContain("3 routes");
    expect(markup).toContain("Show on map");
    expect(markup).toContain("Woodlands");
    expect(markup).toContain("12 min");
    expect(markup).toContain("Tuas");
    expect(markup).toContain("18 min");
    expect(markup).toContain("Changi Airport");
  });

  test("filters corridors to the selected expressway and falls back when it disappears from the feed", () => {
    const bkeMarkup = renderToStaticMarkup(
      <TravelTimesPanel
        feedStatus="ok"
        segments={sampleSegments}
        speedLayerVisible={false}
        onToggleSpeedLayer={() => {}}
        selectedExpressway="BKE"
        onSelectExpressway={() => {}}
      />,
    );
    expect(bkeMarkup).toContain("Woodlands");
    expect(bkeMarkup).not.toContain("Changi Airport");

    // A selection the feed no longer reports behaves like "ALL".
    const staleMarkup = renderToStaticMarkup(
      <TravelTimesPanel
        feedStatus="ok"
        segments={sampleSegments}
        speedLayerVisible={false}
        onToggleSpeedLayer={() => {}}
        selectedExpressway="CTE"
        onSelectExpressway={() => {}}
      />,
    );
    expect(staleMarkup).toContain("Changi Airport");
  });
});
