import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type RefObject,
} from 'react';

import {
  type NodeKey,
  type Editor as CoreEditor,
  sameValue,
  type Range,
  pathCompare,
  pathEquals,
  getEditableElement,
  selectionGet,
  toDOMRange,
} from '../../../core';
import {
  isHTMLElementNode,
  getOwnerWindow,
  scheduleOwnerWindowRaf,
  bindGeometryDOMObservers,
  cancelOwnerWindowRaf,
  createViewportRect,
  unionViewportRects,
  type ViewportRect,
  readElementClipRect,
  cutViewportRect,
} from '../../../dom/geometry';
import { useContextOrControllerEditor } from '../../react/controller';
import {
  getOrCreateDomRuntime,
  notifyDomRuntime,
  EDITOR_DOM_RUNTIME,
  useIsomorphicLayoutEffect,
  subscribeOptionalEditor,
  subscribeDomRuntime,
} from '../../react/dom-state';
import {
  measureElementOrRangeGeometry,
  measureLineBoxAnchors,
  resolveAnchorElement,
  isQuoteAnchorTarget,
  isRangeValidInEditor,
  resolveRangeAnchorTarget,
  measureResolvedRangeAnchorGeometry,
  domRectToViewportRect,
} from './geometry';
import type {
  AnchorGeometry,
  UseAnchorGeometryOptions,
  LineBoxAnchorTarget,
  LineBoxAnchors,
  NodeAnchorTarget,
  RangeAnchorTarget,
  RangeAnchorGeometry,
  RangeAnchorStatus,
  RangeGeometry,
  RangeRects,
} from './types';

/** Returns a ref callback registering a DOM element as a named anchor on the editor. */
export function useRegisterAnchor(
  key: NodeKey | string,
  explicitEditor?: CoreEditor | null
): (el: HTMLElement | null) => void {
  const editor = useContextOrControllerEditor(explicitEditor);
  return useCallback(
    (el: HTMLElement | null) => {
      if (!editor) return;
      const runtime = getOrCreateDomRuntime(editor);
      const strKey = String(key);
      if (el) {
        runtime.anchors.set(strKey, el);
      } else {
        runtime.anchors.delete(strKey);
      }
      notifyDomRuntime(editor);
    },
    [editor, key]
  );
}

function resolveAnchorTarget(
  target: NodeAnchorTarget | null | undefined,
  editor: CoreEditor | null,
  editable: HTMLElement | null
): HTMLElement | globalThis.Range | null {
  if (target === undefined) {
    return editable;
  }
  if (target === null) {
    return null;
  }
  return resolveAnchorElement(editor, target, editable);
}

const LISTEN_DOM = 1;

const LISTEN_WINDOW = 2;

const LISTEN_SELECTION = 4;

function useMeasuredGeometry<T>(
  initial: T,
  editor: CoreEditor | null,
  read: (container: HTMLElement | null) => T,
  deps: readonly unknown[],
  flags = 0,
  extraTargetRef?: RefObject<HTMLElement | null>
): T {
  const [value, setValue] = useState<T>(() => {
    if (typeof document === 'undefined') return initial;
    const rt = editor ? EDITOR_DOM_RUNTIME.get(editor) : undefined;
    const mountedEditable = rt?.editableElement ?? null;
    if (!mountedEditable || !mountedEditable.isConnected) return initial;
    return read(rt?.rootElement ?? null);
  });
  useIsomorphicLayoutEffect(() => {
    let stopDomObservers: (() => void) | null = null;
    let observedEditable: HTMLElement | null = null;
    let observedRoot: HTMLElement | null = null;
    let observedExtra: HTMLElement | null = null;
    let scheduledWin: Window | null = null;

    const getOwnerWin = (): Window | null =>
      getOwnerWindow(observedEditable ?? observedRoot ?? observedExtra);

    const scheduleMeasure = () => {
      const win = getOwnerWin();
      scheduledWin = win;
      scheduleOwnerWindowRaf(win, measure);
    };

    const syncObservers = () => {
      if (!(flags & (LISTEN_WINDOW | LISTEN_SELECTION))) return;
      const rt = editor ? EDITOR_DOM_RUNTIME.get(editor) : undefined;
      const nextEditable = rt?.editableElement ?? null;
      const nextRoot = rt?.rootElement ?? null;
      const nextExtra = extraTargetRef?.current ?? null;
      if (
        stopDomObservers &&
        nextEditable === observedEditable &&
        nextRoot === observedRoot &&
        nextExtra === observedExtra
      ) {
        return;
      }
      stopDomObservers?.();
      stopDomObservers = null;
      observedEditable = nextEditable;
      observedRoot = nextRoot;
      observedExtra = nextExtra;

      const seed = nextEditable ?? nextRoot ?? nextExtra;
      const wantWindow = Boolean(flags & LISTEN_WINDOW);
      const wantSelection = Boolean(flags & LISTEN_SELECTION);
      if (seed && wantWindow) {
        stopDomObservers = bindGeometryDOMObservers({
          container: nextRoot,
          editable: nextEditable,
          extraTargets: nextExtra ? [nextExtra] : undefined,
          includeSelection: wantSelection,
          onChange: scheduleMeasure,
          onSelectionChange: measure,
        });
      } else if (wantSelection) {
        stopDomObservers = bindGeometryDOMObservers({
          fallbackDocument:
            seed?.ownerDocument ??
            (typeof document !== 'undefined' ? document : null),
          includeSelection: true,
          onChange: measure,
          onSelectionChange: measure,
        });
      }
    };

    const measure = () => {
      syncObservers();
      const next = read(
        editor ? (EDITOR_DOM_RUNTIME.get(editor)?.rootElement ?? null) : null
      );
      setValue((prev) => (sameValue(prev, next) ? prev : next));
    };

    measure();
    const unsubEditor = subscribeOptionalEditor(editor, measure);
    const unsubDom =
      flags & (LISTEN_DOM | LISTEN_WINDOW)
        ? subscribeDomRuntime(editor, measure)
        : undefined;
    return () => {
      if (scheduledWin) cancelOwnerWindowRaf(scheduledWin, measure);
      stopDomObservers?.();
      unsubDom?.();
      unsubEditor();
    };
  }, deps);
  return value;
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
  const editor = useContextOrControllerEditor(
    opts?.editor as CoreEditor | null | undefined
  );
  const containerRef = opts?.containerRef;
  const editableRef = opts?.editableRef;
  const hasCallback = onGeometry !== undefined;

  const callbackRef = useRef(onGeometry);
  const targetRef = useRef(target);
  const lastGeometryRef = useRef<AnchorGeometry | null>(null);
  const measureNowRef = useRef<() => AnchorGeometry | null>(() => null);
  const [value, setValue] = useState<AnchorGeometry | null>(null);

  useIsomorphicLayoutEffect(() => {
    callbackRef.current = onGeometry;
    targetRef.current = target;
  }, [onGeometry, target]);

  const targetKind =
    target && typeof target === 'object' && 'kind' in target
      ? target.kind
      : null;
  const targetId =
    target && typeof target === 'object' && 'id' in target ? target.id : null;
  const targetKey =
    target && typeof target === 'object' && 'key' in target ? target.key : null;
  const targetPath =
    target && typeof target === 'object' && 'path' in target
      ? target.path.join(',')
      : null;
  const targetRoot =
    target && typeof target === 'object' && 'root' in target
      ? (target.root ?? null)
      : null;
  const targetElement =
    target && typeof target === 'object' && 'element' in target
      ? target.element
      : target && typeof target === 'object' && 'current' in target
        ? target
        : targetKind
          ? null
          : target;

  useIsomorphicLayoutEffect(() => {
    let disposed = false;
    let stopObservers: (() => void) | null = null;
    let observedEditable: HTMLElement | null = null;
    let observedContainer: HTMLElement | null = null;
    let observedTarget: HTMLElement | null = null;
    let scheduledWin: Window | null = null;

    const getEditable = () =>
      editableRef?.current ??
      (editor
        ? (EDITOR_DOM_RUNTIME.get(editor)?.editableElement ??
          getEditableElement(editor) ??
          null)
        : null);

    const getContainer = () =>
      containerRef?.current ??
      (editor ? (EDITOR_DOM_RUNTIME.get(editor)?.rootElement ?? null) : null);

    const readGeometry = (): AnchorGeometry | null => {
      const editable = getEditable();
      const resolved = resolveAnchorTarget(targetRef.current, editor, editable);
      const container = getContainer();
      return measureElementOrRangeGeometry(resolved, container);
    };

    const syncObservers = () => {
      const nextEditable = getEditable();
      const nextContainer = getContainer();
      const resolved = resolveAnchorTarget(
        targetRef.current,
        editor,
        nextEditable
      );
      const nextTarget = isHTMLElementNode(resolved) ? resolved : null;
      if (
        stopObservers &&
        nextEditable === observedEditable &&
        nextContainer === observedContainer &&
        nextTarget === observedTarget
      ) {
        return;
      }
      stopObservers?.();
      stopObservers = null;
      observedEditable = nextEditable;
      observedContainer = nextContainer;
      observedTarget = nextTarget;
      if (nextEditable || nextContainer || nextTarget) {
        stopObservers = bindGeometryDOMObservers({
          container: nextContainer,
          editable: nextEditable,
          extraTargets: nextTarget ? [nextTarget] : undefined,
          includeMutations: true,
          onChange: scheduleMeasure,
        });
      }
    };

    const measure = (): AnchorGeometry | null => {
      if (disposed) return lastGeometryRef.current;
      syncObservers();
      const next = readGeometry();
      const changed = !sameValue(lastGeometryRef.current, next);
      lastGeometryRef.current = next;
      if (hasCallback) {
        if (changed) callbackRef.current?.(next);
      } else if (changed) {
        setValue(next);
      }
      return next;
    };

    const scheduleMeasure = () => {
      if (disposed) return;
      const win = getOwnerWindow(
        observedEditable ?? observedContainer ?? observedTarget
      );
      scheduledWin = win;
      scheduleOwnerWindowRaf(win, measure);
    };

    measureNowRef.current = () => {
      const next = readGeometry();
      lastGeometryRef.current = next;
      return next;
    };

    syncObservers();
    const initial = readGeometry();
    lastGeometryRef.current = initial;
    if (hasCallback) {
      callbackRef.current?.(initial);
    } else {
      setValue((prev) => (sameValue(prev, initial) ? prev : initial));
    }

    const unsubEditor = subscribeOptionalEditor(editor, scheduleMeasure);
    const unsubDom = subscribeDomRuntime(editor, () => {
      syncObservers();
      scheduleMeasure();
    });

    return () => {
      disposed = true;
      measureNowRef.current = () => null;
      if (scheduledWin) cancelOwnerWindowRaf(scheduledWin, measure);
      stopObservers?.();
      unsubDom();
      unsubEditor();
    };
  }, [
    containerRef,
    editableRef,
    editor,
    hasCallback,
    targetElement,
    targetId,
    targetKey,
    targetKind,
    targetPath,
    targetRoot,
  ]);

  const measureNow = useCallback(() => measureNowRef.current(), []);
  return hasCallback ? measureNow : value;
}

/** Measures and subscribes to per-line visual box geometry for a block target. */
export function useLineBoxAnchors(
  target?: LineBoxAnchorTarget | null,
  options?: UseAnchorGeometryOptions
): LineBoxAnchors | null {
  const editor = useContextOrControllerEditor(
    options?.editor as CoreEditor | null | undefined
  );
  const containerRef = options?.containerRef;
  const editableRef = options?.editableRef;
  const [snapshot, setSnapshot] = useState<LineBoxAnchors | null>(null);

  useEffect(() => {
    let disposed = false;
    let scheduledWin: Window | null = null;
    let stopObservers: (() => void) | null = null;
    let observedEditable: HTMLElement | null = null;
    let observedContainer: HTMLElement | null = null;

    const getEditable = () =>
      editableRef?.current ??
      (editor
        ? (EDITOR_DOM_RUNTIME.get(editor)?.editableElement ??
          getEditableElement(editor) ??
          null)
        : null);
    const getContainer = () => containerRef?.current ?? null;

    const runMeasure = () => {
      if (disposed) return;
      syncObservers();
      if (!target) {
        setSnapshot(null);
        return;
      }
      const editable = getEditable();
      const container = getContainer();
      const next = editor
        ? measureLineBoxAnchors(editor, target, {
            container,
            editable,
          })
        : measureLineBoxAnchors(
            target as HTMLElement | globalThis.Range | null,
            container
          );
      setSnapshot((prev) => (sameValue(prev, next) ? prev : next));
    };

    const scheduleMeasure = () => {
      if (disposed) return;
      const win = getOwnerWindow(observedEditable ?? observedContainer);
      scheduledWin = win;
      scheduleOwnerWindowRaf(win, runMeasure);
    };

    const syncObservers = () => {
      const nextEditable = getEditable();
      const nextContainer = getContainer();
      if (
        nextEditable === observedEditable &&
        nextContainer === observedContainer
      ) {
        return;
      }
      stopObservers?.();
      stopObservers = null;
      observedEditable = nextEditable;
      observedContainer = nextContainer;
      if (nextEditable || nextContainer) {
        stopObservers = bindGeometryDOMObservers({
          container: nextContainer,
          editable: nextEditable,
          includeMutations: true,
          onChange: scheduleMeasure,
        });
      }
    };

    runMeasure();
    const unsubDom = subscribeDomRuntime(editor, () => {
      syncObservers();
      scheduleMeasure();
    });
    const unsubEditor = subscribeOptionalEditor(editor, scheduleMeasure);
    return () => {
      disposed = true;
      if (scheduledWin) cancelOwnerWindowRaf(scheduledWin, runMeasure);
      stopObservers?.();
      unsubDom();
      unsubEditor();
    };
  }, [containerRef, editableRef, editor, target]);

  return snapshot;
}

/** Measures and subscribes to viewport and relative geometry for a range anchor target. */
export function useRangeAnchorGeometry(
  target?: RangeAnchorTarget | Record<string, unknown> | null,
  options?: UseAnchorGeometryOptions
): RangeAnchorGeometry | null {
  const editor = useContextOrControllerEditor(
    options?.editor as CoreEditor | null | undefined
  );
  const containerRef = options?.containerRef;
  const editableRef = options?.editableRef;
  const [geometry, setGeometry] = useState<RangeAnchorGeometry | null>(null);

  useEffect(() => {
    let disposed = false;
    let scheduledWin: Window | null = null;
    let stopObservers: (() => void) | null = null;
    let observedEditable: HTMLElement | null = null;
    let observedContainer: HTMLElement | null = null;
    let cachedQuoteAnchor: {
      readonly release?: () => void;
      readonly resolve: (ed?: any) => Range | null;
    } | null = null;
    let cachedQuoteStatus: RangeAnchorStatus = 'exact';

    const releaseQuoteAnchor = () => {
      cachedQuoteAnchor?.release?.();
      cachedQuoteAnchor = null;
      cachedQuoteStatus = 'exact';
    };

    const getEditable = () =>
      editableRef?.current ??
      (editor
        ? (EDITOR_DOM_RUNTIME.get(editor)?.editableElement ??
          getEditableElement(editor) ??
          null)
        : null);
    const getContainer = () => containerRef?.current ?? null;

    const resolveWithCache = (
      ed: CoreEditor,
      rawTarget: RangeAnchorTarget | Record<string, unknown>
    ): Readonly<{ range: Range; status: RangeAnchorStatus }> | null => {
      if (isQuoteAnchorTarget(rawTarget)) {
        if (cachedQuoteAnchor) {
          try {
            const live = cachedQuoteAnchor.resolve(ed);
            if (live && isRangeValidInEditor(ed, live)) {
              return { range: live, status: cachedQuoteStatus };
            }
          } catch {
            // fall through to re-relocate
          }
          releaseQuoteAnchor();
        }
        const relocated = resolveRangeAnchorTarget(ed, rawTarget);
        if (!relocated) return null;
        if (
          typeof (ed as { readonly anchor?: unknown }).anchor === 'function'
        ) {
          try {
            cachedQuoteAnchor = (
              ed as {
                readonly anchor: (
                  r: Range,
                  opts: { association: 'inward'; deletion: 'drop' }
                ) => {
                  readonly release?: () => void;
                  readonly resolve: (e?: any) => Range | null;
                };
              }
            ).anchor(relocated.range, {
              association: 'inward',
              deletion: 'drop',
            });
            cachedQuoteStatus = relocated.status;
          } catch {
            cachedQuoteAnchor = null;
          }
        }
        return relocated;
      }
      return resolveRangeAnchorTarget(ed, rawTarget);
    };

    const runMeasure = () => {
      if (disposed) return;
      syncObservers();
      if (!target || !editor) {
        setGeometry(null);
        return;
      }
      const editable = getEditable();
      if (!editable || !editable.isConnected) {
        setGeometry(null);
        return;
      }
      const resolved = resolveWithCache(editor, target);
      if (!resolved) {
        setGeometry(null);
        return;
      }
      const next = measureResolvedRangeAnchorGeometry(
        editor,
        editable,
        resolved.range,
        resolved.status,
        getContainer()
      );
      setGeometry((prev) => (sameValue(prev, next) ? prev : next));
    };

    const scheduleMeasure = () => {
      if (disposed) return;
      const win = getOwnerWindow(observedEditable ?? observedContainer);
      scheduledWin = win;
      scheduleOwnerWindowRaf(win, runMeasure);
    };

    const syncObservers = () => {
      const nextEditable = getEditable();
      const nextContainer = getContainer();
      if (
        nextEditable === observedEditable &&
        nextContainer === observedContainer
      ) {
        return;
      }
      stopObservers?.();
      stopObservers = null;
      observedEditable = nextEditable;
      observedContainer = nextContainer;
      if (nextEditable || nextContainer) {
        stopObservers = bindGeometryDOMObservers({
          container: nextContainer,
          editable: nextEditable,
          includeMutations: true,
          onChange: scheduleMeasure,
        });
      }
    };

    runMeasure();
    const unsubDom = subscribeDomRuntime(editor, () => {
      syncObservers();
      scheduleMeasure();
    });
    const unsubEditor = subscribeOptionalEditor(editor, scheduleMeasure);
    return () => {
      disposed = true;
      if (scheduledWin) cancelOwnerWindowRaf(scheduledWin, runMeasure);
      stopObservers?.();
      releaseQuoteAnchor();
      unsubDom();
      unsubEditor();
    };
  }, [containerRef, editableRef, editor, target]);

  return geometry;
}

function measureDOMRangeGeometry(
  domRange: globalThis.Range,
  editable: HTMLElement | null,
  backward = false
): RangeGeometry | null {
  const rawList =
    typeof domRange.getClientRects === 'function'
      ? Array.from(domRange.getClientRects(), domRectToViewportRect)
      : [];
  const usableRects = domRange.collapsed
    ? rawList.filter((r) => r.height > 0 || r.width > 0)
    : rawList.filter((r) => r.width > 0 && r.height > 0);
  const rawBounding = domRectToViewportRect(domRange.getBoundingClientRect());
  let rects =
    usableRects.length > 0
      ? usableRects
      : rawBounding.width > 0 || rawBounding.height > 0
        ? [rawBounding]
        : [];
  if (rects.length === 0 && domRange.collapsed) {
    const startNode = domRange.startContainer;
    const candidates: Element[] = [];
    if (startNode.nodeType === 1) {
      const containerEl = startNode as Element;
      const childAtOffset =
        containerEl.childNodes[domRange.startOffset] ?? null;
      if (childAtOffset && childAtOffset.nodeType === 1) {
        candidates.push(childAtOffset as Element);
      }
      const brOrZws = containerEl.querySelector('br, [data-editor-zero-width]');
      if (brOrZws) candidates.push(brOrZws);
      candidates.push(containerEl);
    } else if (startNode.parentElement) {
      candidates.push(startNode.parentElement);
      const blockParent = startNode.parentElement.closest(
        '[data-editor-node="element"]'
      );
      if (blockParent && blockParent !== startNode.parentElement) {
        const brOrZws = blockParent.querySelector(
          'br, [data-editor-zero-width]'
        );
        if (brOrZws) candidates.push(brOrZws);
        candidates.push(blockParent);
      }
    }
    for (const hostEl of candidates) {
      if (typeof hostEl.getBoundingClientRect !== 'function') continue;
      const r = hostEl.getBoundingClientRect();
      if (r.height > 0 || r.width > 0 || r.top !== 0 || r.left !== 0) {
        const h = Math.max(1, r.height || 18);
        rects = [createViewportRect(r.left, r.top, r.left, r.top + h)];
        break;
      }
    }
  }
  const boundingRect = unionViewportRects(rects) ?? rawBounding;
  if (
    rects.length === 0 &&
    boundingRect.width === 0 &&
    boundingRect.height === 0
  ) {
    return null;
  }
  let focusRect: ViewportRect | null = null;
  try {
    const collapsed = domRange.cloneRange();
    collapsed.collapse(backward);
    const fRaw = domRectToViewportRect(collapsed.getBoundingClientRect());
    if (fRaw.height > 0 || fRaw.width > 0) {
      focusRect = fRaw;
    }
  } catch {
    // ignore focus collapse errors
  }
  if (!focusRect) {
    focusRect = (backward ? rects[0] : rects.at(-1)) ?? boundingRect;
  }
  const clipRect = readElementClipRect(editable);
  const visibleRects: ViewportRect[] = [];
  if (clipRect) {
    for (const r of rects) {
      const cut = cutViewportRect(r, clipRect);
      if (cut) visibleRects.push(cut);
    }
  }
  const visibleFocusRect =
    clipRect && focusRect ? cutViewportRect(focusRect, clipRect) : null;
  const visibleBounding = unionViewportRects(visibleRects) ?? visibleFocusRect;
  const frozenRects = Object.freeze(rects);
  const visible: RangeRects | null = visibleBounding
    ? Object.freeze({
        boundingRect: visibleBounding,
        focusRect: visibleFocusRect,
        rects: Object.freeze(visibleRects),
      })
    : null;
  return Object.freeze({
    boundingRect,
    clipRect,
    focusRect,
    rects: frozenRects,
    visible,
  });
}

/** Measures and subscribes to viewport geometry for the current editor selection. */
export function useSelectionGeometry(options?: {
  readonly editableRef?: RefObject<HTMLElement | null>;
  readonly [key: string]: unknown;
}): RangeGeometry | null {
  const editor = useContextOrControllerEditor();
  const editableRef = options?.editableRef;
  return useMeasuredGeometry<RangeGeometry | null>(
    null,
    editor,
    () => {
      const editable =
        editableRef?.current ??
        (editor
          ? (EDITOR_DOM_RUNTIME.get(editor)?.editableElement ?? null)
          : null);
      const sel = editor ? selectionGet(editor) : undefined;
      if (sel?.kind === 'text' && editor) {
        const backward =
          pathCompare(sel.anchor.path, sel.focus.path) > 0 ||
          (pathEquals(sel.anchor.path, sel.focus.path) &&
            sel.anchor.offset > sel.focus.offset);
        const domRange = toDOMRange(editor, sel);
        if (
          domRange &&
          (!editable || editable.contains(domRange.commonAncestorContainer))
        ) {
          return measureDOMRangeGeometry(domRange, editable, backward);
        }
      }
      const doc =
        editable?.ownerDocument ??
        (typeof document !== 'undefined' ? document : null);
      const domSel = doc?.getSelection?.() ?? null;
      if (
        doc &&
        domSel &&
        domSel.rangeCount > 0 &&
        domSel.anchorNode &&
        domSel.focusNode &&
        (!editable ||
          (editable.contains(domSel.anchorNode) &&
            editable.contains(domSel.focusNode)))
      ) {
        const detached = doc.createRange();
        const trySet = (a: Node, ao: number, b: Node, bo: number) => {
          try {
            detached.setStart(a, ao);
            detached.setEnd(b, bo);
            return true;
          } catch {
            return false;
          }
        };
        if (
          trySet(
            domSel.anchorNode,
            domSel.anchorOffset,
            domSel.focusNode,
            domSel.focusOffset
          )
        ) {
          return measureDOMRangeGeometry(detached, editable, false);
        }
        if (
          trySet(
            domSel.focusNode,
            domSel.focusOffset,
            domSel.anchorNode,
            domSel.anchorOffset
          )
        ) {
          return measureDOMRangeGeometry(detached, editable, true);
        }
      }
      return null;
    },
    [editableRef, editor],
    LISTEN_DOM | LISTEN_WINDOW | LISTEN_SELECTION,
    editableRef
  );
}
