import type { AgentPermissionTier } from './permissions';

/** Saved point-in-time snapshot of an artifact document with metadata and bookmark flag. */
export type ArtifactCheckpoint = Readonly<{
  artifactId: string;
  authorId: string;
  bookmarked?: boolean;
  createdAt: number;
  documentJson: string;
  documentSha256?: string;
  id: string;
  label: string;
  parentCheckpointId?: string;
  permissionTier: AgentPermissionTier;
  receiptToken?: string;
  targetCheckpointId?: string;
  turnIndex: number;
  version: number;
}>;

/** Default retention limit for checkpoints kept per artifact. */
export const DEFAULT_MAX_CHECKPOINTS = 50;

/**
 * Appends an immutable turn checkpoint while preserving existing checkpoints
 * and enforcing a bounded history cap. Bookmarked checkpoints are preserved
 * ahead of unbookmarked entries when pruning above `maxEntries`.
 */
export function appendArtifactCheckpoint(
  checkpoints: readonly ArtifactCheckpoint[],
  next: ArtifactCheckpoint,
  maxEntries: number = DEFAULT_MAX_CHECKPOINTS
): readonly ArtifactCheckpoint[] {
  const limit =
    Number.isFinite(maxEntries) && maxEntries >= 1
      ? Math.floor(maxEntries)
      : DEFAULT_MAX_CHECKPOINTS;
  const combined = [...checkpoints, next];

  if (combined.length <= limit) {
    return combined;
  }

  let excess = combined.length - limit;
  const dropIndices = new Set<number>();

  for (let i = 0; i < combined.length - 1 && excess > 0; i += 1) {
    if (!combined[i].bookmarked) {
      dropIndices.add(i);
      excess -= 1;
    }
  }

  for (let i = 0; i < combined.length - 1 && excess > 0; i += 1) {
    if (!dropIndices.has(i)) {
      dropIndices.add(i);
      excess -= 1;
    }
  }

  return combined.filter((_, index) => !dropIndices.has(index));
}

/**
 * Toggles or sets a checkpoint's `bookmarked` milestone flag without mutating
 * checkpoint ordering, version numbers, or history.
 */
export function toggleCheckpointBookmark(
  checkpoints: readonly ArtifactCheckpoint[],
  checkpointId: string,
  bookmarked?: boolean
): readonly ArtifactCheckpoint[] {
  if (!checkpointId) return checkpoints;
  let changed = false;

  const updated = checkpoints.map((checkpoint) => {
    if (checkpoint.id !== checkpointId) return checkpoint;
    const nextBookmarked =
      bookmarked === undefined ? !checkpoint.bookmarked : bookmarked;
    if (Boolean(checkpoint.bookmarked) === nextBookmarked) {
      return checkpoint;
    }
    changed = true;

    return {
      ...checkpoint,
      bookmarked: nextBookmarked,
    };
  });

  return changed ? updated : checkpoints;
}

/**
 * Looks up a checkpoint by ID without mutating checkpoint history.
 */
export function resolveRewindCheckpoint(
  checkpoints: readonly ArtifactCheckpoint[],
  checkpointId: string
): Readonly<{ checkpoint: ArtifactCheckpoint; index: number }> | null {
  if (!checkpointId) return null;

  for (let index = checkpoints.length - 1; index >= 0; index -= 1) {
    const checkpoint = checkpoints[index];
    if (checkpoint.id === checkpointId) {
      return { checkpoint, index };
    }
  }

  return null;
}
