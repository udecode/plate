import {
  DOMHostPort,
  isElementNode,
  type NodeKey,
  type Path,
  pathCompare,
  pathEquals,
  type Point,
  type TextSelection,
  nodeTexts,
  blockCount,
  childrenGet,
  nodeGet,
  nodeKey,
  selectionGet,
} from '../../../core';
import {
  isCollapsedSelection,
  orderedSelectionPoints,
} from '../../../dom/input-helpers';
import { toDOMPoint } from '../../../dom/reconciler';
import {
  readDOMSelectionPoints,
  sameDOMSelectionPoints,
  writeDOMSelectionPoints,
} from '../../../dom/selection-writes';
import type { MountedBlockSlotView } from '../../../dom/types';
import {
  clearRootSelection,
  comparePoints,
  getDocumentSelection,
  type HiddenBoundaryEntry,
  isContentDOMMounted,
  isUnknownPreservedElement,
  normalizeRoot,
  readProjectedViewSelection,
  writeProjectedViewSelection,
} from '../../../react/plate-view-lazy-shared';
import { mainOwnerBlockIndex } from '../../../react/view-interactions';
import {
  HIDDEN_EDGE_SEL,
  SKIP_OMITTED,
  syncPinSet,
  type UnmountedBoundaryEnv,
  type UnmountedBoundaryProjection,
  type UnmountedBoundarySharedState,
} from './unmounted-boundary-types';

export function createOmittedChildNominator(env: UnmountedBoundaryEnv) {
  const { ctx } = env;
  const { editor, handle, propsRef, root } = ctx;

  const findOmittedChild = (path: Path) => {
    const { components, unknownWidget } = propsRef.current;
    const holes =
      components && path.length >= 2 && !env.findBoundary(path)
        ? handle.getActiveHoles?.()
        : null;
    if (!components || !holes?.size) return null;
    const liveMap = ctx.getLiveWidgetMap();
    for (let d = 1; d < path.length; d += 1) {
      const pPath = path.slice(0, d);
      const cPath = path.slice(0, d + 1);
      const parent = nodeGet(editor, pPath, root);
      const child = nodeGet(editor, cPath, root);
      if (!parent || !isElementNode(parent) || !child) return null;
      const { type } = parent;
      const bd =
        d === 1
          ? ctx.compiledDecorationsRef.current?.blockBundles.get(pPath[0])
          : undefined;
      if (
        editor.state.schema.isVoid(type) ||
        SKIP_OMITTED.has(type) ||
        (liveMap.has(type) && !components[type]) ||
        bd?.fold ||
        bd?.hasInline ||
        (unknownWidget && isUnknownPreservedElement(editor, parent))
      ) {
        continue;
      }
      const pKey = nodeKey(editor, parent, root);
      const hole =
        pKey !== null && !ctx.externalTextRuntime?.real?.hasEntry(pKey)
          ? holes.get(pKey)
          : undefined;
      if (!hole?.contentDOM || isContentDOMMounted(hole.contentDOM)) continue;
      const childKey = nodeKey(editor, child, root);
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
    const sel = propsRef.current.components ? env.readSel() : null;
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
    env.deferFrame(() => {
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
      env.deferFrame(() => {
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

  return {
    nominateRenderContractSelection,
    resetOmittedChildren: () => reportedOmitted.clear(),
  };
}

function findBoundaryEdgeDom(
  doc: Document,
  el: HTMLElement,
  mountedDom: readonly [Node, number],
  sel: TextSelection,
  bothMounted: boolean,
  towardStart: boolean
): readonly [Node, number] | null {
  const mEl =
    mountedDom[0].nodeType === 1
      ? (mountedDom[0] as HTMLElement)
      : mountedDom[0].parentElement;
  const slice =
    bothMounted || sel.anchor.path[0] === sel.focus.path[0]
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
  return edgeDom;
}

export function createSelectionProjection(
  env: UnmountedBoundaryEnv,
  state: UnmountedBoundarySharedState
): UnmountedBoundaryProjection {
  const { ctx, doc } = env;
  const { editor, el, handle, hiddenBoundaryRegistry, normViewRoot } = ctx;
  const pinnedSel = new Set<number>();
  const slotView = {
    getBlockElement: (i: number) => handle.getBlockElement(i),
  } as unknown as MountedBlockSlotView;

  const syncSelectionPins = (next: readonly number[]) =>
    syncPinSet(handle, pinnedSel, next, 'selection');

  const isInEl = (
    res: readonly [Node, number] | null
  ): res is readonly [Node, number] =>
    Boolean(res?.[0]?.isConnected && el.contains(res[0]));

  const resolveMountedDOM = (pt: Point): readonly [Node, number] | null => {
    if (env.findBoundary(pt.path)) return null;
    const raw = editor.getPort(DOMHostPort)?.resolveDOMPoint?.(pt);
    let res: readonly [Node, number] | null = Array.isArray(raw)
      ? [raw[0] as Node, raw[1] as number]
      : null;
    if (!isInEl(res)) res = toDOMPoint(slotView, pt, null, env.getBlock);
    if (!isInEl(res)) return null;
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
    state.forceViewport = false;
    state.preferPinned = false;
    state.projectedSel = null;
    clearViewportBackedSelectionState();
  };

  const projectVisibleSelectionForUnmounted = () => {
    const sel = selectionGet(editor);
    const selRoot = normalizeRoot(sel && 'root' in sel ? sel.root : undefined);
    if (normViewRoot === undefined && selRoot !== undefined) {
      resetProjection(resolveMainOwnerBlockIndex(selRoot));
      return;
    }
    if (
      sel?.kind !== 'text' ||
      selRoot !== normViewRoot ||
      ctx.externalTextRuntime?.real?.hasEntryAtLeafPath(sel.anchor.path) ||
      ctx.externalTextRuntime?.real?.hasEntryAtLeafPath(sel.focus.path)
    ) {
      resetProjection();
      return;
    }
    const virtualized = env.isVirtualized();
    let unmountedBetween = false;
    let useViewport = false;
    if (virtualized) {
      if (isCollapsedSelection(sel)) {
        const restore = isVpAttr() || state.projectedSel === 'caret';
        resetProjection();
        const dom = resolveMountedDOM(sel.anchor);
        if (restore && dom && doc.activeElement === el) {
          applyNative(dom, dom, false);
        }
        // Chromium creates a caret in the first visible row on the next keydown.
        state.projectedSel = dom ? null : 'caret';
        return;
      }
      const total = blockCount(editor, normViewRoot);
      const aIdx = sel.anchor.path[0] ?? 0;
      const fIdx = sel.focus.path[0] ?? 0;
      unmountedBetween = hasUnmountedBetween(sel.anchor, sel.focus);
      const isSelectAll =
        (editor.lastCommit()?.meta?.origin ?? '') === 'input:selectAll' ||
        (Math.min(aIdx, fIdx) === 0 &&
          Math.max(aIdx, fIdx) === total - 1 &&
          unmountedBetween);
      const usePinned =
        !state.forceViewport &&
        !isSelectAll &&
        (total < 1000 || state.preferPinned);
      syncSelectionPins(usePinned ? [aIdx, fIdx] : []);
      useViewport =
        !usePinned && (unmountedBetween || isSelectAll || state.forceViewport);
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
      state.projectedSel = 'viewport';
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
        state.projectedSel = unmountedBetween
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
        state.projectedSel = null;
        return;
      }
    }

    const mountedDom = focusDom ?? anchorDom;
    if (!mountedDom) {
      state.projectedSel = null;
      return;
    }
    const towardStart = focusDom ? dir < 0 : dir > 0;
    const edgeDom = findBoundaryEdgeDom(
      doc,
      el,
      mountedDom,
      sel,
      Boolean(anchorDom && focusDom),
      towardStart
    );
    const domSel =
      edgeDom &&
      applyNative(
        focusDom ? edgeDom : mountedDom,
        focusDom ?? edgeDom,
        Boolean(focusDom) !== towardStart
      );
    state.projectedSel = domSel ? readDOMSelectionPoints(domSel) : null;
  };

  const materialize = (
    anchor: Point,
    focus: Point,
    boundary: HiddenBoundaryEntry | null
  ) => {
    if (boundary?.selectionPolicy !== 'materialize') return;
    state.pendingMat = { anchor, expiresAt: performance.now() + 1000, focus };
    boundary.onMaterialize?.({
      boundary: { boundaryId: boundary.boundaryId },
      range: { anchor, focus },
      rangeRole: 'focus',
      reason: 'selection',
    });
  };

  const flushMaterialize = () => {
    if (!state.pendingMat || performance.now() > state.pendingMat.expiresAt) {
      state.pendingMat = null;
      return;
    }
    const focusDom = resolveMountedDOM(state.pendingMat.focus);
    if (!focusDom) return;
    const { anchor, focus } = state.pendingMat;
    state.pendingMat = null;
    const curSel = env.readSel();
    if (
      !curSel ||
      comparePoints(curSel.anchor, anchor) !== 0 ||
      comparePoints(curSel.focus, focus) !== 0
    ) {
      env.select(anchor, focus, 'dom:boundary-nav');
    }
    const anchorDom = resolveMountedDOM(anchor);
    if (anchorDom) {
      applyNative(anchorDom, focusDom, comparePoints(anchor, focus) > 0);
    }
    projectVisibleSelectionForUnmounted();
  };

  const shouldGuardProjectedSelection = (
    domSel: globalThis.Selection | null
  ): boolean => {
    if (
      ctx.getSuppressProjectedSelChange() ||
      (state.pendingMat && performance.now() <= state.pendingMat.expiresAt)
    ) {
      return true;
    }
    if (!state.projectedSel) return false;
    const pts = readDOMSelectionPoints(domSel);
    const touchWord = Boolean(
      (state.activeTouch || performance.now() <= state.recentTouchEndUntil) &&
      domSel &&
      !domSel.isCollapsed &&
      el.contains(domSel.anchorNode) &&
      el.contains(domSel.focusNode)
    );
    if (typeof state.projectedSel === 'string') {
      return (
        !pts ||
        (!(state.activeNonShift && !(state.drag?.moved && !state.drag.shift)) &&
          !touchWord &&
          !(state.projectedSel === 'caret' && state.activeTouch))
      );
    }
    return (
      (pts && sameDOMSelectionPoints(pts, state.projectedSel)) ||
      (state.activeTouch && !touchWord)
    );
  };

  const filteredCopyText = () => {
    const hasExclude = [...hiddenBoundaryRegistry.entries.values()].some(
      (e) => e.copyPolicy === 'exclude'
    );
    const sel = hasExclude ? env.readSel() : null;
    if (!sel) return null;
    const [from, to] = orderedSelectionPoints(sel);
    let excluded = false;
    const chunks = new Map<number, string>();
    for (const [leaf, path] of nodeTexts(childrenGet(editor, normViewRoot), {
      from: from.path,
      to: to.path,
    })) {
      if (env.findBoundary(path)?.copyPolicy === 'exclude') {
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

  return {
    applyNative,
    clearViewportBackedSelectionState,
    filteredCopyText,
    flushMaterialize,
    fullyMounted,
    hasUnmountedBetween,
    materialize,
    projectVisibleSelectionForUnmounted,
    resetProjection,
    resolveMainOwnerBlockIndex,
    resolveMountedDOM,
    shouldGuardProjectedSelection,
    syncSelectionPins,
  };
}
