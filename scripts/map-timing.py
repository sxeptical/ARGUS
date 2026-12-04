#!/usr/bin/env python3
"""Map-visible timing harness (Playwright + Pillow, already used for checks).

Usage:
  python3 scripts/map-timing.py --baseline http://127.0.0.1:3470 \
      --after http://127.0.0.1:3474 --runs 9 --out /tmp/map-timing.json

Profiles: fast-1x, fast-4x, slow-1x (10 Mbps / 40 ms).
Each run uses a fresh browser context. Canvas time is marked by rAF from the
document start; visible-tile time polls a canvas screenshot until it contains
more than 30 colours (uniform background has fewer).
"""
import argparse
import io
import json
import statistics
import time
from typing import Any

from PIL import Image
from playwright.sync_api import Browser, Page, sync_playwright

PROFILES = {
    "fast-1x": {"cpu": 1, "network": None},
    "fast-4x": {"cpu": 4, "network": None},
    "slow-1x": {
        "cpu": 1,
        "network": {"latency": 40, "throughput": 10 * 1024 * 1024 / 8},
    },
}
MARK_SCRIPT = """
window.__marks = {canvas: null};
const tick = () => {
  if (!window.__marks.canvas) {
    if (document.querySelector('canvas.maplibregl-canvas')) {
      window.__marks.canvas = performance.now();
    } else {
      requestAnimationFrame(tick);
    }
  }
};
requestAnimationFrame(tick);
"""


def apply_profile(page: Page, profile: dict[str, Any]) -> None:
    client = page.context.new_cdp_session(page)
    client.send("Emulation.setCPUThrottlingRate", {"rate": profile["cpu"]})
    network = profile["network"]
    if network:
        client.send("Network.enable")
        client.send(
            "Network.emulateNetworkConditions",
            {
                "offline": False,
                "latency": network["latency"],
                "downloadThroughput": network["throughput"],
                "uploadThroughput": network["throughput"],
            },
        )


def wait_for_tiles(page: Page, canvas, started: float, timeout_s: float = 20.0):
    deadline = time.time() + timeout_s
    while time.time() < deadline:
        image = Image.open(io.BytesIO(canvas.screenshot(type="png"))).convert("RGB")
        colors = image.getcolors(maxcolors=1_000_000)
        if colors and len(colors) > 30:
            return (time.time() - started) * 1000
        page.wait_for_timeout(60)
    return None


def one_run(browser: Browser, url: str, profile: dict[str, Any]) -> dict[str, Any]:
    context = browser.new_context(viewport={"width": 1365, "height": 900})
    page = context.new_page()
    apply_profile(page, profile)
    page.add_init_script(MARK_SCRIPT)
    errors: list[str] = []
    page.on(
        "console",
        lambda message: errors.append(message.text) if message.type == "error" else None,
    )
    started = time.time()
    page.goto(url, wait_until="domcontentloaded", timeout=60_000)
    canvas = page.locator("canvas.maplibregl-canvas")
    try:
        canvas.wait_for(timeout=30_000)
        canvas_ms = None
        visible_ms = wait_for_tiles(page, canvas, started)
    except Exception as exc:  # noqa: BLE001 - report the failed run
        canvas_ms = None
        visible_ms = None
        errors.append(str(exc))
    data = page.evaluate(
        """() => {
          const nav = performance.getEntriesByType('navigation')[0];
          return {
            marks: window.__marks,
            nav: nav ? {
              responseStart: nav.responseStart,
              domContentLoaded: nav.domContentLoadedEventEnd,
              load: nav.loadEventEnd,
            } : null,
            resources: performance.getEntriesByType('resource').map(e => ({
              name: e.name,
              start: e.startTime,
              end: e.responseEnd,
              transfer: e.transferSize,
              decoded: e.decodedBodySize,
            })),
          };
        }"""
    )
    context.close()
    resources = data["resources"]
    map_chunk = next(
        (r for r in resources if "/_next/static/chunks/" in r["name"] and r["decoded"] > 800_000),
        None,
    )
    style = next((r for r in resources if "/styles/" in r["name"]), None)
    worker = next((r for r in resources if "maplibre-gl-worker" in r["name"]), None)
    sprite = next((r for r in resources if "/sprites/" in r["name"] and r["name"].endswith(".json")), None)
    glyph = next((r for r in resources if "/fonts/" in r["name"] and r["name"].endswith(".pbf")), None)
    return {
        "canvasMs": canvas_ms if canvas_ms is not None else data["marks"].get("canvas"),
        "visibleMs": visible_ms,
        "responseStartMs": data["nav"]["responseStart"] if data["nav"] else None,
        "domContentLoadedMs": data["nav"]["domContentLoaded"] if data["nav"] else None,
        "loadMs": data["nav"]["load"] if data["nav"] else None,
        "mapChunkStartMs": map_chunk["start"] if map_chunk else None,
        "mapChunkEndMs": map_chunk["end"] if map_chunk else None,
        "styleStartMs": style["start"] if style else None,
        "styleEndMs": style["end"] if style else None,
        "workerStartMs": worker["start"] if worker else None,
        "spriteStartMs": sprite["start"] if sprite else None,
        "glyphStartMs": glyph["start"] if glyph else None,
        "errors": errors,
    }


def median(values: list[float | None]):
    clean = [v for v in values if v is not None]
    return round(statistics.median(clean), 1) if clean else None


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--baseline", required=True)
    parser.add_argument("--after", required=True)
    parser.add_argument("--runs", type=int, default=9)
    parser.add_argument("--profiles", default=",".join(PROFILES))
    parser.add_argument("--out", required=True)
    args = parser.parse_args()

    result: dict[str, Any] = {}
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch()
        for profile_name in [name.strip() for name in args.profiles.split(",") if name.strip()]:
            profile = PROFILES[profile_name]
            runs = {"baseline": [], "after": []}
            for index in range(args.runs):
                order = ["baseline", "after"] if index % 2 == 0 else ["after", "baseline"]
                for name in order:
                    url = args.baseline if name == "baseline" else args.after
                    runs[name].append(one_run(browser, url, profile))
            summary = {}
            for name, values in runs.items():
                keys = [k for k in values[0] if k != "errors"]
                summary[name] = {
                    "median": {key: median([v[key] for v in values]) for key in keys},
                    "range": {
                        key: [
                            round(min(v[key] for v in values if v[key] is not None), 1),
                            round(max(v[key] for v in values if v[key] is not None), 1),
                        ]
                        for key in keys
                        if any(v[key] is not None for v in values)
                    },
                    "errors": [e for v in values for e in v["errors"]],
                }
            result[profile_name] = {"runs": runs, "summary": summary}
        browser.close()

    with open(args.out, "w", encoding="utf8") as handle:
        json.dump(result, handle, indent=2)
    print(json.dumps({p: v["summary"] for p, v in result.items()}, indent=2))


if __name__ == "__main__":
    main()
