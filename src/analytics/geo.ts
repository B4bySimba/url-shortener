/**
 * Geo lookup behind an interface, with a deterministic mock for tests.
 *
 * Real IP→country resolution needs a licensed database (MaxMind et al.) that is far too
 * large to vendor and would be a runtime dependency doing the thing this project is
 * demonstrating. So the *interface* is the deliverable: a production deployment implements
 * `GeoResolver` against MaxMind, and nothing else changes.
 *
 * `MockGeoResolver` is deterministic - it hashes the IP into a fixed country list - so tests
 * assert on stable output without a network or a database.
 */

export interface GeoLocation {
  country: string; // ISO 3166-1 alpha-2, or "??" when unknown
  countryName: string;
}

export interface GeoResolver {
  lookup(ip: string): GeoLocation;
}

const UNKNOWN: GeoLocation = { country: "??", countryName: "Unknown" };

const COUNTRIES: GeoLocation[] = [
  { country: "US", countryName: "United States" },
  { country: "GB", countryName: "United Kingdom" },
  { country: "DE", countryName: "Germany" },
  { country: "FR", countryName: "France" },
  { country: "JP", countryName: "Japan" },
  { country: "BR", countryName: "Brazil" },
  { country: "IN", countryName: "India" },
  { country: "CA", countryName: "Canada" },
  { country: "AU", countryName: "Australia" },
  { country: "NG", countryName: "Nigeria" },
];

export class MockGeoResolver implements GeoResolver {
  lookup(ip: string): GeoLocation {
    if (!ip || isPrivate(ip)) return UNKNOWN;
    // FNV-1a: tiny, fast, and stable across runs - the point is determinism, not crypto.
    let hash = 2166136261;
    for (let i = 0; i < ip.length; i++) {
      hash ^= ip.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
    return COUNTRIES[Math.abs(hash) % COUNTRIES.length] as GeoLocation;
  }
}

/** A resolver that knows nothing - the honest default when no database is configured. */
export class NullGeoResolver implements GeoResolver {
  lookup(): GeoLocation {
    return UNKNOWN;
  }
}

/** Loopback and RFC 1918 ranges have no meaningful country. */
export function isPrivate(ip: string): boolean {
  if (ip === "::1" || ip === "127.0.0.1" || ip.startsWith("127.")) return true;
  if (ip.startsWith("10.") || ip.startsWith("192.168.")) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(ip)) return true;
  if (ip.startsWith("fc") || ip.startsWith("fd")) return true; // unique local IPv6
  return false;
}
