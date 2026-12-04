# ARGUS

Singapore OSINT command center. Live transport, aviation, weather, cameras, and news on one tactical map.

https://www.argusint.live

[![Next.js](https://img.shields.io/badge/Next.js-16-black?logo=nextdotjs)](https://nextjs.org/)
[![React](https://img.shields.io/badge/React-19-61dafb?logo=react&logoColor=111)](https://react.dev/)
[![MapLibre](https://img.shields.io/badge/MapLibre-6.16-21b8a6)](https://maplibre.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-ready-3178c6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Bun](https://img.shields.io/badge/Bun-1.4-f9f1e1?logo=bun&logoColor=f472b6)](https://bun.sh/)

<img width="1912" height="1197" alt="ARGUS dashboard" src="docs/dashboard.png" />

## Features

### Live Map

- MapLibre dark map centered on Singapore, with toggleable layers for flights, road cameras, bus stops, and MRT.
- Heading-aware airplane markers; MRT line overlays with stations; NParks parks, park connectors, and trails.
- Clickable bus stops (arrival timings) and road cameras (traffic images).

### Sensor Grid

- Air activity, camera, bus coverage, and MRT network counts.
- Quick ON/OFF controls for each map layer.

### Feeds

- LTA: bus stops and live arrivals, traffic cameras, road incidents, carpark and EV charger availability, train service alerts, platform crowd density.
- NEA/data.gov.sg: weather, PSI, air temperature, lightning and heavy-rain alerts (with in-app and background-browser notifications).
- Aviationstack flights with OpenSky fallback; merged Singapore news RSS.
- Intelligence panel digesting disrupted rail, storms, road incidents, and unhealthy PSI.
- Amenity layers (hawkers, malls, gyms, community clubs, pharmacies, hotels, heritage, healthcare, libraries, supermarkets, schools, park photos) as static bundles in `public/*.json`, rebuilt with the `scripts/fetch-*` scripts. See each script for source attribution and licences. After changing any runtime data bundle, run `bun run data:index` to regenerate the amenity/park indexes and the content hashes used in the fetch URLs, then rebuild. (The fetch scripts do not do this automatically.)

## Quick Start

Requires [Bun](https://bun.sh) 1.4 or later.

```bash
git clone https://github.com/sxeptical/ARGUS.git
cd ARGUS
bun install
cp .env.example .env.local
bun run dev
```

Open `http://localhost:3000`.

## API Keys

ARGUS runs with partial data, but works best with:

| Key | Required For |
| --- | --- |
| `LTA_API_KEY` | LTA DataMall: buses, cameras, incidents, carparks, train crowds |
| `AVIATIONSTACK_API_KEY` | Primary flight feed |
| `DATABASE_URL` | Feedback form (Neon Postgres; table via `scripts/sql/feedback.sql`) |

Weather and news use public endpoints and need no keys.

## Commands

```bash
bun run dev       # Local development
bun run build     # Production build
bun run test      # Unit and regression tests
bun run data:index # Regenerate data indexes + content hashes after a data change
bun run verify    # Typecheck, lint, production build, then tests (incl. size guard)
```

## Deploying to Vercel

Import the repo; the Next.js preset needs no extra configuration, and pushes to `master` deploy to production. Set the keys above under Project Settings → Environment Variables. Do not set `ARGUS_TRUST_PROXY_HEADERS` on Vercel — the app already trusts Vercel's own forwarded headers.

## Notes

- Flight direction is best-effort (Aviationstack metadata, else heading relative to Changi).
- The in-memory cache, rate limiter, and flight fallback snapshot are per serverless instance — not durable across Vercel cold starts. Use Redis or edge KV for hard cross-instance limits.
- Flight polling is the main source of API quota pressure.
