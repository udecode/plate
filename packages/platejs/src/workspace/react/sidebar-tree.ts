import type React from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';

import {
  computeWorkspaceTreeDropTarget,
  resolveWorkspaceTreeDrop,
  type WorkspaceTreeDragCodec,
  type WorkspaceTreeDragPayload,
  type WorkspaceTreeDropResolution,
  type WorkspaceTreeRowGeometry,
} from '../sidebar-tree';

/** Container ref, row lookup, and settle timeout for scrolling the active sidebar row into view. */
export type UseWorkspaceActiveRowRevealOptions = {
  activeId: string | undefined;
  containerRef: React.RefObject<HTMLElement | null>;
  enabled?: boolean;
  findActiveRow: (
    container: HTMLElement,
    activeId: string
  ) => HTMLElement | null;
  revealKey?: unknown;
  settleMs?: number;
};

/**
 * Watches a scrollable sidebar tree container and scrolls the active row into
 * view once rendered, stopping on user scroll/pointer input or after `settleMs`.
 */
export const useWorkspaceActiveRowReveal = ({
  activeId,
  containerRef,
  enabled = true,
  findActiveRow,
  revealKey,
  settleMs = 2500,
}: UseWorkspaceActiveRowRevealOptions): void => {
  const findRowRef = useRef(findActiveRow);

  useEffect(() => {
    findRowRef.current = findActiveRow;
  }, [findActiveRow]);

  useEffect(() => {
    const container = containerRef.current;

    if (!enabled || !activeId || !container) return undefined;

    const scrollIfOutOfView = (row: HTMLElement) => {
      const containerRect = container.getBoundingClientRect();

      if (containerRect.height === 0) return;

      const rowRect = row.getBoundingClientRect();

      if (
        rowRect.top < containerRect.top ||
        rowRect.bottom > containerRect.bottom
      ) {
        row.scrollIntoView({ block: 'nearest' });
      }
    };

    let frame = 0;
    let settled = false;

    const scheduleReveal = () => {
      if (settled || frame) return;

      frame = requestAnimationFrame(() => {
        frame = 0;
        const row = findRowRef.current(container, activeId);

        if (row) scrollIfOutOfView(row);
      });
    };

    const stop = () => {
      settled = true;
      observer.disconnect();
      clearTimeout(settleTimer);

      if (frame) {
        cancelAnimationFrame(frame);
        frame = 0;
      }

      container.removeEventListener('wheel', stop);
      container.removeEventListener('pointerdown', stop);
      container.removeEventListener('touchstart', stop);
    };

    const observer = new MutationObserver(scheduleReveal);

    observer.observe(container, { childList: true, subtree: true });
    container.addEventListener('wheel', stop, { passive: true });
    container.addEventListener('pointerdown', stop, { passive: true });
    container.addEventListener('touchstart', stop, { passive: true });

    const settleTimer = window.setTimeout(stop, settleMs);

    scheduleReveal();

    return stop;
  }, [activeId, containerRef, enabled, revealKey, settleMs]);
};

/** Current title, permission flag, and commit callback configuring a sidebar inline-rename popover. */
export type UseWorkspaceInlineRenameOptions = {
  currentValue: string;
  enabled?: boolean;
  onCommit: (nextValue: string) => void;
};

/** Open state, draft text, focus-handoff token, and commit/cancel actions for a sidebar inline-rename popover. */
export type UseWorkspaceInlineRenameResult = {
  cancelRename: () => void;
  commitRename: (nextValue?: string) => void;
  consumePendingFocus: () => boolean;
  draft: string;
  handleOpenChange: (
    nextOpen: boolean,
    options?: { cancelled?: boolean }
  ) => void;
  open: boolean;
  openRename: () => void;
  setDraft: React.Dispatch<React.SetStateAction<string>>;
};

/**
 * Headless state machine for sidebar inline-rename popovers, coordinating
 * menu-to-popover focus handoff, Escape cancellation, and blur/Enter commit.
 */
export const useWorkspaceInlineRename = ({
  currentValue,
  enabled = true,
  onCommit,
}: UseWorkspaceInlineRenameOptions): UseWorkspaceInlineRenameResult => {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState('');
  const pendingFocusRef = useRef(false);
  const cancelledRef = useRef(false);

  const openRename = useCallback(() => {
    if (!enabled) return;

    cancelledRef.current = false;
    pendingFocusRef.current = true;
    setDraft(currentValue);
    setOpen(true);
  }, [currentValue, enabled]);

  const commitRename = useCallback(
    (nextValue?: string) => {
      const value = nextValue ?? draft;

      if (!enabled || value === currentValue) return;

      onCommit(value);
    },
    [currentValue, draft, enabled, onCommit]
  );

  const cancelRename = useCallback(() => {
    cancelledRef.current = true;
    setOpen(false);
  }, []);

  const handleOpenChange = useCallback(
    (nextOpen: boolean, options?: { cancelled?: boolean }) => {
      if (options?.cancelled) {
        cancelledRef.current = true;
      }

      if (!nextOpen && !cancelledRef.current) {
        commitRename(draft);
      }

      cancelledRef.current = false;
      setOpen(nextOpen);
    },
    [commitRename, draft]
  );

  const consumePendingFocus = useCallback(() => {
    if (!pendingFocusRef.current) return false;

    pendingFocusRef.current = false;

    return true;
  }, []);

  return {
    cancelRename,
    commitRename,
    consumePendingFocus,
    draft,
    handleOpenChange,
    open,
    openRename,
    setDraft,
  };
};

/** Data-attribute names queried and toggled in the DOM to position tree drop lines and nest rings. */
export type WorkspaceTreeDndAttributes = {
  block: string;
  line: string;
  list: string;
  nest: string;
  row: string;
};

/** Default `data-*` attribute contract used by `useWorkspaceTreeDnd` when no custom attribute map is passed. */
export const DEFAULT_WORKSPACE_TREE_DND_ATTRIBUTES: Readonly<WorkspaceTreeDndAttributes> =
  Object.freeze({
    block: 'data-doc-block',
    line: 'data-doc-line',
    list: 'data-doc-list',
    nest: 'data-drop-nest',
    row: 'data-doc-row',
  });

/** Tree ancestry, sibling IDs, DOM refs, drag codec, and drop handler configuring direct-DOM tree DnD. */
export type UseWorkspaceTreeDndOptions = {
  ancestorIds: readonly string[];
  attributes?: WorkspaceTreeDndAttributes;
  canNest?: (index: number) => boolean;
  codec: WorkspaceTreeDragCodec;
  enabled?: boolean;
  lineRef: React.RefObject<HTMLElement | null>;
  listRef: React.RefObject<HTMLElement | null>;
  onDropAction: (
    payload: WorkspaceTreeDragPayload,
    resolution: WorkspaceTreeDropResolution
  ) => void;
  siblingIds: readonly string[];
};

/** Drag event props for the tree list container plus an imperative reset helper for drop indicators. */
export type UseWorkspaceTreeDndResult = {
  clearIndicators: () => void;
  listDragProps: Pick<
    React.HTMLAttributes<HTMLElement>,
    'onDragLeave' | 'onDragOver' | 'onDrop'
  >;
};

/**
 * Direct-DOM dragover/drop controller for nested workspace sidebar trees.
 * Updates drop lines and nest rings without per-frame React rerenders.
 */
export const useWorkspaceTreeDnd = ({
  ancestorIds,
  attributes = DEFAULT_WORKSPACE_TREE_DND_ATTRIBUTES,
  canNest,
  codec,
  enabled = true,
  lineRef,
  listRef,
  onDropAction,
  siblingIds,
}: UseWorkspaceTreeDndOptions): UseWorkspaceTreeDndResult => {
  const clearIndicators = useCallback(() => {
    if (typeof document === 'undefined') return;

    for (const line of document.querySelectorAll<HTMLElement>(
      `[${attributes.line}]`
    )) {
      line.style.display = 'none';
    }
    for (const row of document.querySelectorAll(`[${attributes.nest}]`)) {
      row.removeAttribute(attributes.nest);
    }
  }, [attributes.line, attributes.nest]);

  const getBlocks = useCallback(
    () =>
      Array.from(
        listRef.current?.querySelectorAll<HTMLElement>(
          `:scope > [${attributes.block}]`
        ) ?? []
      ),
    [attributes.block, listRef]
  );

  const readGeometries = useCallback((): WorkspaceTreeRowGeometry[] => {
    const blocks = getBlocks();
    const geometries: WorkspaceTreeRowGeometry[] = [];

    for (const block of blocks) {
      const row = block
        .querySelector(`:scope > [${attributes.row}]`)
        ?.getBoundingClientRect();

      if (!row) continue;

      const children = block.querySelector(`:scope > [${attributes.list}]`);

      geometries.push({
        blockBottom: block.getBoundingClientRect().bottom,
        childrenTop: children ? children.getBoundingClientRect().top : null,
        rowBottom: row.bottom,
        rowTop: row.top,
      });
    }

    return geometries;
  }, [attributes.list, attributes.row, getBlocks]);

  const showLine = useCallback(
    (slot: number) => {
      const line = lineRef.current;

      if (!line) return;

      const blocks = getBlocks();
      const bottomOf = (block: HTMLElement) =>
        block.offsetTop + block.offsetHeight;
      const prev = blocks[slot - 1];
      const next = blocks[slot];
      let y = 0;

      if (prev && next) y = (bottomOf(prev) + next.offsetTop) / 2;
      else if (prev) y = bottomOf(prev);
      else if (next) y = next.offsetTop;

      line.style.transform = `translateY(${y - 1}px)`;
      line.style.display = 'block';
    },
    [getBlocks, lineRef]
  );

  const showNest = useCallback(
    (index: number) => {
      const block = getBlocks()[index];

      block
        ?.querySelector(`:scope > [${attributes.row}]`)
        ?.setAttribute(attributes.nest, '');
    },
    [attributes.nest, attributes.row, getBlocks]
  );

  if (!enabled) {
    return {
      clearIndicators,
      listDragProps: {},
    };
  }

  const listDragProps: Pick<
    React.HTMLAttributes<HTMLElement>,
    'onDragLeave' | 'onDragOver' | 'onDrop'
  > = {
    onDragLeave: (event) => {
      const next = event.relatedTarget;

      if (!(next instanceof Element && next.closest(`[${attributes.list}]`))) {
        clearIndicators();
      }
    },
    onDragOver: (event) => {
      const draggedId = codec.isTree(event.dataTransfer)
        ? codec.readId(event.dataTransfer)
        : undefined;

      if (
        !draggedId ||
        ancestorIds.some((id) => id.toLowerCase() === draggedId.toLowerCase())
      ) {
        return;
      }

      event.stopPropagation();
      clearIndicators();

      const target = computeWorkspaceTreeDropTarget(
        readGeometries(),
        event.clientY
      );
      const resolution = resolveWorkspaceTreeDrop({
        ancestorIds,
        canNest,
        draggedId,
        siblingIds,
        target,
      });

      if (!resolution) return;

      // native-override: HTML5 dragover requires preventDefault to permit tree drop
      event.preventDefault();
      event.dataTransfer.dropEffect = 'move';

      if (target.kind === 'nest') {
        showNest(target.index);
      } else {
        showLine(target.slot);
      }
    },
    onDrop: (event) => {
      const payload = codec.isTree(event.dataTransfer)
        ? codec.parse(event.dataTransfer)
        : null;

      if (!payload) return;

      event.stopPropagation();
      // native-override: claim the HTML5 drop for sidebar tree reparenting and reordering
      event.preventDefault();
      clearIndicators();

      const target = computeWorkspaceTreeDropTarget(
        readGeometries(),
        event.clientY
      );
      const resolution = resolveWorkspaceTreeDrop({
        ancestorIds,
        canNest,
        draggedId: payload.id,
        siblingIds,
        target,
      });

      if (!resolution) return;

      onDropAction(payload, resolution);
    },
  };

  return {
    clearIndicators,
    listDragProps,
  };
};
