import { boardRemove } from '..';
import { type ElementNode, nodeOf, select } from '../../core';
import { elementOf, measuredTextSize } from './boardPreview.internal';
import type { BoardSession } from './boardViewTypes.internal';
import { captureDOMSelection } from './boardWindow.internal';

type TextSize = { height: number; width?: number };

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

export function createBoardTextFit(
  session: BoardSession,
  hasInteraction: () => boolean,
  isConnected: () => boolean,
  onLayoutChanged: (changed: boolean, allShapes: boolean) => void
) {
  const {
    clearOfToolbar,
    deselectOnBoard,
    editedShape,
    editor,
    index,
    isAnimating,
    measure,
    selectedShapes,
    setCamera,
    size,
    surface,
    writable,
  } = session;
  const camera = () => session.state().camera;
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

    const tree = host.getRootNode();
    const selection = captureDOMSelection(
      tree.nodeType === 11 ? (tree as ShadowRoot) : host.ownerDocument
    );
    if (!selection || !shapeElement.contains(selection.focusNode)) return;
    const { focusNode, focusOffset } = selection;
    const focusElement =
      focusNode.nodeType === 1
        ? (focusNode as Element)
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

    const { left, top } = host.getBoundingClientRect();
    const clear = clearOfToolbar();
    function overflow(
      origin: number,
      min: number,
      max: number,
      start: number,
      end: number
    ) {
      const inset = Math.min(24, (max - min) / 4);
      const far = end - (origin + max - inset);
      return far > 0 ? far : Math.min(0, start - (origin + min + inset));
    }
    if (clear.right <= clear.left || clear.bottom <= clear.top) return;
    const dx = overflow(
      left + host.clientLeft,
      clear.left,
      clear.right,
      rect.left,
      rect.right
    );
    const dy = overflow(
      top + host.clientTop,
      clear.top,
      clear.bottom,
      rect.top,
      rect.bottom
    );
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

  const unchanged = (pending: PendingEphemeralText) => {
    const shape = index.byId(pending.id);
    return (
      shape?.kind === 'shape' && nodeOf(editor, shape.key) === pending.node
    );
  };
  const removeEphemeralText = (
    pending: PendingEphemeralText,
    keepSelection: boolean
  ) => {
    if (!isConnected() || !writable()) return;

    if (!unchanged(pending)) return;

    const selected = selectedShapes();
    const onlySelf =
      keepSelection && selected.length === 1 && selected[0]?.id === pending.id;

    const result = editor.updateResult(
      (tx) => {
        if (boardRemove(tx, [pending.id]) && onlySelf) select(tx, null);
      },
      { save: false }
    );
    if (onlySelf && result.status === 'committed') deselectOnBoard();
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

    if (!unchanged(pending)) {
      ephemeralText = null;

      return;
    }

    if (editedShape()?.id === pending.id || pending.scheduled) return;
    if (!writable()) {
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
    measured: ReadonlyMap<string, TextSize | null>,
    preview = false
  ) => {
    const moved = index.measure(measured);
    if (!moved.size && !preview) return;
    onLayoutChanged(!!moved.size, preview);
    const edited = editedShape();
    if (!preview && edited && moved.has(edited.id)) keepCaretInView();
  };

  const deliverText = (records: readonly ResizeObserverEntry[]) => {
    const measured = new Map<string, TextSize>();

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

  function measureText(ids: readonly string[], preview: boolean) {
    const measured = new Map<string, TextSize>();
    const confirmed: string[] = [];
    for (const id of ids) {
      const target = mountedText.get(id);
      if (!target) continue;
      const current = index.byId(id)?.box;
      const stored = index.storedBoxOf(id);
      const auto = index.placementOf(id)?.grow === 'both';
      const drawn =
        stored && measuredTextSize(target, stored, camera().zoom, auto);
      if (drawn) {
        const near = (a: number, b?: number) =>
          b !== undefined && Math.abs(a - b) <= 1e-6 ? b : a;
        const height = near(drawn.height, current?.height);
        const width =
          drawn.width === undefined
            ? undefined
            : near(drawn.width, current?.width);
        if (
          preview ||
          height !== current?.height ||
          (width !== undefined && width !== current?.width)
        ) {
          measured.set(id, { height, width });
        }
      } else if (preview && target.offsetHeight > 0) {
        const height = target.offsetHeight;
        const width =
          auto && target.offsetWidth > 0 ? target.offsetWidth : undefined;
        if (
          !current ||
          Math.abs(height - current.height) >= 1 ||
          (width !== undefined && Math.abs(width - current.width) >= 1)
        ) {
          measured.set(id, { height, width });
        } else confirmed.push(id);
      }
      if (preview && textObserver && observedText.has(target)) {
        textObserver.unobserve(target);
        textObserver.observe(target, { box: 'border-box' });
      }
    }
    index.confirmMountedHeights(confirmed);
    if (preview || measured.size) layOutText(measured, preview);
  }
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
    mountedTextIds: () => mountedText.keys(),
    observeText,
    previewCleared: (ids: readonly string[]) => measureText(ids, true),
    queueConfirm,
    requeuePendingConfirm,
    scheduleCaretPan,
    syncEphemeralText,
    syncTextSize: (id: string) => measureText([id], false),
    trackEphemeralText,
  };
}
