import type { ReactNode, RefObject } from 'react';

import type { Editor } from '../../../core';
import { blockAt, blockCount, nodeKey } from '../../../core';
import { setRuntimeStyle } from '../../../dom/dom-tree';
import { getToroidalPlacerHost } from '../../../dom/fragments';
import type {
  PageInsertionBudget,
  PageLayoutSnapshot,
  PageSettings,
  ResolvedPageMetrics,
} from '../../../pagination';
import { estimateBlockHeight } from '../../../pagination/estimate';
import {
  blockFlowFlags,
  buildInitialPageLayoutSnapshot,
  buildSnapshotFromSliceState,
  flowHintsFromFlags,
  solveLayoutToSliceState,
  solveMeasuredTableBreaks,
  totalPagesHeight,
} from '../../../pagination/layout-adapter';
import type { FlowLineBreakPlan } from '../../../pagination/solver';
import type { VirtualizedPaginationChildConfig } from '../../../react/pagination-bridge';
import {
  collectDirectBlocks,
  findOwnedTable,
  findPaginationScrollContainer,
  getDirectBlockKey,
  isVirtualSpacerElement,
  readBlockFlowHints,
  readBreakMarginSignature,
  readPaginationScrollMetrics,
  syncPagedViewportSpacers,
} from './dom-helpers';
import {
  measureFootnoteDefinitionHeights,
  syncPlacedInsertionAttrs,
} from './footnotes';
import {
  type FragmentPortRuntime,
  type ProbedBlockLines,
  probeBlockLineMetrics,
} from './fragment-port';
import { createSliceStateBlockPlacer, createSolverBlockPlacer } from './placer';
import type { InstanceGapSheet } from './stylesheets';
import { measureTableMeta } from './table-breaks';
import type { TableHeaderMirrorManager, TableRowGapManager } from './table-dom';
import type {
  BlockMargins,
  DesiredTableMirrors,
  FlowBlockItem,
  InternalLayoutIntrospector,
  MeasuredTableMeta,
  NormalizedFlowSnapshot,
  PageBreakEntry,
  PageSliceState,
  PaginationRenderFootnotesProps,
  PendingPagedScrollTo,
  RowBreakStore,
  ScrollWindowMetrics,
} from './types';

const MAX_LINE_PROBE_ROUNDS = 4;

export interface CachedProbedBlock {
  readonly naturalHeight: number;
  readonly probed: ProbedBlockLines;
}

export interface LayoutPassContext {
  readonly applyRootMetrics: (totalHeight: number) => void;
  readonly blockMarginsRef: RefObject<Map<string, BlockMargins>>;
  readonly breakMarginSigRef: RefObject<Map<string, string>>;
  readonly budgetRef: RefObject<PageInsertionBudget | undefined>;
  readonly commitScrollWindow: (next: ScrollWindowMetrics) => void;
  readonly editable: HTMLElement;
  readonly editor: Editor | null;
  readonly flowSnapshotRef: RefObject<NormalizedFlowSnapshot | null>;
  readonly fragmentPort: FragmentPortRuntime;
  readonly gapSheet: InstanceGapSheet;
  readonly getDocVersion: () => number;
  readonly hasChromeChildrenRef: RefObject<boolean>;
  readonly hasTableRef: RefObject<boolean>;
  readonly headerMirrorManager: TableHeaderMirrorManager;
  readonly indexByKeyRef: RefObject<Map<string, number>>;
  readonly measuredHeightsRef: RefObject<Map<string, number>>;
  readonly metrics: ResolvedPageMetrics;
  readonly pagedId: string;
  readonly pageGap: number;
  readonly pendingScrollToRef: RefObject<PendingPagedScrollTo | null>;
  readonly probedLinesRef: RefObject<Map<string, CachedProbedBlock>>;
  readonly publish: (
    host: HTMLElement,
    next: PageLayoutSnapshot | null,
    nextIntrospector?: InternalLayoutIntrospector | null
  ) => void;
  readonly renderFootnotesRef: RefObject<
    ((props: PaginationRenderFootnotesProps) => ReactNode) | undefined
  >;
  readonly rowBreakStore: RowBreakStore;
  readonly rowGapManager: TableRowGapManager;
  readonly scheduleOrRunResidualCorrection: (
    state: PageSliceState,
    resolveEl: (key: string, index: number) => HTMLElement | undefined,
    deferForTableBreaks: boolean
  ) => void;
  readonly scheduleSettlement: () => void;
  readonly scroller: HTMLElement | null;
  readonly settings: PageSettings;
  readonly sliceStateRef: RefObject<PageSliceState | null>;
  readonly syncBreakSignatures: (
    breaksByKey: ReadonlyMap<string, PageBreakEntry>,
    resolveEl: (key: string, index: number) => HTMLElement | undefined,
    resolvePrevEl: (index: number) => HTMLElement | undefined
  ) => void;
  readonly syncObservedBlocks: (
    elements: readonly HTMLElement[],
    state: PageSliceState | null
  ) => void;
  readonly syncPagedPlanSnapshot: (forceBump?: boolean) => void;
  readonly virtualConvergenceRef: RefObject<number>;
  readonly win: Window | null;
}

function resolveDirectBlockGap(
  breakMarginSig: ReadonlyMap<string, string>,
  key: string,
  el: HTMLElement | null | undefined,
  prevEl: HTMLElement | null | undefined,
  rawGap: number,
  prev: PageSliceState | null
): Readonly<{ collapsedMarginTop: number; marginChanged: boolean }> {
  const existingBreak =
    el?.hasAttribute('data-editor-page-gap') &&
    Boolean(el.style.getPropertyValue('--editor-page-gap'))
      ? prev?.breaksByKey.get(key)
      : undefined;
  const collapsedMarginTop = existingBreak
    ? rawGap - existingBreak.extraPush
    : rawGap;
  const prevSig = breakMarginSig.get(key);
  const marginChanged = Boolean(
    existingBreak &&
    el &&
    prevEl &&
    (prevSig === undefined
      ? Boolean(el.style.marginTop || prevEl.style.marginBottom)
      : readBreakMarginSignature(el, prevEl) !== prevSig)
  );
  return { collapsedMarginTop, marginChanged };
}

function isBlockEligibleForLineSplit(
  el: HTMLElement | undefined,
  item: FlowBlockItem
): boolean {
  if (!el || item.height <= 32) return false;
  if (
    el.getAttribute('data-editor-void') === 'true' ||
    el.getAttribute('data-void') === 'true' ||
    el.getAttribute('contenteditable') === 'false' ||
    el.tagName === 'HR' ||
    el.tagName === 'TABLE' ||
    el.querySelector('table') !== null
  ) {
    return false;
  }
  return Boolean(el.textContent?.trim().length);
}

function findCheckpointBefore(state: PageSliceState | null, blockIdx: number) {
  const cps = state?.solverResult?.checkpoints;
  if (!cps) return undefined;
  for (let c = cps.length - 1; c >= 0; c -= 1) {
    if (cps[c].blockIndex < blockIdx) return cps[c];
  }
  return undefined;
}

function solveWithLazyLineProbing(params: {
  readonly budget: PageInsertionBudget | undefined;
  readonly dirtyEndBlockIndex?: number;
  readonly dirtySet?: ReadonlySet<number>;
  readonly items: FlowBlockItem[];
  readonly maxRounds: number;
  readonly metrics: ResolvedPageMetrics;
  readonly prevState: PageSliceState | null;
  readonly probedLines: Map<string, CachedProbedBlock>;
  readonly resolveBlockEl: (index: number) => HTMLElement | undefined;
  readonly settings: PageSettings;
  readonly tableIndices: ReadonlySet<number>;
  readonly zoom: number;
}): Readonly<{
  exclusions: Map<
    string,
    Readonly<{
      blockEl: HTMLElement;
      breaks: readonly FlowLineBreakPlan[];
      probed: ProbedBlockLines;
    }>
  >;
  state: PageSliceState;
}> {
  const {
    budget,
    dirtyEndBlockIndex,
    dirtySet,
    items,
    maxRounds,
    metrics,
    prevState,
    probedLines,
    resolveBlockEl,
    settings,
    tableIndices,
    zoom,
  } = params;

  for (let i = 0; i < items.length; i += 1) {
    const item = items[i];
    if (tableIndices.has(i)) continue;
    const cached = probedLines.get(item.key);
    if (
      cached &&
      !dirtySet?.has(i) &&
      Math.abs(cached.naturalHeight - item.height) <= 1
    ) {
      item.lines = cached.probed.lines;
      item.splittable = true;
      item.containerPadTop = cached.probed.containerPadTop;
      item.containerPadBottom = cached.probed.containerPadBottom;
    }
  }

  let resumeCp = undefined;
  let resumePrev = undefined;
  if (
    dirtySet &&
    dirtySet.size > 0 &&
    dirtyEndBlockIndex !== undefined &&
    prevState?.solverResult &&
    prevState.keys.length === items.length
  ) {
    let minDirty = Number.POSITIVE_INFINITY;
    for (const d of dirtySet) if (d < minDirty) minDirty = d;
    resumeCp = findCheckpointBefore(prevState, minDirty);
    if (resumeCp) resumePrev = prevState.solverResult;
  }

  let state = solveLayoutToSliceState(items, metrics, {
    ...(budget ? { budget } : {}),
    ...(dirtyEndBlockIndex !== undefined ? { dirtyEndBlockIndex } : {}),
    ...(resumeCp
      ? { fromCheckpoint: resumeCp, previousResult: resumePrev }
      : {}),
    settings,
  });

  const attempted = new Set<number>();
  for (let round = 0; round < maxRounds; round += 1) {
    const toProbe: number[] = [];
    const placements = state.solverResult?.placements ?? [];
    for (let i = 0; i < items.length; i += 1) {
      const item = items[i];
      if (item.lines || attempted.has(i) || tableIndices.has(i)) continue;
      if (!isBlockEligibleForLineSplit(resolveBlockEl(i), item)) continue;
      const pl = placements[i];
      if (
        state.breaksByKey.has(item.key) ||
        item.height > metrics.contentHeight + 0.5 ||
        (i > 0 &&
          Boolean(items[i - 1]?.keepWithNext) &&
          state.breaksByKey.has(items[i - 1].key)) ||
        (pl !== undefined && pl.endPageIndex > pl.pageIndex)
      ) {
        toProbe.push(i);
      }
    }
    if (toProbe.length === 0) break;

    let firstProbed = Number.POSITIVE_INFINITY;
    let lastProbed = -1;
    for (const idx of toProbe) {
      attempted.add(idx);
      const el = resolveBlockEl(idx);
      const probed = el ? probeBlockLineMetrics(el, zoom) : null;
      if (!probed || probed.lines.length < 2) continue;
      const item = items[idx];
      item.height = probed.naturalHeight;
      item.lines = probed.lines;
      item.splittable = true;
      item.containerPadTop = probed.containerPadTop;
      item.containerPadBottom = probed.containerPadBottom;
      probedLines.set(item.key, {
        naturalHeight: probed.naturalHeight,
        probed,
      });
      if (idx < firstProbed) firstProbed = idx;
      if (idx > lastProbed) lastProbed = idx;
    }
    if (lastProbed < 0) break;

    const roundCp = findCheckpointBefore(state, firstProbed);
    state = solveLayoutToSliceState(items, metrics, {
      ...(budget ? { budget } : {}),
      dirtyEndBlockIndex: Math.max(dirtyEndBlockIndex ?? -1, lastProbed),
      ...(roundCp && state.solverResult
        ? { fromCheckpoint: roundCp, previousResult: state.solverResult }
        : {}),
      settings,
    });
  }

  const exclusions = new Map<
    string,
    Readonly<{
      blockEl: HTMLElement;
      breaks: readonly FlowLineBreakPlan[];
      probed: ProbedBlockLines;
    }>
  >();
  for (const pl of state.solverResult?.placements ?? []) {
    if (pl.lineBreaks.length === 0) continue;
    const el = resolveBlockEl(pl.blockIndex);
    const cached = probedLines.get(pl.key);
    if (el && cached) {
      exclusions.set(pl.key, {
        blockEl: el,
        breaks: pl.lineBreaks,
        probed: cached.probed,
      });
    }
  }
  return { exclusions, state };
}

function buildBreakMaps(
  state: PageSliceState,
  mountedIndexSet?: ReadonlySet<number>
): Readonly<{
  breakIndexByKey: Map<string, number>;
  breakMargins: Map<string, number>;
}> {
  const breakMargins = new Map<string, number>();
  const breakIndexByKey = new Map<string, number>();
  for (const [key, entry] of state.breaksByKey) {
    if (
      !mountedIndexSet ||
      (mountedIndexSet.has(entry.index) &&
        (entry.index === 0 || mountedIndexSet.has(entry.index - 1)))
    ) {
      breakMargins.set(key, entry.appliedMarginTop);
      breakIndexByKey.set(key, entry.index);
    }
  }
  return { breakIndexByKey, breakMargins };
}

function mergeFlowBlockHints(
  hints: ReturnType<typeof readBlockFlowHints>,
  flowHint: ReturnType<NormalizedFlowSnapshot['blockHints']['get']>
) {
  return {
    ...hints,
    ...(flowHint?.columnBreakBefore ? { columnBreakBefore: true } : {}),
    ...(flowHint?.columnSpan ? { columnSpan: flowHint.columnSpan } : {}),
    ...(flowHint?.keepLinesTogether ? { keepLinesTogether: true } : {}),
    ...(flowHint?.keepWithNext ? { keepWithNext: true } : {}),
    ...(flowHint?.pageBreakAfter ? { pageBreakAfter: true } : {}),
    ...(flowHint?.pageBreakBefore ? { pageBreakBefore: true } : {}),
  };
}

function publishEmptyLayoutState(
  ctx: LayoutPassContext,
  activeFlow: NormalizedFlowSnapshot | null,
  syncSpacers: boolean
): void {
  const {
    applyRootMetrics,
    blockMarginsRef,
    editable,
    fragmentPort,
    gapSheet,
    hasTableRef,
    headerMirrorManager,
    metrics,
    pagedId,
    pageGap,
    probedLinesRef,
    publish,
    rowBreakStore,
    rowGapManager,
    settings,
    sliceStateRef,
  } = ctx;

  sliceStateRef.current = null;
  hasTableRef.current = false;
  probedLinesRef.current.clear();
  fragmentPort.clearAll();
  rowBreakStore.clearAll();
  rowGapManager.clearAll();
  headerMirrorManager.clearAll();
  gapSheet.syncBreaks(pagedId, new Map(), () => undefined, new Map());
  const emptySnap = buildInitialPageLayoutSnapshot(1, settings, pageGap);
  const emptyState: PageSliceState = {
    blockEndPages: [],
    blockPages: [],
    blockTops: [],
    breaksByKey: new Map(),
    collapsedMargins: [],
    flowFlags: [],
    heights: [],
    keys: [],
    pages: emptySnap.pages.slice(),
    placedInsertionPages: new Map(),
    trailingPaddings: [],
  };
  if (syncSpacers) {
    syncPagedViewportSpacers(
      editable,
      { ...emptyState, pages: [] },
      metrics,
      blockMarginsRef.current,
      new Map(),
      new Set(),
      0
    );
  }
  applyRootMetrics(metrics.pageHeight);
  const { introspector, snapshot } = buildSnapshotFromSliceState(
    emptyState,
    settings,
    metrics,
    activeFlow
  );
  publish(editable, snapshot, introspector);
}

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
  if (
    hasChromeChildren ||
    dirtyIndices.length !== 1 ||
    editable.children.length !== prev.keys.length
  ) {
    return false;
  }
  const idx = dirtyIndices[0];
  if (idx === undefined || idx < 0 || idx >= editable.children.length) {
    return false;
  }
  const el = editable.children[idx];
  const key = prev.keys[idx] ?? '';
  if (
    !(el instanceof HTMLElement) ||
    el.hasAttribute('data-editor-root-chrome-ignore') ||
    isVirtualSpacerElement(el) ||
    getDirectBlockKey(el, idx) !== key ||
    blockFlowFlags(readBlockFlowHints(el)) !== (prev.flowFlags[idx] ?? 0) ||
    findOwnedTable(el) ||
    el.querySelector('table') !== null ||
    fragmentPort.getTotalBreakHeight(key) > 0
  ) {
    return false;
  }
  if (
    el.hasAttribute('data-editor-page-gap') &&
    !el.style.getPropertyValue('--editor-page-gap')
  ) {
    const breakEntry = prev.breaksByKey.get(key);
    if (breakEntry) {
      setRuntimeStyle(el, 'pagination', {
        '--editor-page-gap': `${breakEntry.appliedMarginTop}px`,
      });
    }
  }
  const rect = el.getBoundingClientRect();
  if (Math.abs(rect.height / zoom - (prev.heights[idx] ?? 0)) > 0.5) {
    return false;
  }

  if (idx === 0) {
    const firstOffset = Math.max(
      0,
      (rect.top - editableRect.top) / zoom - metrics.margins.top
    );
    if (Math.abs(firstOffset - (prev.collapsedMargins[0] ?? 0)) > 0.5) {
      return false;
    }
  } else {
    const prevEl = editable.children[idx - 1];
    if (prevEl instanceof HTMLElement) {
      const { collapsedMarginTop, marginChanged } = resolveDirectBlockGap(
        breakMarginSig,
        key,
        el,
        prevEl,
        (rect.top - prevEl.getBoundingClientRect().bottom) / zoom,
        prev
      );
      if (
        marginChanged ||
        Math.abs(collapsedMarginTop - (prev.collapsedMargins[idx] ?? 0)) > 0.5
      ) {
        return false;
      }
    }
  }
  if (idx + 1 < editable.children.length) {
    const nextEl = editable.children[idx + 1];
    if (nextEl instanceof HTMLElement) {
      const { collapsedMarginTop, marginChanged } = resolveDirectBlockGap(
        breakMarginSig,
        prev.keys[idx + 1] ?? '',
        nextEl,
        el,
        (nextEl.getBoundingClientRect().top - rect.bottom) / zoom,
        prev
      );
      if (
        marginChanged ||
        Math.abs(collapsedMarginTop - (prev.collapsedMargins[idx + 1] ?? 0)) >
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
  dirtyIndices: readonly number[]
): boolean {
  const {
    applyRootMetrics,
    breakMarginSigRef,
    budgetRef,
    editable,
    flowSnapshotRef,
    fragmentPort,
    gapSheet,
    hasChromeChildrenRef,
    hasTableRef,
    metrics,
    pagedId,
    probedLinesRef,
    publish,
    scheduleOrRunResidualCorrection,
    settings,
    sliceStateRef,
    syncBreakSignatures,
    syncPagedPlanSnapshot,
  } = ctx;

  if (
    hasTableRef.current ||
    hasChromeChildrenRef.current ||
    dirtyIndices.length === 0 ||
    editable.children.length !== prev.keys.length
  ) {
    return false;
  }

  const measuredRects = new Map<number, DOMRect>();
  const dirtySet = new Set<number>();
  const freshProbed = new Map<number, ProbedBlockLines>();
  let maxDirty = -1;

  for (const idx of dirtyIndices) {
    if (idx < 0 || idx >= editable.children.length) return false;
    const el = editable.children[idx];
    const key = prev.keys[idx] ?? '';
    if (
      !(el instanceof HTMLElement) ||
      el.hasAttribute('data-editor-root-chrome-ignore') ||
      isVirtualSpacerElement(el) ||
      getDirectBlockKey(el, idx) !== key ||
      findOwnedTable(el)
    ) {
      return false;
    }
    dirtySet.add(idx);
    if (idx > maxDirty) maxDirty = idx;

    if (
      fragmentPort.getTotalBreakHeight(key) > 0 ||
      probedLinesRef.current.has(key)
    ) {
      probedLinesRef.current.delete(key);
      const probed = probeBlockLineMetrics(el, zoom);
      if (probed) {
        freshProbed.set(idx, probed);
        probedLinesRef.current.set(key, {
          naturalHeight: probed.naturalHeight,
          probed,
        });
      }
    }

    measuredRects.set(idx, el.getBoundingClientRect());
    for (const neighbor of [idx - 1, idx + 1]) {
      if (
        neighbor >= 0 &&
        neighbor < editable.children.length &&
        !measuredRects.has(neighbor)
      ) {
        const nel = editable.children[neighbor];
        if (nel instanceof HTMLElement) {
          measuredRects.set(neighbor, nel.getBoundingClientRect());
        }
      }
    }
  }

  const count = prev.keys.length;
  const sparseItems = new Array<FlowBlockItem>(count);
  for (let i = 0; i < count; i += 1) {
    const key = prev.keys[i] ?? '';
    const isDirty = dirtySet.has(i);
    const probedHere = freshProbed.get(i);
    const height = probedHere
      ? probedHere.naturalHeight
      : isDirty
        ? Math.max(
            0,
            (measuredRects.get(i)?.height ?? 0) / zoom -
              fragmentPort.getTotalBreakHeight(key)
          )
        : (prev.heights[i] ?? 0);
    let collapsedMarginTop = prev.collapsedMargins[i] ?? 0;

    if (i === 0 && isDirty) {
      const rect = measuredRects.get(0);
      if (rect) {
        collapsedMarginTop = Math.max(
          0,
          (rect.top - editableRect.top) / zoom - metrics.margins.top
        );
      }
    } else if (i > 0 && (isDirty || dirtySet.has(i - 1))) {
      const rect = measuredRects.get(i);
      const prevRect = measuredRects.get(i - 1);
      if (rect && prevRect) {
        const el = editable.children[i];
        const prevEl = editable.children[i - 1];
        ({ collapsedMarginTop } = resolveDirectBlockGap(
          breakMarginSigRef.current,
          key,
          el instanceof HTMLElement ? el : null,
          prevEl instanceof HTMLElement ? prevEl : null,
          (rect.top - prevRect.bottom) / zoom,
          prev
        ));
      }
    }

    const dirtyEl = isDirty ? editable.children[i] : undefined;
    const hints =
      dirtyEl instanceof HTMLElement
        ? readBlockFlowHints(dirtyEl)
        : flowHintsFromFlags(prev.flowFlags[i] ?? 0);

    sparseItems[i] = {
      ...hints,
      collapsedMarginTop,
      ...(probedHere
        ? {
            containerPadBottom: probedHere.containerPadBottom,
            containerPadTop: probedHere.containerPadTop,
            lines: probedHere.lines,
            splittable: true,
          }
        : {}),
      height,
      key,
    };
  }

  const resolveByIndex = (_k: string, index: number) => {
    const ch = editable.children[index];
    return ch instanceof HTMLElement ? ch : undefined;
  };
  const { exclusions, state: nextState } = solveWithLazyLineProbing({
    budget: budgetRef.current,
    dirtyEndBlockIndex: maxDirty,
    dirtySet,
    items: sparseItems,
    maxRounds: 2,
    metrics,
    prevState: prev,
    probedLines: probedLinesRef.current,
    resolveBlockEl: (index) => resolveByIndex('', index),
    settings,
    tableIndices: new Set<number>(),
    zoom,
  });

  sliceStateRef.current = nextState;
  syncPagedPlanSnapshot();

  const { breakIndexByKey, breakMargins } = buildBreakMaps(nextState);
  applyRootMetrics(totalPagesHeight(nextState.pages, metrics));
  fragmentPort.applyExclusions(exclusions);
  gapSheet.syncBreaks(pagedId, breakMargins, resolveByIndex, breakIndexByKey);
  syncBreakSignatures(nextState.breaksByKey, resolveByIndex, (index) => {
    const prevCh = index > 0 ? editable.children[index - 1] : null;
    return prevCh instanceof HTMLElement ? prevCh : undefined;
  });
  scheduleOrRunResidualCorrection(nextState, resolveByIndex, false);

  const { introspector, snapshot } = buildSnapshotFromSliceState(
    nextState,
    settings,
    metrics,
    flowSnapshotRef.current
  );
  publish(editable, snapshot, introspector);
  return true;
}

export function runFullMountedLayoutPass(
  ctx: LayoutPassContext,
  editableRect: DOMRect,
  zoom: number,
  prev: PageSliceState | null,
  activeFlow: NormalizedFlowSnapshot | null
): void {
  const {
    applyRootMetrics,
    breakMarginSigRef,
    budgetRef,
    editable,
    fragmentPort,
    gapSheet,
    hasChromeChildrenRef,
    hasTableRef,
    headerMirrorManager,
    indexByKeyRef,
    metrics,
    pagedId,
    probedLinesRef,
    publish,
    renderFootnotesRef,
    rowBreakStore,
    rowGapManager,
    scheduleOrRunResidualCorrection,
    settings,
    sliceStateRef,
    syncBreakSignatures,
    syncObservedBlocks,
  } = ctx;

  const { blockByKey, elements, keys } = collectDirectBlocks(editable);
  hasChromeChildrenRef.current = elements.length !== editable.children.length;

  const nextIndexMap = indexByKeyRef.current;
  nextIndexMap.clear();
  for (let i = 0; i < keys.length; i += 1) nextIndexMap.set(keys[i], i);

  if (elements.length === 0) {
    publishEmptyLayoutState(ctx, activeFlow, false);
    return;
  }

  for (const cachedKey of Array.from(probedLinesRef.current.keys())) {
    if (!nextIndexMap.has(cachedKey)) probedLinesRef.current.delete(cachedKey);
  }

  const activeReprobed = new Map<number, ProbedBlockLines>();
  if (fragmentPort.hasActiveExclusions()) {
    for (let i = 0; i < elements.length; i += 1) {
      const key = keys[i] ?? '';
      if (fragmentPort.getTotalBreakHeight(key) <= 0) continue;
      const probed = elements[i]
        ? probeBlockLineMetrics(elements[i], zoom)
        : null;
      if (probed) {
        activeReprobed.set(i, probed);
        probedLinesRef.current.set(key, {
          naturalHeight: probed.naturalHeight,
          probed,
        });
      } else {
        probedLinesRef.current.delete(key);
      }
    }
  }

  const rects = elements.map((el) => el.getBoundingClientRect());
  const defHeights = new Map<string, number>();
  if (activeFlow && activeFlow.footnoteDefinitionKeys.size > 0) {
    measureFootnoteDefinitionHeights(
      editable,
      activeFlow.footnoteDefinitionKeys,
      blockByKey,
      zoom,
      defHeights
    );
  }

  const tableMetaByIndex = new Map<number, MeasuredTableMeta>();
  if (editable.querySelector('table')) {
    const seenTables = new Set<HTMLElement>();
    for (const tableEl of editable.querySelectorAll('table')) {
      let blockEl: Element | null = tableEl;
      while (blockEl && blockEl.parentElement !== editable) {
        blockEl = blockEl.parentElement;
      }
      if (
        !(blockEl instanceof HTMLElement) ||
        blockEl.hasAttribute('data-editor-root-chrome-ignore') ||
        isVirtualSpacerElement(blockEl) ||
        seenTables.has(blockEl)
      ) {
        continue;
      }
      seenTables.add(blockEl);
      const directKey =
        blockEl.getAttribute('data-editor-node-key') ??
        blockEl.getAttribute('data-widget-key');
      const mapped =
        directKey !== null ? nextIndexMap.get(directKey) : undefined;
      const idx =
        mapped !== undefined && elements[mapped] === blockEl
          ? mapped
          : elements.indexOf(blockEl);
      if (idx >= 0 && rects[idx]) {
        const meta = measureTableMeta(blockEl, rects[idx], zoom);
        if (meta) tableMetaByIndex.set(idx, meta);
      }
    }
  }
  hasTableRef.current = tableMetaByIndex.size > 0;

  const items = new Array<FlowBlockItem>(elements.length);
  for (let i = 0; i < elements.length; i += 1) {
    const key = keys[i] ?? '';
    const blockEl = elements[i];
    const rect = rects[i];
    const reprobed = activeReprobed.get(i);
    const height = reprobed
      ? reprobed.naturalHeight
      : Math.max(
          0,
          (rect?.height ?? 0) / zoom - fragmentPort.getTotalBreakHeight(key)
        );
    const collapsedMarginTop =
      i === 0
        ? rect
          ? Math.max(
              0,
              (rect.top - editableRect.top) / zoom - metrics.margins.top
            )
          : 0
        : resolveDirectBlockGap(
            breakMarginSigRef.current,
            key,
            blockEl,
            elements[i - 1],
            rect && rects[i - 1] ? (rect.top - rects[i - 1].bottom) / zoom : 0,
            prev
          ).collapsedMarginTop;

    const blockCitations = activeFlow?.blockFootnotes.get(key);
    items[i] = {
      ...mergeFlowBlockHints(
        blockEl ? readBlockFlowHints(blockEl) : {},
        activeFlow?.blockHints.get(key)
      ),
      collapsedMarginTop,
      ...(reprobed
        ? {
            containerPadBottom: reprobed.containerPadBottom,
            containerPadTop: reprobed.containerPadTop,
            lines: reprobed.lines,
            splittable: true,
          }
        : {}),
      ...(blockCitations && blockCitations.length > 0
        ? {
            footnotes: blockCitations.map((c) =>
              Object.freeze({
                height: defHeights.get(c.definitionKey) ?? c.height ?? 24,
                id: c.id,
              })
            ),
          }
        : {}),
      height,
      key,
    };
  }

  const nextTableBreaks = new Map<string, number>();
  const desiredTableMirrors = new Map<HTMLTableElement, DesiredTableMirrors>();
  solveMeasuredTableBreaks(
    items,
    tableMetaByIndex,
    metrics,
    nextTableBreaks,
    budgetRef.current,
    desiredTableMirrors,
    settings
  );

  const { exclusions, state: nextState } = solveWithLazyLineProbing({
    budget: budgetRef.current,
    items,
    maxRounds: MAX_LINE_PROBE_ROUNDS,
    metrics,
    prevState: prev,
    probedLines: probedLinesRef.current,
    resolveBlockEl: (index) => elements[index],
    settings,
    tableIndices: new Set<number>(tableMetaByIndex.keys()),
    zoom,
  });

  sliceStateRef.current = nextState;
  syncPlacedInsertionAttrs(
    Boolean(renderFootnotesRef.current),
    blockByKey,
    nextState.placedInsertionPages
  );

  const { breakIndexByKey, breakMargins } = buildBreakMaps(nextState);
  applyRootMetrics(totalPagesHeight(nextState.pages, metrics));
  fragmentPort.applyExclusions(exclusions);
  gapSheet.syncBreaks(
    pagedId,
    breakMargins,
    (key) => blockByKey.get(key),
    breakIndexByKey
  );
  syncBreakSignatures(
    nextState.breaksByKey,
    (key) => blockByKey.get(key),
    (index) => (index > 0 ? elements[index - 1] : undefined)
  );

  const tableChanged =
    rowBreakStore.setAll(nextTableBreaks) ||
    rowGapManager.sync(nextTableBreaks) ||
    headerMirrorManager.sync(desiredTableMirrors);

  scheduleOrRunResidualCorrection(
    nextState,
    (key) => blockByKey.get(key),
    tableChanged
  );
  syncObservedBlocks(elements, nextState);

  const { introspector, snapshot } = buildSnapshotFromSliceState(
    nextState,
    settings,
    metrics,
    activeFlow
  );
  publish(editable, snapshot, introspector);
}

function advancePendingPagedScrollTo(
  ctx: LayoutPassContext,
  activeVirtualizedChild: VirtualizedPaginationChildConfig,
  nextState: PageSliceState,
  mountedByIndex: ReadonlyMap<number, HTMLElement>,
  editableRect: DOMRect,
  zoom: number,
  heightChangedSignificantly: boolean
): void {
  const {
    commitScrollWindow,
    editable,
    measuredHeightsRef,
    metrics,
    pendingScrollToRef,
    scroller,
    syncPagedPlanSnapshot,
    virtualConvergenceRef,
  } = ctx;
  const pending = pendingScrollToRef.current;
  if (!pending) {
    if (heightChangedSignificantly && virtualConvergenceRef.current < 4) {
      virtualConvergenceRef.current += 1;
      syncPagedPlanSnapshot(true);
    } else {
      virtualConvergenceRef.current = 0;
    }
    return;
  }

  const targetEl = mountedByIndex.get(pending.index);
  const activeScroller = scroller ?? findPaginationScrollContainer(editable);
  if (targetEl && activeScroller) {
    const sr = activeScroller.getBoundingClientRect();
    const tr = targetEl.getBoundingClientRect();
    const visTop = sr.top + activeScroller.clientTop + pending.scrollMarginTop;
    const visBot =
      sr.top + activeScroller.clientTop + activeScroller.clientHeight;
    let delta = 0;
    if (pending.align === 'center') {
      const tc = tr.top + tr.height / 2;
      const vc = visTop + Math.max(0, visBot - visTop) / 2;
      if (tr.top < visTop || tr.bottom > visBot || Math.abs(tc - vc) > 24) {
        delta = tc - vc;
      }
    } else if (
      pending.align === 'start' ||
      (pending.align === 'auto' && tr.top < visTop)
    ) {
      delta = tr.top - visTop - 12;
    } else if (
      pending.align === 'end' ||
      (pending.align === 'auto' && tr.bottom > visBot)
    ) {
      delta = tr.bottom - visBot + 12;
    }
    if (Math.abs(delta) > 2 && pending.attemptsRemaining > 0) {
      pending.attemptsRemaining -= 1;
      activeScroller.scrollTop = Math.max(0, activeScroller.scrollTop + delta);
      commitScrollWindow(readPaginationScrollMetrics(editable, activeScroller));
      syncPagedPlanSnapshot(true);
    } else if (
      measuredHeightsRef.current.has(pending.key) ||
      pending.attemptsRemaining <= 0
    ) {
      pendingScrollToRef.current = null;
      syncPagedPlanSnapshot();
    }
  } else if (pending.attemptsRemaining > 0) {
    pending.attemptsRemaining -= 1;
    const targetTop =
      nextState.blockTops[pending.index] ??
      metrics.margins.top +
        pending.index * activeVirtualizedChild.estimatedBlockSize;
    const targetHeight =
      nextState.heights[pending.index] ??
      activeVirtualizedChild.estimatedBlockSize;
    if (activeScroller) {
      const sr = activeScroller.getBoundingClientRect();
      const desired = Math.max(
        0,
        Math.round(
          activeScroller.scrollTop +
            (editableRect.top - sr.top) +
            targetTop * zoom -
            Math.max(
              pending.scrollMarginTop + 16,
              ((activeScroller.clientHeight || 520) - targetHeight * zoom) / 2
            )
        )
      );
      if (Math.abs(activeScroller.scrollTop - desired) > 2) {
        activeScroller.scrollTop = desired;
      }
      commitScrollWindow(readPaginationScrollMetrics(editable, activeScroller));
    }
    syncPagedPlanSnapshot(true);
  } else {
    pendingScrollToRef.current = null;
    syncPagedPlanSnapshot();
  }
}

export function runVirtualizedLayoutPass(
  ctx: LayoutPassContext,
  activeVirtualizedChild: VirtualizedPaginationChildConfig,
  editor: Editor,
  editableRect: DOMRect,
  zoom: number,
  prev: PageSliceState | null,
  activeFlow: NormalizedFlowSnapshot | null
): void {
  const {
    applyRootMetrics,
    blockMarginsRef,
    breakMarginSigRef,
    budgetRef,
    editable,
    fragmentPort,
    gapSheet,
    hasChromeChildrenRef,
    headerMirrorManager,
    indexByKeyRef,
    measuredHeightsRef,
    metrics,
    pagedId,
    probedLinesRef,
    publish,
    rowBreakStore,
    rowGapManager,
    settings,
    sliceStateRef,
    syncBreakSignatures,
    syncObservedBlocks,
    syncPagedPlanSnapshot,
    win,
  } = ctx;

  const activeRoot = editable.getAttribute('data-editor-root') || 'main';
  const normRoot = activeRoot === 'main' ? undefined : activeRoot;
  const totalCount = blockCount(editor, normRoot);

  if (totalCount === 0) {
    getToroidalPlacerHost(editable)?.setPlacer(null);
    editable.removeAttribute('data-editor-paged-placer');
    publishEmptyLayoutState(ctx, activeFlow, true);
    return;
  }

  const allKeys = new Array<string>(totalCount);
  const nextIndexMap = indexByKeyRef.current;
  nextIndexMap.clear();
  for (let i = 0; i < totalCount; i += 1) {
    const rawKey = nodeKey(editor, [i], normRoot);
    const keyStr =
      rawKey !== null && rawKey !== undefined ? String(rawKey) : String(i);
    allKeys[i] = keyStr;
    nextIndexMap.set(keyStr, i);
  }

  const { elements } = collectDirectBlocks(editable);
  hasChromeChildrenRef.current = elements.length !== editable.children.length;

  const mountedByIndex = new Map<number, HTMLElement>();
  const mountedIndexSet = new Set<number>();
  const blockByKey = new Map<string, HTMLElement>();
  const mountedRects = new Map<number, DOMRect>();
  const measuredHeights = measuredHeightsRef.current;
  const blockMargins = blockMarginsRef.current;
  let heightChangedSignificantly = false;

  for (const el of elements) {
    const keyAttr =
      el.getAttribute('data-editor-node-key') ??
      el.getAttribute('data-widget-key');
    const blockIdx = (el as { readonly __edBlockIdx?: number }).__edBlockIdx;
    let modelIdx = keyAttr !== null ? (nextIndexMap.get(keyAttr) ?? -1) : -1;
    if (modelIdx < 0 || modelIdx >= totalCount) {
      modelIdx =
        typeof blockIdx === 'number' &&
        Number.isInteger(blockIdx) &&
        blockIdx >= 0 &&
        blockIdx < totalCount
          ? blockIdx
          : Number.parseInt(el.getAttribute('data-index') ?? '-1', 10);
    }
    if (!Number.isInteger(modelIdx) || modelIdx < 0 || modelIdx >= totalCount) {
      continue;
    }
    const key = allKeys[modelIdx];
    if (!key) continue;

    mountedByIndex.set(modelIdx, el);
    mountedIndexSet.add(modelIdx);
    blockByKey.set(key, el);

    const rect = el.getBoundingClientRect();
    mountedRects.set(modelIdx, rect);
    const h = Math.max(
      0,
      rect.height / zoom - fragmentPort.getTotalBreakHeight(key)
    );
    if (h > 0) {
      if (
        Math.abs(
          h -
            (measuredHeights.get(key) ??
              activeVirtualizedChild.estimatedBlockSize)
        ) > 1
      ) {
        heightChangedSignificantly = true;
      }
      measuredHeights.set(key, h);
    }
    if (win?.getComputedStyle) {
      const cs = win.getComputedStyle(el);
      blockMargins.set(key, {
        marginBottom: Number.parseFloat(cs.marginBottom) || 0,
        marginTop: el.hasAttribute('data-editor-page-gap')
          ? (blockMargins.get(key)?.marginTop ?? 0)
          : Number.parseFloat(cs.marginTop) || 0,
      });
    }
  }

  const items = new Array<FlowBlockItem>(totalCount);
  const toroidalHost = getToroidalPlacerHost(editable);
  const tableMetaByIndex = new Map<number, MeasuredTableMeta>();
  const estCtx = { contentWidthPx: metrics.contentWidth };

  for (let i = 0; i < totalCount; i += 1) {
    const key = allKeys[i] ?? String(i);
    const el = mountedByIndex.get(i);
    const rect = mountedRects.get(i);
    let height = measuredHeights.get(key);
    if (el && rect) {
      const tableMeta = measureTableMeta(el, rect, zoom);
      if (tableMeta) {
        tableMetaByIndex.set(i, tableMeta);
        height = tableMeta.naturalHeight;
        measuredHeights.set(key, height);
      }
    }
    if (height === undefined) {
      if (toroidalHost?.isBlockMeasured(i)) {
        height = toroidalHost.getNaturalHeight(i);
        measuredHeights.set(key, height);
      } else {
        const blockNode = blockAt(editor, i, normRoot);
        height = blockNode
          ? estimateBlockHeight(blockNode, estCtx)
          : activeVirtualizedChild.estimatedBlockSize;
      }
    }
    const prevEl = i > 0 ? mountedByIndex.get(i - 1) : undefined;
    const prevRect = i > 0 ? mountedRects.get(i - 1) : undefined;
    const collapsedMarginTop =
      i === 0
        ? rect
          ? Math.max(
              0,
              (rect.top - editableRect.top) / zoom - metrics.margins.top
            )
          : (blockMargins.get(key)?.marginTop ?? 0)
        : el && rect && prevEl && prevRect
          ? resolveDirectBlockGap(
              breakMarginSigRef.current,
              key,
              el,
              prevEl,
              (rect.top - prevRect.bottom) / zoom,
              prev
            ).collapsedMarginTop
          : Math.max(
              blockMargins.get(allKeys[i - 1] ?? '')?.marginBottom ?? 0,
              blockMargins.get(key)?.marginTop ?? 0
            );

    const tableMeta = tableMetaByIndex.get(i);
    items[i] = {
      ...mergeFlowBlockHints(
        el ? readBlockFlowHints(el) : {},
        activeFlow?.blockHints.get(key)
      ),
      collapsedMarginTop,
      height,
      key,
      ...(tableMeta ? { trailingPadding: tableMeta.trailingPadding } : {}),
    };
  }

  const nextTableBreaks = new Map<string, number>();
  const desiredTableMirrors = new Map<HTMLTableElement, DesiredTableMirrors>();
  if (tableMetaByIndex.size > 0) {
    solveMeasuredTableBreaks(
      items,
      tableMetaByIndex,
      metrics,
      nextTableBreaks,
      budgetRef.current,
      desiredTableMirrors,
      settings
    );
  }

  const { exclusions, state: nextState } = solveWithLazyLineProbing({
    budget: budgetRef.current,
    items,
    maxRounds: 2,
    metrics,
    prevState: prev,
    probedLines: probedLinesRef.current,
    resolveBlockEl: (index) => mountedByIndex.get(index),
    settings,
    tableIndices: new Set<number>(tableMetaByIndex.keys()),
    zoom,
  });
  sliceStateRef.current = nextState;
  syncPagedPlanSnapshot();

  const { breakIndexByKey, breakMargins } = buildBreakMaps(
    nextState,
    mountedIndexSet
  );
  const totalH = totalPagesHeight(nextState.pages, metrics);
  applyRootMetrics(totalH);
  fragmentPort.applyExclusions(exclusions);
  gapSheet.syncBreaks(
    pagedId,
    breakMargins,
    (key) => blockByKey.get(key),
    breakIndexByKey
  );
  syncBreakSignatures(
    nextState.breaksByKey,
    (key) => blockByKey.get(key),
    (index) => (index > 0 ? mountedByIndex.get(index - 1) : undefined)
  );

  if (toroidalHost) {
    if (editable.getAttribute('data-editor-paged-placer') !== 'true') {
      editable.setAttribute('data-editor-paged-placer', 'true');
    }
    toroidalHost.setPlacer(
      nextState.solverResult
        ? createSolverBlockPlacer(nextState.solverResult)
        : createSliceStateBlockPlacer(
            nextState,
            metrics.margins.left,
            metrics.contentWidth,
            totalH
          )
    );
  } else {
    editable.removeAttribute('data-editor-paged-placer');
    syncPagedViewportSpacers(
      editable,
      nextState,
      metrics,
      blockMargins,
      mountedByIndex,
      mountedIndexSet,
      totalCount
    );
  }

  if (tableMetaByIndex.size > 0) {
    rowBreakStore.setAll(nextTableBreaks);
    rowGapManager.sync(nextTableBreaks);
    headerMirrorManager.sync(desiredTableMirrors);
  } else {
    rowBreakStore.clearAll();
    rowGapManager.clearAll();
    headerMirrorManager.clearAll();
  }
  syncObservedBlocks(elements, nextState);

  const { introspector, snapshot: rawSnap } = buildSnapshotFromSliceState(
    nextState,
    settings,
    metrics,
    activeFlow
  );
  const hasUnmeasured = Boolean(toroidalHost?.hasUnmeasuredBlocks());
  const nextSnap =
    rawSnap.settled === !hasUnmeasured
      ? rawSnap
      : Object.freeze({ ...rawSnap, settled: !hasUnmeasured });
  publish(editable, nextSnap, introspector);
  if (hasUnmeasured) ctx.scheduleSettlement();

  advancePendingPagedScrollTo(
    ctx,
    activeVirtualizedChild,
    nextState,
    mountedByIndex,
    editableRect,
    zoom,
    heightChangedSignificantly
  );
}
