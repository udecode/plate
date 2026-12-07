import { type Path, PathApi } from '../interfaces/path';

/**
 * Picks the surviving entry index whose original index is closest to
 * `targetPrimaryIndex`. Preserves the original primary entry whenever it
 * survives, and otherwise selects the nearest survivor.
 */
export const pickNearestSurvivingIndex = (
  entries: ReadonlyArray<Readonly<{ origIndex: number }>>,
  targetPrimaryIndex: number
): number => {
  let primaryIndex = 0;
  let bestDist = Number.POSITIVE_INFINITY;

  for (let i = 0; i < entries.length; i += 1) {
    const dist = Math.abs(entries[i].origIndex - targetPrimaryIndex);

    if (dist < bestDist) {
      bestDist = dist;
      primaryIndex = i;
    }
  }

  return primaryIndex;
};

/**
 * Resolves surviving node-selection endpoints while preserving selection
 * direction (`backward` means anchor falls back to the last survivor and
 * focus falls back to the first survivor).
 */
export const resolveSurvivingNodeEndpoints = <T>(
  survivors: readonly [T, ...T[]],
  anchor: T | null,
  focus: T | null,
  backward: boolean
): Readonly<{ anchor: T; focus: T }> => {
  const first = survivors[0];
  const last = survivors.at(-1) ?? first;

  return {
    anchor: anchor ?? (backward ? last : first),
    focus: focus ?? (backward ? first : last),
  };
};

/**
 * Collects every top-level block slot index covered by a range (inclusive of
 * both anchor and focus slots).
 */
export const collectCoveredTopLevelSlots = (
  anchorPath: Path,
  focusPath: Path
): number[] => {
  const start = Math.min(anchorPath[0] ?? 0, focusPath[0] ?? 0);
  const end = Math.max(anchorPath[0] ?? 0, focusPath[0] ?? 0);
  const slots: number[] = [];

  for (let slot = start; slot <= end; slot += 1) {
    slots.push(slot);
  }

  return slots;
};

/** Finds an exact or ancestor path in canonical node-selection paths. */
export const matchCanonicalNodePath = (
  canonicalPaths: readonly Path[],
  candidate: Path | null
): Path | null => {
  if (!candidate) return null;

  return (
    canonicalPaths.find(
      (path) =>
        PathApi.equals(path, candidate) || PathApi.isAncestor(path, candidate)
    ) ?? null
  );
};
