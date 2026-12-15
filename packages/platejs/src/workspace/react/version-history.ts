import {
  type RefObject,
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useState,
  useSyncExternalStore,
} from 'react';

import type {
  DocumentReplayErrorKind,
  WorkspaceDocumentHistoryAction,
} from '../document-mutations';
import {
  executeWorkspaceVersionRestore,
  type GroupableWorkspaceVersionEntry,
  projectWorkspaceVersionTimeline,
  resolveWorkspaceVersionDiffTargets,
  resolveWorkspaceVersionRestoreState,
  resolveWorkspaceVersionSelection,
  type WorkspaceVersionBookmarkTarget,
  type WorkspaceVersionDiffTargets,
  type WorkspaceVersionGroupMode,
  type WorkspaceVersionHeaderInput,
  type WorkspaceVersionRestoreResult,
  type WorkspaceVersionRestoreState,
  type WorkspaceVersionSelection,
  type WorkspaceVersionTimelineProjection,
  type WorkspaceVersionViewMode,
} from '../version-history';

const DEFAULT_DESKTOP_BREAKPOINT_PX = 768;

const createDesktopMediaSubscriber =
  (minWidthPx: number) => (onChange: () => void) => {
    if (
      typeof window === 'undefined' ||
      typeof window.matchMedia !== 'function'
    ) {
      return () => {};
    }

    const mql = window.matchMedia(`(min-width: ${minWidthPx}px)`);
    mql.addEventListener('change', onChange);

    return () => mql.removeEventListener('change', onChange);
  };

/** Options configuring `useWorkspaceVersionHistory`. */
export type UseWorkspaceVersionHistoryOptions<
  TVersion extends GroupableWorkspaceVersionEntry & WorkspaceVersionHeaderInput,
  TCurrent extends WorkspaceVersionHeaderInput = WorkspaceVersionHeaderInput,
> = Readonly<{
  canWrite: boolean;
  current?: TCurrent | null;
  defaultGroupMode?: WorkspaceVersionGroupMode;
  defaultViewMode?: WorkspaceVersionViewMode;
  desktopBreakpointPx?: number;
  initialVersionId?: string | null;
  isRestorePending?: boolean;
  untitledLabel?: string;
  versions: readonly TVersion[];
}>;

/** Headless version-history viewer state and actions returned by `useWorkspaceVersionHistory`. */
export type UseWorkspaceVersionHistoryResult<
  TVersion extends GroupableWorkspaceVersionEntry & WorkspaceVersionHeaderInput,
  TCurrent extends WorkspaceVersionHeaderInput = WorkspaceVersionHeaderInput,
> = Readonly<{
  backToAll: () => void;
  changeGroupMode: (mode: WorkspaceVersionGroupMode) => void;
  confirmRestoreOpen: boolean;
  diffTargets: WorkspaceVersionDiffTargets<TVersion, TCurrent>;
  drilledGroupId: string | null;
  groupMode: WorkspaceVersionGroupMode;
  handleDeleted: (deletedId: string) => void;
  handleRestored: () => void;
  isDesktopViewport: boolean;
  openGroup: (groupId: string) => void;
  railOpen: boolean;
  restoreState: WorkspaceVersionRestoreState;
  selectedId: string | null;
  selection: WorkspaceVersionSelection<TVersion>;
  selectVersion: (id: string) => void;
  setConfirmRestoreOpen: (open: boolean) => void;
  setRailOpen: (open: boolean) => void;
  setViewMode: (mode: WorkspaceVersionViewMode) => void;
  timeline: WorkspaceVersionTimelineProjection<TVersion>;
  viewMode: WorkspaceVersionViewMode;
}>;

/**
 * Headless React controller for a workspace version-history viewer: manages
 * version selection, grouping/drill-in, diff/snapshot view mode, responsive
 * timeline rail state, restore confirmation, and resolved header/body diff targets.
 */
export const useWorkspaceVersionHistory = <
  TVersion extends GroupableWorkspaceVersionEntry & WorkspaceVersionHeaderInput,
  TCurrent extends WorkspaceVersionHeaderInput = WorkspaceVersionHeaderInput,
>({
  canWrite,
  current,
  defaultGroupMode = 'all',
  defaultViewMode = 'diff-previous',
  desktopBreakpointPx = DEFAULT_DESKTOP_BREAKPOINT_PX,
  initialVersionId = null,
  isRestorePending = false,
  untitledLabel,
  versions,
}: UseWorkspaceVersionHistoryOptions<
  TVersion,
  TCurrent
>): UseWorkspaceVersionHistoryResult<TVersion, TCurrent> => {
  const [selectionState, setSelectionState] = useState<{
    confirmRestoreOpen: boolean;
    initialId: string | null;
    selectedId: string | null;
  }>({
    confirmRestoreOpen: false,
    initialId: initialVersionId,
    selectedId: initialVersionId,
  });

  const selectedId =
    selectionState.initialId === initialVersionId
      ? selectionState.selectedId
      : initialVersionId;
  const confirmRestoreOpen =
    selectionState.initialId === initialVersionId
      ? selectionState.confirmRestoreOpen
      : false;

  const setSelectedId = useCallback(
    (next: string | null | ((prev: string | null) => string | null)) => {
      setSelectionState((prev) => {
        const currentSelected =
          prev.initialId === initialVersionId
            ? prev.selectedId
            : initialVersionId;
        const currentConfirm =
          prev.initialId === initialVersionId ? prev.confirmRestoreOpen : false;

        return {
          confirmRestoreOpen: currentConfirm,
          initialId: initialVersionId,
          selectedId: typeof next === 'function' ? next(currentSelected) : next,
        };
      });
    },
    [initialVersionId]
  );

  const setConfirmRestoreOpen = useCallback(
    (open: boolean) => {
      setSelectionState((prev) => ({
        confirmRestoreOpen: open,
        initialId: initialVersionId,
        selectedId:
          prev.initialId === initialVersionId
            ? prev.selectedId
            : initialVersionId,
      }));
    },
    [initialVersionId]
  );

  const [groupMode, setGroupMode] =
    useState<WorkspaceVersionGroupMode>(defaultGroupMode);
  const [drilledGroupId, setDrilledGroupId] = useState<string | null>(null);
  const [viewMode, setViewMode] =
    useState<WorkspaceVersionViewMode>(defaultViewMode);

  const subscribeDesktop = useMemo(
    () => createDesktopMediaSubscriber(desktopBreakpointPx),
    [desktopBreakpointPx]
  );
  const getDesktopSnapshot = useCallback(
    () =>
      typeof window === 'undefined' || window.innerWidth >= desktopBreakpointPx,
    [desktopBreakpointPx]
  );
  const isDesktopViewport = useSyncExternalStore(
    subscribeDesktop,
    getDesktopSnapshot,
    () => true
  );

  const [railOverride, setRailOverride] = useState<boolean | null>(null);
  const railOpen = railOverride ?? isDesktopViewport;
  const setRailOpen = useCallback((open: boolean) => setRailOverride(open), []);

  const selection = useMemo(
    () =>
      resolveWorkspaceVersionSelection(versions, {
        drilledGroupId,
        groupMode,
        selectedId,
        viewMode,
      }),
    [drilledGroupId, groupMode, selectedId, versions, viewMode]
  );

  const timeline = useMemo(
    () => projectWorkspaceVersionTimeline(selection),
    [selection]
  );

  const diffTargets = useMemo(
    () =>
      resolveWorkspaceVersionDiffTargets(selection, current, {
        untitledLabel,
      }),
    [current, selection, untitledLabel]
  );

  const restoreState = useMemo(
    () =>
      resolveWorkspaceVersionRestoreState({
        canWrite,
        hasActiveVersion: Boolean(selection.activeVersion),
        isCurrentVersion: selection.isCurrentVersion,
        isPending: isRestorePending,
      }),
    [
      canWrite,
      isRestorePending,
      selection.activeVersion,
      selection.isCurrentVersion,
    ]
  );

  const selectVersion = useCallback(
    (id: string) => {
      setSelectionState({
        confirmRestoreOpen: false,
        initialId: initialVersionId,
        selectedId: id,
      });
      if (
        typeof window !== 'undefined' &&
        window.innerWidth < desktopBreakpointPx
      ) {
        setRailOverride(false);
      }
    },
    [desktopBreakpointPx, initialVersionId]
  );

  const openGroup = useCallback((groupId: string) => {
    setDrilledGroupId(groupId);
  }, []);

  const backToAll = useCallback(() => {
    setDrilledGroupId(null);
  }, []);

  const changeGroupMode = useCallback((mode: WorkspaceVersionGroupMode) => {
    setGroupMode(mode);
    setDrilledGroupId(null);
  }, []);

  const handleDeleted = useCallback(
    (deletedId: string) => {
      setConfirmRestoreOpen(false);
      setSelectedId((id) => (id === deletedId ? null : id));
    },
    [setConfirmRestoreOpen, setSelectedId]
  );

  const handleRestored = useCallback(() => {
    setConfirmRestoreOpen(false);
  }, [setConfirmRestoreOpen]);

  return {
    backToAll,
    changeGroupMode,
    confirmRestoreOpen,
    diffTargets,
    drilledGroupId,
    groupMode,
    handleDeleted,
    handleRestored,
    isDesktopViewport,
    openGroup,
    railOpen,
    restoreState,
    selectedId,
    selection,
    selectVersion,
    setConfirmRestoreOpen,
    setRailOpen,
    setViewMode,
    timeline,
    viewMode,
  };
};

/** Options configuring `useWorkspaceSettledVersionsRefresh`. */
export type UseWorkspaceSettledVersionsRefreshOptions = Readonly<{
  documentId: string;
  enabled: boolean;
  onRefresh: (documentId: string) => Promise<void> | void;
  refreshKey?: string;
  runSettled?: <TResult>(
    documentId: string,
    fn: () => Promise<TResult>
  ) => Promise<TResult>;
}>;

/**
 * Triggers a version-list refresh once pending editor saves settle for
 * `documentId`, ignoring stale completions after unmount or doc change.
 */
export const useWorkspaceSettledVersionsRefresh = ({
  documentId,
  enabled,
  onRefresh,
  refreshKey,
  runSettled,
}: UseWorkspaceSettledVersionsRefreshOptions): void => {
  const handleRefresh = useEffectEvent(onRefresh);
  const handleRunSettled = useEffectEvent(
    <TResult>(targetDocId: string, fn: () => Promise<TResult>) =>
      runSettled ? runSettled(targetDocId, fn) : fn()
  );

  useEffect(() => {
    if (!documentId || !enabled) return undefined;

    void refreshKey;
    let cancelled = false;

    void handleRunSettled(documentId, async () => {
      if (cancelled) return;
      await handleRefresh(documentId);
    }).catch(() => {});

    return () => {
      cancelled = true;
    };
  }, [documentId, enabled, refreshKey]);
};

/** Derived dialog props for bookmarking the current page or an existing snapshot. */
export type WorkspaceVersionBookmarkDialogProps = Readonly<{
  defaultName: string | null;
  isBookmarked: boolean;
  isPending: boolean;
  onCancel: () => void;
  onConfirm: (name: string | null) => void;
  onRemove?: () => void;
  timestamp: Date | number;
}>;

/** Options configuring `useWorkspaceVersionMutations`. */
export type UseWorkspaceVersionMutationsOptions<THeader = unknown> = Readonly<{
  bookmarkCurrent?: (documentId: string, name: string | null) => Promise<void>;
  classifyError?: (error: unknown) => DocumentReplayErrorKind;
  deleteVersion: (id: string, documentId: string) => Promise<void>;
  documentId: string;
  isOnline?: () => boolean;
  onBookmarkCurrentError?: (error: unknown) => void;
  onBookmarkCurrentSuccess?: () => void;
  onClearHistoryScope?: (documentId: string) => void;
  onDeleteError?: (error: unknown) => void;
  onDeleteSuccess?: (deletedId: string) => void;
  onInvalidateAll: (documentId: string) => Promise<void> | void;
  onInvalidateVersions: (documentId: string) => Promise<void> | void;
  onRecordHistoryAction?: (action: WorkspaceDocumentHistoryAction) => void;
  onReplayConflict?: () => void;
  onReplayError?: (error: unknown) => void;
  onReplayOffline?: () => void;
  onRestoreConflict?: () => void;
  onRestoreError?: (error: unknown) => void;
  onRestored?: () => void;
  onRestoreUnchanged?: () => void;
  onUpdateBookmarkError?: (error: unknown) => void;
  onUpdateBookmarkSuccess?: (input: {
    id: string;
    isBookmarked: boolean;
    name?: string | null;
  }) => void;
  replayRestore: (
    input: Readonly<{
      baseRevision: number;
      expectedHeader?: THeader;
      versionId: string;
    }>,
    documentId: string
  ) => Promise<WorkspaceVersionRestoreResult<THeader>>;
  restoreLabel?: string;
  restoreVersion: (
    id: string,
    documentId: string
  ) => Promise<WorkspaceVersionRestoreResult<THeader>>;
  runSettled?: <TResult>(
    documentId: string,
    fn: () => Promise<TResult>
  ) => Promise<TResult>;
  updateBookmark?: (
    input: Readonly<{
      id: string;
      isBookmarked: boolean;
      name?: string | null;
    }>,
    documentId: string
  ) => Promise<void>;
}>;

/** Transport-agnostic mutation controller returned by `useWorkspaceVersionMutations`. */
export type UseWorkspaceVersionMutationsResult<THeader = unknown> = Readonly<{
  bookmarkCurrent: (name: string | null) => Promise<void>;
  bookmarkDialogProps: WorkspaceVersionBookmarkDialogProps | null;
  bookmarkTarget: WorkspaceVersionBookmarkTarget | null;
  deleteVersion: (id: string) => Promise<void>;
  isBookmarkingCurrent: boolean;
  isDeleting: boolean;
  isRestoring: boolean;
  isUpdatingBookmark: boolean;
  restoreVersion: (
    id: string
  ) => Promise<WorkspaceVersionRestoreResult<THeader> | undefined>;
  setBookmarkTarget: (
    next:
      | WorkspaceVersionBookmarkTarget
      | null
      | ((
          prev: WorkspaceVersionBookmarkTarget | null
        ) => WorkspaceVersionBookmarkTarget | null)
  ) => void;
  updateBookmark: (
    input: Readonly<{
      id: string;
      isBookmarked: boolean;
      name?: string | null;
    }>
  ) => Promise<void>;
}>;

/**
 * Transport-agnostic React controller for version-history mutations:
 * coordinates restore replay, bookmark dialog state scoped to `documentId`,
 * settled saves, and version deletion.
 */
export const useWorkspaceVersionMutations = <THeader = unknown>({
  bookmarkCurrent: bookmarkCurrentFn,
  classifyError,
  deleteVersion: deleteVersionFn,
  documentId,
  isOnline,
  onBookmarkCurrentError,
  onBookmarkCurrentSuccess,
  onClearHistoryScope,
  onDeleteError,
  onDeleteSuccess,
  onInvalidateAll,
  onInvalidateVersions,
  onRecordHistoryAction,
  onReplayConflict,
  onReplayError,
  onReplayOffline,
  onRestoreConflict,
  onRestoreError,
  onRestored,
  onRestoreUnchanged,
  onUpdateBookmarkError,
  onUpdateBookmarkSuccess,
  replayRestore,
  restoreLabel,
  restoreVersion: restoreVersionFn,
  runSettled,
  updateBookmark: updateBookmarkFn,
}: UseWorkspaceVersionMutationsOptions<THeader>): UseWorkspaceVersionMutationsResult<THeader> => {
  const [bookmarkState, setBookmarkState] = useState<{
    documentId: string;
    target: WorkspaceVersionBookmarkTarget;
  } | null>(null);
  const [isRestoring, setIsRestoring] = useState(false);
  const [isBookmarkingCurrent, setIsBookmarkingCurrent] = useState(false);
  const [isUpdatingBookmark, setIsUpdatingBookmark] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);

  const bookmarkTarget =
    bookmarkState?.documentId === documentId ? bookmarkState.target : null;

  const setBookmarkTarget = useCallback(
    (
      next:
        | WorkspaceVersionBookmarkTarget
        | null
        | ((
            prev: WorkspaceVersionBookmarkTarget | null
          ) => WorkspaceVersionBookmarkTarget | null)
    ) => {
      setBookmarkState((prev) => {
        const current = prev?.documentId === documentId ? prev.target : null;
        const resolved = typeof next === 'function' ? next(current) : next;

        return resolved ? { documentId, target: resolved } : null;
      });
    },
    [documentId]
  );

  const restoreVersion = useCallback(
    async (id: string) => {
      const targetDocId = documentId;
      setIsRestoring(true);
      try {
        return await executeWorkspaceVersionRestore<THeader>({
          classifyError,
          documentId: targetDocId,
          isOnline,
          label: restoreLabel,
          onClearHistoryScope,
          onConflict: onRestoreConflict,
          onInvalidate: onInvalidateAll,
          onRecordHistoryAction,
          onReplayConflict,
          onReplayError,
          onReplayOffline,
          onRestored: () => onRestored?.(),
          onUnchanged: onRestoreUnchanged,
          replayRestore: (input) => replayRestore(input, targetDocId),
          restore: (versionId) => restoreVersionFn(versionId, targetDocId),
          runSettled,
          targetVersionId: id,
        });
      } catch (error) {
        onRestoreError?.(error);
        return undefined;
      } finally {
        setIsRestoring(false);
      }
    },
    [
      classifyError,
      documentId,
      isOnline,
      onClearHistoryScope,
      onInvalidateAll,
      onRecordHistoryAction,
      onReplayConflict,
      onReplayError,
      onReplayOffline,
      onRestoreConflict,
      onRestoreError,
      onRestoreUnchanged,
      onRestored,
      replayRestore,
      restoreLabel,
      restoreVersionFn,
      runSettled,
    ]
  );

  const bookmarkCurrent = useCallback(
    async (name: string | null) => {
      if (!bookmarkCurrentFn) return;
      const targetDocId = documentId;
      setIsBookmarkingCurrent(true);
      try {
        if (runSettled) {
          await runSettled(targetDocId, () =>
            bookmarkCurrentFn(targetDocId, name)
          );
        } else {
          await bookmarkCurrentFn(targetDocId, name);
        }
        await onInvalidateVersions(targetDocId);
        setBookmarkState((prev) =>
          prev?.documentId === targetDocId ? null : prev
        );
        onBookmarkCurrentSuccess?.();
      } catch (error) {
        onBookmarkCurrentError?.(error);
      } finally {
        setIsBookmarkingCurrent(false);
      }
    },
    [
      bookmarkCurrentFn,
      documentId,
      onBookmarkCurrentError,
      onBookmarkCurrentSuccess,
      onInvalidateVersions,
      runSettled,
    ]
  );

  const updateBookmark = useCallback(
    async (
      input: Readonly<{
        id: string;
        isBookmarked: boolean;
        name?: string | null;
      }>
    ) => {
      if (!updateBookmarkFn) return;
      const targetDocId = documentId;
      setIsUpdatingBookmark(true);
      try {
        await updateBookmarkFn(input, targetDocId);
        await onInvalidateVersions(targetDocId);
        setBookmarkState((prev) =>
          prev?.documentId === targetDocId ? null : prev
        );
        onUpdateBookmarkSuccess?.(input);
      } catch (error) {
        onUpdateBookmarkError?.(error);
      } finally {
        setIsUpdatingBookmark(false);
      }
    },
    [
      documentId,
      onInvalidateVersions,
      onUpdateBookmarkError,
      onUpdateBookmarkSuccess,
      updateBookmarkFn,
    ]
  );

  const deleteVersion = useCallback(
    async (id: string) => {
      const targetDocId = documentId;
      setIsDeleting(true);
      try {
        await deleteVersionFn(id, targetDocId);
        await onInvalidateVersions(targetDocId);
        setBookmarkState((prev) =>
          prev?.documentId === targetDocId &&
          prev.target.kind === 'existing' &&
          prev.target.id === id
            ? null
            : prev
        );
        onDeleteSuccess?.(id);
      } catch (error) {
        onDeleteError?.(error);
      } finally {
        setIsDeleting(false);
      }
    },
    [
      deleteVersionFn,
      documentId,
      onDeleteError,
      onDeleteSuccess,
      onInvalidateVersions,
    ]
  );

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
          onConfirm: (name: string | null) => {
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

/**
 * Synchronizes horizontal table-scroll and vertical inline-diff overflow fade
 * data attributes inside a rendered version-diff container.
 */
export const syncWorkspaceDiffScrollFades = (root: ParentNode): void => {
  for (const frameEl of root.querySelectorAll<HTMLElement>(
    '[data-table-scroll-frame="true"]'
  )) {
    const scroller = frameEl.querySelector<HTMLElement>(
      '[data-table-scroll="true"]'
    );

    if (!scroller) continue;

    const maxScroll = scroller.scrollWidth - scroller.clientWidth;
    const scrollOffset = Math.abs(scroller.scrollLeft);
    const scrollStart = maxScroll > 2 && scrollOffset > 2;
    const scrollEnd = maxScroll > 2 && maxScroll - scrollOffset > 2;

    if (scrollStart !== frameEl.hasAttribute('data-table-scroll-start')) {
      if (scrollStart) {
        frameEl.setAttribute('data-table-scroll-start', 'true');
      } else {
        frameEl.removeAttribute('data-table-scroll-start');
      }
    }

    if (scrollEnd !== frameEl.hasAttribute('data-table-scroll-end')) {
      if (scrollEnd) {
        frameEl.setAttribute('data-table-scroll-end', 'true');
      } else {
        frameEl.removeAttribute('data-table-scroll-end');
      }
    }
  }

  for (const bodyEl of root.querySelectorAll<HTMLElement>(
    '[data-slot="document-diff-body"]'
  )) {
    const scroller = bodyEl.querySelector<HTMLElement>('[data-inline-diff]');

    if (!scroller) continue;

    const maxScrollY = scroller.scrollHeight - scroller.clientHeight;
    const scrollBottom = maxScrollY > 2 && maxScrollY - scroller.scrollTop > 2;

    if (scrollBottom !== bodyEl.hasAttribute('data-diff-scroll-bottom')) {
      if (scrollBottom) {
        bodyEl.setAttribute('data-diff-scroll-bottom', 'true');
      } else {
        bodyEl.removeAttribute('data-diff-scroll-bottom');
      }
    }
  }
};

type SharedResizePool = {
  listeners: Map<Element, Set<() => void>>;
  observer: ResizeObserver;
};

const sharedDiffResizePools = new WeakMap<
  typeof ResizeObserver,
  SharedResizePool
>();

const resolveResizeObserverCtor = (
  element: Element
): typeof ResizeObserver | null => {
  const view =
    element.ownerDocument?.defaultView ??
    (typeof window === 'undefined' ? null : window);
  const ctor =
    view && 'ResizeObserver' in view
      ? view.ResizeObserver
      : typeof globalThis.ResizeObserver === 'function'
        ? globalThis.ResizeObserver
        : null;

  return typeof ctor === 'function' ? ctor : null;
};

const observeSharedElementResize = (
  element: Element,
  listener: () => void
): (() => void) => {
  const ResizeObserverCtor = resolveResizeObserverCtor(element);

  if (!ResizeObserverCtor) return () => {};

  let pool = sharedDiffResizePools.get(ResizeObserverCtor);

  if (!pool) {
    const listeners = new Map<Element, Set<() => void>>();
    const observer = new ResizeObserverCtor((entries) => {
      const toInvoke = new Set<() => void>();

      for (const entry of entries) {
        const set = listeners.get(entry.target);

        if (!set) continue;
        for (const cb of set) toInvoke.add(cb);
      }

      for (const cb of toInvoke) cb();
    });

    pool = { listeners, observer };
    sharedDiffResizePools.set(ResizeObserverCtor, pool);
  }

  let set = pool.listeners.get(element);

  if (!set) {
    set = new Set();
    pool.listeners.set(element, set);
    pool.observer.observe(element);
  }
  set.add(listener);

  const activePool = pool;
  let active = true;

  return () => {
    if (!active) return;
    active = false;
    const currentSet = activePool.listeners.get(element);

    if (!currentSet) return;
    currentSet.delete(listener);

    if (currentSet.size === 0) {
      activePool.listeners.delete(element);
      activePool.observer.unobserve(element);

      if (
        activePool.listeners.size === 0 &&
        sharedDiffResizePools.get(ResizeObserverCtor) === activePool
      ) {
        activePool.observer.disconnect();
        sharedDiffResizePools.delete(ResizeObserverCtor);
      }
    }
  };
};

const attachWorkspaceDiffScrollFades = (root: HTMLElement): (() => void) => {
  const observedScrollers = new Set<HTMLElement>();
  const resizeCleanups = new Map<Element, () => void>();
  const handleScroll = () => syncWorkspaceDiffScrollFades(root);

  const sync = () => {
    for (const scroller of observedScrollers) {
      if (scroller.isConnected) continue;
      scroller.removeEventListener('scroll', handleScroll);
      observedScrollers.delete(scroller);
    }

    for (const [el, cleanup] of resizeCleanups) {
      if (el.isConnected) continue;
      cleanup();
      resizeCleanups.delete(el);
    }

    for (const scroller of root.querySelectorAll<HTMLElement>(
      '[data-table-scroll="true"], [data-inline-diff]'
    )) {
      if (!observedScrollers.has(scroller)) {
        observedScrollers.add(scroller);
        scroller.addEventListener('scroll', handleScroll, { passive: true });
      }
      if (!resizeCleanups.has(scroller)) {
        resizeCleanups.set(
          scroller,
          observeSharedElementResize(scroller, sync)
        );
      }
      const wrapper = scroller.firstElementChild;
      if (wrapper && !resizeCleanups.has(wrapper)) {
        resizeCleanups.set(wrapper, observeSharedElementResize(wrapper, sync));
      }
    }

    syncWorkspaceDiffScrollFades(root);
  };

  sync();

  const mutationObserver =
    typeof MutationObserver === 'function'
      ? new MutationObserver(() => sync())
      : null;
  mutationObserver?.observe(root, { childList: true, subtree: true });

  return () => {
    mutationObserver?.disconnect();
    for (const cleanup of resizeCleanups.values()) cleanup();
    resizeCleanups.clear();
    for (const scroller of observedScrollers) {
      scroller.removeEventListener('scroll', handleScroll);
    }
    observedScrollers.clear();
  };
};

/**
 * Observes scroll, resize, and DOM mutations inside a version-diff container
 * so horizontal table fades and vertical compact-diff bottom fades stay accurate.
 */
export const useWorkspaceDiffScrollFades = (
  containerRef: RefObject<HTMLElement | null>
): void => {
  useEffect(() => {
    const root = containerRef.current;

    if (!root) return undefined;

    return attachWorkspaceDiffScrollFades(root);
  }, [containerRef]);
};
