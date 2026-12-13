import { useEffect, useRef, useState } from 'react';

import type {
  DocumentReplayErrorKind,
  WorkspaceDocumentHistoryAction,
} from '../document-mutations';
import {
  createWorkspaceVersionRestoreHistoryAction,
  type GroupableWorkspaceVersionEntry,
  resolveWorkspaceVersionSelection,
  type WorkspaceVersionBookmarkTarget,
  type WorkspaceVersionGroupMode,
  type WorkspaceVersionRestoreResult,
  type WorkspaceVersionSelection,
  type WorkspaceVersionViewMode,
} from '../version-history';

/** Options configuring `useWorkspaceSettledRefresh`. */
export type UseWorkspaceSettledRefreshOptions = Readonly<{
  documentId: string;
  enabled: boolean;
  onRefresh: () => Promise<void> | void;
  refreshKey?: string;
  whileSettled?: <T>(documentId: string, run: () => Promise<T>) => Promise<T>;
}>;

/**
 * Triggers a settled refresh whenever `documentId`, `enabled`, or `refreshKey`
 * changes, skipping stale invalidations after unmount or dependency changes.
 */
export const useWorkspaceSettledRefresh = ({
  documentId,
  enabled,
  onRefresh,
  refreshKey,
  whileSettled,
}: UseWorkspaceSettledRefreshOptions): void => {
  const onRefreshRef = useRef(onRefresh);
  const whileSettledRef = useRef(whileSettled);

  useEffect(() => {
    onRefreshRef.current = onRefresh;
    whileSettledRef.current = whileSettled;
  }, [onRefresh, whileSettled]);

  useEffect(() => {
    if (!documentId || !enabled) return undefined;

    void refreshKey;
    let cancelled = false;

    const runRefresh = async () => {
      if (cancelled) return;
      await onRefreshRef.current();
    };

    const settle = whileSettledRef.current;

    void (settle ? settle(documentId, runRefresh) : runRefresh());

    return () => {
      cancelled = true;
    };
  }, [documentId, enabled, refreshKey]);
};

const defaultIsNarrowViewport = (breakpointPx: number) =>
  typeof window !== 'undefined' && window.innerWidth < breakpointPx;

/** Options configuring `useWorkspaceVersionSelection`. */
export type UseWorkspaceVersionSelectionOptions<
  TVersion extends GroupableWorkspaceVersionEntry,
> = Readonly<{
  initialGroupMode?: WorkspaceVersionGroupMode;
  initialVersionId?: string | null;
  initialViewMode?: WorkspaceVersionViewMode;
  narrowBreakpointPx?: number;
  versions: readonly TVersion[];
}>;

/** Headless timeline selection, grouping, drill-in, rail, and restore-confirm state. */
export type WorkspaceVersionSelectionState<
  TVersion extends GroupableWorkspaceVersionEntry,
> = WorkspaceVersionSelection<TVersion> &
  Readonly<{
    changeGroupMode: (mode: WorkspaceVersionGroupMode) => void;
    confirmRestoreOpen: boolean;
    drilledGroupId: string | null;
    groupMode: WorkspaceVersionGroupMode;
    handleVersionDeleted: (deletedId: string) => void;
    railOpen: boolean;
    selectedId: string | null;
    selectVersion: (id: string) => void;
    setConfirmRestoreOpen: (open: boolean) => void;
    setDrilledGroupId: (groupId: string | null) => void;
    setRailOpen: (open: boolean) => void;
    setSelectedId: (id: string | null) => void;
    setViewMode: (mode: WorkspaceVersionViewMode) => void;
    viewMode: WorkspaceVersionViewMode;
  }>;

/**
 * Headless React controller for version-history timeline grouping, drill-in,
 * active/previous version selection, view mode, responsive rail toggling, and
 * restore-confirmation state.
 */
export const useWorkspaceVersionSelection = <
  TVersion extends GroupableWorkspaceVersionEntry,
>({
  initialGroupMode = 'all',
  initialVersionId = null,
  initialViewMode = 'diff-previous',
  narrowBreakpointPx = 768,
  versions,
}: UseWorkspaceVersionSelectionOptions<TVersion>): WorkspaceVersionSelectionState<TVersion> => {
  const [selectedId, setSelectedId] = useState<string | null>(initialVersionId);
  const [groupMode, setGroupMode] =
    useState<WorkspaceVersionGroupMode>(initialGroupMode);
  const [drilledGroupId, setDrilledGroupId] = useState<string | null>(null);
  const [railOpen, setRailOpen] = useState(
    () => !defaultIsNarrowViewport(narrowBreakpointPx)
  );
  const [viewMode, setViewMode] =
    useState<WorkspaceVersionViewMode>(initialViewMode);
  const [confirmRestoreOpen, setConfirmRestoreOpen] = useState(false);

  const selection = resolveWorkspaceVersionSelection(versions, {
    drilledGroupId,
    groupMode,
    selectedId,
    viewMode,
  });

  const selectVersion = (id: string) => {
    setSelectedId(id);
    setConfirmRestoreOpen(false);
    if (defaultIsNarrowViewport(narrowBreakpointPx)) {
      setRailOpen(false);
    }
  };

  const changeGroupMode = (mode: WorkspaceVersionGroupMode) => {
    setGroupMode(mode);
    setDrilledGroupId(null);
  };

  const handleVersionDeleted = (deletedId: string) => {
    setConfirmRestoreOpen(false);
    setSelectedId((current) => (current === deletedId ? null : current));
  };

  return {
    ...selection,
    changeGroupMode,
    confirmRestoreOpen,
    drilledGroupId,
    groupMode,
    handleVersionDeleted,
    railOpen,
    selectedId,
    selectVersion,
    setConfirmRestoreOpen,
    setDrilledGroupId,
    setRailOpen,
    setSelectedId,
    setViewMode,
    viewMode,
  };
};

/** Derived dialog props for creating, editing, or removing a version bookmark. */
export type WorkspaceVersionBookmarkDialogProps = Readonly<{
  defaultName: string | null;
  isBookmarked: boolean;
  isPending: boolean;
  onCancel: () => void;
  onConfirm: (name: string | null) => void;
  onRemove?: () => void;
  timestamp: Date | number;
}>;

/** Input payload for updating an existing version bookmark. */
export type WorkspaceVersionBookmarkUpdateInput = Readonly<{
  id: string;
  isBookmarked: boolean;
  name?: string | null;
}>;

/** Options configuring `useWorkspaceVersionController`. */
export type UseWorkspaceVersionControllerOptions<THeader = unknown> = Readonly<{
  bookmarkCurrentVersion: (name: string | null) => Promise<unknown>;
  classifyReplayError?: (error: unknown) => DocumentReplayErrorKind;
  deleteVersion: (id: string) => Promise<unknown>;
  documentId: string;
  isOnline?: () => boolean;
  onBookmarked?: () => void;
  onBookmarkError?: (error: unknown) => void;
  onBookmarkUpdated?: (input: WorkspaceVersionBookmarkUpdateInput) => void;
  onBookmarkUpdateError?: (error: unknown) => void;
  onClearHistory?: (documentId: string) => void;
  onDeleted?: (deletedId: string) => void;
  onDeleteError?: (error: unknown) => void;
  onInvalidateAll: () => Promise<void> | void;
  onInvalidateVersions: () => Promise<void> | void;
  onRecordHistoryAction?: (action: WorkspaceDocumentHistoryAction) => void;
  onReplayConflict?: () => void;
  onReplayError?: (error: unknown) => void;
  onReplayOffline?: () => void;
  onRestoreConflict?: () => void;
  onRestored?: () => void;
  onRestoreError?: (error: unknown) => void;
  onRestoreUnchanged?: () => void;
  replayRestoreVersion?: (
    input: Readonly<{
      baseRevision: number;
      expectedHeader?: THeader;
      versionId: string;
    }>
  ) => Promise<WorkspaceVersionRestoreResult<THeader>>;
  restoreActionLabel?: string;
  restoreVersion: (
    id: string
  ) => Promise<WorkspaceVersionRestoreResult<THeader>>;
  updateVersionBookmark: (
    input: WorkspaceVersionBookmarkUpdateInput
  ) => Promise<unknown>;
}>;

/** Headless version mutation, bookmark dialog, and undo/redo controller state. */
export type WorkspaceVersionControllerState = Readonly<{
  bookmarkCurrent: (name: string | null) => Promise<boolean>;
  bookmarkDialogProps: WorkspaceVersionBookmarkDialogProps | null;
  bookmarkTarget: WorkspaceVersionBookmarkTarget | null;
  deleteVersion: (id: string) => Promise<boolean>;
  isBookmarkingCurrent: boolean;
  isDeleting: boolean;
  isRestoring: boolean;
  isUpdatingBookmark: boolean;
  restoreVersion: (id: string) => Promise<boolean>;
  setBookmarkTarget: (target: WorkspaceVersionBookmarkTarget | null) => void;
  updateBookmark: (
    input: WorkspaceVersionBookmarkUpdateInput
  ) => Promise<boolean>;
}>;

/**
 * Headless React controller for version restore (with reversible history
 * undo/redo), bookmarking current or existing versions, and deleting versions,
 * enforcing single-flight guards and unmount safety.
 */
export const useWorkspaceVersionController = <THeader = unknown>(
  options: UseWorkspaceVersionControllerOptions<THeader>
): WorkspaceVersionControllerState => {
  const [bookmarkTarget, setBookmarkTarget] =
    useState<WorkspaceVersionBookmarkTarget | null>(null);
  const [isRestoring, setIsRestoring] = useState(false);
  const [isBookmarkingCurrent, setIsBookmarkingCurrent] = useState(false);
  const [isUpdatingBookmark, setIsUpdatingBookmark] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);

  const mountedRef = useRef(true);
  const restoringRef = useRef(false);
  const bookmarkingRef = useRef(false);
  const updatingBookmarkRef = useRef(false);
  const deletingRef = useRef(false);
  const optionsRef = useRef(options);

  useEffect(() => {
    optionsRef.current = options;
  }, [options]);

  useEffect(() => {
    mountedRef.current = true;

    return () => {
      mountedRef.current = false;
    };
  }, []);

  const restoreVersion = async (targetVersionId: string): Promise<boolean> => {
    if (restoringRef.current) return false;
    restoringRef.current = true;
    setIsRestoring(true);

    try {
      const { current } = optionsRef;
      const result = await current.restoreVersion(targetVersionId);

      if (result.status === 'conflict') {
        current.onRestoreConflict?.();
        return false;
      }

      if (result.status === 'unchanged') {
        current.onRestoreUnchanged?.();
        return true;
      }

      current.onClearHistory?.(current.documentId);

      if (current.onRecordHistoryAction && result.previousVersionId) {
        const replayFn =
          current.replayRestoreVersion ??
          (({ versionId }) => optionsRef.current.restoreVersion(versionId));
        const action = createWorkspaceVersionRestoreHistoryAction<THeader>({
          classifyError: current.classifyReplayError,
          documentId: current.documentId,
          isOnline: current.isOnline,
          label: current.restoreActionLabel,
          onConflict: () => optionsRef.current.onReplayConflict?.(),
          onError: (error) => optionsRef.current.onReplayError?.(error),
          onInvalidate: () => optionsRef.current.onInvalidateAll(),
          onOffline: () => optionsRef.current.onReplayOffline?.(),
          replayRestore: replayFn,
          result,
          targetVersionId,
        });

        if (action) {
          current.onRecordHistoryAction(action);
        }
      }

      await current.onInvalidateAll();
      current.onRestored?.();

      return true;
    } catch (error) {
      optionsRef.current.onRestoreError?.(error);
      return false;
    } finally {
      restoringRef.current = false;
      if (mountedRef.current) setIsRestoring(false);
    }
  };

  const bookmarkCurrent = async (name: string | null): Promise<boolean> => {
    if (bookmarkingRef.current) return false;
    bookmarkingRef.current = true;
    setIsBookmarkingCurrent(true);

    try {
      await optionsRef.current.bookmarkCurrentVersion(name);
      await optionsRef.current.onInvalidateVersions();
      if (mountedRef.current) {
        setBookmarkTarget(null);
      }
      optionsRef.current.onBookmarked?.();
      return true;
    } catch (error) {
      optionsRef.current.onBookmarkError?.(error);
      return false;
    } finally {
      bookmarkingRef.current = false;
      if (mountedRef.current) setIsBookmarkingCurrent(false);
    }
  };

  const updateBookmark = async (
    input: WorkspaceVersionBookmarkUpdateInput
  ): Promise<boolean> => {
    if (updatingBookmarkRef.current) return false;
    updatingBookmarkRef.current = true;
    setIsUpdatingBookmark(true);

    try {
      await optionsRef.current.updateVersionBookmark(input);
      await optionsRef.current.onInvalidateVersions();
      if (mountedRef.current) {
        setBookmarkTarget(null);
      }
      optionsRef.current.onBookmarkUpdated?.(input);
      return true;
    } catch (error) {
      optionsRef.current.onBookmarkUpdateError?.(error);
      return false;
    } finally {
      updatingBookmarkRef.current = false;
      if (mountedRef.current) setIsUpdatingBookmark(false);
    }
  };

  const deleteVersion = async (deletedId: string): Promise<boolean> => {
    if (deletingRef.current) return false;
    deletingRef.current = true;
    setIsDeleting(true);

    try {
      await optionsRef.current.deleteVersion(deletedId);
      await optionsRef.current.onInvalidateVersions();
      if (mountedRef.current) {
        setBookmarkTarget((target) =>
          target?.kind === 'existing' && target.id === deletedId ? null : target
        );
      }
      optionsRef.current.onDeleted?.(deletedId);
      return true;
    } catch (error) {
      optionsRef.current.onDeleteError?.(error);
      return false;
    } finally {
      deletingRef.current = false;
      if (mountedRef.current) setIsDeleting(false);
    }
  };

  const bookmarkDialogProps: WorkspaceVersionBookmarkDialogProps | null =
    bookmarkTarget
      ? {
          defaultName:
            bookmarkTarget.kind === 'existing'
              ? bookmarkTarget.defaultName
              : null,
          isBookmarked:
            bookmarkTarget.kind === 'existing'
              ? bookmarkTarget.isBookmarked
              : false,
          isPending: isBookmarkingCurrent || isUpdatingBookmark,
          onCancel: () => setBookmarkTarget(null),
          onConfirm: (name) => {
            if (bookmarkTarget.kind === 'current') {
              void bookmarkCurrent(name);
            } else {
              void updateBookmark({
                id: bookmarkTarget.id,
                isBookmarked: true,
                name,
              });
            }
          },
          onRemove:
            bookmarkTarget.kind === 'existing' && bookmarkTarget.isBookmarked
              ? () => {
                  void updateBookmark({
                    id: bookmarkTarget.id,
                    isBookmarked: false,
                  });
                }
              : undefined,
          timestamp: bookmarkTarget.timestamp,
        }
      : null;

  return {
    bookmarkCurrent,
    bookmarkDialogProps,
    bookmarkTarget,
    deleteVersion,
    isBookmarkingCurrent,
    isDeleting,
    isRestoring,
    isUpdatingBookmark,
    restoreVersion,
    setBookmarkTarget,
    updateBookmark,
  };
};
