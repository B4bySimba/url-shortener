/**
 * A small User-Agent parser: browser, OS, and device class.
 *
 * User-Agent strings are a historical joke - every browser claims to be every other browser
 * ("Mozilla/5.0 ... like Gecko ... Safari/537.36" appears in Chrome, Edge, and Opera). The
 * only workable approach is **ordered matching**: test the most specific, most-recently
 * invented tokens first, because the general ones appear inside the specific ones.
 *
 * Order matters, e.g. Edge must be tested before Chrome, and Chrome before Safari.
 */

export type DeviceType = "mobile" | "tablet" | "desktop" | "bot" | "unknown";

export interface ParsedUserAgent {
  browser: string;
  browserVersion: string | undefined;
  os: string;
  device: DeviceType;
  raw: string;
}

interface Rule {
  name: string;
  pattern: RegExp; // capture group 1 = version, when available
}

// Most specific first - see the note above about UA impersonation.
const BROWSERS: Rule[] = [
  { name: "Edge", pattern: /Edg(?:e|A|iOS)?\/([\d.]+)/ },
  { name: "Opera", pattern: /(?:OPR|Opera)\/([\d.]+)/ },
  { name: "Samsung Internet", pattern: /SamsungBrowser\/([\d.]+)/ },
  { name: "Firefox", pattern: /(?:Firefox|FxiOS)\/([\d.]+)/ },
  { name: "Chrome", pattern: /(?:Chrome|CriOS)\/([\d.]+)/ },
  { name: "Safari", pattern: /Version\/([\d.]+).*Safari/ },
  { name: "curl", pattern: /curl\/([\d.]+)/ },
  { name: "wget", pattern: /Wget\/([\d.]+)/ },
];

const OPERATING_SYSTEMS: Rule[] = [
  { name: "Windows", pattern: /Windows NT ([\d.]+)/ },
  { name: "Android", pattern: /Android ([\d.]+)/ },
  { name: "iOS", pattern: /(?:iPhone )?OS ([\d_]+) like Mac OS X/ },
  { name: "macOS", pattern: /Mac OS X ([\d_]+)/ },
  { name: "ChromeOS", pattern: /CrOS \w+ ([\d.]+)/ },
  { name: "Linux", pattern: /(Linux)/ },
];

/**
 * Bot signatures. Deliberately broad: for analytics, a false positive (a real user counted
 * as a bot) only skews a number, while a false negative pollutes every metric.
 */
const BOT_PATTERNS = [
  /bot\b/i, /crawler/i, /spider/i, /slurp/i, /search/i,
  /facebookexternalhit/i, /whatsapp/i, /telegrambot/i, /discordbot/i, /slackbot/i,
  /twitterbot/i, /linkedinbot/i, /embedly/i, /pinterest/i,
  /headlesschrome/i, /phantomjs/i, /puppeteer/i, /playwright/i,
  /^curl/i, /^wget/i, /python-requests/i, /go-http-client/i, /axios/i, /node-fetch/i,
  /monitoring/i, /uptime/i, /pingdom/i, /statuscake/i,
];

export function isBot(userAgent: string): boolean {
  if (userAgent.trim() === "") return true; // no UA at all is almost always automated
  return BOT_PATTERNS.some((p) => p.test(userAgent));
}

export function parseUserAgent(userAgent: string): ParsedUserAgent {
  const raw = userAgent ?? "";

  if (isBot(raw)) {
    return { browser: matchName(BROWSERS, raw) ?? "Bot", browserVersion: undefined, os: "Bot", device: "bot", raw };
  }

  let browser = "Unknown";
  let browserVersion: string | undefined;
  for (const rule of BROWSERS) {
    const m = rule.pattern.exec(raw);
    if (m) {
      browser = rule.name;
      browserVersion = m[1]?.replace(/_/g, ".");
      break;
    }
  }

  let os = "Unknown";
  for (const rule of OPERATING_SYSTEMS) {
    if (rule.pattern.test(raw)) {
      os = rule.name;
      break;
    }
  }

  return { browser, browserVersion, os, device: detectDevice(raw, os), raw };
}

function detectDevice(ua: string, os: string): DeviceType {
  if (/iPad|Tablet|PlayBook|Silk/i.test(ua)) return "tablet";
  // Android without "Mobile" is conventionally a tablet.
  if (/Android/i.test(ua) && !/Mobile/i.test(ua)) return "tablet";
  if (/Mobi|iPhone|iPod|Windows Phone|IEMobile/i.test(ua)) return "mobile";
  if (os === "Unknown") return "unknown";
  return "desktop";
}

function matchName(rules: Rule[], ua: string): string | undefined {
  for (const rule of rules) if (rule.pattern.test(ua)) return rule.name;
  return undefined;
}
