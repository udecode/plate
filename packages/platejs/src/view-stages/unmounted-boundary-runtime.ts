import type React from 'react';

import {
  type Commit,
  NodeApi,
  DOMHostPort,
  type Editor,
  isElementNode,
  isTextNode,
  type NodeKey,
  type Path,
  pathCompare,
  pathEquals,
  type Point,
  type TextSelection,
} from '../core';
import {
  fromDOMPoint,
  type MountedBlockSlotView,
  type MountedEditorHandle,
} from '../dom';
import { toDOMPoint } from '../dom/reconciler';
import {
  type DOMSelectionPoints,
  readDOMSelectionPoints,
  sameDOMSelectionPoints,
  writeDOMSelectionPoints,
} from '../dom/selection-writes';
import type { PaginationViewportBridge } from '../react/pagination-bridge';
import {
  collectBlockTextClientRects,
  comparePoints,
  type CompiledStructuralDecorations,
  findHiddenBoundaryInRegistry,
  getBlockFirstPoint,
  getBlockLastPoint,
  getDocumentSelection,
  getRootFirstPoint,
  getRootLastPoint,
  type HiddenBoundaryEntry,
  type HiddenBoundaryRegistry,
  isContentDOMMounted,
  isEventOwnedByEditable,
  normalizeRoot,
  isUnknownPreservedElement,
  readProjectedViewSelection,
  writeProjectedViewSelection,
} from '../react/plate-view-lazy-shared';
import type { ResolvedViewProps } from '../react/view-stages';
import type { BoundWidgetConfig } from '../react/widgets';
import { mainOwnerBlockIndex, readCaretAt } from './view-interactions';

export interface UnmountedBoundaryControllerContext {
  readonly clearNativeSelectionInEditable: () => void;
  readonly compiledDecorationsRef: React.RefObject<CompiledStructuralDecorations>;
  readonly editor: Editor;
  readonly effectiveReadOnlyRef: React.RefObject<boolean>;
  readonly el: HTMLDivElement;
  readonly externalTextRuntime: {
    readonly hasEntry: (key: NodeKey) => boolean;
    readonly hasEntryAtLeafPath: (path: Path) => boolean;
  };
  readonly getContractDisposed: () => boolean;
  readonly getLiveWidgetMap: () => ReadonlyMap<string, BoundWidgetConfig<any>>;
  readonly getSuppressProjectedSelChange: () => boolean;
  readonly handle: MountedEditorHandle;
  readonly hiddenBoundaryRegistry: HiddenBoundaryRegistry;
  readonly isComposingRef: React.RefObject<boolean>;
  readonly isPagedVirtualized: boolean;
  readonly normViewRoot: string | undefined;
  readonly pagedWidgetPinsRef: React.RefObject<Set<number>>;
  readonly paginationBridgeRef: React.RefObject<PaginationViewportBridge | null>;
  readonly propsRef: React.RefObject<ResolvedViewProps>;
  readonly resolvedScrollContainer: HTMLElement | null | undefined;
  readonly root: string | undefined;
  readonly setSuppressProjectedSelChange: (next: boolean) => void;
  readonly viewRootKey: string;
}

export interface UnmountedBoundaryController {
  readonly cleanup: () => void;
  readonly clearViewportBackedSelectionState: () => void;
  readonly handleCommit: (commit: Commit) => void;
  readonly nominateRenderContractSelection: () => void;
  readonly projectVisibleSelectionForUnmounted: () => void;
  readonly resetOmittedChildren: () => void;
  readonly resolveMainOwnerBlockIndex: (childRoot: string) => number | null;
  readonly shouldGuardProjectedSelection: (
    domSel: globalThis.Selection | null
  ) => boolean;
  readonly syncSelectionPins: (nextIndices: readonly number[]) => void;
}

export function attachUnmountedBoundaryController(
  ctx: UnmountedBoundaryControllerContext
): UnmountedBoundaryController {
  const {
    clearNativeSelectionInEditable,
    compiledDecorationsRef,
    editor,
    effectiveReadOnlyRef,
    el,
    externalTextRuntime,
    getContractDisposed,
    getLiveWidgetMap,
    getSuppressProjectedSelChange,
    handle,
    hiddenBoundaryRegistry,
    isComposingRef,
    isPagedVirtualized,
    normViewRoot,
    pagedWidgetPinsRef,
    paginationBridgeRef,
    propsRef,
    resolvedScrollContainer,
    root,
    setSuppressProjectedSelChange,
  } = ctx;

  const isEventOwnedByThisEditable = (target: EventTarget | null): boolean =>
    isEventOwnedByEditable(el, target);

  const doc = el.ownerDocument;
  const isVirtualized = () =>
    el.getAttribute('data-editor-virtualized') === 'true' ||
    el.getAttribute('data-editor-paged-virtualized') === 'true';
  const readSelection = () => {
    const sel = editor.read.selection();
    return sel?.kind === 'text' && normalizeRoot(sel.root) === normViewRoot
      ? sel
      : null;
  };
  const selectionAt = (anchor: Point, focus: Point): TextSelection => ({
    anchor,
    focus,
    kind: 'text',
    ...(normViewRoot !== undefined ? { root: normViewRoot } : {}),
  });
  const select = (anchor: Point, focus: Point, origin = 'dom:selection') => {
    editor.tx((tx) => tx.setSelection(selectionAt(anchor, focus)), {
      origin,
      save: false,
    });
  };
  const findHiddenBoundaryForPath = (path: Path) =>
    findHiddenBoundaryInRegistry(hiddenBoundaryRegistry, path);

  type OmittedChildCandidate = {
    readonly childKey: NodeKey;
    readonly childPath: Path;
    readonly parentPath: Path;
    readonly parentType: string;
  };
  const reportedOmittedChildren = new Set<NodeKey>();
  const pendingContractProbes: Path[] = [];
  const activeContractCancels = new Set<() => void>();
  let firstLookCancel: (() => void) | null = null;
  let localDisposed = false;

  const scheduleFrameThenMacrotask = (fn: () => void): (() => void) => {
    let rafId: number | null = null;
    let timerId: ReturnType<typeof setTimeout> | null = null;
    let cancelled = false;
    const cancel = () => {
      cancelled = true;
      if (rafId !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      if (timerId !== null) {
        clearTimeout(timerId);
        timerId = null;
      }
      activeContractCancels.delete(cancel);
    };
    activeContractCancels.add(cancel);
    const runMacrotask = () => {
      rafId = null;
      if (cancelled || localDisposed || getContractDisposed()) return;
      timerId = setTimeout(() => {
        timerId = null;
        activeContractCancels.delete(cancel);
        if (!cancelled && !(localDisposed || getContractDisposed())) fn();
      }, 0);
    };
    if (typeof requestAnimationFrame === 'function') {
      rafId = requestAnimationFrame(runMacrotask);
    } else {
      runMacrotask();
    }
    return cancel;
  };

  const findOmittedChildCandidate = (
    probePath: Path
  ): OmittedChildCandidate | null => {
    if (!propsRef.current.components || probePath.length < 2) {
      return null;
    }
    if (findHiddenBoundaryForPath(probePath)) return null;
    const holes = handle.getActiveHoles?.();
    if (!holes || holes.size === 0) return null;
    const liveMap = getLiveWidgetMap();
    for (let depth = 1; depth < probePath.length; depth += 1) {
      const parentPath = probePath.slice(0, depth);
      const childPath = probePath.slice(0, depth + 1);
      const parentNode = editor.read.node(parentPath, root);
      const childNode = editor.read.node(childPath, root);
      if (!parentNode || !isElementNode(parentNode) || !childNode) {
        return null;
      }
      if (
        editor.kit.schema.isVoid(parentNode.type) ||
        parentNode.type === 'table' ||
        parentNode.type === 'table-row' ||
        parentNode.type === 'tr' ||
        parentNode.type === 'tableRow' ||
        (liveMap.has(parentNode.type) &&
          !propsRef.current.components[parentNode.type]) ||
        (propsRef.current.unknownWidget &&
          isUnknownPreservedElement(editor, parentNode))
      ) {
        continue;
      }
      const blockDeco =
        depth === 1
          ? compiledDecorationsRef.current.blockBundles.get(parentPath[0])
          : undefined;
      if (blockDeco && (blockDeco.fold || blockDeco.hasInline)) continue;
      const parentKey = editor.read.key(parentNode, root);
      if (parentKey === null) continue;
      if (externalTextRuntime.hasEntry(parentKey)) continue;
      const hole = holes.get(parentKey);
      if (!hole?.contentDOM) continue;
      if (!isContentDOMMounted(hole.contentDOM)) {
        const childKey = editor.read.key(childNode, root);
        if (childKey === null) return null;
        return {
          childKey,
          childPath,
          parentPath,
          parentType: parentNode.type,
        };
      }
    }
    return null;
  };

  const reportOmittedChild = (candidate: OmittedChildCandidate) => {
    const message = `Editor render-element selection-export check failed: renderElement for "${candidate.parentType}" at ${candidate.parentPath.join('.')} omitted editable child ${candidate.childPath.join('.')} without a DOM coverage boundary. Render children or register a DOMCoverage boundary.`;
    const err = new Error(message);
    const reportFn = (
      globalThis as { readonly reportError?: (e: unknown) => void }
    ).reportError;
    if (typeof reportFn === 'function') {
      try {
        reportFn(err);
        return;
      } catch {
        // fall through to console.error
      }
    }
    globalThis.console?.error(err);
  };

  const runFirstRenderContractLook = () => {
    firstLookCancel = null;
    if (localDisposed || getContractDisposed() || isComposingRef.current) {
      return;
    }
    const probes = pendingContractProbes.splice(0);
    const remembered: Array<{
      readonly candidate: OmittedChildCandidate;
      readonly probePath: Path;
    }> = [];
    const seenChildKeys = new Set<NodeKey>();
    for (const probePath of probes) {
      const candidate = findOmittedChildCandidate(probePath);
      if (
        !candidate ||
        reportedOmittedChildren.has(candidate.childKey) ||
        seenChildKeys.has(candidate.childKey)
      ) {
        continue;
      }
      seenChildKeys.add(candidate.childKey);
      remembered.push({ candidate, probePath });
    }
    if (remembered.length === 0) return;
    scheduleFrameThenMacrotask(() => {
      if (localDisposed || getContractDisposed() || isComposingRef.current) {
        return;
      }
      for (const { candidate, probePath } of remembered) {
        if (reportedOmittedChildren.has(candidate.childKey)) continue;
        const latest = findOmittedChildCandidate(probePath);
        if (!latest || latest.childKey !== candidate.childKey) continue;
        reportedOmittedChildren.add(latest.childKey);
        reportOmittedChild(latest);
      }
    });
  };

  const nominateRenderContractSelection = () => {
    if (!propsRef.current.components) return;
    const sel = readSelection();
    if (!sel) return;
    const endpoints: Path[] = [sel.anchor.path];
    if (!pathEquals(sel.anchor.path, sel.focus.path)) {
      endpoints.push(sel.focus.path);
    }
    let added = false;
    for (const ep of endpoints) {
      if (ep.length >= 2) {
        pendingContractProbes.push(ep);
        added = true;
      }
    }
    if (added && !firstLookCancel) {
      firstLookCancel = scheduleFrameThenMacrotask(runFirstRenderContractLook);
    }
  };

  const resolveMountedPointDOM = (
    pt: Point
  ): readonly [Node, number] | null => {
    if (findHiddenBoundaryForPath(pt.path)) return null;
    const domHost = editor.getPort(DOMHostPort);
    const raw = (domHost?.resolveDOMPoint?.(pt) ?? null) as
      | readonly [Node, number]
      | { readonly node: Node; readonly offset: number }
      | null;
    let node: Node | null = null;
    let offset = 0;
    if (Array.isArray(raw) && raw.length >= 2) {
      [node, offset] = raw;
    } else if (
      raw &&
      typeof raw === 'object' &&
      'node' in raw &&
      'offset' in raw
    ) {
      ({ node, offset } = raw);
    }
    if (!node || !node.isConnected || !el.contains(node)) {
      const slotView = {
        getBlockElement: (idx: number) => handle.getBlockElement(idx),
      } as unknown as MountedBlockSlotView;
      const fallback = toDOMPoint(slotView, pt, null, (idx) =>
        editor.read.blockAt(idx, normViewRoot)
      );
      if (!fallback) return null;
      [node, offset] = fallback;
    }
    if (!node.isConnected || !el.contains(node)) return null;
    const hostEl =
      node.nodeType === 1 ? (node as HTMLElement) : node.parentElement;
    if (hostEl?.closest('[data-editor-hidden-slot="true"]')) return null;
    return [node, offset];
  };

  const isPointMountedInView = (pt: Point): boolean =>
    resolveMountedPointDOM(pt) !== null;

  const hasUnmountedBlocksBetween = (anchor: Point, focus: Point): boolean => {
    const aIdx = anchor.path[0] ?? 0;
    const fIdx = focus.path[0] ?? 0;
    const lo = Math.min(aIdx, fIdx);
    const hi = Math.max(aIdx, fIdx);
    for (let i = lo; i <= hi; i += 1) {
      if (!handle.getBlockElement(i)) return true;
    }
    return false;
  };

  pagedWidgetPinsRef.current.clear();
  if (isPagedVirtualized) {
    el.removeAttribute('data-editor-virtualized');
    el.setAttribute('data-editor-paged-virtualized', 'true');
    const initialPlan = paginationBridgeRef.current?.pagedViewportPlan;
    if (initialPlan) {
      for (const idx of initialPlan.indexes) {
        handle.pinBlock?.(idx, 'widget');
        pagedWidgetPinsRef.current.add(idx);
      }
      paginationBridgeRef.current?.notifyMountedBlocksChanged();
    }
  } else {
    el.removeAttribute('data-editor-paged-virtualized');
  }

  const pinnedSelectionIndices = new Set<number>();
  const syncSelectionPins = (nextIndices: readonly number[]) => {
    const nextSet = new Set(nextIndices);
    for (const prev of pinnedSelectionIndices) {
      if (!nextSet.has(prev)) {
        handle.unpinBlock?.(prev, 'selection');
        pinnedSelectionIndices.delete(prev);
      }
    }
    for (const idx of nextSet) {
      if (!pinnedSelectionIndices.has(idx)) {
        handle.pinBlock?.(idx, 'selection');
        pinnedSelectionIndices.add(idx);
      }
    }
  };

  let projectedUnmountedSel: DOMSelectionPoints | 'caret' | 'viewport' | null =
    null;
  let activeTouchPointer = false;
  let recentTouchEndUntil = 0;
  let activeNonShiftPointer = false;
  let drag: {
    readonly anchor: Point;
    readonly shift: boolean;
    readonly startX: number;
    readonly startY: number;
    moved: boolean;
  } | null = null;
  let forceViewportBackedMode = false;
  let preferPinnedNativeForSelection = false;
  let virtualShiftPreferredX: number | null = null;

  const findVisibleEdgeDOMPoint = (
    towardStart: boolean,
    sameBlockIdx: number | null,
    mountedNode: Node
  ): readonly [Node, number] | null => {
    let searchRoot: HTMLElement = el;
    if (sameBlockIdx !== null) {
      const mountedEl =
        mountedNode.nodeType === 1
          ? (mountedNode as HTMLElement)
          : mountedNode.parentElement;
      const sliceHost = mountedEl?.closest<HTMLElement>(
        '[data-editor-content-slice]'
      );
      if (sliceHost && el.contains(sliceHost)) {
        searchRoot = sliceHost;
      }
    }
    const walker = doc.createTreeWalker(searchRoot, NodeFilter.SHOW_TEXT);
    let last: Text | null = null;
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const parent = node.parentElement;
      if (
        !parent ||
        parent.closest(
          '[data-editor-dom-coverage-boundary], [data-editor-hidden-slot="true"], [data-foreign-surface], [contenteditable="false"]'
        )
      ) {
        continue;
      }
      if (towardStart) return [node, 0];
      last = node as Text;
    }
    return last ? [last, last.length] : null;
  };

  const clearViewportBackedSelectionState = () => {
    if (el.hasAttribute('data-editor-viewport-selection')) {
      el.removeAttribute('data-editor-viewport-selection');
    }
    const curVs = readProjectedViewSelection(editor);
    if (curVs?.viewportBacked) {
      const vsRoot =
        curVs.anchor.point.root === 'main'
          ? undefined
          : curVs.anchor.point.root;
      if (vsRoot === normViewRoot) {
        writeProjectedViewSelection(editor, null);
      }
    }
  };

  const applyNativeDomSelection = (
    anchorDom: readonly [Node, number],
    focusDom: readonly [Node, number],
    backward: boolean
  ): globalThis.Selection | null => {
    const domSel = getDocumentSelection(el.ownerDocument);
    if (!domSel) return null;
    setSuppressProjectedSelChange(true);
    try {
      writeDOMSelectionPoints(
        domSel,
        anchorDom[0],
        anchorDom[1],
        focusDom[0],
        focusDom[1],
        { backward, doc: el.ownerDocument }
      );
    } finally {
      setSuppressProjectedSelChange(false);
    }
    return domSel;
  };

  const resolveMainOwnerBlockIndex = (childRoot: string) =>
    mainOwnerBlockIndex(editor, childRoot);

  const resetProjection = (owner: number | null = null) => {
    syncSelectionPins(owner === null ? [] : [owner]);
    forceViewportBackedMode = false;
    preferPinnedNativeForSelection = false;
    projectedUnmountedSel = null;
    clearViewportBackedSelectionState();
  };
  const leaveViewportSelection = () => {
    const wasViewportBacked =
      el.getAttribute('data-editor-viewport-selection') === 'viewport-backed' ||
      Boolean(readProjectedViewSelection(editor)?.viewportBacked);
    clearViewportBackedSelectionState();
    return wasViewportBacked;
  };
  const projectVisibleSelectionForUnmounted = () => {
    const sel = editor.read.selection();
    const selRoot = normalizeRoot(sel && 'root' in sel ? sel.root : undefined);
    if (normViewRoot === undefined && selRoot !== undefined) {
      resetProjection(resolveMainOwnerBlockIndex(selRoot));
      return;
    }
    if (
      sel?.kind !== 'text' ||
      selRoot !== normViewRoot ||
      externalTextRuntime.hasEntryAtLeafPath(sel.anchor.path) ||
      externalTextRuntime.hasEntryAtLeafPath(sel.focus.path)
    ) {
      resetProjection();
      return;
    }
    const virtualized = isVirtualized();
    let unmountedBetween = false;
    let useViewport = false;
    if (virtualized) {
      const totalBlocks = editor.read.blockCount(normViewRoot);
      const anchorIdx = sel.anchor.path[0] ?? 0;
      const focusIdx = sel.focus.path[0] ?? 0;
      const isCollapsed =
        pathEquals(sel.anchor.path, sel.focus.path) &&
        sel.anchor.offset === sel.focus.offset;
      if (isCollapsed) {
        syncSelectionPins([]);
        forceViewportBackedMode = false;
        preferPinnedNativeForSelection = false;
        const wasViewportBacked = leaveViewportSelection();
        const collapsedDom = resolveMountedPointDOM(sel.anchor);
        if (
          (wasViewportBacked || projectedUnmountedSel === 'caret') &&
          collapsedDom &&
          el.ownerDocument.activeElement === el
        ) {
          applyNativeDomSelection(collapsedDom, collapsedDom, false);
        }
        // Chromium creates a caret in the first visible row on the next keydown.
        projectedUnmountedSel = collapsedDom ? null : 'caret';
        return;
      }

      const lastOrigin = editor.lastCommit()?.meta?.origin ?? '';
      unmountedBetween = hasUnmountedBlocksBetween(sel.anchor, sel.focus);
      const isSelectAll =
        lastOrigin === 'input:selectAll' ||
        (Math.min(anchorIdx, focusIdx) === 0 &&
          Math.max(anchorIdx, focusIdx) === totalBlocks - 1 &&
          unmountedBetween);
      const usePinnedNative =
        !forceViewportBackedMode &&
        !isSelectAll &&
        (totalBlocks < 1000 || preferPinnedNativeForSelection);

      syncSelectionPins(usePinnedNative ? [anchorIdx, focusIdx] : []);
      useViewport =
        !usePinnedNative &&
        (unmountedBetween || isSelectAll || forceViewportBackedMode);
    }

    const anchorDom = resolveMountedPointDOM(sel.anchor);
    const focusDom = resolveMountedPointDOM(sel.focus);
    const direction = comparePoints(sel.anchor, sel.focus);
    if (virtualized && (useViewport || !anchorDom || !focusDom)) {
      syncSelectionPins([]);
      el.setAttribute('data-editor-viewport-selection', 'viewport-backed');
      const withRoot = (point: Point) =>
        normViewRoot === undefined ? point : { ...point, root: normViewRoot };
      clearNativeSelectionInEditable();
      writeProjectedViewSelection(editor, {
        anchor: { point: withRoot(sel.anchor) },
        focus: { point: withRoot(sel.focus) },
        segments: { backward: direction > 0 },
        viewportBacked: true,
      });
      projectedUnmountedSel = 'viewport';
      return;
    }

    if (anchorDom && focusDom) {
      const wasViewportBacked = leaveViewportSelection();
      if (doc.activeElement === el && (wasViewportBacked || unmountedBetween)) {
        const domSel = getDocumentSelection(doc);
        if (
          wasViewportBacked ||
          !domSel?.rangeCount ||
          domSel.anchorNode !== anchorDom[0] ||
          domSel.anchorOffset !== anchorDom[1] ||
          domSel.focusNode !== focusDom[0] ||
          domSel.focusOffset !== focusDom[1]
        ) {
          applyNativeDomSelection(anchorDom, focusDom, direction > 0);
        }
      }
      if (virtualized) {
        projectedUnmountedSel = unmountedBetween
          ? readDOMSelectionPoints(getDocumentSelection(doc))
          : null;
        return;
      }
      let hiddenBetween = false;
      if (direction && hiddenBoundaryRegistry.entries.size) {
        const lo = direction < 0 ? sel.anchor : sel.focus;
        const hi = direction < 0 ? sel.focus : sel.anchor;
        for (const entry of hiddenBoundaryRegistry.entries.values()) {
          if (
            entry.selectionPolicy !== 'skip' &&
            pathCompare(entry.fromPath, lo.path) > 0 &&
            pathCompare(entry.toPath, hi.path) < 0
          ) {
            hiddenBetween = true;
            break;
          }
        }
      }
      if (!hiddenBetween) {
        projectedUnmountedSel = null;
        return;
      }
    }
    const mountedDom = focusDom ?? anchorDom;
    const towardStart = focusDom ? direction < 0 : direction > 0;
    const sameBlock =
      (anchorDom && focusDom) || sel.anchor.path[0] === sel.focus.path[0];
    const edgeDom =
      mountedDom &&
      findVisibleEdgeDOMPoint(
        towardStart,
        sameBlock ? (sel.focus.path[0] ?? null) : null,
        mountedDom[0]
      );
    if (!edgeDom || !mountedDom) {
      projectedUnmountedSel = null;
      return;
    }
    const domSel = applyNativeDomSelection(
      focusDom ? edgeDom : mountedDom,
      focusDom ?? edgeDom,
      Boolean(focusDom) !== towardStart
    );
    if (domSel) projectedUnmountedSel = readDOMSelectionPoints(domSel);
  };

  const probeAt = (
    x: number,
    y: number,
    hintIdx?: number,
    requireOwner = true
  ) => {
    const hit = readCaretAt(doc, x, y);
    if (
      !hit ||
      !el.contains(hit.node) ||
      (requireOwner && !isEventOwnedByThisEditable(hit.node))
    ) {
      return null;
    }
    return fromDOMPoint(
      el,
      (idx) => editor.read.blockAt(idx, normViewRoot),
      hit.node,
      hit.offset,
      hintIdx
    );
  };
  const resolveCoordsToModelPoint = (
    clientX: number,
    clientY: number
  ): Point | null => {
    let targetBlockEl: (HTMLElement & { __edBlockIdx?: number }) | null = null;
    let bestDist = Infinity;
    for (const ch of el.children as unknown as Iterable<
      HTMLElement & { __edBlockIdx?: number }
    >) {
      if (typeof ch.__edBlockIdx !== 'number') continue;
      const rect = ch.getBoundingClientRect();
      if (rect.height === 0 && rect.width === 0) continue;
      if (clientY >= rect.top && clientY <= rect.bottom) {
        targetBlockEl = ch;
        bestDist = 0;
        break;
      }
      const dist =
        clientY < rect.top ? rect.top - clientY : clientY - rect.bottom;
      if (dist < bestDist) {
        bestDist = dist;
        targetBlockEl = ch;
      }
    }

    if (targetBlockEl && typeof targetBlockEl.__edBlockIdx === 'number') {
      const blockIdx = targetBlockEl.__edBlockIdx;
      const rects = collectBlockTextClientRects(targetBlockEl);
      if (rects.length > 0) {
        let bestLineY = rects[0].top + rects[0].height / 2;
        let bestLineDist = Math.abs(clientY - bestLineY);
        for (const r of rects) {
          const cy = r.top + r.height / 2;
          const d = Math.abs(clientY - cy);
          if (d < bestLineDist) {
            bestLineDist = d;
            bestLineY = cy;
          }
        }
        let lineLeft = Infinity;
        let lineRight = -Infinity;
        for (const r of rects) {
          const cy = r.top + r.height / 2;
          if (Math.abs(cy - bestLineY) <= 6) {
            if (r.left < lineLeft) lineLeft = r.left;
            if (r.right > lineRight) lineRight = r.right;
          }
        }
        if (Number.isFinite(lineLeft) && Number.isFinite(lineRight)) {
          if (clientX > lineLeft + 1 && clientX < lineRight - 1) {
            const rawPt = probeAt(clientX, clientY, blockIdx);
            if (rawPt && rawPt.path[0] === blockIdx) return rawPt;
          }
          if (clientX >= lineRight - 1) {
            const maxBottom = Math.max(...rects.map((r) => r.bottom));
            if (bestLineY >= maxBottom - 10) {
              const lastPt = getBlockLastPoint(editor, blockIdx, normViewRoot);
              if (lastPt) return lastPt;
            }
            const rightPt = probeAt(lineRight - 1, bestLineY, blockIdx);
            if (rightPt && rightPt.path[0] === blockIdx) return rightPt;
          }
          const clampedX = Math.max(
            lineLeft + 1,
            Math.min(clientX, lineRight - 1)
          );
          const linePt = probeAt(clampedX, bestLineY, blockIdx);
          if (linePt && linePt.path[0] === blockIdx) return linePt;
        }
      }
    }
    return probeAt(clientX, clientY);
  };

  const onUnmountedShiftMouseDown = (rawEv: Event) => {
    if (rawEv.defaultPrevented) return;
    const ev = rawEv as MouseEvent;
    if (ev.button !== 0 || !isEventOwnedByThisEditable(ev.target)) {
      return;
    }
    virtualShiftPreferredX = null;
    const isVirtualizedEditable = isVirtualized();
    const modified = ev.altKey || ev.ctrlKey || ev.metaKey;
    const startDrag = (anchor: Point) => ({
      anchor,
      moved: false,
      shift: ev.shiftKey,
      startX: ev.clientX,
      startY: ev.clientY,
    });
    if (!ev.shiftKey) {
      if (projectedUnmountedSel === 'caret') projectedUnmountedSel = null;
      activeNonShiftPointer = true;
      forceViewportBackedMode = false;
      preferPinnedNativeForSelection = false;
      const anchor =
        isVirtualizedEditable &&
        !modified &&
        resolveCoordsToModelPoint(ev.clientX, ev.clientY);
      drag = anchor ? startDrag(anchor) : null;
      return;
    }
    if (modified) return;
    drag = null;
    const sel = readSelection();
    if (!sel) return;
    const clickedPt = resolveCoordsToModelPoint(ev.clientX, ev.clientY);
    if (!clickedPt) return;
    const anchorMounted = isPointMountedInView(sel.anchor);
    const unmountedBetween =
      isVirtualizedEditable && hasUnmountedBlocksBetween(sel.anchor, clickedPt);
    if (anchorMounted && !unmountedBetween) return;
    // native-override: extend selection to clicked point across unmounted virtualized blocks via model
    ev.preventDefault();
    ev.stopImmediatePropagation();
    if (el.ownerDocument.activeElement !== el) {
      el.focus({ preventScroll: true });
    }
    drag = startDrag(sel.anchor);
    const totalBlocks = editor.read.blockCount(normViewRoot);
    if (isVirtualizedEditable) {
      forceViewportBackedMode = false;
      preferPinnedNativeForSelection = totalBlocks < 1000;
      if (preferPinnedNativeForSelection) {
        syncSelectionPins([sel.anchor.path[0] ?? 0, clickedPt.path[0] ?? 0]);
      }
    }
    select(sel.anchor, clickedPt, 'dom:shift-click');
    projectVisibleSelectionForUnmounted();
  };

  const onShiftDragMouseMove = (rawEv: Event) => {
    const ev = rawEv as MouseEvent;
    if (!drag) return;
    if ((ev.buttons & 1) === 0) {
      drag = null;
      return;
    }
    const { anchor, moved, shift, startX, startY } = drag;
    if (!moved && Math.hypot(ev.clientX - startX, ev.clientY - startY) < 4) {
      return;
    }
    const next = resolveCoordsToModelPoint(ev.clientX, ev.clientY);
    if (
      !next ||
      (!shift &&
        !moved &&
        isPointMountedInView(anchor) &&
        !hasUnmountedBlocksBetween(anchor, next))
    ) {
      return;
    }
    drag.moved = true;
    forceViewportBackedMode = true;
    preferPinnedNativeForSelection = false;
    // native-override: extend a drag across unmounted blocks through the model
    ev.preventDefault();
    select(anchor, next, shift ? 'dom:shift-drag' : 'dom:virtual-drag');
    projectVisibleSelectionForUnmounted();
  };

  const onShiftDragMouseUp = () => {
    activeNonShiftPointer = false;
    drag = null;
  };

  const onUnmountedTouchPointerDown = (rawEv: Event) => {
    const ev = rawEv as PointerEvent;
    if (ev.pointerType === 'touch') activeTouchPointer = true;
    else recentTouchEndUntil = 0;
  };
  const onUnmountedTouchPointerEnd = (rawEv: Event) => {
    const ev = rawEv as PointerEvent;
    if (ev.pointerType === 'touch') {
      activeTouchPointer = false;
      recentTouchEndUntil = performance.now() + 150;
    }
  };

  let pendingMaterializeSel: {
    readonly anchor: Point;
    readonly expiresAt: number;
    readonly focus: Point;
  } | null = null;

  const materialize = (
    anchor: Point,
    focus: Point,
    boundary: HiddenBoundaryEntry | null
  ) => {
    if (boundary?.selectionPolicy !== 'materialize') return;
    pendingMaterializeSel = {
      anchor,
      focus,
      expiresAt: performance.now() + 1000,
    };
    boundary.onMaterialize?.({
      boundary: { boundaryId: boundary.boundaryId },
      range: { anchor, focus },
      rangeRole: 'focus',
      reason: 'selection',
    });
  };
  const tryApplyPendingMaterializeSelection = () => {
    if (!pendingMaterializeSel) return;
    if (performance.now() > pendingMaterializeSel.expiresAt) {
      pendingMaterializeSel = null;
      return;
    }
    const focusDom = resolveMountedPointDOM(pendingMaterializeSel.focus);
    if (!focusDom) return;
    const target = pendingMaterializeSel;
    pendingMaterializeSel = null;
    const curSel = editor.read.selection();
    const needsModelRestore =
      !curSel ||
      curSel.kind !== 'text' ||
      !pathEquals(curSel.anchor.path, target.anchor.path) ||
      curSel.anchor.offset !== target.anchor.offset ||
      !pathEquals(curSel.focus.path, target.focus.path) ||
      curSel.focus.offset !== target.focus.offset;
    if (needsModelRestore) {
      select(target.anchor, target.focus, 'dom:boundary-nav');
    }
    const anchorDom = resolveMountedPointDOM(target.anchor);
    if (anchorDom) {
      applyNativeDomSelection(
        anchorDom,
        focusDom,
        comparePoints(target.anchor, target.focus) > 0
      );
    }
    projectVisibleSelectionForUnmounted();
  };

  const unsubBoundaryRegistry = hiddenBoundaryRegistry.subscribe(() => {
    if (!(localDisposed || getContractDisposed())) {
      queueMicrotask(() => {
        if (!(localDisposed || getContractDisposed())) {
          tryApplyPendingMaterializeSelection();
        }
      });
    }
  });

  const isTouchWordRangeSelection = (
    domSel: globalThis.Selection | null
  ): boolean =>
    Boolean(
      (activeTouchPointer || performance.now() <= recentTouchEndUntil) &&
      domSel &&
      !domSel.isCollapsed &&
      domSel.anchorNode &&
      domSel.focusNode &&
      el.contains(domSel.anchorNode) &&
      el.contains(domSel.focusNode)
    );

  const shouldGuardProjectedSelection = (
    domSel: globalThis.Selection | null
  ): boolean => {
    if (getSuppressProjectedSelChange()) return true;
    if (
      pendingMaterializeSel &&
      performance.now() <= pendingMaterializeSel.expiresAt
    ) {
      return true;
    }
    if (!projectedUnmountedSel) return false;
    const points = readDOMSelectionPoints(domSel);
    if (typeof projectedUnmountedSel === 'string') {
      if (!points) return true;
      return (
        !(activeNonShiftPointer && !(drag?.moved && !drag.shift)) &&
        !isTouchWordRangeSelection(domSel) &&
        !(projectedUnmountedSel === 'caret' && activeTouchPointer)
      );
    }
    return (
      (points && sameDOMSelectionPoints(points, projectedUnmountedSel)) ||
      (activeTouchPointer && !isTouchWordRangeSelection(domSel))
    );
  };

  const onUnmountedSelectionGuard = (rawEv: Event) => {
    if (getSuppressProjectedSelChange()) {
      rawEv.stopImmediatePropagation();
      return;
    }
    if (pendingMaterializeSel) {
      if (performance.now() <= pendingMaterializeSel.expiresAt) {
        if (!resolveMountedPointDOM(pendingMaterializeSel.focus)) {
          rawEv.stopImmediatePropagation();
          return;
        }
        tryApplyPendingMaterializeSelection();
        rawEv.stopImmediatePropagation();
        return;
      }
      pendingMaterializeSel = null;
    }
    if (!projectedUnmountedSel) return;
    const domSel = getDocumentSelection(el.ownerDocument);
    if (shouldGuardProjectedSelection(domSel)) {
      if (
        domSel?.rangeCount &&
        !el.contains(domSel.anchorNode) &&
        !el.contains(domSel.focusNode)
      ) {
        return;
      }
      rawEv.stopImmediatePropagation();
      if (typeof projectedUnmountedSel === 'string') {
        clearNativeSelectionInEditable();
      }
      return;
    }
    projectedUnmountedSel = null;
    clearViewportBackedSelectionState();
  };

  const fullyMounted = (sel: TextSelection, virtualized: boolean) =>
    (!virtualized || !hasUnmountedBlocksBetween(sel.anchor, sel.focus)) &&
    isPointMountedInView(sel.anchor) &&
    isPointMountedInView(sel.focus);
  const applyUnmountedTextEdit = (
    sel: TextSelection,
    kind: 'break' | 'delete' | 'insert',
    insertStr = ''
  ) => {
    resetProjection();
    const startPt =
      comparePoints(sel.anchor, sel.focus) <= 0 ? sel.anchor : sel.focus;
    editor.tx(
      (tx) => {
        tx.text.delete({ root: normViewRoot });
        const after = tx.selection();
        if (
          !after ||
          after.kind !== 'text' ||
          !pathEquals(after.anchor.path, after.focus.path) ||
          after.anchor.offset !== after.focus.offset
        ) {
          tx.setSelection(selectionAt(startPt, startPt));
        }
        if (insertStr.length > 0) {
          tx.text.insert(insertStr, { root: normViewRoot });
        } else if (kind === 'break') {
          tx.nodes.split({ root: normViewRoot });
        }
      },
      {
        origin:
          kind === 'insert'
            ? 'input:insertText'
            : kind === 'break'
              ? 'input:insertBreak'
              : 'input:delete',
      }
    );
  };

  const onUnmountedBeforeInput = (rawEv: Event) => {
    if (
      rawEv.defaultPrevented ||
      effectiveReadOnlyRef.current ||
      isComposingRef.current ||
      !isEventOwnedByThisEditable(rawEv.target)
    ) {
      return;
    }
    const isVirtualizedEditable = isVirtualized();
    if (!projectedUnmountedSel && !isVirtualizedEditable) {
      return;
    }
    const sel = editor.read.selection();
    if (!sel || sel.kind !== 'text') {
      projectedUnmountedSel = null;
      clearViewportBackedSelectionState();
      return;
    }
    if (
      normalizeRoot(sel.root) !== normViewRoot ||
      fullyMounted(sel, isVirtualizedEditable)
    ) {
      if (projectedUnmountedSel) {
        projectedUnmountedSel = null;
        clearViewportBackedSelectionState();
      }
      return;
    }
    const ev = rawEv as InputEvent;
    const { inputType } = ev;
    const isInsert = inputType === 'insertText';
    const isBreak =
      inputType === 'insertParagraph' || inputType === 'insertLineBreak';
    const isDelete =
      inputType === 'deleteContentBackward' ||
      inputType === 'deleteContentForward' ||
      inputType === 'deleteByCut';
    if (!isInsert && !isBreak && !isDelete) return;
    // native-override: apply text edit across unmounted virtualized selection through model transaction
    ev.preventDefault();
    ev.stopImmediatePropagation();
    const insertStr = isInsert && typeof ev.data === 'string' ? ev.data : '';
    applyUnmountedTextEdit(
      sel,
      isInsert ? 'insert' : isBreak ? 'break' : 'delete',
      insertStr
    );
  };

  const stepVirtualizedVerticalFocus = (
    curPt: Point,
    dir: 'down' | 'up',
    preferredX: number | null
  ): { readonly point: Point; readonly x: number | null } | null => {
    const totalBlocks = editor.read.blockCount(normViewRoot);
    if (totalBlocks === 0) return null;
    const curBlockIdx = curPt.path[0] ?? 0;
    interface VisualLine {
      bottom: number;
      cy: number;
      left: number;
      right: number;
      top: number;
    }
    const probeInBlock = (
      caretX: number,
      targetLine: VisualLine,
      blockEl: HTMLElement,
      blockIdx: number
    ): Point | null => {
      const x = Math.max(
        targetLine.left + 1,
        Math.min(caretX, targetLine.right - 1)
      );
      const hit = probeAt(x, targetLine.cy, blockIdx, false);
      if (hit?.path[0] === blockIdx) return hit;

      const measureOffset = (
        textNode: globalThis.Text,
        off: number
      ): { readonly cy: number; readonly left: number } | null => {
        const len = textNode.length;
        try {
          const range = doc.createRange();
          const measure = (start: number, end: number) => {
            range.setStart(textNode, start);
            range.setEnd(textNode, end);
            const rect =
              range.getClientRects()[0] ?? range.getBoundingClientRect();
            return rect && (rect.height > 0 || rect.width > 0)
              ? {
                  cy: rect.top + rect.height / 2,
                  left: start < off ? rect.right : rect.left,
                }
              : null;
          };
          const caret = measure(off, off);
          if (caret && Math.abs(caret.cy - targetLine.cy) <= 6) return caret;
          if (off === len) return caret ?? measure(len - 1, len);
          const char = measure(off, off + 1);
          return char && Math.abs(char.cy - targetLine.cy) <= 6
            ? char
            : (caret ?? char);
        } catch {
          return null;
        }
      };

      const best: {
        dist: number;
        node: globalThis.Text | null;
        offset: number;
      } = { dist: Infinity, node: null, offset: 0 };

      const probeTextNode = (textNode: globalThis.Text) => {
        const len = textNode.data.length;
        if (len === 0) return;
        let onTargetLine = false;
        try {
          const r = doc.createRange();
          r.selectNodeContents(textNode);
          for (const rect of Array.from(r.getClientRects())) {
            if (
              (rect.height > 0 || rect.width > 0) &&
              Math.abs(rect.top + rect.height / 2 - targetLine.cy) <= 6
            ) {
              onTargetLine = true;
              break;
            }
          }
        } catch {
          return;
        }
        if (!onTargetLine) return;

        let lo = 0;
        let hi = len;
        while (lo <= hi) {
          const mid = (lo + hi) >> 1;
          const m = measureOffset(textNode, mid);
          if (!m) break;
          if (m.cy < targetLine.cy - 6) {
            lo = mid + 1;
          } else if (m.cy > targetLine.cy + 6) {
            hi = mid - 1;
          } else {
            const dist = Math.abs(m.left - x);
            if (dist < best.dist) {
              best.dist = dist;
              best.node = textNode;
              best.offset = mid;
            }
            if (m.left < x) {
              lo = mid + 1;
            } else {
              hi = mid - 1;
            }
          }
        }
      };

      const walk = (node: Node) => {
        if (node.nodeType === 3) {
          probeTextNode(node as globalThis.Text);
          return;
        }
        if (node.nodeType === 1) {
          const nodeEl = node as HTMLElement;
          if (
            nodeEl.getAttribute('data-editor') === 'true' ||
            nodeEl.hasAttribute('data-foreign-surface')
          ) {
            return;
          }
          for (const ch of Array.from(nodeEl.childNodes)) walk(ch);
        }
      };
      walk(blockEl);
      if (!best.node) return null;
      const fallbackPt = fromDOMPoint(
        el,
        (idx) => editor.read.blockAt(idx, normViewRoot),
        best.node,
        best.offset,
        blockIdx
      );
      return fallbackPt && fallbackPt.path[0] === blockIdx ? fallbackPt : null;
    };
    const groupVisualLines = (blockEl: HTMLElement) => {
      const rects = collectBlockTextClientRects(blockEl);
      const lines: VisualLine[] = [];
      for (const r of rects) {
        const cy = r.top + r.height / 2;
        const existing = lines.find((l) => Math.abs(l.cy - cy) <= 6);
        if (existing) {
          existing.left = Math.min(existing.left, r.left);
          existing.right = Math.max(existing.right, r.right);
          existing.top = Math.min(existing.top, r.top);
          existing.bottom = Math.max(existing.bottom, r.bottom);
          existing.cy = (existing.top + existing.bottom) / 2;
        } else {
          lines.push({
            bottom: r.bottom,
            cy,
            left: r.left,
            right: r.right,
            top: r.top,
          });
        }
      }
      lines.sort((a, b) => a.top - b.top);
      return lines;
    };

    let caretX = preferredX;
    let curCaretY: number | null = null;
    const curDom = resolveMountedPointDOM(curPt);
    if (curDom) {
      try {
        const r = doc.createRange();
        r.setStart(curDom[0], curDom[1]);
        r.collapse(true);
        const rect = r.getClientRects()[0] ?? r.getBoundingClientRect();
        if (rect && (rect.height > 0 || rect.width > 0 || rect.left > 0)) {
          if (caretX === null) caretX = rect.left;
          curCaretY = rect.top + rect.height / 2;
        }
      } catch {
        // ignore collapsed caret measurement failure
      }
    }

    const curBlockEl = handle.getBlockElement(curBlockIdx);
    if (curBlockEl && curCaretY !== null && caretX !== null) {
      const lines = groupVisualLines(curBlockEl);
      if (lines.length > 1) {
        let curLineIdx = 0;
        let bestDist = Infinity;
        for (let i = 0; i < lines.length; i += 1) {
          const d = Math.abs(lines[i].cy - curCaretY);
          if (d < bestDist) {
            bestDist = d;
            curLineIdx = i;
          }
        }
        const line = lines[curLineIdx + (dir === 'down' ? 1 : -1)];
        if (line) {
          const point = probeInBlock(caretX, line, curBlockEl, curBlockIdx);
          if (
            point &&
            (dir === 'down'
              ? comparePoints(point, curPt) > 0
              : comparePoints(point, curPt) < 0)
          ) {
            return { point, x: caretX };
          }
        }
      }
    }
    const down = dir === 'down';
    const nextBlockIdx = curBlockIdx + (down ? 1 : -1);
    if (nextBlockIdx < 0 || nextBlockIdx >= totalBlocks) {
      const point = down
        ? getRootLastPoint(editor, normViewRoot)
        : getRootFirstPoint(editor, normViewRoot);
      return point ? { point, x: caretX } : null;
    }

    if (!handle.getBlockElement(nextBlockIdx)) {
      editor.getPort(DOMHostPort)?.reveal?.([nextBlockIdx]);
    }
    const nextBlockEl = handle.getBlockElement(nextBlockIdx);
    const edge = down ? getBlockFirstPoint : getBlockLastPoint;
    if (nextBlockEl && caretX !== null) {
      const line = groupVisualLines(nextBlockEl).at(down ? 0 : -1);
      if (line) {
        const atEdge = down
          ? caretX <= line.left + 1
          : caretX >= line.right - 1;
        const point =
          (atEdge ? edge(editor, nextBlockIdx, normViewRoot) : null) ??
          probeInBlock(caretX, line, nextBlockEl, nextBlockIdx);
        if (point) return { point, x: caretX };
      }
    }
    const fallbackPt = edge(editor, nextBlockIdx, normViewRoot);
    if (!fallbackPt) return null;
    const leaf = editor.read.node(fallbackPt.path, normViewRoot);
    const maxOff = leaf && isTextNode(leaf) ? leaf.text.length : 0;
    const offset = Math.max(0, Math.min(curPt.offset, maxOff));
    return {
      point: { offset, path: fallbackPt.path },
      x: caretX,
    };
  };

  const onUnmountedKeyDown = (rawEv: Event) => {
    recentTouchEndUntil = 0;
    if (
      rawEv.defaultPrevented ||
      isComposingRef.current ||
      !isEventOwnedByThisEditable(rawEv.target)
    ) {
      return;
    }
    const ev = rawEv as KeyboardEvent;
    if (ev.key !== 'Shift' && ev.key !== 'ArrowDown' && ev.key !== 'ArrowUp') {
      virtualShiftPreferredX = null;
    }
    if (ev.metaKey || ev.ctrlKey || ev.altKey) return;
    const sel = readSelection();
    if (!sel) return;
    const isVirtualizedEditable = isVirtualized();

    if (
      isVirtualizedEditable &&
      ev.shiftKey &&
      (ev.key === 'ArrowDown' || ev.key === 'ArrowUp')
    ) {
      const isViewportBacked = projectedUnmountedSel === 'viewport';
      const unmountedEndpoints =
        !isPointMountedInView(sel.anchor) ||
        !isPointMountedInView(sel.focus) ||
        hasUnmountedBlocksBetween(sel.anchor, sel.focus);
      const totalBlocks = editor.read.blockCount(normViewRoot);
      const focusIdx = sel.focus.path[0] ?? 0;
      const nextBlockIdx =
        ev.key === 'ArrowDown'
          ? Math.min(totalBlocks - 1, focusIdx + 1)
          : Math.max(0, focusIdx - 1);
      const nextBlockUnmounted = !handle.getBlockElement(nextBlockIdx);
      if (
        isViewportBacked ||
        unmountedEndpoints ||
        nextBlockUnmounted ||
        totalBlocks >= 1000
      ) {
        const stepped = stepVirtualizedVerticalFocus(
          sel.focus,
          ev.key === 'ArrowDown' ? 'down' : 'up',
          virtualShiftPreferredX
        );
        if (!stepped) return;
        // native-override: extend virtualized Shift+ArrowUp/Down selection across unmounted blocks via model
        ev.preventDefault();
        ev.stopImmediatePropagation();
        if (totalBlocks >= 1000) {
          forceViewportBackedMode = true;
        }
        virtualShiftPreferredX = stepped.x;
        select(sel.anchor, stepped.point);
        const targetIdx = stepped.point.path[0] ?? 0;
        if (!handle.getBlockElement(targetIdx)) {
          editor.getPort(DOMHostPort)?.reveal?.([targetIdx]);
        }
        const scrollHost = resolvedScrollContainer ?? el;
        const targetDom = resolveMountedPointDOM(stepped.point);
        let scrolledCaret = false;
        if (targetDom && scrollHost.scrollHeight > scrollHost.clientHeight) {
          try {
            const caretRange = el.ownerDocument.createRange();
            caretRange.setStart(targetDom[0], targetDom[1]);
            caretRange.collapse(true);
            const caretRect =
              caretRange.getClientRects()[0] ??
              caretRange.getBoundingClientRect();
            const viewRect = scrollHost.getBoundingClientRect();
            if (
              caretRect &&
              (caretRect.height > 0 || caretRect.width > 0) &&
              viewRect.height > 0
            ) {
              scrolledCaret = true;
              if (caretRect.top < viewRect.top) {
                scrollHost.scrollTop += caretRect.top - viewRect.top;
              } else if (caretRect.bottom > viewRect.bottom) {
                scrollHost.scrollTop += caretRect.bottom - viewRect.bottom;
              }
            }
          } catch {
            // ignore collapsed caret scroll measurement failure
          }
        }
        if (!scrolledCaret) {
          const targetEl = handle.getBlockElement(targetIdx);
          targetEl?.scrollIntoView?.({ block: 'nearest' });
        }
        projectVisibleSelectionForUnmounted();
        return;
      }
    }

    if (
      projectedUnmountedSel === 'viewport' &&
      !ev.shiftKey &&
      (ev.key === 'ArrowLeft' ||
        ev.key === 'ArrowRight' ||
        ev.key === 'ArrowUp' ||
        ev.key === 'ArrowDown')
    ) {
      const [startPt, endPt] =
        comparePoints(sel.anchor, sel.focus) <= 0
          ? [sel.anchor, sel.focus]
          : [sel.focus, sel.anchor];
      const edgePt =
        ev.key === 'ArrowLeft' || ev.key === 'ArrowUp' ? startPt : endPt;
      // native-override: collapse viewport-backed virtualized selection on arrow key via model
      ev.preventDefault();
      ev.stopImmediatePropagation();
      forceViewportBackedMode = false;
      preferPinnedNativeForSelection = false;
      select(edgePt, edgePt);
      editor.getPort(DOMHostPort)?.reveal?.([edgePt.path[0] ?? 0]);
      projectVisibleSelectionForUnmounted();
      return;
    }

    if (effectiveReadOnlyRef.current || projectedUnmountedSel !== 'viewport') {
      return;
    }
    if (fullyMounted(sel, isVirtualizedEditable)) return;
    const { key } = ev;
    const kind =
      key === 'Backspace' || key === 'Delete'
        ? 'delete'
        : key === 'Enter'
          ? 'break'
          : key?.length === 1
            ? 'insert'
            : null;
    if (!kind) return;
    // native-override: the model owns edits spanning unmounted blocks
    ev.preventDefault();
    ev.stopImmediatePropagation();
    applyUnmountedTextEdit(sel, kind, kind === 'insert' ? key : '');
  };

  const onBoundaryKeyDown = (rawEv: Event) => {
    if (
      rawEv.defaultPrevented ||
      isComposingRef.current ||
      hiddenBoundaryRegistry.entries.size === 0 ||
      !isEventOwnedByThisEditable(rawEv.target)
    ) {
      return;
    }
    const ev = rawEv as KeyboardEvent;
    const isWordExtend = Boolean(
      ev.shiftKey &&
      (ev.ctrlKey || ev.altKey) &&
      !ev.metaKey &&
      (ev.key === 'ArrowRight' || ev.key === 'ArrowLeft')
    );
    if ((ev.metaKey || ev.ctrlKey || ev.altKey) && !isWordExtend) return;
    const isForward = ev.key === 'ArrowRight' || ev.key === 'ArrowDown';
    const isBackward = ev.key === 'ArrowLeft' || ev.key === 'ArrowUp';
    if (!isForward && !isBackward) return;
    const sel = readSelection();
    if (!sel) return;
    const { anchor, focus } = sel;
    const cur = editor.read.node(focus.path, normViewRoot);
    if (!cur || !isTextNode(cur)) return;
    const currentBoundary = findHiddenBoundaryForPath(focus.path);
    const horizontal = ev.key === 'ArrowRight' || ev.key === 'ArrowLeft';
    if (
      horizontal &&
      !ev.shiftKey &&
      comparePoints(anchor, focus) !== 0 &&
      !currentBoundary &&
      !findHiddenBoundaryForPath(anchor.path)
    ) {
      return;
    }

    const step = (text: string, offset: number, across: boolean) => {
      const next = isForward
        ? Math.min(text.length, offset + 1)
        : Math.max(0, offset - 1);
      if (!isWordExtend) return next;
      const rest = isForward ? text.slice(offset) : text.slice(0, offset);
      const word = isForward
        ? (/^\s*\w+/u.exec(rest) ?? /^\s*\S+/u.exec(rest))
        : (/\w+\s*$/u.exec(rest) ?? /\S+\s*$/u.exec(rest));
      if (!word) return across ? next : isForward ? text.length : 0;
      return isForward
        ? offset + word[0].length
        : Math.max(0, offset - word[0].length);
    };
    let target: Point | undefined;
    let boundary = currentBoundary;
    const within = isForward
      ? focus.offset < cur.text.length
      : focus.offset > 0;
    if (horizontal && within) {
      if (
        !currentBoundary &&
        !(
          ev.shiftKey &&
          (projectedUnmountedSel || !isPointMountedInView(anchor))
        )
      ) {
        return;
      }
      target = {
        path: focus.path,
        offset: step(cur.text, focus.offset, false),
      };
    } else {
      const bounds = isForward
        ? { from: focus.path }
        : { reverse: true, to: focus.path };
      let skipped = false;
      for (const [node, path] of NodeApi.nodes(
        editor.read.children(normViewRoot),
        bounds
      )) {
        if (
          !isTextNode(node) ||
          (horizontal
            ? pathEquals(path, focus.path)
            : path[0] === focus.path[0])
        ) {
          continue;
        }
        boundary = findHiddenBoundaryForPath(path);
        if (!boundary && !currentBoundary && !skipped) return;
        if (boundary?.selectionPolicy === 'skip') {
          skipped = true;
          continue;
        }
        const edge = isForward ? 0 : node.text.length;
        const extend =
          horizontal && !boundary && (isWordExtend || (ev.shiftKey && skipped));
        target = { path, offset: extend ? step(node.text, edge, true) : edge };
        break;
      }
      if (!target && !(horizontal ? skipped : currentBoundary)) return;
    }

    // native-override: cross hidden content in the model, or hold at a skipped edge
    ev.preventDefault();
    ev.stopImmediatePropagation();
    if (!target) return;
    const nextAnchor = ev.shiftKey ? anchor : target;
    select(nextAnchor, target, 'dom:boundary-nav');
    materialize(nextAnchor, target, boundary);
    queueMicrotask(() => {
      if (!(localDisposed || getContractDisposed())) {
        tryApplyPendingMaterializeSelection();
        projectVisibleSelectionForUnmounted();
      }
    });
  };

  const filteredCopyText = () => {
    if (
      !hiddenBoundaryRegistry.entries.size ||
      !Array.from(hiddenBoundaryRegistry.entries.values()).some(
        (entry) => entry.copyPolicy === 'exclude'
      )
    ) {
      return null;
    }
    const sel = readSelection();
    if (!sel) return null;
    const [from, to] =
      comparePoints(sel.anchor, sel.focus) <= 0
        ? [sel.anchor, sel.focus]
        : [sel.focus, sel.anchor];
    let excluded = false;
    const chunks = new Map<number, string>();
    for (const [leaf, path] of NodeApi.texts(
      editor.read.children(normViewRoot),
      { from: from.path, to: to.path }
    )) {
      if (findHiddenBoundaryForPath(path)?.copyPolicy === 'exclude') {
        excluded = true;
        continue;
      }
      const start = pathEquals(path, from.path) ? from.offset : 0;
      const end = pathEquals(path, to.path) ? to.offset : leaf.text.length;
      if (end > start) {
        chunks.set(
          path[0],
          (chunks.get(path[0]) ?? '') + leaf.text.slice(start, end)
        );
      }
    }
    return excluded ? Array.from(chunks.values()).join('\n') : null;
  };
  const clipboard = editor.api?.dom?.clipboard;
  const originalWrite = clipboard?.writeSelection;
  const writeSelection = (data?: Pick<DataTransfer, 'setData'>) => {
    const text = filteredCopyText();
    if (text === null) return originalWrite?.(data);
    if (text) data?.setData('text/plain', text);
    return null;
  };
  if (clipboard && typeof originalWrite === 'function') {
    clipboard.writeSelection = writeSelection;
  }

  const listeners: Array<() => void> = [];
  const listen = (
    target: EventTarget | null,
    type: string,
    fn: EventListener,
    options: boolean | AddEventListenerOptions = true
  ) => {
    if (!target) return;
    target.addEventListener(type, fn, options);
    listeners.push(() => target.removeEventListener(type, fn, options));
  };
  listen(el, 'mousedown', onUnmountedShiftMouseDown);
  listen(el, 'pointerdown', onUnmountedTouchPointerDown);
  listen(el, 'pointerup', onUnmountedTouchPointerEnd);
  listen(el, 'pointercancel', onUnmountedTouchPointerEnd);
  listen(el, 'beforeinput', onUnmountedBeforeInput);
  listen(el, 'keydown', onUnmountedKeyDown);
  listen(el, 'keydown', onBoundaryKeyDown);
  listen(el, 'copy', (event) => {
    if (event.defaultPrevented) return;
    const text = filteredCopyText();
    const data = (event as ClipboardEvent).clipboardData;
    if (text === null || !data) return;
    data.setData('text/plain', text);
    // native-override: exclude hidden boundaries from clipboard text
    event.preventDefault();
    event.stopImmediatePropagation();
  });
  const editable = el as HTMLDivElement & {
    __edShouldGuardProjectedSelection?: typeof shouldGuardProjectedSelection;
  };
  editable.__edShouldGuardProjectedSelection = shouldGuardProjectedSelection;
  listen(doc, 'selectionchange', onUnmountedSelectionGuard);
  listen(
    resolvedScrollContainer ?? doc.defaultView ?? el,
    'scroll',
    () => {
      if (projectedUnmountedSel || isVirtualized()) {
        projectVisibleSelectionForUnmounted();
      }
    },
    { passive: true }
  );
  listen(doc.defaultView, 'mousemove', onShiftDragMouseMove);
  listen(doc.defaultView, 'mouseup', onShiftDragMouseUp);

  if (hiddenBoundaryRegistry.entries.size || isVirtualized()) {
    projectVisibleSelectionForUnmounted();
  }

  const handleCommit = (commit: Commit) => {
    nominateRenderContractSelection();
    if (
      commit.selectionChanged &&
      commit.meta?.origin !== 'dom:boundary-nav' &&
      commit.meta?.origin !== 'dom:selection' &&
      hiddenBoundaryRegistry.entries.size > 0
    ) {
      const sel = readSelection();
      if (sel) {
        materialize(
          sel.anchor,
          sel.focus,
          findHiddenBoundaryForPath(sel.focus.path)
        );
      }
    }
    queueMicrotask(() => {
      if (!(localDisposed || getContractDisposed())) {
        projectVisibleSelectionForUnmounted();
      }
    });
  };

  return {
    cleanup: () => {
      localDisposed = true;
      firstLookCancel = null;
      for (const cancel of Array.from(activeContractCancels)) cancel();
      activeContractCancels.clear();
      for (const remove of listeners) remove();
      delete editable.__edShouldGuardProjectedSelection;
      if (clipboard && clipboard.writeSelection === writeSelection) {
        clipboard.writeSelection = originalWrite;
      }
      unsubBoundaryRegistry();
      syncSelectionPins([]);
      clearViewportBackedSelectionState();
    },
    clearViewportBackedSelectionState,
    handleCommit,
    nominateRenderContractSelection,
    projectVisibleSelectionForUnmounted,
    resetOmittedChildren: () => {
      reportedOmittedChildren.clear();
    },
    resolveMainOwnerBlockIndex,
    shouldGuardProjectedSelection,
    syncSelectionPins,
  };
}
