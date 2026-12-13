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

/** Optional document header metadata compared across document versions. */
export type WorkspaceDocumentHeaderInput = Readonly<{
  coverImage?: string | null;
  coverPosition?: number | null;
  icon?: string | null;
  title?: string | null;
}>;

/** Normalized document header metadata. */
export type WorkspaceDocumentHeader = Readonly<{
  coverImage: string | null;
  coverPosition: number;
  icon: string | null;
  title: string | null;
}>;

/** Structured comparison result for document header metadata across two versions. */
export type WorkspaceHeaderDiff = Readonly<{
  after: WorkspaceDocumentHeader;
  afterTitle: string;
  before: WorkspaceDocumentHeader | undefined;
  beforeTitle: string | undefined;
  coverChanged: boolean;
  coverImageChanged: boolean;
  coverPositionChanged: boolean;
  hasChanges: boolean;
  iconChanged: boolean;
  titleChanged: boolean;
}>;

const DEFAULT_COVER_POSITION = 50;

/** Normalizes nullable document header metadata fields to canonical values. */
export const normalizeWorkspaceDocumentHeader = (
  input?: WorkspaceDocumentHeaderInput | null
): WorkspaceDocumentHeader => {
  const trimmedCover =
    typeof input?.coverImage === 'string' ? input.coverImage.trim() : '';
  const coverImage = trimmedCover.length > 0 ? trimmedCover : null;
  const coverPosition =
    coverImage &&
    typeof input?.coverPosition === 'number' &&
    Number.isFinite(input.coverPosition)
      ? Math.round(Math.min(100, Math.max(0, input.coverPosition)))
      : DEFAULT_COVER_POSITION;
  const icon =
    typeof input?.icon === 'string' && input.icon.length > 0
      ? input.icon
      : null;
  const title = typeof input?.title === 'string' ? input.title : null;

  return { coverImage, coverPosition, icon, title };
};

/** Computes structured title, icon, cover image, and cover position diffs between two headers. */
export const computeWorkspaceHeaderDiff = (
  before: WorkspaceDocumentHeaderInput | null | undefined,
  after: WorkspaceDocumentHeaderInput | null | undefined,
  options?: Readonly<{ fallbackTitle?: string }>
): WorkspaceHeaderDiff => {
  const fallbackTitle = options?.fallbackTitle ?? '';
  const normalizedAfter = normalizeWorkspaceDocumentHeader(after);
  const normalizedBefore =
    before === undefined ? undefined : normalizeWorkspaceDocumentHeader(before);

  const afterTitle = normalizedAfter.title?.trim() || fallbackTitle;
  const beforeTitle =
    normalizedBefore === undefined
      ? undefined
      : normalizedBefore.title?.trim() || fallbackTitle;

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

/** Determines whether the current actor may delete a version entry. */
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

/** Pair of before/after targets for rendering header/title diffs in a given view mode. */
export type WorkspaceVersionCompareTargets<THeader> = Readonly<{
  after: THeader;
  before: THeader | undefined;
}>;

/** Resolves the before/after comparison pair for `'snapshot'`, `'diff-previous'`, or `'diff-current'`. */
export const resolveWorkspaceVersionCompareTargets = <THeader>({
  active,
  current,
  effectiveMode,
  previous,
}: Readonly<{
  active: THeader;
  current?: THeader;
  effectiveMode: WorkspaceVersionViewMode;
  previous?: THeader;
}>): WorkspaceVersionCompareTargets<THeader> => {
  if (effectiveMode === 'diff-current') {
    return {
      after: current ?? active,
      before: active,
    };
  }

  if (effectiveMode === 'diff-previous' && previous !== undefined) {
    return {
      after: active,
      before: previous,
    };
  }

  return {
    after: active,
    before: undefined,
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

/** Target state for creating or editing a version bookmark dialog. */
export type WorkspaceVersionBookmarkTarget =
  | Readonly<{
      kind: 'current';
      timestamp: number;
    }>
  | Readonly<{
      defaultName: string | null;
      id: string;
      isBookmarked: boolean;
      kind: 'existing';
      timestamp: Date | number;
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

const isSameLocalDay = (a: Date, b: Date): boolean =>
  a.getFullYear() === b.getFullYear() &&
  a.getMonth() === b.getMonth() &&
  a.getDate() === b.getDate();

const timeFormatters = new Map<string, Intl.DateTimeFormat>();
const dateFormatters = new Map<string, Intl.DateTimeFormat>();

const formatTime = (date: Date, locale: string): string => {
  let formatter = timeFormatters.get(locale);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(locale, {
      hour: 'numeric',
      minute: '2-digit',
    });
    timeFormatters.set(locale, formatter);
  }

  return formatter.format(date);
};

const formatDate = (date: Date, locale: string): string => {
  let formatter = dateFormatters.get(locale);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(locale, {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
    });
    dateFormatters.set(locale, formatter);
  }

  return formatter.format(date);
};

/** Formats a version timestamp relative to today/yesterday using `Intl.DateTimeFormat`. */
export const formatWorkspaceVersionTimestamp = (
  value: Date | number,
  options?: Readonly<{
    locale?: string;
    now?: Date | number;
    todayPrefix?: string;
    yesterdayPrefix?: string;
  }>
): string => {
  const date = value instanceof Date ? value : new Date(value);
  const nowDate =
    options?.now === undefined
      ? new Date()
      : options.now instanceof Date
        ? options.now
        : new Date(options.now);
  const locale = options?.locale ?? 'en-US';
  const timeText = formatTime(date, locale);

  if (isSameLocalDay(date, nowDate)) {
    const prefix = options?.todayPrefix ?? 'Today at';
    return `${prefix} ${timeText}`;
  }

  const yesterday = new Date(
    nowDate.getFullYear(),
    nowDate.getMonth(),
    nowDate.getDate() - 1
  );

  if (isSameLocalDay(date, yesterday)) {
    const prefix = options?.yesterdayPrefix ?? 'Yesterday at';
    return `${prefix} ${timeText}`;
  }

  const dateText = formatDate(date, locale);

  return `${dateText}, ${timeText}`;
};
