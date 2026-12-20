import { afterEach, describe, expect, mock, test } from "bun:test";
import * as realNextServer from "next/server";

// Spy on next/server's after(), defaulting to the real behaviour outside a
// request scope (throw). The mock spreads the real module so any other test
// file sharing this process's module registry still sees the real
// NextResponse/connection exports; only after is replaced, and it throws by
// default exactly like the real one does outside a request.
let afterThrows = true;
const afterCalls: unknown[] = [];
const afterSpy = mock((task: unknown) => {
  afterCalls.push(task);
  if (afterThrows) {
    throw new Error("`after` was called outside a request scope");
  }
});
mock.module("next/server", () => ({ ...realNextServer, after: afterSpy }));

// Imported after the mock is registered so lib/after-response binds the spy.
const { runAfterResponse } = await import("@/lib/after-response");

afterEach(() => {
  afterThrows = true;
  afterCalls.length = 0;
  afterSpy.mockClear();
});

describe("runAfterResponse", () => {
  test("does not throw outside a request scope and keeps the work alive", async () => {
    let settled = false;
    const work = Promise.resolve().then(() => {
      settled = true;
    });

    expect(() => runAfterResponse(work)).not.toThrow();
    await work;
    expect(settled).toBe(true);
    // The work was still offered to after() first; only its throw (no
    // request scope) is swallowed.
    expect(afterSpy).toHaveBeenCalledTimes(1);
    expect(afterCalls).toHaveLength(1);
  });

  test("registers the work with after() inside a request scope", async () => {
    afterThrows = false;
    let resolveWork!: () => void;
    const work = new Promise<void>((resolve) => {
      resolveWork = resolve;
    });
    let settled = false;
    void work.then(() => {
      settled = true;
    });

    runAfterResponse(work);

    // after() received the work (production passes a promise, an accepted
    // AfterTask form) and nothing ran synchronously.
    expect(afterSpy).toHaveBeenCalledTimes(1);
    expect(afterCalls).toHaveLength(1);
    const registered = afterCalls[0] as { then?: unknown };
    expect(typeof registered?.then).toBe("function");
    expect(settled).toBe(false);

    // Driving the registered task to completion runs the work.
    resolveWork();
    await registered;
    await work;
    expect(settled).toBe(true);
  });
});
