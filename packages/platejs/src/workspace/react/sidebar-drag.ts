import type React from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';

import {
  type WorkspaceTreeDragCodec,
  type WorkspaceTreeDragPayload,
  type WorkspaceTreeDropResolution,
  type WorkspaceTreeRowGeometry,
  computeWorkspaceListDropSlot,
  computeWorkspaceTreeDropTarget,
  resolveWorkspaceTreeDrop,
} from '../app/sidebar-drag';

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

/** Options configuring flat-list drag reordering (such as sidebar Favorites). */
export type UseWorkspaceSortableListDndOptions<T extends { id: string }> = {
  items: readonly T[];
  mimeType: string;
  onReorder: (
    draggedId: string,
    targetId: string,
    position: 'after' | 'before'
  ) => void;
  rowAttribute?: string;
};

/** Reactive drag state, container handlers, and row drag props returned by `useWorkspaceSortableListDnd`. */
export type UseWorkspaceSortableListDndResult = {
  draggedId: string | null;
  dropSlot: number | null;
  endDrag: () => void;
  getRowDragProps: (
    id: string,
    onDragStart?: (event: React.DragEvent<HTMLElement>) => void
  ) => Pick<
    React.HTMLAttributes<HTMLElement>,
    'draggable' | 'onDragEnd' | 'onDragStart'
  > &
    Record<string, unknown>;
  listDragProps: Pick<
    React.HTMLAttributes<HTMLElement>,
    'onDragLeave' | 'onDragOver' | 'onDrop'
  >;
  listRef: React.RefObject<HTMLDivElement | null>;
};

/**
 * Headless HTML5 drag-and-drop reorder controller for flat sidebar sections
 * (such as Favorites). Isolates list-reorder MIME types from tree reparenting
 * so dragging a favorite never triggers a parent move.
 */
export const useWorkspaceSortableListDnd = <T extends { id: string }>({
  items,
  mimeType,
  onReorder,
  rowAttribute = 'data-sortable-row',
}: UseWorkspaceSortableListDndOptions<T>): UseWorkspaceSortableListDndResult => {
  const normalizedMime = mimeType.toLowerCase();
  const idPrefix = `${normalizedMime}-id-`;
  const [draggedId, setDraggedId] = useState<string | null>(null);
  const [dropSlot, setDropSlot] = useState<number | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const dimFrameRef = useRef(0);

  useEffect(
    () => () => {
      cancelAnimationFrame(dimFrameRef.current);
    },
    []
  );

  const endDrag = useCallback(() => {
    cancelAnimationFrame(dimFrameRef.current);
    setDraggedId(null);
    setDropSlot(null);
  }, []);

  const readDraggedId = (dataTransfer: DataTransfer) =>
    Array.from(dataTransfer.types)
      .find((type) => type.startsWith(idPrefix))
      ?.slice(idPrefix.length);

  const computeSlot = (event: React.DragEvent) => {
    const dragged = readDraggedId(event.dataTransfer);

    if (!dragged) return null;

    const midpoints = Array.from(
      listRef.current?.querySelectorAll(`[${rowAttribute}]`) ?? []
    ).map((row) => {
      const rect = row.getBoundingClientRect();

      return rect.top + rect.height / 2;
    });
    const from = items.findIndex((item) => item.id.toLowerCase() === dragged);

    return computeWorkspaceListDropSlot(midpoints, event.clientY, from);
  };

  const listDragProps: UseWorkspaceSortableListDndResult['listDragProps'] = {
    onDragLeave: (event) => {
      const next = event.relatedTarget;

      if (!(next instanceof Node && event.currentTarget.contains(next))) {
        setDropSlot(null);
      }
    },
    onDragOver: (event) => {
      const slot = computeSlot(event);

      setDropSlot(slot);

      if (slot === null) return;

      // native-override: HTML5 dragover requires preventDefault to permit list reorder drop
      event.preventDefault();
      event.dataTransfer.dropEffect = 'move';
    },
    onDrop: (event) => {
      const id = event.dataTransfer.getData(normalizedMime);
      const slot = computeSlot(event);

      endDrag();

      if (!id || slot === null) return;

      // native-override: claim the HTML5 drop for flat sidebar list reordering
      event.preventDefault();

      const before = items[slot];
      const last = items.at(-1);

      if (before) {
        onReorder(id, before.id, 'before');
      } else if (last) {
        onReorder(id, last.id, 'after');
      }
    },
  };

  const getRowDragProps: UseWorkspaceSortableListDndResult['getRowDragProps'] =
    (id, onDragStart) => ({
      [rowAttribute]: '',
      draggable: true,
      onDragEnd: endDrag,
      onDragStart: (event) => {
        onDragStart?.(event);
        event.dataTransfer.setData(normalizedMime, id);
        event.dataTransfer.setData(`${idPrefix}${id.toLowerCase()}`, id);
        dimFrameRef.current = requestAnimationFrame(() => setDraggedId(id));
      },
    });

  return {
    draggedId,
    dropSlot,
    endDrag,
    getRowDragProps,
    listDragProps,
    listRef,
  };
};
