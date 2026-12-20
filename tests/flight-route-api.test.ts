import { describe, expect, test } from "bun:test";
import { GET } from "@/app/api/flight-route/route";
import { withFetch } from "./helpers/upstream";

const request = () =>
  new Request("https://example.test/api/flight-route?callsign=SIA555");

describe("/api/flight-route transient failures", () => {
  test("a 5xx from adsbdb followed by a hexdb miss stays an error and no-store", async () => {
    const response = await withFetch(
      async (input) => {
        if (String(input).includes("api.adsbdb.com")) {
          return new Response("down", { status: 503 });
        }
        return new Response("not found", { status: 404 });
      },
      () => GET(request()),
    );

    expect(response.status).toBe(502);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
  });

  test("a 429 from adsbdb is surfaced as 429 and never cached", async () => {
    const response = await withFetch(
      async (input) => {
        if (String(input).includes("api.adsbdb.com")) {
          return new Response("rate limited", { status: 429 });
        }
        return new Response("not found", { status: 404 });
      },
      () => GET(request()),
    );

    expect(response.status).toBe(429);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(response.headers.get("Retry-After")).toBe("60");
  });

  test("a definitive miss is still a cacheable 200 null", async () => {
    const response = await withFetch(
      async () => new Response("not found", { status: 404 }),
      () => GET(request()),
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toBeNull();
    expect(response.headers.get("Cache-Control")).toContain("s-maxage=30");
  });
});
