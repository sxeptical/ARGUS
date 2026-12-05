import type { NextConfig } from "next";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Next 16 transpiles next.config.ts to CommonJS (its SWC config loader
// evaluates the compiled module from the config directory, so __dirname is
// that directory; Bun likewise provides __dirname). If this file is ever
// loaded as native ESM instead, __dirname is undefined and import.meta.url
// identifies the real config location. Either way the loader below must not
// depend on process.cwd(), which need not be the project root.
const configDir =
  typeof __dirname !== "undefined"
    ? __dirname
    : path.dirname(fileURLToPath(import.meta.url));

// Content-Security-Policy is set per request in proxy.ts (nonce-based, so Next
// can nonce its inline bootstrap scripts). The other headers below are static
// and safe to apply to every response. Non-document responses (API routes,
// _next/static, and public assets such as the *.json data bundles and the
// MapLibre worker) are excluded from the proxy matcher: CSP only governs
// documents, so those responses do not need a policy.
const securityHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  {
    key: "Strict-Transport-Security",
    value: "max-age=63072000; includeSubDomains; preload",
  },
  {
    key: "Permissions-Policy",
    // The map's GeolocateControl asks the browser for same-origin
    // geolocation; everything else stays disabled.
    value: "geolocation=(self), microphone=(), camera=()",
  },
];

const nextConfig: NextConfig = {
  poweredByHeader: false,
  // Next.js 16 blocks dev-only resources for cross-origin hosts by default.
  // Allow the loopback hosts used for local tooling and the managed preview
  // tunnel (any subdomain) so the dashboard hydrates there in development.
  allowedDevOrigins: [
    "127.0.0.1",
    "localhost",
    "*.preview.usehoplite.com",
  ],
  turbopack: {
    rules: {
      // MapLibre's default worker URL is built with import.meta.url, which
      // makes Turbopack emit the package's dev/prod modules and workers as
      // static media (~5.3 MB). The app always sets its own public worker URL,
      // so strip only that default-URL construction at build time.
      "*.mjs": {
        condition: {
          path: /node_modules[\\/]maplibre-gl[\\/]dist[\\/]maplibre-gl(?:-dev)?\.mjs$/,
        },
        loaders: [path.resolve(configDir, "scripts/maplibre-worker-url-loader.cjs")],
        as: "*.js",
      },
    },
  },
  images: {
    // Disabled because camera images are dynamic external URLs from LTA;
    // unoptimized avoids Next.js image processing overhead and cost on Vercel.
    unoptimized: true,
    remotePatterns: [
      {
        protocol: "https",
        hostname: "images.data.gov.sg",
      },
      {
        protocol: "https",
        hostname: "datamall2.mytransport.sg",
      },
      {
        // LTA traffic camera images are served from this S3 bucket.
        protocol: "https",
        hostname: "dm-traffic-camera-itsc.s3.ap-southeast-1.amazonaws.com",
      },
      // Mall / hawker centre photos (Wikimedia Commons, NEA).
      { protocol: "https", hostname: "thumb.wikimedia.org" },
      { protocol: "https", hostname: "upload.wikimedia.org" },
      { protocol: "https", hostname: "www.nea.gov.sg" },
    ],
  },
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: securityHeaders,
      },
    ];
  },
};

export default nextConfig;
