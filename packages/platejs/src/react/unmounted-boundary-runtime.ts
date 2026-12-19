import type React from 'react';

import {
  type Commit,
  type Descendant,
  DOMHostPort,
  type Editor,
  isElementNode,
  isTextNode,
  type NodeKey,
  type Path,
  pathCompare,
  pathEquals,
  type Point,
} from '../core';
import {
  fromDOMPoint,
  type MountedBlockSlotView,
  type MountedEditorHandle,
} from '../dom';
import { toDOMPoint } from '../dom/reconciler';
import { writeDOMSelectionPoints } from '../dom/selection-writes';
import type { PaginationViewportBridge } from './pagination-bridge';
import {
  collectBlockTextClientRects,
  comparePoints,
  type CompiledStructuralDecorations,
  findChildRootOwnerInEditor,
  findHiddenBoundaryInRegistry,
  findLastLeafPoint,
  getBlockFirstPoint as sharedGetBlockFirstPoint,
  getBlockLastPoint as sharedGetBlockLastPoint,
  getDocumentSelection,
  getRootFirstPoint as sharedGetRootFirstPoint,
  getRootLastPoint as sharedGetRootLastPoint,
  type HiddenBoundaryEntry,
  type HiddenBoundaryRegistry,
  isContentDOMMounted,
  isEventOwnedByEditable,
  isPathInHiddenBoundary,
  isUnknownPreservedElement,
  type PlateViewProps,
  readLegacyCaretRangeFromPoint,
  readProjectedViewSelection,
  writeProjectedViewSelection,
} from './plate-view-lazy-shared';
import type { BoundWidgetConfig } from './widgets';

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
  readonly propsRef: React.RefObject<PlateViewProps>;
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

  const getRootFirstPoint = (r: string | undefined): Point | null =>
    sharedGetRootFirstPoint(editor, r);
  const getRootLastPoint = (r: string | undefined): Point | null =>
    sharedGetRootLastPoint(editor, r);
  const getBlockFirstPoint = (
    blockIdx: number,
    r: string | undefined
  ): Point | null => sharedGetBlockFirstPoint(editor, blockIdx, r);
  const getBlockLastPoint = (
    blockIdx: number,
    r: string | undefined
  ): Point | null => sharedGetBlockLastPoint(editor, blockIdx, r);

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

  const _unusedIsPathInHiddenBoundary = (
    path: Path,
    entry: HiddenBoundaryEntry
  ): boolean => {
    if (path.length < entry.fromPath.length) return false;
    const prefix = path.slice(0, entry.fromPath.length);
    return (
      pathCompare(prefix, entry.fromPath) >= 0 &&
      pathCompare(prefix, entry.toPath) <= 0
    );
  };

  const _unusedFindHiddenBoundaryForPath = (
    path: Path
  ): HiddenBoundaryEntry | null => {
    if (hiddenBoundaryRegistry.entries.size === 0) return null;
    for (const entry of hiddenBoundaryRegistry.entries.values()) {
      if (isPathInHiddenBoundary(path, entry)) return entry;
    }
    return null;
  };

  const findOmittedChildCandidate = (
    probePath: Path
  ): OmittedChildCandidate | null => {
    if (
      typeof propsRef.current.renderElement !== 'function' ||
      probePath.length < 2
    ) {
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
        liveMap.has(parentNode.type) ||
        (propsRef.current.renderUnknownElement &&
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
    if (
      typeof process === 'undefined' ||
      process.env?.NODE_ENV === 'production'
    ) {
      return;
    }
    if (typeof propsRef.current.renderElement !== 'function') return;
    const sel = editor.read.selection();
    if (!sel || sel.kind !== 'text') return;
    const selRoot = sel.root === 'main' ? undefined : sel.root;
    const viewRoot = root === 'main' ? undefined : root;
    if (selRoot !== viewRoot) return;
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

  const collectOrderedLeaves = (): Array<{
    readonly length: number;
    readonly path: Path;
    readonly text: string;
  }> => {
    const out: Array<{
      readonly length: number;
      readonly path: Path;
      readonly text: string;
    }> = [];
    const walk = (nodes: readonly Descendant[], prefix: Path) => {
      for (let i = 0; i < nodes.length; i += 1) {
        const ch = nodes[i];
        const p = [...prefix, i];
        if (isTextNode(ch)) {
          out.push({ length: ch.text.length, path: p, text: ch.text });
        } else if (isElementNode(ch)) {
          walk(ch.children, p);
        }
      }
    };
    walk(editor.read.children(normViewRoot), []);
    return out;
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

  const pinHandle = handle as MountedEditorHandle & {
    readonly clearPins?: (reason: 'composition' | 'selection') => void;
    readonly pinBlock?: (
      index: number,
      reason: 'composition' | 'selection'
    ) => void;
    readonly slotView?: {
      readonly clearPins?: (reason: 'composition' | 'selection') => void;
      readonly pinBlock?: (
        index: number,
        reason: 'composition' | 'selection'
      ) => void;
      readonly unpinBlock?: (
        index: number,
        reason: 'composition' | 'selection'
      ) => void;
    };
    readonly unpinBlock?: (
      index: number,
      reason: 'composition' | 'selection'
    ) => void;
  };
  const pinnedSelectionIndices = new Set<number>();
  const syncSelectionPins = (nextIndices: readonly number[]) => {
    const pinFn = pinHandle.slotView?.pinBlock ?? pinHandle.pinBlock;
    const unpinFn = pinHandle.slotView?.unpinBlock ?? pinHandle.unpinBlock;
    const nextSet = new Set(nextIndices);
    for (const prev of pinnedSelectionIndices) {
      if (!nextSet.has(prev)) {
        unpinFn?.(prev, 'selection');
        pinnedSelectionIndices.delete(prev);
      }
    }
    for (const idx of nextSet) {
      if (!pinnedSelectionIndices.has(idx)) {
        pinFn?.(idx, 'selection');
        pinnedSelectionIndices.add(idx);
      }
    }
  };

  let projectedUnmountedSel: {
    readonly anchorNode: Node | null;
    readonly anchorOffset: number;
    readonly focusNode: Node | null;
    readonly focusOffset: number;
    readonly modelAnchor: Point;
    readonly modelFocus: Point;
    readonly viewportBacked?: boolean;
  } | null = null;
  let activeTouchPointer = false;
  let recentTouchEndUntil = 0;
  let activeNonShiftPointer = false;
  let activeShiftDrag: {
    readonly anchor: Point;
    moved: boolean;
    readonly startX: number;
    readonly startY: number;
  } | null = null;
  let activeVirtualPointerDrag: {
    readonly anchor: Point;
    enteredViewportBacked: boolean;
    readonly startX: number;
    readonly startY: number;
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
    const doc = el.ownerDocument;
    const walker = doc.createTreeWalker(searchRoot, NodeFilter.SHOW_TEXT);
    let first: globalThis.Text | null = null;
    let last: globalThis.Text | null = null;
    let cur = walker.nextNode();
    while (cur) {
      const tn = cur as globalThis.Text;
      const p = tn.parentElement;
      if (
        p &&
        !p.closest('[data-editor-dom-coverage-boundary]') &&
        !p.closest('[data-editor-hidden-slot="true"]') &&
        !p.closest('[data-foreign-surface]') &&
        !p.closest('[contenteditable="false"]')
      ) {
        if (!first) first = tn;
        last = tn;
      }
      cur = walker.nextNode();
    }
    if (towardStart && first) return [first, 0];
    if (!towardStart && last) return [last, last.data.length];
    return null;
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

  const resolveMainOwnerBlockIndex = (childRoot: string): number | null => {
    let curRoot = childRoot;
    const seen = new Set<string>();
    while (curRoot && curRoot !== 'main' && !seen.has(curRoot)) {
      seen.add(curRoot);
      const owner = findChildRootOwnerInEditor(editor, curRoot);
      if (!owner || owner.ownerPath.length === 0) return null;
      if (owner.ownerRoot === 'main') return owner.ownerPath[0] ?? null;
      curRoot = owner.ownerRoot;
    }
    return null;
  };

  const projectVisibleSelectionForUnmounted = () => {
    const sel = editor.read.selection();
    const selRoot =
      sel && 'root' in sel && typeof sel.root === 'string'
        ? sel.root === 'main'
          ? undefined
          : sel.root
        : undefined;
    if (normViewRoot === undefined && selRoot !== undefined) {
      const ownerBlockIdx = resolveMainOwnerBlockIndex(selRoot);
      syncSelectionPins(ownerBlockIdx !== null ? [ownerBlockIdx] : []);
      forceViewportBackedMode = false;
      preferPinnedNativeForSelection = false;
      projectedUnmountedSel = null;
      clearViewportBackedSelectionState();
      return;
    }
    if (!sel || sel.kind !== 'text') {
      syncSelectionPins([]);
      forceViewportBackedMode = false;
      preferPinnedNativeForSelection = false;
      projectedUnmountedSel = null;
      clearViewportBackedSelectionState();
      return;
    }
    if (selRoot !== normViewRoot) {
      syncSelectionPins([]);
      forceViewportBackedMode = false;
      preferPinnedNativeForSelection = false;
      projectedUnmountedSel = null;
      clearViewportBackedSelectionState();
      return;
    }
    if (
      externalTextRuntime.hasEntryAtLeafPath(sel.anchor.path) ||
      externalTextRuntime.hasEntryAtLeafPath(sel.focus.path)
    ) {
      syncSelectionPins([]);
      forceViewportBackedMode = false;
      preferPinnedNativeForSelection = false;
      projectedUnmountedSel = null;
      clearViewportBackedSelectionState();
      return;
    }
    const isVirtualizedEditable =
      el.getAttribute('data-editor-virtualized') === 'true' ||
      el.getAttribute('data-editor-paged-virtualized') === 'true';

    if (isVirtualizedEditable) {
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
        const wasViewportBacked =
          el.getAttribute('data-editor-viewport-selection') ===
            'viewport-backed' ||
          Boolean(readProjectedViewSelection(editor)?.viewportBacked);
        clearViewportBackedSelectionState();
        const collapsedDom = resolveMountedPointDOM(sel.anchor);
        if (
          wasViewportBacked &&
          collapsedDom &&
          el.ownerDocument.activeElement === el
        ) {
          applyNativeDomSelection(collapsedDom, collapsedDom, false);
        }
        projectedUnmountedSel = null;
        return;
      }

      const lastOrigin = editor.lastCommit()?.meta?.origin ?? '';
      const unmountedBetween = hasUnmountedBlocksBetween(sel.anchor, sel.focus);
      const isSelectAll =
        lastOrigin === 'input:selectAll' ||
        (Math.min(anchorIdx, focusIdx) === 0 &&
          Math.max(anchorIdx, focusIdx) === totalBlocks - 1 &&
          unmountedBetween);
      const usePinnedNative =
        !forceViewportBackedMode &&
        !isSelectAll &&
        (totalBlocks < 1000 || preferPinnedNativeForSelection);

      if (usePinnedNative) {
        syncSelectionPins([anchorIdx, focusIdx]);
      } else {
        syncSelectionPins([]);
      }

      const anchorDom = resolveMountedPointDOM(sel.anchor);
      const focusDom = resolveMountedPointDOM(sel.focus);

      if (usePinnedNative && anchorDom && focusDom) {
        const wasViewportBacked =
          el.getAttribute('data-editor-viewport-selection') ===
            'viewport-backed' ||
          Boolean(readProjectedViewSelection(editor)?.viewportBacked);
        clearViewportBackedSelectionState();
        const domSel = getDocumentSelection(el.ownerDocument);
        const alreadyMatches = Boolean(
          domSel &&
          domSel.rangeCount > 0 &&
          domSel.anchorNode === anchorDom[0] &&
          domSel.anchorOffset === anchorDom[1] &&
          domSel.focusNode === focusDom[0] &&
          domSel.focusOffset === focusDom[1]
        );
        if (
          el.ownerDocument.activeElement === el &&
          (wasViewportBacked || (unmountedBetween && !alreadyMatches))
        ) {
          applyNativeDomSelection(
            anchorDom,
            focusDom,
            comparePoints(sel.anchor, sel.focus) > 0
          );
        }
        if (unmountedBetween) {
          const liveDomSel = getDocumentSelection(el.ownerDocument);
          projectedUnmountedSel = {
            anchorNode: liveDomSel?.anchorNode ?? anchorDom[0],
            anchorOffset: liveDomSel?.anchorOffset ?? anchorDom[1],
            focusNode: liveDomSel?.focusNode ?? focusDom[0],
            focusOffset: liveDomSel?.focusOffset ?? focusDom[1],
            modelAnchor: sel.anchor,
            modelFocus: sel.focus,
            viewportBacked: false,
          };
        } else {
          projectedUnmountedSel = null;
        }
        return;
      }

      if (
        anchorDom &&
        focusDom &&
        !unmountedBetween &&
        !isSelectAll &&
        !forceViewportBackedMode
      ) {
        const wasViewportBacked =
          el.getAttribute('data-editor-viewport-selection') ===
            'viewport-backed' ||
          Boolean(readProjectedViewSelection(editor)?.viewportBacked);
        clearViewportBackedSelectionState();
        if (wasViewportBacked && el.ownerDocument.activeElement === el) {
          applyNativeDomSelection(
            anchorDom,
            focusDom,
            comparePoints(sel.anchor, sel.focus) > 0
          );
        }
        projectedUnmountedSel = null;
        return;
      }

      syncSelectionPins([]);
      el.setAttribute('data-editor-viewport-selection', 'viewport-backed');
      const backward = comparePoints(sel.anchor, sel.focus) > 0;
      const anchorWithRoot: Point =
        normViewRoot !== undefined
          ? { ...sel.anchor, root: normViewRoot }
          : sel.anchor;
      const focusWithRoot: Point =
        normViewRoot !== undefined
          ? { ...sel.focus, root: normViewRoot }
          : sel.focus;
      clearNativeSelectionInEditable();
      writeProjectedViewSelection(editor, {
        anchor: { point: anchorWithRoot },
        focus: { point: focusWithRoot },
        segments: { backward },
        viewportBacked: true,
      });
      projectedUnmountedSel = {
        anchorNode: null,
        anchorOffset: 0,
        focusNode: null,
        focusOffset: 0,
        modelAnchor: sel.anchor,
        modelFocus: sel.focus,
        viewportBacked: true,
      };
      return;
    }

    const anchorDom = resolveMountedPointDOM(sel.anchor);
    const focusDom = resolveMountedPointDOM(sel.focus);

    if (anchorDom && focusDom) {
      const wasViewportBacked =
        el.getAttribute('data-editor-viewport-selection') ===
          'viewport-backed' ||
        Boolean(readProjectedViewSelection(editor)?.viewportBacked);
      clearViewportBackedSelectionState();
      if (wasViewportBacked && el.ownerDocument.activeElement === el) {
        applyNativeDomSelection(
          anchorDom,
          focusDom,
          comparePoints(sel.anchor, sel.focus) > 0
        );
      }
      let hasNonSkipHiddenBetween = false;
      if (
        hiddenBoundaryRegistry.entries.size > 0 &&
        (!pathEquals(sel.anchor.path, sel.focus.path) ||
          sel.anchor.offset !== sel.focus.offset)
      ) {
        const [lo, hi] =
          comparePoints(sel.anchor, sel.focus) <= 0
            ? [sel.anchor, sel.focus]
            : [sel.focus, sel.anchor];
        for (const entry of hiddenBoundaryRegistry.entries.values()) {
          if (entry.selectionPolicy === 'skip') continue;
          if (
            pathCompare(entry.fromPath, lo.path) > 0 &&
            pathCompare(entry.toPath, hi.path) < 0
          ) {
            hasNonSkipHiddenBetween = true;
            break;
          }
        }
      }
      if (!hasNonSkipHiddenBetween) {
        projectedUnmountedSel = null;
        return;
      }
      const anchorIsBefore = comparePoints(sel.anchor, sel.focus) < 0;
      const edgeDom = findVisibleEdgeDOMPoint(
        anchorIsBefore,
        sel.focus.path[0] ?? null,
        focusDom[0]
      );
      if (!edgeDom) {
        projectedUnmountedSel = null;
        return;
      }
      const domSel = applyNativeDomSelection(
        edgeDom,
        focusDom,
        !anchorIsBefore
      );
      if (!domSel) return;
      projectedUnmountedSel = {
        anchorNode: domSel.anchorNode ?? edgeDom[0],
        anchorOffset: domSel.anchorOffset,
        focusNode: domSel.focusNode ?? focusDom[0],
        focusOffset: domSel.focusOffset,
        modelAnchor: sel.anchor,
        modelFocus: sel.focus,
      };
      return;
    }

    const mountedDom = focusDom ?? anchorDom;
    if (!mountedDom) {
      projectedUnmountedSel = null;
      return;
    }
    const mountedPt = focusDom ? sel.focus : sel.anchor;
    const unmountedPt = focusDom ? sel.anchor : sel.focus;
    const unmountedIsBefore = comparePoints(unmountedPt, mountedPt) < 0;
    const sameBlockIdx =
      unmountedPt.path[0] === mountedPt.path[0] ? mountedPt.path[0] : null;
    const edgeDom = findVisibleEdgeDOMPoint(
      unmountedIsBefore,
      sameBlockIdx,
      mountedDom[0]
    );
    if (!edgeDom) {
      projectedUnmountedSel = null;
      return;
    }
    const domSel = getDocumentSelection(el.ownerDocument);
    if (!domSel) return;
    const projAnchor = focusDom ? edgeDom : mountedDom;
    const projFocus = focusDom ? mountedDom : edgeDom;
    setSuppressProjectedSelChange(true);
    try {
      writeDOMSelectionPoints(
        domSel,
        projAnchor[0],
        projAnchor[1],
        projFocus[0],
        projFocus[1],
        {
          backward: Boolean(focusDom) !== unmountedIsBefore,
          doc: el.ownerDocument,
        }
      );
      projectedUnmountedSel = {
        anchorNode: domSel.anchorNode ?? projAnchor[0],
        anchorOffset: domSel.anchorOffset,
        focusNode: domSel.focusNode ?? projFocus[0],
        focusOffset: domSel.focusOffset,
        modelAnchor: sel.anchor,
        modelFocus: sel.focus,
      };
    } finally {
      setSuppressProjectedSelChange(false);
    }
  };

  const resolveCoordsToModelPoint = (
    clientX: number,
    clientY: number
  ): Point | null => {
    const doc = el.ownerDocument as Document & {
      caretPositionFromPoint?: (
        cx: number,
        cy: number
      ) => { readonly offset: number; readonly offsetNode: Node } | null;
    };
    const probeAt = (x: number, y: number, hintIdx?: number): Point | null => {
      let domNode: Node | null = null;
      let domOff = 0;
      const caretRangeFromPointFn = readLegacyCaretRangeFromPoint(doc);
      if (caretRangeFromPointFn) {
        const r = caretRangeFromPointFn.call(doc, x, y);
        if (r) {
          domNode = r.startContainer;
          domOff = r.startOffset;
        }
      } else if (typeof doc.caretPositionFromPoint === 'function') {
        const pos = doc.caretPositionFromPoint(x, y);
        if (pos) {
          domNode = pos.offsetNode;
          domOff = pos.offset;
        }
      }
      if (!domNode || !el.contains(domNode)) return null;
      if (!isEventOwnedByThisEditable(domNode)) return null;
      return fromDOMPoint(
        el,
        (idx) => editor.read.blockAt(idx, normViewRoot),
        domNode,
        domOff,
        hintIdx
      );
    };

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
              const blk = editor.read.blockAt(blockIdx, normViewRoot);
              if (blk) {
                const lastPt = isElementNode(blk)
                  ? findLastLeafPoint(blk.children, [blockIdx])
                  : { offset: blk.text.length, path: [blockIdx] };
                if (lastPt) return lastPt;
              }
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
    const isVirtualizedEditable =
      el.getAttribute('data-editor-virtualized') === 'true' ||
      el.getAttribute('data-editor-paged-virtualized') === 'true';

    if (!ev.shiftKey) {
      activeNonShiftPointer = true;
      activeShiftDrag = null;
      forceViewportBackedMode = false;
      preferPinnedNativeForSelection = false;
      if (isVirtualizedEditable && !ev.altKey && !ev.ctrlKey && !ev.metaKey) {
        const anchorPt = resolveCoordsToModelPoint(ev.clientX, ev.clientY);
        activeVirtualPointerDrag = anchorPt
          ? {
              anchor: anchorPt,
              enteredViewportBacked: false,
              startX: ev.clientX,
              startY: ev.clientY,
            }
          : null;
      } else {
        activeVirtualPointerDrag = null;
      }
      return;
    }
    if (ev.altKey || ev.ctrlKey || ev.metaKey) return;
    activeVirtualPointerDrag = null;
    const sel = editor.read.selection();
    if (!sel || sel.kind !== 'text') return;
    const selRoot =
      'root' in sel && typeof sel.root === 'string'
        ? sel.root === 'main'
          ? undefined
          : sel.root
        : undefined;
    if (selRoot !== normViewRoot) return;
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
    activeShiftDrag = {
      anchor: sel.anchor,
      moved: false,
      startX: ev.clientX,
      startY: ev.clientY,
    };
    const totalBlocks = editor.read.blockCount(normViewRoot);
    if (isVirtualizedEditable) {
      forceViewportBackedMode = false;
      preferPinnedNativeForSelection = totalBlocks < 1000;
      if (preferPinnedNativeForSelection) {
        syncSelectionPins([sel.anchor.path[0] ?? 0, clickedPt.path[0] ?? 0]);
      }
    }
    editor.tx(
      (tx) => {
        tx.setSelection({
          anchor: sel.anchor,
          focus: clickedPt,
          kind: 'text',
          ...(normViewRoot !== undefined ? { root: normViewRoot } : {}),
        });
      },
      { origin: 'dom:shift-click', save: false }
    );
    projectVisibleSelectionForUnmounted();
  };

  const onShiftDragMouseMove = (rawEv: Event) => {
    const ev = rawEv as MouseEvent;
    if (activeShiftDrag) {
      if ((ev.buttons & 1) === 0) {
        activeShiftDrag = null;
        return;
      }
      if (
        !activeShiftDrag.moved &&
        Math.hypot(
          ev.clientX - activeShiftDrag.startX,
          ev.clientY - activeShiftDrag.startY
        ) < 4
      ) {
        return;
      }
      const nextPt = resolveCoordsToModelPoint(ev.clientX, ev.clientY);
      if (!nextPt) return;
      activeShiftDrag.moved = true;
      forceViewportBackedMode = true;
      preferPinnedNativeForSelection = false;
      // native-override: extend Shift+drag selection across unmounted virtualized blocks via model
      ev.preventDefault();
      const { anchor } = activeShiftDrag;
      editor.tx(
        (tx) => {
          tx.setSelection({
            anchor,
            focus: nextPt,
            kind: 'text',
            ...(normViewRoot !== undefined ? { root: normViewRoot } : {}),
          });
        },
        { origin: 'dom:shift-drag', save: false }
      );
      projectVisibleSelectionForUnmounted();
      return;
    }
    if (activeVirtualPointerDrag) {
      if ((ev.buttons & 1) === 0) {
        activeVirtualPointerDrag = null;
        return;
      }
      if (
        !activeVirtualPointerDrag.enteredViewportBacked &&
        Math.hypot(
          ev.clientX - activeVirtualPointerDrag.startX,
          ev.clientY - activeVirtualPointerDrag.startY
        ) < 4
      ) {
        return;
      }
      const nextPt = resolveCoordsToModelPoint(ev.clientX, ev.clientY);
      if (!nextPt) return;
      const { anchor } = activeVirtualPointerDrag;
      const needsViewportBacked =
        activeVirtualPointerDrag.enteredViewportBacked ||
        !isPointMountedInView(anchor) ||
        hasUnmountedBlocksBetween(anchor, nextPt);
      if (!needsViewportBacked) return;
      activeVirtualPointerDrag.enteredViewportBacked = true;
      forceViewportBackedMode = true;
      preferPinnedNativeForSelection = false;
      // native-override: update viewport-backed virtualized pointer drag selection in model
      ev.preventDefault();
      editor.tx(
        (tx) => {
          tx.setSelection({
            anchor,
            focus: nextPt,
            kind: 'text',
            ...(normViewRoot !== undefined ? { root: normViewRoot } : {}),
          });
        },
        { origin: 'dom:virtual-drag', save: false }
      );
      projectVisibleSelectionForUnmounted();
    }
  };

  const onShiftDragMouseUp = () => {
    activeNonShiftPointer = false;
    activeShiftDrag = null;
    activeVirtualPointerDrag = null;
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
      editor.tx(
        (tx) => {
          tx.setSelection({
            anchor: target.anchor,
            focus: target.focus,
            kind: 'text',
            ...(normViewRoot !== undefined ? { root: normViewRoot } : {}),
          });
        },
        { origin: 'dom:boundary-nav', save: false }
      );
    }
    const anchorDom = resolveMountedPointDOM(target.anchor);
    if (anchorDom) {
      const domSel = getDocumentSelection(el.ownerDocument);
      if (domSel) {
        setSuppressProjectedSelChange(true);
        try {
          writeDOMSelectionPoints(
            domSel,
            anchorDom[0],
            anchorDom[1],
            focusDom[0],
            focusDom[1],
            {
              backward: comparePoints(target.anchor, target.focus) > 0,
              doc: el.ownerDocument,
            }
          );
        } finally {
          setSuppressProjectedSelChange(false);
        }
      }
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
    const isTouchWordRange = isTouchWordRangeSelection(domSel);
    if (projectedUnmountedSel.viewportBacked) {
      if (!domSel || domSel.rangeCount === 0) return true;
      const isPointerCollapsing =
        (activeNonShiftPointer &&
          !activeVirtualPointerDrag?.enteredViewportBacked) ||
        isTouchWordRange;
      return !isPointerCollapsing;
    }
    if (!domSel || domSel.rangeCount === 0) {
      return activeTouchPointer;
    }
    if (
      domSel.anchorNode === projectedUnmountedSel.anchorNode &&
      domSel.anchorOffset === projectedUnmountedSel.anchorOffset &&
      domSel.focusNode === projectedUnmountedSel.focusNode &&
      domSel.focusOffset === projectedUnmountedSel.focusOffset
    ) {
      return true;
    }
    if (activeTouchPointer && !isTouchWordRange) {
      return true;
    }
    return false;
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
    if (!domSel || domSel.rangeCount === 0) {
      if (activeTouchPointer || projectedUnmountedSel.viewportBacked) {
        rawEv.stopImmediatePropagation();
        return;
      }
      projectedUnmountedSel = null;
      return;
    }
    const selInEditable = Boolean(
      (domSel.anchorNode && el.contains(domSel.anchorNode)) ||
      (domSel.focusNode && el.contains(domSel.focusNode))
    );
    const isTouchWordRange = isTouchWordRangeSelection(domSel);
    const isNonShiftPointerCollapsing =
      (activeNonShiftPointer &&
        !activeVirtualPointerDrag?.enteredViewportBacked) ||
      activeTouchPointer ||
      isTouchWordRange;
    if (projectedUnmountedSel.viewportBacked && !isNonShiftPointerCollapsing) {
      if (selInEditable) {
        rawEv.stopImmediatePropagation();
        clearNativeSelectionInEditable();
      }
      return;
    }
    const sameProjected =
      !projectedUnmountedSel.viewportBacked &&
      domSel.anchorNode === projectedUnmountedSel.anchorNode &&
      domSel.anchorOffset === projectedUnmountedSel.anchorOffset &&
      domSel.focusNode === projectedUnmountedSel.focusNode &&
      domSel.focusOffset === projectedUnmountedSel.focusOffset;
    if (sameProjected) {
      rawEv.stopImmediatePropagation();
      return;
    }
    if (activeTouchPointer && !isTouchWordRange) {
      rawEv.stopImmediatePropagation();
      return;
    }
    projectedUnmountedSel = null;
    clearViewportBackedSelectionState();
  };

  const applyUnmountedTextEdit = (
    sel: { readonly anchor: Point; readonly focus: Point },
    kind: 'break' | 'delete' | 'insert',
    insertStr: string
  ) => {
    syncSelectionPins([]);
    forceViewportBackedMode = false;
    preferPinnedNativeForSelection = false;
    projectedUnmountedSel = null;
    clearViewportBackedSelectionState();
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
          tx.setSelection({
            anchor: startPt,
            focus: startPt,
            kind: 'text',
            ...(normViewRoot !== undefined ? { root: normViewRoot } : {}),
          });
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
    const isVirtualizedEditable =
      el.getAttribute('data-editor-virtualized') === 'true' ||
      el.getAttribute('data-editor-paged-virtualized') === 'true';
    if (!projectedUnmountedSel && !isVirtualizedEditable) {
      return;
    }
    const sel = editor.read.selection();
    if (!sel || sel.kind !== 'text') {
      projectedUnmountedSel = null;
      clearViewportBackedSelectionState();
      return;
    }
    const selRoot =
      'root' in sel && typeof sel.root === 'string'
        ? sel.root === 'main'
          ? undefined
          : sel.root
        : undefined;
    const unmountedBetween =
      isVirtualizedEditable && hasUnmountedBlocksBetween(sel.anchor, sel.focus);
    if (
      selRoot !== normViewRoot ||
      (isPointMountedInView(sel.anchor) &&
        isPointMountedInView(sel.focus) &&
        !unmountedBetween)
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
    const doc = el.ownerDocument as Document & {
      readonly caretPositionFromPoint?: (
        cx: number,
        cy: number
      ) => { readonly offset: number; readonly offsetNode: Node } | null;
    };
    interface VisualLine {
      bottom: number;
      cy: number;
      left: number;
      right: number;
      top: number;
    }
    const probeInBlock = (
      x: number,
      targetLine: VisualLine,
      blockEl: HTMLElement,
      blockIdx: number
    ): Point | null => {
      let domNode: Node | null = null;
      let domOff = 0;
      const caretRangeFromPointFn = readLegacyCaretRangeFromPoint(doc);
      if (caretRangeFromPointFn) {
        const r = caretRangeFromPointFn.call(doc, x, targetLine.cy);
        if (r) {
          domNode = r.startContainer;
          domOff = r.startOffset;
        }
      } else if (typeof doc.caretPositionFromPoint === 'function') {
        const pos = doc.caretPositionFromPoint(x, targetLine.cy);
        if (pos) {
          domNode = pos.offsetNode;
          domOff = pos.offset;
        }
      }
      if (domNode && el.contains(domNode)) {
        const pt = fromDOMPoint(
          el,
          (idx) => editor.read.blockAt(idx, normViewRoot),
          domNode,
          domOff,
          blockIdx
        );
        if (pt && pt.path[0] === blockIdx) return pt;
      }

      const measureOffset = (
        textNode: globalThis.Text,
        off: number
      ): { readonly cy: number; readonly left: number } | null => {
        const len = textNode.data.length;
        try {
          const r = doc.createRange();
          r.setStart(textNode, off);
          r.collapse(true);
          const collapsed = r.getClientRects()[0] ?? r.getBoundingClientRect();
          if (collapsed && (collapsed.height > 0 || collapsed.width > 0)) {
            const cy = collapsed.top + collapsed.height / 2;
            if (Math.abs(cy - targetLine.cy) <= 6) {
              return { cy, left: collapsed.left };
            }
            if (off < len) {
              r.setStart(textNode, off);
              r.setEnd(textNode, off + 1);
              const ch = r.getClientRects()[0] ?? r.getBoundingClientRect();
              if (ch && (ch.height > 0 || ch.width > 0)) {
                const chCy = ch.top + ch.height / 2;
                if (Math.abs(chCy - targetLine.cy) <= 6) {
                  return { cy: chCy, left: ch.left };
                }
              }
            }
            return { cy, left: collapsed.left };
          }
          if (off < len) {
            r.setStart(textNode, off);
            r.setEnd(textNode, off + 1);
            const ch = r.getClientRects()[0] ?? r.getBoundingClientRect();
            if (ch && (ch.height > 0 || ch.width > 0)) {
              return { cy: ch.top + ch.height / 2, left: ch.left };
            }
          } else if (len > 0) {
            r.setStart(textNode, len - 1);
            r.setEnd(textNode, len);
            const ch = r.getClientRects()[0] ?? r.getBoundingClientRect();
            if (ch && (ch.height > 0 || ch.width > 0)) {
              return { cy: ch.top + ch.height / 2, left: ch.right };
            }
          }
        } catch {
          // ignore range measurement failure
        }
        return null;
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
        const nextLineIdx = dir === 'down' ? curLineIdx + 1 : curLineIdx - 1;
        if (nextLineIdx >= 0 && nextLineIdx < lines.length) {
          const targetLine = lines[nextLineIdx];
          const clampedX = Math.max(
            targetLine.left + 1,
            Math.min(caretX, targetLine.right - 1)
          );
          const inBlockPt = probeInBlock(
            clampedX,
            targetLine,
            curBlockEl,
            curBlockIdx
          );
          if (
            inBlockPt &&
            ((dir === 'down' && comparePoints(inBlockPt, curPt) > 0) ||
              (dir === 'up' && comparePoints(inBlockPt, curPt) < 0))
          ) {
            return { point: inBlockPt, x: caretX };
          }
        }
      }
    }

    const nextBlockIdx = dir === 'down' ? curBlockIdx + 1 : curBlockIdx - 1;
    if (nextBlockIdx < 0) {
      const startPt = getRootFirstPoint(normViewRoot);
      return startPt ? { point: startPt, x: caretX } : null;
    }
    if (nextBlockIdx >= totalBlocks) {
      const endPt = getRootLastPoint(normViewRoot);
      return endPt ? { point: endPt, x: caretX } : null;
    }

    if (!handle.getBlockElement(nextBlockIdx)) {
      editor.getPort(DOMHostPort)?.reveal?.([nextBlockIdx]);
    }
    const nextBlockEl = handle.getBlockElement(nextBlockIdx);
    if (nextBlockEl && caretX !== null) {
      const lines = groupVisualLines(nextBlockEl);
      if (lines.length > 0) {
        const targetLine =
          dir === 'down' ? lines[0] : (lines.at(-1) ?? lines[0]);
        if (caretX >= targetLine.right - 1 && dir === 'up') {
          const lastPt = getBlockLastPoint(nextBlockIdx, normViewRoot);
          if (lastPt) return { point: lastPt, x: caretX };
        }
        if (caretX <= targetLine.left + 1 && dir === 'down') {
          const firstPt = getBlockFirstPoint(nextBlockIdx, normViewRoot);
          if (firstPt) return { point: firstPt, x: caretX };
        }
        const clampedX = Math.max(
          targetLine.left + 1,
          Math.min(caretX, targetLine.right - 1)
        );
        const probed = probeInBlock(
          clampedX,
          targetLine,
          nextBlockEl,
          nextBlockIdx
        );
        if (probed) return { point: probed, x: caretX };
      }
    }

    const fallbackPt =
      dir === 'down'
        ? getBlockFirstPoint(nextBlockIdx, normViewRoot)
        : getBlockLastPoint(nextBlockIdx, normViewRoot);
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
    const sel = editor.read.selection();
    if (!sel || sel.kind !== 'text') return;
    const selRoot =
      'root' in sel && typeof sel.root === 'string'
        ? sel.root === 'main'
          ? undefined
          : sel.root
        : undefined;
    if (selRoot !== normViewRoot) return;
    const isVirtualizedEditable =
      el.getAttribute('data-editor-virtualized') === 'true' ||
      el.getAttribute('data-editor-paged-virtualized') === 'true';

    if (
      isVirtualizedEditable &&
      ev.shiftKey &&
      (ev.key === 'ArrowDown' || ev.key === 'ArrowUp')
    ) {
      const isViewportBacked = Boolean(projectedUnmountedSel?.viewportBacked);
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
        editor.tx(
          (tx) => {
            tx.setSelection({
              anchor: sel.anchor,
              focus: stepped.point,
              kind: 'text',
              ...(normViewRoot !== undefined ? { root: normViewRoot } : {}),
            });
          },
          { origin: 'dom:selection', save: false }
        );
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
      projectedUnmountedSel?.viewportBacked &&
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
      editor.tx(
        (tx) => {
          tx.setSelection({
            anchor: edgePt,
            focus: edgePt,
            kind: 'text',
            ...(normViewRoot !== undefined ? { root: normViewRoot } : {}),
          });
        },
        { origin: 'dom:selection', save: false }
      );
      editor.getPort(DOMHostPort)?.reveal?.([edgePt.path[0] ?? 0]);
      projectVisibleSelectionForUnmounted();
      return;
    }

    if (
      effectiveReadOnlyRef.current ||
      !projectedUnmountedSel?.viewportBacked
    ) {
      return;
    }
    const unmountedBetween =
      isVirtualizedEditable && hasUnmountedBlocksBetween(sel.anchor, sel.focus);
    if (
      isPointMountedInView(sel.anchor) &&
      isPointMountedInView(sel.focus) &&
      !unmountedBetween
    ) {
      return;
    }
    if (ev.key === 'Backspace' || ev.key === 'Delete') {
      // native-override: virtualized viewport-backed selection spans unmounted blocks so model owns delete
      ev.preventDefault();
      ev.stopImmediatePropagation();
      applyUnmountedTextEdit(sel, 'delete', '');
      return;
    }
    if (ev.key === 'Enter') {
      // native-override: virtualized viewport-backed selection spans unmounted blocks so model owns line break
      ev.preventDefault();
      ev.stopImmediatePropagation();
      applyUnmountedTextEdit(sel, 'break', '');
      return;
    }
    if (ev.key.length === 1) {
      // native-override: virtualized viewport-backed selection spans unmounted blocks so model owns text replace
      ev.preventDefault();
      ev.stopImmediatePropagation();
      applyUnmountedTextEdit(sel, 'insert', ev.key);
    }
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
    const sel = editor.read.selection();
    if (!sel || sel.kind !== 'text') return;
    const selRoot =
      'root' in sel && typeof sel.root === 'string'
        ? sel.root === 'main'
          ? undefined
          : sel.root
        : undefined;
    if (selRoot !== normViewRoot) return;
    const leaves = collectOrderedLeaves();
    const curIdx = leaves.findIndex((l) => pathEquals(l.path, sel.focus.path));
    if (curIdx === -1) return;
    const curLeaf = leaves[curIdx];
    const curBoundary = findHiddenBoundaryForPath(curLeaf.path);
    const horizontal = ev.key === 'ArrowRight' || ev.key === 'ArrowLeft';

    const computeWordStepAcross = (
      leafPath: Path,
      leafLen: number,
      dir: 'backward' | 'forward'
    ): number => {
      const leafNode = editor.read.node(leafPath, normViewRoot);
      const text = leafNode && isTextNode(leafNode) ? leafNode.text : '';
      if (dir === 'forward') {
        const m = /^\s*\w+/u.exec(text) ?? /^\s*\S+/u.exec(text);
        return m ? m[0].length : Math.min(1, leafLen);
      }
      const m = /\w+\s*$/u.exec(text) ?? /\S+\s*$/u.exec(text);
      return m ? Math.max(0, leafLen - m[0].length) : Math.max(0, leafLen - 1);
    };

    const computeWithinLeafStep = (
      leafPath: Path,
      offset: number,
      leafLen: number,
      dir: 'backward' | 'forward'
    ): number => {
      if (!isWordExtend) {
        return dir === 'forward'
          ? Math.min(leafLen, offset + 1)
          : Math.max(0, offset - 1);
      }
      const leafNode = editor.read.node(leafPath, normViewRoot);
      const text = leafNode && isTextNode(leafNode) ? leafNode.text : '';
      if (dir === 'forward') {
        const rest = text.slice(offset);
        const m = /^\s*\w+/u.exec(rest) ?? /^\s*\S+/u.exec(rest);
        return m ? offset + m[0].length : leafLen;
      }
      const before = text.slice(0, offset);
      const m = /\w+\s*$/u.exec(before) ?? /\S+\s*$/u.exec(before);
      return m ? Math.max(0, offset - m[0].length) : 0;
    };

    const hasProjectedOrUnmountedAnchor = Boolean(
      ev.shiftKey &&
      (!isPointMountedInView(sel.anchor) || projectedUnmountedSel !== null)
    );
    const isExpanded =
      !pathEquals(sel.anchor.path, sel.focus.path) ||
      sel.anchor.offset !== sel.focus.offset;
    if (
      horizontal &&
      !ev.shiftKey &&
      isExpanded &&
      !curBoundary &&
      !findHiddenBoundaryForPath(sel.anchor.path)
    ) {
      return;
    }

    let targetPt: Point | null = null;
    let targetBoundary: HiddenBoundaryEntry | null = null;

    if (horizontal) {
      if (isForward) {
        if (
          (curBoundary || hasProjectedOrUnmountedAnchor) &&
          sel.focus.offset < curLeaf.length
        ) {
          targetPt = {
            offset: computeWithinLeafStep(
              curLeaf.path,
              sel.focus.offset,
              curLeaf.length,
              'forward'
            ),
            path: curLeaf.path,
          };
          targetBoundary = curBoundary;
        } else if (sel.focus.offset >= curLeaf.length) {
          let nextIdx = curIdx + 1;
          while (nextIdx < leaves.length) {
            const candidate = leaves[nextIdx];
            const b = findHiddenBoundaryForPath(candidate.path);
            if (!b) {
              if (curBoundary || nextIdx > curIdx + 1) {
                const nextOff = isWordExtend
                  ? computeWordStepAcross(
                      candidate.path,
                      candidate.length,
                      'forward'
                    )
                  : ev.shiftKey && nextIdx > curIdx + 1
                    ? Math.min(1, candidate.length)
                    : 0;
                targetPt = { offset: nextOff, path: candidate.path };
              }
              break;
            }
            if (b.selectionPolicy === 'skip') {
              nextIdx += 1;
              continue;
            }
            targetPt = { offset: 0, path: candidate.path };
            targetBoundary = b;
            break;
          }
          if (
            !targetPt &&
            nextIdx >= leaves.length &&
            curIdx + 1 < leaves.length
          ) {
            const immediate = findHiddenBoundaryForPath(
              leaves[curIdx + 1].path
            );
            if (immediate?.selectionPolicy === 'skip') {
              // native-override: block ArrowRight into trailing skipped hidden boundary without moving caret
              ev.preventDefault();
              ev.stopImmediatePropagation();
              return;
            }
          }
        }
      } else if (
        (curBoundary || hasProjectedOrUnmountedAnchor) &&
        sel.focus.offset > 0
      ) {
        targetPt = {
          offset: computeWithinLeafStep(
            curLeaf.path,
            sel.focus.offset,
            curLeaf.length,
            'backward'
          ),
          path: curLeaf.path,
        };
        targetBoundary = curBoundary;
      } else if (sel.focus.offset <= 0) {
        let prevIdx = curIdx - 1;
        while (prevIdx >= 0) {
          const candidate = leaves[prevIdx];
          const b = findHiddenBoundaryForPath(candidate.path);
          if (!b) {
            if (curBoundary || prevIdx < curIdx - 1) {
              const prevOff = isWordExtend
                ? computeWordStepAcross(
                    candidate.path,
                    candidate.length,
                    'backward'
                  )
                : ev.shiftKey && prevIdx < curIdx - 1
                  ? Math.max(0, candidate.length - 1)
                  : candidate.length;
              targetPt = {
                offset: prevOff,
                path: candidate.path,
              };
            }
            break;
          }
          if (b.selectionPolicy === 'skip') {
            prevIdx -= 1;
            continue;
          }
          targetPt = { offset: candidate.length, path: candidate.path };
          targetBoundary = b;
          break;
        }
        if (!targetPt && prevIdx < 0 && curIdx - 1 >= 0) {
          const immediate = findHiddenBoundaryForPath(leaves[curIdx - 1].path);
          if (immediate?.selectionPolicy === 'skip') {
            // native-override: block ArrowLeft into leading skipped hidden boundary without moving caret
            ev.preventDefault();
            ev.stopImmediatePropagation();
            return;
          }
        }
      }
    } else {
      const curBlockIdx = curLeaf.path[0] ?? 0;
      const step = isForward ? 1 : -1;
      const nextIdx = isForward
        ? leaves.findIndex(
            (l, i) => i > curIdx && (l.path[0] ?? 0) !== curBlockIdx
          )
        : (() => {
            for (let i = curIdx - 1; i >= 0; i -= 1) {
              if ((leaves[i].path[0] ?? 0) !== curBlockIdx) return i;
            }
            return -1;
          })();
      if (nextIdx >= 0) {
        const firstB = findHiddenBoundaryForPath(leaves[nextIdx].path);
        if (curBoundary || firstB) {
          let scanIdx = nextIdx;
          while (scanIdx >= 0 && scanIdx < leaves.length) {
            const candidate = leaves[scanIdx];
            const b = findHiddenBoundaryForPath(candidate.path);
            if (!b) {
              targetPt = {
                offset: isForward ? 0 : candidate.length,
                path: candidate.path,
              };
              break;
            }
            if (b.selectionPolicy === 'skip') {
              scanIdx += step;
              continue;
            }
            targetPt = {
              offset: isForward ? 0 : candidate.length,
              path: candidate.path,
            };
            targetBoundary = b;
            break;
          }
        }
      }
    }

    if (!targetPt) {
      if (
        curBoundary &&
        (ev.shiftKey || isForward || isBackward) &&
        !horizontal
      ) {
        // native-override: hold vertical navigation inside hidden boundary when no sibling target exists
        ev.preventDefault();
        ev.stopImmediatePropagation();
      }
      return;
    }
    // native-override: move selection across hidden coverage boundary via model transaction
    ev.preventDefault();
    ev.stopImmediatePropagation();
    const nextAnchor = ev.shiftKey ? sel.anchor : targetPt;
    const nextRange = { anchor: nextAnchor, focus: targetPt };
    editor.tx(
      (tx) => {
        tx.setSelection({
          anchor: nextAnchor,
          focus: targetPt,
          kind: 'text',
          ...(normViewRoot !== undefined ? { root: normViewRoot } : {}),
        });
      },
      { origin: 'dom:boundary-nav', save: false }
    );
    if (targetBoundary && targetBoundary.selectionPolicy === 'materialize') {
      pendingMaterializeSel = {
        anchor: nextAnchor,
        expiresAt: performance.now() + 1000,
        focus: targetPt,
      };
      targetBoundary.onMaterialize?.({
        boundary: { boundaryId: targetBoundary.boundaryId },
        range: nextRange,
        rangeRole: 'focus',
        reason: 'selection',
      });
    }
    queueMicrotask(() => {
      if (!(localDisposed || getContractDisposed())) {
        tryApplyPendingMaterializeSelection();
        projectVisibleSelectionForUnmounted();
      }
    });
  };

  const extractFilteredPlainTextForHiddenBoundaries = (): {
    readonly handled: boolean;
    readonly text: string;
  } => {
    if (hiddenBoundaryRegistry.entries.size === 0) {
      return { handled: false, text: '' };
    }
    let hasExclude = false;
    for (const entry of hiddenBoundaryRegistry.entries.values()) {
      if (entry.copyPolicy === 'exclude') {
        hasExclude = true;
        break;
      }
    }
    if (!hasExclude) return { handled: false, text: '' };
    const sel = editor.read.selection();
    if (!sel || sel.kind !== 'text') return { handled: false, text: '' };
    const selRoot =
      'root' in sel && typeof sel.root === 'string'
        ? sel.root === 'main'
          ? undefined
          : sel.root
        : undefined;
    if (selRoot !== normViewRoot) return { handled: false, text: '' };
    const [from, to] =
      comparePoints(sel.anchor, sel.focus) <= 0
        ? [sel.anchor, sel.focus]
        : [sel.focus, sel.anchor];
    const leaves = collectOrderedLeaves();
    let sawExcluded = false;
    const blockChunks = new Map<number, string>();
    for (const leaf of leaves) {
      if (
        pathCompare(leaf.path, from.path) < 0 ||
        pathCompare(leaf.path, to.path) > 0
      ) {
        continue;
      }
      const b = findHiddenBoundaryForPath(leaf.path);
      if (b && b.copyPolicy === 'exclude') {
        sawExcluded = true;
        continue;
      }
      const s = pathEquals(leaf.path, from.path) ? from.offset : 0;
      const e = pathEquals(leaf.path, to.path) ? to.offset : leaf.length;
      if (e > s) {
        const bIdx = leaf.path[0] ?? 0;
        blockChunks.set(
          bIdx,
          (blockChunks.get(bIdx) ?? '') + leaf.text.slice(s, e)
        );
      }
    }
    if (!sawExcluded) return { handled: false, text: '' };
    const orderedBlocks = Array.from(blockChunks.entries())
      .sort((a, b) => a[0] - b[0])
      .map(([, chunk]) => chunk);
    return { handled: true, text: orderedBlocks.join('\n') };
  };

  const onBoundaryCopy = (rawEv: Event) => {
    if (rawEv.defaultPrevented) return;
    const filtered = extractFilteredPlainTextForHiddenBoundaries();
    if (!filtered.handled) return;
    const ev = rawEv as ClipboardEvent;
    if (ev.clipboardData) {
      ev.clipboardData.setData('text/plain', filtered.text);
      // native-override: write clipboard plain text excluding hidden boundaries with exclude copy policy
      ev.preventDefault();
      ev.stopImmediatePropagation();
    }
  };

  const domClipboardForBoundaries = (
    editor as unknown as {
      readonly api?: {
        readonly dom?: {
          readonly clipboard?: {
            writeSelection?: (
              dataTransfer?: Pick<DataTransfer, 'setData'>
            ) => unknown;
          };
        };
      };
    }
  ).api?.dom?.clipboard;
  const origBoundaryWriteSelection = domClipboardForBoundaries?.writeSelection;
  const wrappedBoundaryWriteSelection = (
    dataTransfer?: Pick<DataTransfer, 'setData'>
  ): unknown => {
    const filtered = extractFilteredPlainTextForHiddenBoundaries();
    if (filtered.handled) {
      if (filtered.text.length > 0) {
        dataTransfer?.setData('text/plain', filtered.text);
      }
      return null;
    }
    return origBoundaryWriteSelection?.(dataTransfer);
  };
  if (
    domClipboardForBoundaries &&
    typeof origBoundaryWriteSelection === 'function'
  ) {
    domClipboardForBoundaries.writeSelection = wrappedBoundaryWriteSelection;
  }

  const scrollTargetForUnmounted: EventTarget =
    resolvedScrollContainer ?? el.ownerDocument.defaultView ?? el;
  const onScrollProjectUnmounted = () => {
    if (
      projectedUnmountedSel ||
      el.getAttribute('data-editor-virtualized') === 'true' ||
      el.getAttribute('data-editor-paged-virtualized') === 'true'
    ) {
      projectVisibleSelectionForUnmounted();
    }
  };

  void _unusedIsPathInHiddenBoundary;
  void _unusedFindHiddenBoundaryForPath;
  const findHiddenBoundaryForPath = (path: Path): HiddenBoundaryEntry | null =>
    findHiddenBoundaryInRegistry(hiddenBoundaryRegistry, path);

  const winForShift = el.ownerDocument.defaultView;
  el.addEventListener('mousedown', onUnmountedShiftMouseDown, true);
  el.addEventListener('pointerdown', onUnmountedTouchPointerDown, true);
  el.addEventListener('pointerup', onUnmountedTouchPointerEnd, true);
  el.addEventListener('pointercancel', onUnmountedTouchPointerEnd, true);
  el.addEventListener('beforeinput', onUnmountedBeforeInput, true);
  el.addEventListener('keydown', onUnmountedKeyDown, true);
  el.addEventListener('keydown', onBoundaryKeyDown, true);
  el.addEventListener('copy', onBoundaryCopy, true);
  (
    el as {
      __edShouldGuardProjectedSelection?: (
        domSel: globalThis.Selection | null
      ) => boolean;
    }
  ).__edShouldGuardProjectedSelection = shouldGuardProjectedSelection;
  el.ownerDocument.addEventListener(
    'selectionchange',
    onUnmountedSelectionGuard,
    true
  );
  scrollTargetForUnmounted.addEventListener(
    'scroll',
    onScrollProjectUnmounted,
    { passive: true }
  );
  winForShift?.addEventListener('mousemove', onShiftDragMouseMove, true);
  winForShift?.addEventListener('mouseup', onShiftDragMouseUp, true);

  if (
    hiddenBoundaryRegistry.entries.size > 0 ||
    el.getAttribute('data-editor-virtualized') === 'true' ||
    el.getAttribute('data-editor-paged-virtualized') === 'true'
  ) {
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
      const selAfter = editor.read.selection();
      if (selAfter?.kind === 'text') {
        const selRoot =
          'root' in selAfter && typeof selAfter.root === 'string'
            ? selAfter.root === 'main'
              ? undefined
              : selAfter.root
            : undefined;
        if (selRoot === normViewRoot) {
          const focusBoundary = findHiddenBoundaryForPath(selAfter.focus.path);
          if (
            focusBoundary &&
            focusBoundary.selectionPolicy === 'materialize'
          ) {
            pendingMaterializeSel = {
              anchor: selAfter.anchor,
              expiresAt: performance.now() + 1000,
              focus: selAfter.focus,
            };
            focusBoundary.onMaterialize?.({
              boundary: { boundaryId: focusBoundary.boundaryId },
              range: { anchor: selAfter.anchor, focus: selAfter.focus },
              rangeRole: 'focus',
              reason: 'selection',
            });
          }
        }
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
      el.removeEventListener('mousedown', onUnmountedShiftMouseDown, true);
      el.removeEventListener('pointerdown', onUnmountedTouchPointerDown, true);
      el.removeEventListener('pointerup', onUnmountedTouchPointerEnd, true);
      el.removeEventListener('pointercancel', onUnmountedTouchPointerEnd, true);
      el.removeEventListener('beforeinput', onUnmountedBeforeInput, true);
      el.removeEventListener('keydown', onUnmountedKeyDown, true);
      el.removeEventListener('keydown', onBoundaryKeyDown, true);
      el.removeEventListener('copy', onBoundaryCopy, true);
      delete (
        el as {
          __edShouldGuardProjectedSelection?: (
            domSel: globalThis.Selection | null
          ) => boolean;
        }
      ).__edShouldGuardProjectedSelection;
      el.ownerDocument.removeEventListener(
        'selectionchange',
        onUnmountedSelectionGuard,
        true
      );
      scrollTargetForUnmounted.removeEventListener(
        'scroll',
        onScrollProjectUnmounted
      );
      winForShift?.removeEventListener('mousemove', onShiftDragMouseMove, true);
      winForShift?.removeEventListener('mouseup', onShiftDragMouseUp, true);
      if (
        domClipboardForBoundaries &&
        domClipboardForBoundaries.writeSelection ===
          wrappedBoundaryWriteSelection
      ) {
        domClipboardForBoundaries.writeSelection = origBoundaryWriteSelection;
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
