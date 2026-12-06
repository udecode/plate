import {
  type Anchor,
  type Editor,
  type NamedRootKey,
  PathApi,
  type Range,
  RangeApi,
  type ReadonlyAnchor,
  relocateTextQuoteAnchor,
  type TextQuoteAnchor,
} from '..';
import {
  type EditorRuntimeCarrier,
  getEditorRuntimeOwner,
  getEditorRuntimeRoot,
} from '../core/editor-runtime';
import { subscribeEditorViewState } from '../core/public-state';
import { subscribeShownViewUse } from '../core/root-target';
import {
  createViewportRect,
  EDITOR_TO_ELEMENT,
  type ViewportRect,
} from '../dom/internal';
import { subscribeEditorDOMScope } from '../dom/plugin/dom-editor';
import { findDOMRootRuntime } from '../dom/plugin/dom-root-runtime';
import {
  type AnchorGeometryOptions,
  isNumberWithin,
  isRectWithin,
  readCumulativeScroll,
  resolveViewAndEditable,
} from './anchor-geometry';
import {
  createGeometryFrameReadCache,
  enqueueGeometryBatchTask,
  type GeometryFrameReadCache,
  projectViewportRectToContainer,
} from './geometry-frame.internal';
import {
  cutRect,
  cutRects,
  isRangeDOMKept,
  isRangeVirtualized,
  keepRangeDOM,
  type KeptRangeDOM,
  measureRangeDOM,
  type RangeDOM,
  resolveRangeDOM,
  toViewportRect,
  unionRects,
} from './range-geometry';
import {
  getHeightMapAnchorHost,
  subscribeHeightMapAnchorHost,
} from './viewport-bridge';

/** Target describing a live range, live `Anchor<Range>`, or serializable `TextQuoteAnchor`. */
export type RangeAnchorTarget =
  | Readonly<{ kind: 'range'; range: Range }>
  | Readonly<{ anchor: ReadonlyAnchor<Range>; kind: 'anchor' }>
  | Readonly<{
      kind: 'quote';
      maxErrorRatio?: number;
      quote: TextQuoteAnchor;
    }>;

/** Match fidelity of a resolved `RangeAnchorGeometry`. */
export type RangeAnchorStatus = 'exact' | 'fuzzy';

/**
 * Scale-normalized, clip-aware DOM geometry for one text range anchor,
 * including off-screen `#17` `HeightMap` block estimation (`estimated: true`).
 *
 * Canonical origin for `RelativeAnchorOffset` (`{ textAnchor, dx, dy }`) is
 * `relativeRects[0]` top-left (falling back to `relativeRect` top-left) in
 * unscaled container padding-box pixels.
 */
export type RangeAnchorGeometry = Readonly<{
  clipRect: ViewportRect | null;
  containerScaleX: number | null;
  containerScaleY: number | null;
  /** True when synthesized from unmounted virtualized HeightMap top-level blocks instead of live DOM ranges. */
  estimated: boolean;
  focusRect: ViewportRect | null;
  rects: readonly ViewportRect[];
  relativeRect: ViewportRect | null;
  relativeRects: readonly ViewportRect[] | null;
  resolvedRange: Range;
  scrollLeft: number;
  scrollTop: number;
  status: RangeAnchorStatus;
  viewportRect: ViewportRect;
  visible: boolean;
  visibleRect: ViewportRect | null;
  visibleRects: readonly ViewportRect[];
}>;

/** Imperative subscription controller for one anchored range's geometry. */
export type RangeAnchorGeometryOwner = Readonly<{
  activate: () => () => void;
  getServerSnapshot: () => null;
  getSnapshot: () => RangeAnchorGeometry | null;
  measureNow: () => RangeAnchorGeometry | null;
  refresh: () => void;
  subscribe: (
    listener: (geometry: RangeAnchorGeometry | null) => void
  ) => () => void;
}>;

type RangeAnchorGeometryOwnerInternal = RangeAnchorGeometryOwner &
  Readonly<{
    reconcile: (target: RangeAnchorTarget | null, epsilon: number) => void;
  }>;

const DEFAULT_EPSILON = 0.0005;

const validateEpsilon = (value: number | undefined): number => {
  const resolved = value ?? DEFAULT_EPSILON;

  if (
    typeof resolved !== 'number' ||
    !Number.isFinite(resolved) ||
    resolved < 0
  ) {
    throw new RangeError(
      'Anchor geometry epsilon must be a non-negative finite number.'
    );
  }

  return resolved;
};

const arePointsEqual = (left: Range['anchor'], right: Range['anchor']) =>
  left.offset === right.offset &&
  left.root === right.root &&
  PathApi.equals(left.path, right.path);

const areRangesEqual = (left: Range, right: Range) =>
  arePointsEqual(left.anchor, right.anchor) &&
  arePointsEqual(left.focus, right.focus);

const areTextQuoteAnchorsEqual = (
  left: TextQuoteAnchor,
  right: TextQuoteAnchor
): boolean => {
  if (left === right) return true;
  if (
    left.root !== right.root ||
    left.quote.exact !== right.quote.exact ||
    left.quote.prefix !== right.quote.prefix ||
    left.quote.suffix !== right.quote.suffix
  ) {
    return false;
  }

  const lh = left.hint;
  const rh = right.hint;

  if (lh === rh) return true;
  if (!lh || !rh) return false;

  if (
    lh.start.elementId !== rh.start.elementId ||
    lh.start.offset !== rh.start.offset
  ) {
    return false;
  }

  if (lh.end === rh.end) return true;
  if (!lh.end || !rh.end) return false;

  return (
    lh.end.elementId === rh.end.elementId && lh.end.offset === rh.end.offset
  );
};

export const areRangeAnchorTargetsEqual = (
  left: RangeAnchorTarget | null,
  right: RangeAnchorTarget | null
): boolean => {
  if (left === right) return true;
  if (!left || !right || left.kind !== right.kind) return false;

  if (left.kind === 'range' && right.kind === 'range') {
    return areRangesEqual(left.range, right.range);
  }
  if (left.kind === 'anchor' && right.kind === 'anchor') {
    return left.anchor === right.anchor;
  }
  if (left.kind === 'quote' && right.kind === 'quote') {
    return (
      left.maxErrorRatio === right.maxErrorRatio &&
      areTextQuoteAnchorsEqual(left.quote, right.quote)
    );
  }

  return false;
};

const isRectListWithin = (
  left: readonly ViewportRect[] | null,
  right: readonly ViewportRect[] | null,
  epsilon: number
): boolean => {
  if (left === right) return true;
  if (!left || !right || left.length !== right.length) return false;

  for (let i = 0; i < left.length; i += 1) {
    if (!isRectWithin(left[i] ?? null, right[i] ?? null, epsilon)) {
      return false;
    }
  }

  return true;
};

const isRangeAnchorGeometryEqual = (
  left: RangeAnchorGeometry | null,
  right: RangeAnchorGeometry | null,
  epsilon: number
): boolean => {
  if (left === right) return true;
  if (!left || !right) return false;

  return (
    left.visible === right.visible &&
    left.estimated === right.estimated &&
    left.status === right.status &&
    areRangesEqual(left.resolvedRange, right.resolvedRange) &&
    isNumberWithin(left.containerScaleX, right.containerScaleX, epsilon) &&
    isNumberWithin(left.containerScaleY, right.containerScaleY, epsilon) &&
    isNumberWithin(left.scrollLeft, right.scrollLeft, epsilon) &&
    isNumberWithin(left.scrollTop, right.scrollTop, epsilon) &&
    isRectWithin(left.viewportRect, right.viewportRect, epsilon) &&
    isRectWithin(left.focusRect, right.focusRect, epsilon) &&
    isRectWithin(left.relativeRect, right.relativeRect, epsilon) &&
    isRectWithin(left.clipRect, right.clipRect, epsilon) &&
    isRectWithin(left.visibleRect, right.visibleRect, epsilon) &&
    isRectListWithin(left.rects, right.rects, epsilon) &&
    isRectListWithin(left.relativeRects, right.relativeRects, epsilon) &&
    isRectListWithin(left.visibleRects, right.visibleRects, epsilon)
  );
};

const isRangeSpanVirtualized = (
  view: Editor,
  editable: HTMLElement,
  range: Range
): boolean => {
  if (isRangeVirtualized(view, editable, range)) return true;

  const runtime = findDOMRootRuntime(editable);

  if (!runtime || runtime.editor !== view) return false;

  const [start, end] = RangeApi.edges(range);
  const startTop = start.path[0];
  const endTop = end.path[0];

  if (typeof startTop !== 'number' || typeof endTop !== 'number') return false;
  if (endTop - startTop <= 1) return false;

  // Mounted endpoints can enclose unmounted middle blocks under virtualization.
  for (const boundary of runtime.domCoverage.getBoundaries()) {
    if (boundary.state !== 'virtualized') continue;

    for (const covered of boundary.coveredPathRanges) {
      const a0 = covered.anchor[0];
      const f0 = covered.focus[0];

      if (typeof a0 !== 'number' || typeof f0 !== 'number') continue;

      const lo = Math.min(a0, f0);
      const hi = Math.max(a0, f0);

      if (hi > startTop && lo < endTop) return true;
    }
  }

  return false;
};

const measureVirtualizedRangeGeometry = (
  editable: HTMLElement,
  range: Range,
  status: RangeAnchorStatus,
  container: HTMLElement | null,
  explicitClipRect: ViewportRect | null | undefined,
  cache: GeometryFrameReadCache
): RangeAnchorGeometry | null => {
  const host = getHeightMapAnchorHost(editable);

  if (!host) return null;

  const [start, end] = RangeApi.edges(range);
  const startTop = start.path[0];
  const endTop = end.path[0];

  if (typeof startTop !== 'number' || typeof endTop !== 'number') return null;

  const editableFrame = cache.getContainerFrame(editable);
  const editableViewport =
    editableFrame?.rect ?? toViewportRect(editable.getBoundingClientRect());
  const scaleX = editableFrame?.scaleX ?? 1;
  const scaleY = editableFrame?.scaleY ?? 1;
  const editableClientLeft = editableFrame?.clientLeft ?? editable.clientLeft;
  const editableClientTop = editableFrame?.clientTop ?? editable.clientTop;

  const rects: ViewportRect[] = [];

  for (let idx = startTop; idx <= endTop; idx += 1) {
    const blockRect = host.getBlockRect(idx);

    if (!blockRect) continue;

    const left =
      editableViewport.left + (editableClientLeft + blockRect.left) * scaleX;
    const top =
      editableViewport.top + (editableClientTop + blockRect.top) * scaleY;

    rects.push(
      createViewportRect(
        left,
        top,
        left + blockRect.width * scaleX,
        top + blockRect.height * scaleY
      )
    );
  }

  const viewportRect = unionRects(rects);

  if (!viewportRect) return null;

  let containerScaleX: number | null = 1;
  let containerScaleY: number | null = 1;
  let relativeRect: ViewportRect | null = viewportRect;
  let relativeRects: readonly ViewportRect[] | null = rects;

  if (container) {
    const frame = cache.getContainerFrame(container);

    if (!frame) {
      containerScaleX = null;
      containerScaleY = null;
      relativeRect = null;
      relativeRects = null;
    } else {
      containerScaleX = frame.scaleX;
      containerScaleY = frame.scaleY;
      relativeRect = projectViewportRectToContainer(viewportRect, frame);
      relativeRects = Object.freeze(
        rects.map((r) => projectViewportRectToContainer(r, frame) ?? r)
      );
    }
  }

  const { scrollLeft, scrollTop } = readCumulativeScroll(editable, container);
  let clipRect: ViewportRect | null;
  let visibleRects: ViewportRect[];
  let visibleRect: ViewportRect | null;

  if (explicitClipRect !== undefined) {
    clipRect = explicitClipRect;
    visibleRects = clipRect ? cutRects(rects, clipRect) : [];
    visibleRect = visibleRects.length > 0 ? unionRects(visibleRects) : null;
  } else {
    const clipResult = cache.getClipResult(editable);

    if (clipResult.kind === 'unbounded') {
      clipRect = null;
      visibleRects = [...rects];
      visibleRect = viewportRect;
    } else {
      ({ clipRect } = clipResult);
      visibleRects = clipRect ? cutRects(rects, clipRect) : [];
      visibleRect = visibleRects.length > 0 ? unionRects(visibleRects) : null;
    }
  }
  const visible =
    visibleRect !== null && (visibleRect.width > 0 || visibleRect.height > 0);

  return Object.freeze({
    clipRect,
    containerScaleX,
    containerScaleY,
    estimated: true,
    focusRect: null,
    rects: Object.freeze(rects),
    relativeRect,
    relativeRects,
    resolvedRange: range,
    scrollLeft,
    scrollTop,
    status,
    viewportRect,
    visible,
    visibleRect: visible ? visibleRect : null,
    visibleRects: Object.freeze(visibleRects),
  });
};

const isRangeValidInView = (view: Editor, range: Range): boolean => {
  const viewRoot = getEditorRuntimeRoot(view) ?? 'main';
  const anchorRoot = range.anchor.root ?? viewRoot;
  const focusRoot = range.focus.root ?? viewRoot;

  if (anchorRoot !== focusRoot || anchorRoot !== viewRoot) return false;

  return view.read((state) => {
    const aEntry = state.nodes.get(range.anchor.path);
    const fEntry = state.nodes.get(range.focus.path);

    if (!aEntry || !fEntry) return false;
    const [aNode] = aEntry;
    const [fNode] = fEntry;

    const aText =
      'text' in aNode && typeof aNode.text === 'string' ? aNode.text : null;
    const fText =
      'text' in fNode && typeof fNode.text === 'string' ? fNode.text : null;

    if (aText === null || fText === null) return false;

    return (
      range.anchor.offset >= 0 &&
      range.anchor.offset <= aText.length &&
      range.focus.offset >= 0 &&
      range.focus.offset <= fText.length
    );
  });
};

const measureResolvedRangeWithCache = (
  view: Editor,
  editable: HTMLElement,
  range: Range,
  status: RangeAnchorStatus,
  container: HTMLElement | null,
  explicitClipRect: ViewportRect | null | undefined,
  cache: GeometryFrameReadCache,
  resolveDom?: (currentRange: Range) => RangeDOM | null
): RangeAnchorGeometry | null => {
  if (!isRangeValidInView(view, range)) return null;

  if (isRangeSpanVirtualized(view, editable, range)) {
    return measureVirtualizedRangeGeometry(
      editable,
      range,
      status,
      container,
      explicitClipRect,
      cache
    );
  }

  const domResolved = resolveDom
    ? resolveDom(range)
    : resolveRangeDOM(view, editable, range);

  if (!domResolved) {
    // Only fall back to HeightMap when the range has no live mounted DOM nodes
    // (unmounted/virtualized), never when a mounted element is display:none.
    return measureVirtualizedRangeGeometry(
      editable,
      range,
      status,
      container,
      explicitClipRect,
      cache
    );
  }

  const rangeRects = measureRangeDOM(editable, domResolved);

  if (!rangeRects) return null;

  const viewportRect = rangeRects.boundingRect;
  const { rects } = rangeRects;
  const { focusRect } = rangeRects;

  let containerScaleX: number | null = 1;
  let containerScaleY: number | null = 1;
  let relativeRect: ViewportRect | null = viewportRect;
  let relativeRects: readonly ViewportRect[] | null = rects;

  if (container) {
    const frame = cache.getContainerFrame(container);

    if (!frame) {
      containerScaleX = null;
      containerScaleY = null;
      relativeRect = null;
      relativeRects = null;
    } else {
      containerScaleX = frame.scaleX;
      containerScaleY = frame.scaleY;
      relativeRect = projectViewportRectToContainer(viewportRect, frame);
      relativeRects = Object.freeze(
        rects.map((r) => projectViewportRectToContainer(r, frame) ?? r)
      );
    }
  }

  const { scrollLeft, scrollTop } = readCumulativeScroll(editable, container);
  let clipRect: ViewportRect | null;
  let visibleRects: ViewportRect[];
  let visibleRect: ViewportRect | null;

  const isCollapsedCaret =
    viewportRect.width === 0 && viewportRect.height === 0;

  if (explicitClipRect !== undefined) {
    clipRect = explicitClipRect;
    visibleRects = clipRect ? cutRects(rects, clipRect) : [];
    visibleRect =
      visibleRects.length > 0
        ? unionRects(visibleRects)
        : isCollapsedCaret && clipRect
          ? cutRect(viewportRect, clipRect)
          : null;
  } else {
    const clipResult = cache.getClipResult(editable);

    if (clipResult.kind === 'unbounded') {
      clipRect = null;
      visibleRects = [...rects];
      visibleRect = viewportRect;
    } else {
      ({ clipRect } = clipResult);
      visibleRects = clipRect ? cutRects(rects, clipRect) : [];
      visibleRect =
        visibleRects.length > 0
          ? unionRects(visibleRects)
          : isCollapsedCaret && clipRect
            ? cutRect(viewportRect, clipRect)
            : null;
    }
  }
  const visible =
    visibleRect !== null &&
    (visibleRect.width > 0 || visibleRect.height > 0 || isCollapsedCaret);

  return Object.freeze({
    clipRect,
    containerScaleX,
    containerScaleY,
    estimated: false,
    focusRect,
    rects,
    relativeRect,
    relativeRects,
    resolvedRange: range,
    scrollLeft,
    scrollTop,
    status,
    viewportRect,
    visible,
    visibleRect: visible ? visibleRect : null,
    visibleRects: Object.freeze(visibleRects),
  });
};

const requestedRootOfTarget = (
  editor: EditorRuntimeCarrier,
  target: RangeAnchorTarget
): NamedRootKey | undefined => {
  if (target.kind === 'range') {
    return (
      target.range.anchor.root ??
      target.range.focus.root ??
      getEditorRuntimeRoot(editor as unknown as Editor)
    );
  }
  if (target.kind === 'quote') {
    return (
      target.quote.root ?? getEditorRuntimeRoot(editor as unknown as Editor)
    );
  }

  return (
    target.anchor.root ?? getEditorRuntimeRoot(editor as unknown as Editor)
  );
};

const resolveTargetRangeSync = (
  view: Editor,
  target: RangeAnchorTarget
): Readonly<{ range: Range; status: RangeAnchorStatus }> | null => {
  if (target.kind === 'range') {
    return { range: target.range, status: 'exact' };
  }
  if (target.kind === 'anchor') {
    try {
      const resolved = target.anchor.resolve(view);

      return resolved ? { range: resolved, status: 'exact' } : null;
    } catch {
      return null;
    }
  }

  const relocated = relocateTextQuoteAnchor(view, target.quote, {
    maxErrorRatio: target.maxErrorRatio,
  });

  if (relocated.status === 'orphaned') return null;

  return { range: relocated.range, status: relocated.status };
};

/**
 * Synchronously measure a batch of `RangeAnchorTarget`s in one read pass,
 * sharing a single container-frame and clip-chain read across all targets.
 * Ideal inside `#17` `requestMeasure` callbacks for margin-card layout solvers.
 */
export function measureRangeAnchors<TKey extends string>(
  editor: EditorRuntimeCarrier,
  targets: ReadonlyMap<TKey, RangeAnchorTarget>,
  options?: Readonly<{
    clipRect?: ViewportRect | null;
    container?: HTMLElement | null;
    editable?: HTMLElement | null;
  }>
): ReadonlyMap<TKey, RangeAnchorGeometry | null> {
  const results = new Map<TKey, RangeAnchorGeometry | null>();

  if (targets.size === 0) return results;

  const cache = createGeometryFrameReadCache();
  const container = options?.container ?? null;

  for (const [key, target] of targets) {
    const requestedRoot = requestedRootOfTarget(editor, target);
    const resolved = resolveViewAndEditable(
      editor,
      options?.editable ?? null,
      requestedRoot
    );

    if (!resolved) {
      results.set(key, null);
      continue;
    }

    const { editable, view } = resolved;
    const rangeInfo = resolveTargetRangeSync(view, target);

    if (!rangeInfo) {
      results.set(key, null);
      continue;
    }

    results.set(
      key,
      measureResolvedRangeWithCache(
        view,
        editable,
        rangeInfo.range,
        rangeInfo.status,
        container,
        options?.clipRect,
        cache
      )
    );
  }

  return results;
}

/**
 * Create an imperative single-frame (`#17` `requestMeasure`) subscription owner
 * for one `RangeAnchorTarget`. Quote targets relocate once and retain an
 * internal live `Anchor<Range>` (`deletion: 'drop'`) so ordinary keystrokes
 * incur zero text-quote stream rebuilds.
 */
export const createRangeAnchorGeometryOwner = (
  editor: EditorRuntimeCarrier,
  initialTarget: RangeAnchorTarget | null,
  options?: AnchorGeometryOptions
): RangeAnchorGeometryOwner => {
  const listeners = new Set<(geometry: RangeAnchorGeometry | null) => void>();
  const batchKey = {};
  let activeLeases = 0;
  let currentTarget: RangeAnchorTarget | null = initialTarget;
  let epsilon = validateEpsilon(options?.epsilon);
  let snapshot: RangeAnchorGeometry | null = null;
  let keptDom: KeptRangeDOM | null = null;
  let cancelBatch: (() => void) | null = null;

  // Cached live Anchor<Range> for `kind: 'quote'` targets so keystrokes do 0 stream rebuilds.
  let cachedQuoteAnchor: Anchor<Range> | null = null;
  let cachedQuoteStatus: RangeAnchorStatus = 'exact';
  let cachedQuoteView: Editor | null = null;
  let orphanedQuoteView: Editor | null = null;
  let orphanedQuoteChildren: unknown = null;

  let boundEditable: HTMLElement | null = null;
  let boundView: Editor | null = null;
  let observedContainer: HTMLElement | null = null;
  let resizeObserver: ResizeObserver | null = null;
  let mutationObserver: MutationObserver | null = null;
  let unsubscribeCommit: (() => void) | null = null;
  let unsubscribeViewState: (() => void) | null = null;
  let unsubscribeDOMScope: (() => void) | null = null;
  let unsubscribeViewUse: (() => void) | null = null;
  let unsubscribeHeightMap: (() => void) | null = null;
  let detachWindowListeners: (() => void) | null = null;

  const releaseQuoteAnchor = () => {
    cachedQuoteAnchor?.release();
    cachedQuoteAnchor = null;
    cachedQuoteView = null;
    cachedQuoteStatus = 'exact';
    orphanedQuoteView = null;
    orphanedQuoteChildren = null;
  };

  const resolveKeptDom = (
    view: Editor,
    editable: HTMLElement,
    range: Range
  ): RangeDOM | null => {
    if (
      keptDom &&
      areRangesEqual(keptDom.range, range) &&
      keptDom.view === view &&
      keptDom.editable === editable &&
      isRangeDOMKept(keptDom)
    ) {
      return keptDom.resolved;
    }

    const resolved = resolveRangeDOM(view, editable, range);

    keptDom = resolved ? keepRangeDOM(resolved, range, view, editable) : null;

    return resolved;
  };

  const resolveTargetForView = (
    view: Editor,
    target: RangeAnchorTarget
  ): Readonly<{ range: Range; status: RangeAnchorStatus }> | null => {
    if (target.kind !== 'quote') {
      return resolveTargetRangeSync(view, target);
    }

    if (cachedQuoteAnchor) {
      if (cachedQuoteView === view) {
        try {
          const live = cachedQuoteAnchor.resolve(view);

          if (live) {
            return { range: live, status: cachedQuoteStatus };
          }
        } catch {
          // Fall through to re-relocate.
        }
      }
      releaseQuoteAnchor();
    }

    // Negative-cache orphaned quote relocations against the view's current
    // children reference so scroll/resize frames stay O(1) until the doc mutates.
    const currentChildren = view.read((state) => state.children());

    if (
      orphanedQuoteView === view &&
      orphanedQuoteChildren === currentChildren
    ) {
      return null;
    }

    const relocated = relocateTextQuoteAnchor(view, target.quote, {
      maxErrorRatio: target.maxErrorRatio,
    });

    if (relocated.status === 'orphaned') {
      if (activeLeases > 0) {
        orphanedQuoteView = view;
        orphanedQuoteChildren = currentChildren;
      }

      return null;
    }

    orphanedQuoteView = null;
    orphanedQuoteChildren = null;

    if (activeLeases > 0) {
      try {
        cachedQuoteAnchor = view.anchor(relocated.range, {
          association: 'inward',
          deletion: 'drop',
        });
        cachedQuoteView = view;
        cachedQuoteStatus = relocated.status;
      } catch {
        cachedQuoteAnchor = null;
      }
    }

    return { range: relocated.range, status: relocated.status };
  };

  const computeNow = (
    cache: GeometryFrameReadCache
  ): RangeAnchorGeometry | null => {
    if (!currentTarget) return null;

    const requestedRoot = requestedRootOfTarget(editor, currentTarget);
    const resolved = resolveViewAndEditable(
      editor,
      options?.editableRef?.current ?? null,
      requestedRoot
    );

    if (!resolved) return null;

    const { editable, view } = resolved;

    if (EDITOR_TO_ELEMENT.get(view) !== editable || !editable.isConnected) {
      return null;
    }

    const rangeInfo = resolveTargetForView(view, currentTarget);

    if (!rangeInfo) return null;

    const container = options?.containerRef?.current ?? null;

    return measureResolvedRangeWithCache(
      view,
      editable,
      rangeInfo.range,
      rangeInfo.status,
      container,
      undefined,
      cache,
      (r) => resolveKeptDom(view, editable, r)
    );
  };

  const publish = (next: RangeAnchorGeometry | null) => {
    if (isRangeAnchorGeometryEqual(snapshot, next, epsilon)) return;
    snapshot = next;
    for (const listener of [...listeners]) {
      if (listeners.has(listener)) listener(next);
    }
  };

  const scheduleMeasure = () => {
    if (activeLeases === 0) return;

    syncDomBindings();

    const targetView = boundView ?? (editor as unknown as Editor);

    cancelBatch?.();
    cancelBatch = enqueueGeometryBatchTask(targetView, batchKey, {
      read: (cache) => computeNow(cache),
      write: (next) => {
        cancelBatch = null;
        if (activeLeases === 0) return;
        publish(next as RangeAnchorGeometry | null);
      },
    });
  };

  const cleanupBindings = () => {
    cancelBatch?.();
    cancelBatch = null;
    resizeObserver?.disconnect();
    resizeObserver = null;
    mutationObserver?.disconnect();
    mutationObserver = null;
    unsubscribeCommit?.();
    unsubscribeCommit = null;
    unsubscribeViewState?.();
    unsubscribeViewState = null;
    unsubscribeHeightMap?.();
    unsubscribeHeightMap = null;
    detachWindowListeners?.();
    detachWindowListeners = null;
    boundEditable = null;
    boundView = null;
    observedContainer = null;
    keptDom = null;
  };

  const syncDomBindings = () => {
    const requestedRoot = currentTarget
      ? requestedRootOfTarget(editor, currentTarget)
      : undefined;
    const resolved = resolveViewAndEditable(
      editor,
      options?.editableRef?.current ?? null,
      requestedRoot
    );
    const nextEditable = resolved?.editable ?? null;
    const nextView = resolved?.view ?? null;
    const nextContainer = options?.containerRef?.current ?? null;

    if (
      nextEditable === boundEditable &&
      nextView === boundView &&
      nextContainer === observedContainer
    ) {
      return;
    }

    cleanupBindings();
    boundEditable = nextEditable;
    boundView = nextView;
    observedContainer = nextContainer;

    if (!nextEditable || !nextView) return;

    unsubscribeCommit = nextView.subscribeCommit(() => {
      keptDom = null;
      scheduleMeasure();
    });
    unsubscribeViewState = subscribeEditorViewState(nextView, () => {
      keptDom = null;
      scheduleMeasure();
    });
    unsubscribeHeightMap = subscribeHeightMapAnchorHost(nextEditable, () => {
      scheduleMeasure();
    });

    if (typeof ResizeObserver === 'function') {
      resizeObserver = new ResizeObserver(() => {
        scheduleMeasure();
      });
      resizeObserver.observe(nextEditable);
      if (nextContainer && nextContainer !== nextEditable) {
        resizeObserver.observe(nextContainer);
      }
    }

    if (typeof MutationObserver === 'function') {
      mutationObserver = new MutationObserver(() => {
        keptDom = null;
        scheduleMeasure();
      });
      mutationObserver.observe(nextEditable, {
        attributes: true,
        characterData: true,
        childList: true,
        subtree: true,
      });
      if (nextContainer && nextContainer !== nextEditable) {
        mutationObserver.observe(nextContainer, {
          attributeFilter: ['class', 'style'],
          attributes: true,
        });
      }
    }

    const doc = nextEditable.ownerDocument;
    const win = doc.defaultView;
    const onScrollOrResize = () => scheduleMeasure();

    doc.addEventListener('scroll', onScrollOrResize, true);
    doc.addEventListener('load', onScrollOrResize, true);
    win?.addEventListener('resize', onScrollOrResize);
    win?.visualViewport?.addEventListener('resize', onScrollOrResize);
    win?.visualViewport?.addEventListener('scroll', onScrollOrResize);
    const { fonts } = doc;

    fonts?.addEventListener?.('loadingdone', onScrollOrResize);

    detachWindowListeners = () => {
      doc.removeEventListener('scroll', onScrollOrResize, true);
      doc.removeEventListener('load', onScrollOrResize, true);
      win?.removeEventListener('resize', onScrollOrResize);
      win?.visualViewport?.removeEventListener('resize', onScrollOrResize);
      win?.visualViewport?.removeEventListener('scroll', onScrollOrResize);
      fonts?.removeEventListener?.('loadingdone', onScrollOrResize);
    };
  };

  const ownerApi: RangeAnchorGeometryOwnerInternal = {
    activate() {
      activeLeases += 1;
      if (activeLeases === 1) {
        const owner = getEditorRuntimeOwner(editor);

        unsubscribeDOMScope = subscribeEditorDOMScope(owner, () => {
          keptDom = null;
          scheduleMeasure();
        });
        unsubscribeViewUse = subscribeShownViewUse(owner, () => {
          keptDom = null;
          scheduleMeasure();
        });
        syncDomBindings();
        publish(computeNow(createGeometryFrameReadCache()));
      }

      let released = false;

      return () => {
        if (released) return;
        released = true;
        activeLeases -= 1;
        if (activeLeases === 0) {
          unsubscribeDOMScope?.();
          unsubscribeDOMScope = null;
          unsubscribeViewUse?.();
          unsubscribeViewUse = null;
          cleanupBindings();
          releaseQuoteAnchor();
        }
      };
    },
    getServerSnapshot: () => null,
    getSnapshot: () => snapshot,
    measureNow() {
      keptDom = null;
      const next = computeNow(createGeometryFrameReadCache());

      if (activeLeases > 0) {
        publish(next);
      }

      return next;
    },
    reconcile(nextTarget, nextEpsilon) {
      const validatedEpsilon = validateEpsilon(nextEpsilon);
      const targetChanged = !areRangeAnchorTargetsEqual(
        currentTarget,
        nextTarget
      );
      const epsilonChanged = epsilon !== validatedEpsilon;

      if (!targetChanged && !epsilonChanged) return;

      cancelBatch?.();
      cancelBatch = null;
      if (targetChanged) {
        currentTarget = nextTarget;
        keptDom = null;
        releaseQuoteAnchor();
      }
      epsilon = validatedEpsilon;

      if (activeLeases > 0) {
        syncDomBindings();
        publish(computeNow(createGeometryFrameReadCache()));
      }
    },
    refresh() {
      keptDom = null;
      if (activeLeases > 0) {
        scheduleMeasure();
      }
    },
    subscribe(listener) {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },
  };

  return ownerApi;
};

/** @internal */
export const reconcileRangeAnchorGeometryOwner = (
  owner: RangeAnchorGeometryOwner,
  target: RangeAnchorTarget | null,
  epsilon?: number
) => {
  (owner as RangeAnchorGeometryOwnerInternal).reconcile(
    target,
    epsilon ?? DEFAULT_EPSILON
  );
};
