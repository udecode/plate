import type { ReactNode, RefObject } from 'react';

import type { Editor } from '../../../core';
import {
  type PageInsertionBudget,
  type PageLayoutSnapshot,
  type PageSettings,
  type ResolvedPageMetrics,
  resolveSectionPageMetrics,
} from '../../../pagination';
import {
  type BlockHeightCalibrator,
  createBlockHeightCalibrator,
} from '../../../pagination/estimate';
import {
  buildInitialPageLayoutSnapshot,
  buildSnapshotFromSliceState,
  solveLayoutToSliceState,
} from '../../../pagination/layout-adapter';
import { topLevelBlocks } from '../../../pagination/page-break';
import type { FlowLineBreakPlan } from '../../../pagination/solver';
import {
  type readBlockFlowHints,
  readBreakMarginSignature,
  setRuntimeStyle,
} from './dom-helpers';
import {
  type FragmentPortRuntime,
  type ProbedBlockLines,
  probeBlockLineMetrics,
} from './fragment-port';
import type { ToroidalPlacerHost } from './layout-controller';
import type { InstanceGapSheet } from './stylesheets';
import type { TableHeaderMirrorManager, TableRowGapManager } from './table-dom';
import type {
  BlockMargins,
  FlowBlockItem,
  InternalLayoutIntrospector,
  MeasuredTableMeta,
  NormalizedFlowSnapshot,
  PageBreakEntry,
  PageSliceState,
  PaginationRenderFootnotesProps,
  ScrollWindowMetrics,
} from './types';

export const getToroidalPlacerHost = (
  _editable: HTMLElement
): ToroidalPlacerHost | null => null;
export const blockCount = (editor: Editor, root?: string): number =>
  topLevelBlocks(editor, root === 'main' ? undefined : root).length;
export const blockAt = (editor: Editor, index: number, root?: string) =>
  topLevelBlocks(editor, root === 'main' ? undefined : root)[index]?.node;
export const nodeKeyAt = (editor: Editor, index: number, root?: string) =>
  topLevelBlocks(editor, root === 'main' ? undefined : root)[index]?.key;

const EDITABLE_CALIBRATORS = new WeakMap<
  HTMLElement,
  { readonly calibrator: BlockHeightCalibrator; widthPx: number }
>();

export function getCalibratorForEditable(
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
    deferForTable: boolean,
    options?: Readonly<{
      preservedPrefixBlockIndex?: number;
      syncWindow?: boolean;
    }>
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

export function resolveDirectBlockGap(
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

function findCheckpointBefore(
  state: PageSliceState | null,
  blockIdx: number,
  items?: readonly FlowBlockItem[]
) {
  const cps = state?.solverResult?.checkpoints;
  if (!cps) return undefined;
  for (let c = cps.length - 1; c >= 0; c -= 1) {
    const cp = cps[c];
    if (cp.blockIndex >= blockIdx) continue;
    if (items) {
      let allSticky = true;
      for (let j = cp.blockIndex; j < blockIdx; j += 1) {
        if (!items[j]?.keepWithNext) {
          allSticky = false;
          break;
        }
      }
      if (allSticky) continue;
    }
    return cp;
  }
  return undefined;
}

export function solveWithLazyLineProbing(params: {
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
      item.splittable = false;
      item.syntheticLineHeight = undefined;
      return;
    }
    if (!item.lines) {
      item.lines = cached.probed.lines;
      item.splittable = true;
      item.syntheticLineHeight = undefined;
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
    resumeCp = findCheckpointBefore(prevState, minDirty, items);
    if (resumeCp) resumePrev = prevState.solverResult;
  }

  let preservedPrefixBlockIndex = resumeCp ? resumeCp.blockIndex : 0;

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

  const effectiveMaxRounds = Math.min(2, Math.max(1, maxRounds));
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
      const hasSyntheticBreak = Boolean(
        pl?.lineBreaks.some((lb) => lb.synthetic)
      );
      const needsProbe =
        hasSyntheticBreak ||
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
        const prevBottom =
          i > 0
            ? (state.blockTops[i - 1] ?? 0) + (state.heights[i - 1] ?? 0)
            : top;
        const spanTop = Math.min(top, prevBottom);
        if (bottom < visStartY || spanTop > visEndY) continue;
      }
      const el = resolveBlockEl(i);
      if (!el || (!hasSyntheticBreak && !isLineSplittableEl(el, item))) {
        continue;
      }
      toProbe.push(i);
    }
    if (toProbe.length === 0) break;

    let firstProbed = Number.POSITIVE_INFINITY;
    let lastProbed = -1;
    for (const idx of toProbe) {
      attempted.add(idx);
      const el = resolveBlockEl(idx);
      const item = items[idx];
      const needOffsets = Boolean(item.footnotes?.length);
      const probed =
        el && isLineSplittableEl(el, item)
          ? probeBlockLineMetrics(el, zoom, { needOffsets })
          : null;
      if (!probed || probed.lines.length < 2) {
        if (el) {
          probedLines.set(item.key, {
            naturalHeight: item.height,
            probed: null,
          });
          negProbed.add(idx);
        }
        const hadSyntheticBreak = Boolean(
          placements[idx]?.lineBreaks.some((lb) => lb.synthetic)
        );
        if (item.splittable || item.syntheticLineHeight !== undefined) {
          item.splittable = false;
          item.syntheticLineHeight = undefined;
        }
        if (hadSyntheticBreak) {
          if (idx < firstProbed) firstProbed = idx;
          if (idx > lastProbed) lastProbed = idx;
        }
        continue;
      }
      item.height = probed.naturalHeight;
      item.lines = probed.lines;
      item.splittable = true;
      item.syntheticLineHeight = undefined;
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

    const roundCp = findCheckpointBefore(state, firstProbed, items);
    preservedPrefixBlockIndex = Math.min(
      preservedPrefixBlockIndex,
      roundCp ? roundCp.blockIndex : 0
    );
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
      blockIndex: number;
      breaks: readonly FlowLineBreakPlan[];
      probed: ProbedBlockLines;
    }>
  >();
  const retainedBreakPlans = new Map<
    string,
    Readonly<{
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
        blockIndex: pl.blockIndex,
        breaks: pl.lineBreaks,
        probed: cached.probed,
      });
    } else if (!el && cached?.probed) {
      retainedBreakPlans.set(pl.key, {
        breaks: pl.lineBreaks,
        probed: cached.probed,
      });
    }
  }
  return {
    exclusions,
    preservedPrefixBlockIndex,
    retainedBreakPlans,
    state,
  };
}

export function createBreakCarryAbsorber(
  breaksByKey: Map<string, PageBreakEntry>,
  fromBlockIndex = 0
): (limitBlockIndex: number, carry: number) => number {
  const ordered = Array.from(breaksByKey.values())
    .filter((br) => br.index >= fromBlockIndex)
    .sort((a, b) => a.index - b.index);
  let cursor = 0;
  return (limitBlockIndex, carry) => {
    let curCarry = carry;
    while (
      cursor < ordered.length &&
      ordered[cursor].index <= limitBlockIndex
    ) {
      const br = ordered[cursor];
      cursor += 1;
      if (Math.abs(curCarry) > 0.01) {
        const nextApplied = Math.max(
          0,
          Math.round((br.appliedMarginTop - curCarry) * 100) / 100
        );
        const delta = nextApplied - br.appliedMarginTop;
        breaksByKey.set(br.key, {
          ...br,
          appliedMarginTop: nextApplied,
          extraPush: br.extraPush + delta,
        });
        curCarry += delta;
      }
    }
    return curCarry;
  };
}

export function buildBreakMaps(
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

export function syncMultiColAndSectionAttrs(
  editable: HTMLElement,
  state: PageSliceState,
  resolveEl: (index: number) => HTMLElement | undefined,
  hasSections: boolean,
  isToroidal: boolean,
  settings: PageSettings,
  pageGap: number
): void {
  const sr = state.solverResult;
  if (!sr) return;
  const { pages } = sr;
  const hasMultiCol = pages.some((p) => p.columnCount > 1);
  const perSectionCols =
    hasSections && !editable.hasAttribute('data-editor-col-width');
  if (!hasMultiCol && !hasSections) {
    for (const prev of editable.querySelectorAll<HTMLElement>(
      '[data-editor-page-col="true"], [data-editor-page-section], [data-editor-sec-col-width="true"]'
    )) {
      prev.removeAttribute('data-editor-page-col');
      prev.removeAttribute('data-editor-page-section');
      prev.removeAttribute('data-editor-sec-col-width');
      setRuntimeStyle(prev, 'pagination', {
        '--editor-col-left': null,
        '--editor-col-top': null,
        '--editor-col-width': null,
        '--editor-sec-col-width': null,
      });
    }
    return;
  }
  const secColWidths = perSectionCols ? new Map<number, number>() : null;
  if (secColWidths && settings.sections) {
    for (let s = 0; s < settings.sections.length; s += 1) {
      const cols = Math.max(
        1,
        settings.sections[s]?.columns?.count ?? settings.columns?.count ?? 1
      );
      if (cols > 1) {
        const sm = resolveSectionPageMetrics(settings, s, pageGap);
        const gap = Math.max(
          0,
          settings.sections[s]?.columns?.spacePx ??
            settings.columns?.spacePx ??
            24
        );
        secColWidths.set(
          s,
          Math.max(1, (sm.contentWidth - (cols - 1) * gap) / cols)
        );
      }
    }
  }
  for (const pl of sr.placements) {
    const el = resolveEl(pl.blockIndex);
    if (!el) continue;
    if (hasSections) {
      const secStr = String(pl.sectionIndex);
      if (el.getAttribute('data-editor-page-section') !== secStr) {
        el.setAttribute('data-editor-page-section', secStr);
      }
      const secColW = secColWidths?.get(pl.sectionIndex);
      if (secColW !== undefined) {
        el.setAttribute('data-editor-sec-col-width', 'true');
        setRuntimeStyle(el, 'pagination', {
          '--editor-sec-col-width': `${secColW}px`,
        });
      } else if (el.hasAttribute('data-editor-sec-col-width')) {
        el.removeAttribute('data-editor-sec-col-width');
        setRuntimeStyle(el, 'pagination', { '--editor-sec-col-width': null });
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

export function syncColumnWidthMeasurementAttr(
  editable: HTMLElement,
  settings: PageSettings,
  metrics: ResolvedPageMetrics
): void {
  const secs = settings.sections;
  const firstCols = Math.max(
    1,
    secs?.[0]?.columns?.count ?? settings.columns?.count ?? 1
  );
  const hasMixedSections = Boolean(
    secs &&
    secs.length > 1 &&
    secs.some(
      (s) =>
        Math.max(1, s?.columns?.count ?? settings.columns?.count ?? 1) !==
        firstCols
    )
  );
  if (!hasMixedSections && firstCols > 1) {
    const gap = Math.max(
      0,
      secs?.[0]?.columns?.spacePx ?? settings.columns?.spacePx ?? 24
    );
    const colW = Math.max(
      1,
      (metrics.contentWidth - (firstCols - 1) * gap) / firstCols
    );
    editable.setAttribute('data-editor-col-width', String(firstCols));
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

export const mergeHints = (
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

export function measureNaturalBlockHeight(
  el: HTMLElement,
  key: string,
  rect: DOMRect | undefined,
  zoom: number,
  fragmentPort: FragmentPortRuntime,
  probedLines: Map<string, CachedProbedBlock>,
  needOffsets = false
): Readonly<{ height: number; probed: ProbedBlockLines | null }> {
  const hasExcl = fragmentPort.getTotalBreakHeight(key) > 0;
  const cached = probedLines.get(key);
  if (hasExcl || cached?.probed) {
    const probed = probeBlockLineMetrics(el, zoom, { needOffsets });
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

export function publishEmptyLayoutState(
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

export function matchesExpectedBlockHeight(
  el: HTMLElement,
  idx: number,
  key: string,
  renderedHeight: number,
  fragmentPort: FragmentPortRuntime,
  prev: PageSliceState
): boolean {
  const breakH = fragmentPort.getTotalBreakHeight(key);
  if (breakH === 0 && prev.solverResult?.placements[idx]?.lineBreaks.length) {
    return false;
  }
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
    const expectedH = (prev.heights[idx] ?? 0) + breakH;
    return (
      Math.abs(renderedHeight - prevPl.height) <= 0.5 ||
      Math.abs(renderedHeight - expectedH) <= 1.25
    );
  }
  return Math.abs(renderedHeight - (prev.heights[idx] ?? 0)) <= 0.5;
}
