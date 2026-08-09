/**
 * Base62 encoding and two short-code generation strategies.
 *
 * Base62 uses [0-9A-Za-z] - every character is URL-safe with no escaping, and it packs more
 * value per character than hex (62^n vs 16^n). Seven characters cover 3.5 trillion codes.
 *
 * Two strategies, compared in the README:
 *
 *   COUNTER (Snowflake-ish): encode a monotonically increasing id. Codes are guaranteed
 *   unique with zero collision checks - the database never has to answer "does this exist?"
 *   The cost is that codes are *enumerable*: seeing `1z` tells you `1y` and `20` exist, so
 *   an attacker can walk the whole namespace.
 *
 *   RANDOM: draw from a CSPRNG. Codes are unguessable, but uniqueness is probabilistic, so
 *   generation must retry on collision.
 *
 * Neither is universally right, which is why both ship.
 */

import { randomInt } from "node:crypto";

const ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const BASE = BigInt(ALPHABET.length);

export function encodeBase62(value: bigint): string {
  if (value < 0n) throw new RangeError("base62 cannot encode negative values");
  if (value === 0n) return "0";
  let out = "";
  let n = value;
  while (n > 0n) {
    out = ALPHABET[Number(n % BASE)] + out;
    n /= BASE;
  }
  return out;
}

export function decodeBase62(code: string): bigint {
  let value = 0n;
  for (const char of code) {
    const index = ALPHABET.indexOf(char);
    if (index === -1) throw new TypeError(`Invalid base62 character "${char}"`);
    value = value * BASE + BigInt(index);
  }
  return value;
}

/** A cryptographically random code of `length` characters. */
export function randomCode(length = 7): string {
  let out = "";
  for (let i = 0; i < length; i++) out += ALPHABET[randomInt(ALPHABET.length)];
  return out;
}

/**
 * A Snowflake-ish 64-bit id: 41 bits of millisecond timestamp, 10 bits of machine id, 12
 * bits of per-millisecond sequence. Ids are time-ordered and unique across up to 1024 nodes
 * without any coordination - the property that makes them attractive at scale.
 *
 * When the sequence overflows within one millisecond we spin to the next millisecond rather
 * than risk a duplicate.
 */
export class SnowflakeGenerator {
  private lastTimestamp = -1n;
  private sequence = 0n;

  constructor(
    private readonly machineId: bigint = 1n,
    /** Custom epoch keeps ids small; 2024-01-01T00:00:00Z. */
    private readonly epoch: bigint = 1_704_067_200_000n,
    private readonly now: () => number = Date.now,
  ) {
    if (machineId < 0n || machineId > 1023n) throw new RangeError("machineId must be 0..1023");
  }

  next(): bigint {
    let timestamp = BigInt(this.now());

    if (timestamp === this.lastTimestamp) {
      this.sequence = (this.sequence + 1n) & 0xfffn; // 12 bits
      if (this.sequence === 0n) {
        // Sequence exhausted this millisecond - wait for the clock to advance.
        while (BigInt(this.now()) <= this.lastTimestamp) {
          /* spin */
        }
        timestamp = BigInt(this.now());
      }
    } else {
      this.sequence = 0n;
    }

    if (timestamp < this.lastTimestamp) {
      // Clock moved backwards (NTP correction). Refusing is safer than issuing a duplicate.
      throw new Error("Clock moved backwards; refusing to generate an id");
    }
    if (timestamp < this.epoch) {
      // Fail here with a clear message rather than producing a negative id that would blow
      // up further downstream in base62 encoding.
      throw new RangeError(
        `Clock (${timestamp}) is before the generator epoch (${this.epoch}); ` +
          "configure an earlier epoch or fix the system clock",
      );
    }

    this.lastTimestamp = timestamp;
    return ((timestamp - this.epoch) << 22n) | (this.machineId << 12n) | this.sequence;
  }
}

/** Codes that would be confusing or offensive as auto-generated slugs. */
const RESERVED = new Set(["api", "admin", "health", "stats", "dashboard", "static", "favicon"]);

export function isReserved(code: string): boolean {
  return RESERVED.has(code.toLowerCase());
}

/** Custom aliases: URL-safe, reasonable length, not a route we already own. */
export function validateAlias(alias: string): string[] {
  const problems: string[] = [];
  if (!/^[A-Za-z0-9_-]+$/.test(alias)) {
    problems.push("may only contain letters, digits, hyphen, and underscore");
  }
  if (alias.length < 1 || alias.length > 64) problems.push("must be 1-64 characters");
  if (isReserved(alias)) problems.push("is a reserved word");
  return problems;
}
