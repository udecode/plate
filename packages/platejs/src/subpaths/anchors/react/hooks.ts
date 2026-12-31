import {
  use,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from 'react';

import {
  type Editor,
  type NodeKey,
  rangeOf,
  selectionOf,
  type Span,
} from '../../../core';
import { selectionRoot } from '../../../core/tree-selection';
import {
  getEditableElement,
  mountedOf,
  resolveCaretRect,
  resolveRangeRect,
} from '../../../dom';
import { ScopeContext } from '../../../react/context';
import {
  cutViewportRect,
  cutViewportRects,
  domRectToViewportRect,
  measureElementOrRangeGeometry,
  measureLineBoxAnchors,
  measureResolvedRangeAnchorGeometry,
  readElementClipRect,
  resolveAnchorElement,
  resolveRangeAnchorTarget,
  setNamedAnchor,
  subscribeNamedAnchors,
  unionViewportRects,
} from './geometry';
import type {
  AnchorGeometry,
  LineBoxAnchors,
  LineBoxAnchorTarget,
  NodeAnchorTarget,
  RangeAnchorGeometry,
  RangeAnchorTarget,
  RangeGeometry,
  RangeRects,
  UseAnchorGeometryOptions,
  ViewportRect,
} from './types';

const useIsomorphicLayoutEffect =
  typeof window !== 'undefined' ? useLayoutEffect : useEffect;

function bindObservers(
  targets: ReadonlyArray<HTMLElement | null>,
  onChange: () => void,
  includeSelection = false
): () => void {
  const valid = targets.filter((t): t is HTMLElement =>
    Boolean(t && t.isConnected)
  );
  const seed = valid[0];
  const doc =
    seed?.ownerDocument ?? (typeof document !== 'undefined' ? document : null);
  const win =
    doc?.defaultView ?? (typeof window !== 'undefined' ? window : null);
  const ac = new AbortController();
  const { signal } = ac;

  win?.addEventListener('resize', onChange, { passive: true, signal });
  win?.addEventListener('scroll', onChange, {
    capture: true,
    passive: true,
    signal,
  });
  if (includeSelection && doc) {
    doc.addEventListener('selectionchange', onChange, { signal });
  }

  let resizeObserver: ResizeObserver | null = null;
  if (win?.ResizeObserver && valid.length > 0) {
    resizeObserver = new win.ResizeObserver(onChange);
    for (const el of valid) resizeObserver.observe(el);
  }

  return () => {
    ac.abort();
    resizeObserver?.disconnect();
  };
}

/** Returns a ref callback registering a DOM element as a named anchor on the editor. */
export function useRegisterAnchor(
  key: NodeKey | string,
  explicitEditor?: Editor | null
): (el: HTMLElement | null) => void {
  const editor = explicitEditor ?? use(ScopeContext)?.editor ?? null;
  return useCallback(
    (el: HTMLElement | null) => {
      if (!editor) return;
      setNamedAnchor(editor, String(key), el);
    },
    [editor, key]
  );
}

/**
 * Measures and subscribes to anchor geometry for a node, element, ref, or named anchor.
 * When passed an `onGeometry` callback, delivers updates imperatively with zero React
 * re-renders and returns a `measureNow` function for synchronous reads.
 */
export function useAnchorGeometryFrame(
  target: NodeAnchorTarget | null | undefined,
  onGeometry: (geometry: AnchorGeometry | null) => void,
  options?: UseAnchorGeometryOptions
): () => AnchorGeometry | null;
export function useAnchorGeometryFrame(
  target?: NodeAnchorTarget | null,
  options?: UseAnchorGeometryOptions
): AnchorGeometry | null;
export function useAnchorGeometryFrame(
  target?: NodeAnchorTarget | null,
  ...rest: unknown[]
): AnchorGeometry | null | (() => AnchorGeometry | null) {
  const onGeometry =
    typeof rest[0] === 'function'
      ? (rest[0] as (geometry: AnchorGeometry | null) => void)
      : undefined;
  const opts = (onGeometry ? rest[1] : rest[0]) as
    | UseAnchorGeometryOptions
    | undefined;
  const editor = opts?.editor ?? use(ScopeContext)?.editor ?? null;
  const containerRef = opts?.containerRef;
  const editableRef = opts?.editableRef;
  const hasCallback = onGeometry !== undefined;

  const callbackRef = useRef(onGeometry);
  const targetRef = useRef(target);
  const measureNowRef = useRef<() => AnchorGeometry | null>(() => null);
  const [value, setValue] = useState<AnchorGeometry | null>(null);

  useIsomorphicLayoutEffect(() => {
    callbackRef.current = onGeometry;
    targetRef.current = target;
  }, [onGeometry, target]);

  useIsomorphicLayoutEffect(() => {
    let rafId: number | null = null;
    const getEditable = () =>
      editableRef?.current ?? (editor ? getEditableElement(editor) : null);
    const getContainer = () => containerRef?.current ?? null;

    const readGeometry = (): AnchorGeometry | null => {
      const editable = getEditable();
      const resolved =
        targetRef.current === undefined
          ? editable
          : resolveAnchorElement(editor, targetRef.current, editable);
      return measureElementOrRangeGeometry(resolved, getContainer());
    };

    const measure = () => {
      rafId = null;
      const next = readGeometry();
      if (hasCallback) callbackRef.current?.(next);
      else setValue(next);
    };

    const schedule = () => {
      if (rafId !== null || typeof requestAnimationFrame === 'undefined') {
        return;
      }
      rafId = requestAnimationFrame(measure);
    };

    measureNowRef.current = readGeometry;
    measure();

    const editable = getEditable();
    const container = getContainer();
    const stopObservers = bindObservers([editable, container], schedule);
    const unsubEditor = editor?.subscribe(schedule);
    const unsubAnchors = editor
      ? subscribeNamedAnchors(editor, schedule)
      : undefined;

    return () => {
      if (rafId !== null && typeof cancelAnimationFrame !== 'undefined') {
        cancelAnimationFrame(rafId);
      }
      measureNowRef.current = () => null;
      stopObservers();
      unsubAnchors?.();
      unsubEditor?.();
    };
  }, [containerRef, editableRef, editor, hasCallback, target]);

  const measureNow = useCallback(() => measureNowRef.current(), []);
  return hasCallback ? measureNow : value;
}

/** Measures and subscribes to per-line visual box geometry for a block target. */
export function useLineBoxAnchors(
  target?: LineBoxAnchorTarget | null,
  options?: UseAnchorGeometryOptions
): LineBoxAnchors | null {
  const editor = options?.editor ?? use(ScopeContext)?.editor ?? null;
  const containerRef = options?.containerRef;
  const editableRef = options?.editableRef;
  const [snapshot, setSnapshot] = useState<LineBoxAnchors | null>(null);

  useEffect(() => {
    let rafId: number | null = null;
    const getEditable = () =>
      editableRef?.current ?? (editor ? getEditableElement(editor) : null);
    const getContainer = () => containerRef?.current ?? null;

    const measure = () => {
      rafId = null;
      if (!target) {
        setSnapshot(null);
        return;
      }
      const next = editor
        ? measureLineBoxAnchors(editor, target, {
            container: getContainer(),
            editable: getEditable(),
          })
        : measureLineBoxAnchors(
            target as HTMLElement | globalThis.Range | null,
            getContainer()
          );
      setSnapshot(next);
    };

    const schedule = () => {
      if (rafId !== null || typeof requestAnimationFrame === 'undefined') {
        return;
      }
      rafId = requestAnimationFrame(measure);
    };

    measure();
    const stopObservers = bindObservers(
      [getEditable(), getContainer()],
      schedule
    );
    const unsubEditor = editor?.subscribe(schedule);
    return () => {
      if (rafId !== null && typeof cancelAnimationFrame !== 'undefined') {
        cancelAnimationFrame(rafId);
      }
      stopObservers();
      unsubEditor?.();
    };
  }, [containerRef, editableRef, editor, target]);

  return snapshot;
}

/** Measures and subscribes to viewport and relative geometry for a range anchor target. */
export function useRangeAnchorGeometry(
  target?: RangeAnchorTarget | Record<string, unknown> | null,
  options?: UseAnchorGeometryOptions
): RangeAnchorGeometry | null {
  const editor = options?.editor ?? use(ScopeContext)?.editor ?? null;
  const containerRef = options?.containerRef;
  const editableRef = options?.editableRef;
  const [geometry, setGeometry] = useState<RangeAnchorGeometry | null>(null);

  useEffect(() => {
    let rafId: number | null = null;
    const getEditable = () =>
      editableRef?.current ?? (editor ? getEditableElement(editor) : null);
    const getContainer = () => containerRef?.current ?? null;

    const measure = () => {
      rafId = null;
      if (!target || !editor) {
        setGeometry(null);
        return;
      }
      const editable = getEditable();
      if (!editable || !editable.isConnected) {
        setGeometry(null);
        return;
      }
      const resolved = resolveRangeAnchorTarget(editor, target);
      if (!resolved) {
        setGeometry(null);
        return;
      }
      setGeometry(
        measureResolvedRangeAnchorGeometry(
          editor,
          editable,
          resolved.range,
          resolved.status,
          getContainer()
        )
      );
    };

    const schedule = () => {
      if (rafId !== null || typeof requestAnimationFrame === 'undefined') {
        return;
      }
      rafId = requestAnimationFrame(measure);
    };

    measure();
    const stopObservers = bindObservers(
      [getEditable(), getContainer()],
      schedule
    );
    const unsubEditor = editor?.subscribe(schedule);
    return () => {
      if (rafId !== null && typeof cancelAnimationFrame !== 'undefined') {
        cancelAnimationFrame(rafId);
      }
      stopObservers();
      unsubEditor?.();
    };
  }, [containerRef, editableRef, editor, target]);

  return geometry;
}

/** The part of an element that shows in the scroll containers around it. */
function readScrolledClipRect(
  element: HTMLElement | null
): ViewportRect | null {
  let clip = readElementClipRect(element);
  let around = element?.parentElement;
  while (clip && around) {
    const { overflowX, overflowY } = getComputedStyle(around);
    if ([overflowX, overflowY].some((flow) => flow && flow !== 'visible')) {
      clip = cutViewportRect(around.getBoundingClientRect(), clip);
    }
    around = around.parentElement;
  }
  return clip;
}

function measureEditorRangeGeometry(
  editor: Editor,
  range: Span,
  clipRect: ViewportRect | null
): RangeGeometry | null {
  const mounted = mountedOf(editor, { root: selectionRoot(range) });
  const rawRects = mounted
    ? mounted.view.rects(range).map(domRectToViewportRect)
    : [];
  const fallback = resolveRangeRect(editor, range);
  const rects: readonly ViewportRect[] = Object.freeze(
    rawRects.length > 0
      ? rawRects
      : fallback
        ? [domRectToViewportRect(fallback)]
        : []
  );
  const boundingRect =
    unionViewportRects(rects) ??
    (fallback ? domRectToViewportRect(fallback) : null);
  if (!boundingRect) return null;

  const focusDom = resolveCaretRect(editor, range.focus);
  const focusRect = focusDom
    ? domRectToViewportRect(focusDom)
    : (rects.at(-1) ?? boundingRect);
  const visibleRects = clipRect ? cutViewportRects(rects, clipRect) : rects;
  const visibleFocusRect =
    clipRect && focusRect ? cutViewportRect(focusRect, clipRect) : focusRect;
  const visibleBounding =
    unionViewportRects(visibleRects) ?? visibleFocusRect ?? null;
  const visible: RangeRects | null = visibleBounding
    ? Object.freeze({
        boundingRect: visibleBounding,
        focusRect: visibleFocusRect,
        rects: visibleRects,
      })
    : null;

  return Object.freeze({
    boundingRect,
    clipRect,
    focusRect,
    rects,
    visible,
  });
}

const selectedRange = (editor: Editor): Span | null =>
  rangeOf(selectionOf(editor));

/** Measures and subscribes to viewport geometry for the current editor selection, or for the range that `read` gives. */
export function useSelectionGeometry(options?: {
  /** Cuts to the scroll containers around the editable too, for what is drawn on top of the page. */
  readonly clipToScroll?: boolean;
  readonly editableRef?: RefObject<HTMLElement | null>;
  readonly editor?: Editor | null;
  /** Keep it stable. Another function measures again. */
  readonly read?: (editor: Editor) => Span | null;
}): RangeGeometry | null {
  const editor = options?.editor ?? use(ScopeContext)?.editor ?? null;
  const {
    clipToScroll = false,
    editableRef,
    read = selectedRange,
  } = options ?? {};
  const [geometry, setGeometry] = useState<RangeGeometry | null>(null);

  useIsomorphicLayoutEffect(() => {
    let rafId: number | null = null;
    const getEditable = () =>
      editableRef?.current ?? (editor ? getEditableElement(editor) : null);

    const measure = () => {
      rafId = null;
      const range = editor && read(editor);
      if (!range) {
        setGeometry(null);
        return;
      }
      const clip = clipToScroll ? readScrolledClipRect : readElementClipRect;
      setGeometry(
        measureEditorRangeGeometry(editor, range, clip(getEditable()))
      );
    };

    const schedule = () => {
      if (rafId !== null || typeof requestAnimationFrame === 'undefined') {
        return;
      }
      rafId = requestAnimationFrame(measure);
    };

    measure();
    const stopObservers = bindObservers([getEditable()], schedule, true);
    const unsubEditor = editor?.subscribe(schedule);
    return () => {
      if (rafId !== null && typeof cancelAnimationFrame !== 'undefined') {
        cancelAnimationFrame(rafId);
      }
      stopObservers();
      unsubEditor?.();
    };
  }, [clipToScroll, editableRef, editor, read]);

  return geometry;
}
