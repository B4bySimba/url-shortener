/**
 * An LRU cache with O(1) get, set, and eviction.
 *
 * The data structure is the classic pairing:
 *
 *   Map<key, Node>          — O(1) lookup by key
 *   doubly-linked list      — O(1) move-to-front and O(1) evict-from-back
 *
 *       head (most recent)                          tail (least recent)
 *         ┌─────┐    ┌─────┐    ┌─────┐    ┌─────┐
 *   null ←│  A  │←──→│  B  │←──→│  C  │←──→│  D  │→ null
 *         └─────┘    └─────┘    └─────┘    └─────┘
 *                                             ↑ evicted first
 *
 * A `get` unlinks the node and relinks it at the head. A `set` past capacity drops the tail.
 * Both are pointer swaps — no scanning, no sorting, no timestamps.
 *
 * (JS `Map` preserves insertion order, so a cache can be built on `Map` alone by deleting
 * and re-inserting on access. That is O(1) amortized too, but it hides the mechanism, and
 * the mechanism is the point of this project. The linked list is written out on purpose.)
 *
 * Optional per-entry TTL: expired entries are treated as misses and unlinked lazily on
 * access, which avoids a background timer.
 */

interface Node<K, V> {
  key: K;
  value: V;
  expiresAt: number | undefined;
  prev: Node<K, V> | undefined;
  next: Node<K, V> | undefined;
}

export interface LruStats {
  hits: number;
  misses: number;
  evictions: number;
  expirations: number;
  size: number;
  capacity: number;
  hitRate: number;
}

export class LruCache<K, V> {
  private map = new Map<K, Node<K, V>>();
  private head: Node<K, V> | undefined;
  private tail: Node<K, V> | undefined;

  private hits = 0;
  private misses = 0;
  private evictions = 0;
  private expirations = 0;

  constructor(
    private readonly capacity: number,
    private readonly now: () => number = Date.now,
  ) {
    if (capacity <= 0) throw new RangeError("LRU capacity must be positive");
  }

  get size(): number {
    return this.map.size;
  }

  get(key: K): V | undefined {
    const node = this.map.get(key);
    if (!node) {
      this.misses++;
      return undefined;
    }
    if (node.expiresAt !== undefined && node.expiresAt <= this.now()) {
      this.unlink(node);
      this.map.delete(key);
      this.expirations++;
      this.misses++;
      return undefined;
    }
    this.moveToFront(node);
    this.hits++;
    return node.value;
  }

  /** Membership test that does not affect recency or statistics. */
  peek(key: K): V | undefined {
    const node = this.map.get(key);
    if (!node) return undefined;
    if (node.expiresAt !== undefined && node.expiresAt <= this.now()) return undefined;
    return node.value;
  }

  set(key: K, value: V, ttlMs?: number): void {
    const expiresAt = ttlMs === undefined ? undefined : this.now() + ttlMs;
    const existing = this.map.get(key);

    if (existing) {
      existing.value = value;
      existing.expiresAt = expiresAt;
      this.moveToFront(existing);
      return;
    }

    const node: Node<K, V> = { key, value, expiresAt, prev: undefined, next: undefined };
    this.map.set(key, node);
    this.pushFront(node);

    if (this.map.size > this.capacity) this.evict();
  }

  delete(key: K): boolean {
    const node = this.map.get(key);
    if (!node) return false;
    this.unlink(node);
    return this.map.delete(key);
  }

  clear(): void {
    this.map.clear();
    this.head = undefined;
    this.tail = undefined;
  }

  /** Keys ordered most-recently-used first — mainly for tests and introspection. */
  keys(): K[] {
    const out: K[] = [];
    for (let node = this.head; node; node = node.next) out.push(node.key);
    return out;
  }

  stats(): LruStats {
    const total = this.hits + this.misses;
    return {
      hits: this.hits,
      misses: this.misses,
      evictions: this.evictions,
      expirations: this.expirations,
      size: this.map.size,
      capacity: this.capacity,
      hitRate: total === 0 ? 0 : this.hits / total,
    };
  }

  // --- list plumbing --------------------------------------------------------

  private pushFront(node: Node<K, V>): void {
    node.prev = undefined;
    node.next = this.head;
    if (this.head) this.head.prev = node;
    this.head = node;
    this.tail ??= node;
  }

  private unlink(node: Node<K, V>): void {
    if (node.prev) node.prev.next = node.next;
    else this.head = node.next;
    if (node.next) node.next.prev = node.prev;
    else this.tail = node.prev;
    node.prev = undefined;
    node.next = undefined;
  }

  private moveToFront(node: Node<K, V>): void {
    if (this.head === node) return;
    this.unlink(node);
    this.pushFront(node);
  }

  private evict(): void {
    const victim = this.tail;
    if (!victim) return;
    this.unlink(victim);
    this.map.delete(victim.key);
    this.evictions++;
  }
}
