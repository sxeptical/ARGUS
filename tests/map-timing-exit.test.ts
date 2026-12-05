import { afterAll, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";

// Drives scripts/map-timing.py's main() with validate/check_throttle stubbed
// to return canned reports and a fake playwright browser, so no live
// browser or server is needed. PIL/playwright imports are stubbed in the
// driver before the script module is loaded.
const DRIVER = [
  "import sys, types, argparse, importlib.util, os, contextlib",
  "sys.dont_write_bytecode = True",
  "for n in ['PIL', 'PIL.Image', 'playwright', 'playwright.sync_api']:",
  "    sys.modules[n] = types.ModuleType(n)",
  "sa = sys.modules['playwright.sync_api']",
  "sa.Browser = object",
  "sa.CDPSession = object",
  "sa.sync_playwright = lambda: None",
  "spec = importlib.util.spec_from_file_location('map_timing', 'scripts/map-timing.py')",
  "mod = importlib.util.module_from_spec(spec)",
  "sys.modules['map_timing'] = mod",
  "spec.loader.exec_module(mod)",
  "class FakeBrowser:",
  "    def close(self): pass",
  "class FakeChromium:",
  "    def launch(self): return FakeBrowser()",
  "class FakePW:",
  "    chromium = FakeChromium()",
  "@contextlib.contextmanager",
  "def fake_sync_playwright():",
  "    yield FakePW()",
  "mode = os.environ['MAP_TIMING_MODE']",
  "passed = mode.endswith('pass')",
  "report = {'themes': {'dark': {'passed': passed, 'checks': {'x': passed}}}}",
  "if mode.startswith('throttle'):",
  "    mod.check_throttle = lambda b, a: report",
  "    validate_flag, throttle_flag = False, True",
  "else:",
  "    mod.validate = lambda b, a: report",
  "    validate_flag, throttle_flag = True, False",
  "mod.sync_playwright = fake_sync_playwright",
  "def fake_parse():",
  "    return argparse.Namespace(validate=validate_flag, check_throttle=throttle_flag, baseline='http://127.0.0.1:1', after='http://127.0.0.1:1', baseline_dir=None, after_dir=None, baseline_env_file=None, after_env_file=None, out=os.environ['MAP_TIMING_OUT'], max_load=1000000)",
  "mod._parse_args = fake_parse",
  "try:",
  "    mod.main()",
  "    print('EXITCODE 0')",
  "except SystemExit as e:",
  "    print('EXITCODE', e.code)",
].join("\n");

// Create (and later remove) our own scratch dir so a clean checkout
// without tmp/scratch still works.
const scratchRoot = path.join(process.cwd(), "tmp/scratch");
mkdirSync(scratchRoot, { recursive: true });
const testDir = mkdtempSync(path.join(scratchRoot, "map-timing-exit-"));
const outPath = path.join(testDir, "map-timing-exit-out.json");

function runMode(mode: string): number {
  const out = execFileSync("python3", ["-c", DRIVER], {
    encoding: "utf8",
    env: { ...process.env, MAP_TIMING_MODE: mode, MAP_TIMING_OUT: outPath },
  });
  const match = /EXITCODE (\d+)/.exec(out);
  if (!match) throw new Error(`driver gave no exit code: ${out}`);
  return Number(match[1]);
}

afterAll(() => {
  rmSync(testDir, { recursive: true, force: true });
});

describe("map-timing.py --validate/--check-throttle exit codes", () => {
  test("validate exits non-zero when a check fails, still writing its report", () => {
    expect(runMode("validate-fail")).toBe(1);
    expect(existsSync(outPath)).toBe(true);
    const report = JSON.parse(readFileSync(outPath, "utf8")) as {
      themes: Record<string, { passed: boolean; checks: Record<string, boolean> }>;
    };
    expect(report.themes.dark).toEqual({ passed: false, checks: { x: false } });
  });

  test("validate exits 0 when every check passes", () => {
    expect(runMode("validate-pass")).toBe(0);
  });

  test("check-throttle exits non-zero when a check fails", () => {
    expect(runMode("throttle-fail")).toBe(1);
  });
});
