# Design notes - URL Shortener

## Goal

A URL shortener is deceptively simple - "store a mapping" - and the interesting engineering
is everywhere else: how codes are generated, how the redirect path stays fast, how you count
clicks without storing personal data, and how you draw a chart without a chart library.

## Short-code generation: the real tradeoff

Both strategies ship, because neither is universally correct.

| | **Counter** (Snowflake → base62) | **Random** (CSPRNG) |
|---|---|---|
| Uniqueness | Guaranteed by construction | Probabilistic |
| Collision check | **None needed** | Required; retry on hit |
| Code length | Grows with volume | Fixed (7 chars) |
| Enumerable? | **Yes** - `1z` implies `1y`, `20` exist | No |
| Distributed? | Yes, up to 1024 nodes, no coordination | Yes |
| Right for | High volume, public/non-sensitive links | Anything unlisted or semi-private |

The counter is a Snowflake id: **41 bits of millisecond timestamp | 10 bits machine id | 12
bits sequence**. That layout is what allows many nodes to mint unique, time-ordered ids
without talking to each other or to a database. Encoded in base62 it becomes a short,
URL-safe string.

The enumeration property is the thing to be honest about. With sequential codes, anyone can
walk your entire link namespace with a `for` loop. That is fine for a public link shortener
and disqualifying if links are treated as unlisted. Hence: `CODE_STRATEGY` is a config knob,
not a hardcoded decision.

Two robustness details the tests forced out:
- **Sequence overflow.** More than 4096 ids in one millisecond exhausts the 12-bit sequence;
  the generator spins to the next millisecond rather than emit a duplicate.
- **Clock going backwards** (NTP correction) or a clock **before the epoch** both throw
  immediately. The second case was a real bug: a pre-epoch timestamp produced a negative id
  that only exploded later, in base62 encoding, with an unhelpful message.

## 301 vs 302 - why the default is 302

`301 Moved Permanently` is cacheable indefinitely. A browser that sees a 301 may never ask
again - which means:

- **Faster** for repeat visitors (zero network round trips).
- **Your analytics stop** for those visitors, permanently.
- **You cannot change or delete the link.** The redirect is baked into browser caches you
  don't control.

That last point is the killer. Links get edited; links get taken down for abuse. Since a
shortener's product *is* the indirection, giving it up permanently is the wrong default. We
send **302** plus `Cache-Control: no-store` so every click reaches us, and expose `301` as a
config option for links you're certain will never change.

## The LRU cache

Hand-written, `Map` + doubly-linked list:

```
   head (most recent)                              tail (least recent)
     ┌─────┐      ┌─────┐      ┌─────┐      ┌─────┐
null←│  A  │←────→│  B  │←────→│  C  │←────→│  D  │→null
     └─────┘      └─────┘      └─────┘      └─────┘
                                               ↑ evicted first
```

`get` unlinks and relinks at the head; `set` past capacity drops the tail. Both O(1) - pointer
swaps only, no scanning or sorting.

JavaScript's `Map` preserves insertion order, so you *can* build an LRU on `Map` alone by
deleting and re-inserting on access. That is also O(1) amortized and is what I'd write in
production. It is not what's here, because the linked list **is** the lesson - the `Map`
trick hides the mechanism this project exists to show.

Measured in the demo: **99% hit rate** on 400 redirects across 4 links.

## Analytics without storing personal data

Unique-visitor counting needs a stable per-visitor identity. Storing IP addresses gives you
that and also gives you a GDPR problem and a breach liability.

Instead: `visitorHash = SHA256(process_salt || ip || " " || user_agent)`, truncated. The raw
IP is never written anywhere. The salt is per-process, so hashes are not even comparable
across restarts - deliberately limiting how long a visitor can be tracked.

The tradeoffs are real and worth stating:
- Shared NAT (an office, a mobile carrier) collapses many people into one "visitor".
- A browser update changes the UA and creates a "new" visitor.
- It is a **deduplication key**, not an identity. That's the correct amount of power for a
  click counter to have.

Bots are recorded but flagged, and excluded from headline numbers by default. Detection is
deliberately broad - a false positive skews one number, a false negative pollutes every
metric. Roughly a quarter of the demo's simulated traffic is bots, and it's reported
separately rather than silently dropped.

## Drawing charts without a chart library

The dashboard is server-rendered HTML with **inline SVG, no JavaScript, no external
requests**. Everything is computed in TypeScript: scales, tick positions, path `d` strings,
label anchors.

Chart form follows the data's job:
- **Clicks over time** → line chart. Two series (total, unique) share **one axis**, because
  they are the same unit. A dual axis here would be actively misleading.
- **Referrers / countries / browsers / devices** → horizontal bars. Category names are long;
  horizontal bars give them room without rotated text.
- **Headline totals** → stat tiles. Four numbers do not need a chart.

The palette is the validated default from the data-viz method - categorical slots 1 and 2,
run through the validator in **both** modes:

```
light (#2a78d6, #eb6834) - CVD ΔE 24.7, normal-vision ΔE 33.6, contrast ≥3:1 → PASS
dark  (#3987e5, #d95926) - CVD ΔE 26.8, normal-vision ΔE 31.8, contrast ≥3:1 → PASS
```

Dark mode uses **separately chosen steps**, not an inverted filter, and is declared under
both `prefers-color-scheme` and a `data-theme` attribute so a user toggle wins over the OS
setting.

Accessibility, since color alone is never sufficient:
- Two series ⇒ a legend **and** a direct label on each series' final point.
- Every bar and data point carries a `<title>` for native hover tooltips.
- Every chart is followed by a collapsible **data table** with the exact numbers.
- Bars use 4px rounded ends and a 2px gap; grid and axes are recessive; all text uses ink
  tokens rather than series colors.

Referrer strings are attacker-controlled and are HTML-escaped before interpolation - a
shortener dashboard that renders `<img onerror=...>` from a `Referer` header is a stored XSS.

## Security

- **Only `http:` and `https:` targets.** Accepting `javascript:` or `data:` would turn the
  shortener into an XSS and phishing delivery vehicle wearing your domain's reputation.
- **Reserved words** (`api`, `admin`, `stats`, …) can't be claimed as aliases.
- **Link passwords** use scrypt with a lower cost (N=16384) than an account password would:
  a link password is a speed bump against casual access, not a credential, and the redirect
  path has a latency budget.
- **Rate limiting on writes only.** Redirects are the product and must stay fast; link
  *creation* is what gets abused.
- **Soft delete**, so a code is never re-issued to a different target - a re-issued code
  would silently redirect old shared links somewhere new.

## What I skipped

- ⬜ **Real geo data.** Requires a licensed MaxMind-class database - far too large to vendor
  and a runtime dependency doing exactly what this project demonstrates. The `GeoResolver`
  interface is the deliverable; `MockGeoResolver` is deterministic so tests are stable.
- ⬜ **Durable storage.** `MemoryLinkStore` implements `LinkStore`; swapping in SQLite or
  Postgres touches nothing else.
- ⬜ **Link editing** (changing a target after creation) - mechanical CRUD, no new ideas.
- ⬜ **QR codes** - a fun addition but a separate encoding project.

## What production would add

Persistent storage with a read replica for the redirect path; a distributed cache (Redis) so
hit rates survive deploys; click events written to an append-only log and aggregated
asynchronously rather than counted in memory; abuse detection (malware/phishing target
scanning) on creation; and per-user ownership with authentication (see the [Authentication Service](https://github.com/B4bySimba/auth-service)).
