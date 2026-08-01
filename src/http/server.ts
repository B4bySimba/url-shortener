/**
 * HTTP layer: the redirect hot path, a JSON management API, and the SVG dashboard.
 *
 * The redirect is deliberately the cheapest path in the system — cache lookup, record the
 * click, respond. Analytics recording never blocks the redirect response.
 */

import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { ClickTracker } from "../analytics/clicks.js";
import type { GeoResolver } from "../analytics/geo.js";
import { MockGeoResolver } from "../analytics/geo.js";
import type { Config } from "../config.js";
import { AppError, PasswordRequiredError, RateLimitedError, ValidationError } from "../errors.js";
import { LinkService, type CodeStrategy } from "../links.js";
import type { Logger } from "../logger.js";
import { RateLimiter } from "../rate-limit.js";
import { renderDashboard, renderPasswordPrompt } from "./dashboard.js";

const MAX_BODY_BYTES = 16 * 1024;

export interface App {
  server: Server;
  links: LinkService;
  clicks: ClickTracker;
  listen(): Promise<number>;
  close(): Promise<void>;
}

export function createApp(
  config: Config,
  log: Logger,
  geo: GeoResolver = new MockGeoResolver(),
): App {
  const links = new LinkService(undefined, {
    strategy: config.codeStrategy,
    cacheCapacity: config.cacheCapacity,
  });
  const clicks = new ClickTracker(geo);
  const limiter = new RateLimiter(config.rateLimitMax, config.rateLimitWindowMs);

  const server = createServer((req, res) => {
    handle(req, res).catch((err: unknown) => {
      log.error("unhandled error", { err: err instanceof Error ? err.message : String(err) });
      if (!res.headersSent) sendJson(res, 500, { error: { code: "INTERNAL", message: "Internal server error" } });
    });
  });

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", config.baseUrl);
    const method = (req.method ?? "GET").toUpperCase();
    const started = Date.now();

    try {
      // Rate limit writes only; redirects are the product and must stay fast.
      if (method === "POST" && url.pathname.startsWith("/api/")) {
        const retryAfter = limiter.check(clientIp(req));
        if (retryAfter !== null) throw new RateLimitedError(retryAfter);
      }
      await route(method, url, req, res);
    } catch (err) {
      if (err instanceof AppError) {
        if (err instanceof RateLimitedError) res.setHeader("Retry-After", String(err.retryAfterSeconds));
        sendJson(res, err.status, err.toJSON());
      } else {
        log.error("request failed", {
          path: url.pathname,
          err: err instanceof Error ? err.message : String(err),
        });
        sendJson(res, 500, { error: { code: "INTERNAL", message: "Internal server error" } });
      }
    } finally {
      log.info("request", {
        method,
        path: url.pathname,
        status: res.statusCode,
        durationMs: Date.now() - started,
      });
    }
  }

  async function route(
    method: string,
    url: URL,
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<void> {
    const path = url.pathname;

    if (method === "GET" && path === "/health") {
      return sendJson(res, 200, { status: "ok", cache: links.cacheStats() });
    }

    if (method === "POST" && path === "/api/links") {
      const body = await readJson(req);
      const link = links.create({
        target: str(body, "target"),
        ...(typeof body["alias"] === "string" ? { alias: body["alias"] } : {}),
        ...(typeof body["password"] === "string" ? { password: body["password"] } : {}),
        ...(typeof body["expiresAt"] === "number" ? { expiresAt: body["expiresAt"] } : {}),
        ...(body["strategy"] === "counter" || body["strategy"] === "random"
          ? { strategy: body["strategy"] as CodeStrategy }
          : {}),
      });
      return sendJson(res, 201, { ...publicLink(link, config.baseUrl) });
    }

    if (method === "GET" && path === "/api/links") {
      const totals = clicks.totalsByCode();
      return sendJson(res, 200, {
        links: links.list().map((l) => ({
          ...publicLink(l, config.baseUrl),
          clicks: totals.get(l.code) ?? 0,
        })),
      });
    }

    // /api/links/:code  and  /api/links/:code/analytics
    const apiMatch = /^\/api\/links\/([^/]+)(\/analytics)?$/.exec(path);
    if (apiMatch) {
      const code = decodeURIComponent(apiMatch[1] as string);
      if (apiMatch[2]) {
        if (method !== "GET") return sendJson(res, 405, methodNotAllowed(["GET"], res));
        links.get(code); // 404s if unknown
        const days = Number(url.searchParams.get("days") ?? 30);
        return sendJson(
          res,
          200,
          clicks.analytics(code, {
            includeBots: url.searchParams.get("bots") === "true" || config.countBots,
            days: Number.isInteger(days) && days > 0 && days <= 365 ? days : 30,
          }),
        );
      }
      if (method === "GET") return sendJson(res, 200, publicLink(links.get(code), config.baseUrl));
      if (method === "DELETE") {
        links.remove(code);
        res.statusCode = 204;
        res.end();
        return;
      }
      return sendJson(res, 405, methodNotAllowed(["GET", "DELETE"], res));
    }

    // Dashboard: /stats/:code
    const statsMatch = /^\/stats\/([^/]+)$/.exec(path);
    if (statsMatch && method === "GET") {
      const code = decodeURIComponent(statsMatch[1] as string);
      const link = links.get(code);
      const analytics = clicks.analytics(code, { includeBots: config.countBots });
      return sendHtml(res, 200, renderDashboard(link, analytics, config.baseUrl));
    }

    // The redirect hot path: /:code
    const codeMatch = /^\/([A-Za-z0-9_-]+)$/.exec(path);
    if (codeMatch && (method === "GET" || method === "HEAD" || method === "POST")) {
      const code = codeMatch[1] as string;
      let password: string | undefined;
      if (method === "POST") {
        // The password form posts urlencoded.
        const raw = await readRaw(req);
        password = new URLSearchParams(raw).get("password") ?? undefined;
      } else {
        password = url.searchParams.get("password") ?? undefined;
      }

      let link;
      try {
        link = links.resolve(code, password);
      } catch (err) {
        // A protected link asks for the password in HTML rather than a JSON error, when the
        // client is a browser.
        if (err instanceof PasswordRequiredError && acceptsHtml(req)) {
          return sendHtml(res, 401, renderPasswordPrompt(code, password !== undefined));
        }
        throw err;
      }

      clicks.record({
        code,
        ip: clientIp(req),
        userAgent: (req.headers["user-agent"] as string | undefined) ?? "",
        referrer: req.headers["referer"] as string | undefined,
      });

      res.statusCode = config.redirectStatus;
      res.setHeader("Location", link.target);
      // Never let a shared cache memoize a redirect we may later change or delete.
      res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
      res.end();
      return;
    }

    if (method === "GET" && path === "/") {
      return sendJson(res, 200, {
        service: "url-shortener",
        endpoints: {
          "POST /api/links": "create a short link",
          "GET /api/links": "list links",
          "GET /api/links/:code": "link detail",
          "GET /api/links/:code/analytics": "analytics JSON",
          "DELETE /api/links/:code": "soft delete",
          "GET /stats/:code": "dashboard (HTML)",
          "GET /:code": "redirect",
        },
      });
    }

    return sendJson(res, 404, { error: { code: "NOT_FOUND", message: `No route for ${method} ${path}` } });
  }

  return {
    server,
    links,
    clicks,
    listen() {
      return new Promise<number>((resolve, reject) => {
        server.once("error", reject);
        server.listen(config.port, config.host, () => {
          const addr = server.address();
          const port = typeof addr === "object" && addr ? addr.port : config.port;
          server.removeListener("error", reject);
          log.info("listening", { host: config.host, port });
          resolve(port);
        });
      });
    },
    close() {
      return new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
    },
  };
}

function publicLink(link: ReturnType<LinkService["get"]>, baseUrl: string): Record<string, unknown> {
  return {
    code: link.code,
    shortUrl: `${baseUrl}/${link.code}`,
    target: link.target,
    createdAt: new Date(link.createdAt).toISOString(),
    expiresAt: link.expiresAt ? new Date(link.expiresAt).toISOString() : null,
    passwordProtected: link.passwordHash !== undefined,
    deleted: link.deletedAt !== undefined,
    custom: link.custom,
    statsUrl: `${baseUrl}/stats/${link.code}`,
  };
}

function methodNotAllowed(allowed: string[], res: ServerResponse): Record<string, unknown> {
  res.setHeader("Allow", allowed.join(", "));
  return { error: { code: "METHOD_NOT_ALLOWED", message: `Allowed: ${allowed.join(", ")}` } };
}

function acceptsHtml(req: IncomingMessage): boolean {
  const accept = (req.headers["accept"] as string | undefined) ?? "";
  return accept.includes("text/html");
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Content-Length", Buffer.byteLength(payload).toString());
  res.end(payload);
}

function sendHtml(res: ServerResponse, status: number, html: string): void {
  res.statusCode = status;
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.setHeader("Content-Length", Buffer.byteLength(html).toString());
  res.end(html);
}

function clientIp(req: IncomingMessage): string {
  const forwarded = req.headers["x-forwarded-for"];
  if (typeof forwarded === "string" && forwarded.length > 0) {
    return (forwarded.split(",")[0] ?? "").trim();
  }
  return req.socket.remoteAddress ?? "unknown";
}

async function readRaw(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY_BYTES) throw new ValidationError("Request body too large");
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const raw = await readRaw(req);
  if (raw.trim() === "") return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      throw new ValidationError("Request body must be a JSON object");
    }
    return parsed as Record<string, unknown>;
  } catch (err) {
    if (err instanceof ValidationError) throw err;
    throw new ValidationError("Request body is not valid JSON");
  }
}

function str(body: Record<string, unknown>, field: string): string {
  const value = body[field];
  if (typeof value !== "string" || value === "") {
    throw new ValidationError("Validation failed", [{ field, message: "is required" }]);
  }
  return value;
}
