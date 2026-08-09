/** Environment configuration with sane defaults. */

import type { CodeStrategy } from "./links.js";

export type LogLevel = "debug" | "info" | "warn" | "error" | "silent";

export interface Config {
  host: string;
  port: number;
  logLevel: LogLevel;
  /** Public base URL used when building short links. */
  baseUrl: string;
  codeStrategy: CodeStrategy;
  cacheCapacity: number;
  rateLimitMax: number;
  rateLimitWindowMs: number;
  /** 301 is cacheable forever by browsers - see the README on why we default to 302. */
  redirectStatus: 301 | 302;
  countBots: boolean;
}

function intFromEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === "") return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) throw new Error(`Invalid ${name}: expected a positive integer`);
  return n;
}

export function loadConfig(overrides: Partial<Config> = {}): Config {
  const port = intFromEnv("PORT", 3004);
  const strategy = process.env["CODE_STRATEGY"];
  if (strategy !== undefined && strategy !== "counter" && strategy !== "random") {
    throw new Error('Invalid CODE_STRATEGY: expected "counter" or "random"');
  }

  return {
    host: process.env["HOST"] ?? "127.0.0.1",
    port,
    logLevel: (process.env["LOG_LEVEL"] as LogLevel | undefined) ?? "info",
    baseUrl: process.env["BASE_URL"] ?? `http://localhost:${port}`,
    codeStrategy: (strategy as CodeStrategy | undefined) ?? "counter",
    cacheCapacity: intFromEnv("CACHE_CAPACITY", 1000),
    rateLimitMax: intFromEnv("RATE_LIMIT_MAX", 60),
    rateLimitWindowMs: intFromEnv("RATE_LIMIT_WINDOW_MS", 60_000),
    redirectStatus: process.env["REDIRECT_STATUS"] === "301" ? 301 : 302,
    countBots: process.env["COUNT_BOTS"] === "true",
    ...overrides,
  };
}
