import { type Editor, type ElementNode, selectionSet } from '../../../core';
import { runHistoryMeta } from '../../../core/queries/editor';
import {
  boardRemove,
  boardShape,
  type BoardSize,
} from '../../../features/board';
import type {
  BoardIndex,
  BoardShapeLayout,
} from '../../../features/board/boardIndex.internal';
import type {
  BoardCamera,
  BoardToolbarClearance,
} from './boardCamera.internal';
import { elementOf, measuredTextSize } from './boardPreview.internal';

const CARET_INSET = 24;

type PendingEphemeralText = {
  id: string;
  node: ElementNode;
  scheduled: boolean;
};

const verticalWriting = (target: HTMLElement) => {
  const mode =
    target.ownerDocument.defaultView?.getComputedStyle(target).writingMode ||
    target.style.writingMode;

  return mode.startsWith('vertical') || mode.startsWith('sideways');
};

export const createBoardTextFit = ({
  camera,
  clearOfToolbar,
  deselectOnBoard,
  editedShape,
  editor,
  hasInteraction,
  index,
  isAnimating,
  isConnected,
  measure,
  mounted,
  onLayoutChanged,
  selectedShapes,
  setCamera,
  size,
  suggesting,
  surface,
  writable,
}: Readonly<{
  camera: () => BoardCamera;
  clearOfToolbar: () => BoardToolbarClearance;
  deselectOnBoard: () => boolean;
  editedShape: () => BoardShapeLayout | null;
  editor: Editor;
  hasInteraction: () => boolean;
  index: BoardIndex;
  isAnimating: () => boolean;
  isConnected: () => boolean;
  measure: () => void;
  mounted: Editor;
  onLayoutChanged: (changed: boolean, allShapes: boolean) => void;
  selectedShapes: () => readonly BoardShapeLayout[];
  setCamera: (next: BoardCamera) => void;
  size: () => BoardSize;
  suggesting: () => boolean;
  surface: () => HTMLElement | null;
  writable: () => boolean;
}>) => {
  const observedText = new Map<HTMLElement, string>();
  const mountedText = new Map<string, HTMLElement>();
  const pendingConfirm = new Set<string>();
  let textObserver: ResizeObserver | null = null;
  let settleFrame = 0;
  let settleTimer: ReturnType<typeof setTimeout> | null = null;
  let caretPanFrame = 0;
  let ephemeralText: PendingEphemeralText | null = null;

  const cancelSettle = () => {
    if (settleFrame !== 0) {
      cancelAnimationFrame(settleFrame);
      settleFrame = 0;
    }
    if (settleTimer !== null) {
      clearTimeout(settleTimer);
      settleTimer = null;
    }
  };

  const cancelCaretPan = () => {
    if (caretPanFrame !== 0) {
      cancelAnimationFrame(caretPanFrame);
      caretPanFrame = 0;
    }
  };

  const keepCaretInView = () => {
    cancelCaretPan();

    const host = surface();

    if (!host || hasInteraction()) return;
    measure();

    const hostSize = size();

    if (hostSize.width <= 0 || hostSize.height <= 0) return;

    const edited = editedShape();

    if (!edited) return;

    const shapeElement = elementOf(host, edited.id);

    if (!shapeElement) return;

    const selection = host.ownerDocument.getSelection();

    if (!selection || selection.rangeCount === 0) return;

    const { focusNode, focusOffset } = selection;

    if (!focusNode || !shapeElement.contains(focusNode)) return;

    const focusElement =
      focusNode instanceof globalThis.Element
        ? focusNode
        : focusNode.parentElement;

    if (focusElement?.closest('[data-board]') !== host) return;

    const caretRange = host.ownerDocument.createRange();

    try {
      caretRange.setStart(focusNode, focusOffset);
      caretRange.collapse(true);
    } catch {
      return;
    }

    let rect =
      caretRange.getClientRects()[0] ?? caretRange.getBoundingClientRect();

    if (
      rect.width === 0 &&
      rect.height === 0 &&
      rect.left === 0 &&
      rect.top === 0
    ) {
      const block =
        focusElement?.closest('[data-editor-node="element"]') ?? focusElement;
      const marker =
        focusElement?.closest('[data-editor-zero-width]') ??
        focusElement?.querySelector('[data-editor-zero-width]') ??
        block?.querySelector('[data-editor-zero-width]');
      const markerRect = marker?.getBoundingClientRect();

      if (markerRect && (markerRect.width > 0 || markerRect.height > 0)) {
        rect = markerRect;
      } else {
        if (!block) return;

        const blockRect = block.getBoundingClientRect();

        if (blockRect.width === 0 && blockRect.height === 0) return;

        const direction =
          block.ownerDocument.defaultView?.getComputedStyle(block).direction;
        const x = direction === 'rtl' ? blockRect.right : blockRect.left;

        rect = new DOMRect(x, blockRect.top, 0, blockRect.height);
      }
    }

    const hostRect = host.getBoundingClientRect();
    const originX = hostRect.left + host.clientLeft;
    const originY = hostRect.top + host.clientTop;
    const clear = clearOfToolbar();
    const clearWidth = clear.right - clear.left;
    const clearHeight = clear.bottom - clear.top;
    const insetX = Math.min(CARET_INSET, Math.max(0, clearWidth / 4));
    const insetY = Math.min(CARET_INSET, Math.max(0, clearHeight / 4));
    const safeLeft = originX + clear.left + insetX;
    const safeRight = originX + clear.right - insetX;
    const safeTop = originY + clear.top + insetY;
    const safeBottom = originY + clear.bottom - insetY;

    if (safeLeft >= safeRight || safeTop >= safeBottom) return;

    let dx = 0;
    let dy = 0;

    if (rect.right > safeRight) dx = rect.right - safeRight;
    else if (rect.left < safeLeft) dx = rect.left - safeLeft;

    if (rect.bottom > safeBottom) dy = rect.bottom - safeBottom;
    else if (rect.top < safeTop) dy = rect.top - safeTop;

    if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) return;

    const current = camera();

    setCamera({
      ...current,
      x: current.x + dx / current.zoom,
      y: current.y + dy / current.zoom,
    });
  };

  const scheduleCaretPan = () => {
    if (
      !surface() ||
      !editedShape() ||
      typeof requestAnimationFrame !== 'function'
    ) {
      return;
    }
    if (caretPanFrame !== 0) return;
    caretPanFrame = requestAnimationFrame(() => {
      caretPanFrame = 0;
      keepCaretInView();
    });
  };

  const removeEphemeralText = (
    pending: PendingEphemeralText,
    keepSelection: boolean
  ) => {
    if (!isConnected() || !writable() || suggesting()) return;

    const latest = boardShape(editor, pending.id);

    if (!latest || latest.kind !== 'shape' || latest.node !== pending.node) {
      return;
    }

    const selected = selectedShapes();
    const onlySelf =
      keepSelection && selected.length === 1 && selected[0]?.id === pending.id;

    runHistoryMeta(mounted, { save: false }, () => {
      mounted.update((tx) => {
        boardRemove(tx, [pending.id]);
        if (onlySelf) selectionSet(tx, null);
      });
    });
    if (onlySelf) deselectOnBoard();
  };

  const flushEphemeralText = () => {
    if (!ephemeralText) return;

    const previous = ephemeralText;

    ephemeralText = null;
    removeEphemeralText(previous, false);
  };

  const trackEphemeralText = (id: string, node: ElementNode) => {
    ephemeralText = { id, node, scheduled: false };
  };

  const clearEphemeralText = () => {
    ephemeralText = null;
  };

  const syncEphemeralText = () => {
    const pending = ephemeralText;

    if (!pending) return;

    const entry = boardShape(editor, pending.id);

    if (!entry || entry.kind !== 'shape' || entry.node !== pending.node) {
      ephemeralText = null;

      return;
    }

    if (editedShape()?.id === pending.id || pending.scheduled) return;
    if (!writable() || suggesting()) {
      ephemeralText = null;

      return;
    }

    pending.scheduled = true;
    queueMicrotask(() => {
      pending.scheduled = false;
      if (ephemeralText !== pending) return;
      if (editedShape()?.id === pending.id) return;
      ephemeralText = null;
      removeEphemeralText(pending, true);
    });
  };

  const queueConfirm = (ids: Iterable<string>) => {
    let added = false;

    for (const id of ids) {
      if (
        mountedText.has(id) &&
        index.hasHeight(id) &&
        !index.isPreviewing(id)
      ) {
        pendingConfirm.add(id);
        added = true;
      }
    }
    if (!added || typeof requestAnimationFrame !== 'function') return;
    cancelSettle();
    settleFrame = requestAnimationFrame(() => {
      settleFrame = 0;
      settleTimer = setTimeout(() => {
        settleTimer = null;
        if (isAnimating() || pendingConfirm.size === 0) return;

        const ready = [...pendingConfirm].filter(
          (id) => mountedText.has(id) && !index.isPreviewing(id)
        );

        pendingConfirm.clear();
        if (ready.length > 0) index.confirmMountedHeights(ready);
      }, 0);
    });
  };

  const requeuePendingConfirm = () => {
    if (pendingConfirm.size > 0) queueConfirm([...pendingConfirm]);
  };

  const flushPendingConfirm = () => {
    if (pendingConfirm.size === 0) return;

    const pending = [...pendingConfirm];

    pendingConfirm.clear();
    cancelSettle();
    index.confirmMountedHeights(pending);
  };

  const layOutText = (
    measured: ReadonlyMap<
      string,
      Readonly<{ height: number; width?: number }> | null
    >
  ) => {
    const { moved: relaidOut, redrawn } = index.measure(measured);

    if (relaidOut.size === 0 && redrawn.size === 0) return;
    onLayoutChanged(true, false);

    const edited = editedShape();

    if (edited && relaidOut.has(edited.id)) keepCaretInView();
  };

  const deliverText = (records: readonly ResizeObserverEntry[]) => {
    const measured = new Map<
      string,
      Readonly<{ height: number; width?: number }>
    >();

    for (const record of records) {
      const target = record.target as HTMLElement;
      const id = observedText.get(target);

      if (id === undefined || index.isPreviewing(id)) continue;
      pendingConfirm.delete(id);

      const box = record.borderBoxSize?.[0];
      const vertical = box ? verticalWriting(target) : false;
      const height = box
        ? vertical
          ? box.inlineSize
          : box.blockSize
        : target.offsetHeight;
      const width = box
        ? vertical
          ? box.blockSize
          : box.inlineSize
        : target.offsetWidth;

      measured.set(id, {
        height,
        ...(index.placementOf(id)?.grow === 'both' ? { width } : {}),
      });
    }
    if (measured.size > 0) layOutText(measured);
  };

  const observeText = (id: string, target: HTMLElement) => {
    const Observer =
      target.ownerDocument.defaultView?.ResizeObserver ?? ResizeObserver;

    textObserver ??= new Observer(deliverText);
    observedText.set(target, id);
    mountedText.set(id, target);
    index.clearStamp(id);
    textObserver.observe(target, { box: 'border-box' });

    return () => {
      textObserver?.unobserve(target);
      observedText.delete(target);
      if (mountedText.get(id) === target) {
        mountedText.delete(id);
        pendingConfirm.delete(id);
        if (!index.stampHeight(id)) layOutText(new Map([[id, null]]));
      }
    };
  };

  const syncTextSize = (id: string) => {
    const target = mountedText.get(id);

    if (!target) return;

    const storedBox = index.storedBoxOf(id);
    const current = index.byId(id)?.box;

    if (!storedBox || !current) return;

    const autoWidth = index.placementOf(id)?.grow === 'both';
    const next = measuredTextSize(target, storedBox, camera().zoom, autoWidth);

    if (
      next !== null &&
      (Math.abs(next.height - current.height) > 1e-6 ||
        (next.width !== undefined &&
          Math.abs(next.width - current.width) > 1e-6))
    ) {
      layOutText(new Map([[id, next]]));
    }
  };

  const previewCleared = (cleared: readonly string[]) => {
    const measured = new Map<
      string,
      Readonly<{ height: number; width?: number }>
    >();
    const confirmed: string[] = [];

    for (const id of cleared) {
      const target = mountedText.get(id);

      if (!target) continue;

      const { zoom } = camera();
      const storedBox = index.storedBoxOf(id);
      const autoWidth = index.placementOf(id)?.grow === 'both';
      const nextSize = storedBox
        ? measuredTextSize(target, storedBox, zoom, autoWidth)
        : null;
      const current = index.byId(id)?.box;

      if (nextSize !== null) {
        const height =
          current !== undefined &&
          Math.abs(nextSize.height - current.height) <= 1e-6
            ? current.height
            : nextSize.height;
        const width =
          nextSize.width === undefined
            ? undefined
            : current !== undefined &&
                Math.abs(nextSize.width - current.width) <= 1e-6
              ? current.width
              : nextSize.width;

        measured.set(id, {
          height,
          ...(width !== undefined ? { width } : {}),
        });
      } else {
        const height = target.offsetHeight;
        const width = autoWidth ? target.offsetWidth : undefined;

        if (
          height > 0 &&
          (current === undefined ||
            Math.abs(height - current.height) >= 1 ||
            (width !== undefined &&
              width > 0 &&
              Math.abs(width - current.width) >= 1))
        ) {
          measured.set(id, {
            height,
            ...(width !== undefined && width > 0 ? { width } : {}),
          });
        } else if (height > 0) {
          confirmed.push(id);
        }
      }
      if (textObserver && observedText.has(target)) {
        textObserver.unobserve(target);
        textObserver.observe(target, { box: 'border-box' });
      }
    }
    if (confirmed.length > 0) index.confirmMountedHeights(confirmed);

    const changed = measured.size > 0 ? index.measure(measured) : undefined;
    const relaidOut =
      !!changed && (changed.moved.size > 0 || changed.redrawn.size > 0);

    onLayoutChanged(relaidOut, true);
  };

  const detach = () => {
    cancelSettle();
    cancelCaretPan();
    pendingConfirm.clear();
    textObserver?.disconnect();
    textObserver = null;
    observedText.clear();
    mountedText.clear();
  };

  const disconnect = () => {
    ephemeralText = null;
    cancelSettle();
    cancelCaretPan();
    pendingConfirm.clear();
  };

  return {
    clearEphemeralText,
    detach,
    disconnect,
    dropText: (id: string) => layOutText(new Map([[id, null]])),
    flushEphemeralText,
    flushPendingConfirm,
    hasMountedText: (id: string) => mountedText.has(id),
    layOutText,
    mountedTextIds: () => mountedText.keys(),
    observeText,
    previewCleared,
    queueConfirm,
    requeuePendingConfirm,
    scheduleCaretPan,
    syncEphemeralText,
    syncTextSize,
    trackEphemeralText,
  };
};
