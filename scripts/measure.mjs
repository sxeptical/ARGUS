#!/usr/bin/env node
/**
 * Reproducible production measurement for the ARGUS dashboard.
 *
 * Usage:
 *   node scripts/measure.mjs [output.json]
 *
 * Run `bun run build` first. The script never modifies application source.
 * It measures build output sizes, first-load JS from Next's route bundle stats,
 * and live latency against a production `next start` server.
 *
 * Environment knobs:
 *   MEASURE_HOME_N=20       requests to `/` (first is cold, rest warm)
 *   MEASURE_API_N=3         requests per /api/* route
 *   MEASURE_BROWSER=0       skip the optional Playwright (Python) page metrics
 *   MEASURE_PORT=3457       preferred port (falls back to an ephemeral port)
 *   MEASURE_BUILD_MS=...    build wall time to record in the JSON
 *
 * gzip bytes are the sum of each file compressed independently at level 9,
 * which approximates transfer size per response (not one concatenated stream).
 */

import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { createServer, connect } from "node:net";
import os from "node:os";
import { performance } from "node:perf_hooks";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const NEXT_BIN = path.join(ROOT, "node_modules/next/dist/bin/next");
const BUILD_ID_PATH = path.join(ROOT, ".next/BUILD_ID");
const STATIC_DIR = path.join(ROOT, ".next/static");
const SERVER_DIR = path.join(ROOT, ".next/server");
const PUBLIC_DIR = path.join(ROOT, "public");
const ROUTE_STATS_PATH = path.join(ROOT, ".next/diagnostics/route-bundle-stats.json");

const OUTPUT_PATH = process.argv[2] ? path.resolve(process.argv[2]) : null;
const HOME_N = positiveInt(process.env.MEASURE_HOME_N, 20);
const API_N = positiveInt(process.env.MEASURE_API_N, 3);
const HOME_TIMEOUT_MS = 15_000;
const API_TIMEOUT_MS = 20_000;
const BROWSER_ENABLED = process.env.MEASURE_BROWSER !== "0";
const PREFERRED_PORT = positiveInt(process.env.MEASURE_PORT, 3457);
const GZIP_LEVEL = 9;

const API_QUERIES = {
  "/api/bus-arrivals": "?stopId=83121",
  "/api/bus-routes": "?serviceNo=12",
  "/api/flight-route": "?callsign=SIA123",
};

function positiveInt(value, fallback) {
  const parsed = Number.parseInt(value ?? "", 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function fail(message) {
  console.error(`measure: ${message}`);
  process.exit(1);
}

if (!existsSync(BUILD_ID_PATH)) {
  fail("no .next/BUILD_ID found; run `bun run build` before measuring");
}
if (!existsSync(NEXT_BIN)) {
  fail("next CLI not found; run `bun install` first");
}

const BUILD_ID = readFileSync(BUILD_ID_PATH, "utf8").trim();
const pkg = JSON.parse(readFileSync(path.join(ROOT, "package.json"), "utf8"));

function walkFiles(dir) {
  const out = [];
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkFiles(full));
    } else if (entry.isFile()) {
      out.push(full);
    } else if (entry.isSymbolicLink()) {
      try {
        if (statSync(full).isFile()) out.push(full);
      } catch {
        // Broken symlink: not shipped.
      }
    }
  }
  return out;
}

function relativePath(file) {
  return path.relative(ROOT, file).split(path.sep).join("/");
}

function round(value, digits = 2) {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function median(values) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

function summaryOf(stats) {
  return {
    files: stats.length,
    rawBytes: stats.reduce((sum, file) => sum + file.rawBytes, 0),
    gzipBytes: stats.reduce((sum, file) => sum + file.gzipBytes, 0),
  };
}

function gzipStats(files, { top = 0 } = {}) {
  const stats = files.map((file) => {
    const bytes = readFileSync(file);
    return {
      path: relativePath(file),
      rawBytes: bytes.length,
      gzipBytes: gzipSync(bytes, { level: GZIP_LEVEL }).length,
    };
  });
  stats.sort((a, b) => b.rawBytes - a.rawBytes);
  const result = { ...summaryOf(stats), gzipLevel: GZIP_LEVEL };
  if (top > 0) result.top = stats.slice(0, top);
  return result;
}

function rawStats(files) {
  return {
    files: files.length,
    rawBytes: files.reduce((sum, file) => sum + statSync(file).size, 0),
  };
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes)) return "n/a";
  const units = ["B", "KiB", "MiB", "GiB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${round(value, 2)} ${units[unit]}`;
}

function shellLines(command, args) {
  const result = spawnSync(command, args, { cwd: ROOT, encoding: "utf8" });
  return result.status === 0 ? result.stdout.trim().split("\n") : [];
}

function gitMetadata() {
  const [commit] = shellLines("git", ["rev-parse", "HEAD"]);
  const [branch] = shellLines("git", ["branch", "--show-current"]);
  return { commit: commit || null, branch: branch || null };
}

function collectStatic() {
  const files = walkFiles(STATIC_DIR);
  const jsFiles = files.filter((file) => file.endsWith(".js"));
  const moduleFiles = files.filter((file) => file.endsWith(".mjs"));
  const cssFiles = files.filter((file) => file.endsWith(".css"));

  const js = gzipStats(jsFiles);
  const modules = gzipStats(moduleFiles, { top: 5 });
  const css = gzipStats(cssFiles, { top: 5 });
  const combined = gzipStats([...jsFiles, ...moduleFiles]);
  const allJs = jsFiles
    .map((file) => {
      const bytes = readFileSync(file);
      return {
        path: relativePath(file),
        rawBytes: bytes.length,
        gzipBytes: gzipSync(bytes, { level: GZIP_LEVEL }).length,
      };
    })
    .sort((a, b) => b.rawBytes - a.rawBytes);

  return {
    js,
    modules,
    css,
    clientJsAll: {
      ...combined,
      note: ".js + .mjs under .next/static (Turbopack also emits runtime .mjs modules)",
    },
    topChunks: allJs.slice(0, 15),
  };
}

function collectFirstLoadJs() {
  if (!existsSync(ROUTE_STATS_PATH)) {
    return { available: false, reason: "missing .next/diagnostics/route-bundle-stats.json" };
  }
  const stats = JSON.parse(readFileSync(ROUTE_STATS_PATH, "utf8"));
  return {
    available: true,
    source: relativePath(ROUTE_STATS_PATH),
    routes: stats.map((route) => {
      const chunks = route.firstLoadChunkPaths
        .map((chunkPath) => path.resolve(ROOT, chunkPath))
        .filter((chunkPath) => existsSync(chunkPath))
        .map((chunkPath) => {
          const bytes = readFileSync(chunkPath);
          return {
            path: relativePath(chunkPath),
            rawBytes: bytes.length,
            gzipBytes: gzipSync(bytes, { level: GZIP_LEVEL }).length,
          };
        });
      return {
        route: route.route,
        emittedRawBytes: route.firstLoadUncompressedJsBytes,
        measuredRawBytes: chunks.reduce((sum, chunk) => sum + chunk.rawBytes, 0),
        gzipBytes: chunks.reduce((sum, chunk) => sum + chunk.gzipBytes, 0),
        chunkCount: chunks.length,
        chunks,
      };
    }),
    note: "Next 16 emits first-load stats only for document routes with client chunks.",
  };
}

function collectPublic() {
  return gzipStats(walkFiles(PUBLIC_DIR), { top: 15 });
}

function collectServer() {
  return rawStats(walkFiles(SERVER_DIR));
}

function findFreePort(preferred) {
  return new Promise((resolve) => {
    const tryPort = (port) =>
      new Promise((done) => {
        const server = createServer();
        server.unref();
        server.once("error", () => done(null));
        server.listen({ port, host: "127.0.0.1" }, () => {
          const actual = server.address().port;
          server.close(() => done(actual));
        });
      });
    tryPort(preferred).then(async (port) => {
      if (port !== null) return resolve(port);
      resolve(await tryPort(0));
    });
  });
}

function waitForExit(child, timeoutMs) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return Promise.resolve(true);
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), timeoutMs);
    child.once("exit", () => {
      clearTimeout(timer);
      resolve(true);
    });
  });
}

let activeChild = null;

function killGroup(child, signal) {
  if (!child || child.exitCode !== null) return;
  try {
    if (process.platform === "win32") child.kill(signal);
    else process.kill(-child.pid, signal);
  } catch {
    try {
      child.kill(signal);
    } catch {
      // Already gone.
    }
  }
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForPort(child, port, timeoutMs, logs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`next start exited early (code ${child.exitCode})\n${logs.slice(-30).join("\n")}`);
    }
    const connected = await new Promise((resolve) => {
      const socket = connect({ port, host: "127.0.0.1" });
      const done = (value) => {
        socket.destroy();
        resolve(value);
      };
      socket.once("connect", () => done(true));
      socket.once("error", () => done(false));
      socket.setTimeout(500, () => done(false));
    });
    if (connected) return;
    await delay(100);
  }
  throw new Error(`next start did not listen on port ${port} within ${timeoutMs}ms`);
}

function httpGet(url, timeoutMs) {
  return new Promise((resolve) => {
    const started = performance.now();
    let firstByteAt = null;
    let bytes = 0;
    const req = httpRequest(
      url,
      {
        agent: false,
        headers: {
          accept: "text/html,application/json;q=0.9,*/*;q=0.8",
          "accept-encoding": "identity",
          connection: "close",
        },
        timeout: timeoutMs,
      },
      (response) => {
        firstByteAt = performance.now();
        response.on("data", (chunk) => {
          bytes += chunk.length;
        });
        response.on("end", () => {
          const finished = performance.now();
          resolve({
            ok: true,
            status: response.statusCode ?? null,
            ttfbMs: round(firstByteAt - started),
            totalMs: round(finished - started),
            bytes,
          });
        });
        response.on("error", (error) => {
          resolve({ ok: false, status: response.statusCode ?? null, error: error.message, bytes });
        });
      },
    );
    req.on("timeout", () => {
      req.destroy(new Error(`timeout after ${timeoutMs}ms`));
    });
    req.on("error", (error) => {
      resolve({
        ok: false,
        status: null,
        error: error.message,
        ttfbMs: firstByteAt === null ? null : round(firstByteAt - started),
        totalMs: round(performance.now() - started),
        bytes,
      });
    });
    req.end();
  });
}

function sampleSummary(samples) {
  const completed = samples.filter((sample) => sample.ok);
  return {
    count: samples.length,
    okCount: completed.length,
    errorCount: samples.length - completed.length,
    ttfbMedianMs: round(median(completed.map((sample) => sample.ttfbMs)) ?? 0),
    totalMedianMs: round(median(completed.map((sample) => sample.totalMs)) ?? 0),
    totalMinMs: completed.length ? round(Math.min(...completed.map((sample) => sample.totalMs))) : null,
    totalMaxMs: completed.length ? round(Math.max(...completed.map((sample) => sample.totalMs))) : null,
    bytesMedian: completed.length ? Math.round(median(completed.map((sample) => sample.bytes)) ?? 0) : null,
  };
}

async function measureHome(baseUrl) {
  const samples = [];
  for (let index = 0; index < HOME_N; index += 1) {
    samples.push({ index, ...(await httpGet(`${baseUrl}/`, HOME_TIMEOUT_MS)) });
  }
  const cold = samples[0];
  const warm = samples.slice(1);
  const warmCompleted = warm.filter((sample) => sample.ok);
  return {
    path: "/",
    requestCount: HOME_N,
    cold,
    warm: sampleSummary(warm),
    all: sampleSummary(samples),
    warmSamples: warmCompleted.slice(0, 5),
    htmlBytes: cold.bytes || sampleSummary(warm).bytesMedian,
  };
}

function discoverApiRoutes() {
  const apiDir = path.join(ROOT, "app/api");
  return walkFiles(apiDir)
    .filter((file) => /[\\/]route\.(?:ts|js)$/.test(file))
    .map((file) => {
      const relative = path.relative(apiDir, file).split(path.sep);
      relative.pop();
      return `/api/${relative.join("/")}`;
    })
    .sort();
}

async function measureApis(baseUrl) {
  const results = [];
  for (const route of discoverApiRoutes()) {
    const query = API_QUERIES[route] ?? "";
    const url = `${baseUrl}${route}${query}`;
    const samples = [];
    for (let index = 0; index < API_N; index += 1) {
      const sample = await httpGet(url, API_TIMEOUT_MS);
      samples.push({ index, ...sample });
    }
    const statusCounts = {};
    for (const sample of samples) {
      const key = sample.status === null ? "error" : String(sample.status);
      statusCounts[key] = (statusCounts[key] ?? 0) + 1;
    }
    const completed = samples.filter((sample) => sample.ok);
    results.push({
      path: route,
      url: url.slice(baseUrl.length),
      query,
      requestCount: samples.length,
      statusCounts,
      firstSample: samples[0],
      ttfbMedianMs: round(median(completed.map((sample) => sample.ttfbMs)) ?? 0),
      totalMedianMs: round(median(completed.map((sample) => sample.totalMs)) ?? 0),
      totalMinMs: completed.length ? round(Math.min(...completed.map((sample) => sample.totalMs))) : null,
      totalMaxMs: completed.length ? round(Math.max(...completed.map((sample) => sample.totalMs))) : null,
      bytesMedian: completed.length ? Math.round(median(completed.map((sample) => sample.bytes)) ?? 0) : null,
      samples,
    });
    await delay(100);
  }
  return results;
}

const BROWSER_PY = `
import json, sys, time
from playwright.sync_api import sync_playwright

url = sys.argv[1]
out = {}
try:
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)
        context = browser.new_context(viewport={"width": 1365, "height": 900})
        page = context.new_page()
        errors = []
        page.on("pageerror", lambda exc: errors.append("pageerror: " + str(exc)))
        def on_console(msg):
            if msg.type == "error":
                errors.append("console: " + msg.text)
        page.on("console", on_console)
        started = time.perf_counter()
        try:
            page.goto(url, wait_until="domcontentloaded", timeout=30000)
            out["wallDomContentLoadedMs"] = round((time.perf_counter() - started) * 1000, 2)
            try:
                page.wait_for_load_state("load", timeout=20000)
                out["wallLoadMs"] = round((time.perf_counter() - started) * 1000, 2)
            except Exception as exc:
                out["loadWaitError"] = str(exc)
                out["wallLoadMs"] = None
        except Exception as exc:
            out["gotoError"] = str(exc)
        page.wait_for_timeout(2000)
        out["metrics"] = page.evaluate("""() => {
            const nav = performance.getEntriesByType("navigation")[0] || {};
            const mem = performance.memory || null;
            const resources = performance.getEntriesByType("resource");
            const byType = {};
            let transfer = 0;
            let decoded = 0;
            for (const resource of resources) {
                const type = resource.initiatorType || "other";
                if (!byType[type]) byType[type] = { count: 0, transferBytes: 0, decodedBodyBytes: 0 };
                byType[type].count += 1;
                byType[type].transferBytes += resource.transferSize || 0;
                byType[type].decodedBodyBytes += resource.decodedBodySize || 0;
                transfer += resource.transferSize || 0;
                decoded += resource.decodedBodySize || 0;
            }
            const topResources = resources
                .map((resource) => ({
                    name: resource.name,
                    type: resource.initiatorType || "other",
                    transferBytes: resource.transferSize || 0,
                    decodedBodyBytes: resource.decodedBodySize || 0,
                    durationMs: Math.round((resource.duration || 0) * 100) / 100
                }))
                .sort((a, b) => b.decodedBodyBytes - a.decodedBodyBytes)
                .slice(0, 15);
            return {
                domContentLoadedMs: nav.domContentLoadedEventEnd ?? null,
                loadEventMs: nav.loadEventEnd ?? null,
                responseStartMs: nav.responseStart ?? null,
                durationMs: nav.duration ?? null,
                navigationTransferBytes: nav.transferSize ?? null,
                navigationDecodedBodyBytes: nav.decodedBodySize ?? null,
                usedJSHeapBytes: mem ? mem.usedJSHeapSize : null,
                totalJSHeapBytes: mem ? mem.totalJSHeapSize : null,
                jsHeapLimitBytes: mem ? mem.jsHeapSizeLimit : null,
                resourceCount: resources.length,
                resourceTransferBytes: transfer,
                resourceDecodedBodyBytes: decoded,
                resourcesByType: byType,
                topResources: topResources
            };
        }""")
        out["consoleErrors"] = errors[:10]
        out["consoleErrorCount"] = len(errors)
        browser.close()
except Exception as exc:
    out["error"] = str(exc)
print(json.dumps(out))
`;

function measureBrowser(url) {
  if (!BROWSER_ENABLED) {
    return { available: false, skipped: "MEASURE_BROWSER=0" };
  }
  const result = spawnSync("python3", ["-c", BROWSER_PY, url], {
    cwd: ROOT,
    encoding: "utf8",
    timeout: 120_000,
    maxBuffer: 20 * 1024 * 1024,
  });
  if (result.error) {
    return { available: false, skipped: `python3/playwright unavailable: ${result.error.message}` };
  }
  if (result.status !== 0) {
    return {
      available: false,
      skipped: `playwright measurement failed (exit ${result.status})`,
      stderr: (result.stderr || "").trim().split("\n").slice(-5),
    };
  }
  const lines = (result.stdout || "").trim().split("\n").filter(Boolean);
  try {
    return { available: true, ...JSON.parse(lines.at(-1)) };
  } catch (error) {
    return { available: false, skipped: `could not parse playwright output: ${error.message}` };
  }
}

async function startServer(port) {
  const logs = [];
  const env = {
    ...process.env,
    NODE_ENV: "production",
    NODE_OPTIONS: [process.env.NODE_OPTIONS, "--network-family-autoselection-attempt-timeout=1000"]
      .filter(Boolean)
      .join(" "),
  };
  const child = spawn(process.execPath, [NEXT_BIN, "start", "-p", String(port)], {
    cwd: ROOT,
    env,
    detached: process.platform !== "win32",
    stdio: ["ignore", "pipe", "pipe"],
  });
  const capture = (chunk) => {
    for (const line of chunk.toString().split("\n")) {
      if (!line.trim()) continue;
      logs.push(line);
      if (logs.length > 200) logs.shift();
    }
  };
  child.stdout.on("data", capture);
  child.stderr.on("data", capture);
  activeChild = child;
  const startedAt = performance.now();
  await waitForPort(child, port, 120_000, logs);
  return { child, logs, startupMs: round(performance.now() - startedAt) };
}

async function stopServer(child) {
  if (!child) return;
  killGroup(child, "SIGTERM");
  const exited = await waitForExit(child, 5_000);
  if (!exited) {
    killGroup(child, "SIGKILL");
    await waitForExit(child, 5_000);
  }
  if (activeChild === child) activeChild = null;
}

function writeResult(result) {
  if (OUTPUT_PATH) {
    mkdirSync(path.dirname(OUTPUT_PATH), { recursive: true });
    writeFileSync(OUTPUT_PATH, `${JSON.stringify(result, null, 2)}\n`);
    console.log(`\nWrote ${relativePath(OUTPUT_PATH)}`);
  } else {
    console.log(JSON.stringify(result, null, 2));
  }
}

function printSummary(result) {
  const { static: staticAssets, firstLoadJs, public: publicAssets, server, runtime } = result;
  console.error("\n=== ARGUS production measurement ===");
  console.error(
    `Client JS (.js): ${formatBytes(staticAssets.js.rawBytes)} raw / ${formatBytes(
      staticAssets.js.gzipBytes,
    )} gzip across ${staticAssets.js.files} files`,
  );
  console.error(
    `Client modules (.mjs): ${formatBytes(staticAssets.modules.rawBytes)} raw / ${formatBytes(
      staticAssets.modules.gzipBytes,
    )} gzip across ${staticAssets.modules.files} files`,
  );
  console.error(
    `Client JS + modules: ${formatBytes(staticAssets.clientJsAll.rawBytes)} raw / ${formatBytes(
      staticAssets.clientJsAll.gzipBytes,
    )} gzip`,
  );
  console.error(
    `CSS: ${formatBytes(staticAssets.css.rawBytes)} raw / ${formatBytes(staticAssets.css.gzipBytes)} gzip`,
  );
  for (const route of firstLoadJs.routes ?? []) {
    console.error(
      `First load ${route.route}: ${formatBytes(route.measuredRawBytes)} raw / ${formatBytes(
        route.gzipBytes,
      )} gzip (${route.chunkCount} chunks)`,
    );
  }
  console.error(
    `public/: ${formatBytes(publicAssets.rawBytes)} raw / ${formatBytes(publicAssets.gzipBytes)} gzip across ${
      publicAssets.files
    } files`,
  );
  console.error(`.next/server: ${formatBytes(server.rawBytes)} raw across ${server.files} files`);
  if (runtime) {
    const warm = runtime.home.warm;
    console.error(
      `GET / cold: TTFB ${runtime.home.cold.ttfbMs ?? "n/a"} ms, total ${
        runtime.home.cold.totalMs ?? "n/a"
      } ms, HTML ${formatBytes(runtime.home.htmlBytes ?? 0)}`,
    );
    console.error(
      `GET / warm (n=${warm.count}): median TTFB ${warm.ttfbMedianMs} ms, median total ${warm.totalMedianMs} ms`,
    );
    const slowest = [...runtime.apis].sort((a, b) => b.totalMedianMs - a.totalMedianMs).slice(0, 5);
    for (const api of slowest) {
      console.error(
        `  ${api.path}: median ${api.totalMedianMs} ms, status ${JSON.stringify(api.statusCounts)}`,
      );
    }
    if (runtime.browser?.available) {
      const metrics = runtime.browser.metrics ?? {};
      console.error(
        `Browser /: DCL ${metrics.domContentLoadedMs} ms, load ${metrics.loadEventMs} ms, JS heap ${formatBytes(
          metrics.usedJSHeapBytes ?? 0,
        )}`,
      );
    } else {
      console.error(`Browser /: skipped (${runtime.browser?.skipped ?? "unavailable"})`);
    }
  }
  console.error("===================================");
}

async function main() {
  const result = {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    app: { name: pkg.name, version: pkg.version, buildId: BUILD_ID, nextVersion: pkg.dependencies?.next },
    git: gitMetadata(),
    environment: {
      node: process.version,
      platform: process.platform,
      arch: process.arch,
      cpu: process.env.MEASURE_CPU ?? os.cpus()[0]?.model ?? null,
      cpuCount: os.cpus().length,
      memoryBytes: os.totalmem(),
    },
    build: {
      durationMs: Number(process.env.MEASURE_BUILD_MS) || null,
      note: "durationMs comes from the build run preceding this measurement",
    },
    static: collectStatic(),
    firstLoadJs: collectFirstLoadJs(),
    public: collectPublic(),
    server: collectServer(),
    runtime: null,
  };

  const port = await findFreePort(PREFERRED_PORT);
  const baseUrl = `http://127.0.0.1:${port}`;
  let server;
  try {
    server = await startServer(port);
    console.error(`next start ready on ${baseUrl} in ${server.startupMs} ms`);

    const home = await measureHome(baseUrl);
    console.error(`measured ${home.requestCount} requests to /`);
    const apis = await measureApis(baseUrl);
    console.error(`measured ${apis.length} api routes x ${API_N} requests`);

    const browser = measureBrowser(`${baseUrl}/`);

    result.runtime = {
      port,
      baseUrl,
      startupMs: server.startupMs,
      home,
      apis,
      browser,
      serverLogTail: server.logs.slice(-20),
    };
  } finally {
    await stopServer(server?.child ?? activeChild);
  }

  writeResult(result);
  printSummary(result);
}

function abort(signal, code) {
  killGroup(activeChild, signal);
  process.exit(code);
}
process.on("SIGINT", () => abort("SIGTERM", 130));
process.on("SIGTERM", () => abort("SIGTERM", 143));
process.on("exit", () => killGroup(activeChild, "SIGTERM"));

main().catch((error) => {
  console.error(error?.stack ?? String(error));
  process.exitCode = 1;
});
