/** Public API surface. */

export { encodeBase62, decodeBase62, randomCode, SnowflakeGenerator, validateAlias } from "./base62.js";
export { LruCache, type LruStats } from "./lru.js";
export {
  LinkService,
  MemoryLinkStore,
  isSafeUrl,
  type Link,
  type LinkStore,
  type CodeStrategy,
  type CreateOptions,
} from "./links.js";
export {
  ClickTracker,
  referrerHost,
  type ClickEvent,
  type LinkAnalytics,
  type TimeBucket,
  type NamedCount,
} from "./analytics/clicks.js";
export { parseUserAgent, isBot, type ParsedUserAgent, type DeviceType } from "./analytics/user-agent.js";
export { MockGeoResolver, NullGeoResolver, isPrivate, type GeoResolver, type GeoLocation } from "./analytics/geo.js";
export { renderDashboard, lineChart, barChart, escapeHtml } from "./http/dashboard.js";
export { createApp, type App } from "./http/server.js";
export { loadConfig, type Config } from "./config.js";
export { makeLogger, type Logger } from "./logger.js";
export { RateLimiter } from "./rate-limit.js";
export * as errors from "./errors.js";
