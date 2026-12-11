import { useSyncExternalStore, type RefObject } from 'react';

import { RangeApi, type Editor, type Range, type Value } from '..';
import {
  getEditorRuntimeOwner,
  getEditorRuntimeRoot,
} from '../core/editor-runtime';
import { subscribeEditorViewState } from '../core/public-state';
import { readMountedRootViewEditors } from '../core/root-target';
import {
  createViewportRect,
  DOMEditor,
  EDITOR_TO_ELEMENT,
  hasUsableDOMRect,
  type ViewportRect,
} from '../dom/internal';
import {
  type ClipChain,
  intersectClipChain,
  walkClipChain,
} from '../dom/plugin/dom-drag-scroll';
import { subscribeEditorDOMScope } from '../dom/plugin/dom-editor';
import { findDOMRootRuntime } from '../dom/plugin/dom-root-runtime';
import { getFlatTreeParentElement } from '../dom/utils/dom';
import { useIsomorphicLayoutEffect } from './hooks/use-isomorphic-layout-effect';
import { requestMeasure } from './request-measure';

export type { ViewportRect };

type GeometryEditor = Editor<any, any>;

/** The boxes of one range in viewport coordinates. */
export type RangeRects = Readonly<{
  boundingRect: ViewportRect;
  focusRect: ViewportRect | null;
  rects: readonly ViewportRect[];
}>;

/** Immutable DOM geometry for one range in one mounted Editable. */
export type RangeGeometry = RangeRects &
  Readonly<{
    /**
     * The part of the Editable anyone can see: the viewport cut by every box
     * that clips the Editable, its own box included when its overflow clips.
     * Every range of one Editable shares it in a frame. `null` when none shows.
     */
    clipRect: ViewportRect | null;
    /**
     * The range's boxes cut to `clipRect`, each line outside it dropped. A
     * line that only touches the edge is outside; a caret on the edge is
     * inside. `null` when nothing of the range is inside. Show or hide by it,
     * and draw inside `clipRect`.
     */
    visible: RangeRects | null;
  }>;

/** Reactive range or custom measurement source consumed by `useRangeGeometry`. */
export type RangeGeometrySource = Readonly<
  {
    subscribe: (view: GeometryEditor, listener: () => void) => () => void;
  } & (
    | { read: (view: GeometryEditor) => Range | null }
    | {
        measure: (
          view: GeometryEditor,
          editable: HTMLElement
        ) => RangeRects | null;
      }
  )
>;

export type RangeGeometryOwner = Readonly<{
  activate: () => () => void;
  getServerSnapshot: () => null;
  getSnapshot: () => RangeGeometry | null;
  readArea: () => ViewportRect | null;
  refresh: () => void;
  /** Remeasures after a render the owner's own measure did not cause. */
  refreshAfterRender: () => void;
  subscribe: (listener: () => void) => () => void;
}>;

type EdgeBox = Readonly<
  Pick<ViewportRect, 'bottom' | 'left' | 'right' | 'top'>
>;

export const toViewportRect = (rect: DOMRect | DOMRectReadOnly): ViewportRect =>
  Object.freeze({
    bottom: rect.bottom,
    height: rect.height,
    left: rect.left,
    right: rect.right,
    top: rect.top,
    width: rect.width,
    x: rect.x,
    y: rect.y,
  });

const isRectEqual = (left: ViewportRect | null, right: ViewportRect | null) =>
  left === right ||
  (!!left &&
    !!right &&
    left.bottom === right.bottom &&
    left.height === right.height &&
    left.left === right.left &&
    left.right === right.right &&
    left.top === right.top &&
    left.width === right.width &&
    left.x === right.x &&
    left.y === right.y);

const isRangeRectsEqual = (
  left: RangeRects | null,
  right: RangeRects | null
): boolean =>
  left === right ||
  (!!left &&
    !!right &&
    isRectEqual(left.boundingRect, right.boundingRect) &&
    isRectEqual(left.focusRect, right.focusRect) &&
    left.rects.length === right.rects.length &&
    left.rects.every((rect, index) =>
      isRectEqual(rect, right.rects[index] ?? null)
    ));

const isGeometryEqual = (
  left: RangeGeometry | null,
  right: RangeGeometry | null
) =>
  left === right ||
  (!!left &&
    !!right &&
    isRangeRectsEqual(left, right) &&
    isRectEqual(left.clipRect, right.clipRect) &&
    isRangeRectsEqual(left.visible, right.visible));

export const unionRects = (
  rects: readonly ViewportRect[]
): ViewportRect | null =>
  rects.length === 0
    ? null
    : createViewportRect(
        Math.min(...rects.map((rect) => rect.left)),
        Math.min(...rects.map((rect) => rect.top)),
        Math.max(...rects.map((rect) => rect.right)),
        Math.max(...rects.map((rect) => rect.bottom))
      );

const isOutside = (
  start: number,
  end: number,
  clipStart: number,
  clipEnd: number
) => {
  if (clipEnd <= clipStart) return true;
  if (start === end) return start < clipStart || start > clipEnd;

  return end <= clipStart || start >= clipEnd;
};

export const cutRect = (rect: EdgeBox, clip: ViewportRect) =>
  isOutside(rect.top, rect.bottom, clip.top, clip.bottom) ||
  isOutside(rect.left, rect.right, clip.left, clip.right)
    ? null
    : createViewportRect(
        Math.max(rect.left, clip.left),
        Math.max(rect.top, clip.top),
        Math.min(rect.right, clip.right),
        Math.min(rect.bottom, clip.bottom)
      );

export const cutRects = (rects: Iterable<EdgeBox>, clip: ViewportRect) => {
  const visible: ViewportRect[] = [];

  for (const rect of rects) {
    const cut = cutRect(rect, clip);

    if (cut) visible.push(cut);
  }

  return visible;
};

const withClip = (
  range: RangeRects,
  clipRect: ViewportRect | null
): RangeGeometry => {
  const rects = clipRect ? cutRects(range.rects, clipRect) : [];
  const focusRect =
    clipRect && range.focusRect ? cutRect(range.focusRect, clipRect) : null;
  const boundingRect = unionRects(rects) ?? focusRect;

  return Object.freeze({
    ...range,
    clipRect,
    visible: boundingRect
      ? Object.freeze({ boundingRect, focusRect, rects: Object.freeze(rects) })
      : null,
  });
};

const isWithinEditable = (editable: HTMLElement, node: Node) =>
  editable === node || editable.contains(node);

const resolveViewEditor = (
  editor: GeometryEditor,
  editable: HTMLElement
): GeometryEditor | null => {
  const owner = getEditorRuntimeOwner(editor);
  const candidates = new Set<GeometryEditor>([
    editor,
    ...readMountedRootViewEditors(owner),
  ]);

  for (const candidate of candidates) {
    if (getEditorRuntimeOwner(candidate) !== owner) continue;
    if (EDITOR_TO_ELEMENT.get(candidate) !== editable) continue;

    return candidate;
  }

  return null;
};

type GeometryCoordinatorScope = Readonly<{
  bindingChanged: () => void;
  getEditable: () => HTMLElement | null;
  getView: () => GeometryEditor | null;
  refresh: (() => void) | null;
}>;

type GeometryRootLease = {
  area?: ViewportRect | null;
  // A stale chain stays until the next walk so its boxes stay watched, because
  // a ResizeObserver reports a box again each time observing it starts.
  chain: ClipChain | null;
  count: number;
  generation: number;
  runtime: ReturnType<typeof findDOMRootRuntime>;
  stale: boolean;
  stopBinding: (() => void) | null;
  stopLayout: (() => void) | null;
  view: GeometryEditor | null;
};

type GeometryCoordinator = Readonly<{
  readArea: (editable: HTMLElement) => ViewportRect | null;
  register: (
    scope: GeometryCoordinatorScope,
    editable: HTMLElement
  ) => () => void;
  request: (scope: GeometryCoordinatorScope) => void;
  syncBinding: (editable: HTMLElement) => void;
}>;

const EVERYWHERE = Object.freeze({
  bottom: Infinity,
  height: Infinity,
  left: -Infinity,
  right: Infinity,
  top: -Infinity,
  width: Infinity,
});

const readClipArea = (chain: ClipChain | null) =>
  chain ? intersectClipChain(chain, EVERYWHERE) : null;

const hasMoved = (chain: ClipChain) =>
  chain.visited.some(
    ({ element, parent }) => getFlatTreeParentElement(element) !== parent
  );

const EDITOR_TO_GEOMETRY_COORDINATORS = new WeakMap<
  GeometryEditor,
  WeakMap<Document, GeometryCoordinator>
>();

const hasElementNode = (nodes: NodeList) => {
  for (const node of nodes) {
    if (node.nodeType === 1) return true;
  }

  return false;
};

const hasGeometryMutation = (records: readonly MutationRecord[]) =>
  records.some(
    (record) =>
      record.type !== 'childList' ||
      hasElementNode(record.addedNodes) ||
      hasElementNode(record.removedNodes)
  );

const addPrecedingSiblings = (element: Element, targets: Set<Element>) => {
  for (
    let sibling = element.previousElementSibling;
    sibling;
    sibling = sibling.previousElementSibling
  ) {
    targets.add(sibling);
  }
  const slot = element.assignedSlot;

  if (slot) {
    for (
      let sibling = slot.previousElementSibling;
      sibling;
      sibling = sibling.previousElementSibling
    ) {
      targets.add(sibling);
    }
  }
};

const createGeometryCoordinator = (
  document: Document,
  onEmpty: () => void
): GeometryCoordinator => {
  const scopes = new Set<GeometryCoordinatorScope>();
  const dirtyScopes = new Set<GeometryCoordinatorScope>();
  const rootLeases = new Map<HTMLElement, GeometryRootLease>();
  const window = document.defaultView;
  const resizeObserver = window?.ResizeObserver
    ? new window.ResizeObserver(rewalk)
    : null;
  const mutationObserver = window?.MutationObserver
    ? new window.MutationObserver((records) => {
        if (hasGeometryMutation(records)) rewalk();
      })
    : null;
  const resized = new Set<Element>();
  const shadowRoots = new Set<ShadowRoot>();
  let cancelScheduled: (() => void) | null = null;
  let expiring = false;
  let scheduledEditable: HTMLElement | null = null;

  function forgetAreas() {
    rootLeases.forEach((lease) => {
      lease.area = undefined;
    });
  }

  function rewalk() {
    rootLeases.forEach((lease) => {
      lease.area = undefined;
      lease.stale = true;
    });
    requestAll();
  }

  function syncWatches() {
    const resizeTargets = new Set<Element>();
    const roots = new Set<ShadowRoot>();
    // disconnect() drops the records still queued, which can belong to a box
    // of another Editable.
    const missed = hasGeometryMutation(mutationObserver?.takeRecords() ?? []);

    mutationObserver?.disconnect();
    rootLeases.forEach((lease, editable) => {
      resizeTargets.add(editable);
      lease.chain?.boxes.forEach(({ element }) => resizeTargets.add(element));
      lease.chain?.visited.forEach(({ element }) => {
        const root = element.getRootNode();

        resizeTargets.add(element);
        addPrecedingSiblings(element, resizeTargets);
        mutationObserver?.observe(element, {
          attributeFilter: ['class', 'style'],
          childList: element !== editable,
        });
        if (window && root instanceof window.ShadowRoot) roots.add(root);
      });
    });
    resized.forEach((target) => {
      if (resizeTargets.has(target)) return;

      resizeObserver?.unobserve(target);
      resized.delete(target);
    });
    resizeTargets.forEach((target) => {
      if (resized.has(target)) return;

      resizeObserver?.observe(target);
      resized.add(target);
    });
    // A scroll inside a shadow root never reaches the document's listener.
    shadowRoots.forEach((root) => {
      if (roots.has(root)) return;

      root.removeEventListener('scroll', onScroll, true);
      shadowRoots.delete(root);
    });
    roots.forEach((root) => {
      if (shadowRoots.has(root)) return;

      root.addEventListener('scroll', onScroll, {
        capture: true,
        passive: true,
      });
      shadowRoots.add(root);
    });
    if (missed) rewalk();
  }

  function readArea(editable: HTMLElement) {
    const lease = rootLeases.get(editable);

    if (!lease) {
      return readClipArea(walkClipChain(editable, { self: true }));
    }
    if (lease.chain && hasMoved(lease.chain)) lease.stale = true;
    if (lease.stale) {
      lease.chain = walkClipChain(editable, { self: true });
      lease.area = undefined;
      lease.stale = false;
      syncWatches();
    }
    if (lease.area !== undefined) return lease.area;

    lease.area = readClipArea(lease.chain);
    // A box can move with no event, such as when content above it grows, so
    // an area serves the reads of one task at most.
    if (!expiring) {
      expiring = true;
      queueMicrotask(() => {
        expiring = false;
        forgetAreas();
      });
    }

    return lease.area;
  }

  const scopesFor = (editable: HTMLElement) =>
    [...scopes].filter((scope) => scope.getEditable() === editable);

  const cancelScheduledFor = (editable: HTMLElement) => {
    if (scheduledEditable !== editable) return;

    cancelScheduled?.();
    cancelScheduled = null;
    scheduledEditable = null;
  };

  function flush() {
    cancelScheduled = null;
    scheduledEditable = null;
    const pending = [...dirtyScopes];

    dirtyScopes.clear();
    pending.forEach((scope) => {
      if (scopes.has(scope)) scope.refresh?.();
    });
  }

  function schedule() {
    if (cancelScheduled || dirtyScopes.size === 0) return;

    const schedulingScope = [...dirtyScopes].find((scope) => {
      const editable = scope.getEditable();
      const view = scope.getView();

      return Boolean(
        editable?.isConnected &&
        view &&
        EDITOR_TO_ELEMENT.get(view) === editable
      );
    });
    const view = schedulingScope?.getView() ?? null;
    const editable = schedulingScope?.getEditable() ?? null;

    if (!view || !editable) {
      flush();
      return;
    }

    scheduledEditable = editable;
    cancelScheduled = requestMeasure(view, {
      key: 'range-geometry',
      read: () => {
        flush();
      },
    });
  }

  function requestAll() {
    scopes.forEach((scope) => {
      if (scope.refresh) dirtyScopes.add(scope);
    });
    schedule();
  }

  function syncRootBinding(editable: HTMLElement) {
    const lease = rootLeases.get(editable);

    if (!lease) return;

    const view =
      scopesFor(editable)
        .map((scope) => scope.getView())
        .find(
          (candidate): candidate is GeometryEditor =>
            candidate !== null && EDITOR_TO_ELEMENT.get(candidate) === editable
        ) ?? null;
    const found = findDOMRootRuntime(editable);
    const runtime =
      found?.connected &&
      found.rootRef.current === editable &&
      found.editor === view
        ? found
        : null;
    const generation = runtime?.generation ?? -1;

    if (
      lease.view === view &&
      lease.runtime === runtime &&
      lease.generation === generation
    ) {
      return;
    }

    lease.stopBinding?.();
    lease.stopLayout?.();
    lease.stopBinding = null;
    lease.stopLayout = null;
    cancelScheduledFor(editable);
    lease.area = undefined;
    lease.stale = true;
    lease.view = view;
    lease.runtime = runtime;
    lease.generation = generation;

    if (view) {
      lease.stopBinding = subscribeEditorDOMScope(view, () => {
        cancelScheduledFor(editable);
        scopesFor(editable).forEach((scope) => scope.bindingChanged());
        syncRootBinding(editable);
        schedule();
      });
    }
    if (runtime) {
      lease.stopLayout = runtime.subscribeLayout(() => {
        if (
          !runtime.connected ||
          runtime.generation !== generation ||
          runtime.rootRef.current !== editable
        ) {
          return;
        }
        lease.area = undefined;
        scopesFor(editable).forEach((scope) => {
          if (scope.refresh) dirtyScopes.add(scope);
        });
        schedule();
      });
    }
    schedule();
  }

  function onScroll() {
    forgetAreas();
    requestAll();
  }

  document.addEventListener('scroll', onScroll, {
    capture: true,
    passive: true,
  });
  window?.addEventListener('resize', rewalk, { passive: true });
  window?.visualViewport?.addEventListener('resize', rewalk, {
    passive: true,
  });
  window?.visualViewport?.addEventListener('scroll', onScroll, {
    passive: true,
  });

  return {
    readArea,
    register(scope, editable) {
      scopes.add(scope);
      const lease = rootLeases.get(editable) ?? {
        chain: null,
        count: 0,
        generation: -1,
        runtime: null,
        stale: true,
        stopBinding: null,
        stopLayout: null,
        view: null,
      };

      lease.count += 1;
      rootLeases.set(editable, lease);
      if (lease.count === 1) syncWatches();
      syncRootBinding(editable);
      let active = true;

      return () => {
        if (!active) return;

        active = false;
        scopes.delete(scope);
        dirtyScopes.delete(scope);
        lease.count -= 1;
        if (lease.count === 0) {
          lease.stopBinding?.();
          lease.stopLayout?.();
          cancelScheduledFor(editable);
          rootLeases.delete(editable);
          syncWatches();
        } else {
          syncRootBinding(editable);
        }
        if (scopes.size > 0) {
          schedule();
          return;
        }

        cancelScheduled?.();
        cancelScheduled = null;
        scheduledEditable = null;
        resizeObserver?.disconnect();
        mutationObserver?.disconnect();
        document.removeEventListener('scroll', onScroll, true);
        window?.removeEventListener('resize', rewalk);
        window?.visualViewport?.removeEventListener('resize', rewalk);
        window?.visualViewport?.removeEventListener('scroll', onScroll);
        onEmpty();
      };
    },
    request(scope) {
      if (!scopes.has(scope) || !scope.refresh) return;

      dirtyScopes.add(scope);
      schedule();
    },
    syncBinding: syncRootBinding,
  };
};

const getGeometryCoordinator = (
  editor: GeometryEditor,
  document: Document
): GeometryCoordinator => {
  const owner = getEditorRuntimeOwner(editor);
  const coordinators =
    EDITOR_TO_GEOMETRY_COORDINATORS.get(owner) ?? new WeakMap();
  const existing = coordinators.get(document);

  if (existing) return existing;

  const coordinator = createGeometryCoordinator(document, () => {
    coordinators.delete(document);
  });

  coordinators.set(document, coordinator);
  EDITOR_TO_GEOMETRY_COORDINATORS.set(owner, coordinators);

  return coordinator;
};

/**
 * Whether an end of `range` sits in blocks a virtualized Editable left out of
 * its window. Resolving such a point reads the model and scans the DOM before
 * it fails, once per range and commit.
 */
export const isRangeVirtualized = (
  editor: GeometryEditor,
  editable: HTMLElement,
  range: Range
) => {
  const runtime = findDOMRootRuntime(editable);

  if (runtime?.editor !== editor) return false;

  return [range.anchor, range.focus].some(
    (point) =>
      runtime.domCoverage.getBoundaryForPoint(point)?.state === 'virtualized'
  );
};

export type RangeDOM = Readonly<{
  collapsed: boolean;
  domRange: globalThis.Range;
  focusDOMRange: globalThis.Range;
}>;

export const resolveRangeDOM = (
  editor: GeometryEditor,
  editable: HTMLElement,
  range: Range
): RangeDOM | null => {
  const rangeRoot = range.anchor.root ?? range.focus.root;

  if (rangeRoot && getEditorRuntimeRoot(editor) !== rangeRoot) return null;
  if (isRangeVirtualized(editor, editable, range)) return null;

  const collapsed = RangeApi.isCollapsed(range);

  try {
    const domRange = DOMEditor.resolveRawDOMRange(editor, range);
    const focusDOMRange = collapsed
      ? domRange
      : DOMEditor.resolveRawDOMRange(editor, {
          anchor: range.focus,
          focus: range.focus,
        });

    if (!domRange || !focusDOMRange) return null;

    return { collapsed, domRange, focusDOMRange };
  } catch {
    return null;
  }
};

export const measureRangeDOM = (
  editable: HTMLElement,
  resolved: RangeDOM | null
) =>
  resolved
    ? resolveDOMRangeGeometry(
        editable,
        resolved.domRange,
        resolved.focusDOMRange,
        resolved.collapsed
      )
    : null;

export const resolveRangeGeometry = (
  editor: GeometryEditor,
  editable: HTMLElement,
  range: Range
): RangeRects | null =>
  measureRangeDOM(editable, resolveRangeDOM(editor, editable, range));

type TextBoundary = Readonly<{ data: string; node: Node; offset: number }>;

/**
 * A resolved range and where its ends sat in the DOM. Mapping a model point to
 * the DOM reads the model through the view and costs more than measuring, so
 * the next measure of the same range reuses it while every end still sits at
 * the same offset of the same connected text node with the same text.
 */
export type KeptRangeDOM = Readonly<{
  boundaries: readonly TextBoundary[];
  editable: HTMLElement;
  range: Range;
  resolved: RangeDOM;
  view: GeometryEditor;
}>;

const readBoundaries = ({ domRange, focusDOMRange }: RangeDOM) =>
  [
    [domRange.startContainer, domRange.startOffset],
    [domRange.endContainer, domRange.endOffset],
    [focusDOMRange.startContainer, focusDOMRange.startOffset],
  ] as const;

export const keepRangeDOM = (
  resolved: RangeDOM,
  range: Range,
  view: GeometryEditor,
  editable: HTMLElement
): KeptRangeDOM | null => {
  const boundaries: TextBoundary[] = [];

  for (const [node, offset] of readBoundaries(resolved)) {
    if (node.nodeType !== 3) return null;
    boundaries.push({ data: (node as Text).data, node, offset });
  }

  return { boundaries, editable, range, resolved, view };
};

export const isRangeDOMKept = (kept: KeptRangeDOM) =>
  readBoundaries(kept.resolved).every(([node, offset], index) => {
    const boundary = kept.boundaries[index];

    return (
      node === boundary.node &&
      offset === boundary.offset &&
      node.isConnected &&
      (node as Text).data === boundary.data
    );
  });

export const resolveDOMRangeGeometry = (
  editable: HTMLElement,
  domRange: globalThis.Range,
  focusDOMRange: globalThis.Range,
  collapsed: boolean
): RangeRects | null => {
  if (
    !isWithinEditable(editable, domRange.startContainer) ||
    !isWithinEditable(editable, domRange.endContainer) ||
    !isWithinEditable(editable, focusDOMRange.startContainer)
  ) {
    return null;
  }

  let focusDOMRect: DOMRect | null =
    typeof focusDOMRange.getBoundingClientRect === 'function'
      ? focusDOMRange.getBoundingClientRect()
      : null;

  if (!hasUsableDOMRect(focusDOMRect)) {
    const focusContainer =
      focusDOMRange.startContainer.nodeType === 1
        ? (focusDOMRange.startContainer as Element)
        : focusDOMRange.startContainer.parentElement;
    const emptyLine = focusContainer?.closest<HTMLElement>(
      '[data-editor-zero-width]'
    );

    focusDOMRect = emptyLine?.getBoundingClientRect() ?? null;
  }

  const focusRect = hasUsableDOMRect(focusDOMRect)
    ? toViewportRect(focusDOMRect)
    : null;
  const rects =
    collapsed || typeof domRange.getClientRects !== 'function'
      ? []
      : Array.from(domRange.getClientRects(), toViewportRect);
  const boundingRect = unionRects(rects) ?? focusRect;

  if (!boundingRect) return null;

  return Object.freeze({
    boundingRect,
    focusRect,
    rects: Object.freeze(rects),
  });
};

export function createRangeGeometryOwner<
  V extends Value,
  TPlugins extends readonly unknown[],
>(
  editor: Editor<V, TPlugins>,
  source: RangeGeometrySource | null,
  editableRef: RefObject<HTMLElement | null>
): RangeGeometryOwner;
export function createRangeGeometryOwner(
  editor: GeometryEditor,
  source: RangeGeometrySource | null,
  editableRef: RefObject<HTMLElement | null>
): RangeGeometryOwner {
  const listeners = new Set<() => void>();
  let activeLeases = 0;
  let bindingGeneration = 0;
  let coordinator: GeometryCoordinator | null = null;
  let editable: HTMLElement | null = null;
  let range: Range | null = null;
  let rangeDirty = true;
  let kept: KeptRangeDOM | null = null;
  // A published snapshot whose render has not committed yet. That render
  // follows the measure in the same task, so measuring again reads the same
  // layout: N moved carets would cost 3N measures instead of N.
  let publishing = false;
  let releaseCoordinator: (() => void) | null = null;
  let snapshot: RangeGeometry | null = null;
  let unsubscribeRange: (() => void) | null = null;
  let unsubscribeViewState: (() => void) | null = null;
  let view: GeometryEditor | null = null;

  const resolveKept = (
    currentView: GeometryEditor,
    currentEditable: HTMLElement,
    currentRange: Range
  ): RangeDOM | null => {
    if (
      kept?.range === currentRange &&
      kept.view === currentView &&
      kept.editable === currentEditable &&
      isRangeDOMKept(kept)
    ) {
      return kept.resolved;
    }

    const resolved = resolveRangeDOM(
      currentView,
      currentEditable,
      currentRange
    );

    kept = resolved
      ? keepRangeDOM(resolved, currentRange, currentView, currentEditable)
      : null;

    return resolved;
  };

  const measure = () => {
    if (!source || activeLeases === 0) return;
    if (rangeDirty) {
      range = view && 'read' in source ? source.read(view) : null;
      rangeDirty = false;
    }
    const rects =
      view && editable?.isConnected && EDITOR_TO_ELEMENT.get(view) === editable
        ? 'measure' in source
          ? source.measure(view, editable)
          : range
            ? measureRangeDOM(editable, resolveKept(view, editable, range))
            : null
        : null;
    const next =
      rects && editable
        ? withClip(rects, coordinator?.readArea(editable) ?? null)
        : null;

    if (isGeometryEqual(snapshot, next)) return;

    snapshot = next;
    publishing = listeners.size > 0;
    listeners.forEach((listener) => listener());
  };

  const request = () => {
    if (!source || activeLeases === 0) return;

    publishing = false;
    rangeDirty = true;
    if (coordinator) coordinator.request(scope);
    else measure();
  };

  const clearViewSubscriptions = () => {
    bindingGeneration += 1;
    unsubscribeRange?.();
    unsubscribeViewState?.();
    unsubscribeRange = null;
    unsubscribeViewState = null;
    range = null;
    rangeDirty = true;
    kept = null;
  };

  const syncBinding = () => {
    const nextEditable = editableRef.current;
    const nextView = nextEditable?.isConnected
      ? resolveViewEditor(editor, nextEditable)
      : null;

    if (editable === nextEditable && view === nextView) return;

    const previousEditable = editable;

    publishing = false;

    clearViewSubscriptions();
    editable = nextEditable;
    view = nextView;
    if (previousEditable !== nextEditable) {
      releaseCoordinator?.();
      releaseCoordinator = null;
      coordinator = null;
    }
    if (!view || !editable?.isConnected) {
      releaseCoordinator?.();
      releaseCoordinator = null;
      coordinator = null;
      editable = null;
      view = null;
      return;
    }

    if (source) {
      const generation = bindingGeneration;
      const notify = () => {
        if (
          activeLeases === 0 ||
          generation !== bindingGeneration ||
          view !== nextView
        ) {
          return;
        }
        request();
      };

      unsubscribeRange = source.subscribe(view, notify);
      unsubscribeViewState = subscribeEditorViewState(view, notify);
    }
    coordinator ??= getGeometryCoordinator(editor, editable.ownerDocument);
    releaseCoordinator ??= coordinator.register(scope, editable);
    coordinator.syncBinding(editable);
  };

  const scope: GeometryCoordinatorScope = {
    bindingChanged: () => {
      syncBinding();
      if (source) request();
    },
    getEditable: () => editable,
    getView: () => view,
    refresh: source ? measure : null,
  };

  const refresh = () => {
    if (activeLeases === 0) return;

    syncBinding();
    if (!source) return;

    rangeDirty = true;
    measure();
  };

  return {
    activate() {
      activeLeases += 1;
      if (activeLeases === 1) refresh();
      let released = false;

      return () => {
        if (released) return;

        released = true;
        activeLeases -= 1;
        queueMicrotask(() => {
          if (activeLeases > 0) return;

          clearViewSubscriptions();
          releaseCoordinator?.();
          releaseCoordinator = null;
          coordinator = null;
          editable = null;
          view = null;
          snapshot = null;
        });
      };
    },
    getServerSnapshot: () => null,
    getSnapshot: () => snapshot,
    readArea() {
      const target = editableRef.current;

      if (!target?.isConnected) return null;
      if (activeLeases === 0) {
        return resolveViewEditor(editor, target)
          ? readClipArea(walkClipChain(target, { self: true }))
          : null;
      }
      if (target !== editable || !coordinator) syncBinding();

      return coordinator ? coordinator.readArea(target) : null;
    },
    refresh,
    refreshAfterRender() {
      if (publishing && editableRef.current === editable) {
        publishing = false;
        return;
      }

      publishing = false;
      refresh();
      queueMicrotask(refresh);
    },
    subscribe(listener) {
      listeners.add(listener);

      return () => listeners.delete(listener);
    },
  };
}

export const useRangeGeometryOwner = (
  owner: RangeGeometryOwner
): RangeGeometry | null => {
  useIsomorphicLayoutEffect(() => owner.activate(), [owner]);
  useIsomorphicLayoutEffect(() => owner.refreshAfterRender());

  return useSyncExternalStore(
    owner.subscribe,
    owner.getSnapshot,
    owner.getServerSnapshot
  );
};
