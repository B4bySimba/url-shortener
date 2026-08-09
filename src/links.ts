/**
 * The link service: shortening, resolution, expiry, password protection, and soft delete.
 *
 * Resolution is the hot path - every redirect goes through it - so it is fronted by the LRU
 * cache. The cache stores only what a redirect needs, and is invalidated on any mutation of
 * a link.
 */

import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { encodeBase62, randomCode, SnowflakeGenerator, validateAlias } from "./base62.js";
import {
  AliasTakenError,
  GoneError,
  NotFoundError,
  PasswordRequiredError,
  ValidationError,
} from "./errors.js";
import { LruCache } from "./lru.js";

export type CodeStrategy = "counter" | "random";

export interface Link {
  code: string;
  target: string;
  createdAt: number;
  expiresAt: number | undefined;
  /** scrypt hash of the link password, when protected. */
  passwordHash: string | undefined;
  /** Soft delete: the row stays so analytics survive and the code is never re-issued. */
  deletedAt: number | undefined;
  custom: boolean;
}

export interface CreateOptions {
  target: string;
  alias?: string;
  expiresAt?: number;
  password?: string;
  strategy?: CodeStrategy;
}

export interface LinkStore {
  get(code: string): Link | undefined;
  put(link: Link): void;
  all(): Link[];
}

export class MemoryLinkStore implements LinkStore {
  private links = new Map<string, Link>();
  get(code: string): Link | undefined {
    return this.links.get(code);
  }
  put(link: Link): void {
    this.links.set(link.code, link);
  }
  all(): Link[] {
    return [...this.links.values()];
  }
}

export interface LinkServiceOptions {
  strategy?: CodeStrategy;
  cacheCapacity?: number;
  now?: () => number;
  snowflake?: SnowflakeGenerator;
}

export class LinkService {
  private readonly cache: LruCache<string, Link>;
  private readonly snowflake: SnowflakeGenerator;
  private readonly defaultStrategy: CodeStrategy;
  private readonly now: () => number;

  constructor(
    private readonly store: LinkStore = new MemoryLinkStore(),
    options: LinkServiceOptions = {},
  ) {
    this.now = options.now ?? Date.now;
    this.defaultStrategy = options.strategy ?? "counter";
    this.cache = new LruCache<string, Link>(options.cacheCapacity ?? 1000, this.now);
    this.snowflake = options.snowflake ?? new SnowflakeGenerator(1n, undefined, this.now);
  }

  create(options: CreateOptions): Link {
    const target = normalizeUrl(options.target);
    const problems: Array<{ field: string; message: string }> = [];

    if (!isSafeUrl(target)) {
      problems.push({ field: "target", message: "must be a valid http(s) URL" });
    }
    if (options.expiresAt !== undefined && options.expiresAt <= this.now()) {
      problems.push({ field: "expiresAt", message: "must be in the future" });
    }
    if (options.alias !== undefined) {
      for (const p of validateAlias(options.alias)) problems.push({ field: "alias", message: p });
    }
    if (problems.length > 0) throw new ValidationError("Validation failed", problems);

    const code = options.alias ?? this.generateCode(options.strategy ?? this.defaultStrategy);
    if (this.store.get(code)) throw new AliasTakenError(`"${code}" is already in use`);

    const link: Link = {
      code,
      target,
      createdAt: this.now(),
      expiresAt: options.expiresAt,
      passwordHash: options.password ? hashPassword(options.password) : undefined,
      deletedAt: undefined,
      custom: options.alias !== undefined,
    };
    this.store.put(link);
    return link;
  }

  /**
   * Resolve a code to its target. Throws NotFound (never existed), Gone (deleted/expired), or
   * PasswordRequired. Reads go through the LRU cache.
   */
  resolve(code: string, password?: string): Link {
    const link = this.lookup(code);
    if (!link) throw new NotFoundError(`No link for code "${code}"`);
    if (link.deletedAt !== undefined) throw new GoneError("This link has been deleted");
    if (link.expiresAt !== undefined && link.expiresAt <= this.now()) {
      throw new GoneError("This link has expired");
    }
    if (link.passwordHash !== undefined) {
      if (password === undefined || !verifyPassword(password, link.passwordHash)) {
        throw new PasswordRequiredError();
      }
    }
    return link;
  }

  /** Cache-fronted store read. Cached entries are the source of the redirect hot path. */
  private lookup(code: string): Link | undefined {
    const cached = this.cache.get(code);
    if (cached) return cached;
    const link = this.store.get(code);
    // Cache for 5 minutes; any mutation invalidates explicitly, so this is only a safety net.
    if (link) this.cache.set(code, link, 5 * 60 * 1000);
    return link;
  }

  get(code: string): Link {
    const link = this.store.get(code);
    if (!link) throw new NotFoundError(`No link for code "${code}"`);
    return link;
  }

  /** Soft delete - the row and its analytics survive, and the code is never re-issued. */
  remove(code: string): void {
    const link = this.get(code);
    link.deletedAt = this.now();
    this.store.put(link);
    this.cache.delete(code);
  }

  list(includeDeleted = false): Link[] {
    return this.store
      .all()
      .filter((l) => includeDeleted || l.deletedAt === undefined)
      .sort((a, b) => b.createdAt - a.createdAt);
  }

  cacheStats(): ReturnType<LruCache<string, Link>["stats"]> {
    return this.cache.stats();
  }

  private generateCode(strategy: CodeStrategy): string {
    if (strategy === "counter") {
      // Collision-free by construction: the id is unique, so its encoding is too.
      return encodeBase62(this.snowflake.next());
    }
    // Random: uniqueness is probabilistic, so retry on collision.
    for (let attempt = 0; attempt < 10; attempt++) {
      const code = randomCode(7);
      if (!this.store.get(code)) return code;
    }
    throw new Error("Failed to generate a unique random code after 10 attempts");
  }
}

// --- URL handling -----------------------------------------------------------

function normalizeUrl(input: string): string {
  const trimmed = (input ?? "").trim();
  // A bare "example.com" is what people actually type.
  if (trimmed !== "" && !/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) return `https://${trimmed}`;
  return trimmed;
}

/**
 * Only http(s). Blocking `javascript:`, `data:`, and `file:` matters: a shortener that
 * accepts them becomes an XSS and phishing delivery mechanism wearing your domain.
 */
export function isSafeUrl(input: string): boolean {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    return false;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return false;
  if (url.hostname === "") return false;
  return true;
}

// --- Link passwords ---------------------------------------------------------

function hashPassword(password: string): string {
  const salt = randomBytes(16);
  // N=16384 keeps redirect latency low; a link password is a speed bump, not a credential.
  const derived = scryptSync(password, salt, 32, { N: 16384, r: 8, p: 1 });
  return `${salt.toString("base64")}$${derived.toString("base64")}`;
}

function verifyPassword(password: string, stored: string): boolean {
  const [saltB64, hashB64] = stored.split("$");
  if (!saltB64 || !hashB64) return false;
  const expected = Buffer.from(hashB64, "base64");
  const derived = scryptSync(password, Buffer.from(saltB64, "base64"), expected.length, {
    N: 16384,
    r: 8,
    p: 1,
  });
  return timingSafeEqual(derived, expected);
}
