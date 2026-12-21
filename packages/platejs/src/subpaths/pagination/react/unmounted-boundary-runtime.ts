import type React from 'react';

import {
  type Commit,
  DOMHostPort,
  type Editor,
  isElementNode,
  isTextNode,
  NodeApi,
  type NodeKey,
  type Path,
  pathCompare,
  pathEquals,
  type Point,
  type TextSelection,
} from '../../../core';
import {
  fromDOMPoint,
  type MountedBlockSlotView,
  type MountedEditorHandle,
} from '../../../dom';
import {
  isCollapsedSelection,
  orderedSelectionPoints,
} from '../../../dom/input-helpers';
import { wordDeleteOffset } from '../../../dom/motion';
import { caretPointFromCoords } from '../../../dom/pointer';
import { toDOMPoint } from '../../../dom/reconciler';
import {
  type DOMSelectionPoints,
  readDOMSelectionPoints,
  sameDOMSelectionPoints,
  writeDOMSelectionPoints,
} from '../../../dom/selection-writes';
import type { PaginationViewportBridge } from '../../../react/pagination-bridge';
import {
  clearRootSelection,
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
  isUnknownPreservedElement,
  normalizeRoot,
  readProjectedViewSelection,
  writeProjectedViewSelection,
} from '../../../react/plate-view-lazy-shared';
import {
  createHiddenBoundaryRegistry,
  type PlateViewStage,
  type ResolvedViewProps,
} from '../../../react/plate-view-shared';
import type { BoundWidgetConfig } from '../../../react/widgets';
import {
  attachViewInteractions,
  mainOwnerBlockIndex,
} from '../../roots/react/view-interactions';
import { createToroidalSlotView } from '../../virtualized/react/toroidal';

interface UnmountedBoundaryControllerContext {
  readonly compiledDecorationsRef: React.RefObject<CompiledStructuralDecorations | null>;
  readonly editor: Editor;
  readonly effectiveReadOnlyRef: React.RefObject<boolean>;
  readonly el: HTMLDivElement;
  readonly externalTextRuntime: import('../../../react/plate-view-shared').ExternalTextBridgeLike;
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

const SKIP_OMITTED = new Set(['table', 'table-row', 'tr', 'tableRow']);
const INPUT_KIND: Record<string, 'break' | 'delete' | 'insert'> = {
  deleteByCut: 'delete',
  deleteContentBackward: 'delete',
  deleteContentForward: 'delete',
  insertLineBreak: 'break',
  insertParagraph: 'break',
  insertText: 'insert',
};
const HIDDEN_EDGE_SEL =
  '[data-editor-dom-coverage-boundary],[data-editor-hidden-slot="true"],[data-foreign-surface],[contenteditable="false"]';

function measureCaretRect(doc: Document, node: Node, offset: number) {
  try {
    const r = doc.createRange();
    r.setStart(node, offset);
    r.collapse(true);
    const rect = r.getClientRects()[0] ?? r.getBoundingClientRect();
    return rect && (rect.height || rect.width || rect.left) ? rect : null;
  } catch {
    return null;
  }
}

function syncPinSet(
  handle: MountedEditorHandle,
  prev: Set<number>,
  nextIndices: readonly number[],
  reason: 'selection' | 'widget'
) {
  const next = new Set(nextIndices);
  for (const i of prev) {
    if (!next.has(i)) {
      handle.unpinBlock?.(i, reason);
      prev.delete(i);
    }
  }
  for (const i of next) {
    if (!prev.has(i)) {
      handle.pinBlock?.(i, reason);
      prev.add(i);
    }
  }
}

function consume(ev: Event, immediate = true) {
  // native-override: model owns selection, navigation, edits, and copy across unmounted or hidden boundaries
  ev.preventDefault();
  if (immediate) ev.stopImmediatePropagation();
}

function attachUnmountedBoundaryController(
  ctx: UnmountedBoundaryControllerContext
): UnmountedBoundaryController {
  const {
    editor,
    el,
    handle,
    hiddenBoundaryRegistry,
    normViewRoot,
    pagedWidgetPinsRef,
    paginationBridgeRef,
    propsRef,
    root,
  } = ctx;
  const doc = el.ownerDocument;
  const ac = new AbortController();
  const on = (
    target: EventTarget | null | undefined,
    type: string,
    fn: (ev: any) => void,
    passive = false
  ) =>
    target?.addEventListener(type, fn, {
      capture: true,
      passive,
      signal: ac.signal,
    });
  const getBlock = (i: number) => editor.read.blockAt(i, normViewRoot);
  const isDisposed = () => ac.signal.aborted || ctx.getContractDisposed();
  const isVirtualized = () =>
    el.getAttribute('data-editor-virtualized') === 'true' ||
    el.getAttribute('data-editor-paged-virtualized') === 'true';
  const revealBlock = (idx: number) =>
    editor.getPort(DOMHostPort)?.reveal?.([idx]);
  const readSel = () => {
    const s = editor.read.selection();
    return s?.kind === 'text' && normalizeRoot(s.root) === normViewRoot
      ? s
      : null;
  };
  const selAt = (anchor: Point, focus: Point): TextSelection => ({
    anchor,
    focus,
    kind: 'text',
    ...(normViewRoot !== undefined && { root: normViewRoot }),
  });
  const select = (anchor: Point, focus: Point, origin = 'dom:selection') =>
    editor.tx((tx) => tx.setSelection(selAt(anchor, focus)), {
      origin,
      save: false,
    });
  const findBoundary = (p: Path) =>
    findHiddenBoundaryInRegistry(hiddenBoundaryRegistry, p);
  const deferFrame = (fn: () => void) => {
    const run = () =>
      !isDisposed() && setTimeout(() => !isDisposed() && fn(), 0);
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(run);
    else run();
  };

  const findOmittedChild = (path: Path) => {
    const { components, unknownWidget } = propsRef.current;
    const holes =
      components && path.length >= 2 && !findBoundary(path)
        ? handle.getActiveHoles?.()
        : null;
    if (!components || !holes?.size) return null;
    const liveMap = ctx.getLiveWidgetMap();
    for (let d = 1; d < path.length; d += 1) {
      const pPath = path.slice(0, d);
      const cPath = path.slice(0, d + 1);
      const parent = editor.read.node(pPath, root);
      const child = editor.read.node(cPath, root);
      if (!parent || !isElementNode(parent) || !child) return null;
      const { type } = parent;
      const bd =
        d === 1
          ? ctx.compiledDecorationsRef.current?.blockBundles.get(pPath[0])
          : undefined;
      if (
        editor.kit.schema.isVoid(type) ||
        SKIP_OMITTED.has(type) ||
        (liveMap.has(type) && !components[type]) ||
        bd?.fold ||
        bd?.hasInline ||
        (unknownWidget && isUnknownPreservedElement(editor, parent))
      ) {
        continue;
      }
      const pKey = editor.read.key(parent, root);
      const hole =
        pKey !== null && !ctx.externalTextRuntime.real?.hasEntry(pKey)
          ? holes.get(pKey)
          : undefined;
      if (!hole?.contentDOM || isContentDOMMounted(hole.contentDOM)) continue;
      const childKey = editor.read.key(child, root);
      return childKey === null
        ? null
        : { childKey, childPath: cPath, parentPath: pPath, parentType: type };
    }
    return null;
  };

  const reportedOmitted = new Set<NodeKey>();
  const pendingProbes: Path[] = [];
  let lookScheduled = false;

  const nominateRenderContractSelection = () => {
    const sel = propsRef.current.components ? readSel() : null;
    if (!sel) return;
    if (sel.anchor.path.length >= 2) pendingProbes.push(sel.anchor.path);
    if (
      sel.focus.path.length >= 2 &&
      !pathEquals(sel.anchor.path, sel.focus.path)
    ) {
      pendingProbes.push(sel.focus.path);
    }
    if (!pendingProbes.length || lookScheduled) return;
    lookScheduled = true;
    deferFrame(() => {
      lookScheduled = false;
      if (ctx.isComposingRef.current) return;
      const seen = new Set<NodeKey>();
      const hits: Array<
        readonly [NonNullable<ReturnType<typeof findOmittedChild>>, Path]
      > = [];
      for (const p of pendingProbes.splice(0)) {
        const c = findOmittedChild(p);
        if (c && !reportedOmitted.has(c.childKey) && !seen.has(c.childKey)) {
          seen.add(c.childKey);
          hits.push([c, p]);
        }
      }
      if (!hits.length) return;
      deferFrame(() => {
        if (ctx.isComposingRef.current) return;
        const rf = (globalThis as { reportError?: (e: unknown) => void })
          .reportError;
        for (const [c, p] of hits) {
          const latest = reportedOmitted.has(c.childKey)
            ? null
            : findOmittedChild(p);
          if (latest?.childKey !== c.childKey) continue;
          reportedOmitted.add(latest.childKey);
          const err = new Error(
            `Editor render-element selection-export check failed: renderElement for "${latest.parentType}" at ${latest.parentPath.join('.')} omitted editable child ${latest.childPath.join('.')} without a DOM coverage boundary. Render children or register a DOMCoverage boundary.`
          );
          try {
            if (typeof rf === 'function') rf(err);
            else globalThis.console?.error(err);
          } catch {
            globalThis.console?.error(err);
          }
        }
      });
    });
  };

  const slotView = {
    getBlockElement: (i: number) => handle.getBlockElement(i),
  } as unknown as MountedBlockSlotView;

  const resolveMountedDOM = (pt: Point): readonly [Node, number] | null => {
    if (findBoundary(pt.path)) return null;
    const raw = editor.getPort(DOMHostPort)?.resolveDOMPoint?.(pt);
    let res: readonly [Node, number] | null = Array.isArray(raw)
      ? [raw[0] as Node, raw[1] as number]
      : null;
    if (!res?.[0]?.isConnected || !el.contains(res[0])) {
      res = toDOMPoint(slotView, pt, null, getBlock);
    }
    if (!res?.[0]?.isConnected || !el.contains(res[0])) return null;
    const hostEl =
      res[0].nodeType === 1 ? (res[0] as HTMLElement) : res[0].parentElement;
    return hostEl?.closest('[data-editor-hidden-slot="true"]') ? null : res;
  };

  const hasUnmountedBetween = (a: Point, f: Point) => {
    const lo = Math.min(a.path[0] ?? 0, f.path[0] ?? 0);
    const hi = Math.max(a.path[0] ?? 0, f.path[0] ?? 0);
    for (let i = lo; i <= hi; i += 1) {
      if (!handle.getBlockElement(i)) return true;
    }
    return false;
  };

  const fullyMounted = (sel: TextSelection, virtualized: boolean) =>
    (!virtualized || !hasUnmountedBetween(sel.anchor, sel.focus)) &&
    resolveMountedDOM(sel.anchor) !== null &&
    resolveMountedDOM(sel.focus) !== null;

  pagedWidgetPinsRef.current.clear();
  if (ctx.isPagedVirtualized) {
    el.removeAttribute('data-editor-virtualized');
    el.setAttribute('data-editor-paged-virtualized', 'true');
    const plan = paginationBridgeRef.current?.pagedViewportPlan;
    if (plan) {
      syncPinSet(handle, pagedWidgetPinsRef.current, plan.indexes, 'widget');
      paginationBridgeRef.current?.notifyMountedBlocksChanged();
    }
  } else {
    el.removeAttribute('data-editor-paged-virtualized');
  }

  const pinnedSel = new Set<number>();
  const syncSelectionPins = (next: readonly number[]) =>
    syncPinSet(handle, pinnedSel, next, 'selection');

  let projectedSel: DOMSelectionPoints | 'caret' | 'viewport' | null = null;
  let activeTouch = false;
  let recentTouchEndUntil = 0;
  let activeNonShift = false;
  let drag: {
    anchor: Point;
    moved: boolean;
    shift: boolean;
    startX: number;
    startY: number;
  } | null = null;
  let forceViewport = false;
  let preferPinned = false;
  let shiftPreferredX: number | null = null;
  let pendingMat: { anchor: Point; expiresAt: number; focus: Point } | null =
    null;

  const isVpAttr = () =>
    el.getAttribute('data-editor-viewport-selection') === 'viewport-backed' ||
    Boolean(readProjectedViewSelection(editor)?.viewportBacked);

  const clearViewportBackedSelectionState = () => {
    el.removeAttribute('data-editor-viewport-selection');
    const vs = readProjectedViewSelection(editor);
    if (
      vs?.viewportBacked &&
      normalizeRoot(vs.anchor.point.root) === normViewRoot
    ) {
      writeProjectedViewSelection(editor, null);
    }
  };

  const applyNative = (
    a: readonly [Node, number],
    f: readonly [Node, number],
    backward: boolean
  ) => {
    const domSel = getDocumentSelection(doc);
    if (!domSel) return null;
    ctx.setSuppressProjectedSelChange(true);
    try {
      writeDOMSelectionPoints(domSel, a[0], a[1], f[0], f[1], {
        backward,
        doc,
      });
    } finally {
      ctx.setSuppressProjectedSelChange(false);
    }
    return domSel;
  };

  const resolveMainOwnerBlockIndex = (childRoot: string) =>
    mainOwnerBlockIndex(editor, childRoot);

  const resetProjection = (owner: number | null = null) => {
    syncSelectionPins(owner === null ? [] : [owner]);
    forceViewport = false;
    preferPinned = false;
    projectedSel = null;
    clearViewportBackedSelectionState();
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
      ctx.externalTextRuntime.real?.hasEntryAtLeafPath(sel.anchor.path) ||
      ctx.externalTextRuntime.real?.hasEntryAtLeafPath(sel.focus.path)
    ) {
      resetProjection();
      return;
    }
    const virtualized = isVirtualized();
    let unmountedBetween = false;
    let useViewport = false;
    if (virtualized) {
      if (isCollapsedSelection(sel)) {
        const restore = isVpAttr() || projectedSel === 'caret';
        resetProjection();
        const dom = resolveMountedDOM(sel.anchor);
        if (restore && dom && doc.activeElement === el) {
          applyNative(dom, dom, false);
        }
        // Chromium creates a caret in the first visible row on the next keydown.
        projectedSel = dom ? null : 'caret';
        return;
      }
      const total = editor.read.blockCount(normViewRoot);
      const aIdx = sel.anchor.path[0] ?? 0;
      const fIdx = sel.focus.path[0] ?? 0;
      unmountedBetween = hasUnmountedBetween(sel.anchor, sel.focus);
      const isSelectAll =
        (editor.lastCommit()?.meta?.origin ?? '') === 'input:selectAll' ||
        (Math.min(aIdx, fIdx) === 0 &&
          Math.max(aIdx, fIdx) === total - 1 &&
          unmountedBetween);
      const usePinned =
        !forceViewport && !isSelectAll && (total < 1000 || preferPinned);
      syncSelectionPins(usePinned ? [aIdx, fIdx] : []);
      useViewport =
        !usePinned && (unmountedBetween || isSelectAll || forceViewport);
    }

    const anchorDom = resolveMountedDOM(sel.anchor);
    const focusDom = resolveMountedDOM(sel.focus);
    const dir = comparePoints(sel.anchor, sel.focus);
    if (virtualized && (useViewport || !anchorDom || !focusDom)) {
      syncSelectionPins([]);
      el.setAttribute('data-editor-viewport-selection', 'viewport-backed');
      const withRoot = (pt: Point) =>
        normViewRoot === undefined ? pt : { ...pt, root: normViewRoot };
      clearRootSelection(el, ctx.setSuppressProjectedSelChange);
      writeProjectedViewSelection(editor, {
        anchor: { point: withRoot(sel.anchor) },
        focus: { point: withRoot(sel.focus) },
        segments: { backward: dir > 0 },
        viewportBacked: true,
      });
      projectedSel = 'viewport';
      return;
    }

    if (anchorDom && focusDom) {
      const wasVp = isVpAttr();
      clearViewportBackedSelectionState();
      if (doc.activeElement === el && (wasVp || unmountedBetween)) {
        const live = readDOMSelectionPoints(getDocumentSelection(doc));
        if (
          wasVp ||
          !live ||
          !sameDOMSelectionPoints(live, { anchor: anchorDom, focus: focusDom })
        ) {
          applyNative(anchorDom, focusDom, dir > 0);
        }
      }
      if (virtualized) {
        projectedSel = unmountedBetween
          ? readDOMSelectionPoints(getDocumentSelection(doc))
          : null;
        return;
      }
      const [lo, hi] = orderedSelectionPoints(sel);
      if (
        !dir ||
        ![...hiddenBoundaryRegistry.entries.values()].some(
          (e) =>
            e.selectionPolicy !== 'skip' &&
            pathCompare(e.fromPath, lo.path) > 0 &&
            pathCompare(e.toPath, hi.path) < 0
        )
      ) {
        projectedSel = null;
        return;
      }
    }

    const mountedDom = focusDom ?? anchorDom;
    if (!mountedDom) {
      projectedSel = null;
      return;
    }
    const towardStart = focusDom ? dir < 0 : dir > 0;
    const mEl =
      mountedDom[0].nodeType === 1
        ? (mountedDom[0] as HTMLElement)
        : mountedDom[0].parentElement;
    const slice =
      (anchorDom && focusDom) || sel.anchor.path[0] === sel.focus.path[0]
        ? mEl?.closest<HTMLElement>('[data-editor-content-slice]')
        : null;
    const walker = doc.createTreeWalker(
      slice && el.contains(slice) ? slice : el,
      NodeFilter.SHOW_TEXT
    );
    let edgeDom: readonly [Node, number] | null = null;
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if (n.parentElement && !n.parentElement.closest(HIDDEN_EDGE_SEL)) {
        edgeDom = towardStart ? [n, 0] : [n, (n as Text).length];
        if (towardStart) break;
      }
    }
    const domSel =
      edgeDom &&
      applyNative(
        focusDom ? edgeDom : mountedDom,
        focusDom ?? edgeDom,
        Boolean(focusDom) !== towardStart
      );
    projectedSel = domSel ? readDOMSelectionPoints(domSel) : null;
  };

  const probeAt = (x: number, y: number, hintIdx?: number, owned = true) => {
    const hit = caretPointFromCoords(doc, x, y);
    return hit &&
      el.contains(hit.node) &&
      (!owned || isEventOwnedByEditable(el, hit.node))
      ? fromDOMPoint(el, getBlock, hit.node, hit.offset, hintIdx)
      : null;
  };

  const resolveCoordsToPoint = (x: number, y: number): Point | null => {
    let bestEl: (HTMLElement & { __edBlockIdx?: number }) | null = null;
    let bestDist = Infinity;
    for (const ch of el.children as unknown as Iterable<
      HTMLElement & { __edBlockIdx?: number }
    >) {
      if (typeof ch.__edBlockIdx !== 'number') continue;
      const r = ch.getBoundingClientRect();
      if (!r.height && !r.width) continue;
      const d = y < r.top ? r.top - y : y > r.bottom ? y - r.bottom : 0;
      if (d < bestDist) {
        bestDist = d;
        bestEl = ch;
        if (d === 0) break;
      }
    }
    const idx = bestEl?.__edBlockIdx;
    if (bestEl && typeof idx === 'number') {
      const rects = collectBlockTextClientRects(bestEl);
      if (rects.length) {
        let nearest = rects[0];
        let maxBottom = -Infinity;
        for (const r of rects) {
          if (r.bottom > maxBottom) maxBottom = r.bottom;
          if (
            Math.abs(r.top + r.height / 2 - y) <
            Math.abs(nearest.top + nearest.height / 2 - y)
          ) {
            nearest = r;
          }
        }
        const cy = nearest.top + nearest.height / 2;
        let left = Infinity;
        let right = -Infinity;
        for (const r of rects) {
          if (Math.abs(r.top + r.height / 2 - cy) <= 6) {
            left = Math.min(left, r.left);
            right = Math.max(right, r.right);
          }
        }
        if (Number.isFinite(left) && Number.isFinite(right)) {
          if (x > left + 1 && x < right - 1) {
            const raw = probeAt(x, y, idx);
            if (raw?.path[0] === idx) return raw;
          }
          if (x >= right - 1) {
            if (cy >= maxBottom - 10) {
              const last = getBlockLastPoint(editor, idx, normViewRoot);
              if (last) return last;
            }
            const rt = probeAt(right - 1, cy, idx);
            if (rt?.path[0] === idx) return rt;
          }
          const linePt = probeAt(
            Math.max(left + 1, Math.min(x, right - 1)),
            cy,
            idx
          );
          if (linePt?.path[0] === idx) return linePt;
        }
      }
    }
    return probeAt(x, y);
  };

  const groupVisualLines = (blockEl: HTMLElement) => {
    const lines: Array<{
      bottom: number;
      cy: number;
      left: number;
      right: number;
      top: number;
    }> = [];
    for (const r of collectBlockTextClientRects(blockEl)) {
      const cy = r.top + r.height / 2;
      const hit = lines.find((l) => Math.abs(l.cy - cy) <= 6);
      if (hit) {
        hit.left = Math.min(hit.left, r.left);
        hit.right = Math.max(hit.right, r.right);
        hit.top = Math.min(hit.top, r.top);
        hit.bottom = Math.max(hit.bottom, r.bottom);
        hit.cy = (hit.top + hit.bottom) / 2;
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

  const probeInBlock = (
    x: number,
    targetLine: { readonly cy: number },
    blockEl: HTMLElement,
    blockIdx: number
  ): Point | null => {
    const direct = probeAt(x, targetLine.cy, blockIdx, false);
    if (direct?.path[0] === blockIdx) return direct;
    let bestDist = Infinity;
    let bestNode: globalThis.Text | null = null;
    let bestOffset = 0;
    const measureOffset = (textNode: globalThis.Text, off: number) => {
      const len = textNode.data.length;
      try {
        const r = doc.createRange();
        r.setStart(textNode, off);
        r.collapse(true);
        const c = r.getClientRects()[0] ?? r.getBoundingClientRect();
        if (c && (c.height || c.width)) {
          const cy = c.top + c.height / 2;
          if (Math.abs(cy - targetLine.cy) <= 6) return { cy, left: c.left };
          if (off < len) {
            r.setStart(textNode, off);
            r.setEnd(textNode, off + 1);
            const ch = r.getClientRects()[0] ?? r.getBoundingClientRect();
            if (
              ch &&
              (ch.height || ch.width) &&
              Math.abs(ch.top + ch.height / 2 - targetLine.cy) <= 6
            ) {
              return { cy: ch.top + ch.height / 2, left: ch.left };
            }
          }
          return { cy, left: c.left };
        }
        if (off < len) {
          r.setStart(textNode, off);
          r.setEnd(textNode, off + 1);
          const ch = r.getClientRects()[0] ?? r.getBoundingClientRect();
          if (ch && (ch.height || ch.width)) {
            return { cy: ch.top + ch.height / 2, left: ch.left };
          }
        } else if (len > 0) {
          r.setStart(textNode, len - 1);
          r.setEnd(textNode, len);
          const ch = r.getClientRects()[0] ?? r.getBoundingClientRect();
          if (ch && (ch.height || ch.width)) {
            return { cy: ch.top + ch.height / 2, left: ch.right };
          }
        }
      } catch {
        // Ignore range measurement failures.
      }
      return null;
    };
    const walk = (node: Node) => {
      if (node.nodeType === 3) {
        const tn = node as globalThis.Text;
        const len = tn.data.length;
        if (!len) return;
        let onLine = false;
        try {
          const r = doc.createRange();
          r.selectNodeContents(tn);
          for (const rect of r.getClientRects()) {
            if (
              (rect.height || rect.width) &&
              Math.abs(rect.top + rect.height / 2 - targetLine.cy) <= 6
            ) {
              onLine = true;
              break;
            }
          }
        } catch {
          return;
        }
        if (!onLine) return;
        let lo = 0;
        let hi = len;
        while (lo <= hi) {
          const mid = (lo + hi) >> 1;
          const m = measureOffset(tn, mid);
          if (!m) break;
          if (m.cy < targetLine.cy - 6) lo = mid + 1;
          else if (m.cy > targetLine.cy + 6) hi = mid - 1;
          else {
            const dist = Math.abs(m.left - x);
            if (dist < bestDist) {
              bestDist = dist;
              bestNode = tn;
              bestOffset = mid;
            }
            if (m.left < x) lo = mid + 1;
            else hi = mid - 1;
          }
        }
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
        for (const ch of nodeEl.childNodes) walk(ch);
      }
    };
    walk(blockEl);
    if (!bestNode) return null;
    const pt = fromDOMPoint(el, getBlock, bestNode, bestOffset, blockIdx);
    return pt?.path[0] === blockIdx ? pt : null;
  };

  const stepVertical = (curPt: Point, down: boolean, prefX: number | null) => {
    const total = editor.read.blockCount(normViewRoot);
    if (!total) return null;
    const curIdx = curPt.path[0] ?? 0;
    const curDom = resolveMountedDOM(curPt);
    const curRect = curDom ? measureCaretRect(doc, curDom[0], curDom[1]) : null;
    const caretX = prefX ?? curRect?.left ?? null;
    const curBlockEl = handle.getBlockElement(curIdx);
    if (curBlockEl && curRect && caretX !== null) {
      const lines = groupVisualLines(curBlockEl);
      if (lines.length > 1) {
        const curY = curRect.top + curRect.height / 2;
        let curLineIdx = 0;
        let bestD = Infinity;
        for (let i = 0; i < lines.length; i += 1) {
          const d = Math.abs(lines[i].cy - curY);
          if (d < bestD) {
            bestD = d;
            curLineIdx = i;
          }
        }
        const nextLine = lines[curLineIdx + (down ? 1 : -1)];
        if (nextLine) {
          const same = probeInBlock(
            Math.max(nextLine.left + 1, Math.min(caretX, nextLine.right - 1)),
            nextLine,
            curBlockEl,
            curIdx
          );
          if (
            same?.path[0] === curIdx &&
            (down
              ? comparePoints(same, curPt) > 0
              : comparePoints(same, curPt) < 0)
          ) {
            return { point: same, x: caretX };
          }
        }
      }
    }
    const nextIdx = curIdx + (down ? 1 : -1);
    if (nextIdx < 0 || nextIdx >= total) {
      const pt = (down ? getRootLastPoint : getRootFirstPoint)(
        editor,
        normViewRoot
      );
      return pt ? { point: pt, x: caretX } : null;
    }
    if (!handle.getBlockElement(nextIdx)) revealBlock(nextIdx);
    const nextEl = handle.getBlockElement(nextIdx);
    if (nextEl && caretX !== null) {
      const lines = groupVisualLines(nextEl);
      const targetLine = down ? lines[0] : (lines.at(-1) ?? lines[0]);
      if (targetLine) {
        if (caretX >= targetLine.right - 1 && !down) {
          const last = getBlockLastPoint(editor, nextIdx, normViewRoot);
          if (last) return { point: last, x: caretX };
        }
        if (caretX <= targetLine.left + 1 && down) {
          const first = getBlockFirstPoint(editor, nextIdx, normViewRoot);
          if (first) return { point: first, x: caretX };
        }
        const hit = probeInBlock(
          Math.max(targetLine.left + 1, Math.min(caretX, targetLine.right - 1)),
          targetLine,
          nextEl,
          nextIdx
        );
        if (hit?.path[0] === nextIdx) return { point: hit, x: caretX };
      }
    }
    const fb = (down ? getBlockFirstPoint : getBlockLastPoint)(
      editor,
      nextIdx,
      normViewRoot
    );
    const leaf = fb ? editor.read.node(fb.path, normViewRoot) : null;
    const maxOff = leaf && isTextNode(leaf) ? leaf.text.length : 0;
    return fb
      ? {
          point: {
            offset: Math.max(0, Math.min(curPt.offset, maxOff)),
            path: fb.path,
          },
          x: caretX,
        }
      : null;
  };

  const materialize = (
    anchor: Point,
    focus: Point,
    boundary: HiddenBoundaryEntry | null
  ) => {
    if (boundary?.selectionPolicy !== 'materialize') return;
    pendingMat = { anchor, expiresAt: performance.now() + 1000, focus };
    boundary.onMaterialize?.({
      boundary: { boundaryId: boundary.boundaryId },
      range: { anchor, focus },
      rangeRole: 'focus',
      reason: 'selection',
    });
  };

  const flushMaterialize = () => {
    if (!pendingMat || performance.now() > pendingMat.expiresAt) {
      pendingMat = null;
      return;
    }
    const focusDom = resolveMountedDOM(pendingMat.focus);
    if (!focusDom) return;
    const { anchor, focus } = pendingMat;
    pendingMat = null;
    const curSel = readSel();
    if (
      !curSel ||
      comparePoints(curSel.anchor, anchor) !== 0 ||
      comparePoints(curSel.focus, focus) !== 0
    ) {
      select(anchor, focus, 'dom:boundary-nav');
    }
    const anchorDom = resolveMountedDOM(anchor);
    if (anchorDom) {
      applyNative(anchorDom, focusDom, comparePoints(anchor, focus) > 0);
    }
    projectVisibleSelectionForUnmounted();
  };

  const unsubBoundaryRegistry = hiddenBoundaryRegistry.subscribe(
    () =>
      !isDisposed() && queueMicrotask(() => !isDisposed() && flushMaterialize())
  );

  const shouldGuardProjectedSelection = (
    domSel: globalThis.Selection | null
  ): boolean => {
    if (
      ctx.getSuppressProjectedSelChange() ||
      (pendingMat && performance.now() <= pendingMat.expiresAt)
    ) {
      return true;
    }
    if (!projectedSel) return false;
    const pts = readDOMSelectionPoints(domSel);
    const touchWord = Boolean(
      (activeTouch || performance.now() <= recentTouchEndUntil) &&
      domSel &&
      !domSel.isCollapsed &&
      el.contains(domSel.anchorNode) &&
      el.contains(domSel.focusNode)
    );
    if (typeof projectedSel === 'string') {
      return (
        !pts ||
        (!(activeNonShift && !(drag?.moved && !drag.shift)) &&
          !touchWord &&
          !(projectedSel === 'caret' && activeTouch))
      );
    }
    return (
      (pts && sameDOMSelectionPoints(pts, projectedSel)) ||
      (activeTouch && !touchWord)
    );
  };

  const applyEdit = (
    sel: TextSelection,
    kind: 'break' | 'delete' | 'insert',
    insertStr = ''
  ) => {
    resetProjection();
    const [startPt] = orderedSelectionPoints(sel);
    const origin =
      kind === 'insert'
        ? 'input:insertText'
        : kind === 'break'
          ? 'input:insertBreak'
          : 'input:delete';
    editor.tx(
      (tx) => {
        tx.text.delete({ root: normViewRoot });
        const after = tx.selection();
        if (after?.kind !== 'text' || !isCollapsedSelection(after)) {
          tx.setSelection(selAt(startPt, startPt));
        }
        if (insertStr) tx.text.insert(insertStr, { root: normViewRoot });
        else if (kind === 'break') tx.nodes.split({ root: normViewRoot });
      },
      { origin }
    );
  };

  const handleBoundaryKeyDown = (ev: KeyboardEvent, sel: TextSelection) => {
    if (!hiddenBoundaryRegistry.entries.size) return;
    const { key } = ev;
    const horiz = key === 'ArrowRight' || key === 'ArrowLeft';
    const fwd = key === 'ArrowRight' || key === 'ArrowDown';
    const isWord = Boolean(
      ev.shiftKey && (ev.ctrlKey || ev.altKey) && !ev.metaKey && horiz
    );
    if (
      ((ev.metaKey || ev.ctrlKey || ev.altKey) && !isWord) ||
      (!fwd && key !== 'ArrowLeft' && key !== 'ArrowUp')
    ) {
      return;
    }
    const { anchor, focus } = sel;
    const cur = editor.read.node(focus.path, normViewRoot);
    const curBoundary = cur && isTextNode(cur) ? findBoundary(focus.path) : 0;
    if (
      curBoundary === 0 ||
      (horiz &&
        !ev.shiftKey &&
        comparePoints(anchor, focus) !== 0 &&
        !curBoundary &&
        !findBoundary(anchor.path))
    ) {
      return;
    }
    const curText = (cur as { text: string }).text;
    const step = (text: string, off: number) =>
      isWord
        ? wordDeleteOffset(text, off, fwd)
        : Math.max(0, Math.min(text.length, off + (fwd ? 1 : -1)));
    let target: Point | undefined;
    let boundary = curBoundary;
    if (horiz && (fwd ? focus.offset < curText.length : focus.offset > 0)) {
      if (
        !curBoundary &&
        !(ev.shiftKey && (projectedSel || !resolveMountedDOM(anchor)))
      ) {
        return;
      }
      target = { offset: step(curText, focus.offset), path: focus.path };
    } else {
      let skipped = false;
      for (const [node, path] of NodeApi.nodes(
        editor.read.children(normViewRoot),
        fwd ? { from: focus.path } : { reverse: true, to: focus.path }
      )) {
        if (
          !isTextNode(node) ||
          (horiz ? pathEquals(path, focus.path) : path[0] === focus.path[0])
        ) {
          continue;
        }
        boundary = findBoundary(path);
        if (!boundary && !curBoundary && !skipped) return;
        if (boundary?.selectionPolicy === 'skip') {
          skipped = true;
          continue;
        }
        const edge = fwd ? 0 : node.text.length;
        const extend =
          horiz && !boundary && (isWord || (ev.shiftKey && skipped));
        target = { offset: extend ? step(node.text, edge) : edge, path };
        break;
      }
      if (!target && !(horiz ? skipped : curBoundary)) return;
    }
    consume(ev);
    if (!target) return;
    const nextAnchor = ev.shiftKey ? anchor : target;
    select(nextAnchor, target, 'dom:boundary-nav');
    materialize(nextAnchor, target, boundary);
    queueMicrotask(() => {
      if (!isDisposed()) {
        flushMaterialize();
        projectVisibleSelectionForUnmounted();
      }
    });
  };

  const filteredCopyText = () => {
    const hasExclude = [...hiddenBoundaryRegistry.entries.values()].some(
      (e) => e.copyPolicy === 'exclude'
    );
    const sel = hasExclude ? readSel() : null;
    if (!sel) return null;
    const [from, to] = orderedSelectionPoints(sel);
    let excluded = false;
    const chunks = new Map<number, string>();
    for (const [leaf, path] of NodeApi.texts(
      editor.read.children(normViewRoot),
      { from: from.path, to: to.path }
    )) {
      if (findBoundary(path)?.copyPolicy === 'exclude') {
        excluded = true;
        continue;
      }
      const s = pathEquals(path, from.path) ? from.offset : 0;
      const e = pathEquals(path, to.path) ? to.offset : leaf.text.length;
      if (e > s) {
        chunks.set(
          path[0],
          (chunks.get(path[0]) ?? '') + leaf.text.slice(s, e)
        );
      }
    }
    return excluded ? [...chunks.values()].join('\n') : null;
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

  const onTouchEnd = (ev: PointerEvent) => {
    if (ev.pointerType !== 'touch') return;
    activeTouch = false;
    recentTouchEndUntil = performance.now() + 150;
  };
  on(el, 'pointerdown', (e: PointerEvent) => {
    if (e.pointerType === 'touch') activeTouch = true;
    else recentTouchEndUntil = 0;
  });
  on(el, 'pointerup', onTouchEnd);
  on(el, 'pointercancel', onTouchEnd);

  on(el, 'mousedown', (ev: MouseEvent) => {
    if (
      ev.defaultPrevented ||
      ev.button !== 0 ||
      !isEventOwnedByEditable(el, ev.target)
    ) {
      return;
    }
    shiftPreferredX = null;
    const virtualized = isVirtualized();
    const modified = ev.altKey || ev.ctrlKey || ev.metaKey;
    const mkDrag = (anchor: Point) => ({
      anchor,
      moved: false,
      shift: ev.shiftKey,
      startX: ev.clientX,
      startY: ev.clientY,
    });
    if (!ev.shiftKey) {
      if (projectedSel === 'caret') projectedSel = null;
      activeNonShift = true;
      forceViewport = false;
      preferPinned = false;
      const a =
        virtualized &&
        !modified &&
        resolveCoordsToPoint(ev.clientX, ev.clientY);
      drag = a ? mkDrag(a) : null;
      return;
    }
    drag = null;
    const sel = !modified ? readSel() : null;
    const clickedPt = sel && resolveCoordsToPoint(ev.clientX, ev.clientY);
    if (
      !sel ||
      !clickedPt ||
      (resolveMountedDOM(sel.anchor) &&
        !(virtualized && hasUnmountedBetween(sel.anchor, clickedPt)))
    ) {
      return;
    }
    consume(ev);
    if (doc.activeElement !== el) el.focus({ preventScroll: true });
    drag = mkDrag(sel.anchor);
    if (virtualized) {
      forceViewport = false;
      preferPinned = editor.read.blockCount(normViewRoot) < 1000;
      if (preferPinned) {
        syncSelectionPins([sel.anchor.path[0] ?? 0, clickedPt.path[0] ?? 0]);
      }
    }
    select(sel.anchor, clickedPt, 'dom:shift-click');
    projectVisibleSelectionForUnmounted();
  });

  on(el, 'beforeinput', (ev: InputEvent) => {
    if (
      ev.defaultPrevented ||
      ctx.effectiveReadOnlyRef.current ||
      ctx.isComposingRef.current ||
      !isEventOwnedByEditable(el, ev.target)
    ) {
      return;
    }
    const virtualized = isVirtualized();
    if (!projectedSel && !virtualized) return;
    const sel = readSel();
    if (!sel || fullyMounted(sel, virtualized)) {
      if (projectedSel || !sel) {
        projectedSel = null;
        clearViewportBackedSelectionState();
      }
      return;
    }
    const kind = INPUT_KIND[ev.inputType];
    if (!kind) return;
    consume(ev);
    applyEdit(
      sel,
      kind,
      kind === 'insert' && typeof ev.data === 'string' ? ev.data : ''
    );
  });

  on(el, 'keydown', (ev: KeyboardEvent) => {
    recentTouchEndUntil = 0;
    if (
      ev.defaultPrevented ||
      ctx.isComposingRef.current ||
      !isEventOwnedByEditable(el, ev.target)
    ) {
      return;
    }
    const { key } = ev;
    if (key !== 'Shift' && key !== 'ArrowDown' && key !== 'ArrowUp') {
      shiftPreferredX = null;
    }
    const sel = readSel();
    if (!sel) return;
    if (ev.metaKey || ev.ctrlKey || ev.altKey) {
      handleBoundaryKeyDown(ev, sel);
      return;
    }
    const virtualized = isVirtualized();
    if (
      virtualized &&
      ev.shiftKey &&
      (key === 'ArrowDown' || key === 'ArrowUp')
    ) {
      const total = editor.read.blockCount(normViewRoot);
      const down = key === 'ArrowDown';
      const nextIdx = Math.max(
        0,
        Math.min(total - 1, (sel.focus.path[0] ?? 0) + (down ? 1 : -1))
      );
      if (
        projectedSel === 'viewport' ||
        !fullyMounted(sel, true) ||
        !handle.getBlockElement(nextIdx) ||
        total >= 1000
      ) {
        const stepped = stepVertical(sel.focus, down, shiftPreferredX);
        if (!stepped) return;
        consume(ev);
        if (total >= 1000) forceViewport = true;
        shiftPreferredX = stepped.x;
        select(sel.anchor, stepped.point);
        const tIdx = stepped.point.path[0] ?? 0;
        if (!handle.getBlockElement(tIdx)) revealBlock(tIdx);
        const host = ctx.resolvedScrollContainer ?? el;
        const dom = resolveMountedDOM(stepped.point);
        const cr =
          dom && host.scrollHeight > host.clientHeight
            ? measureCaretRect(doc, dom[0], dom[1])
            : null;
        const vr = cr ? host.getBoundingClientRect() : null;
        if (cr && vr?.height) {
          if (cr.top < vr.top) host.scrollTop += cr.top - vr.top;
          else if (cr.bottom > vr.bottom) {
            host.scrollTop += cr.bottom - vr.bottom;
          }
        } else {
          handle.getBlockElement(tIdx)?.scrollIntoView?.({ block: 'nearest' });
        }
        projectVisibleSelectionForUnmounted();
        return;
      }
    }
    if (
      projectedSel === 'viewport' &&
      !ev.shiftKey &&
      /^Arrow(Left|Right|Up|Down)$/.test(key)
    ) {
      const [startPt, endPt] = orderedSelectionPoints(sel);
      const edgePt = key === 'ArrowLeft' || key === 'ArrowUp' ? startPt : endPt;
      consume(ev);
      forceViewport = false;
      preferPinned = false;
      select(edgePt, edgePt);
      revealBlock(edgePt.path[0] ?? 0);
      projectVisibleSelectionForUnmounted();
      return;
    }
    if (
      !ctx.effectiveReadOnlyRef.current &&
      projectedSel === 'viewport' &&
      !fullyMounted(sel, virtualized)
    ) {
      const kind =
        key === 'Backspace' || key === 'Delete'
          ? 'delete'
          : key === 'Enter'
            ? 'break'
            : key?.length === 1
              ? 'insert'
              : null;
      if (kind) {
        consume(ev);
        applyEdit(sel, kind, kind === 'insert' ? key : '');
        return;
      }
    }
    handleBoundaryKeyDown(ev, sel);
  });

  on(el, 'copy', (ev: ClipboardEvent) => {
    if (ev.defaultPrevented) return;
    const text = filteredCopyText();
    if (text === null || !ev.clipboardData) return;
    ev.clipboardData.setData('text/plain', text);
    consume(ev);
  });

  const editable = el as HTMLDivElement & {
    __edShouldGuardProjectedSelection?: typeof shouldGuardProjectedSelection;
  };
  editable.__edShouldGuardProjectedSelection = shouldGuardProjectedSelection;

  on(doc, 'selectionchange', (rawEv: Event) => {
    if (ctx.getSuppressProjectedSelChange()) {
      rawEv.stopImmediatePropagation();
      return;
    }
    if (pendingMat) {
      if (performance.now() <= pendingMat.expiresAt) {
        if (resolveMountedDOM(pendingMat.focus)) flushMaterialize();
        rawEv.stopImmediatePropagation();
        return;
      }
      pendingMat = null;
    }
    if (!projectedSel) return;
    const domSel = getDocumentSelection(doc);
    if (shouldGuardProjectedSelection(domSel)) {
      if (
        domSel?.rangeCount &&
        !el.contains(domSel.anchorNode) &&
        !el.contains(domSel.focusNode)
      ) {
        return;
      }
      rawEv.stopImmediatePropagation();
      if (typeof projectedSel === 'string') {
        clearRootSelection(el, ctx.setSuppressProjectedSelChange);
      }
      return;
    }
    projectedSel = null;
    clearViewportBackedSelectionState();
  });

  (ctx.resolvedScrollContainer ?? doc.defaultView ?? el)?.addEventListener(
    'scroll',
    () =>
      (projectedSel || isVirtualized()) &&
      projectVisibleSelectionForUnmounted(),
    { passive: true, signal: ac.signal }
  );

  on(doc.defaultView, 'mousemove', (ev: MouseEvent) => {
    if (!drag) return;
    if (!(ev.buttons & 1)) {
      drag = null;
      return;
    }
    const { anchor, moved, shift, startX, startY } = drag;
    if (!moved && Math.hypot(ev.clientX - startX, ev.clientY - startY) < 4) {
      return;
    }
    const next = resolveCoordsToPoint(ev.clientX, ev.clientY);
    if (
      !next ||
      (!shift &&
        !moved &&
        resolveMountedDOM(anchor) &&
        !hasUnmountedBetween(anchor, next))
    ) {
      return;
    }
    drag.moved = true;
    forceViewport = true;
    preferPinned = false;
    consume(ev, false);
    select(anchor, next, shift ? 'dom:shift-drag' : 'dom:virtual-drag');
    projectVisibleSelectionForUnmounted();
  });

  on(doc.defaultView, 'mouseup', () => {
    activeNonShift = false;
    drag = null;
  });

  if (hiddenBoundaryRegistry.entries.size || isVirtualized()) {
    projectVisibleSelectionForUnmounted();
  }

  return {
    cleanup: () => {
      ac.abort();
      delete editable.__edShouldGuardProjectedSelection;
      if (clipboard?.writeSelection === writeSelection) {
        clipboard.writeSelection = originalWrite;
      }
      unsubBoundaryRegistry();
      syncSelectionPins([]);
      clearViewportBackedSelectionState();
    },
    clearViewportBackedSelectionState,
    handleCommit: (commit: Commit) => {
      nominateRenderContractSelection();
      if (
        commit.selectionChanged &&
        commit.meta?.origin !== 'dom:boundary-nav' &&
        commit.meta?.origin !== 'dom:selection' &&
        hiddenBoundaryRegistry.entries.size > 0
      ) {
        const sel = readSel();
        if (sel) {
          materialize(sel.anchor, sel.focus, findBoundary(sel.focus.path));
        }
      }
      queueMicrotask(
        () => !isDisposed() && projectVisibleSelectionForUnmounted()
      );
    },
    nominateRenderContractSelection,
    projectVisibleSelectionForUnmounted,
    resetOmittedChildren: () => reportedOmitted.clear(),
    resolveMainOwnerBlockIndex,
    shouldGuardProjectedSelection,
    syncSelectionPins,
  };
}

function attachLazyUnmountedBoundaryController(
  ctx: UnmountedBoundaryControllerContext & {
    readonly effectiveVirtualize: boolean;
    readonly onCleanup: (fn: () => void) => void;
  }
) {
  let runtime: UnmountedBoundaryController | null = null;
  const shouldActivate = () =>
    ctx.effectiveVirtualize ||
    ctx.isPagedVirtualized ||
    ctx.propsRef.current.viewport !== undefined ||
    ctx.hiddenBoundaryRegistry.entries.size > 0 ||
    Boolean(ctx.propsRef.current.components);
  const ensure = () => {
    if (!runtime && !ctx.getContractDisposed()) {
      runtime = attachUnmountedBoundaryController(ctx);
    }
  };
  if (shouldActivate()) ensure();
  ctx.onCleanup(
    ctx.hiddenBoundaryRegistry.subscribe(() => {
      if (!runtime && ctx.hiddenBoundaryRegistry.entries.size > 0) ensure();
    })
  );
  return {
    cleanup: () => {
      runtime?.cleanup();
      runtime = null;
    },
    getCtrl: () => runtime,
    handleCommit: (commit: Commit) => {
      if (runtime) runtime.handleCommit(commit);
      else if (shouldActivate()) ensure();
    },
    resetOmittedChildren: () => runtime?.resetOmittedChildren(),
  };
}

/** Track selection across hidden children and supply the toroidal viewport when virtualized. */
export function hiddenBoundaries(): PlateViewStage {
  return {
    view: {
      boundaryController: attachLazyUnmountedBoundaryController,
      createHiddenBoundaryRegistry,
      interactions: attachViewInteractions,
      toroidal: createToroidalSlotView,
    },
  };
}
