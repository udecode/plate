import type { ResolvedPageMetrics } from '../../../pagination';
import {
  estimateBlockMetrics,
  measureWeightedTextUnits,
  readAstBlockFlowHints,
} from '../../../pagination/estimate';
import {
  blockFlowFlags,
  buildSnapshotFromSliceState,
  extractSolvedTableBreaks,
  flowHintsFromFlags,
  totalPagesHeight,
} from '../../../pagination/layout-adapter';
import { resolveBlockSectionIndex } from '../../../pagination/page-settings';
import {
  collectDirectBlocks,
  countTopLevelBlocks,
  findOwnedTable,
  getDirectBlockKey,
  getTopLevelBlockAt,
  isVirtualSpacerElement,
  readBlockFlowHints,
  setRuntimeStyle,
} from './dom-helpers';
import {
  measureFootnoteDefinitionHeights,
  syncPlacedInsertionAttrs,
} from './footnotes';
import type { FragmentPortRuntime } from './fragment-port';
import {
  blockAt,
  blockCount,
  buildBreakMaps,
  type CachedProbedBlock,
  createBreakCarryAbsorber,
  getCalibratorForEditable,
  getToroidalPlacerHost,
  type LayoutPassContext,
  matchesExpectedBlockHeight,
  measureNaturalBlockHeight,
  mergeHints,
  nodeKeyAt,
  publishEmptyLayoutState,
  resolveDirectBlockGap,
  solveWithLazyLineProbing,
  syncColumnWidthMeasurementAttr,
  syncMultiColAndSectionAttrs,
} from './layout-passes-helpers.internal';
import type { ProbedBlockLines } from './line-metrics';
import { createSolverBlockPlacer } from './placer';
import {
  measureTableMeta,
  resolveTableDomForBlock,
  syncTableCellSplits,
} from './table-dom';
import type {
  DesiredTableMirrors,
  FlowBlockItem,
  MeasuredTableMeta,
  NormalizedFlowSnapshot,
  PageSliceState,
} from './types';

export type { CachedProbedBlock, LayoutPassContext };

export function tryWarmSingleBlockFastPath(
  editable: HTMLElement,
  editableRect: DOMRect,
  metrics: ResolvedPageMetrics,
  breakMarginSig: ReadonlyMap<string, string>,
  fragmentPort: FragmentPortRuntime,
  hasChromeChildren: boolean,
  dirtyIndices: readonly number[],
  prev: PageSliceState,
  zoom: number
): boolean {
  const blockTotal = countTopLevelBlocks(editable);
  if (
    hasChromeChildren ||
    dirtyIndices.length !== 1 ||
    blockTotal !== prev.keys.length
  ) {
    return false;
  }
  const idx = dirtyIndices[0];
  if (idx === undefined || idx < 0 || idx >= blockTotal) {
    return false;
  }
  const el = getTopLevelBlockAt(editable, idx);
  const key = prev.keys[idx] ?? '';
  if (
    !(el instanceof HTMLElement) ||
    el.hasAttribute('data-editor-root-chrome-ignore') ||
    isVirtualSpacerElement(el) ||
    getDirectBlockKey(el, idx) !== key ||
    blockFlowFlags(readBlockFlowHints(el)) !== (prev.flowFlags[idx] ?? 0) ||
    findOwnedTable(el) ||
    el.querySelector('table') !== null
  ) {
    return false;
  }

  if (
    el.hasAttribute('data-editor-page-gap') &&
    !el.style.getPropertyValue('--editor-page-gap')
  ) {
    const be = prev.breaksByKey.get(key);
    if (be) {
      setRuntimeStyle(el, 'pagination', {
        '--editor-page-gap': `${be.appliedMarginTop}px`,
      });
    }
  }
  const rect = el.getBoundingClientRect();
  if (
    !matchesExpectedBlockHeight(
      el,
      idx,
      key,
      rect.height / zoom,
      fragmentPort,
      prev
    )
  ) {
    return false;
  }

  if (idx === 0) {
    if (
      Math.abs(
        Math.max(
          0,
          (rect.top - editableRect.top) / zoom - metrics.margins.top
        ) - (prev.collapsedMargins[0] ?? 0)
      ) > 0.5
    ) {
      return false;
    }
  } else {
    const prevEl = getTopLevelBlockAt(editable, idx - 1);
    if (prevEl instanceof HTMLElement) {
      const g = resolveDirectBlockGap(
        breakMarginSig,
        key,
        el,
        prevEl,
        (rect.top - prevEl.getBoundingClientRect().bottom) / zoom,
        prev
      );
      if (
        g.marginChanged ||
        Math.abs(g.collapsedMarginTop - (prev.collapsedMargins[idx] ?? 0)) > 0.5
      ) {
        return false;
      }
    }
  }
  if (idx + 1 < blockTotal) {
    const nextEl = getTopLevelBlockAt(editable, idx + 1);
    if (nextEl instanceof HTMLElement) {
      const g = resolveDirectBlockGap(
        breakMarginSig,
        prev.keys[idx + 1] ?? '',
        nextEl,
        el,
        (nextEl.getBoundingClientRect().top - rect.bottom) / zoom,
        prev
      );
      if (
        g.marginChanged ||
        Math.abs(g.collapsedMarginTop - (prev.collapsedMargins[idx + 1] ?? 0)) >
          0.5
      ) {
        return false;
      }
    }
  }
  return true;
}

export function trySparseIncrementalLayoutPass(
  ctx: LayoutPassContext,
  editableRect: DOMRect,
  zoom: number,
  prev: PageSliceState,
  dirtyIndices: readonly number[],
  preserveAnchor = false
): boolean {
  const { editable, editor, fragmentPort, metrics, probedLinesRef, settings } =
    ctx;
  const toroidalHost = editor ? getToroidalPlacerHost(editable) : null;
  const isVirtualized = Boolean(
    toroidalHost && !toroidalHost.isPrinting?.() && editor
  );
  if (isVirtualized && !toroidalHost) return false;
  const activeRoot = editable.getAttribute('data-editor-root') || 'main';
  const normRoot = activeRoot === 'main' ? undefined : activeRoot;
  const totalCount =
    isVirtualized && editor
      ? blockCount(editor, normRoot)
      : countTopLevelBlocks(editable);

  if (
    (!isVirtualized && ctx.hasChromeChildrenRef.current) ||
    dirtyIndices.length === 0 ||
    totalCount !== prev.keys.length
  ) {
    return false;
  }

  const tableMetaByIndex = new Map<number, MeasuredTableMeta>();
  const indexByKey = ctx.indexByKeyRef.current;
  for (const [tk, meta] of ctx.tableMetaByKeyRef.current) {
    const ti = indexByKey.get(tk);
    if (ti !== undefined && ti >= 0 && ti < totalCount) {
      tableMetaByIndex.set(ti, meta);
    }
  }

  const resolveElByIdx = (idx: number): HTMLElement | undefined => {
    if (isVirtualized && toroidalHost) {
      return toroidalHost.getMountedSlot?.(idx) ?? undefined;
    }
    const ch = getTopLevelBlockAt(editable, idx);
    return ch instanceof HTMLElement ? ch : undefined;
  };

  const measuredRects = new Map<number, DOMRect>();
  const dirtySet = new Set<number>();
  const freshMeasured = new Map<
    number,
    Readonly<{ height: number; probed: ProbedBlockLines | null }>
  >();
  let maxDirty = -1;

  for (const idx of dirtyIndices) {
    if (idx < 0 || idx >= totalCount) return false;
    const key = prev.keys[idx] ?? '';
    if (tableMetaByIndex.has(idx)) return false;
    const el = resolveElByIdx(idx);
    if (!isVirtualized) {
      if (
        !el ||
        el.hasAttribute('data-editor-root-chrome-ignore') ||
        isVirtualSpacerElement(el) ||
        getDirectBlockKey(el, idx) !== key ||
        findOwnedTable(el)
      ) {
        return false;
      }
    } else if (el && findOwnedTable(el)) {
      return false;
    }

    dirtySet.add(idx);
    if (idx > maxDirty) maxDirty = idx;

    if (el) {
      const rect = el.getBoundingClientRect();
      measuredRects.set(idx, rect);
      const md = measureNaturalBlockHeight(
        el,
        key,
        rect,
        zoom,
        fragmentPort,
        probedLinesRef.current,
        Boolean(ctx.flowSnapshotRef.current?.blockFootnotes.get(key)?.length)
      );
      freshMeasured.set(idx, md);
      if (isVirtualized && md.height > 0) {
        ctx.measuredHeightsRef.current.set(key, md.height);
      }
      if (!isVirtualized) {
        for (const n of [idx - 1, idx + 1]) {
          if (n >= 0 && n < totalCount && !measuredRects.has(n)) {
            const nel = resolveElByIdx(n);
            if (nel) measuredRects.set(n, nel.getBoundingClientRect());
          }
        }
      }
    } else if (toroidalHost?.isBlockMeasured(idx)) {
      const height = Math.max(0, toroidalHost.getNaturalHeight(idx));
      ctx.measuredHeightsRef.current.set(key, height);
      freshMeasured.set(idx, { height, probed: null });
    } else {
      return false;
    }
  }

  const activeFlow = ctx.flowSnapshotRef.current;
  const hasSections = Boolean(
    settings.sections && settings.sections.length > 1
  );

  const buildItemAt = (i: number): FlowBlockItem => {
    const key = prev.keys[i] ?? '';
    const isDirty = dirtySet.has(i);
    const fm = freshMeasured.get(i);
    const tableMeta = tableMetaByIndex.get(i);
    let mt = prev.collapsedMargins[i] ?? 0;
    if (!isVirtualized) {
      if (i === 0 && isDirty) {
        const r = measuredRects.get(0);
        if (r) {
          mt = Math.max(
            0,
            (r.top - editableRect.top) / zoom - metrics.margins.top
          );
        }
      } else if (i > 0 && (isDirty || dirtySet.has(i - 1))) {
        const r = measuredRects.get(i);
        const pr = measuredRects.get(i - 1);
        if (r && pr) {
          mt = resolveDirectBlockGap(
            ctx.breakMarginSigRef.current,
            key,
            resolveElByIdx(i) ?? null,
            resolveElByIdx(i - 1) ?? null,
            (r.top - pr.bottom) / zoom,
            prev
          ).collapsedMarginTop;
        }
      }
    }
    const dirtyEl = isDirty ? resolveElByIdx(i) : undefined;
    const baseHints = dirtyEl
      ? readBlockFlowHints(dirtyEl)
      : flowHintsFromFlags(prev.flowFlags[i] ?? 0);
    return {
      ...mergeHints(baseHints, activeFlow?.blockHints.get(key)),
      collapsedMarginTop: mt,
      ...(fm?.probed && !tableMeta
        ? {
            containerPadBottom: fm.probed.containerPadBottom,
            containerPadTop: fm.probed.containerPadTop,
            lines: fm.probed.lines,
            splittable: true,
          }
        : {}),
      ...(tableMeta
        ? { table: tableMeta, trailingPadding: tableMeta.trailingPadding }
        : {}),
      ...(hasSections
        ? { sectionIndex: resolveBlockSectionIndex(settings, i) }
        : {}),
      height: tableMeta
        ? tableMeta.naturalHeight
        : fm
          ? fm.height
          : (prev.heights[i] ?? 0),
      key,
    };
  };

  let sparseItems: FlowBlockItem[];
  if (prev.items && prev.items.length === totalCount) {
    sparseItems = prev.items.slice();
    const touched = new Set<number>();
    for (const idx of dirtySet) {
      touched.add(idx);
      if (!isVirtualized && idx + 1 < totalCount) touched.add(idx + 1);
    }
    for (const idx of touched) {
      sparseItems[idx] = buildItemAt(idx);
    }
  } else {
    sparseItems = prev.keys.map((_k, i) => buildItemAt(i));
  }

  const resolveByKeyAndIdx = (_k: string, idx: number) => resolveElByIdx(idx);
  const {
    exclusions,
    preservedPrefixBlockIndex,
    retainedBreakPlans,
    state: nextState,
  } = solveWithLazyLineProbing({
    budget: ctx.budgetRef.current,
    dirtyEndBlockIndex: maxDirty,
    dirtySet,
    indexByKey,
    items: sparseItems,
    maxRounds: 2,
    metrics,
    prevState: prev,
    probedLines: probedLinesRef.current,
    resolveBlockEl: resolveElByIdx,
    scrollWindow: ctx.scrollWindowRef.current,
    settings,
    tableIndices: new Set<number>(tableMetaByIndex.keys()),
    zoom,
  });

  const preservedSplitKeys = new Set<string>();
  if (preservedPrefixBlockIndex > 0) {
    for (const [k, nextBr] of nextState.breaksByKey) {
      if (nextBr.index >= preservedPrefixBlockIndex) continue;
      const prevBr = prev.breaksByKey.get(k);
      if (
        prevBr &&
        prevBr.index === nextBr.index &&
        prevBr.pageIndex === nextBr.pageIndex &&
        Math.abs(
          (prev.blockTops[prevBr.index] ?? 0) -
            (nextState.blockTops[nextBr.index] ?? 0)
        ) <= 0.5
      ) {
        nextState.breaksByKey.set(k, prevBr);
      }
    }
    const prevPlacements = prev.solverResult?.placements;
    for (const pl of nextState.solverResult?.placements ?? []) {
      if (pl.blockIndex >= preservedPrefixBlockIndex) break;
      if (pl.lineBreaks.length === 0) continue;
      const prevPl = prevPlacements?.[pl.blockIndex];
      if (
        prevPl &&
        prevPl.key === pl.key &&
        prevPl.lineBreaks.length === pl.lineBreaks.length &&
        Math.abs(prevPl.top - pl.top) <= 0.5
      ) {
        preservedSplitKeys.add(pl.key);
      }
    }
  }

  const nextTableBreaks = new Map<string, number>();
  const desiredTableMirrors = new Map<HTMLTableElement, DesiredTableMirrors>();
  if (tableMetaByIndex.size > 0) {
    extractSolvedTableBreaks(
      nextState.solverResult,
      tableMetaByIndex,
      (idx) => resolveTableDomForBlock(resolveElByIdx(idx)),
      nextTableBreaks,
      desiredTableMirrors
    );
  }

  ctx.sliceStateRef.current = nextState;
  ctx.applyRootMetrics(totalPagesHeight(nextState.pages, metrics));
  fragmentPort.applyExclusions(exclusions, retainedBreakPlans, {
    ...(!toroidalHost
      ? {
          onBeforeBlock: createBreakCarryAbsorber(
            nextState.breaksByKey,
            preservedPrefixBlockIndex
          ),
        }
      : {}),
    ...(preservedSplitKeys.size > 0
      ? { preservedKeys: preservedSplitKeys }
      : {}),
  });

  if (toroidalHost) {
    ctx.gapSheet.syncBreaks(ctx.pagedId, new Map(), () => undefined, new Map());
    toroidalHost.setBreakHeightResolver?.((key) =>
      fragmentPort.getTotalBreakHeight(key)
    );
    if (editable.getAttribute('data-editor-paged-placer') !== 'true') {
      editable.setAttribute('data-editor-paged-placer', 'true');
    }
    if (nextState.solverResult) {
      toroidalHost.setPlacer(createSolverBlockPlacer(nextState.solverResult), {
        preserveAnchor,
      });
    }
  } else {
    const { breakIndexByKey, breakMargins } = buildBreakMaps(nextState);
    ctx.gapSheet.syncBreaks(
      ctx.pagedId,
      breakMargins,
      resolveByKeyAndIdx,
      breakIndexByKey
    );
    ctx.syncBreakSignatures(nextState.breaksByKey, resolveByKeyAndIdx, (idx) =>
      idx > 0 ? resolveElByIdx(idx - 1) : undefined
    );
  }

  const tableGapsChanged =
    tableMetaByIndex.size > 0 ? ctx.rowGapManager.sync(nextTableBreaks) : false;
  const mirrorsChanged =
    tableMetaByIndex.size > 0
      ? ctx.headerMirrorManager.sync(desiredTableMirrors)
      : false;
  syncTableCellSplits(
    editable,
    nextState.solverResult,
    tableMetaByIndex,
    resolveElByIdx,
    zoom
  );
  syncMultiColAndSectionAttrs(
    editable,
    nextState,
    resolveElByIdx,
    hasSections,
    Boolean(toroidalHost),
    settings,
    ctx.pageGap
  );

  if (!toroidalHost) {
    ctx.scheduleOrRunResidualCorrection(
      nextState,
      resolveByKeyAndIdx,
      tableGapsChanged || mirrorsChanged,
      {
        preservedPrefixBlockIndex,
        syncWindow: !(tableGapsChanged || mirrorsChanged),
      }
    );
  }
  const { introspector, snapshot: rawSnap } = buildSnapshotFromSliceState(
    nextState,
    settings,
    metrics,
    activeFlow
  );
  const hasUnmeasured = Boolean(toroidalHost?.hasUnmeasuredBlocks());
  ctx.publish(
    editable,
    rawSnap.settled === !hasUnmeasured
      ? rawSnap
      : Object.freeze({ ...rawSnap, settled: !hasUnmeasured }),
    introspector
  );
  return true;
}

/** Unified full layout pass handling both mounted and Toroidal-virtualized hosts. */
export function runUnifiedLayoutPass(
  ctx: LayoutPassContext,
  editableRect: DOMRect,
  zoom: number,
  prev: PageSliceState | null,
  activeFlow: NormalizedFlowSnapshot | null,
  preserveAnchor = false
): void {
  const {
    editable,
    editor,
    fragmentPort,
    metrics,
    probedLinesRef,
    settings,
    win,
  } = ctx;
  const toroidalHost = editor ? getToroidalPlacerHost(editable) : null;
  const isVirtualized = Boolean(
    toroidalHost && !toroidalHost.isPrinting?.() && editor
  );
  const activeRoot = editable.getAttribute('data-editor-root') || 'main';
  const normRoot = activeRoot === 'main' ? undefined : activeRoot;

  const direct = isVirtualized ? null : collectDirectBlocks(editable, editor);
  const elements = direct?.elements ?? [];
  const directKeys = direct?.keys ?? [];
  const directByKey = direct?.blockByKey ?? new Map<string, HTMLElement>();
  ctx.hasChromeChildrenRef.current = isVirtualized
    ? false
    : elements.length !== countTopLevelBlocks(editable);

  const totalCount =
    isVirtualized && editor ? blockCount(editor, normRoot) : elements.length;
  if (totalCount === 0) {
    toroidalHost?.setPlacer(null);
    editable.removeAttribute('data-editor-paged-placer');
    publishEmptyLayoutState(ctx, activeFlow);
    return;
  }
  syncColumnWidthMeasurementAttr(editable, settings, metrics);

  const allKeys = new Array<string>(totalCount);
  const nextIndexMap = ctx.indexByKeyRef.current;
  nextIndexMap.clear();
  const mountedByIndex = new Map<number, HTMLElement>();
  const mountedIndexSet = new Set<number>();
  const blockByKey = new Map<string, HTMLElement>();

  if (isVirtualized && editor && toroidalHost) {
    for (let i = 0; i < totalCount; i += 1) {
      const k = nodeKeyAt(editor, i, normRoot);
      const ks = k != null ? String(k) : String(i);
      allKeys[i] = ks;
      nextIndexMap.set(ks, i);
    }
    const mountedSlots = toroidalHost.getMountedSlots?.();
    if (mountedSlots) {
      for (const [idx, el] of mountedSlots) {
        if (idx < 0 || idx >= totalCount) continue;
        mountedByIndex.set(idx, el);
        mountedIndexSet.add(idx);
        blockByKey.set(allKeys[idx], el);
      }
    }
  } else {
    for (let i = 0; i < totalCount; i += 1) {
      const k = directKeys[i];
      allKeys[i] = k;
      nextIndexMap.set(k, i);
      mountedByIndex.set(i, elements[i]);
      mountedIndexSet.add(i);
      blockByKey.set(k, elements[i]);
    }
  }

  for (const ck of Array.from(probedLinesRef.current.keys())) {
    if (!nextIndexMap.has(ck)) probedLinesRef.current.delete(ck);
  }

  const mountedRects = new Map<number, DOMRect>();
  const measuredData = new Map<
    number,
    Readonly<{ height: number; probed: ProbedBlockLines | null }>
  >();
  const measuredHeights = ctx.measuredHeightsRef.current;
  const blockMargins = ctx.blockMarginsRef.current;

  for (const [idx, el] of mountedByIndex) {
    const key = allKeys[idx];
    const rect = el.getBoundingClientRect();
    mountedRects.set(idx, rect);
    const md = measureNaturalBlockHeight(
      el,
      key,
      rect,
      zoom,
      fragmentPort,
      probedLinesRef.current,
      Boolean(activeFlow?.blockFootnotes.get(key)?.length)
    );
    measuredData.set(idx, md);
    if (isVirtualized) {
      if (md.height > 0) measuredHeights.set(key, md.height);
      if (!blockMargins.has(key)) {
        const tm = toroidalHost?.getBlockMargins?.(idx);
        if (tm) {
          blockMargins.set(key, tm);
        } else if (win?.getComputedStyle && !toroidalHost) {
          const cs = win.getComputedStyle(el);
          blockMargins.set(key, {
            marginBottom: Number.parseFloat(cs.marginBottom) || 0,
            marginTop: el.hasAttribute('data-editor-page-gap')
              ? (blockMargins.get(key)?.marginTop ?? 0)
              : Number.parseFloat(cs.marginTop) || 0,
          });
        }
      }
    }
  }

  const defHeights = new Map<string, number>();
  if (activeFlow && activeFlow.footnoteDefinitionKeys.size > 0) {
    measureFootnoteDefinitionHeights(
      editable,
      activeFlow.footnoteDefinitionKeys,
      isVirtualized ? blockByKey : directByKey,
      zoom,
      defHeights
    );
  }

  const tableMetaByIndex = new Map<number, MeasuredTableMeta>();
  const tableMetaByKey = ctx.tableMetaByKeyRef.current;
  if (isVirtualized) {
    for (const tk of Array.from(tableMetaByKey.keys())) {
      if (!nextIndexMap.has(tk)) tableMetaByKey.delete(tk);
    }
  } else {
    tableMetaByKey.clear();
  }
  const hasAnyTable = Boolean(editable.querySelector('table'));
  if (hasAnyTable) {
    for (const [idx, el] of mountedByIndex) {
      const rect = mountedRects.get(idx);
      const meta = rect ? measureTableMeta(el, rect, zoom) : null;
      if (meta) {
        tableMetaByIndex.set(idx, meta);
        tableMetaByKey.set(allKeys[idx], meta);
        if (isVirtualized) {
          measuredHeights.set(allKeys[idx], meta.naturalHeight);
        }
      }
    }
  }
  if (isVirtualized && tableMetaByKey.size > tableMetaByIndex.size) {
    for (const [tk, meta] of tableMetaByKey) {
      const ti = nextIndexMap.get(tk);
      if (ti !== undefined && !tableMetaByIndex.has(ti)) {
        tableMetaByIndex.set(ti, meta);
      }
    }
  }
  ctx.hasTableRef.current = tableMetaByIndex.size > 0;

  const hasSections = Boolean(
    settings.sections && settings.sections.length > 1
  );
  const colCount = Math.max(1, settings.columns?.count ?? 1);
  const colGap = Math.max(0, settings.columns?.spacePx ?? 24);
  const estCtx = {
    columnCount: colCount,
    columnGapPx: colGap,
    contentWidthPx: metrics.contentWidth,
  };
  const colW = Math.max(
    80,
    (metrics.contentWidth - (colCount - 1) * colGap) / colCount
  );
  const calibrator = isVirtualized
    ? getCalibratorForEditable(editable, colW)
    : undefined;
  if (calibrator && editor) {
    const widthBucket = Math.round(colW / 16);
    for (const [idx, el] of mountedByIndex) {
      const md = measuredData.get(idx);
      if (!md || tableMetaByIndex.has(idx)) continue;
      const node = blockAt(editor, idx, normRoot);
      const blockType =
        node &&
        typeof node === 'object' &&
        'type' in node &&
        typeof node.type === 'string'
          ? node.type
          : el.tagName.toLowerCase();
      if (calibrator.isBucketFrozen(blockType, widthBucket)) continue;
      let lineCount = md.probed?.lines.length ?? 0;
      if (lineCount < 2 && win && typeof win.getComputedStyle === 'function') {
        const cs = win.getComputedStyle(el);
        const lh =
          Number.parseFloat(cs.lineHeight) ||
          (Number.parseFloat(cs.fontSize) || 16) * 1.45;
        if (lh >= 8 && md.height >= lh * 1.6) {
          lineCount = Math.round(md.height / lh);
        }
      }
      if (lineCount < 2) continue;
      const bm =
        blockMargins.get(allKeys[idx]) ?? toroidalHost?.getBlockMargins?.(idx);
      calibrator.observe({
        blockKey: allKeys[idx],
        blockType,
        heightPx: md.height,
        lineCount,
        marginBottomPx: bm?.marginBottom ?? 0,
        marginTopPx: bm?.marginTop ?? 0,
        weightedUnits: measureWeightedTextUnits(el.textContent ?? ''),
        widthBucket,
      });
    }
  }
  const items = new Array<FlowBlockItem>(totalCount);
  let prevResolvedMarginBottom = 0;
  const lineHeightByClass = new Map<string, number>();
  const resolveMountedLineHeight = (el: HTMLElement): number | undefined => {
    if (!win?.getComputedStyle) return undefined;
    const ck = `${el.tagName}|${el.className}`;
    const hit = lineHeightByClass.get(ck);
    if (hit !== undefined) return hit > 0 ? hit : undefined;
    const cs = win.getComputedStyle(el);
    const lh =
      Number.parseFloat(cs.lineHeight) ||
      (Number.parseFloat(cs.fontSize) || 16) * 1.45;
    const valid = Number.isFinite(lh) && lh >= 10 ? lh : 0;
    lineHeightByClass.set(ck, valid);
    return valid > 0 ? valid : undefined;
  };

  for (let i = 0; i < totalCount; i += 1) {
    const key = allKeys[i];
    const el = mountedByIndex.get(i);
    const rect = mountedRects.get(i);
    const tableMeta = tableMetaByIndex.get(i);
    const md = measuredData.get(i);
    let height = tableMeta ? tableMeta.naturalHeight : md?.height;

    const blockNode = !el && editor ? blockAt(editor, i, normRoot) : undefined;
    const estMetrics =
      blockNode && !tableMeta
        ? estimateBlockMetrics(blockNode, estCtx, calibrator)
        : undefined;

    if (height === undefined) {
      height = measuredHeights.get(key);
      if (height === undefined) {
        if (toroidalHost?.isBlockMeasured(i)) {
          height = toroidalHost.getNaturalHeight(i);
          measuredHeights.set(key, height);
        } else if (estMetrics) {
          ({ height } = estMetrics);
        } else if (editor) {
          height = 48;
        } else height = 0;
      }
    }

    const prevEl = i > 0 ? mountedByIndex.get(i - 1) : undefined;
    const prevRect = i > 0 ? mountedRects.get(i - 1) : undefined;
    const isOutOfFlow =
      isVirtualized ||
      el?.getAttribute('data-editor-page-col') === 'true' ||
      prevEl?.getAttribute('data-editor-page-col') === 'true';
    const curMargins =
      blockMargins.get(key) ?? toroidalHost?.getBlockMargins?.(i);
    const curMarginTop = curMargins?.marginTop ?? estMetrics?.marginTop ?? 0;
    const curMarginBottom =
      curMargins?.marginBottom ?? estMetrics?.marginBottom ?? 0;
    const collapsedMarginTop =
      i === 0
        ? !isOutOfFlow && rect
          ? Math.max(
              0,
              (rect.top - editableRect.top) / zoom - metrics.margins.top
            )
          : curMarginTop
        : !isOutOfFlow && el && rect && prevEl && prevRect
          ? resolveDirectBlockGap(
              ctx.breakMarginSigRef.current,
              key,
              el,
              prevEl,
              (rect.top - prevRect.bottom) / zoom,
              prev
            ).collapsedMarginTop
          : Math.max(prevResolvedMarginBottom, curMarginTop);
    prevResolvedMarginBottom = curMarginBottom;

    const citations = activeFlow?.blockFootnotes.get(key);
    const baseHints = el
      ? readBlockFlowHints(el)
      : estMetrics
        ? estMetrics.flowHints
        : blockNode
          ? readAstBlockFlowHints(blockNode)
          : {};
    const mergedHints = mergeHints(baseHints, activeFlow?.blockHints.get(key));
    const mountedSyntheticLh =
      !md?.probed &&
      !tableMeta &&
      !mergedHints.keepLinesTogether &&
      el &&
      height > 32 &&
      el.getAttribute('data-editor-void') !== 'true' &&
      el.getAttribute('data-void') !== 'true' &&
      el.getAttribute('contenteditable') !== 'false' &&
      el.tagName !== 'HR' &&
      el.tagName !== 'TABLE' &&
      (!hasAnyTable || el.querySelector('table') === null) &&
      Boolean(el.textContent?.trim().length)
        ? resolveMountedLineHeight(el)
        : undefined;
    const canMountedSplit =
      mountedSyntheticLh !== undefined && height > mountedSyntheticLh * 1.5;
    items[i] = {
      ...mergedHints,
      collapsedMarginTop,
      ...(md?.probed && !tableMeta
        ? {
            containerPadBottom: md.probed.containerPadBottom,
            containerPadTop: md.probed.containerPadTop,
            lines: md.probed.lines,
            splittable: true,
          }
        : canMountedSplit
          ? {
              splittable: true,
              syntheticLineHeight: mountedSyntheticLh,
            }
          : estMetrics?.splittable && !tableMeta
            ? {
                splittable: true,
                ...(estMetrics.syntheticLineHeight !== undefined
                  ? { syntheticLineHeight: estMetrics.syntheticLineHeight }
                  : {}),
              }
            : {}),
      ...(tableMeta
        ? { table: tableMeta, trailingPadding: tableMeta.trailingPadding }
        : {}),
      ...(citations?.length
        ? {
            footnotes: citations.map((c) =>
              Object.freeze({
                height: defHeights.get(c.definitionKey) ?? c.height ?? 24,
                id: c.id,
                ...(c.originOffset !== undefined
                  ? { originOffset: c.originOffset }
                  : {}),
              })
            ),
          }
        : {}),
      ...(hasSections
        ? { sectionIndex: resolveBlockSectionIndex(settings, i) }
        : {}),
      height,
      key,
    };
  }

  const {
    exclusions,
    retainedBreakPlans,
    state: nextState,
  } = solveWithLazyLineProbing({
    budget: ctx.budgetRef.current,
    indexByKey: nextIndexMap,
    items,
    maxRounds: isVirtualized ? 2 : 4,
    metrics,
    prevState: prev,
    probedLines: probedLinesRef.current,
    resolveBlockEl: (idx) => mountedByIndex.get(idx),
    scrollWindow: ctx.scrollWindowRef.current,
    settings,
    tableIndices: new Set<number>(tableMetaByIndex.keys()),
    zoom,
  });

  const nextTableBreaks = new Map<string, number>();
  const desiredTableMirrors = new Map<HTMLTableElement, DesiredTableMirrors>();
  extractSolvedTableBreaks(
    nextState.solverResult,
    tableMetaByIndex,
    (idx) => resolveTableDomForBlock(mountedByIndex.get(idx)),
    nextTableBreaks,
    desiredTableMirrors
  );

  ctx.sliceStateRef.current = nextState;
  syncPlacedInsertionAttrs(
    Boolean(ctx.renderFootnotesRef.current),
    blockByKey,
    nextState.placedInsertionPages
  );
  ctx.applyRootMetrics(totalPagesHeight(nextState.pages, metrics));
  fragmentPort.applyExclusions(
    exclusions,
    retainedBreakPlans,
    toroidalHost
      ? undefined
      : { onBeforeBlock: createBreakCarryAbsorber(nextState.breaksByKey, 0) }
  );

  if (toroidalHost) {
    ctx.gapSheet.syncBreaks(ctx.pagedId, new Map(), () => undefined, new Map());
    toroidalHost.setBreakHeightResolver?.((key) =>
      fragmentPort.getTotalBreakHeight(key)
    );
    if (editable.getAttribute('data-editor-paged-placer') !== 'true') {
      editable.setAttribute('data-editor-paged-placer', 'true');
    }
    if (nextState.solverResult) {
      toroidalHost.setPlacer(createSolverBlockPlacer(nextState.solverResult), {
        preserveAnchor,
      });
    }
  } else {
    editable.removeAttribute('data-editor-paged-placer');
    const { breakIndexByKey, breakMargins } = buildBreakMaps(
      nextState,
      isVirtualized ? mountedIndexSet : undefined
    );
    ctx.gapSheet.syncBreaks(
      ctx.pagedId,
      breakMargins,
      (k) => blockByKey.get(k),
      breakIndexByKey
    );
    ctx.syncBreakSignatures(
      nextState.breaksByKey,
      (k) => blockByKey.get(k),
      (idx) => (idx > 0 ? mountedByIndex.get(idx - 1) : undefined)
    );
  }

  const tableGapsChanged =
    tableMetaByIndex.size > 0
      ? ctx.rowGapManager.sync(nextTableBreaks)
      : (ctx.rowGapManager.clearAll(), false);
  const mirrorsChanged =
    tableMetaByIndex.size > 0
      ? ctx.headerMirrorManager.sync(desiredTableMirrors)
      : (ctx.headerMirrorManager.clearAll(), false);
  syncTableCellSplits(
    editable,
    nextState.solverResult,
    tableMetaByIndex,
    (idx) => mountedByIndex.get(idx),
    zoom
  );
  syncMultiColAndSectionAttrs(
    editable,
    nextState,
    (idx) => mountedByIndex.get(idx),
    hasSections,
    Boolean(toroidalHost),
    settings,
    ctx.pageGap
  );

  if (!toroidalHost) {
    ctx.scheduleOrRunResidualCorrection(
      nextState,
      (k) => blockByKey.get(k),
      tableGapsChanged || mirrorsChanged,
      { syncWindow: prev !== null && !(tableGapsChanged || mirrorsChanged) }
    );
  }
  ctx.syncObservedBlocks(elements, nextState);

  const { introspector, snapshot: rawSnap } = buildSnapshotFromSliceState(
    nextState,
    settings,
    metrics,
    activeFlow
  );
  const hasUnmeasured = Boolean(toroidalHost?.hasUnmeasuredBlocks());
  ctx.publish(
    editable,
    rawSnap.settled === !hasUnmeasured
      ? rawSnap
      : Object.freeze({ ...rawSnap, settled: !hasUnmeasured }),
    introspector
  );
  if (hasUnmeasured) ctx.scheduleSettlement();
}
