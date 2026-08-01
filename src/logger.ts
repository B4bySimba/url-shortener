/**
 * Tiny structured logger (JSON lines to stderr), level from LOG_LEVEL.
 */

export type LogLevel = "debug" | "info" | "warn" | "error" | "silent";

const LEVELS: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40, silent: 99 };

export interface Logger {
  debug(msg: string, fields?: Record<string, unknown>): void;
  info(msg: string, fields?: Record<string, unknown>): void;
  warn(msg: string, fields?: Record<string, unknown>): void;
  error(msg: string, fields?: Record<string, unknown>): void;
}

export function makeLogger(level?: LogLevel): Logger {
  const raw = (level ?? process.env["LOG_LEVEL"] ?? "info").toLowerCase();
  const threshold = LEVELS[(raw in LEVELS ? raw : "info") as LogLevel];

  const emit = (lvl: Exclude<LogLevel, "silent">, msg: string, fields?: Record<string, unknown>) => {
    if (LEVELS[lvl] < threshold) return;
    process.stderr.write(
      JSON.stringify({ ts: new Date().toISOString(), level: lvl, msg, ...fields }) + "\n",
    );
  };

  return {
    debug: (m, f) => emit("debug", m, f),
    info: (m, f) => emit("info", m, f),
    warn: (m, f) => emit("warn", m, f),
    error: (m, f) => emit("error", m, f),
  };
}
