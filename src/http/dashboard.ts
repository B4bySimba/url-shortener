/**
 * Server-rendered analytics dashboard with hand-built inline SVG charts - no chart library,
 * no client-side JavaScript.
 *
 * Chart choices follow the data's job:
 *   - clicks over time      -> line chart (change over time), two series on ONE axis
 *                              (total and unique are the same unit, so one scale is correct;
 *                               a dual axis would be a lie)
 *   - top referrers / geo   -> horizontal bars (magnitude by identity, long labels)
 *   - headline numbers      -> stat tiles, not a chart
 *
 * Palette is the validated default (see docs/design.md): categorical slots 1 and 2, which
 * clear the CVD, normal-vision, and contrast gates in both light and dark mode. Both modes
 * are explicitly stepped - dark is not an automatic inversion.
 *
 * Accessibility: two series get a legend AND direct labels, so identity is never carried by
 * color alone; every bar and point has a <title> for native hover; a data table follows each
 * chart for screen readers and for anyone who prefers the numbers.
 */

import type { LinkAnalytics, NamedCount, TimeBucket } from "../analytics/clicks.js";
import type { Link } from "../links.js";

/** Escape text for safe HTML/SVG interpolation. Referrers are attacker-controlled input. */
export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

const STYLES = `
:root {
  color-scheme: light;
  --surface-1: #fcfcfb;
  --page: #f9f9f7;
  --text-primary: #0b0b0b;
  --text-secondary: #52514e;
  --muted: #898781;
  --gridline: #e1e0d9;
  --baseline: #c3c2b7;
  --border: rgba(11,11,11,0.10);
  --series-1: #2a78d6;
  --series-2: #eb6834;
}
@media (prefers-color-scheme: dark) {
  :root:where(:not([data-theme="light"])) {
    color-scheme: dark;
    --surface-1: #1a1a19;
    --page: #0d0d0d;
    --text-primary: #ffffff;
    --text-secondary: #c3c2b7;
    --muted: #898781;
    --gridline: #2c2c2a;
    --baseline: #383835;
    --border: rgba(255,255,255,0.10);
    --series-1: #3987e5;
    --series-2: #d95926;
  }
}
:root[data-theme="dark"] {
  color-scheme: dark;
  --surface-1: #1a1a19;
  --page: #0d0d0d;
  --text-primary: #ffffff;
  --text-secondary: #c3c2b7;
  --gridline: #2c2c2a;
  --baseline: #383835;
  --border: rgba(255,255,255,0.10);
  --series-1: #3987e5;
  --series-2: #d95926;
}
* { box-sizing: border-box; }
body {
  margin: 0; padding: 32px 20px;
  background: var(--page); color: var(--text-primary);
  font: 15px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif;
}
.wrap { max-width: 940px; margin: 0 auto; }
h1 { font-size: 22px; margin: 0 0 4px; }
h2 { font-size: 15px; font-weight: 600; margin: 0 0 16px; }
.sub { color: var(--text-secondary); margin: 0 0 24px; font-size: 14px; }
.sub a { color: var(--series-1); }
.card {
  background: var(--surface-1); border: 1px solid var(--border);
  border-radius: 10px; padding: 20px; margin-bottom: 16px;
}
.tiles { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 16px; }
.tile { background: var(--surface-1); border: 1px solid var(--border); border-radius: 10px; padding: 16px 18px; }
.tile .label { font-size: 12px; color: var(--muted); text-transform: uppercase; letter-spacing: .04em; }
.tile .value { font-size: 30px; font-weight: 600; margin-top: 4px; }
.two { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; }
@media (max-width: 720px) { .two { grid-template-columns: 1fr; } }
.legend { display: flex; gap: 16px; margin-bottom: 8px; font-size: 13px; color: var(--text-secondary); }
.legend span { display: inline-flex; align-items: center; gap: 6px; }
.swatch { width: 10px; height: 10px; border-radius: 2px; display: inline-block; }
.scroll { overflow-x: auto; }
svg { display: block; max-width: 100%; }
svg .bar:hover, svg .dot:hover { opacity: .78; }
table { width: 100%; border-collapse: collapse; font-size: 13px; margin-top: 12px; }
th, td { text-align: left; padding: 6px 8px; border-bottom: 1px solid var(--gridline); }
th { color: var(--muted); font-weight: 500; }
td.num { text-align: right; font-variant-numeric: tabular-nums; }
.empty { color: var(--muted); font-size: 14px; padding: 12px 0; }
details { margin-top: 10px; }
summary { cursor: pointer; color: var(--text-secondary); font-size: 13px; }
`;

export function renderDashboard(link: Link, analytics: LinkAnalytics, baseUrl: string): string {
  const shortUrl = `${baseUrl}/${link.code}`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Analytics - /${escapeHtml(link.code)}</title>
<style>${STYLES}</style>
</head>
<body>
<div class="wrap">
  <h1>/${escapeHtml(link.code)}</h1>
  <p class="sub">
    <a href="${escapeHtml(shortUrl)}">${escapeHtml(shortUrl)}</a>
    &rarr; ${escapeHtml(truncate(link.target, 70))}
    ${link.expiresAt ? `<br>Expires ${escapeHtml(new Date(link.expiresAt).toISOString())}` : ""}
    ${link.deletedAt ? "<br><strong>This link has been deleted.</strong>" : ""}
  </p>

  <div class="tiles">
    ${tile("Total clicks", analytics.totalClicks.toLocaleString())}
    ${tile("Unique visitors", analytics.uniqueClicks.toLocaleString())}
    ${tile("Bot clicks", analytics.botClicks.toLocaleString())}
    ${tile("Last click", analytics.lastClickedAt ? relativeTime(analytics.lastClickedAt) : "never")}
  </div>

  <div class="card" style="margin-top:16px">
    <h2>Clicks over time (last ${analytics.clicksOverTime.length} days)</h2>
    ${lineChart(analytics.clicksOverTime)}
  </div>

  <div class="two">
    <div class="card">
      <h2>Top referrers</h2>
      ${barChart(analytics.topReferrers, "Referrer")}
    </div>
    <div class="card">
      <h2>Countries</h2>
      ${barChart(analytics.countries, "Country")}
    </div>
  </div>

  <div class="two">
    <div class="card">
      <h2>Browsers</h2>
      ${barChart(analytics.browsers, "Browser")}
    </div>
    <div class="card">
      <h2>Devices</h2>
      ${barChart(analytics.devices, "Device")}
    </div>
  </div>
</div>
</body>
</html>`;
}

function tile(label: string, value: string): string {
  return `<div class="tile"><div class="label">${escapeHtml(label)}</div><div class="value">${escapeHtml(value)}</div></div>`;
}

/**
 * Two-series line chart on a single shared axis. Marks: 2px strokes, 8px hover targets,
 * a legend plus a direct label at the final point of each series.
 */
export function lineChart(buckets: TimeBucket[]): string {
  if (buckets.length === 0 || buckets.every((b) => b.clicks === 0)) {
    return `<p class="empty">No clicks recorded yet.</p>`;
  }

  const W = 860;
  const H = 240;
  const pad = { top: 16, right: 64, bottom: 28, left: 44 };
  const plotW = W - pad.left - pad.right;
  const plotH = H - pad.top - pad.bottom;

  const maxValue = Math.max(1, ...buckets.map((b) => b.clicks));
  const yMax = niceCeiling(maxValue);
  const x = (i: number) =>
    pad.left + (buckets.length === 1 ? plotW / 2 : (i / (buckets.length - 1)) * plotW);
  const y = (v: number) => pad.top + plotH - (v / yMax) * plotH;

  const ticks = [0, yMax / 2, yMax];
  const grid = ticks
    .map(
      (t) =>
        `<line x1="${pad.left}" y1="${y(t).toFixed(1)}" x2="${pad.left + plotW}" y2="${y(t).toFixed(1)}" stroke="var(--gridline)" stroke-width="1"/>` +
        `<text x="${pad.left - 8}" y="${(y(t) + 4).toFixed(1)}" text-anchor="end" font-size="11" fill="var(--muted)">${t}</text>`,
    )
    .join("");

  const path = (key: "clicks" | "unique") =>
    buckets.map((b, i) => `${i === 0 ? "M" : "L"}${x(i).toFixed(1)},${y(b[key]).toFixed(1)}`).join(" ");

  // Date labels: first, middle, last only - a label per day would collide.
  const labelIdx = [...new Set([0, Math.floor((buckets.length - 1) / 2), buckets.length - 1])];
  const xLabels = labelIdx
    .map((i) => {
      const b = buckets[i] as TimeBucket;
      const anchor = i === 0 ? "start" : i === buckets.length - 1 ? "end" : "middle";
      return `<text x="${x(i).toFixed(1)}" y="${H - 8}" text-anchor="${anchor}" font-size="11" fill="var(--muted)">${escapeHtml(b.date.slice(5))}</text>`;
    })
    .join("");

  // Invisible wide hover targets give every point an 8px+ hit area with a native tooltip.
  const hotspots = buckets
    .map(
      (b, i) =>
        `<circle class="dot" cx="${x(i).toFixed(1)}" cy="${y(b.clicks).toFixed(1)}" r="9" fill="transparent">` +
        `<title>${escapeHtml(b.date)}: ${b.clicks} clicks, ${b.unique} unique</title></circle>`,
    )
    .join("");

  const last = buckets[buckets.length - 1] as TimeBucket;
  const lastX = x(buckets.length - 1);

  return `
<div class="legend">
  <span><i class="swatch" style="background:var(--series-1)"></i>Total clicks</span>
  <span><i class="swatch" style="background:var(--series-2)"></i>Unique visitors</span>
</div>
<div class="scroll">
<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Clicks over time">
  ${grid}
  <line x1="${pad.left}" y1="${pad.top + plotH}" x2="${pad.left + plotW}" y2="${pad.top + plotH}" stroke="var(--baseline)" stroke-width="1"/>
  <path d="${path("clicks")}" fill="none" stroke="var(--series-1)" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>
  <path d="${path("unique")}" fill="none" stroke="var(--series-2)" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>
  <text x="${(lastX + 8).toFixed(1)}" y="${(y(last.clicks) + 4).toFixed(1)}" font-size="11" fill="var(--text-secondary)">${last.clicks} total</text>
  <text x="${(lastX + 8).toFixed(1)}" y="${(y(last.unique) + 4).toFixed(1)}" font-size="11" fill="var(--text-secondary)">${last.unique} uniq</text>
  ${xLabels}
  ${hotspots}
</svg>
</div>
${dataTable(["Date", "Clicks", "Unique"], buckets.filter((b) => b.clicks > 0).map((b) => [b.date, String(b.clicks), String(b.unique)]))}`;
}

/**
 * Horizontal bars - the right form when categories have long names. Single series, so no
 * legend (the heading names it); every bar is directly labeled with its value.
 */
export function barChart(items: NamedCount[], label: string): string {
  if (items.length === 0) return `<p class="empty">No data yet.</p>`;

  const rowH = 26;
  const gap = 2; // 2px surface gap between adjacent fills
  const W = 420;
  const labelW = 120;
  const valueW = 44;
  const H = items.length * rowH;
  const trackW = W - labelW - valueW;
  const max = Math.max(...items.map((i) => i.count), 1);

  const bars = items
    .map((item, i) => {
      const width = Math.max(2, (item.count / max) * trackW);
      const y = i * rowH;
      return (
        `<text x="${labelW - 8}" y="${y + rowH / 2 + 4}" text-anchor="end" font-size="12" fill="var(--text-secondary)">${escapeHtml(truncate(item.name, 18))}</text>` +
        `<rect class="bar" x="${labelW}" y="${y + gap}" width="${width.toFixed(1)}" height="${rowH - gap * 2}" rx="4" fill="var(--series-1)">` +
        `<title>${escapeHtml(item.name)}: ${item.count}</title></rect>` +
        `<text x="${labelW + width + 8}" y="${y + rowH / 2 + 4}" font-size="12" fill="var(--text-secondary)">${item.count}</text>`
      );
    })
    .join("");

  return `<div class="scroll">
<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${escapeHtml(label)} breakdown">${bars}</svg>
</div>
${dataTable([label, "Clicks"], items.map((i) => [i.name, String(i.count)]))}`;
}

/** Every chart ships a table view - the accessibility fallback and the precise numbers. */
function dataTable(headers: string[], rows: string[][]): string {
  if (rows.length === 0) return "";
  const head = headers
    .map((h, i) => `<th${i > 0 ? ' class="num"' : ""}>${escapeHtml(h)}</th>`)
    .join("");
  const body = rows
    .map(
      (r) =>
        `<tr>${r.map((c, i) => `<td${i > 0 ? ' class="num"' : ""}>${escapeHtml(c)}</td>`).join("")}</tr>`,
    )
    .join("");
  return `<details><summary>View as table</summary><table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></details>`;
}

/** Round an axis maximum up to a readable value so ticks are whole numbers. */
function niceCeiling(value: number): number {
  if (value <= 5) return 5;
  const magnitude = 10 ** Math.floor(Math.log10(value));
  return Math.ceil(value / magnitude) * magnitude;
}

function truncate(text: string, max: number): string {
  return text.length <= max ? text : text.slice(0, max - 1) + "…";
}

function relativeTime(iso: string): string {
  const diff = Date.now() - new Date(iso).getTime();
  const minutes = Math.floor(diff / 60000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

/** The password prompt shown when a protected link is requested without credentials. */
export function renderPasswordPrompt(code: string, wrong: boolean): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Password required</title><style>${STYLES}
form { display: flex; gap: 8px; margin-top: 12px; }
input { flex: 1; padding: 8px 10px; border: 1px solid var(--border); border-radius: 6px;
        background: var(--page); color: var(--text-primary); font: inherit; }
button { padding: 8px 16px; border: 0; border-radius: 6px; background: var(--series-1);
         color: #fff; font: inherit; cursor: pointer; }
</style></head>
<body><div class="wrap" style="max-width:420px">
  <div class="card">
    <h2>This link is password protected</h2>
    ${wrong ? `<p class="sub" style="margin:0 0 8px">Incorrect password. Try again.</p>` : ""}
    <form method="POST" action="/${escapeHtml(code)}">
      <input type="password" name="password" placeholder="Password" autofocus required>
      <button type="submit">Open</button>
    </form>
  </div>
</div></body></html>`;
}
