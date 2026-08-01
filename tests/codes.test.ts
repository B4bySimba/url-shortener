import assert from "node:assert/strict";
import { test } from "node:test";
import { decodeBase62, encodeBase62, randomCode, SnowflakeGenerator, validateAlias } from "../src/base62.js";
import { isSafeUrl } from "../src/links.js";
import { isBot, parseUserAgent } from "../src/analytics/user-agent.js";
import { MockGeoResolver, isPrivate } from "../src/analytics/geo.js";
import { referrerHost } from "../src/analytics/clicks.js";

test("base62 encodes known values", () => {
  assert.equal(encodeBase62(0n), "0");
  assert.equal(encodeBase62(1n), "1");
  assert.equal(encodeBase62(61n), "z");
  assert.equal(encodeBase62(62n), "10");
  assert.equal(encodeBase62(3843n), "zz");
  assert.equal(encodeBase62(3844n), "100");
});

test("base62 round-trips across magnitudes", () => {
  for (const v of [0n, 1n, 61n, 62n, 12345n, 999999999n, 2n ** 53n, 2n ** 63n - 1n]) {
    assert.equal(decodeBase62(encodeBase62(v)), v, `value ${v}`);
  }
});

test("base62 rejects invalid characters and negatives", () => {
  assert.throws(() => decodeBase62("abc!"), TypeError);
  assert.throws(() => decodeBase62("hello world"), TypeError);
  assert.throws(() => encodeBase62(-1n), RangeError);
});

test("snowflake ids are unique and monotonically increasing", () => {
  const gen = new SnowflakeGenerator(1n);
  const ids = Array.from({ length: 5000 }, () => gen.next());
  assert.equal(new Set(ids).size, ids.length, "all unique");
  for (let i = 1; i < ids.length; i++) {
    assert.ok((ids[i] as bigint) > (ids[i - 1] as bigint), "strictly increasing");
  }
});

test("snowflake handles sequence overflow within one millisecond", () => {
  // A frozen clock forces the 12-bit sequence to overflow; the generator must advance time
  // rather than emit a duplicate.
  let now = 1_800_000_000_000;
  let calls = 0;
  const gen = new SnowflakeGenerator(1n, undefined, () => {
    // Freeze for the first 5000 reads, then let time move so the spin can exit.
    calls++;
    if (calls > 5000) now += 1;
    return now;
  });
  const ids = Array.from({ length: 4200 }, () => gen.next());
  assert.equal(new Set(ids).size, ids.length, "no duplicates even past 4096/ms");
});

test("snowflake refuses a backwards clock", () => {
  let now = 1_800_000_000_000;
  const gen = new SnowflakeGenerator(1n, undefined, () => now);
  gen.next();
  now -= 5000;
  assert.throws(() => gen.next(), /Clock moved backwards/);
});

test("snowflake refuses a clock earlier than its epoch", () => {
  // Would otherwise produce a negative id that only fails later, in base62 encoding.
  const gen = new SnowflakeGenerator(1n, 1_704_067_200_000n, () => 1_700_000_000_000);
  assert.throws(() => gen.next(), /before the generator epoch/);
});

test("snowflake rejects an out-of-range machine id", () => {
  assert.throws(() => new SnowflakeGenerator(1024n), RangeError);
  assert.throws(() => new SnowflakeGenerator(-1n), RangeError);
});

test("random codes have the requested length and a healthy distribution", () => {
  const codes = Array.from({ length: 2000 }, () => randomCode(7));
  assert.ok(codes.every((c) => c.length === 7));
  assert.ok(codes.every((c) => /^[0-9A-Za-z]{7}$/.test(c)));
  // 62^7 is vast; 2000 draws should not collide.
  assert.equal(new Set(codes).size, codes.length);
});

test("alias validation catches bad characters, length, and reserved words", () => {
  assert.deepEqual(validateAlias("my-link_1"), []);
  assert.ok(validateAlias("has spaces").length > 0);
  assert.ok(validateAlias("emoji🎉").length > 0);
  assert.ok(validateAlias("").length > 0);
  assert.ok(validateAlias("a".repeat(65)).length > 0);
  assert.ok(validateAlias("api").some((p) => /reserved/.test(p)));
  assert.ok(validateAlias("ADMIN").some((p) => /reserved/.test(p)));
});

test("URL safety accepts http(s) and rejects dangerous schemes", () => {
  assert.ok(isSafeUrl("https://example.com/path?q=1"));
  assert.ok(isSafeUrl("http://example.com"));

  // These are the ones that turn a shortener into an attack tool.
  assert.equal(isSafeUrl("javascript:alert(1)"), false);
  assert.equal(isSafeUrl("data:text/html;base64,PHNjcmlwdD4="), false);
  assert.equal(isSafeUrl("file:///etc/passwd"), false);
  assert.equal(isSafeUrl("not a url"), false);
  assert.equal(isSafeUrl(""), false);
});

test("user-agent parsing handles the impersonation ordering correctly", () => {
  const cases: Array<[string, { browser: string; os: string; device: string }]> = [
    [
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
      { browser: "Chrome", os: "Windows", device: "desktop" },
    ],
    [
      // Edge ALSO says Chrome and Safari — order of testing is what makes this right.
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36 Edg/120.0.0.0",
      { browser: "Edge", os: "Windows", device: "desktop" },
    ],
    [
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.1 Mobile/15E148 Safari/604.1",
      { browser: "Safari", os: "iOS", device: "mobile" },
    ],
    [
      "Mozilla/5.0 (iPad; CPU OS 17_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.1 Safari/604.1",
      { browser: "Safari", os: "iOS", device: "tablet" },
    ],
    [
      "Mozilla/5.0 (X11; Linux x86_64; rv:121.0) Gecko/20100101 Firefox/121.0",
      { browser: "Firefox", os: "Linux", device: "desktop" },
    ],
    [
      "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36",
      { browser: "Chrome", os: "Android", device: "mobile" },
    ],
  ];

  for (const [ua, expected] of cases) {
    const parsed = parseUserAgent(ua);
    assert.equal(parsed.browser, expected.browser, ua.slice(0, 40));
    assert.equal(parsed.os, expected.os, ua.slice(0, 40));
    assert.equal(parsed.device, expected.device, ua.slice(0, 40));
  }
});

test("bot detection flags crawlers, tools, and empty agents", () => {
  const bots = [
    "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)",
    "Mozilla/5.0 (compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm)",
    "facebookexternalhit/1.1",
    "Twitterbot/1.0",
    "Slackbot-LinkExpanding 1.0",
    "curl/8.4.0",
    "Wget/1.21.4",
    "python-requests/2.31.0",
    "HeadlessChrome/120.0.0.0",
    "",
  ];
  for (const ua of bots) {
    assert.equal(isBot(ua), true, `should be a bot: ${ua || "(empty)"}`);
    assert.equal(parseUserAgent(ua).device, "bot");
  }

  const humans = [
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15",
  ];
  for (const ua of humans) assert.equal(isBot(ua), false, `should be human: ${ua.slice(0, 40)}`);
});

test("referrer reduces to a host, with direct as the fallback", () => {
  assert.equal(referrerHost("https://news.ycombinator.com/item?id=1"), "news.ycombinator.com");
  assert.equal(referrerHost("https://www.google.com/"), "www.google.com");
  assert.equal(referrerHost(undefined), "direct");
  assert.equal(referrerHost(""), "direct");
  assert.equal(referrerHost("garbage"), "direct");
});

test("mock geo is deterministic and skips private ranges", () => {
  const geo = new MockGeoResolver();
  const first = geo.lookup("203.0.113.10");
  assert.equal(geo.lookup("203.0.113.10").country, first.country, "stable across calls");
  assert.equal(first.country.length, 2);

  assert.equal(geo.lookup("127.0.0.1").country, "??");
  assert.equal(geo.lookup("192.168.1.5").country, "??");
  assert.equal(geo.lookup("10.0.0.1").country, "??");
  assert.equal(geo.lookup("172.16.5.4").country, "??");
});

test("private range detection", () => {
  assert.ok(isPrivate("127.0.0.1"));
  assert.ok(isPrivate("::1"));
  assert.ok(isPrivate("10.1.2.3"));
  assert.ok(isPrivate("192.168.0.1"));
  assert.ok(isPrivate("172.20.1.1"));
  assert.equal(isPrivate("8.8.8.8"), false);
  assert.equal(isPrivate("172.32.1.1"), false, "outside the 172.16/12 block");
});
