import { describe, expect, test } from "bun:test";
import nextConfig from "../next.config";

const permissionsPolicy = async (): Promise<string> => {
  const groups = nextConfig.headers ? await nextConfig.headers() : [];
  for (const group of groups) {
    const header = group.headers.find(
      (entry) => entry.key.toLowerCase() === "permissions-policy",
    );
    if (header) return header.value;
  }
  throw new Error("Permissions-Policy header is missing");
};

describe("security headers", () => {
  test("allows same-origin geolocation for the map while keeping other sensors off", async () => {
    const policy = await permissionsPolicy();
    expect(policy).toContain("geolocation=(self)");
    expect(policy).toContain("microphone=()");
    expect(policy).toContain("camera=()");
    expect(policy).not.toContain("geolocation=()");
  });
});
