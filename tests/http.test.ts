import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { loadConfig } from "../src/config.js";
import { createApp, type App } from "../src/http/server.js";
import { makeLogger } from "../src/logger.js";
import { escapeHtml, barChart, lineChart } from "../src/http/dashboard.js";

let app: App;
let base: string;

const CHROME =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";

before(async () => {
  app = createApp(
    loadConfig({ port: 0, host: "127.0.0.1", logLevel: "silent", rateLimitMax: 10_000 }),
    makeLogger("silent"),
  );
  const port = await app.listen();
  base = `http://127.0.0.1:${port}`;
});

after(async () => await app.close());

const create = (body: unknown) =>
  fetch(`${base}/api/links`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

test("health reports ok and cache stats", async () => {
  const res = await fetch(`${base}/health`);
  assert.equal(res.status, 200);
  const body = (await res.json()) as { status: string; cache: { capacity: number } };
  assert.equal(body.status, "ok");
  assert.ok(body.cache.capacity > 0);
});

test("create returns 201 with a short URL", async () => {
  const res = await create({ target: "https://example.com/some/page" });
  assert.equal(res.status, 201);
  const link = (await res.json()) as { code: string; shortUrl: string; statsUrl: string };
  assert.ok(link.code);
  assert.ok(link.shortUrl.endsWith(link.code));
  assert.ok(link.statsUrl.includes("/stats/"));
});

test("redirect issues a Location header and is not cacheable", async () => {
  const created = await create({ target: "https://example.com/target" });
  const { code } = (await created.json()) as { code: string };

  const res = await fetch(`${base}/${code}`, { redirect: "manual", headers: { "user-agent": CHROME } });
  assert.equal(res.status, 302);
  assert.equal(res.headers.get("location"), "https://example.com/target");
  assert.match(res.headers.get("cache-control") ?? "", /no-store/);
});

test("redirect records analytics that show up in the API", async () => {
  const created = await create({ target: "https://example.com/tracked" });
  const { code } = (await created.json()) as { code: string };

  for (let i = 0; i < 3; i++) {
    await fetch(`${base}/${code}`, {
      redirect: "manual",
      headers: { "user-agent": CHROME, referer: "https://news.ycombinator.com/" },
    });
  }

  const res = await fetch(`${base}/api/links/${code}/analytics`);
  assert.equal(res.status, 200);
  const stats = (await res.json()) as {
    totalClicks: number;
    uniqueClicks: number;
    topReferrers: { name: string }[];
  };
  assert.equal(stats.totalClicks, 3);
  assert.equal(stats.uniqueClicks, 1, "same visitor each time");
  assert.equal(stats.topReferrers[0]?.name, "news.ycombinator.com");
});

test("bot traffic is excluded from headline clicks", async () => {
  const created = await create({ target: "https://example.com/bots" });
  const { code } = (await created.json()) as { code: string };

  await fetch(`${base}/${code}`, { redirect: "manual", headers: { "user-agent": CHROME } });
  await fetch(`${base}/${code}`, { redirect: "manual", headers: { "user-agent": "Googlebot/2.1" } });

  const stats = (await (await fetch(`${base}/api/links/${code}/analytics`)).json()) as {
    totalClicks: number;
    botClicks: number;
  };
  assert.equal(stats.totalClicks, 1);
  assert.equal(stats.botClicks, 1);
});

test("custom alias round-trips", async () => {
  const res = await create({ target: "https://example.com/custom", alias: "my-custom-link" });
  assert.equal(res.status, 201);

  const redirect = await fetch(`${base}/my-custom-link`, { redirect: "manual" });
  assert.equal(redirect.status, 302);
  assert.equal(redirect.headers.get("location"), "https://example.com/custom");
});

test("duplicate alias returns 409", async () => {
  await create({ target: "https://example.com/1", alias: "taken-alias" });
  const dup = await create({ target: "https://example.com/2", alias: "taken-alias" });
  assert.equal(dup.status, 409);
});

test("dangerous target URLs are rejected with 400", async () => {
  const res = await create({ target: "javascript:alert(1)" });
  assert.equal(res.status, 400);
  const body = (await res.json()) as { error: { code: string; fields: { field: string }[] } };
  assert.equal(body.error.code, "VALIDATION_ERROR");
  assert.equal(body.error.fields[0]?.field, "target");
});

test("missing target returns 400", async () => {
  const res = await create({});
  assert.equal(res.status, 400);
});

test("unknown code returns 404, deleted returns 410", async () => {
  assert.equal((await fetch(`${base}/doesnotexist`, { redirect: "manual" })).status, 404);

  const created = await create({ target: "https://example.com/gone" });
  const { code } = (await created.json()) as { code: string };
  const del = await fetch(`${base}/api/links/${code}`, { method: "DELETE" });
  assert.equal(del.status, 204);

  const gone = await fetch(`${base}/${code}`, { redirect: "manual" });
  assert.equal(gone.status, 410);
});

test("password-protected link shows an HTML prompt to browsers", async () => {
  const created = await create({ target: "https://example.com/secret", password: "hunter2" });
  const { code } = (await created.json()) as { code: string };

  const prompt = await fetch(`${base}/${code}`, {
    redirect: "manual",
    headers: { accept: "text/html" },
  });
  assert.equal(prompt.status, 401);
  assert.match(await prompt.text(), /password protected/i);

  // With the right password via query string it redirects.
  const ok = await fetch(`${base}/${code}?password=hunter2`, { redirect: "manual" });
  assert.equal(ok.status, 302);
  assert.equal(ok.headers.get("location"), "https://example.com/secret");
});

test("password form POST unlocks the link", async () => {
  const created = await create({ target: "https://example.com/formsecret", password: "s3cret" });
  const { code } = (await created.json()) as { code: string };

  const res = await fetch(`${base}/${code}`, {
    method: "POST",
    redirect: "manual",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ password: "s3cret" }).toString(),
  });
  assert.equal(res.status, 302);
});

test("expired links return 410", async () => {
  const created = await create({
    target: "https://example.com/expiring",
    expiresAt: Date.now() + 40, // expires almost immediately
  });
  const { code } = (await created.json()) as { code: string };
  await new Promise((r) => setTimeout(r, 60));
  assert.equal((await fetch(`${base}/${code}`, { redirect: "manual" })).status, 410);
});

test("list endpoint includes click counts", async () => {
  const res = await fetch(`${base}/api/links`);
  assert.equal(res.status, 200);
  const body = (await res.json()) as { links: Array<{ code: string; clicks: number }> };
  assert.ok(body.links.length > 0);
  assert.ok(body.links.every((l) => typeof l.clicks === "number"));
});

test("dashboard renders valid HTML with inline SVG and no external requests", async () => {
  const created = await create({ target: "https://example.com/dash" });
  const { code } = (await created.json()) as { code: string };
  await fetch(`${base}/${code}`, { redirect: "manual", headers: { "user-agent": CHROME } });

  const res = await fetch(`${base}/stats/${code}`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type") ?? "", /text\/html/);

  const html = await res.text();
  assert.match(html, /<!doctype html>/i);
  assert.match(html, /<svg/, "charts are inline SVG");
  assert.match(html, /Total clicks/);
  assert.match(html, /prefers-color-scheme: dark/, "dark mode is handled explicitly");
  assert.match(html, /View as table/, "table fallback exists for accessibility");
  // The whole point: no chart library, no external assets.
  assert.doesNotMatch(html, /<script/i, "no client-side JavaScript");
  assert.doesNotMatch(html, /https?:\/\/(cdn|unpkg|jsdelivr)/i, "no external resources");
});

test("dashboard escapes attacker-controlled referrer text", () => {
  const html = barChart([{ name: '<img src=x onerror="alert(1)">', count: 5 }], "Referrer");
  assert.doesNotMatch(html, /<img/, "raw tag must not survive");
  assert.match(html, /&lt;img/, "it is escaped instead");
});

test("escapeHtml covers the dangerous characters", () => {
  assert.equal(escapeHtml(`<>&"'`), "&lt;&gt;&amp;&quot;&#39;");
});

test("charts degrade gracefully with no data", () => {
  assert.match(lineChart([]), /No clicks recorded yet/);
  assert.match(barChart([], "Referrer"), /No data yet/);
});

test("405 with Allow header on a wrong method", async () => {
  const created = await create({ target: "https://example.com/methods" });
  const { code } = (await created.json()) as { code: string };
  const res = await fetch(`${base}/api/links/${code}`, { method: "PUT" });
  assert.equal(res.status, 405);
  assert.ok(res.headers.get("allow")?.includes("DELETE"));
});

test("write API is rate limited with Retry-After", async () => {
  const limited = createApp(
    loadConfig({ port: 0, host: "127.0.0.1", logLevel: "silent", rateLimitMax: 3 }),
    makeLogger("silent"),
  );
  const port = await limited.listen();
  const url = `http://127.0.0.1:${port}/api/links`;
  const post = () =>
    fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ target: "https://example.com" }),
    });

  for (let i = 0; i < 3; i++) assert.notEqual((await post()).status, 429);
  const blocked = await post();
  assert.equal(blocked.status, 429);
  assert.ok(Number(blocked.headers.get("retry-after")) > 0);

  await limited.close();
});
