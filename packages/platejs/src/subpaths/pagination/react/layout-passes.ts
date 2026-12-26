import type { NodeKey } from '../../../core';
import type { BlockBreak } from '../../../dom/contracts';
import { setRuntimeStyle } from '../../../dom/dom-tree';
import type { ResolvedPageMetrics } from '../../../pagination';
import {
  buildSnapshotFromSliceState,
  computeNativePageBreaks,
  solveMeasuredTableBreaks,
} from '../../../pagination/page-breaks';
import {
  blockFlowFlags,
  flowHintsFromFlags,
  totalPagesHeight,
} from '../../../pagination/page-geometry';
import { splitParagraphLines } from '../../../pagination/solver';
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
  type LayoutPassContext,
  publishEmptyLayoutState,
} from './layout-passes-virtualized';
import { probeBlockLineBoxes } from './line-probe';
import { measureTableMeta } from './table-breaks';
import type {
  DesiredTableMirrors,
  FlowBlockItem,
  MeasuredTableMeta,
  NormalizedFlowSnapshot,
  PageBreakEntry,
  PageSliceState,
} from './types';

function hasBreakMarginChanged(
  breakMarginSig: ReadonlyMap<string, string>,
  key: string,
  el: HTMLElement,
  prevEl: HTMLElement | undefined
): boolean {
  const prevSig = breakMarginSig.get(key);
  if (prevSig === undefined) {
    return Boolean(el.style.marginTop || prevEl?.style.marginBottom);
  }
  return readBreakMarginSignature(el, prevEl) !== prevSig;
}

export function resolveDirectBlockGap(
  breakMarginSig: ReadonlyMap<string, string>,
  key: string,
  el: HTMLElement | null | undefined,
  prevEl: HTMLElement | null | undefined,
  rawGap: number,
  prev: PageSliceState | null
): Readonly<{
  collapsedMarginTop: number;
  existingBreak: PageBreakEntry | undefined;
  marginChanged: boolean;
}> {
  const existingBreak =
    el &&
    el.hasAttribute('data-editor-page-gap') &&
    Boolean(el.style.getPropertyValue('--editor-page-gap'))
      ? prev?.breaksByKey.get(key)
      : undefined;
  const collapsedMarginTop = existingBreak
    ? rawGap - existingBreak.extraPush
    : rawGap;
  const marginChanged = Boolean(
    existingBreak &&
    el &&
    prevEl &&
    hasBreakMarginChanged(breakMarginSig, key, el, prevEl)
  );
  return { collapsedMarginTop, existingBreak, marginChanged };
}

export function tryWarmSingleBlockFastPath(
  editable: HTMLElement,
  editableRect: DOMRect,
  metrics: ResolvedPageMetrics,
  breakMarginSig: ReadonlyMap<string, string>,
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
  if (
    !(el instanceof HTMLElement) ||
    el.hasAttribute('data-editor-root-chrome-ignore') ||
    isVirtualSpacerElement(el) ||
    getDirectBlockKey(el, idx) !== prev.keys[idx] ||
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
    const breakEntry = prev.breaksByKey.get(prev.keys[idx] ?? '');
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
      const rawGap = (rect.top - prevEl.getBoundingClientRect().bottom) / zoom;
      const { collapsedMarginTop, marginChanged } = resolveDirectBlockGap(
        breakMarginSig,
        prev.keys[idx] ?? '',
        el,
        prevEl,
        rawGap,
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
      const rawGap = (nextEl.getBoundingClientRect().top - rect.bottom) / zoom;
      const { collapsedMarginTop, marginChanged } = resolveDirectBlockGap(
        breakMarginSig,
        prev.keys[idx + 1] ?? '',
        nextEl,
        el,
        rawGap,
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
    editable,
    flowSnapshotRef,
    fragmentPort,
    gapSheet,
    hasChromeChildrenRef,
    hasTableRef,
    metrics,
    pagedId,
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

  for (const idx of dirtyIndices) {
    if (idx < 0 || idx >= editable.children.length) return false;
    const el = editable.children[idx];
    if (
      !(el instanceof HTMLElement) ||
      el.hasAttribute('data-editor-root-chrome-ignore') ||
      isVirtualSpacerElement(el) ||
      getDirectBlockKey(el, idx) !== prev.keys[idx] ||
      findOwnedTable(el) ||
      fragmentPort.breaksOf(prev.keys[idx])
    ) {
      return false;
    }
    dirtySet.add(idx);
    measuredRects.set(idx, el.getBoundingClientRect());
    if (idx > 0 && !measuredRects.has(idx - 1)) {
      const prevEl = editable.children[idx - 1];
      if (prevEl instanceof HTMLElement) {
        measuredRects.set(idx - 1, prevEl.getBoundingClientRect());
      }
    }
    if (idx + 1 < editable.children.length && !measuredRects.has(idx + 1)) {
      const nextEl = editable.children[idx + 1];
      if (nextEl instanceof HTMLElement) {
        measuredRects.set(idx + 1, nextEl.getBoundingClientRect());
      }
    }
  }

  const count = prev.keys.length;
  const sparseItems = new Array<FlowBlockItem>(count);

  for (let i = 0; i < count; i += 1) {
    const key = prev.keys[i] ?? '';
    const isDirty = dirtySet.has(i);
    const prevWasDirty = i > 0 && dirtySet.has(i - 1);
    const height = isDirty
      ? (measuredRects.get(i)?.height ?? 0) / zoom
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
    } else if (i > 0 && (isDirty || prevWasDirty)) {
      const rect = measuredRects.get(i);
      const prevRect = measuredRects.get(i - 1);
      const el = editable.children[i];
      const prevEl = editable.children[i - 1];
      if (rect && prevRect) {
        const rawGap = (rect.top - prevRect.bottom) / zoom;
        const { collapsedMarginTop: nextGap } = resolveDirectBlockGap(
          breakMarginSigRef.current,
          key,
          el instanceof HTMLElement ? el : null,
          prevEl instanceof HTMLElement ? prevEl : null,
          rawGap,
          prev
        );
        collapsedMarginTop = nextGap;
      }
    }

    const dirtyEl = isDirty ? editable.children[i] : undefined;
    const hints =
      dirtyEl instanceof HTMLElement
        ? readBlockFlowHints(dirtyEl)
        : flowHintsFromFlags(prev.flowFlags[i] ?? 0);

    sparseItems[i] = { ...hints, collapsedMarginTop, height, key };
  }

  const nextState = computeNativePageBreaks(sparseItems, metrics);
  sliceStateRef.current = nextState;
  syncPagedPlanSnapshot();

  const nextBreakMargins = new Map<string, number>();
  const breakIndexByKey = new Map<string, number>();
  for (const [key, entry] of nextState.breaksByKey) {
    nextBreakMargins.set(key, entry.appliedMarginTop);
    breakIndexByKey.set(key, entry.index);
  }

  const resolveByIndex = (_k: string, index: number) => {
    const ch = editable.children[index];
    return ch instanceof HTMLElement ? ch : undefined;
  };

  applyRootMetrics(totalPagesHeight(nextState.pages, metrics));
  gapSheet.syncBreaks(
    pagedId,
    nextBreakMargins,
    resolveByIndex,
    breakIndexByKey
  );
  syncBreakSignatures(nextState.breaksByKey, resolveByIndex, (index) => {
    const prevCh = index > 0 ? editable.children[index - 1] : null;
    return prevCh instanceof HTMLElement ? prevCh : undefined;
  });
  scheduleOrRunResidualCorrection(nextState, resolveByIndex, false);

  const { introspector: nextIntro, snapshot: nextSnap } =
    buildSnapshotFromSliceState(
      nextState,
      settings,
      metrics,
      flowSnapshotRef.current
    );
  publish(editable, nextSnap, nextIntro);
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
    getDocVersion,
    hasChromeChildrenRef,
    hasTableRef,
    headerMirrorManager,
    indexByKeyRef,
    metrics,
    pagedId,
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
  for (let i = 0; i < keys.length; i += 1) {
    nextIndexMap.set(keys[i], i);
  }

  if (elements.length === 0) {
    publishEmptyLayoutState(ctx, activeFlow, false);
    return;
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
  let hasAnyTable = false;

  if (editable.querySelector('table')) {
    const seenTableBlocks = new Set<HTMLElement>();
    for (const tableEl of editable.querySelectorAll('table')) {
      let blockEl: Element | null = tableEl;
      while (blockEl && blockEl.parentElement !== editable) {
        blockEl = blockEl.parentElement;
      }
      if (
        !(blockEl instanceof HTMLElement) ||
        blockEl.hasAttribute('data-editor-root-chrome-ignore') ||
        isVirtualSpacerElement(blockEl) ||
        seenTableBlocks.has(blockEl)
      ) {
        continue;
      }
      seenTableBlocks.add(blockEl);
      const directKey =
        blockEl.getAttribute('data-editor-node-key') ??
        blockEl.getAttribute('data-widget-key');
      const mappedIdx =
        directKey !== null ? nextIndexMap.get(directKey) : undefined;
      const idx =
        mappedIdx !== undefined && elements[mappedIdx] === blockEl
          ? mappedIdx
          : elements.indexOf(blockEl);
      if (idx < 0) continue;
      const blockRect = rects[idx];
      if (!blockRect) continue;
      const meta = measureTableMeta(blockEl, blockRect, zoom);
      if (meta) {
        hasAnyTable = true;
        tableMetaByIndex.set(idx, meta);
      }
    }
  }
  hasTableRef.current = hasAnyTable;

  const items = new Array<FlowBlockItem>(elements.length);
  for (let i = 0; i < elements.length; i += 1) {
    const key = keys[i] ?? '';
    const blockEl = elements[i];
    const rect = rects[i];
    const activeBreakH = fragmentPort.getTotalBreakHeight(key);
    const height = Math.max(0, (rect?.height ?? 0) / zoom - activeBreakH);
    let collapsedMarginTop = 0;

    if (i === 0) {
      collapsedMarginTop = rect
        ? Math.max(
            0,
            (rect.top - editableRect.top) / zoom - metrics.margins.top
          )
        : 0;
    } else {
      const prevRect = rects[i - 1];
      const rawGap = rect && prevRect ? (rect.top - prevRect.bottom) / zoom : 0;
      const prevBlockEl = elements[i - 1];
      const { collapsedMarginTop: nextGap } = resolveDirectBlockGap(
        breakMarginSigRef.current,
        key,
        blockEl,
        prevBlockEl,
        rawGap,
        prev
      );
      collapsedMarginTop = nextGap;
    }

    const hints = blockEl ? readBlockFlowHints(blockEl) : {};
    const flowBlockHint = activeFlow?.blockHints.get(key);
    const blockCitations = activeFlow?.blockFootnotes.get(key);
    const itemFootnotes =
      blockCitations && blockCitations.length > 0
        ? blockCitations.map((citation) =>
            Object.freeze({
              height:
                defHeights.get(citation.definitionKey) ?? citation.height ?? 24,
              id: citation.id,
            })
          )
        : undefined;
    items[i] = {
      ...hints,
      ...(flowBlockHint?.keepLinesTogether ? { keepLinesTogether: true } : {}),
      ...(flowBlockHint?.keepWithNext ? { keepWithNext: true } : {}),
      ...(flowBlockHint?.pageBreakAfter ? { pageBreakAfter: true } : {}),
      ...(flowBlockHint?.pageBreakBefore ? { pageBreakBefore: true } : {}),
      collapsedMarginTop,
      ...(itemFootnotes ? { footnotes: itemFootnotes } : {}),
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
    desiredTableMirrors
  );

  let nextState = computeNativePageBreaks(items, metrics, budgetRef.current);

  const nextFragmentBreaks = new Map<NodeKey, readonly BlockBreak[]>();
  let anyProseSplit = false;

  for (let i = 0; i < elements.length; i += 1) {
    const item = items[i];
    if (
      !item ||
      tableMetaByIndex.has(i) ||
      item.keepLinesTogether ||
      item.keepWithNext ||
      item.pageBreakBefore ||
      item.height <= 48
    ) {
      continue;
    }
    const blockEl = elements[i];
    if (
      !blockEl ||
      blockEl.getAttribute('data-editor-void') === 'true' ||
      blockEl.querySelector('[data-editor-void="true"]')
    ) {
      continue;
    }
    const breakEntry = nextState.breaksByKey.get(item.key);
    const isOversized = item.height > metrics.contentHeight + 0.5;
    if (!breakEntry && !isOversized) continue;

    let remHeight = metrics.contentHeight;
    let startPageIndex = nextState.blockPages[i] ?? 0;
    if (breakEntry && breakEntry.pageIndex > 0) {
      const prevPage = nextState.pages[breakEntry.pageIndex - 1];
      if (!prevPage) continue;
      const prevPageBodyEnd =
        prevPage.top +
        prevPage.contentRect.top +
        prevPage.contentRect.height -
        (prevPage.footnoteRect?.height ?? 0);
      const prevEndY =
        i > 0
          ? (nextState.blockTops[i - 1] ?? prevPage.top) +
            (nextState.heights[i - 1] ?? 0)
          : prevPage.top + prevPage.contentRect.top;
      remHeight = Math.max(
        0,
        prevPageBodyEnd - (prevEndY + item.collapsedMarginTop)
      );
      startPageIndex = breakEntry.pageIndex - 1;
      if (remHeight < 36 && !isOversized) continue;
    }

    const existingBreaks = fragmentPort.breaksOf(item.key);
    const probed = probeBlockLineBoxes(blockEl, zoom);
    if (probed.lines.length < 2) continue;

    const naturalLines =
      existingBreaks && existingBreaks.length > 0
        ? probed.lines.map((line) => {
            let sub = 0;
            for (const eb of existingBreaks) {
              if (line.breakOffset >= eb.offset) sub += eb.advance;
            }
            return { ...line, top: Math.max(0, line.top - sub) };
          })
        : probed.lines;

    const avgLineH =
      naturalLines.reduce((s, l) => s + l.height, 0) / naturalLines.length;
    if (avgLineH <= 0) continue;

    let fittingLines = 0;
    const baseTop = naturalLines[0].top;
    for (const line of naturalLines) {
      if (line.top - baseTop + line.height <= remHeight + 0.5) {
        fittingLines += 1;
      } else {
        break;
      }
    }
    const freshLines = Math.max(
      1,
      Math.floor((metrics.contentHeight + 0.5) / avgLineH)
    );
    const widowControl =
      blockEl.getAttribute('data-editor-widow-control') !== 'false';
    const chunks = splitParagraphLines(
      naturalLines.length,
      fittingLines,
      freshLines,
      widowControl,
      false
    );
    if (chunks.length <= 1 || chunks[0] <= 0) continue;

    const blockBreaks: BlockBreak[] = [];
    const pageGapTotal =
      metrics.pageHeight - metrics.contentHeight + metrics.pageGap;
    let lineCursor = 0;
    let addedAdvance = 0;
    for (let c = 0; c < chunks.length; c += 1) {
      const count = chunks[c];
      if (c > 0 && count > 0 && lineCursor < naturalLines.length) {
        const nextLine = naturalLines[lineCursor];
        const prevLine = naturalLines[lineCursor - 1];
        const prevBottom = prevLine
          ? prevLine.top - baseTop + prevLine.height
          : 0;
        const pageEnd =
          c === 1
            ? remHeight
            : prevBottom +
              (metrics.contentHeight - (prevBottom % metrics.contentHeight));
        const slack = Math.max(0, pageEnd - prevBottom);
        const advance = Math.max(
          pageGapTotal,
          Math.round((slack + pageGapTotal) * 2) / 2
        );
        if (nextLine.breakOffset > 0) {
          blockBreaks.push({
            advance,
            hyphen: Boolean(prevLine?.hyphenated),
            offset: nextLine.breakOffset,
          });
          addedAdvance += advance;
        }
      }
      lineCursor += count;
    }

    if (blockBreaks.length > 0 && startPageIndex >= 0) {
      nextFragmentBreaks.set(item.key, blockBreaks);
      items[i] = {
        ...item,
        height: item.height + addedAdvance,
        splittable: true,
      };
      anyProseSplit = true;
    }
  }

  fragmentPort.write(nextFragmentBreaks, getDocVersion());
  if (anyProseSplit) {
    nextState = computeNativePageBreaks(items, metrics, budgetRef.current);
  }

  sliceStateRef.current = nextState;

  syncPlacedInsertionAttrs(
    Boolean(renderFootnotesRef.current),
    blockByKey,
    nextState.placedInsertionPages
  );

  const nextBreakMargins = new Map<string, number>();
  const breakIndexByKey = new Map<string, number>();
  for (const [key, entry] of nextState.breaksByKey) {
    nextBreakMargins.set(key, entry.appliedMarginTop);
    breakIndexByKey.set(key, entry.index);
  }

  applyRootMetrics(totalPagesHeight(nextState.pages, metrics));
  gapSheet.syncBreaks(
    pagedId,
    nextBreakMargins,
    (key) => blockByKey.get(key),
    breakIndexByKey
  );
  syncBreakSignatures(
    nextState.breaksByKey,
    (key) => blockByKey.get(key),
    (index) => (index > 0 ? elements[index - 1] : undefined)
  );

  const tableBreaksChanged = rowBreakStore.setAll(nextTableBreaks);
  const nativeTableGapsChanged = rowGapManager.sync(nextTableBreaks);
  const headerMirrorsChanged = headerMirrorManager.sync(desiredTableMirrors);

  scheduleOrRunResidualCorrection(
    nextState,
    (key) => blockByKey.get(key),
    tableBreaksChanged || nativeTableGapsChanged || headerMirrorsChanged
  );

  syncObservedBlocks(elements, nextState);

  const { introspector: nextIntro, snapshot: nextSnap } =
    buildSnapshotFromSliceState(nextState, settings, metrics, activeFlow);
  publish(editable, nextSnap, nextIntro);
}
