#!/usr/bin/env python3
"""Map timing harness: when are the basemap's vector tiles actually painted?

Why this replaces the old "more than 30 colours" check
------------------------------------------------------
The old check took an element screenshot of the map canvas. Element screenshots
include every panel and control composited over the canvas, so the page's own
interface supplied thousands of colours long before a single tile arrived. It
also spent 90-150 ms capturing each sample plus a 60 ms wait, so it could not
resolve a small gain even if it had looked at the right pixels.

This harness records the browser's own compositor frames with
``Page.startScreencast`` and reads the frame capture timestamp. It classifies a
central crop of the map only (no controls, no search box, no attribution) and
looks for the basemap palette:

  * dark theme: the app's custom dark palette *and* OpenFreeMap's stock grey
    palette (tiles can paint for one or two frames before ``improveDarkBasemapContrast``
    recolours them);
  * light theme: the app's custom positron palette *and* OpenMapTiles' stock
    positron palette.

A frame is "map visible" when the crop contains at least 10% low-saturation
basemap pixels (land/water/road/building) and at most 55% exact theme
background. A second, stricter test divides the crop into a 4x3 grid and
requires every cell to contain basemap pixels; that is "map settled" (the whole
initial view has basemap, i.e. all initial vector tiles are drawn).

This works against a build with no test hooks. Timings are page-relative
(``performance.timeOrigin`` = navigation start) and come from frame capture
timestamps, not from screenshot encoding latency.

Usage
-----
  # two servers you started yourself:
  python3 scripts/map-timing.py \
      --baseline http://127.0.0.1:3470 --after http://127.0.0.1:3474 \
      --runs 9 --themes dark,light --out perf/map-timing.json

  # or let the script start and stop the two production builds (recommended):
  python3 scripts/map-timing.py \
      --baseline-dir ../osint-baseline --after-dir . \
      --runs 9 --themes dark,light --out perf/map-timing.json

  # validate the detector itself (negative states, artificial delay, old method):
  python3 scripts/map-timing.py --after http://127.0.0.1:3474 --validate \
      --frames-dir /tmp/map-timing-frames --out /tmp/map-timing-validation.json

Truthfulness of the numbers
---------------------------
Every sample records the machine load average. Absolute numbers are only
comparable across builds when the load is low and stable; the script warns when
``load1`` is above ``--max-load`` (default ``0.5 * CPU count``, minimum 2).
"""
from __future__ import annotations

import argparse
import base64
import io
import json
import os
import re
import signal
import socket
import statistics
import subprocess
import sys
import time
import urllib.error
import urllib.request
from dataclasses import dataclass
from typing import Any, Iterable

from PIL import Image
from playwright.sync_api import Browser, BrowserContext, CDPSession, Page, sync_playwright

# ---------------------------------------------------------------------------
# Profiles and themes
# ---------------------------------------------------------------------------

PROFILES: dict[str, dict[str, Any]] = {
    "fast-1x": {"cpu": 1, "latency": None, "throughput": None},
    "fast-4x": {"cpu": 4, "latency": None, "throughput": None},
    # 10 Mbps / 40 ms, bytes per second for CDP.
    "slow-1x": {"cpu": 1, "latency": 40, "throughput": 10 * 1024 * 1024 / 8},
}

# A tile can paint before the app recolours the provider style. Both palettes
# are therefore valid evidence of basemap paint, in either build.
_THEME_CONFIG: dict[str, dict[str, Any]] = {
    "dark": {
        "background": (16, 19, 22),  # app's #101316 background
        "bg_tolerance": 12,
        # Palette entries closer than 15 RGB units to any of these are ignored
        # so a uniform background cannot be mistaken for land.
        "backgrounds": [(16, 19, 22), (12, 12, 12)],
        "palette": [
            # app palette: land, park, water, building, road, boundary, label
            (27, 31, 34), (25, 41, 31), (16, 43, 61), (41, 45, 49),
            (89, 97, 105), (75, 85, 99), (174, 182, 191),
            # OpenFreeMap dark (stock): water, park/wood, building outline,
            # major-road casing, motorway, boundary, subtle road
            (27, 27, 29), (32, 32, 32), (60, 60, 60), (54, 54, 54),
            (85, 85, 85), (42, 42, 42),
        ],
    },
    "light": {
        "background": (243, 241, 236),  # app's #f3f1ec background
        "bg_tolerance": 6,
        "backgrounds": [(243, 241, 236), (242, 243, 240), (255, 255, 255)],
        "palette": [
            # app light palette: land, residential, park, building, water,
            # road casing, path, rail, label
            (235, 232, 226), (238, 235, 229), (225, 233, 218),
            (230, 227, 220), (211, 226, 234), (220, 216, 207),
            (226, 222, 214), (208, 204, 195), (184, 180, 170),
            # stock positron: park, water, residential, wood, building,
            # outline, casing, boundary
            (230, 233, 229), (194, 200, 202), (234, 234, 230),
            (220, 224, 220), (219, 219, 218), (213, 213, 213),
            (179, 179, 179),
        ],
    },
}

VIEWPORT = {"width": 1365, "height": 900}
SCREENCAST_QUALITY = 65
SCREENCAST_MAX_WIDTH = 1365
SCREENCAST_MAX_HEIGHT = 900

VISIBLE_BG_MAX = 55.0        # exact background must not dominate
VISIBLE_PALETTE_MIN = 10.0   # enough land/water/road pixels to be the basemap
SETTLED_CELL_PALETTE_MIN = 10.0
SETTLED_COLS = 4
SETTLED_ROWS = 3
TILE_RENDER_MARGIN_MS = 50.0

# ---------------------------------------------------------------------------
# Palette lookup tables
# ---------------------------------------------------------------------------

_LUTS: dict[str, tuple[bytearray, bytearray]] = {}


def _dist2(a: tuple[int, int, int], b: tuple[int, int, int]) -> int:
    return (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2


def _build_lut(theme: str) -> tuple[bytearray, bytearray]:
    """Build 6-bits-per-channel bg/palette lookup tables once per theme."""
    config = _THEME_CONFIG[theme]
    backgrounds = config["backgrounds"]
    palette = [
        colour
        for colour in config["palette"]
        if all(_dist2(colour, bg) > 15 * 15 for bg in backgrounds)
    ]
    bg_colour = config["background"]
    bg_tol = config["bg_tolerance"]
    bg_lut = bytearray(1 << 18)
    palette_lut = bytearray(1 << 18)
    for r in range(0, 256, 4):
        for g in range(0, 256, 4):
            for b in range(0, 256, 4):
                centre = (min(255, r + 2), min(255, g + 2), min(255, b + 2))
                index = ((r >> 2) << 12) | ((g >> 2) << 6) | (b >> 2)
                if _dist2(centre, bg_colour) <= bg_tol * bg_tol:
                    bg_lut[index] = 1
                if max(centre) - min(centre) <= 35:
                    if any(_dist2(centre, colour) <= 10 * 10 for colour in palette):
                        palette_lut[index] = 1
    return bg_lut, palette_lut


def _lut(theme: str) -> tuple[bytearray, bytearray]:
    if theme not in _LUTS:
        _LUTS[theme] = _build_lut(theme)
    return _LUTS[theme]


def _count_crop(crop: Image.Image, theme: str, want_palette: bool = True) -> tuple[int, int]:
    bg_lut, palette_lut = _lut(theme)
    data = crop.tobytes()
    background = 0
    palette = 0
    for index in range(0, len(data), 3):
        table_index = ((data[index] >> 2) << 12) | ((data[index + 1] >> 2) << 6) | (data[index + 2] >> 2)
        if bg_lut[table_index]:
            background += 1
        if want_palette and palette_lut[table_index]:
            palette += 1
    return background, palette


def _crop_bounds(rect: dict[str, float], image_width: int, image_height: int) -> tuple[int, int, int, int]:
    x0 = int(rect["x"] + 0.10 * rect["w"])
    x1 = int(rect["x"] + 0.90 * rect["w"])
    y0 = int(rect["y"] + 0.18 * rect["h"])
    y1 = int(rect["y"] + 0.88 * rect["h"])
    return (
        max(0, min(image_width, x0)),
        max(0, min(image_height, y0)),
        max(0, min(image_width, x1)),
        max(0, min(image_height, y1)),
    )


def _classify_frame(
    image: Image.Image,
    rect: dict[str, float],
    theme: str,
    meta: dict[str, Any],
) -> dict[str, Any] | None:
    """Return overall and grid basemap coverage for one compositor frame."""
    # Screencast may scale the image; rect is in CSS pixels.
    device_width = float(meta.get("deviceWidth") or VIEWPORT["width"])
    device_height = float(meta.get("deviceHeight") or VIEWPORT["height"])
    if image.width <= 0 or image.height <= 0:
        return None
    sx = image.width / device_width if device_width else 1.0
    sy = image.height / device_height if device_height else 1.0
    scaled = {
        "x": rect["x"] * sx,
        "y": rect["y"] * sy,
        "w": rect["w"] * sx,
        "h": rect["h"] * sy,
    }
    x0, y0, x1, y1 = _crop_bounds(scaled, image.width, image.height)
    if x1 - x0 < 20 or y1 - y0 < 20:
        return None
    crop = image.crop((x0, y0, x1, y1))
    pixels = crop.width * crop.height
    background, palette = _count_crop(crop, theme)
    bg_pct = 100.0 * background / pixels
    palette_pct = 100.0 * palette / pixels
    visible = bg_pct <= VISIBLE_BG_MAX and palette_pct >= VISIBLE_PALETTE_MIN
    result: dict[str, Any] = {
        "bg": round(bg_pct, 1),
        "palette": round(palette_pct, 1),
        "visible": bool(visible),
        "grid": None,
    }
    if palette_pct >= 8.0:
        cell_w = (x1 - x0) / SETTLED_COLS
        cell_h = (y1 - y0) / SETTLED_ROWS
        cells: list[float] = []
        for row in range(SETTLED_ROWS):
            for col in range(SETTLED_COLS):
                left = int(x0 + col * cell_w)
                top = int(y0 + row * cell_h)
                right = int(x0 + (col + 1) * cell_w)
                bottom = int(y0 + (row + 1) * cell_h)
                cell = image.crop((left, top, right, bottom))
                _, cell_palette = _count_crop(cell, theme)
                cells.append(round(100.0 * cell_palette / (cell.width * cell.height), 1))
        result["grid"] = cells
        result["gridSettled"] = all(value >= SETTLED_CELL_PALETTE_MIN for value in cells)
    return result


# ---------------------------------------------------------------------------
# Small helpers
# ---------------------------------------------------------------------------


def _load() -> dict[str, float]:
    one, five, fifteen = os.getloadavg()
    return {"1m": round(one, 2), "5m": round(five, 2), "15m": round(fifteen, 2)}


def _max_load_default() -> float:
    return max(2.0, 0.5 * (os.cpu_count() or 1))


def _median(values: Iterable[float | None]) -> float | None:
    clean = [value for value in values if value is not None]
    return round(statistics.median(clean), 1) if clean else None


def _percentile(values: Iterable[float | None], percentile: float) -> float | None:
    clean = sorted(value for value in values if value is not None)
    if not clean:
        return None
    index = min(len(clean) - 1, max(0, int(round((percentile / 100.0) * (len(clean) - 1)))))
    return round(clean[index], 1)


def _free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def _fetch_tile_bytes(url: str) -> bytes | None:
    """Fetch a public tile with curl (validation uses only initial-view tiles)."""
    try:
        result = subprocess.run(
            ["curl", "-fsSL", "--max-time", "30", url],
            capture_output=True,
            check=False,
        )
    except OSError:
        return None
    return result.stdout if result.returncode == 0 else None


def _wait_for_http(url: str, process: subprocess.Popen[Any], timeout_s: float = 60.0) -> None:
    deadline = time.time() + timeout_s
    last_error: Exception | None = None
    while time.time() < deadline:
        if process.poll() is not None:
            raise RuntimeError(f"server exited early with code {process.returncode}")
        try:
            with urllib.request.urlopen(url, timeout=2) as response:
                if response.status == 200:
                    return
        except Exception as error:  # noqa: BLE001 - retry until deadline
            last_error = error
        time.sleep(0.15)
    raise RuntimeError(f"server did not answer {url} within {timeout_s}s: {last_error}")


class Server:
    """A `next start` process we own, stopped in `close()`."""

    def __init__(self, directory: str, label: str) -> None:
        self.directory = os.path.abspath(directory)
        self.label = label
        self.port = _free_port()
        self.url = f"http://127.0.0.1:{self.port}/"
        self.log_path = os.path.join(
            os.path.dirname(os.path.abspath(__file__)), "..", f".map-timing-{label}.log"
        )
        self._log = open(self.log_path, "w", encoding="utf8")
        env = os.environ.copy()
        env["NODE_OPTIONS"] = "--network-family-autoselection-attempt-timeout=1000"
        self.process = subprocess.Popen(
            ["./node_modules/.bin/next", "start", "-p", str(self.port)],
            cwd=self.directory,
            env=env,
            stdout=self._log,
            stderr=subprocess.STDOUT,
            start_new_session=True,
        )
        _wait_for_http(self.url, self.process)

    def close(self) -> None:
        if self.process.poll() is None:
            try:
                os.killpg(self.process.pid, signal.SIGTERM)
                self.process.wait(timeout=10)
            except Exception:  # noqa: BLE001 - force kill below
                try:
                    os.killpg(self.process.pid, signal.SIGKILL)
                except Exception:  # noqa: BLE001 - already gone
                    pass
        self._log.close()
        try:
            os.unlink(self.log_path)
        except OSError:
            pass


# ---------------------------------------------------------------------------
# Browser harness for one measured load
# ---------------------------------------------------------------------------

INIT_SCRIPT = r"""
(() => {
  const marks = window.__marks = {canvas: null, overheadMs: 0, ticks: 0};
  const history = window.__rectHistory = [];
  let last = '';
  let seen = false;
  const tick = () => {
    const started = performance.now();
    const canvas = document.querySelector('canvas.maplibregl-canvas');
    if (canvas) {
      const now = performance.now();
      if (!seen) { seen = true; marks.canvas = now; }
      const rect = canvas.getBoundingClientRect();
      const key = [rect.x, rect.y, rect.width, rect.height]
        .map((value) => Math.round(value * 10) / 10).join(',');
      if (key !== last) {
        last = key;
        history.push({t: now, x: rect.x, y: rect.y, w: rect.width, h: rect.height});
      }
    }
    marks.ticks += 1;
    marks.overheadMs += performance.now() - started;
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
})();
"""


@dataclass
class WorkerSession:
    session_id: str
    url: str


def _target_rect(history: list[dict[str, Any]], t_ms: float) -> dict[str, Any] | None:
    result = None
    for rect in history:
        if rect["t"] <= t_ms:
            result = rect
        else:
            break
    return result


def _tile_events(events: list[dict[str, Any]], time_origin: float) -> list[dict[str, Any]]:
    requests: dict[str, dict[str, Any]] = {}
    for message in events:
        method = message.get("method")
        params = message.get("params") or {}
        if method == "Network.requestWillBeSent":
            requests[params["requestId"]] = {
                "url": params["request"]["url"],
                "monotonic_start": params["timestamp"],
                "wall_start": params.get("wallTime"),
            }
        elif method == "Network.responseReceived":
            request = requests.get(params["requestId"])
            if request is not None:
                request["monotonic_response"] = params["timestamp"]
                request["status"] = params["response"]["status"]
                request["mime"] = params["response"].get("mimeType")
        elif method == "Network.loadingFinished":
            request = requests.get(params["requestId"])
            if request is not None:
                request["monotonic_finish"] = params["timestamp"]
                request["bytes"] = params.get("encodedDataLength")
        elif method == "Network.loadingFailed":
            request = requests.get(params["requestId"])
            if request is not None:
                request["failed"] = params.get("errorText")
    tiles: list[dict[str, Any]] = []
    for request in requests.values():
        if "tiles.openfreemap.org" not in request["url"] or not request["url"].endswith(".pbf"):
            continue
        wall = request.get("wall_start")
        if wall is None:
            start_ms = None
        else:
            start_ms = wall * 1000.0 - time_origin
        end_ms = None
        response_ms = None
        duration_ms = None
        if "monotonic_finish" in request:
            duration_ms = (request["monotonic_finish"] - request["monotonic_start"]) * 1000.0
            if start_ms is not None:
                end_ms = start_ms + duration_ms
        if "monotonic_response" in request:
            response_ms = (request["monotonic_response"] - request["monotonic_start"]) * 1000.0
        tiles.append(
            {
                "url": request["url"],
                "start": start_ms,
                "response": response_ms,
                "end": end_ms,
                "duration": duration_ms,
                "bytes": request.get("bytes"),
                "status": request.get("status"),
                "failed": request.get("failed"),
            }
        )
    tiles.sort(key=lambda tile: tile["start"] if tile["start"] is not None else 1e18)
    return tiles


def _resource_summary(resources: list[dict[str, Any]]) -> dict[str, Any]:
    scripts = [
        resource
        for resource in resources
        if "/_next/static/chunks/" in resource["name"] and resource["name"].endswith(".js")
    ]
    map_script = max(scripts, key=lambda item: item.get("decoded") or 0, default=None)
    style = next(
        (
            resource
            for resource in resources
            if "openfreemap.org/styles/" in resource["name"]
        ),
        None,
    )
    tilejson = next(
        (
            resource
            for resource in resources
            if "openfreemap.org/planet" in resource["name"]
            and not resource["name"].endswith(".pbf")
            and "/sprites/" not in resource["name"]
        ),
        None,
    )
    worker = next(
        (resource for resource in resources if "maplibre-gl-worker" in resource["name"]),
        None,
    )
    sprite = next((resource for resource in resources if "/sprites/" in resource["name"]), None)
    glyph = next(
        (resource for resource in resources if "/fonts/" in resource["name"] and resource["name"].endswith(".pbf")),
        None,
    )
    return {
        "mapScript": _resource_entry(map_script),
        "style": _resource_entry(style),
        "tileJson": _resource_entry(tilejson),
        "worker": _resource_entry(worker),
        "sprite": _resource_entry(sprite),
        "glyph": _resource_entry(glyph),
    }


def _resource_entry(resource: dict[str, Any] | None) -> dict[str, Any] | None:
    if resource is None:
        return None
    return {
        "name": resource["name"].split("?")[0][-120:],
        "start": round(resource.get("start") or 0.0, 1),
        "end": round(resource.get("end") or 0.0, 1),
        "transfer": resource.get("transfer"),
        "decoded": resource.get("decoded"),
    }


def _apply_page_profile(cdp: CDPSession, profile: dict[str, Any], latency_override: int | None = None) -> None:
    cdp.send("Network.enable")
    cdp.send("Network.setCacheDisabled", {"cacheDisabled": True})
    cdp.send("Emulation.setCPUThrottlingRate", {"rate": profile["cpu"]})
    if profile["latency"] is not None:
        latency = profile["latency"] if latency_override is None else latency_override
        cdp.send(
            "Network.emulateNetworkConditions",
            {
                "offline": False,
                "latency": latency,
                "downloadThroughput": profile["throughput"],
                "uploadThroughput": profile["throughput"],
            },
        )


def run_once(
    browser: Browser,
    url: str,
    theme: str,
    profile: dict[str, Any],
    *,
    wait_ms: int = 9000,
    latency_override: int | None = None,
    stall_tiles: bool = False,
    empty_tiles: bool = False,
    delay_tiles_ms: int = 0,
    hold_tiles_until_load: bool = False,
    fulfill_tiles: dict[str, bytes] | None = None,
    screencast: bool = True,
    instrument: bool = True,
    save_frames: str | None = None,
    label: str = "run",
) -> dict[str, Any]:
    """Load one URL and return the frame/timeline evidence."""
    context = browser.new_context(viewport=VIEWPORT)
    if theme == "light":
        context.add_init_script(
            """try { localStorage.setItem('argus:theme', JSON.stringify('light')); } catch (e) {}"""
        )
    page = context.new_page()
    if instrument:
        page.add_init_script(INIT_SCRIPT)
    cdp = context.new_cdp_session(page)
    _apply_page_profile(cdp, profile, latency_override)

    worker_events: list[dict[str, Any]] = []
    worker_sessions: list[WorkerSession] = []
    paused_requests: list[dict[str, Any]] = []
    delayed_tiles: list[dict[str, Any]] = []
    tile_pause_samples: list[float] = []
    tile_release_after_base: list[float] = []
    tile_release_base: float | None = None
    command_id = [0]

    def send_to_worker(session_id: str, method: str, params: dict[str, Any] | None = None) -> None:
        command_id[0] += 1
        try:
            cdp.send(
                "Target.sendMessageToTarget",
                {
                    "sessionId": session_id,
                    "message": json.dumps({"id": command_id[0], "method": method, "params": params or {}}),
                },
            )
        except Exception:  # noqa: BLE001 - target may vanish during teardown
            pass

    def on_attached(event: dict[str, Any]) -> None:
        target = event.get("targetInfo") or {}
        session_id = event.get("sessionId")
        if target.get("type") != "worker" or not session_id:
            return
        worker_sessions.append(WorkerSession(session_id, target.get("url", "")))
        # Collect tile requests for the timeline. Network throttling is applied
        # on the page target: a dedicated worker inherits the page's network
        # conditions, while Network.emulateNetworkConditions sent to the worker
        # target alone has no effect on MapLibre's tile fetches (measured).
        send_to_worker(session_id, "Network.enable")
        send_to_worker(session_id, "Network.setCacheDisabled", {"cacheDisabled": True})

    def on_worker_message(event: dict[str, Any]) -> None:
        try:
            message = json.loads(event.get("message", "{}"))
        except ValueError:
            return
        if message.get("method"):
            worker_events.append(message)

    def on_fetch_paused(event: dict[str, Any]) -> None:
        if empty_tiles:
            cdp.send(
                "Fetch.fulfillRequest",
                {
                    "requestId": event["requestId"],
                    "responseCode": 200,
                    "responseHeaders": [
                        {"name": "Access-Control-Allow-Origin", "value": "*"},
                        {
                            "name": "Content-Type",
                            "value": "application/vnd.mapbox-vector-tile",
                        },
                    ],
                    "body": base64.b64encode(b"").decode(),
                },
            )
            return
        if fulfill_tiles is not None:
            body = fulfill_tiles.get(event["request"]["url"])
            if body is None:
                # Unknown tile (should not happen for the fixed initial view):
                # let it through normally instead of stalling the map.
                cdp.send("Fetch.continueRequest", {"requestId": event["requestId"]})
                return
            paused_at = time.time()
            release_at = None
            if tile_release_base is not None:
                release_at = tile_release_base + delay_tiles_ms / 1000.0
            elif not hold_tiles_until_load:
                release_at = paused_at + delay_tiles_ms / 1000.0
            delayed_tiles.append(
                {
                    "event": event,
                    "body": body,
                    "pausedAt": paused_at,
                    "releaseAt": release_at,
                }
            )
            return
        if delay_tiles_ms > 0 or hold_tiles_until_load:
            paused_at = time.time()
            release_at = None
            if tile_release_base is not None:
                release_at = tile_release_base + delay_tiles_ms / 1000.0
            elif not hold_tiles_until_load:
                release_at = paused_at + delay_tiles_ms / 1000.0
            delayed_tiles.append(
                {
                    "event": event,
                    "pausedAt": paused_at,
                    "releaseAt": release_at,
                }
            )
            return
        # Validation-only: hold tile requests open, then fail them at the end.
        paused_requests.append(event)

    cdp.on("Target.attachedToTarget", on_attached)
    cdp.on("Target.receivedMessageFromTarget", on_worker_message)
    cdp.send("Target.setAutoAttach", {"autoAttach": True, "waitForDebuggerOnStart": False, "flatten": False})
    if (
        stall_tiles
        or empty_tiles
        or delay_tiles_ms > 0
        or hold_tiles_until_load
        or fulfill_tiles is not None
    ):
        cdp.on("Fetch.requestPaused", on_fetch_paused)
        cdp.send(
            "Fetch.enable",
            {"patterns": [{"urlPattern": "*planet*/*.pbf", "requestStage": "Request"}]},
        )

    frames: list[dict[str, Any]] = []
    errors: list[str] = []
    metrics: dict[str, float] = {}

    def on_frame(event: dict[str, Any]) -> None:
        meta = event.get("metadata") or {}
        frames.append({"ts": meta.get("timestamp"), "meta": meta, "data": event.get("data", "")})
        try:
            cdp.send("Page.screencastFrameAck", {"sessionId": event["sessionId"]})
        except Exception:  # noqa: BLE001 - a late frame after close is harmless
            pass

    cdp.on("Page.screencastFrame", on_frame)
    page.on(
        "console",
        lambda message: errors.append(message.text) if message.type == "error" else None,
    )
    if screencast:
        cdp.send("Page.enable")
        cdp.send(
            "Page.startScreencast",
            {
                "format": "jpeg",
                "quality": SCREENCAST_QUALITY,
                "maxWidth": SCREENCAST_MAX_WIDTH,
                "maxHeight": SCREENCAST_MAX_HEIGHT,
                "everyNthFrame": 1,
            },
        )
    cdp.send("Performance.enable")

    load_start = _load()
    started = time.time()
    try:
        page.goto(url, wait_until="domcontentloaded", timeout=60_000)
        if hold_tiles_until_load:
            page.wait_for_load_state("load", timeout=20_000)
            tile_release_base = time.time() + 0.05
            for item in delayed_tiles:
                item["releaseAt"] = tile_release_base + delay_tiles_ms / 1000.0
            if delay_tiles_ms == 0 and delayed_tiles:
                # Control: release immediately after load so the only
                # difference from the delayed run is the injected delay.
                for item in list(delayed_tiles):
                    try:
                        body = item.get("body")
                        if body is not None:
                            cdp.send(
                                "Fetch.fulfillRequest",
                                {
                                    "requestId": item["event"]["requestId"],
                                    "responseCode": 200,
                                    "responseHeaders": [
                                        {
                                            "name": "Access-Control-Allow-Origin",
                                            "value": "*",
                                        },
                                        {
                                            "name": "Content-Type",
                                            "value": "application/vnd.mapbox-vector-tile",
                                        },
                                    ],
                                    "body": base64.b64encode(body).decode(),
                                },
                            )
                        else:
                            cdp.send(
                                "Fetch.continueRequest",
                                {"requestId": item["event"]["requestId"]},
                            )
                    finally:
                        released_at = time.time()
                        item["releasedAt"] = released_at
                        tile_release_after_base.append(
                            (released_at - tile_release_base) * 1000.0
                        )
                        delayed_tiles.remove(item)
        deadline = time.time() + wait_ms / 1000.0
        while time.time() < deadline:
            page.wait_for_timeout(25)
            if delayed_tiles:
                now = time.time()
                for item in list(delayed_tiles):
                    release_at = item.get("releaseAt")
                    if release_at is not None and now >= release_at:
                        try:
                            body = item.get("body")
                            if body is not None:
                                cdp.send(
                                    "Fetch.fulfillRequest",
                                    {
                                        "requestId": item["event"]["requestId"],
                                        "responseCode": 200,
                                        "responseHeaders": [
                                            {
                                                "name": "Access-Control-Allow-Origin",
                                                "value": "*",
                                            },
                                            {
                                                "name": "Content-Type",
                                                "value": "application/vnd.mapbox-vector-tile",
                                            },
                                        ],
                                        "body": base64.b64encode(body).decode(),
                                    },
                                )
                            else:
                                cdp.send(
                                    "Fetch.continueRequest",
                                    {"requestId": item["event"]["requestId"]},
                                )
                        finally:
                            released_at = time.time()
                            item["releasedAt"] = released_at
                            if tile_release_base is not None:
                                tile_release_after_base.append(
                                    (released_at - tile_release_base) * 1000.0
                                )
                            else:
                                tile_pause_samples.append(
                                    (released_at - item["pausedAt"]) * 1000.0
                                )
                            delayed_tiles.remove(item)
        data = page.evaluate(
            """() => {
              const navigation = performance.getEntriesByType('navigation')[0];
              const canvas = document.querySelector('canvas.maplibregl-canvas');
              const rect = canvas ? canvas.getBoundingClientRect() : null;
              return {
                marks: window.__marks,
                rectHistory: window.__rectHistory,
                origin: performance.timeOrigin,
                now: performance.now(),
                rect: rect ? {x: rect.x, y: rect.y, w: rect.width, h: rect.height} : null,
                navigation: navigation ? {
                  responseStart: navigation.responseStart,
                  domContentLoaded: navigation.domContentLoadedEventEnd,
                  load: navigation.loadEventEnd,
                } : null,
                resources: performance.getEntriesByType('resource').map((entry) => ({
                  name: entry.name,
                  start: entry.startTime,
                  end: entry.responseEnd,
                  transfer: entry.transferSize,
                  decoded: entry.decodedBodySize,
                  type: entry.initiatorType,
                })),
              };
            }"""
        )
        metrics_data = cdp.send("Performance.getMetrics")
        metrics = {
            item["name"]: item["value"]
            for item in metrics_data.get("metrics", [])
            if item["name"] in ("TaskDuration", "ScriptDuration", "LayoutDuration", "RecalcStyleDuration", "JSHeapUsedSize")
        }
    finally:
        load_end = _load()
        try:
            if screencast:
                cdp.send("Page.stopScreencast")
        except Exception:  # noqa: BLE001 - page may already be gone
            pass
        # Release any held validation requests so the context can close.
        for event in paused_requests + [item["event"] for item in delayed_tiles]:
            try:
                cdp.send(
                    "Fetch.failRequest",
                    {"requestId": event["requestId"], "errorReason": "Aborted"},
                )
            except Exception:  # noqa: BLE001 - ignore teardown races
                pass
        context.close()

    origin = float(data["origin"])
    rect_history = data.get("rectHistory") or []
    tiles = _tile_events(worker_events, origin)

    # Walk the compositor frames once and classify each. Keep the decoded
    # image only for frames we might save.
    frame_rows: list[dict[str, Any]] = []
    images: dict[int, Image.Image] = {}
    visible_ms: float | None = None
    visible_index: int | None = None
    previous_t: float | None = None
    for index, frame in enumerate(frames):
        timestamp = frame.get("ts")
        if timestamp is None:
            continue
        t_ms = timestamp * 1000.0 - origin
        rect = _target_rect(rect_history, t_ms)
        if rect is None:
            continue
        try:
            image = Image.open(io.BytesIO(base64.b64decode(frame["data"]))).convert("RGB")
        except Exception:  # noqa: BLE001 - skip a corrupt frame
            continue
        stats = _classify_frame(image, rect, theme, frame.get("meta") or {})
        if stats is None:
            continue
        row = {
            "index": index,
            "t": round(t_ms, 1),
            "gap": round(t_ms - previous_t, 1) if previous_t is not None else None,
            **stats,
        }
        frame_rows.append(row)
        images[index] = image
        if visible_ms is None and stats["visible"]:
            visible_ms = t_ms
            visible_index = index
        previous_t = t_ms

    # "Settled" needs every grid cell to contain basemap, and all initial tile
    # responses to have finished. This is stricter than merely seeing a tile.
    settled_ms: float | None = None
    settled_index: int | None = None
    last_tile_finish: float | None = None
    if visible_ms is not None:
        initial_tiles = [
            tile
            for tile in tiles
            if tile["start"] is not None and tile["start"] <= visible_ms + 200
        ]
        if initial_tiles and all(tile["end"] is not None for tile in initial_tiles):
            last_tile_finish = max(tile["end"] for tile in initial_tiles)
            for row in frame_rows:
                if (
                    row["t"] >= last_tile_finish + TILE_RENDER_MARGIN_MS
                    and row.get("gridSettled")
                ):
                    settled_ms = row["t"]
                    settled_index = row["index"]
                    break
    if settled_ms is None and visible_ms is not None:
        # Fallback: if all tiles finished before the first classified frame,
        # the first grid-complete frame is still the best "all tiles drawn"
        # evidence even when the finish timestamp is missing.
        for row in frame_rows:
            if row.get("gridSettled"):
                settled_ms = row["t"]
                settled_index = row["index"]
                break

    visible_row = next((row for row in frame_rows if row["index"] == visible_index), None)
    settled_row = next((row for row in frame_rows if row["index"] == settled_index), None)

    tiles_ok = [tile for tile in tiles if tile["end"] is not None and tile["bytes"]]
    tile_bytes = sum(tile["bytes"] for tile in tiles_ok)
    tile_span = None
    if tiles_ok and tiles_ok[0]["start"] is not None:
        last_finish = max(tile["end"] for tile in tiles_ok if tile["end"] is not None)
        tile_span = last_finish - tiles_ok[0]["start"]
    tile_aggregate_mbps = (
        round(tile_bytes * 8.0 / tile_span / 1000.0, 2) if tile_span and tile_span > 0 else None
    )
    tile_rates = []
    for tile in tiles_ok:
        if tile.get("response") is not None and tile.get("duration") is not None:
            body_ms = tile["duration"] - tile["response"]
            if body_ms > 0:
                tile_rates.append(round(tile["bytes"] * 8.0 / body_ms / 1000.0, 2))

    # Save frames requested for validation. Save the frame before the detected
    # one, the detected one, and the settled one; for negative states save the
    # last classified frame.
    saved: list[str] = []
    if save_frames:
        os.makedirs(save_frames, exist_ok=True)
        indices: list[int] = []
        if visible_index is not None:
            earlier = [row["index"] for row in frame_rows if row["index"] < visible_index]
            if earlier:
                indices.append(earlier[-1])
            indices.append(visible_index)
        if settled_index is not None and settled_index not in indices:
            indices.append(settled_index)
        if not indices and frame_rows:
            indices.append(frame_rows[-1]["index"])
        for index in indices:
            image = images.get(index)
            if image is None:
                continue
            path = os.path.join(save_frames, f"{label}-frame-{index:03d}.jpg")
            image.save(path, quality=92)
            saved.append(path)

    frame_gaps = [row["gap"] for row in frame_rows if row["gap"] is not None]
    return {
        "label": label,
        "url": url,
        "theme": theme,
        "load": {"start": load_start, "end": load_end},
        "navigation": data.get("navigation"),
        "resources": _resource_summary(data.get("resources") or []),
        "resourceCount": len(data.get("resources") or []),
        "canvasMs": round((data.get("marks") or {}).get("canvas") or 0.0, 1)
        if (data.get("marks") or {}).get("canvas") is not None
        else None,
        "instrumentOverheadMs": round((data.get("marks") or {}).get("overheadMs") or 0.0, 2),
        "instrumentTicks": (data.get("marks") or {}).get("ticks"),
        "metrics": metrics,
        "visibleMs": round(visible_ms, 1) if visible_ms is not None else None,
        "settledMs": round(settled_ms, 1) if settled_ms is not None else None,
        "visibleFrame": visible_index,
        "settledFrame": settled_index,
        "visibleStats": {
            key: visible_row[key] for key in ("bg", "palette", "gap") if key in visible_row
        }
        if visible_row
        else None,
        "settledStats": {
            key: settled_row[key] for key in ("bg", "palette", "grid") if key in settled_row
        }
        if settled_row
        else None,
        "frameCount": len(frame_rows),
        "frameResolutionMs": visible_row.get("gap") if visible_row else None,
        "medianFrameGapMs": round(statistics.median(frame_gaps), 1) if frame_gaps else None,
        "p90FrameGapMs": _percentile(frame_gaps, 90),
        "tiles": tiles,
        "tileAggregateMbps": tile_aggregate_mbps,
        "tileBodyMbps": tile_rates,
        "tileBytes": tile_bytes,
        "tileDelayAppliedMs": round(statistics.median(tile_pause_samples), 1)
        if tile_pause_samples
        else None,
        "tileDelaySamplesMs": [round(value, 1) for value in tile_pause_samples],
        "tileReleaseAfterLoadMs": round(statistics.median(tile_release_after_base), 1)
        if tile_release_after_base
        else None,
        "tileReleaseAfterLoadSamplesMs": [round(value, 1) for value in tile_release_after_base],
        "visibleAfterLastTileMs": round(visible_ms - last_tile_finish, 1)
        if visible_ms is not None and last_tile_finish is not None
        else None,
        "workerEmulationSent": False,
        "workerThrottle": "page target (dedicated worker inherits page network conditions)",
        "workerTargets": [session.url for session in worker_sessions],
        "errors": errors[:8],
        "savedFrames": saved,
        "wallMs": round((time.time() - started) * 1000.0, 1),
    }


# ---------------------------------------------------------------------------
# Old measurement (kept only for validation comparison)
# ---------------------------------------------------------------------------


def old_visible_once(
    browser: Browser,
    url: str,
    theme: str,
    profile: dict[str, Any],
    timeout_s: float = 20.0,
) -> dict[str, Any]:
    """Reproduce the old first-30-colours canvas screenshot poll."""
    context = browser.new_context(viewport=VIEWPORT)
    if theme == "light":
        context.add_init_script(
            """try { localStorage.setItem('argus:theme', JSON.stringify('light')); } catch (e) {}"""
        )
    page = context.new_page()
    cdp = context.new_cdp_session(page)
    _apply_page_profile(cdp, profile)
    origin = page.evaluate("() => performance.timeOrigin")
    started = time.time()
    page.goto(url, wait_until="domcontentloaded", timeout=60_000)
    canvas = page.locator("canvas.maplibregl-canvas")
    colors = None
    old_ms = None
    page_relative_ms = None
    try:
        canvas.wait_for(timeout=30_000)
        deadline = time.time() + timeout_s
        while time.time() < deadline:
            image = Image.open(io.BytesIO(canvas.screenshot(type="png"))).convert("RGB")
            counts = image.getcolors(maxcolors=1_000_000)
            colors = len(counts) if counts else 0
            if colors > 30:
                old_ms = (time.time() - started) * 1000.0
                page_relative_ms = time.time() * 1000.0 - origin
                break
            page.wait_for_timeout(60)
    except Exception as error:  # noqa: BLE001 - validation should report it
        return {"error": str(error), "oldMs": None, "pageRelativeMs": None, "colors": colors}
    finally:
        context.close()
    return {
        "oldMs": round(old_ms, 1) if old_ms is not None else None,
        "pageRelativeMs": round(page_relative_ms, 1) if page_relative_ms is not None else None,
        "colors": colors,
    }


# ---------------------------------------------------------------------------
# Validation
# ---------------------------------------------------------------------------


def _format_run(run: dict[str, Any]) -> str:
    load = run["load"]["start"]["1m"]
    return (
        f"{run['label']:<14} load1={load:<5} canvas={run['canvasMs']} "
        f"js={run['resources']['mapScript']['end'] if run['resources']['mapScript'] else None} "
        f"style={run['resources']['style']['end'] if run['resources']['style'] else None} "
        f"visible={run['visibleMs']} settled={run['settledMs']} "
        f"frames={run['frameCount']} tileMbps={run['tileAggregateMbps']}"
    )


def validate(browser: Browser, args: argparse.Namespace) -> dict[str, Any]:
    """Prove the detector negative and positive, then compare with the old test."""
    url = args.after
    assert url is not None
    profile = PROFILES[args.validation_profile]
    frames_dir = args.frames_dir
    report: dict[str, Any] = {"url": url, "profile": args.validation_profile, "themes": {}}
    for theme in [item.strip() for item in args.themes.split(",") if item.strip()]:
        theme_dir = os.path.join(frames_dir, f"validate-{theme}") if frames_dir else None
        normal = run_once(
            browser,
            url,
            theme,
            profile,
            wait_ms=args.wait_ms,
            save_frames=theme_dir,
            label="normal",
        )
        print(f"  {theme}: normal done visible={normal['visibleMs']}", flush=True)
        empty_layers = run_once(
            browser,
            url,
            theme,
            profile,
            wait_ms=args.wait_ms,
            empty_tiles=True,
            save_frames=theme_dir,
            label="empty-tiles-data-only",
        )
        print(f"  {theme}: empty-data done visible={empty_layers['visibleMs']}", flush=True)
        empty_none = run_once(
            browser,
            url + ("&" if "?" in url else "?") + "layers=none",
            theme,
            profile,
            wait_ms=args.wait_ms,
            empty_tiles=True,
            save_frames=theme_dir,
            label="empty-tiles-background",
        )
        print(f"  {theme}: empty-background done visible={empty_none['visibleMs']}", flush=True)
        blocked = run_once(
            browser,
            url,
            theme,
            profile,
            wait_ms=min(args.wait_ms, 5000),
            stall_tiles=True,
            save_frames=theme_dir,
            label="blocked-tile-requests",
        )
        print(f"  {theme}: blocked done visible={blocked['visibleMs']}", flush=True)
        # Cache the exact initial-view tile bodies from the normal run, then
        # serve them from Python for the delay test. Network timing (token
        # buckets, shared 10 Mbps link) otherwise changes how long the same
        # delayed download takes and muddies the comparison.
        tile_cache: dict[str, bytes] = {}
        for tile in normal.get("tiles") or []:
            tile_url = tile.get("url")
            if not tile_url or tile_url in tile_cache:
                continue
            body = _fetch_tile_bytes(tile_url)
            if body:
                tile_cache[tile_url] = body
        print(f"  {theme}: tile cache {len(tile_cache)}", flush=True)
        delay_control = run_once(
            browser,
            url,
            theme,
            profile,
            wait_ms=args.wait_ms + 2000,
            hold_tiles_until_load=True,
            delay_tiles_ms=0,
            fulfill_tiles=tile_cache if tile_cache else None,
            save_frames=theme_dir,
            label="delay-control",
        )
        print(f"  {theme}: delay-control done visible={delay_control['visibleMs']}", flush=True)
        delayed = run_once(
            browser,
            url,
            theme,
            profile,
            wait_ms=args.wait_ms + args.validation_delay_ms + 2000,
            hold_tiles_until_load=True,
            delay_tiles_ms=args.validation_delay_ms,
            fulfill_tiles=tile_cache if tile_cache else None,
            save_frames=theme_dir,
            label="delayed",
        )
        print(f"  {theme}: delayed done visible={delayed['visibleMs']}", flush=True)
        old = old_visible_once(browser, url, theme, profile)
        print(f"  {theme}: old done pageRelative={old.get('pageRelativeMs')}", flush=True)
        release_delta = (
            delayed["tileReleaseAfterLoadMs"] - delay_control["tileReleaseAfterLoadMs"]
            if delayed["tileReleaseAfterLoadMs"] is not None
            and delay_control["tileReleaseAfterLoadMs"] is not None
            else None
        )
        checks = {
            "normalSeen": normal["visibleMs"] is not None,
            "emptyTilesDataOnlyNotSeen": empty_layers["visibleMs"] is None,
            "emptyTilesBackgroundNotSeen": empty_none["visibleMs"] is None,
            "blockedTilesNotSeen": blocked["visibleMs"] is None,
            "delayControlSeen": delay_control["visibleMs"] is not None,
            "delayedSeen": delayed["visibleMs"] is not None,
            "delayApplied": (
                delayed["tileReleaseAfterLoadMs"] is not None
                and abs(delayed["tileReleaseAfterLoadMs"] - args.validation_delay_ms)
                <= 100
            ),
            "delayMatches": (
                release_delta is not None
                and abs(release_delta - args.validation_delay_ms)
                <= args.validation_tolerance_ms
                and delayed["visibleMs"] is not None
                and delay_control["visibleMs"] is not None
                and delayed["visibleMs"] > delay_control["visibleMs"]
            ),
        }
        report["themes"][theme] = {
            "profile": args.validation_profile,
            "normal": normal,
            "delayControl": delay_control,
            "emptyTilesDataOnly": empty_layers,
            "emptyTilesBackground": empty_none,
            "blockedTileRequests": blocked,
            "delayed": delayed,
            "old": old,
            "deltaDelayedMs": round(delayed["visibleMs"] - delay_control["visibleMs"], 1)
            if delay_control["visibleMs"] is not None and delayed["visibleMs"] is not None
            else None,
            "releaseDeltaMs": round(release_delta, 1) if release_delta is not None else None,
            "oldMinusNewMs": round(old["pageRelativeMs"] - normal["visibleMs"], 1)
            if old.get("pageRelativeMs") is not None and normal["visibleMs"] is not None
            else None,
            "checks": checks,
            "passed": all(checks.values()),
        }
        print(
            f"validate {theme}: normal={normal['visibleMs']} "
            f"delayControl={delay_control['visibleMs']} delayed={delayed['visibleMs']} "
            f"delta={report['themes'][theme]['deltaDelayedMs']} "
            f"releaseDelta={report['themes'][theme]['releaseDeltaMs']} "
            f"applied={delayed['tileReleaseAfterLoadMs']} "
            f"emptyData={empty_layers['visibleMs']} emptyBg={empty_none['visibleMs']} "
            f"blocked={blocked['visibleMs']} old={old.get('pageRelativeMs')} checks={checks}",
            flush=True,
        )
    return report


# ---------------------------------------------------------------------------
# CLI
# ---------------------------------------------------------------------------


def _parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--baseline", help="baseline server URL")
    parser.add_argument("--after", help="after/tip server URL")
    parser.add_argument("--baseline-dir", help="directory of a built baseline (script starts next start)")
    parser.add_argument("--after-dir", help="directory of a built tip (script starts next start)")
    parser.add_argument("--runs", type=int, default=9, help="runs per build/theme/profile (default 9)")
    parser.add_argument("--profiles", default="slow-1x", help="comma list: fast-1x,fast-4x,slow-1x")
    parser.add_argument("--themes", default="dark", help="comma list: dark,light")
    parser.add_argument("--out", required=True, help="JSON output path")
    parser.add_argument("--wait-ms", type=int, default=9000, help="time to observe each load")
    parser.add_argument("--max-load", type=float, default=_max_load_default(), help="load1 warning threshold")
    parser.add_argument("--frames-dir", help="save selected frames (validation and/or samples)")
    parser.add_argument("--validate", action="store_true", help="run detector validation instead of the timeline")
    parser.add_argument("--validation-profile", default="slow-1x")
    parser.add_argument("--validation-delay-ms", type=int, default=2000)
    parser.add_argument("--validation-tolerance-ms", type=int, default=500)
    parser.add_argument("--compare-old", action="store_true", help="also run the old colour poll per sample")
    parser.add_argument("--quiet", action="store_true")
    return parser.parse_args()


def _run_label(build: str, theme: str, profile: str, index: int) -> str:
    return f"{build}-{theme}-{profile}-{index:02d}"


def main() -> None:
    args = _parse_args()
    servers: list[Server] = []
    baseline_url = args.baseline
    after_url = args.after
    try:
        if args.baseline_dir:
            server = Server(args.baseline_dir, "baseline")
            servers.append(server)
            baseline_url = server.url
        if args.after_dir:
            server = Server(args.after_dir, "after")
            servers.append(server)
            after_url = server.url
        if args.validate:
            if not after_url:
                raise SystemExit("--validate needs --after or --after-dir")
        else:
            if not baseline_url or not after_url:
                raise SystemExit("need --baseline/--baseline-dir and --after/--after-dir")

        cpu = os.cpu_count() or 1
        initial_load = _load()
        print(
            f"load average {initial_load['1m']:.2f} {initial_load['5m']:.2f} {initial_load['15m']:.2f} "
            f"on {cpu} CPUs",
            flush=True,
        )
        if initial_load["1m"] > args.max_load:
            print(
                f"WARNING: load1 {initial_load['1m']:.2f} > {args.max_load:.2f}; "
                "absolute timings are not trustworthy (relative validation only).",
                flush=True,
            )

        with sync_playwright() as playwright:
            browser = playwright.chromium.launch()
            try:
                if args.validate:
                    result = validate(browser, args)
                else:
                    profiles = [item.strip() for item in args.profiles.split(",") if item.strip()]
                    themes = [item.strip() for item in args.themes.split(",") if item.strip()]
                    result = {
                        "createdAt": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
                        "cpuCount": cpu,
                        "maxLoad": args.max_load,
                        "profiles": profiles,
                        "themes": themes,
                        "runs": [],
                        "summary": {},
                    }
                    for profile_name in profiles:
                        profile = PROFILES[profile_name]
                        for theme in themes:
                            summary_key = f"{theme}/{profile_name}"
                            result["summary"][summary_key] = {"baseline": {}, "after": {}}
                            for index in range(args.runs):
                                order = (
                                    [("baseline", baseline_url), ("after", after_url)]
                                    if index % 2 == 0
                                    else [("after", after_url), ("baseline", baseline_url)]
                                )
                                for build, url in order:
                                    run = run_once(
                                        browser,
                                        url,
                                        theme,
                                        profile,
                                        wait_ms=args.wait_ms,
                                        save_frames=args.frames_dir,
                                        label=_run_label(build, theme, profile_name, index),
                                    )
                                    run["build"] = build
                                    run["profile"] = profile_name
                                    if args.compare_old:
                                        run["old"] = old_visible_once(browser, url, theme, profile)
                                    result["runs"].append(run)
                                    print(
                                        _format_run(run)
                                        + (
                                            f" OLD->load-warning"
                                            if run["load"]["start"]["1m"] > args.max_load
                                            else ""
                                        ),
                                        flush=True,
                                    )
                            for build in ("baseline", "after"):
                                values = [
                                    run
                                    for run in result["runs"]
                                    if run["build"] == build
                                    and run["theme"] == theme
                                    and run["profile"] == profile_name
                                ]
                                fields = [
                                    "canvasMs",
                                    "visibleMs",
                                    "settledMs",
                                    "frameResolutionMs",
                                    "medianFrameGapMs",
                                    "tileAggregateMbps",
                                ]
                                result["summary"][summary_key][build] = {
                                    "samples": len(values),
                                    "median": {field: _median(run[field] for run in values) for field in fields},
                                    "range": {
                                        field: [
                                            min(
                                                run[field]
                                                for run in values
                                                if run[field] is not None
                                            ),
                                            max(
                                                run[field]
                                                for run in values
                                                if run[field] is not None
                                            ),
                                        ]
                                        for field in fields
                                        if any(run[field] is not None for run in values)
                                    },
                                    "loadMedian": {
                                        key: _median(run["load"]["start"][key] for run in values)
                                        for key in ("1m", "5m", "15m")
                                    },
                                    "untrustedSamples": sum(
                                        1
                                        for run in values
                                        if run["load"]["start"]["1m"] > args.max_load
                                    ),
                                }
                            print(
                                json.dumps(
                                    {summary_key: result["summary"][summary_key]}, indent=2
                                ),
                                flush=True,
                            )
            finally:
                browser.close()
    finally:
        for server in servers:
            server.close()

    with open(args.out, "w", encoding="utf8") as handle:
        json.dump(result, handle, indent=2)
    print(f"wrote {args.out}", flush=True)


if __name__ == "__main__":
    main()
