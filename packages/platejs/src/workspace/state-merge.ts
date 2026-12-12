import { cloneValue } from '../internal/utils/cloneValue';

/** Options customizing `mergeIdentifiedList3Way`. */
export type MergeIdentifiedList3WayOptions<T extends { id: string }> =
  Readonly<{
    /** Optional comparator applied to the merged output list. */
    compare?: (a: T, b: T) => number;
    /**
     * When `true` and the merged list would be empty while `stored` is
     * non-empty, returns a clone of `stored` (preserving non-empty schema invariants).
     */
    preserveNonEmpty?: boolean;
  }>;

/** Context passed to `MergeRecordMap3WayOptions.resolveConflict`. */
export type MergeRecordMapConflictContext = Readonly<{
  /** `true` when `stored` still matches `base` verbatim for this entry. */
  storedUnchanged: boolean;
}>;

/** Options customizing `mergeRecordMap3Way`. */
export type MergeRecordMap3WayOptions<T> = Readonly<{
  /**
   * Resolves entries present in both `stored` and `local`.
   * Defaults to taking `local` when `storedUnchanged`, else `stored`.
   */
  resolveConflict?: (
    stored: T,
    local: T,
    base: T | undefined,
    context: MergeRecordMapConflictContext
  ) => T;
}>;

/**
 * Performs a 3-way merge of two lists of `{ id: string }` records against an
 * optional common `base` snapshot, honoring local additions, updates, and
 * tombstones without clobbering concurrent changes in `stored`.
 */
export const mergeIdentifiedList3Way = <T extends { id: string }>(
  stored: readonly T[],
  local: readonly T[],
  base?: readonly T[],
  options?: MergeIdentifiedList3WayOptions<T>
): T[] => {
  const baseById = new Map(
    (base ?? []).map((item) => [item.id, JSON.stringify(item)])
  );
  const localById = new Map(local.map((item) => [item.id, item]));
  const result: T[] = [];
  const seen = new Set<string>();

  for (const item of stored) {
    seen.add(item.id);
    const localItem = localById.get(item.id);
    const baseJson = baseById.get(item.id);
    const storedUnchanged =
      baseJson !== undefined && JSON.stringify(item) === baseJson;

    if (!localItem && storedUnchanged) continue;
    if (
      localItem &&
      storedUnchanged &&
      JSON.stringify(localItem) !== baseJson
    ) {
      result.push(cloneValue(localItem));
    } else {
      result.push(cloneValue(item));
    }
  }

  for (const item of local) {
    if (seen.has(item.id)) continue;
    const baseJson = baseById.get(item.id);
    if (baseJson === undefined || JSON.stringify(item) !== baseJson) {
      result.push(cloneValue(item));
    }
  }

  if (options?.preserveNonEmpty && result.length === 0 && stored.length > 0) {
    const fallback = stored.map((item) => cloneValue(item));
    if (options.compare) fallback.sort(options.compare);
    return fallback;
  }

  if (options?.compare) {
    result.sort(options.compare);
  }

  return result;
};

/**
 * Performs a 3-way merge of two string-keyed record maps against an optional
 * common `base` snapshot, preserving concurrent additions, updates, and
 * tombstones without mutating any input map.
 */
export const mergeRecordMap3Way = <T>(
  stored: Readonly<Record<string, T>>,
  local: Readonly<Record<string, T>>,
  base?: Readonly<Record<string, T>>,
  options?: MergeRecordMap3WayOptions<T>
): Record<string, T> => {
  const merged: Record<string, T> = {};

  for (const [id, existing] of Object.entries(stored)) {
    const hasBase = base !== undefined && Object.hasOwn(base, id);
    const baseVal = hasBase ? base[id] : undefined;
    const storedUnchanged =
      baseVal !== undefined &&
      JSON.stringify(existing) === JSON.stringify(baseVal);

    if (!Object.hasOwn(local, id)) {
      if (storedUnchanged) continue;
      merged[id] = cloneValue(existing);
      continue;
    }

    const localVal = local[id];
    if (options?.resolveConflict) {
      merged[id] = cloneValue(
        options.resolveConflict(existing, localVal, baseVal, {
          storedUnchanged,
        })
      );
    } else {
      merged[id] = storedUnchanged
        ? cloneValue(localVal)
        : cloneValue(existing);
    }
  }

  for (const [id, localVal] of Object.entries(local)) {
    if (Object.hasOwn(stored, id)) continue;
    const hasBase = base !== undefined && Object.hasOwn(base, id);
    const baseVal = hasBase ? base[id] : undefined;
    if (
      baseVal !== undefined &&
      JSON.stringify(localVal) === JSON.stringify(baseVal)
    ) {
      continue;
    }
    merged[id] = cloneValue(localVal);
  }

  return merged;
};
