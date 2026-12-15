import {
  classifyDocumentReplayError,
  type DocumentReplayErrorKind,
  type DocumentReplayResult,
  type WorkspaceDocumentHistoryAction,
} from './document-mutations';

/** Grouping mode for version-history timeline entries. */
export type WorkspaceVersionGroupMode = '1d' | '1h' | 'all' | 'bookmarks';

/** Diff/preview presentation mode in a version-history viewer. */
export type WorkspaceVersionViewMode =
  | 'diff-current'
  | 'diff-previous'
  | 'snapshot';

/** Minimal version entry shape required for grouping and selection. */
export type GroupableWorkspaceVersionEntry = Readonly<{
  createdAt: Date | number;
  id: string;
  isBookmarked: boolean;
  name?: string | null;
  updatedAt?: Date | number;
}>;

/** Grouped bucket of version-history entries returned by `groupWorkspaceVersionEntries`. */
export type WorkspaceVersionGroup<T extends GroupableWorkspaceVersionEntry> =
  Readonly<{
    entries: readonly T[];
    id: string;
    isBookmarked: boolean;
    representative: T;
  }>;

const toTimestamp = (value: Date | number): number =>
  value instanceof Date ? value.getTime() : value;

const localBucketKey = (timestamp: number, includeHour: boolean): string => {
  const date = new Date(timestamp);
  const day = `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;

  return includeHour ? `${day}-${date.getHours()}` : day;
};

const singleGroup = <T extends GroupableWorkspaceVersionEntry>(
  version: T,
  isBookmarked = version.isBookmarked
): WorkspaceVersionGroup<T> => ({
  entries: [version],
  id: version.id,
  isBookmarked,
  representative: version,
});

/**
 * Groups version rows (newest first) into wall-clock buckets while keeping
 * bookmarked entries standalone so milestones are never hidden inside a bucket.
 */
export const groupWorkspaceVersionEntries = <
  T extends GroupableWorkspaceVersionEntry,
>(
  versions: readonly T[],
  mode: WorkspaceVersionGroupMode
): Array<WorkspaceVersionGroup<T>> => {
  if (mode === 'bookmarks') {
    return versions
      .filter((version) => version.isBookmarked)
      .map((version) => singleGroup(version, true));
  }
  if (mode === 'all') {
    return versions.map((version) => singleGroup(version));
  }

  const includeHour = mode === '1h';
  const groups: Array<WorkspaceVersionGroup<T>> = [];
  let activeKey: string | null = null;
  let activeEntries: T[] = [];

  const flushBucket = () => {
    const [representative] = activeEntries;
    if (!representative) return;

    groups.push({
      entries: activeEntries,
      id: representative.id,
      isBookmarked: false,
      representative,
    });
    activeEntries = [];
    activeKey = null;
  };

  for (const version of versions) {
    if (version.isBookmarked) {
      flushBucket();
      groups.push(singleGroup(version, true));
      continue;
    }

    const key = localBucketKey(
      toTimestamp(version.updatedAt ?? version.createdAt),
      includeHour
    );

    if (activeKey === key) {
      activeEntries.push(version);
    } else {
      flushBucket();
      activeKey = key;
      activeEntries = [version];
    }
  }

  flushBucket();

  return groups;
};

/** Derived selection, grouping, and view-mode state for a version-history list. */
export type WorkspaceVersionSelection<
  T extends GroupableWorkspaceVersionEntry,
> = Readonly<{
  activeIndex: number;
  activeVersion: T | undefined;
  drilledGroup: WorkspaceVersionGroup<T> | null;
  effectiveMode: WorkspaceVersionViewMode;
  groups: Array<WorkspaceVersionGroup<T>>;
  isCurrentVersion: boolean;
  previousVersion: T | undefined;
}>;

/**
 * Resolves grouped timeline buckets, active/previous versions, and effective
 * view mode (falling back from `'diff-previous'` to `'snapshot'` when no
 * predecessor exists).
 */
export const resolveWorkspaceVersionSelection = <
  T extends GroupableWorkspaceVersionEntry,
>(
  versions: readonly T[],
  {
    drilledGroupId,
    groupMode,
    selectedId,
    viewMode,
  }: Readonly<{
    drilledGroupId: string | null;
    groupMode: WorkspaceVersionGroupMode;
    selectedId: string | null;
    viewMode: WorkspaceVersionViewMode;
  }>
): WorkspaceVersionSelection<T> => {
  const groups = groupWorkspaceVersionEntries(versions, groupMode);
  const drilledGroup = drilledGroupId
    ? (groups.find((group) => group.id === drilledGroupId) ?? null)
    : null;

  let activeIndex = -1;

  if (versions.length > 0) {
    const matchedIndex = selectedId
      ? versions.findIndex((version) => version.id === selectedId)
      : -1;

    activeIndex = Math.max(matchedIndex, 0);
  }

  const activeVersion = activeIndex >= 0 ? versions[activeIndex] : undefined;
  const previousVersion =
    activeIndex >= 0 ? versions[activeIndex + 1] : undefined;
  const isCurrentVersion = activeIndex === 0 && Boolean(activeVersion);
  const effectiveMode: WorkspaceVersionViewMode =
    viewMode === 'diff-previous' && !previousVersion ? 'snapshot' : viewMode;

  return {
    activeIndex,
    activeVersion,
    drilledGroup,
    effectiveMode,
    groups,
    isCurrentVersion,
    previousVersion,
  };
};

/** Result contract returned by a workspace version-restore transport. */
export type WorkspaceVersionRestoreResult<THeader = unknown> =
  | Readonly<{ status: 'conflict' }>
  | Readonly<{ status: 'unchanged' }>
  | Readonly<{
      header?: THeader;
      previousVersionId?: string | null;
      restoredVersionId?: string | null;
      revision: number;
      status: 'restored';
    }>;

type WorkspaceVersionRestoreReplayInput<THeader> = Readonly<{
  baseRevision: number;
  expectedHeader?: THeader;
  versionId: string;
}>;

/** Options configuring `createWorkspaceVersionRestoreHistoryAction`. */
export type WorkspaceVersionRestoreHistoryActionOptions<THeader = unknown> =
  Readonly<{
    classifyError?: (error: unknown) => DocumentReplayErrorKind;
    documentId: string;
    isOnline?: () => boolean;
    label?: string;
    onConflict?: () => void;
    onError?: (error: unknown) => void;
    onInvalidate: () => Promise<void> | void;
    onOffline?: () => void;
    replayRestore: (
      input: WorkspaceVersionRestoreReplayInput<THeader>
    ) => Promise<WorkspaceVersionRestoreResult<THeader>>;
    result: Extract<
      WorkspaceVersionRestoreResult<THeader>,
      { status: 'restored' }
    >;
    targetVersionId: string;
  }>;

/**
 * Builds a reversible workspace history action for a completed version restore,
 * tracking optimistic revision and header expectations across undo/redo replays.
 */
export const createWorkspaceVersionRestoreHistoryAction = <THeader = unknown>({
  classifyError = classifyDocumentReplayError,
  documentId,
  isOnline,
  label,
  onConflict,
  onError,
  onInvalidate,
  onOffline,
  replayRestore,
  result,
  targetVersionId,
}: WorkspaceVersionRestoreHistoryActionOptions<THeader>): WorkspaceDocumentHistoryAction | null => {
  if (!result.previousVersionId) return null;

  const undoVersionId = result.previousVersionId;
  const redoVersionId = result.restoredVersionId ?? targetVersionId;
  let expectedRevision = result.revision;
  let expectedHeader = result.header;

  const replay = async (versionId: string): Promise<DocumentReplayResult> => {
    if (isOnline && !isOnline()) {
      onOffline?.();
      return 'blocked';
    }

    try {
      const replayed = await replayRestore({
        baseRevision: expectedRevision,
        expectedHeader,
        versionId,
      });

      if (replayed.status === 'conflict') {
        onConflict?.();
        return 'skipped';
      }
      if (replayed.status === 'unchanged') {
        return 'applied';
      }

      expectedRevision = replayed.revision;
      expectedHeader = replayed.header;
      await onInvalidate();

      return 'applied';
    } catch (error) {
      await onInvalidate();
      if (classifyError(error) === 'not_found') {
        return 'skipped';
      }
      onError?.(error);

      return 'blocked';
    }
  };

  return {
    ...(label ? { label } : {}),
    redo: () => replay(redoVersionId),
    scopeKey: documentId,
    undo: () => replay(undoVersionId),
  };
};

/** Options configuring `executeWorkspaceVersionRestore`. */
export type ExecuteWorkspaceVersionRestoreOptions<THeader = unknown> =
  Readonly<{
    classifyError?: (error: unknown) => DocumentReplayErrorKind;
    documentId: string;
    isOnline?: () => boolean;
    label?: string;
    onClearHistoryScope?: (documentId: string) => void;
    onConflict?: () => void;
    onInvalidate: (documentId: string) => Promise<void> | void;
    onRecordHistoryAction?: (action: WorkspaceDocumentHistoryAction) => void;
    onReplayConflict?: () => void;
    onReplayError?: (error: unknown) => void;
    onReplayOffline?: () => void;
    onRestored?: (
      result: Extract<
        WorkspaceVersionRestoreResult<THeader>,
        { status: 'restored' }
      >
    ) => void;
    onUnchanged?: () => void;
    replayRestore: (
      input: WorkspaceVersionRestoreReplayInput<THeader>
    ) => Promise<WorkspaceVersionRestoreResult<THeader>>;
    restore: (
      versionId: string
    ) => Promise<WorkspaceVersionRestoreResult<THeader>>;
    runSettled?: <TResult>(
      documentId: string,
      fn: () => Promise<TResult>
    ) => Promise<TResult>;
    targetVersionId: string;
  }>;

/** Executes a workspace version restore with settled saves and undo/redo replay. */
export const executeWorkspaceVersionRestore = async <THeader = unknown>({
  classifyError = classifyDocumentReplayError,
  documentId,
  isOnline,
  label,
  onClearHistoryScope,
  onConflict,
  onInvalidate,
  onRecordHistoryAction,
  onReplayConflict,
  onReplayError,
  onReplayOffline,
  onRestored,
  onUnchanged,
  replayRestore,
  restore,
  runSettled,
  targetVersionId,
}: ExecuteWorkspaceVersionRestoreOptions<THeader>): Promise<
  WorkspaceVersionRestoreResult<THeader>
> => {
  const executeSettled = <TResult>(fn: () => Promise<TResult>) =>
    runSettled ? runSettled(documentId, fn) : fn();
  const result = await executeSettled(() => restore(targetVersionId));
  if (result.status === 'conflict') {
    onConflict?.();
    return result;
  }
  if (result.status === 'unchanged') {
    onUnchanged?.();
    return result;
  }
  onClearHistoryScope?.(documentId);
  const historyAction = createWorkspaceVersionRestoreHistoryAction({
    classifyError,
    documentId,
    isOnline,
    label,
    onConflict: onReplayConflict,
    onError: onReplayError,
    onInvalidate: () => onInvalidate(documentId),
    onOffline: onReplayOffline,
    replayRestore: (input) => executeSettled(() => replayRestore(input)),
    result,
    targetVersionId,
  });
  if (historyAction) onRecordHistoryAction?.(historyAction);
  await onInvalidate(documentId);
  onRestored?.(result);
  return result;
};
