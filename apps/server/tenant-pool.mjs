// Bounded LRU pool for per-account tenant services.
// Active tenants (e.g. running AI tasks or queued jobs) are pinned and never evicted.
export class TenantPool {
  constructor({ maxSize = 64, isPinned = () => false, onEvict = () => {} } = {}) {
    if (!Number.isSafeInteger(maxSize) || maxSize < 1)
      throw RangeError("INVALID_POOL_SIZE");
    this.maxSize = maxSize;
    this.isPinned = isPinned;
    this.onEvict = onEvict;
    this.entries = new Map();
  }

  get size() {
    return this.entries.size;
  }

  has(key) {
    return this.entries.has(key);
  }

  get(key) {
    if (!this.entries.has(key)) return undefined;
    const value = this.entries.get(key);
    // Refresh recency in LRU order.
    this.entries.delete(key);
    this.entries.set(key, value);
    return value;
  }

  set(key, value) {
    if (this.entries.has(key)) this.entries.delete(key);
    this.entries.set(key, value);
    this.evictIfNeeded(key);
    return this;
  }

  delete(key) {
    return this.entries.delete(key);
  }

  values() {
    return this.entries.values();
  }

  keys() {
    return this.entries.keys();
  }

  evictIfNeeded(keepKey) {
    if (this.entries.size <= this.maxSize) return 0;
    let evicted = 0;
    for (const [key, value] of [...this.entries.entries()]) {
      if (this.entries.size <= this.maxSize) break;
      if (key === keepKey || this.isPinned(key, value)) continue;
      this.entries.delete(key);
      evicted++;
      this.onEvict(key, value);
    }
    return evicted;
  }

  clear() {
    const items = [...this.entries.entries()];
    this.entries.clear();
    for (const [key, value] of items) this.onEvict(key, value);
  }
}
