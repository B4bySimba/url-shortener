import assert from "node:assert/strict";
import { test } from "node:test";
import { LinkService } from "../src/links.js";
import { AliasTakenError, GoneError, NotFoundError, PasswordRequiredError, ValidationError } from "../src/errors.js";
import { ClickTracker } from "../src/analytics/clicks.js";
import { MockGeoResolver } from "../src/analytics/geo.js";

const CHROME =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";

test("create returns a short code and resolves back to the target", () => {
  const svc = new LinkService();
  const link = svc.create({ target: "https://example.com/a/long/path" });
  assert.ok(link.code.length > 0);
  assert.equal(svc.resolve(link.code).target, "https://example.com/a/long/path");
});

test("a bare hostname is normalized to https", () => {
  const svc = new LinkService();
  assert.equal(svc.create({ target: "example.com/page" }).target, "https://example.com/page");
});

test("dangerous schemes are rejected", () => {
  const svc = new LinkService();
  for (const bad of ["javascript:alert(1)", "data:text/html,<script>", "file:///etc/passwd"]) {
    assert.throws(() => svc.create({ target: bad }), ValidationError, bad);
  }
});

test("custom aliases work and cannot be taken twice", () => {
  const svc = new LinkService();
  svc.create({ target: "https://example.com", alias: "my-link" });
  assert.equal(svc.resolve("my-link").target, "https://example.com");
  assert.throws(() => svc.create({ target: "https://other.com", alias: "my-link" }), AliasTakenError);
});

test("invalid aliases are rejected with field errors", () => {
  const svc = new LinkService();
  assert.throws(() => svc.create({ target: "https://example.com", alias: "has spaces" }), ValidationError);
  assert.throws(() => svc.create({ target: "https://example.com", alias: "api" }), ValidationError);
});

test("unknown codes are 404, deleted codes are 410", () => {
  const svc = new LinkService();
  assert.throws(() => svc.resolve("nope"), NotFoundError);

  const link = svc.create({ target: "https://example.com" });
  svc.remove(link.code);
  assert.throws(() => svc.resolve(link.code), GoneError);
});

test("soft delete keeps the record so the code is never reissued", () => {
  const svc = new LinkService();
  const link = svc.create({ target: "https://example.com", alias: "keepme" });
  svc.remove(link.code);

  assert.equal(svc.list().length, 0, "hidden from the default list");
  assert.equal(svc.list(true).length, 1, "still present with includeDeleted");
  assert.throws(() => svc.create({ target: "https://other.com", alias: "keepme" }), AliasTakenError);
});

test("expiry is enforced against the injected clock", () => {
  let now = 1_800_000_000_000;
  const svc = new LinkService(undefined, { now: () => now });
  const link = svc.create({ target: "https://example.com", expiresAt: now + 60_000 });

  assert.ok(svc.resolve(link.code), "valid before expiry");
  now += 61_000;
  assert.throws(() => svc.resolve(link.code), GoneError);
});

test("an expiry in the past is rejected at creation", () => {
  const now = 1_800_000_000_000;
  const svc = new LinkService(undefined, { now: () => now });
  assert.throws(
    () => svc.create({ target: "https://example.com", expiresAt: now - 1000 }),
    ValidationError,
  );
});

test("password-protected links require the right password", () => {
  const svc = new LinkService();
  const link = svc.create({ target: "https://secret.example.com", password: "hunter2" });

  assert.throws(() => svc.resolve(link.code), PasswordRequiredError);
  assert.throws(() => svc.resolve(link.code, "wrong"), PasswordRequiredError);
  assert.equal(svc.resolve(link.code, "hunter2").target, "https://secret.example.com");
});

test("counter strategy produces unique, increasing codes", () => {
  const svc = new LinkService(undefined, { strategy: "counter" });
  const codes = Array.from({ length: 500 }, () => svc.create({ target: "https://example.com" }).code);
  assert.equal(new Set(codes).size, codes.length);
});

test("random strategy produces unique 7-character codes", () => {
  const svc = new LinkService(undefined, { strategy: "random" });
  const codes = Array.from({ length: 500 }, () => svc.create({ target: "https://example.com" }).code);
  assert.equal(new Set(codes).size, codes.length);
  assert.ok(codes.every((c) => c.length === 7));
});

test("the LRU cache actually serves repeat resolutions", () => {
  const svc = new LinkService(undefined, { cacheCapacity: 10 });
  const link = svc.create({ target: "https://example.com" });

  svc.resolve(link.code); // miss -> populates
  svc.resolve(link.code); // hit
  svc.resolve(link.code); // hit

  const stats = svc.cacheStats();
  assert.equal(stats.hits, 2);
  assert.ok(stats.hitRate > 0.6);
});

test("deleting a link invalidates its cache entry immediately", () => {
  const svc = new LinkService();
  const link = svc.create({ target: "https://example.com" });
  svc.resolve(link.code); // cached
  svc.remove(link.code);
  assert.throws(() => svc.resolve(link.code), GoneError, "cache did not serve a stale link");
});

// --- Analytics ---------------------------------------------------------------

test("clicks are recorded with parsed UA, geo, and referrer", () => {
  const tracker = new ClickTracker(new MockGeoResolver());
  const event = tracker.record({
    code: "abc",
    ip: "203.0.113.10",
    userAgent: CHROME,
    referrer: "https://news.ycombinator.com/item?id=1",
  });

  assert.equal(event.browser, "Chrome");
  assert.equal(event.os, "Windows");
  assert.equal(event.device, "desktop");
  assert.equal(event.referrerHost, "news.ycombinator.com");
  assert.equal(event.isBot, false);
  assert.ok(event.visitorHash.length > 0);
  assert.ok(!event.visitorHash.includes("203.0.113.10"), "the raw IP is never stored");
});

test("unique visitors are deduplicated by IP+UA, totals are not", () => {
  const tracker = new ClickTracker(new MockGeoResolver());
  // Same visitor, three clicks.
  for (let i = 0; i < 3; i++) {
    tracker.record({ code: "x", ip: "203.0.113.1", userAgent: CHROME, referrer: undefined });
  }
  // A different visitor.
  tracker.record({ code: "x", ip: "198.51.100.2", userAgent: CHROME, referrer: undefined });

  const stats = tracker.analytics("x");
  assert.equal(stats.totalClicks, 4);
  assert.equal(stats.uniqueClicks, 2);
});

test("bot traffic is recorded but excluded from headline numbers by default", () => {
  const tracker = new ClickTracker(new MockGeoResolver());
  tracker.record({ code: "y", ip: "203.0.113.1", userAgent: CHROME, referrer: undefined });
  tracker.record({ code: "y", ip: "203.0.113.2", userAgent: "Googlebot/2.1", referrer: undefined });
  tracker.record({ code: "y", ip: "203.0.113.3", userAgent: "curl/8.4.0", referrer: undefined });

  const human = tracker.analytics("y");
  assert.equal(human.totalClicks, 1, "bots excluded");
  assert.equal(human.botClicks, 2, "but still counted separately");

  const withBots = tracker.analytics("y", { includeBots: true });
  assert.equal(withBots.totalClicks, 3);
});

test("analytics aggregate referrers, countries, browsers, and devices", () => {
  const tracker = new ClickTracker(new MockGeoResolver());
  const FIREFOX = "Mozilla/5.0 (X11; Linux x86_64; rv:121.0) Gecko/20100101 Firefox/121.0";

  tracker.record({ code: "z", ip: "203.0.113.1", userAgent: CHROME, referrer: "https://a.com/x" });
  tracker.record({ code: "z", ip: "203.0.113.2", userAgent: CHROME, referrer: "https://a.com/y" });
  tracker.record({ code: "z", ip: "203.0.113.3", userAgent: FIREFOX, referrer: undefined });

  const stats = tracker.analytics("z");
  assert.equal(stats.topReferrers[0]?.name, "a.com");
  assert.equal(stats.topReferrers[0]?.count, 2);
  assert.ok(stats.topReferrers.some((r) => r.name === "direct"));
  assert.equal(stats.browsers.find((b) => b.name === "Chrome")?.count, 2);
  assert.equal(stats.devices[0]?.name, "desktop");
  assert.ok(stats.countries.length > 0);
});

test("the daily series is zero-filled and continuous", () => {
  const now = Date.UTC(2026, 0, 15, 12, 0, 0);
  const tracker = new ClickTracker(new MockGeoResolver(), () => now);
  tracker.record({ code: "t", ip: "203.0.113.1", userAgent: CHROME, referrer: undefined, timestamp: now });
  tracker.record({
    code: "t",
    ip: "203.0.113.2",
    userAgent: CHROME,
    referrer: undefined,
    timestamp: now - 3 * 86_400_000,
  });

  const series = tracker.analytics("t", { days: 7 }).clicksOverTime;
  assert.equal(series.length, 7, "one bucket per day, no gaps");
  assert.equal(series[6]?.date, "2026-01-15");
  assert.equal(series[6]?.clicks, 1);
  assert.equal(series[3]?.clicks, 1);
  assert.equal(series[5]?.clicks, 0, "quiet days are present with zero");
});

test("analytics for a code with no clicks are empty, not an error", () => {
  const tracker = new ClickTracker(new MockGeoResolver());
  const stats = tracker.analytics("never-clicked");
  assert.equal(stats.totalClicks, 0);
  assert.equal(stats.uniqueClicks, 0);
  assert.equal(stats.lastClickedAt, undefined);
  assert.deepEqual(stats.topReferrers, []);
});
