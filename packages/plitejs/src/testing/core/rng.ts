/** Seeded deterministic pseudo-random generator for reproducible simulations. */
export type SimRng = Readonly<{
  /** Returns `true` with probability `probability` (default `0.5`). */
  bool: (probability?: number) => boolean;
  /** Derives an independent deterministic child stream scoped to `label`. */
  fork: (label: string) => SimRng;
  /** Returns `bytes` random bytes encoded as lowercase hex. */
  hex: (bytes: number) => string;
  /** Returns a uniform integer in `[min, max]` inclusive. */
  int: (min: number, max: number) => number;
  /** Returns a uniform float in `[0, 1)`. */
  next: () => number;
  /** Picks a uniform element from a non-empty array. */
  pick: <T>(items: readonly T[]) => T;
  /** Returns a new deterministically shuffled copy of `items` (Fisher-Yates). */
  shuffle: <T>(items: readonly T[]) => T[];
}>;

const hashLabel = (seed: number, label: string): number => {
  let hash = (seed ^ 0x81_1c_9d_c5) >>> 0;

  for (let index = 0; index < label.length; index += 1) {
    hash ^= label.charCodeAt(index);
    hash = Math.imul(hash, 0x01_00_01_93) >>> 0;
  }

  return hash >>> 0;
};

/**
 * Creates a deterministic Mulberry32 PRNG seeded by a 32-bit integer.
 * Calling `fork(label)` derives an independent stream whose draws never shift
 * when sibling streams advance.
 */
export const createSimRng = (seed: number): SimRng => {
  if (!Number.isFinite(seed)) {
    throw new RangeError('createSimRng(seed) requires a finite number.');
  }
  const baseSeed = seed >>> 0;
  let state = baseSeed;

  const next = (): number => {
    state = (state + 0x6d_2b_79_f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);

    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed);

    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };

  const int = (min: number, max: number): number => {
    if (max <= min) return min;

    return min + Math.floor(next() * (max - min + 1));
  };

  const bool = (probability = 0.5): boolean => next() < probability;

  const pick = <T>(items: readonly T[]): T => {
    if (items.length === 0) {
      throw new RangeError('SimRng.pick() requires a non-empty array.');
    }

    return items[Math.min(items.length - 1, Math.floor(next() * items.length))];
  };

  const shuffle = <T>(items: readonly T[]): T[] => {
    const out = [...items];

    for (let index = out.length - 1; index > 0; index -= 1) {
      const swapIndex = Math.floor(next() * (index + 1));
      const tmp = out[index];

      out[index] = out[swapIndex];
      out[swapIndex] = tmp;
    }

    return out;
  };

  const hex = (bytes: number): string => {
    const count = Math.max(0, Math.floor(bytes));
    let out = '';

    for (let index = 0; index < count; index += 1) {
      out += int(0, 255).toString(16).padStart(2, '0');
    }

    return out;
  };

  const fork = (label: string): SimRng =>
    createSimRng(hashLabel(baseSeed, label));

  return Object.freeze({
    bool,
    fork,
    hex,
    int,
    next,
    pick,
    shuffle,
  });
};
