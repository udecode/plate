import type { ReactNode, RefObject } from 'react';

import type { Editor } from '../../../core';
import { blockAt, blockCount, nodeKey } from '../../../core';
import { getToroidalPlacerHost } from '../../../dom/fragments';
import { setRuntimeStyle } from '../../../dom/runtime-styles';
import type {
  PageInsertionBudget,
  PageLayoutSnapshot,
  PageSettings,
  ResolvedPageMetrics,
} from '../../../pagination';
import {
  type BlockHeightCalibrator,
  createBlockHeightCalibrator,
  estimateBlockMetrics,
  readAstBlockFlowHints,
} from '../../../pagination/calibrator';
import { measureWeightedTextUnits } from '../../../pagination/estimate';
import {
  blockFlowFlags,
  buildInitialPageLayoutSnapshot,
  buildSnapshotFromSliceState,
  extractSolvedTableBreaks,
  flowHintsFromFlags,
  solveLayoutToSliceState,
  totalPagesHeight,
} from '../../../pagination/layout-adapter';
import { resolveBlockSectionIndex } from '../../../pagination/page-settings';
import type { FlowLineBreakPlan } from '../../../pagination/solver';
import type { VirtualizedPaginationChildConfig } from '../../../react/pagination-bridge';
import {
  collectDirectBlocks,
  findOwnedTable,
  getDirectBlockKey,
  isVirtualSpacerElement,
  readBlockFlowHints,
  readBreakMarginSignature,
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
import { createSolverBlockPlacer } from './placer';
import type { InstanceGapSheet } from './stylesheets';
import {
  measureTableMeta,
  syncTableCellSplits,
  type TableHeaderMirrorManager,
  type TableRowGapManager,
} from './table-dom';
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
  ScrollWindowMetrics,
} from './types';

const EDITABLE_CALIBRATORS = new WeakMap<
  HTMLElement,
  { readonly calibrator: BlockHeightCalibrator; widthPx: number }
>();

function getCalibratorForEditable(
  editable: HTMLElement,
  contentWidthPx: number
): BlockHeightCalibrator {
  const w = Math.round(contentWidthPx);
  let entry = EDITABLE_CALIBRATORS.get(editable);
  if (!entry) {
    entry = { calibrator: createBlockHeightCalibrator(), widthPx: w };
    EDITABLE_CALIBRATORS.set(editable, entry);
  } else if (Math.abs(entry.widthPx - w) > 1) {
    entry.calibrator.reset();
    entry.widthPx = w;
  }
  return entry.calibrator;
}

export interface CachedProbedBlock {
  readonly naturalHeight: number;
  readonly probed: ProbedBlockLines | null;
}

export interface LayoutPassContext {
  readonly applyRootMetrics: (totalHeight: number) => void;
  readonly blockMarginsRef: RefObject<Map<string, BlockMargins>>;
  readonly breakMarginSigRef: RefObject<Map<string, string>>;
  readonly budgetRef: RefObject<PageInsertionBudget | undefined>;
  readonly editable: HTMLElement;
  readonly editor: Editor | null;
  readonly flowSnapshotRef: RefObject<NormalizedFlowSnapshot | null>;
  readonly fragmentPort: FragmentPortRuntime;
  readonly gapSheet: InstanceGapSheet;
  readonly hasChromeChildrenRef: RefObject<boolean>;
  readonly hasTableRef: RefObject<boolean>;
  readonly headerMirrorManager: TableHeaderMirrorManager;
  readonly indexByKeyRef: RefObject<Map<string, number>>;
  readonly measuredHeightsRef: RefObject<Map<string, number>>;
  readonly metrics: ResolvedPageMetrics;
  readonly pagedId: string;
  readonly pageGap: number;
  readonly probedLinesRef: RefObject<Map<string, CachedProbedBlock>>;
  readonly publish: (
    host: HTMLElement,
    next: PageLayoutSnapshot | null,
    nextIntro?: InternalLayoutIntrospector | null
  ) => void;
  readonly renderFootnotesRef: RefObject<
    ((props: PaginationRenderFootnotesProps) => ReactNode) | undefined
  >;
  readonly rowGapManager: TableRowGapManager;
  readonly scheduleOrRunResidualCorrection: (
    state: PageSliceState,
    resolveEl: (key: string, index: number) => HTMLElement | undefined,
    deferForTable: boolean
  ) => void;
  readonly scheduleSettlement: () => void;
  readonly scrollWindowRef: RefObject<ScrollWindowMetrics>;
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
  readonly tableMetaByKeyRef: RefObject<Map<string, MeasuredTableMeta>>;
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
  const existing =
    el?.hasAttribute('data-editor-page-gap') &&
    Boolean(el.style.getPropertyValue('--editor-page-gap'))
      ? prev?.breaksByKey.get(key)
      : undefined;
  const prevSig = breakMarginSig.get(key);
  return {
    collapsedMarginTop: existing ? rawGap - existing.extraPush : rawGap,
    marginChanged: Boolean(
      existing &&
      el &&
      prevEl &&
      (prevSig === undefined
        ? Boolean(el.style.marginTop || prevEl.style.marginBottom)
        : readBreakMarginSignature(el, prevEl) !== prevSig)
    ),
  };
}

const isLineSplittableEl = (
  el: HTMLElement | undefined,
  item: FlowBlockItem
): boolean =>
  Boolean(
    el &&
    item.height > 32 &&
    el.getAttribute('data-editor-void') !== 'true' &&
    el.getAttribute('data-void') !== 'true' &&
    el.getAttribute('contenteditable') !== 'false' &&
    el.tagName !== 'HR' &&
    el.tagName !== 'TABLE' &&
    el.querySelector('table') === null &&
    el.textContent?.trim().length
  );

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
  readonly indexByKey?: ReadonlyMap<string, number>;
  readonly items: FlowBlockItem[];
  readonly maxRounds: number;
  readonly metrics: ResolvedPageMetrics;
  readonly prevState: PageSliceState | null;
  readonly probedLines: Map<string, CachedProbedBlock>;
  readonly resolveBlockEl: (index: number) => HTMLElement | undefined;
  readonly scrollWindow?: ScrollWindowMetrics;
  readonly settings: PageSettings;
  readonly tableIndices: ReadonlySet<number>;
  readonly zoom: number;
}) {
  const {
    budget,
    dirtyEndBlockIndex,
    dirtySet,
    indexByKey,
    items,
    maxRounds,
    metrics,
    prevState,
    probedLines,
    resolveBlockEl,
    scrollWindow,
    settings,
    tableIndices,
    zoom,
  } = params;

  const negProbed = new Set<number>();
  const applyCachedEntry = (i: number, cached: CachedProbedBlock) => {
    const item = items[i];
    if (!item || tableIndices.has(i) || dirtySet?.has(i)) return;
    if (Math.abs(cached.naturalHeight - item.height) > 1) return;
    if (cached.probed === null) {
      negProbed.add(i);
      return;
    }
    if (!item.lines) {
      item.lines = cached.probed.lines;
      item.splittable = true;
      item.containerPadTop = cached.probed.containerPadTop;
      item.containerPadBottom = cached.probed.containerPadBottom;
    }
  };

  if (indexByKey && probedLines.size < items.length / 2) {
    for (const [k, cached] of probedLines) {
      const i = indexByKey.get(k);
      if (i !== undefined) applyCachedEntry(i, cached);
    }
  } else {
    for (let i = 0; i < items.length; i += 1) {
      const cached = probedLines.get(items[i].key);
      if (cached) applyCachedEntry(i, cached);
    }
  }

  let resumeCp = undefined;
  let resumePrev = undefined;
  if (
    dirtySet?.size &&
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

  const windowProbing = Boolean(
    prevState !== null && scrollWindow && state.pages.length > 24
  );
  const overscanY = Math.max(1, metrics.pageStride) * 4;
  const visStartY = windowProbing
    ? Math.max(0, (scrollWindow?.scrollTop ?? 0) - overscanY)
    : 0;
  const visEndY = windowProbing
    ? Math.max(0, scrollWindow?.scrollTop ?? 0) +
      Math.max(1, scrollWindow?.viewportHeight ?? 0) +
      overscanY
    : Number.POSITIVE_INFINITY;

  const effectiveMaxRounds = windowProbing ? Math.max(maxRounds, 8) : maxRounds;
  const attempted = new Set<number>();
  for (let round = 0; round < effectiveMaxRounds; round += 1) {
    const toProbe: number[] = [];
    const placements = state.solverResult?.placements ?? [];
    for (let i = 0; i < items.length; i += 1) {
      const item = items[i];
      if (
        item.height <= 32 ||
        item.lines ||
        attempted.has(i) ||
        negProbed.has(i) ||
        tableIndices.has(i)
      ) {
        continue;
      }
      const pl = placements[i];
      const needsProbe =
        state.breaksByKey.has(item.key) ||
        item.height > metrics.contentHeight + 0.5 ||
        (i > 0 &&
          Boolean(items[i - 1]?.keepWithNext) &&
          state.breaksByKey.has(items[i - 1].key)) ||
        (pl !== undefined && pl.endPageIndex > pl.pageIndex);
      if (!needsProbe) continue;
      if (windowProbing && !dirtySet?.has(i)) {
        const top = state.blockTops[i] ?? 0;
        const bottom = top + (state.heights[i] ?? 0);
        if (bottom < visStartY || top > visEndY) continue;
      }
      if (!isLineSplittableEl(resolveBlockEl(i), item)) continue;
      toProbe.push(i);
    }
    if (toProbe.length === 0) break;

    let firstProbed = Number.POSITIVE_INFINITY;
    let lastProbed = -1;
    for (const idx of toProbe) {
      attempted.add(idx);
      const el = resolveBlockEl(idx);
      const item = items[idx];
      const probed = el ? probeBlockLineMetrics(el, zoom) : null;
      if (!probed || probed.lines.length < 2) {
        if (el) {
          probedLines.set(item.key, {
            naturalHeight: item.height,
            probed: null,
          });
          negProbed.add(idx);
        }
        continue;
      }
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
    if (el && cached?.probed) {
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
  mountedSet?: ReadonlySet<number>
) {
  const breakMargins = new Map<string, number>();
  const breakIndexByKey = new Map<string, number>();
  for (const [key, entry] of state.breaksByKey) {
    if (
      !mountedSet ||
      (mountedSet.has(entry.index) &&
        (entry.index === 0 || mountedSet.has(entry.index - 1)))
    ) {
      breakMargins.set(key, entry.appliedMarginTop);
      breakIndexByKey.set(key, entry.index);
    }
  }
  return { breakIndexByKey, breakMargins };
}

function syncMultiColAndSectionAttrs(
  editable: HTMLElement,
  state: PageSliceState,
  resolveEl: (index: number) => HTMLElement | undefined,
  hasSections: boolean,
  isToroidal: boolean
): void {
  const sr = state.solverResult;
  if (!sr) return;
  const { pages } = sr;
  const hasMultiCol = pages.some((p) => p.columnCount > 1);
  if (!hasMultiCol && !hasSections) {
    for (const prev of editable.querySelectorAll<HTMLElement>(
      '[data-editor-page-col="true"], [data-editor-page-section]'
    )) {
      prev.removeAttribute('data-editor-page-col');
      prev.removeAttribute('data-editor-page-section');
      setRuntimeStyle(prev, 'pagination', {
        '--editor-col-left': null,
        '--editor-col-top': null,
        '--editor-col-width': null,
      });
    }
    return;
  }
  for (const pl of sr.placements) {
    const el = resolveEl(pl.blockIndex);
    if (!el) continue;
    if (hasSections) {
      const secStr = String(pl.sectionIndex);
      if (el.getAttribute('data-editor-page-section') !== secStr) {
        el.setAttribute('data-editor-page-section', secStr);
      }
    } else if (el.hasAttribute('data-editor-page-section')) {
      el.removeAttribute('data-editor-page-section');
    }
    if (!isToroidal) {
      const pageCols = pages[pl.pageIndex]?.columnCount ?? 1;
      if (pageCols > 1) {
        if (el.getAttribute('data-editor-page-col') !== 'true') {
          el.setAttribute('data-editor-page-col', 'true');
        }
        setRuntimeStyle(el, 'pagination', {
          '--editor-col-left': `${pl.left}px`,
          '--editor-col-top': `${pl.top}px`,
          '--editor-col-width': `${pl.width}px`,
        });
      } else if (el.hasAttribute('data-editor-page-col')) {
        el.removeAttribute('data-editor-page-col');
        setRuntimeStyle(el, 'pagination', {
          '--editor-col-left': null,
          '--editor-col-top': null,
          '--editor-col-width': null,
        });
      }
    }
  }
}

function syncColumnWidthMeasurementAttr(
  editable: HTMLElement,
  settings: PageSettings,
  metrics: ResolvedPageMetrics
): void {
  const cols = Math.max(
    1,
    settings.sections?.[0]?.columns?.count ?? settings.columns?.count ?? 1
  );
  if (cols > 1) {
    const gap = Math.max(
      0,
      settings.sections?.[0]?.columns?.spacePx ??
        settings.columns?.spacePx ??
        24
    );
    const colW = Math.max(1, (metrics.contentWidth - (cols - 1) * gap) / cols);
    editable.setAttribute('data-editor-col-width', String(cols));
    setRuntimeStyle(editable, 'pagination', {
      '--editor-col-width-default': `${colW}px`,
    });
  } else if (editable.hasAttribute('data-editor-col-width')) {
    editable.removeAttribute('data-editor-col-width');
    setRuntimeStyle(editable, 'pagination', {
      '--editor-col-width-default': null,
    });
  }
}

const mergeHints = (
  hints: ReturnType<typeof readBlockFlowHints>,
  fh: ReturnType<NormalizedFlowSnapshot['blockHints']['get']>
) => ({
  ...hints,
  ...(fh?.columnBreakBefore ? { columnBreakBefore: true } : {}),
  ...(fh?.columnSpan ? { columnSpan: fh.columnSpan } : {}),
  ...(fh?.keepLinesTogether ? { keepLinesTogether: true } : {}),
  ...(fh?.keepWithNext ? { keepWithNext: true } : {}),
  ...(fh?.pageBreakAfter ? { pageBreakAfter: true } : {}),
  ...(fh?.pageBreakBefore ? { pageBreakBefore: true } : {}),
});

function measureNaturalBlockHeight(
  el: HTMLElement,
  key: string,
  rect: DOMRect | undefined,
  zoom: number,
  fragmentPort: FragmentPortRuntime,
  probedLines: Map<string, CachedProbedBlock>
): Readonly<{ height: number; probed: ProbedBlockLines | null }> {
  const hasExcl = fragmentPort.getTotalBreakHeight(key) > 0;
  const cached = probedLines.get(key);
  if (hasExcl || cached?.probed) {
    const probed = probeBlockLineMetrics(el, zoom);
    if (probed) {
      probedLines.set(key, { naturalHeight: probed.naturalHeight, probed });
      return { height: probed.naturalHeight, probed };
    }
    probedLines.delete(key);
    if (hasExcl) {
      el.setAttribute('data-editor-page-cut-measuring', 'true');
      const kids = el.querySelectorAll<HTMLElement>('[data-editor-page-cut]');
      for (const c of kids) {
        c.setAttribute('data-editor-page-cut-measuring', 'true');
      }
      const natH = el.getBoundingClientRect().height / zoom;
      el.removeAttribute('data-editor-page-cut-measuring');
      for (const c of kids) c.removeAttribute('data-editor-page-cut-measuring');
      return { height: Math.max(0, natH), probed: null };
    }
  }
  const height = Math.max(0, (rect?.height ?? 0) / zoom);
  if (
    cached &&
    cached.probed === null &&
    Math.abs(cached.naturalHeight - height) > 1
  ) {
    probedLines.delete(key);
  }
  return { height, probed: null };
}

function publishEmptyLayoutState(
  ctx: LayoutPassContext,
  activeFlow: NormalizedFlowSnapshot | null
): void {
  ctx.sliceStateRef.current = null;
  ctx.hasTableRef.current = false;
  ctx.probedLinesRef.current.clear();
  ctx.fragmentPort.clearAll();
  ctx.rowGapManager.clearAll();
  ctx.headerMirrorManager.clearAll();
  ctx.gapSheet.syncBreaks(ctx.pagedId, new Map(), () => undefined, new Map());
  const emptySnap = buildInitialPageLayoutSnapshot(
    1,
    ctx.settings,
    ctx.pageGap
  );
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
  ctx.applyRootMetrics(ctx.metrics.pageHeight);
  const { introspector, snapshot } = buildSnapshotFromSliceState(
    emptyState,
    ctx.settings,
    ctx.metrics,
    activeFlow
  );
  ctx.publish(ctx.editable, snapshot, introspector);
}

function findMountedVirtualizedEl(
  editable: HTMLElement,
  idx: number,
  key: string
): HTMLElement | undefined {
  for (const ch of Array.from(editable.children)) {
    if (
      !(ch instanceof HTMLElement) ||
      ch.hasAttribute('data-editor-root-chrome-ignore') ||
      isVirtualSpacerElement(ch)
    ) {
      continue;
    }
    const bi = (ch as { readonly __edBlockIdx?: number }).__edBlockIdx;
    if (bi === idx) return ch;
    const ka =
      ch.getAttribute('data-editor-node-key') ??
      ch.getAttribute('data-widget-key');
    if (ka === key) return ch;
  }
  return undefined;
}

function matchesExpectedBlockHeight(
  el: HTMLElement,
  idx: number,
  key: string,
  renderedHeight: number,
  fragmentPort: FragmentPortRuntime,
  prev: PageSliceState
): boolean {
  const breakH = fragmentPort.getTotalBreakHeight(key);
  if (breakH > 0) {
    const prevPl = prev.solverResult?.placements[idx];
    if (
      !prevPl ||
      prevPl.blockIndex !== idx ||
      prevPl.key !== key ||
      el.querySelector('[data-editor-child-gap]') !== null
    ) {
      return false;
    }
    return Math.abs(renderedHeight - prevPl.height) <= 0.5;
  }
  return Math.abs(renderedHeight - (prev.heights[idx] ?? 0)) <= 0.5;
}

export function tryWarmVirtualizedBlockFastPath(
  editable: HTMLElement,
  editor: Editor | null,
  fragmentPort: FragmentPortRuntime,
  dirtyIndices: readonly number[],
  prev: PageSliceState,
  zoom: number
): boolean {
  if (!editor || dirtyIndices.length !== 1) return false;
  const activeRoot = editable.getAttribute('data-editor-root') || 'main';
  const normRoot = activeRoot === 'main' ? undefined : activeRoot;
  if (blockCount(editor, normRoot) !== prev.keys.length) return false;
  const idx = dirtyIndices[0];
  if (idx === undefined || idx < 0 || idx >= prev.keys.length) return false;
  const key = prev.keys[idx] ?? '';
  const el = findMountedVirtualizedEl(editable, idx, key);
  if (
    !el ||
    blockFlowFlags(readBlockFlowHints(el)) !== (prev.flowFlags[idx] ?? 0) ||
    findOwnedTable(el) ||
    el.querySelector('table') !== null
  ) {
    return false;
  }
  const rect = el.getBoundingClientRect();
  return matchesExpectedBlockHeight(
    el,
    idx,
    key,
    rect.height / zoom,
    fragmentPort,
    prev
  );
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
    const prevEl = editable.children[idx - 1];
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
  if (idx + 1 < editable.children.length) {
    const nextEl = editable.children[idx + 1];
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
  virtualizedChild: VirtualizedPaginationChildConfig | null,
  editableRect: DOMRect,
  zoom: number,
  prev: PageSliceState,
  dirtyIndices: readonly number[]
): boolean {
  const { editable, editor, fragmentPort, metrics, probedLinesRef, settings } =
    ctx;
  const isVirtualized = Boolean(
    virtualizedChild && !virtualizedChild.printing && editor
  );
  const toroidalHost = isVirtualized ? getToroidalPlacerHost(editable) : null;
  if (isVirtualized && !toroidalHost) return false;
  const activeRoot = editable.getAttribute('data-editor-root') || 'main';
  const normRoot = activeRoot === 'main' ? undefined : activeRoot;
  const totalCount =
    isVirtualized && editor
      ? blockCount(editor, normRoot)
      : editable.children.length;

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

  const mountedVirtByIdx = isVirtualized
    ? new Map<number, HTMLElement>()
    : null;
  if (mountedVirtByIdx) {
    for (const ch of Array.from(editable.children)) {
      if (
        !(ch instanceof HTMLElement) ||
        ch.hasAttribute('data-editor-root-chrome-ignore') ||
        isVirtualSpacerElement(ch)
      ) {
        continue;
      }
      const ka =
        ch.getAttribute('data-editor-node-key') ??
        ch.getAttribute('data-widget-key');
      const bi = (ch as { readonly __edBlockIdx?: number }).__edBlockIdx;
      let idx = ka !== null ? (indexByKey.get(ka) ?? -1) : -1;
      if (idx < 0 || idx >= totalCount) {
        idx =
          typeof bi === 'number' &&
          Number.isInteger(bi) &&
          bi >= 0 &&
          bi < totalCount
            ? bi
            : Number.parseInt(ch.getAttribute('data-index') ?? '-1', 10);
      }
      if (Number.isInteger(idx) && idx >= 0 && idx < totalCount) {
        mountedVirtByIdx.set(idx, ch);
      }
    }
  }

  const resolveElByIdx = (idx: number): HTMLElement | undefined => {
    if (mountedVirtByIdx) return mountedVirtByIdx.get(idx);
    const ch = editable.children[idx];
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
        probedLinesRef.current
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
  const { exclusions, state: nextState } = solveWithLazyLineProbing({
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

  const nextTableBreaks = new Map<string, number>();
  const desiredTableMirrors = new Map<HTMLTableElement, DesiredTableMirrors>();
  if (tableMetaByIndex.size > 0) {
    extractSolvedTableBreaks(
      nextState.solverResult,
      tableMetaByIndex,
      nextTableBreaks,
      desiredTableMirrors
    );
  }

  ctx.sliceStateRef.current = nextState;
  ctx.applyRootMetrics(totalPagesHeight(nextState.pages, metrics));
  fragmentPort.applyExclusions(exclusions);

  if (toroidalHost) {
    ctx.gapSheet.syncBreaks(ctx.pagedId, new Map(), () => undefined, new Map());
    toroidalHost.setBreakHeightResolver?.((key) =>
      fragmentPort.getTotalBreakHeight(key)
    );
    if (editable.getAttribute('data-editor-paged-placer') !== 'true') {
      editable.setAttribute('data-editor-paged-placer', 'true');
    }
    if (nextState.solverResult) {
      toroidalHost.setPlacer(createSolverBlockPlacer(nextState.solverResult));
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
  syncTableCellSplits(editable, nextState.solverResult, tableMetaByIndex);
  syncMultiColAndSectionAttrs(
    editable,
    nextState,
    resolveElByIdx,
    hasSections,
    Boolean(toroidalHost)
  );

  if (!toroidalHost) {
    ctx.scheduleOrRunResidualCorrection(
      nextState,
      resolveByKeyAndIdx,
      tableGapsChanged || mirrorsChanged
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
  virtualizedChild: VirtualizedPaginationChildConfig | null,
  editableRect: DOMRect,
  zoom: number,
  prev: PageSliceState | null,
  activeFlow: NormalizedFlowSnapshot | null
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
  const isVirtualized = Boolean(
    virtualizedChild && !virtualizedChild.printing && editor
  );
  const toroidalHost = isVirtualized ? getToroidalPlacerHost(editable) : null;
  const activeRoot = editable.getAttribute('data-editor-root') || 'main';
  const normRoot = activeRoot === 'main' ? undefined : activeRoot;

  const {
    blockByKey: directByKey,
    elements,
    keys: directKeys,
  } = collectDirectBlocks(editable);
  ctx.hasChromeChildrenRef.current =
    elements.length !== editable.children.length;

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

  if (isVirtualized && editor) {
    for (let i = 0; i < totalCount; i += 1) {
      const k = nodeKey(editor, [i], normRoot);
      const ks = k != null ? String(k) : String(i);
      allKeys[i] = ks;
      nextIndexMap.set(ks, i);
    }
    for (const el of elements) {
      const ka =
        el.getAttribute('data-editor-node-key') ??
        el.getAttribute('data-widget-key');
      const bi = (el as { readonly __edBlockIdx?: number }).__edBlockIdx;
      let idx = ka !== null ? (nextIndexMap.get(ka) ?? -1) : -1;
      if (idx < 0 || idx >= totalCount) {
        idx =
          typeof bi === 'number' &&
          Number.isInteger(bi) &&
          bi >= 0 &&
          bi < totalCount
            ? bi
            : Number.parseInt(el.getAttribute('data-index') ?? '-1', 10);
      }
      if (!Number.isInteger(idx) || idx < 0 || idx >= totalCount) continue;
      mountedByIndex.set(idx, el);
      mountedIndexSet.add(idx);
      blockByKey.set(allKeys[idx], el);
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
      probedLinesRef.current
    );
    measuredData.set(idx, md);
    if (isVirtualized) {
      if (md.height > 0) measuredHeights.set(key, md.height);
      if (!blockMargins.has(key) && win?.getComputedStyle) {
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
  if (editable.querySelector('table')) {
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
  const estCtx = { contentWidthPx: metrics.contentWidth };
  const calibrator = isVirtualized
    ? getCalibratorForEditable(editable, metrics.contentWidth)
    : undefined;
  if (calibrator && !calibrator.isFrozen() && editor) {
    const widthBucket = Math.round(metrics.contentWidth / 16);
    for (const [idx, el] of mountedByIndex) {
      if (calibrator.isFrozen()) break;
      const md = measuredData.get(idx);
      const lineCount = md?.probed?.lines.length ?? 0;
      if (!md || lineCount < 2 || tableMetaByIndex.has(idx)) continue;
      const node = blockAt(editor, idx, normRoot);
      const blockType =
        node &&
        typeof node === 'object' &&
        'type' in node &&
        typeof node.type === 'string'
          ? node.type
          : el.tagName.toLowerCase();
      const bm = blockMargins.get(allKeys[idx]);
      calibrator.observe({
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

  for (let i = 0; i < totalCount; i += 1) {
    const key = allKeys[i];
    const el = mountedByIndex.get(i);
    const rect = mountedRects.get(i);
    const tableMeta = tableMetaByIndex.get(i);
    const md = measuredData.get(i);
    let height = tableMeta ? tableMeta.naturalHeight : md?.height;

    const blockNode = !el && editor ? blockAt(editor, i, normRoot) : undefined;
    const estMetrics =
      blockNode &&
      height === undefined &&
      measuredHeights.get(key) === undefined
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
          height = virtualizedChild?.estimatedBlockSize ?? 48;
        } else height = 0;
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
              ctx.breakMarginSigRef.current,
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

    const citations = activeFlow?.blockFootnotes.get(key);
    const baseHints = el
      ? readBlockFlowHints(el)
      : estMetrics
        ? estMetrics.flowHints
        : blockNode
          ? readAstBlockFlowHints(blockNode)
          : {};
    items[i] = {
      ...mergeHints(baseHints, activeFlow?.blockHints.get(key)),
      collapsedMarginTop,
      ...(md?.probed && !tableMeta
        ? {
            containerPadBottom: md.probed.containerPadBottom,
            containerPadTop: md.probed.containerPadTop,
            lines: md.probed.lines,
            splittable: true,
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

  const { exclusions, state: nextState } = solveWithLazyLineProbing({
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
  fragmentPort.applyExclusions(exclusions);

  if (toroidalHost) {
    ctx.gapSheet.syncBreaks(ctx.pagedId, new Map(), () => undefined, new Map());
    toroidalHost.setBreakHeightResolver?.((key) =>
      fragmentPort.getTotalBreakHeight(key)
    );
    if (editable.getAttribute('data-editor-paged-placer') !== 'true') {
      editable.setAttribute('data-editor-paged-placer', 'true');
    }
    if (nextState.solverResult) {
      toroidalHost.setPlacer(createSolverBlockPlacer(nextState.solverResult));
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
  syncTableCellSplits(editable, nextState.solverResult, tableMetaByIndex);
  syncMultiColAndSectionAttrs(
    editable,
    nextState,
    (idx) => mountedByIndex.get(idx),
    hasSections,
    Boolean(toroidalHost)
  );

  if (!toroidalHost) {
    ctx.scheduleOrRunResidualCorrection(
      nextState,
      (k) => blockByKey.get(k),
      tableGapsChanged || mirrorsChanged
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
