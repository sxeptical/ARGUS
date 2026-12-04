import { describe, expect, test } from "bun:test";
import { runAfterResponse } from "@/lib/after-response";

describe("runAfterResponse", () => {
  test("does not throw outside a request scope and keeps the work alive", async () => {
    let settled = false;
    const work = Promise.resolve().then(() => {
      settled = true;
    });

    expect(() => runAfterResponse(work)).not.toThrow();
    await work;
    expect(settled).toBe(true);
  });
});
