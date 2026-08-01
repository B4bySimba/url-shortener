/**
 * End-to-end demo: boots the server, creates links with both code strategies, simulates a
 * few hundred realistic clicks, prints the analytics, and writes the rendered dashboard to
 * a file you can open in a browser.
 *
 * Run: pnpm run example
 */

import { promises as fs } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../src/config.js";
import { createApp } from "../src/http/server.js";
import { makeLogger } from "../src/logger.js";

const AGENTS = [
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15",
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.1 Mobile/15E148 Safari/604.1",
  "Mozilla/5.0 (X11; Linux x86_64; rv:121.0) Gecko/20100101 Firefox/121.0",
  "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36",
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36 Edg/120.0.0.0",
  "Googlebot/2.1 (+http://www.google.com/bot.html)",
  "facebookexternalhit/1.1",
];

const REFERRERS = [
  "https://news.ycombinator.com/item?id=39",
  "https://news.ycombinator.com/",
  "https://www.google.com/search?q=x",
  "https://twitter.com/someone/status/1",
  "https://www.reddit.com/r/programming/",
  undefined,
  undefined,
];

const out = (s = "") => process.stdout.write(s + "\n");
const rule = (t: string) => out(`\n${"─".repeat(72)}\n${t}\n${"─".repeat(72)}`);
const pick = <T>(xs: T[]): T => xs[Math.floor(Math.random() * xs.length)] as T;

async function main(): Promise<void> {
  const app = createApp(
    loadConfig({ port: 0, host: "127.0.0.1", logLevel: "silent", rateLimitMax: 100_000 }),
    makeLogger("silent"),
  );
  const port = await app.listen();
  const base = `http://127.0.0.1:${port}`;

  const create = async (body: unknown): Promise<Record<string, string>> =>
    (await (
      await fetch(`${base}/api/links`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      })
    ).json()) as Record<string, string>;

  rule("1. Creating links — both code strategies");
  const counter = await create({ target: "https://example.com/blog/how-url-shorteners-work" });
  const random = await create({ target: "https://example.com/random", strategy: "random" });
  const custom = await create({ target: "https://example.com/docs", alias: "docs" });
  const secret = await create({ target: "https://example.com/private", password: "hunter2" });

  out(`counter strategy: /${counter["code"]}   (base62 of a Snowflake id — sequential)`);
  out(`random strategy:  /${random["code"]}   (CSPRNG — unguessable)`);
  out(`custom alias:     /${custom["code"]}`);
  out(`protected:        /${secret["code"]}   (password required)`);

  rule("2. Simulating 400 clicks over 30 days");
  const code = counter["code"] as string;
  for (let i = 0; i < 400; i++) {
    const ip = `203.0.113.${Math.floor(Math.random() * 60)}`;
    const referrer = pick(REFERRERS);
    await fetch(`${base}/${code}`, {
      redirect: "manual",
      headers: {
        "user-agent": pick(AGENTS),
        "x-forwarded-for": ip,
        ...(referrer ? { referer: referrer } : {}),
      },
    });
  }
  out("done.");

  rule("3. Analytics");
  const stats = (await (await fetch(`${base}/api/links/${code}/analytics?days=30`)).json()) as {
    totalClicks: number;
    uniqueClicks: number;
    botClicks: number;
    topReferrers: Array<{ name: string; count: number }>;
    countries: Array<{ name: string; count: number }>;
    browsers: Array<{ name: string; count: number }>;
    devices: Array<{ name: string; count: number }>;
  };

  out(`total clicks (humans): ${stats.totalClicks}`);
  out(`unique visitors:       ${stats.uniqueClicks}`);
  out(`bot clicks (excluded): ${stats.botClicks}`);
  out("\ntop referrers:");
  for (const r of stats.topReferrers.slice(0, 5)) out(`  ${r.name.padEnd(24)} ${r.count}`);
  out("\ncountries:");
  for (const c of stats.countries.slice(0, 5)) out(`  ${c.name.padEnd(24)} ${c.count}`);
  out("\nbrowsers:");
  for (const b of stats.browsers) out(`  ${b.name.padEnd(24)} ${b.count}`);
  out("\ndevices:");
  for (const d of stats.devices) out(`  ${d.name.padEnd(24)} ${d.count}`);

  rule("4. Password-protected link");
  const denied = await fetch(`${base}/${secret["code"]}`, { redirect: "manual" });
  out(`without password: ${denied.status} ${denied.status === 401 ? "(password required)" : ""}`);
  const allowed = await fetch(`${base}/${secret["code"]}?password=hunter2`, { redirect: "manual" });
  out(`with password:    ${allowed.status} -> ${allowed.headers.get("location")}`);

  rule("5. Expiry and soft delete");
  const expiring = await create({ target: "https://example.com/gone", expiresAt: Date.now() + 50 });
  await new Promise((r) => setTimeout(r, 80));
  out(`expired link:     ${(await fetch(`${base}/${expiring["code"]}`, { redirect: "manual" })).status} (410 Gone)`);

  await fetch(`${base}/api/links/${custom["code"]}`, { method: "DELETE" });
  out(`soft-deleted:     ${(await fetch(`${base}/docs`, { redirect: "manual" })).status} (410 Gone, code never reused)`);

  rule("6. LRU cache");
  const health = (await (await fetch(`${base}/health`)).json()) as {
    cache: { hits: number; misses: number; hitRate: number; size: number; capacity: number };
  };
  out(`hits ${health.cache.hits} / misses ${health.cache.misses}`);
  out(`hit rate: ${(health.cache.hitRate * 100).toFixed(1)}%`);
  out(`size: ${health.cache.size}/${health.cache.capacity}`);

  rule("7. Dashboard");
  const html = await (await fetch(`${base}/stats/${code}`)).text();
  const file = join(await fs.mkdtemp(join(tmpdir(), "shortener-")), "dashboard.html");
  await fs.writeFile(file, html);
  out(`Rendered ${html.length.toLocaleString()} bytes of self-contained HTML`);
  out(`  inline SVG charts, no JavaScript, no external requests, light + dark mode`);
  out(`\n  open: file://${file}`);

  await app.close();
  out("\nDemo complete.\n");
}

main().catch((err: unknown) => {
  process.stderr.write(`Demo failed: ${String(err)}\n`);
  process.exit(1);
});
