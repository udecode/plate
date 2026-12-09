/**
 * Internal byte-weighted S3-FIFO cache (Yang et al., SOSP 2023).
 *
 * Uses three FIFO queues:
 * - Small FIFO (`S`, default 10% of `maxBytes`): catches one-hit scan pollution
 * - Main FIFO (`M`, 90% of `maxBytes`): holds promoted / ghost-returning working set
 * - Ghost FIFO (`G`, bounded key-only set): remembers recently evicted `S` keys with zero payload bytes
 *
 * Oversized admission rules:
 * - `bytes > maxBytes`: removes any stale entry for `key` and skips caching without displacing working set.
 * - `bytes > smallMaxBytes && bytes <= maxBytes`: admits directly into `M`.
 *
 * Termination guarantees:
 * - `evictFromS` inspects at most `S.size` entries per pass.
 * - `evictFromM` inspects at most `M.size * (MAX_FREQ + 1)` entries per pass.
 * - `delete()` and `clear()` ignore `canEvict` so lens/revision purges never leak stale data.
 */

const MAX_FREQ = 3;
const DEFAULT_SMALL_RATIO = 0.1;

type QueueLocation = 'main' | 'small';

type FifoNode<TValue> = {
  bytes: number;
  freq: number;
  key: string;
  location: QueueLocation;
  next: FifoNode<TValue> | null;
  prev: FifoNode<TValue> | null;
  value: TValue;
};

class FifoQueue<TValue> {
  bytes = 0;
  head: FifoNode<TValue> | null = null;
  size = 0;
  tail: FifoNode<TValue> | null = null;

  /** Push to the newest (head) end of the FIFO. */
  pushHead(node: FifoNode<TValue>): void {
    node.prev = null;
    node.next = this.head;
    if (this.head !== null) {
      this.head.prev = node;
    } else {
      this.tail = node;
    }
    this.head = node;
    this.size += 1;
    this.bytes += node.bytes;
  }

  /** Pop from the oldest (tail) end of the FIFO. */
  popTail(): FifoNode<TValue> | null {
    const node = this.tail;

    if (node === null) return null;
    this.remove(node);

    return node;
  }

  remove(node: FifoNode<TValue>): void {
    if (node.prev !== null) {
      node.prev.next = node.next;
    } else if (this.head === node) {
      this.head = node.next;
    }

    if (node.next !== null) {
      node.next.prev = node.prev;
    } else if (this.tail === node) {
      this.tail = node.prev;
    }

    node.prev = null;
    node.next = null;
    this.size -= 1;
    this.bytes -= node.bytes;
  }

  clear(): void {
    let cur = this.head;

    while (cur !== null) {
      const { next } = cur;

      cur.prev = null;
      cur.next = null;
      cur = next;
    }
    this.head = null;
    this.tail = null;
    this.size = 0;
    this.bytes = 0;
  }
}

export type S3FifoCacheOptions<TValue> = Readonly<{
  canEvict?: (key: string, value: TValue) => boolean;
  maxBytes: number;
  maxEntries?: number;
  maxGhostEntries?: number;
  onEvict?: (
    key: string,
    value: TValue,
    reason: 'capacity' | 'clear' | 'delete' | 'governor'
  ) => void;
  sizeOf: (value: TValue, key: string) => number;
  smallRatio?: number;
}>;

type S3FifoCacheStats = Readonly<{
  evictions: number;
  ghostHits: number;
  ghostSize: number;
  hits: number;
  mainBytes: number;
  mainEntries: number;
  misses: number;
  promotions: number;
  smallBytes: number;
  smallEntries: number;
  totalBytes: number;
  totalEntries: number;
}>;

export type S3FifoCache<TValue> = Readonly<{
  clear: () => void;
  delete: (key: string) => boolean;
  evictBytes: (targetBytes: number) => number;
  get: (key: string) => TValue | undefined;
  has: (key: string) => boolean;
  readonly hits: number;
  readonly misses: number;
  set: (key: string, value: TValue) => boolean;
  readonly size: number;
  stats: () => S3FifoCacheStats;
  readonly totalBytes: number;
}>;

const normalizeByteWeight = (raw: number): number => {
  if (!Number.isFinite(raw) || raw < 1) return 1;

  return Math.ceil(raw);
};

export const createS3FifoCache = <TValue>(
  options: S3FifoCacheOptions<TValue>
): S3FifoCache<TValue> => {
  const { maxBytes, onEvict, sizeOf } = options;

  if (!Number.isFinite(maxBytes) || maxBytes < 1) {
    throw new RangeError(
      'S3FifoCache maxBytes must be a positive finite number.'
    );
  }

  const { maxEntries } = options;

  if (
    maxEntries !== undefined &&
    (!Number.isInteger(maxEntries) || maxEntries < 1)
  ) {
    throw new RangeError('S3FifoCache maxEntries must be a positive integer.');
  }

  const smallRatio = options.smallRatio ?? DEFAULT_SMALL_RATIO;

  if (!Number.isFinite(smallRatio) || smallRatio <= 0 || smallRatio > 0.5) {
    throw new RangeError('S3FifoCache smallRatio must be in (0, 0.5].');
  }

  const smallMaxBytes = Math.max(1, Math.floor(maxBytes * smallRatio));
  const mainMaxBytes = Math.max(1, maxBytes - smallMaxBytes);
  const entryLimit = maxEntries ?? Number.POSITIVE_INFINITY;
  const smallMaxEntries =
    maxEntries !== undefined
      ? Math.max(1, Math.floor(maxEntries * smallRatio))
      : Number.POSITIVE_INFINITY;
  const mainMaxEntries =
    maxEntries !== undefined
      ? Math.max(1, maxEntries - smallMaxEntries)
      : Number.POSITIVE_INFINITY;
  const maxGhostEntries = Math.max(
    1,
    Math.floor(options.maxGhostEntries ?? maxEntries ?? 4096)
  );
  const { canEvict } = options;

  const map = new Map<string, FifoNode<TValue>>();
  const small = new FifoQueue<TValue>();
  const main = new FifoQueue<TValue>();
  // Insertion-ordered Set acts as a zero-payload FIFO ghost ring.
  const ghost = new Set<string>();

  let hits = 0;
  let misses = 0;
  let evictions = 0;
  let promotions = 0;
  let ghostHits = 0;

  const insertGhost = (key: string): void => {
    if (ghost.has(key)) {
      ghost.delete(key);
    } else if (ghost.size >= maxGhostEntries) {
      const oldest = ghost.values().next().value;

      if (oldest !== undefined) {
        ghost.delete(oldest);
      }
    }
    ghost.add(key);
  };

  const evictNode = (
    node: FifoNode<TValue>,
    reason: 'capacity' | 'governor'
  ): number => {
    map.delete(node.key);
    evictions += 1;
    onEvict?.(node.key, node.value, reason);

    return node.bytes;
  };

  /**
   * Evict from `M` using bounded clock/second-chance traversal.
   * Returns bytes evicted (`0` if all entries in `M` are pinned).
   */
  const evictOneFromMain = (reason: 'capacity' | 'governor'): number => {
    const maxSteps = main.size * (MAX_FREQ + 1);

    for (let step = 0; step < maxSteps; step += 1) {
      const candidate = main.popTail();

      if (candidate === null) return 0;

      if (canEvict && !canEvict(candidate.key, candidate.value)) {
        main.pushHead(candidate);
        continue;
      }

      if (candidate.freq > 0) {
        candidate.freq -= 1;
        main.pushHead(candidate);
        continue;
      }

      return evictNode(candidate, reason);
    }

    return 0;
  };

  /**
   * Evict or promote from `S`, inspecting at most `S.size` entries.
   * Returns actual bytes evicted (either directly from `S` or from `M` when a promotion trims `M`).
   */
  const evictStepFromSmall = (
    reason: 'capacity' | 'governor',
    maxBytesToFree?: number
  ): number => {
    const limit = small.size;

    for (let i = 0; i < limit; i += 1) {
      const candidate = small.popTail();

      if (candidate === null) return 0;

      if (canEvict && !canEvict(candidate.key, candidate.value)) {
        small.pushHead(candidate);
        continue;
      }

      if (candidate.freq > 0) {
        candidate.freq = 0;
        candidate.location = 'main';
        main.pushHead(candidate);
        promotions += 1;
        let freedFromMain = 0;

        // Trim main if promotion pushed it over main byte or entry budget.
        while (main.bytes > mainMaxBytes || main.size > mainMaxEntries) {
          const freed = evictOneFromMain(reason);

          if (freed === 0) break;
          freedFromMain += freed;
          if (maxBytesToFree !== undefined && freedFromMain >= maxBytesToFree) {
            return freedFromMain;
          }
        }
        if (freedFromMain > 0) {
          return freedFromMain;
        }

        // One promotion shrank S by one entry; let caller re-check budgets before touching newer S entries.
        return 0;
      }

      insertGhost(candidate.key);

      return evictNode(candidate, reason);
    }

    return 0;
  };

  const enforceLocalBudget = (): void => {
    // Only evict once aggregate maxBytes or maxEntries is exceeded so unused M capacity stays usable.
    while (small.bytes + main.bytes > maxBytes || map.size > entryLimit) {
      let freed = 0;

      if (
        small.size > 0 &&
        (small.bytes > smallMaxBytes ||
          small.size > smallMaxEntries ||
          main.size === 0)
      ) {
        const prevSmall = small.bytes;
        const prevSmallSize = small.size;

        freed = evictStepFromSmall('capacity');
        if (
          freed === 0 &&
          (small.bytes < prevSmall || small.size < prevSmallSize)
        ) {
          // Promoted from S -> M; continue loop to trim M.
          continue;
        }
      }

      if (freed === 0 && main.size > 0) {
        freed = evictOneFromMain('capacity');
      }

      if (freed === 0 && small.size > 0) {
        // Fallback: try remaining S entries when M is completely pinned.
        const limit = small.size;

        for (let i = 0; i < limit; i += 1) {
          const candidate = small.popTail();

          if (candidate === null) break;
          if (canEvict && !canEvict(candidate.key, candidate.value)) {
            small.pushHead(candidate);
            continue;
          }
          insertGhost(candidate.key);
          freed = evictNode(candidate, 'capacity');
          break;
        }
      }

      if (freed === 0) {
        // Every remaining entry is pinned.
        break;
      }
    }
  };

  const get = (key: string): TValue | undefined => {
    const node = map.get(key);

    if (node === undefined) {
      misses += 1;
      return undefined;
    }

    hits += 1;
    if (node.freq < MAX_FREQ) {
      node.freq += 1;
    }

    return node.value;
  };

  const set = (key: string, value: TValue): boolean => {
    const bytes = normalizeByteWeight(sizeOf(value, key));
    const existing = map.get(key);

    if (bytes > maxBytes) {
      if (existing !== undefined) {
        const queue = existing.location === 'small' ? small : main;

        queue.remove(existing);
        map.delete(key);
        onEvict?.(key, existing.value, 'capacity');
      }

      return false;
    }

    if (existing !== undefined) {
      const previousValue = existing.value;
      const queue = existing.location === 'small' ? small : main;

      queue.bytes += bytes - existing.bytes;
      existing.bytes = bytes;
      existing.value = value;
      if (previousValue !== value) {
        onEvict?.(key, previousValue, 'capacity');
      }
      if (existing.freq < MAX_FREQ) {
        existing.freq += 1;
      }
      // If an S entry grew past smallMaxBytes, promote it to M.
      if (existing.location === 'small' && bytes > smallMaxBytes) {
        small.remove(existing);
        existing.location = 'main';
        existing.freq = 0;
        main.pushHead(existing);
      }
      enforceLocalBudget();

      return true;
    }

    const fromGhost = ghost.delete(key);

    if (fromGhost) {
      ghostHits += 1;
    }

    const targetLocation: QueueLocation =
      fromGhost || bytes > smallMaxBytes ? 'main' : 'small';
    const node: FifoNode<TValue> = {
      bytes,
      freq: 0,
      key,
      location: targetLocation,
      next: null,
      prev: null,
      value,
    };

    map.set(key, node);
    if (targetLocation === 'main') {
      main.pushHead(node);
    } else {
      small.pushHead(node);
    }

    enforceLocalBudget();

    return map.has(key);
  };

  const del = (key: string): boolean => {
    const node = map.get(key);

    if (node === undefined) return false;
    const queue = node.location === 'small' ? small : main;

    queue.remove(node);
    map.delete(key);
    onEvict?.(key, node.value, 'delete');

    return true;
  };

  const clear = (): void => {
    if (onEvict) {
      for (const [k, node] of map) {
        onEvict(k, node.value, 'clear');
      }
    }
    small.clear();
    main.clear();
    map.clear();
    ghost.clear();
  };

  const evictBytes = (targetBytes: number): number => {
    if (!Number.isFinite(targetBytes) || targetBytes <= 0) return 0;

    let freedTotal = 0;

    // 1. Drain zero-freq S entries first (one-hit scans).
    while (freedTotal < targetBytes && small.size > 0) {
      const prevSmall = small.bytes;
      const prevSmallSize = small.size;
      const freed = evictStepFromSmall('governor', targetBytes - freedTotal);

      freedTotal += freed;
      if (
        freed === 0 &&
        small.bytes >= prevSmall &&
        small.size >= prevSmallSize
      ) {
        break;
      }
    }

    // 2. Drain M entries via bounded clock pass.
    while (freedTotal < targetBytes && main.size > 0) {
      const freed = evictOneFromMain('governor');

      if (freed === 0) break;
      freedTotal += freed;
    }

    // 3. If still short, evict any unpinned remaining S entries regardless of freq.
    if (freedTotal < targetBytes && small.size > 0) {
      const limit = small.size;

      for (let i = 0; i < limit && freedTotal < targetBytes; i += 1) {
        const candidate = small.popTail();

        if (candidate === null) break;
        if (canEvict && !canEvict(candidate.key, candidate.value)) {
          small.pushHead(candidate);
          continue;
        }
        insertGhost(candidate.key);
        freedTotal += evictNode(candidate, 'governor');
      }
    }

    return freedTotal;
  };

  const stats = (): S3FifoCacheStats =>
    Object.freeze({
      evictions,
      ghostHits,
      ghostSize: ghost.size,
      hits,
      mainBytes: main.bytes,
      mainEntries: main.size,
      misses,
      promotions,
      smallBytes: small.bytes,
      smallEntries: small.size,
      totalBytes: small.bytes + main.bytes,
      totalEntries: map.size,
    });

  return Object.freeze({
    clear,
    delete: del,
    evictBytes,
    get,
    has: (key: string) => map.has(key),
    get hits() {
      return hits;
    },
    get misses() {
      return misses;
    },
    set,
    get size() {
      return map.size;
    },
    stats,
    get totalBytes() {
      return small.bytes + main.bytes;
    },
  });
};
