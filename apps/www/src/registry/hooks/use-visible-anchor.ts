'use client';

import { getEditableElement } from 'platejs/dom';
import { type ViewportRect, useEditor } from 'platejs/react';
import * as React from 'react';
import { flushSync } from 'react-dom';

const useIsomorphicLayoutEffect =
  typeof window !== 'undefined' ? React.useLayoutEffect : React.useEffect;

export type VisibleAnchor = {
  readonly contextElement: Element | undefined;
  getBoundingClientRect: () => DOMRectReadOnly;
};

const noSubscribe = () => () => {};
const notHidden = () => false;

const EMPTY_RECT: DOMRectReadOnly = Object.freeze({
  bottom: 0,
  height: 0,
  left: 0,
  right: 0,
  top: 0,
  width: 0,
  x: 0,
  y: 0,
  toJSON() {
    return {
      bottom: 0,
      height: 0,
      left: 0,
      right: 0,
      top: 0,
      width: 0,
      x: 0,
      y: 0,
    };
  },
});

function cutRectsToBounds(
  rects: readonly ViewportRect[],
  bounds: DOMRectReadOnly
): readonly ViewportRect[] {
  if (bounds.bottom <= bounds.top || bounds.right <= bounds.left) return [];

  const visible: ViewportRect[] = [];

  for (const rect of rects) {
    const outsideY =
      rect.top === rect.bottom
        ? rect.top < bounds.top || rect.top > bounds.bottom
        : rect.bottom <= bounds.top || rect.top >= bounds.bottom;
    const outsideX =
      rect.left === rect.right
        ? rect.left < bounds.left || rect.left > bounds.right
        : rect.right <= bounds.left || rect.left >= bounds.right;

    if (outsideY || outsideX) continue;

    const left = Math.max(rect.left, bounds.left);
    const top = Math.max(rect.top, bounds.top);
    const right = Math.min(rect.right, bounds.right);
    const bottom = Math.min(rect.bottom, bounds.bottom);

    visible.push({
      bottom,
      height: Math.max(0, bottom - top),
      left,
      right,
      top,
      width: Math.max(0, right - left),
    });
  }

  return visible;
}

function unionRects(rects: readonly ViewportRect[]): ViewportRect | undefined {
  const [first, ...rest] = rects;

  if (!first) return undefined;
  if (rest.length === 0) return first;

  let { bottom, left, right, top } = first;

  for (const rect of rest) {
    left = Math.min(left, rect.left);
    top = Math.min(top, rect.top);
    right = Math.max(right, rect.right);
    bottom = Math.max(bottom, rect.bottom);
  }

  return {
    bottom,
    height: bottom - top,
    left,
    right,
    top,
    width: right - left,
  };
}

function toDOMRectReadOnly(
  rect: ViewportRect | undefined,
  view: (Window & typeof globalThis) | null | undefined
): DOMRectReadOnly {
  if (!rect) return EMPTY_RECT;

  const Rect = view?.DOMRectReadOnly ?? globalThis.DOMRectReadOnly;

  if (Rect?.fromRect) {
    return Rect.fromRect({
      height: rect.height,
      width: rect.width,
      x: rect.left,
      y: rect.top,
    });
  }

  return {
    ...rect,
    x: rect.left,
    y: rect.top,
    toJSON: () => ({ ...rect, x: rect.left, y: rect.top }),
  };
}

function resolveContextElement(
  editable: HTMLElement | null,
  selfScrolls: boolean
): Element | undefined {
  if (!editable?.isConnected) return undefined;

  const scrolls =
    selfScrolls ||
    editable.scrollHeight > editable.clientHeight ||
    editable.scrollWidth > editable.clientWidth;

  return (scrolls && editable.firstElementChild) || editable;
}

/**
 * Builds a popover anchor whose `hidden` turns true once none of its boxes
 * shows in the Editable. Floating UI reads the anchor each time it places the
 * popover, so `hidden` follows every scroll it hears. `measure` lists the boxes
 * the popover may sit under, best first, and a new function makes a new anchor.
 * While `keepShown` returns true the popover stays shown; the hook checks it
 * again after each render, each focus change and each pointer release.
 */
export function useVisibleAnchor({
  editableRef,
  keepShown,
  measure,
  union = false,
}: {
  editableRef: React.RefObject<HTMLElement | null>;
  keepShown?: () => boolean;
  measure: (() => readonly DOMRectReadOnly[]) | null;
  /** Combine all visible boxes into one bounding rect so popovers clear multi-line selections on both bottom and flipped-top placements. */
  union?: boolean;
}) {
  const editor = useEditor();
  const mountedEditable = getEditableElement(editor);
  const [contextVersion, setContextVersion] = React.useState(0);
  const [selfScrolls, setSelfScrolls] = React.useState(false);
  const boundEditableRef = React.useRef<HTMLElement | null | undefined>(
    undefined
  );
  const triggerRebind = React.useCallback(
    () => setContextVersion((version) => version + 1),
    []
  );

  const hasMeasure = measure !== null;
  const measureRef = React.useRef(measure);

  const store = React.useMemo(() => {
    if (!hasMeasure) return null;

    let clipped = false;
    let committedHidden = false;
    let hidden = false;
    let held: (() => boolean) | undefined;
    const listeners = new Set<() => void>();
    const notify = () => {
      for (const listener of listeners) listener();
    };
    const sync = (flush = false) => {
      const next = clipped && !held?.();

      if (next === hidden && (!flush || next === committedHidden)) return;

      hidden = next;

      if (flush) {
        flushSync(notify);
      } else {
        notify();
      }
    };

    return {
      getHidden: () => hidden,
      markCommitted: (value: boolean) => {
        committedHidden = value;
      },
      setClipped: (next: boolean, flush = false) => {
        clipped = next;
        sync(flush);
      },
      setKeepShown: (next: (() => boolean) | undefined) => {
        held = next;
      },
      subscribe: (listener: () => void) => {
        listeners.add(listener);

        return () => {
          listeners.delete(listener);
        };
      },
      sync,
    };
  }, [hasMeasure]);

  const readVisibleBoxes = React.useCallback(
    (boxes: readonly DOMRectReadOnly[]) => {
      const editable = editableRef.current;

      if (!editable?.isConnected) return [];

      const ownerDoc = editable.ownerDocument;
      const win = ownerDoc.defaultView;
      const viewportWidth =
        ownerDoc.documentElement?.clientWidth || win?.innerWidth || 0;
      const viewportHeight =
        ownerDoc.documentElement?.clientHeight || win?.innerHeight || 0;

      let visible: readonly ViewportRect[] = boxes;

      if (viewportWidth > 0 && viewportHeight > 0) {
        visible = cutRectsToBounds(visible, {
          bottom: viewportHeight,
          height: viewportHeight,
          left: 0,
          right: viewportWidth,
          top: 0,
          width: viewportWidth,
          x: 0,
          y: 0,
          toJSON: () => ({
            bottom: viewportHeight,
            height: viewportHeight,
            left: 0,
            right: viewportWidth,
            top: 0,
            width: viewportWidth,
            x: 0,
            y: 0,
          }),
        });
      }

      if (win) {
        let ancestor = editable.parentElement;
        while (ancestor && ancestor !== ownerDoc.documentElement) {
          const style = win.getComputedStyle(ancestor);
          const clipsX = /(?:hidden|auto|scroll|clip)/.test(style.overflowX);
          const clipsY = /(?:hidden|auto|scroll|clip)/.test(style.overflowY);
          if (clipsX || clipsY) {
            const rect = ancestor.getBoundingClientRect();
            if (rect.width > 0 && rect.height > 0) {
              visible = cutRectsToBounds(visible, {
                bottom: clipsY ? rect.bottom : Number.POSITIVE_INFINITY,
                height: clipsY ? rect.height : Number.POSITIVE_INFINITY,
                left: clipsX ? rect.left : Number.NEGATIVE_INFINITY,
                right: clipsX ? rect.right : Number.POSITIVE_INFINITY,
                top: clipsY ? rect.top : Number.NEGATIVE_INFINITY,
                width: clipsX ? rect.width : Number.POSITIVE_INFINITY,
                x: clipsX ? rect.left : Number.NEGATIVE_INFINITY,
                y: clipsY ? rect.top : Number.NEGATIVE_INFINITY,
                toJSON: () => rect.toJSON(),
              });
            }
          }
          ancestor = ancestor.parentElement;
        }
      }

      const editableRect = editable.getBoundingClientRect();

      if (editableRect.width <= 0 || editableRect.height <= 0) {
        return visible;
      }

      return cutRectsToBounds(visible, {
        bottom: editableRect.bottom,
        height: editableRect.height,
        left: Number.NEGATIVE_INFINITY,
        right: Number.POSITIVE_INFINITY,
        top: editableRect.top,
        width: Number.POSITIVE_INFINITY,
        x: Number.NEGATIVE_INFINITY,
        y: editableRect.top,
        toJSON: () => editableRect.toJSON(),
      });
    },
    [editableRef]
  );

  const anchor = React.useMemo<VisibleAnchor | null>(() => {
    if (!measure || !store || contextVersion < 0) return null;

    let context: Element | undefined;
    let contextResolved = false;
    let rebindQueued = false;

    return {
      // Floating UI looks for scroll boxes from the context element's parent,
      // so an Editable that scrolls itself hands over its first child. Other
      // Editables stay the context, because a child that crosses the scroll
      // box's edge makes Floating UI place the popover a second time per frame.
      get contextElement() {
        if (!contextResolved) {
          context = resolveContextElement(editableRef.current, selfScrolls);
          contextResolved = true;
        }

        return context;
      },
      getBoundingClientRect: () => {
        const editable = editableRef.current;

        if (
          contextResolved &&
          !rebindQueued &&
          editable?.isConnected &&
          (!context ||
            !context.isConnected ||
            (context !== editable && context !== editable.firstElementChild))
        ) {
          rebindQueued = true;
          triggerRebind();
        }

        const boxes = measure();
        const visibleBoxes = readVisibleBoxes(boxes);
        const visible = union ? unionRects(visibleBoxes) : visibleBoxes[0];

        store.setClipped(!visible);

        const view = (context ?? editable)?.ownerDocument.defaultView;

        if (visible) {
          if (
            boxes.length === 1 &&
            visible.left === boxes[0].left &&
            visible.top === boxes[0].top &&
            visible.right === boxes[0].right &&
            visible.bottom === boxes[0].bottom
          ) {
            return boxes[0];
          }

          return toDOMRectReadOnly(visible, view);
        }

        return union && boxes.length > 1
          ? toDOMRectReadOnly(unionRects(boxes), view)
          : (boxes[0] ?? toDOMRectReadOnly(undefined, view));
      },
    };
  }, [
    contextVersion,
    editableRef,
    measure,
    readVisibleBoxes,
    selfScrolls,
    store,
    triggerRebind,
    union,
  ]);

  useIsomorphicLayoutEffect(() => {
    measureRef.current = measure;
    store?.setKeepShown(keepShown);
    store?.sync();

    const { current } = editableRef;

    if (boundEditableRef.current === undefined) {
      boundEditableRef.current = current;

      return;
    }
    if (current !== boundEditableRef.current) {
      boundEditableRef.current = current;
      setSelfScrolls(false);
      if (store) triggerRebind();
    }
  });

  React.useEffect(() => {
    void mountedEditable;

    const editable = editableRef.current;

    if (!anchor) return undefined;
    if (!editable?.isConnected) {
      if (
        editable !== null ||
        typeof document === 'undefined' ||
        !document.body ||
        typeof MutationObserver === 'undefined'
      ) {
        return undefined;
      }

      const mountObserver = new MutationObserver(() => {
        if (editableRef.current?.isConnected) {
          mountObserver.disconnect();
          boundEditableRef.current = editableRef.current;
          triggerRebind();
        }
      });

      mountObserver.observe(document.body, { childList: true, subtree: true });

      return () => mountObserver.disconnect();
    }

    const context = anchor.contextElement;
    const onScroll = context === editable ? () => setSelfScrolls(true) : null;

    if (onScroll) {
      editable.addEventListener('scroll', onScroll, {
        once: true,
        passive: true,
      });
    }

    const view = editable.ownerDocument.defaultView;
    const observer =
      (context !== editable || selfScrolls) && view?.MutationObserver
        ? new view.MutationObserver(() => {
            const nextContext = editable.firstElementChild ?? editable;

            if (nextContext !== context) {
              triggerRebind();
            }
          })
        : null;

    observer?.observe(editable, { childList: true });

    return () => {
      if (onScroll) editable.removeEventListener('scroll', onScroll);
      observer?.disconnect();
    };
  }, [anchor, editableRef, mountedEditable, selfScrolls, triggerRebind]);

  // Focus sits on the body between focusout and focusin, so the hold is
  // checked a frame after either.
  React.useEffect(() => {
    void mountedEditable;

    const editable = editableRef.current;
    const ownerDocument = editable?.ownerDocument;

    if (!store || !editable || !ownerDocument) return undefined;

    const view = ownerDocument.defaultView;
    const root = editable.getRootNode();
    const shadowRoot = view && root instanceof view.ShadowRoot ? root : null;
    const schedule = view?.requestAnimationFrame ?? requestAnimationFrame;
    const cancel = view?.cancelAnimationFrame ?? cancelAnimationFrame;
    let frame = 0;
    const measureClipped = (flush = false) => {
      const currentMeasure = measureRef.current;

      if (!currentMeasure) return false;

      const visibleBoxes = readVisibleBoxes(currentMeasure());
      const visible = union ? unionRects(visibleBoxes) : visibleBoxes[0];

      store.setClipped(!visible, flush);

      return true;
    };
    const onChange = () => {
      cancel(frame);
      frame = schedule(() => {
        if (!measureClipped()) {
          store.sync();
        }
      });
    };
    const onScrollOrResize = () => {
      measureClipped(true);
    };

    ownerDocument.addEventListener('focusin', onChange);
    ownerDocument.addEventListener('focusout', onChange);
    ownerDocument.addEventListener('pointerup', onChange);
    ownerDocument.addEventListener('pointercancel', onChange);
    ownerDocument.addEventListener('scroll', onScrollOrResize, {
      capture: true,
      passive: true,
    });
    view?.addEventListener('scroll', onScrollOrResize, {
      capture: true,
      passive: true,
    });
    view?.addEventListener('resize', onScrollOrResize, { passive: true });
    shadowRoot?.addEventListener('focusin', onChange);
    shadowRoot?.addEventListener('focusout', onChange);
    shadowRoot?.addEventListener('scroll', onScrollOrResize, {
      capture: true,
      passive: true,
    });

    return () => {
      cancel(frame);
      ownerDocument.removeEventListener('focusin', onChange);
      ownerDocument.removeEventListener('focusout', onChange);
      ownerDocument.removeEventListener('pointerup', onChange);
      ownerDocument.removeEventListener('pointercancel', onChange);
      ownerDocument.removeEventListener('scroll', onScrollOrResize, true);
      view?.removeEventListener('scroll', onScrollOrResize, true);
      view?.removeEventListener('resize', onScrollOrResize);
      shadowRoot?.removeEventListener('focusin', onChange);
      shadowRoot?.removeEventListener('focusout', onChange);
      shadowRoot?.removeEventListener('scroll', onScrollOrResize, true);
    };
  }, [editableRef, mountedEditable, readVisibleBoxes, store, union]);

  const hidden = React.useSyncExternalStore(
    store?.subscribe ?? noSubscribe,
    store?.getHidden ?? notHidden,
    notHidden
  );

  useIsomorphicLayoutEffect(() => {
    store?.markCommitted(hidden);
  }, [hidden, store]);

  return { anchor, hidden };
}
