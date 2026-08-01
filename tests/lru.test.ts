import assert from "node:assert/strict";
import { test } from "node:test";
import { LruCache } from "../src/lru.js";

test("get/set round-trips and reports size", () => {
  const cache = new LruCache<string, number>(3);
  cache.set("a", 1);
  cache.set("b", 2);
  assert.equal(cache.get("a"), 1);
  assert.equal(cache.get("missing"), undefined);
  assert.equal(cache.size, 2);
});

test("evicts the least-recently-USED, not the oldest inserted", () => {
  const cache = new LruCache<string, number>(3);
  cache.set("a", 1);
  cache.set("b", 2);
  cache.set("c", 3);

  cache.get("a"); // 'a' is now the most recent, so 'b' is the eviction victim
  cache.set("d", 4);

  assert.equal(cache.get("b"), undefined, "b was evicted");
  assert.equal(cache.get("a"), 1, "a survived because it was accessed");
  assert.equal(cache.get("c"), 3);
  assert.equal(cache.get("d"), 4);
});

test("recency order is maintained head-to-tail", () => {
  const cache = new LruCache<string, number>(4);
  cache.set("a", 1);
  cache.set("b", 2);
  cache.set("c", 3);
  assert.deepEqual(cache.keys(), ["c", "b", "a"]);

  cache.get("a");
  assert.deepEqual(cache.keys(), ["a", "c", "b"]);
});

test("overwriting a key updates the value and refreshes recency", () => {
  const cache = new LruCache<string, number>(2);
  cache.set("a", 1);
  cache.set("b", 2);
  cache.set("a", 99); // refreshes 'a'
  cache.set("c", 3); // evicts 'b'

  assert.equal(cache.get("a"), 99);
  assert.equal(cache.get("b"), undefined);
  assert.equal(cache.size, 2);
});

test("delete unlinks correctly from head, middle, and tail", () => {
  const cache = new LruCache<string, number>(5);
  for (const k of ["a", "b", "c"]) cache.set(k, 1);
  // order is c, b, a
  assert.equal(cache.delete("b"), true, "middle");
  assert.deepEqual(cache.keys(), ["c", "a"]);
  assert.equal(cache.delete("c"), true, "head");
  assert.deepEqual(cache.keys(), ["a"]);
  assert.equal(cache.delete("a"), true, "tail (and only)");
  assert.deepEqual(cache.keys(), []);
  assert.equal(cache.delete("gone"), false);
});

test("TTL entries expire and count as misses", () => {
  let now = 1000;
  const cache = new LruCache<string, number>(5, () => now);
  cache.set("a", 1, 100);
  assert.equal(cache.get("a"), 1);

  now = 1101; // past the TTL
  assert.equal(cache.get("a"), undefined);
  assert.equal(cache.size, 0, "expired entry is unlinked");
  assert.equal(cache.stats().expirations, 1);
});

test("peek does not affect recency or stats", () => {
  const cache = new LruCache<string, number>(2);
  cache.set("a", 1);
  cache.set("b", 2);

  assert.equal(cache.peek("a"), 1);
  const before = cache.stats();
  assert.equal(before.hits, 0, "peek is not a hit");

  cache.set("c", 3); // 'a' is still LRU because peek didn't refresh it
  assert.equal(cache.peek("a"), undefined, "a was evicted");
});

test("stats track hits, misses, evictions, and hit rate", () => {
  const cache = new LruCache<string, number>(2);
  cache.set("a", 1);
  cache.get("a"); // hit
  cache.get("z"); // miss
  cache.set("b", 2);
  cache.set("c", 3); // evicts

  const stats = cache.stats();
  assert.equal(stats.hits, 1);
  assert.equal(stats.misses, 1);
  assert.equal(stats.evictions, 1);
  assert.equal(stats.hitRate, 0.5);
  assert.equal(stats.capacity, 2);
});

test("capacity of 1 always holds only the newest", () => {
  const cache = new LruCache<string, number>(1);
  cache.set("a", 1);
  cache.set("b", 2);
  assert.equal(cache.get("a"), undefined);
  assert.equal(cache.get("b"), 2);
});

test("rejects a non-positive capacity", () => {
  assert.throws(() => new LruCache<string, number>(0), RangeError);
  assert.throws(() => new LruCache<string, number>(-5), RangeError);
});

test("survives a heavy random workload without corrupting the list", () => {
  const cache = new LruCache<number, number>(50);
  for (let i = 0; i < 5000; i++) {
    const key = Math.floor(Math.random() * 200);
    if (Math.random() < 0.5) cache.set(key, key);
    else cache.get(key);
  }
  // The invariant that matters: the list and the map never disagree about size.
  assert.ok(cache.size <= 50);
  assert.equal(cache.keys().length, cache.size);
  assert.equal(new Set(cache.keys()).size, cache.size, "no duplicate nodes in the list");
});
