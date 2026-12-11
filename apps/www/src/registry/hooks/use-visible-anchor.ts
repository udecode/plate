'use client';

import {
  type ViewportRect,
  useEditableClip,
  useEditor,
  useEditorEditableElement,
  useIsomorphicLayoutEffect,
} from 'platejs/react';
import * as React from 'react';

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
    x: left,
    y: top,
  };
}

function toDOMRectReadOnly(
  rect: ViewportRect | undefined,
  view: (Window & typeof globalThis) | null | undefined
): DOMRectReadOnly {
  if (!rect) return EMPTY_RECT;

  const Rect = view?.DOMRectReadOnly ?? globalThis.DOMRectReadOnly;

  if (Rect?.fromRect) {
    return Rect.fromRect(rect);
  }

  return {
    ...rect,
    toJSON: () => ({ ...rect }),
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
  const mountedEditable = useEditorEditableElement(editor);
  const clip = useEditableClip({ editableRef });
  const [contextVersion, setContextVersion] = React.useState(0);
  const [selfScrolls, setSelfScrolls] = React.useState(false);
  const boundEditableRef = React.useRef<HTMLElement | null | undefined>(
    undefined
  );
  const triggerRebind = React.useCallback(
    () => setContextVersion((version) => version + 1),
    []
  );

  const store = React.useMemo(() => {
    if (!measure) return null;

    let clipped = false;
    let hidden = false;
    let held: (() => boolean) | undefined;
    const listeners = new Set<() => void>();
    const sync = () => {
      const next = clipped && !held?.();

      if (next === hidden) return;

      hidden = next;

      for (const listener of listeners) listener();
    };

    return {
      getHidden: () => hidden,
      setClipped: (next: boolean) => {
        clipped = next;
        sync();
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
  }, [measure]);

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
        const visibleBoxes = clip(boxes);
        const visible = union ? unionRects(visibleBoxes) : visibleBoxes[0];

        store.setClipped(!visible);

        const view = (context ?? editable)?.ownerDocument.defaultView;

        return visible
          ? toDOMRectReadOnly(visible, view)
          : union && boxes.length > 1
            ? toDOMRectReadOnly(unionRects(boxes), view)
            : (boxes[0] ?? toDOMRectReadOnly(undefined, view));
      },
    };
  }, [
    clip,
    contextVersion,
    editableRef,
    measure,
    selfScrolls,
    store,
    triggerRebind,
    union,
  ]);

  useIsomorphicLayoutEffect(() => {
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

    if (!anchor || !editable?.isConnected) return undefined;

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
    const onChange = () => {
      cancel(frame);
      frame = schedule(store.sync);
    };

    ownerDocument.addEventListener('focusin', onChange);
    ownerDocument.addEventListener('focusout', onChange);
    ownerDocument.addEventListener('pointerup', onChange);
    ownerDocument.addEventListener('pointercancel', onChange);
    shadowRoot?.addEventListener('focusin', onChange);
    shadowRoot?.addEventListener('focusout', onChange);

    return () => {
      cancel(frame);
      ownerDocument.removeEventListener('focusin', onChange);
      ownerDocument.removeEventListener('focusout', onChange);
      ownerDocument.removeEventListener('pointerup', onChange);
      ownerDocument.removeEventListener('pointercancel', onChange);
      shadowRoot?.removeEventListener('focusin', onChange);
      shadowRoot?.removeEventListener('focusout', onChange);
    };
  }, [anchor, editableRef, mountedEditable, store]);

  const hidden = React.useSyncExternalStore(
    store?.subscribe ?? noSubscribe,
    store?.getHidden ?? notHidden,
    notHidden
  );

  return { anchor, hidden };
}
