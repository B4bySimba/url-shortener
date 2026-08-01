# 04 — URL Shortener

A URL shortener with two interchangeable short-code strategies, click analytics that never
store an IP address, a **hand-written LRU cache**, and a server-rendered dashboard whose
charts are **inline SVG computed from scratch** — no charting library, no client-side
JavaScript, no external requests.

Zero runtime dependencies.

## Quick start

```bash
pnpm install
pnpm test          # 67 tests
pnpm run example   # creates links, simulates 400 clicks, writes a real dashboard
pnpm start         # service on :3004
```

```bash
# shorten
curl -sX POST localhost:3004/api/links \
  -H 'content-type: application/json' \
  -d '{"target":"https://example.com/a/very/long/article-url"}'
# {"code":"5kXm2","shortUrl":"http://localhost:3004/5kXm2", ... "statsUrl":".../stats/5kXm2"}

# follow it
curl -si localhost:3004/5kXm2 | head -3
# HTTP/1.1 302 Found
# Location: https://example.com/a/very/long/article-url
# Cache-Control: no-store, no-cache, must-revalidate

# analytics
curl -s localhost:3004/api/links/5kXm2/analytics | jq '{totalClicks, uniqueClicks, botClicks}'
```

Real output from `pnpm run example`:

```
1. Creating links — both code strategies
counter strategy: /1ZBnQdW1   (base62 of a Snowflake id — sequential)
random strategy:  /Xk9mQ2p    (CSPRNG — unguessable)

3. Analytics
total clicks (humans): 292
unique visitors:       57
bot clicks (excluded): 108

top referrers:
  news.ycombinator.com     95
  direct                   74
  twitter.com              42

6. LRU cache
hits 400 / misses 4
hit rate: 99.0%
```

## Feature checklist

- ✅ Shorten, redirect, custom aliases, expiry dates, password-protected links, soft delete
- ✅ **Two code strategies**: base62-over-Snowflake counter and collision-safe random — compared below
- ✅ 302 by default with `no-store` (301 available) — the reasoning is the interesting part
- ✅ Click analytics: timestamp, referrer, User-Agent → browser/OS/device, country, unique vs total
- ✅ **Hand-written LRU cache** (Map + doubly-linked list, O(1) get/set/evict) with TTL and stats
- ✅ Analytics JSON API + **server-rendered dashboard with inline SVG charts, no chart library**
- ✅ Charts: validated palette, light **and** dark mode, legend + direct labels, hover tooltips, table fallback
- ✅ Bot filtering (recorded and reported separately, excluded from headline numbers)
- ✅ Rate limiting on the write API with `Retry-After`
- ✅ `javascript:` / `data:` / `file:` targets rejected; reserved aliases blocked; referrer text escaped
- ✅ Graceful shutdown, structured logging, env config, `.env.example`
- ⬜ Real IP→country database — requires a licensed MaxMind-class dataset; the `GeoResolver`
  interface + a deterministic mock ship instead (see design.md)
- ⬜ Durable storage — `MemoryLinkStore` implements `LinkStore`; swap freely
- ⬜ Link editing and QR codes — mechanical / a separate project

## API reference

| Method | Path | Description |
|---|---|---|
| `POST` | `/api/links` | `{target, alias?, password?, expiresAt?, strategy?}` → 201 |
| `GET` | `/api/links` | List links with click counts |
| `GET` | `/api/links/:code` | Link detail |
| `DELETE` | `/api/links/:code` | Soft delete → 204 |
| `GET` | `/api/links/:code/analytics?days=30&bots=true` | Analytics JSON |
| `GET` | `/stats/:code` | Dashboard (HTML) |
| `GET`/`POST` | `/:code` | Redirect (302); `POST` submits a link password |
| `GET` | `/health` | Status + live cache stats |

Errors: `400` invalid target/alias · `401` password required · `404` unknown code ·
`409` alias taken · `410` expired or deleted · `429` rate limited.

**Library** — `LinkService`, `ClickTracker`, `LruCache`, `SnowflakeGenerator`,
`encodeBase62`/`decodeBase62`, `parseUserAgent`, `isBot`, `renderDashboard`.

## How it works

```
GET /:code
   │
   ▼
LruCache.get(code) ──hit──► Link ─┐     Map + doubly-linked list, O(1)
   │ miss                          │
   ▼                               │
LinkStore.get(code) ───────────────┤
   │                               ▼
   │                    checks: deleted? expired? password?
   │                               │
   ▼                               ▼
ClickTracker.record()      302 + Location + no-store
   │  UA → browser/OS/device
   │  IP → country (pluggable)
   │  IP+UA → SHA256 visitorHash   ← the raw IP is never stored
   ▼
aggregate → /stats/:code → inline SVG dashboard
```

### Short-code strategies

| | Counter (Snowflake → base62) | Random (CSPRNG) |
|---|---|---|
| Uniqueness | Guaranteed by construction | Probabilistic |
| Collision check | **None needed** | Required, retries |
| Enumerable? | **Yes** — `1z` implies `1y` exists | No |
| Best for | High volume, public links | Unlisted / semi-private links |

Snowflake layout: `41 bits ms timestamp | 10 bits machine id | 12 bits sequence` — unique and
time-ordered across up to 1024 nodes with **zero coordination**.

Full explanations — the 301-vs-302 argument, the privacy design of visitor hashing, and the
chart methodology — are in [docs/design.md](docs/design.md).

## Design decisions & tradeoffs

- **302, not 301.** A 301 is cached forever: faster, but your analytics stop and you can
  never change or delete the link. Since indirection *is* the product, giving it up
  permanently is the wrong default.
- **Hash visitors, never store IPs.** `SHA256(salt + ip + ua)` with a per-process salt gives
  stable deduplication with no personal data at rest. It's a dedup key, not an identity —
  shared NAT collapses visitors, and that's the right amount of power.
- **The linked list is written out on purpose.** A `Map`-only LRU is also O(1) and is what
  I'd ship — but it hides the mechanism this project exists to demonstrate.
- **Broad bot detection.** A false positive skews one number; a false negative pollutes every
  metric.
- **Charts computed by hand.** Scales, ticks, path strings, and label anchors are all
  TypeScript. One axis for same-unit series; horizontal bars for long labels; stat tiles
  where a chart would add nothing.

## Benchmarks

From `pnpm run example` (400 redirects across 4 links):

| Metric | Value |
|---|---|
| Cache hit rate | **99.0%** (400 hits / 4 misses) |
| Dashboard size | ~19 KB, fully self-contained |
| External requests by the dashboard | **0** |

The cache number is the meaningful one: the redirect path touches the store once per link
and is served from memory thereafter.

## Known limitations

In-memory storage and a per-process cache and rate limiter (nothing is shared across
instances); mock geo data; click aggregation happens in memory rather than from an event log.
See [docs/design.md](docs/design.md) for what a production version would change.

## Dependency justification

**Zero runtime dependencies.** Base62, Snowflake ids, the LRU cache, User-Agent parsing, bot
detection, rate limiting, SVG chart rendering, and the HTTP layer are all hand-written on
`node:http` and `node:crypto`. Dev-only: `typescript`, `tsx`, `@types/node`. Deliberately
**not** used: `nanoid`, `shortid`, `lru-cache`, `ua-parser-js`, `chart.js`/`d3`, `geoip-lite`.
