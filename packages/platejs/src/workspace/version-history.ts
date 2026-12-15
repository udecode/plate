import { type Descendant, ElementApi, TextApi } from '../core';
import {
  classifyDocumentReplayError,
  type DocumentReplayErrorKind,
  type DocumentReplayResult,
  type WorkspaceDocumentHistoryAction,
} from './document-mutations';

/** Default vertical focal position (0-100) for a workspace cover image. */
export const DEFAULT_WORKSPACE_COVER_POSITION = 50;

/** Normalized header metadata tracked across workspace document versions. */
export type WorkspaceVersionHeaderMetadata = Readonly<{
  coverImage: string | null;
  coverPosition: number;
  icon: string | null;
  title: string | null;
}>;

/** Partial header metadata accepted by normalization and diff helpers. */
export type WorkspaceVersionHeaderInput = Readonly<{
  coverImage?: string | null;
  coverPosition?: number | null;
  icon?: string | null;
  title?: string | null;
}>;

/** Structural diff result comparing two version header snapshots. */
export type WorkspaceVersionHeaderDiff = Readonly<{
  after: WorkspaceVersionHeaderMetadata;
  afterTitle: string;
  before: WorkspaceVersionHeaderMetadata | undefined;
  beforeTitle: string | undefined;
  coverChanged: boolean;
  coverImageChanged: boolean;
  coverPositionChanged: boolean;
  hasChanges: boolean;
  iconChanged: boolean;
  titleChanged: boolean;
}>;

/** Neutral classification of a version entry's visible change summary. */
export type WorkspaceVersionChangeSummaryKind =
  | 'body'
  | 'cover'
  | 'empty'
  | 'icon'
  | 'initial'
  | 'multiple'
  | 'rename';

/** Structured summary counts and kind for a timeline version entry. */
export type WorkspaceVersionChangeSummary = Readonly<{
  changeCount: number;
  headerChangeCount: number;
  kind: WorkspaceVersionChangeSummaryKind;
}>;

/** Calendar-day bucket for formatting a version timestamp relative to `now`. */
export type WorkspaceVersionTimestampBucket = Readonly<{
  date: Date;
  kind: 'date' | 'today' | 'yesterday';
}>;

/** Bookmark dialog target for either the live page or an existing snapshot. */
export type WorkspaceVersionBookmarkTarget =
  | Readonly<{
      defaultName: string | null;
      id: string;
      isBookmarked: boolean;
      kind: 'existing';
      timestamp: Date | number;
    }>
  | Readonly<{
      kind: 'current';
      timestamp: number;
    }>;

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
      input: Readonly<{
        baseRevision: number;
        expectedHeader?: THeader;
        versionId: string;
      }>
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

const normalizeCoverImage = (
  value: string | null | undefined
): string | null => {
  const trimmed = typeof value === 'string' ? value.trim() : '';

  return trimmed.length > 0 ? trimmed : null;
};

const normalizeCoverPosition = (value: number | null | undefined): number =>
  typeof value === 'number' && Number.isFinite(value)
    ? Math.round(Math.min(100, Math.max(0, value)))
    : DEFAULT_WORKSPACE_COVER_POSITION;

const normalizeIcon = (value: string | null | undefined): string | null =>
  typeof value === 'string' && value.length > 0 ? value : null;

const normalizeTitle = (value: string | null | undefined): string | null =>
  typeof value === 'string' ? value : null;

/** Normalizes partial workspace version header metadata into canonical fields. */
export const normalizeWorkspaceVersionHeader = (
  input?: WorkspaceVersionHeaderInput | null
): WorkspaceVersionHeaderMetadata => {
  const coverImage = normalizeCoverImage(input?.coverImage);

  return {
    coverImage,
    coverPosition: coverImage
      ? normalizeCoverPosition(input?.coverPosition)
      : DEFAULT_WORKSPACE_COVER_POSITION,
    icon: normalizeIcon(input?.icon),
    title: normalizeTitle(input?.title),
  };
};

/** Returns true when normalized header metadata contains a non-empty title, icon, or cover. */
export const hasWorkspaceVersionHeaderContent = (
  header: WorkspaceVersionHeaderMetadata
): boolean => Boolean(header.title?.trim() || header.icon || header.coverImage);

/** Computes a structural diff between two version header metadata snapshots. */
export const diffWorkspaceVersionHeader = (
  before: WorkspaceVersionHeaderInput | null | undefined,
  after: WorkspaceVersionHeaderInput | null | undefined,
  options?: Readonly<{ untitledLabel?: string }>
): WorkspaceVersionHeaderDiff => {
  const untitledLabel = options?.untitledLabel ?? 'Untitled';
  const normalizedAfter = normalizeWorkspaceVersionHeader(after);
  const normalizedBefore =
    before == null ? undefined : normalizeWorkspaceVersionHeader(before);
  const afterTitle = normalizedAfter.title?.trim() || untitledLabel;
  const beforeTitle =
    normalizedBefore === undefined
      ? undefined
      : normalizedBefore.title?.trim() || untitledLabel;
  const titleChanged = beforeTitle !== undefined && beforeTitle !== afterTitle;
  const iconChanged =
    normalizedBefore !== undefined &&
    normalizedBefore.icon !== normalizedAfter.icon;
  const coverImageChanged =
    normalizedBefore !== undefined &&
    normalizedBefore.coverImage !== normalizedAfter.coverImage;
  const coverPositionChanged =
    normalizedBefore !== undefined &&
    !coverImageChanged &&
    Boolean(normalizedAfter.coverImage) &&
    normalizedBefore.coverPosition !== normalizedAfter.coverPosition;
  const coverChanged = coverImageChanged || coverPositionChanged;

  return {
    after: normalizedAfter,
    afterTitle,
    before: normalizedBefore,
    beforeTitle,
    coverChanged,
    coverImageChanged,
    coverPositionChanged,
    hasChanges: titleChanged || iconChanged || coverChanged,
    iconChanged,
    titleChanged,
  };
};

const extractDescendantText = (node: Descendant): string => {
  if (TextApi.isText(node)) return node.text;
  if (!ElementApi.isElement(node)) return '';

  return node.children.map(extractDescendantText).join('');
};

/**
 * Returns true when a version body has substantive content beyond a single
 * empty paragraph block.
 */
export const hasWorkspaceVersionBodyContent = (
  nodes: readonly Descendant[]
): boolean => {
  if (nodes.length === 0) return false;
  if (nodes.length > 1) return true;

  const [first] = nodes;
  if (!first || !ElementApi.isElement(first)) return false;

  const { type } = first as Readonly<Record<string, unknown>>;
  if (typeof type === 'string' && type !== 'p' && type !== 'paragraph') {
    return true;
  }

  return extractDescendantText(first).trim().length > 0;
};

/**
 * Classifies a version entry's change summary without coupling core packages
 * to locale-specific display strings.
 */
export const summarizeWorkspaceVersionChange = ({
  coverChanged,
  hasCurrentBody,
  iconChanged,
  isInitial,
  titleChanged,
}: Readonly<{
  coverChanged: boolean;
  hasCurrentBody: boolean;
  iconChanged: boolean;
  isInitial: boolean;
  titleChanged: boolean;
}>): WorkspaceVersionChangeSummary => {
  if (isInitial) {
    return { changeCount: 0, headerChangeCount: 0, kind: 'initial' };
  }

  const headerChangeCount =
    Number(titleChanged) + Number(iconChanged) + Number(coverChanged);
  const changeCount = headerChangeCount + (hasCurrentBody ? 1 : 0);

  if (changeCount === 0) {
    return { changeCount: 0, headerChangeCount: 0, kind: 'empty' };
  }
  if (headerChangeCount === 1 && !hasCurrentBody) {
    if (titleChanged) {
      return { changeCount, headerChangeCount, kind: 'rename' };
    }
    if (iconChanged) {
      return { changeCount, headerChangeCount, kind: 'icon' };
    }

    return { changeCount, headerChangeCount, kind: 'cover' };
  }
  if (headerChangeCount === 0 && hasCurrentBody) {
    return { changeCount, headerChangeCount, kind: 'body' };
  }

  return { changeCount, headerChangeCount, kind: 'multiple' };
};

/** Returns true when a user can delete a version entry on an unlocked document. */
export const canDeleteWorkspaceVersionEntry = ({
  currentUserId,
  entryUserId,
  isLocked = false,
  isOwner,
}: Readonly<{
  currentUserId?: string;
  entryUserId?: string;
  isLocked?: boolean;
  isOwner: boolean;
}>): boolean =>
  !isLocked &&
  (isOwner || Boolean(currentUserId && currentUserId === entryUserId));

/** Classifies a timestamp against local calendar today/yesterday boundaries. */
export const classifyWorkspaceVersionTimestamp = (
  value: Date | number,
  now: Date | number = Date.now()
): WorkspaceVersionTimestampBucket => {
  const date = value instanceof Date ? value : new Date(value);
  const nowDate = now instanceof Date ? now : new Date(now);
  const isSameDay = (a: Date, b: Date) =>
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate();

  if (isSameDay(date, nowDate)) {
    return { date, kind: 'today' };
  }

  const yesterday = new Date(
    nowDate.getFullYear(),
    nowDate.getMonth(),
    nowDate.getDate() - 1
  );
  if (isSameDay(date, yesterday)) {
    return { date, kind: 'yesterday' };
  }

  return { date, kind: 'date' };
};

/** Projected timeline rail row derived from `WorkspaceVersionSelection`. */
export type WorkspaceVersionTimelineRow<
  T extends GroupableWorkspaceVersionEntry,
> = Readonly<{
  active: boolean;
  entry: T;
  extraCount?: number;
  groupId: string;
  isGrouped: boolean;
}>;

/** Projected timeline rail state for top-level or drilled-in bucket views. */
export type WorkspaceVersionTimelineProjection<
  T extends GroupableWorkspaceVersionEntry,
> = Readonly<{
  isDrilled: boolean;
  rows: ReadonlyArray<WorkspaceVersionTimelineRow<T>>;
}>;

/** Projects a `WorkspaceVersionSelection` into flat display rows for a timeline rail. */
export const projectWorkspaceVersionTimeline = <
  T extends GroupableWorkspaceVersionEntry,
>(
  selection: WorkspaceVersionSelection<T>
): WorkspaceVersionTimelineProjection<T> => {
  const activeId = selection.activeVersion?.id;

  if (selection.drilledGroup) {
    return {
      isDrilled: true,
      rows: selection.drilledGroup.entries.map((entry) => ({
        active: activeId === entry.id,
        entry,
        groupId: entry.id,
        isGrouped: false,
      })),
    };
  }

  return {
    isDrilled: false,
    rows: selection.groups.map((group) => {
      const isGrouped = group.entries.length > 1;

      return {
        active:
          activeId !== undefined &&
          group.entries.some((entry) => entry.id === activeId),
        entry: group.representative,
        ...(isGrouped ? { extraCount: group.entries.length } : {}),
        groupId: group.id,
        isGrouped,
      };
    }),
  };
};

/** Keyboard navigation action resolved on a version-history timeline listbox. */
export type WorkspaceVersionTimelineKeyAction =
  | Readonly<{ id: string; type: 'select' }>
  | Readonly<{ type: 'back' }>;

/** Resolves `ArrowUp`/`ArrowDown`/`Home`/`End` and drilled-group `Escape`/`ArrowLeft` keys. */
export const resolveWorkspaceVersionTimelineKeyAction = <
  T extends GroupableWorkspaceVersionEntry,
>(
  rows: ReadonlyArray<WorkspaceVersionTimelineRow<T>>,
  activeId: string | undefined,
  key: string,
  options?: Readonly<{ isDrilled?: boolean }>
): WorkspaceVersionTimelineKeyAction | null => {
  if (options?.isDrilled && (key === 'Escape' || key === 'ArrowLeft')) {
    return { type: 'back' };
  }
  if (rows.length === 0) return null;

  const currentIndex = rows.findIndex(
    (row) => row.active || row.entry.id === activeId
  );

  switch (key) {
    case 'ArrowDown': {
      const nextIndex =
        currentIndex === -1 ? 0 : Math.min(rows.length - 1, currentIndex + 1);
      const target = rows[nextIndex];
      return target ? { id: target.entry.id, type: 'select' } : null;
    }
    case 'ArrowUp': {
      const nextIndex =
        currentIndex === -1 ? rows.length - 1 : Math.max(0, currentIndex - 1);
      const target = rows[nextIndex];
      return target ? { id: target.entry.id, type: 'select' } : null;
    }
    case 'Home': {
      const target = rows[0];
      return target ? { id: target.entry.id, type: 'select' } : null;
    }
    case 'End': {
      const target = rows.at(-1);
      return target ? { id: target.entry.id, type: 'select' } : null;
    }
    default: {
      return null;
    }
  }
};

/** Resolved header and version comparison targets for a version-history viewer. */
export type WorkspaceVersionDiffTargets<
  TVersion extends GroupableWorkspaceVersionEntry & WorkspaceVersionHeaderInput,
  TCurrent extends WorkspaceVersionHeaderInput = WorkspaceVersionHeaderInput,
> =
  | Readonly<{ mode: 'empty' }>
  | Readonly<{
      afterHeader: TVersion;
      afterVersion: TVersion;
      beforeHeader: TVersion;
      beforeVersion: TVersion;
      headerDiff: WorkspaceVersionHeaderDiff;
      mode: 'diff-previous';
    }>
  | Readonly<{
      afterHeader: TCurrent | TVersion;
      afterVersion: TVersion;
      beforeHeader: TVersion;
      beforeVersion: TVersion;
      headerDiff: WorkspaceVersionHeaderDiff;
      mode: 'diff-current';
    }>
  | Readonly<{
      afterHeader: TVersion;
      afterVersion: TVersion;
      beforeHeader: undefined;
      beforeVersion: undefined;
      headerDiff: WorkspaceVersionHeaderDiff;
      mode: 'snapshot';
    }>;

/**
 * Resolves exact `before`/`after` header and version targets for snapshot,
 * previous-version diff, and live-current diff presentation modes.
 */
export const resolveWorkspaceVersionDiffTargets = <
  TVersion extends GroupableWorkspaceVersionEntry & WorkspaceVersionHeaderInput,
  TCurrent extends WorkspaceVersionHeaderInput = WorkspaceVersionHeaderInput,
>(
  selection: WorkspaceVersionSelection<TVersion>,
  current?: TCurrent | null,
  options?: Readonly<{ untitledLabel?: string }>
): WorkspaceVersionDiffTargets<TVersion, TCurrent> => {
  const { activeVersion, effectiveMode, previousVersion } = selection;

  if (!activeVersion) {
    return { mode: 'empty' };
  }

  if (effectiveMode === 'snapshot') {
    return {
      afterHeader: activeVersion,
      afterVersion: activeVersion,
      beforeHeader: undefined,
      beforeVersion: undefined,
      headerDiff: diffWorkspaceVersionHeader(undefined, activeVersion, options),
      mode: 'snapshot',
    };
  }

  if (effectiveMode === 'diff-previous' && previousVersion) {
    return {
      afterHeader: activeVersion,
      afterVersion: activeVersion,
      beforeHeader: previousVersion,
      beforeVersion: previousVersion,
      headerDiff: diffWorkspaceVersionHeader(
        previousVersion,
        activeVersion,
        options
      ),
      mode: 'diff-previous',
    };
  }

  const afterHeader = current ?? activeVersion;

  return {
    afterHeader,
    afterVersion: activeVersion,
    beforeHeader: activeVersion,
    beforeVersion: activeVersion,
    headerDiff: diffWorkspaceVersionHeader(activeVersion, afterHeader, options),
    mode: 'diff-current',
  };
};

/** Reason why restoring the active version is disabled, or `'none'` when enabled. */
export type WorkspaceVersionRestoreDisabledReason =
  | 'current-version'
  | 'no-version'
  | 'none'
  | 'pending'
  | 'read-only';

/** Derived restore-action availability for a version-history viewer. */
export type WorkspaceVersionRestoreState = Readonly<{
  canRestore: boolean;
  disabledReason: WorkspaceVersionRestoreDisabledReason;
}>;

/** Computes whether restoring the currently selected version is allowed. */
export const resolveWorkspaceVersionRestoreState = ({
  canWrite,
  hasActiveVersion,
  isCurrentVersion,
  isPending,
}: Readonly<{
  canWrite: boolean;
  hasActiveVersion: boolean;
  isCurrentVersion: boolean;
  isPending: boolean;
}>): WorkspaceVersionRestoreState => {
  if (!hasActiveVersion) {
    return { canRestore: false, disabledReason: 'no-version' };
  }
  if (isCurrentVersion) {
    return { canRestore: false, disabledReason: 'current-version' };
  }
  if (!canWrite) {
    return { canRestore: false, disabledReason: 'read-only' };
  }
  if (isPending) {
    return { canRestore: false, disabledReason: 'pending' };
  }

  return { canRestore: true, disabledReason: 'none' };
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
      input: Readonly<{
        baseRevision: number;
        expectedHeader?: THeader;
        versionId: string;
      }>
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

/**
 * Executes a workspace version restore end-to-end: awaits settled saves,
 * handles conflict/unchanged outcomes, clears scoped undo history, records a
 * reversible restore history action, and invalidates caches.
 */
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

  if (historyAction) {
    onRecordHistoryAction?.(historyAction);
  }

  await onInvalidate(documentId);
  onRestored?.(result);

  return result;
};
