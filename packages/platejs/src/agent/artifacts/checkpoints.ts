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

/** Adds a checkpoint. Over the limit, the oldest ones without a bookmark go first, and the new one always stays. */
export function appendArtifactCheckpoint(
  checkpoints: readonly ArtifactCheckpoint[],
  next: ArtifactCheckpoint,
  maxEntries: number = DEFAULT_MAX_CHECKPOINTS
): readonly ArtifactCheckpoint[] {
  const limit =
    Number.isFinite(maxEntries) && maxEntries >= 1
      ? Math.floor(maxEntries)
      : DEFAULT_MAX_CHECKPOINTS;
  const excess = Math.max(0, checkpoints.length + 1 - limit);
  const byValue = [
    ...checkpoints.filter(({ bookmarked }) => !bookmarked),
    ...checkpoints.filter(({ bookmarked }) => bookmarked),
  ];
  const dropped = new Set(byValue.slice(0, excess));
  return [...checkpoints.filter((item) => !dropped.has(item)), next];
}

/** Sets or toggles the bookmark of a checkpoint. Returns the same list when nothing changes. */
export function toggleCheckpointBookmark(
  checkpoints: readonly ArtifactCheckpoint[],
  checkpointId: string,
  bookmarked?: boolean
): readonly ArtifactCheckpoint[] {
  const isTarget = (item: ArtifactCheckpoint) =>
    item.id === checkpointId &&
    (bookmarked === undefined || Boolean(item.bookmarked) !== bookmarked);
  return checkpointId && checkpoints.some(isTarget)
    ? checkpoints.map((item) =>
        isTarget(item) ? { ...item, bookmarked: !item.bookmarked } : item
      )
    : checkpoints;
}

/** Finds the newest checkpoint with this id. */
export function resolveRewindCheckpoint(
  checkpoints: readonly ArtifactCheckpoint[],
  checkpointId: string
): Readonly<{ checkpoint: ArtifactCheckpoint; index: number }> | null {
  const index = checkpoints.findLastIndex(({ id }) => id === checkpointId);
  return index === -1 || !checkpointId
    ? null
    : { checkpoint: checkpoints[index], index };
}
