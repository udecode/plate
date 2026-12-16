import type {
  Editor as EditorType,
  Element as EditorElementNode,
  NodeKey,
} from '../../index';
import {
  getVirtualizedGridHost,
  type VirtualizedPaginationChildConfig,
} from '../../react/viewport-bridge';
import {
  collapseVerticalMargins,
  hashLayoutBlock,
} from '../frame-cache.internal';
import type {
  PageFlowBlock,
  PageFlowFootnote,
  PageFlowMarker,
  PageFlowSnapshot,
  PageSettings,
} from '../index';
import { totalPagesHeight } from '../page-transitions.internal';
import { computeIncrementalPageBreaks } from '../replay.internal';
import {
  type ResolvedPageMetrics,
  settingsHasMultiColumn,
} from '../settings.internal';
import {
  blockFlowFlags,
  flowHintsFromFlags,
  type PageBreakEntry,
  type PageSliceState,
} from '../slice-types.internal';
import {
  MAX_CONVERGENCE_PASSES,
  type MeasuredTableMeta,
  type PendingBreakMarginCheck,
} from './contracts';
import {
  applyMountedResidualCorrections,
  type LayoutCommitContext,
  publishSliceResult,
  readMountedResidualCorrections,
  syncBreakMarginSignatures,
  syncHeightMapAndCache,
} from './layout-commit';
import type { LayoutPassRefs } from './layout-pass';
import {
  computeStyleHash,
  findOwnedTable,
  getDirectBlockKey,
  measureFootnoteDefinitionHeights,
  measureNaturalGapsAcrossBreaks,
  readBlockFlowHints,
  readBreakMarginSignature,
} from './measure-dom';
import type { InstanceGapSheet } from './styles';
import { measureTableMeta } from './table-breaks';

const hasBreakMarginChanged = (
  refs: LayoutPassRefs,
  key: string,
  el: HTMLElement,
  prevEl: HTMLElement | undefined
): boolean => {
  const prevSig = refs.breakMarginSigRef.current.get(key);

  if (prevSig === undefined) {
    return Boolean(el.style.marginTop || prevEl?.style.marginBottom);
  }

  return readBreakMarginSignature(el, prevEl) !== prevSig;
};

const resolveDirectBlockGap = (
  refs: LayoutPassRefs,
  key: string,
  el: HTMLElement | null | undefined,
  prevEl: HTMLElement | null | undefined,
  rawGap: number,
  prev: PageSliceState | null
): Readonly<{
  collapsedMarginTop: number;
  existingBreak: PageBreakEntry | undefined;
  marginChanged: boolean;
}> => {
  const existingBreak =
    el && el.hasAttribute('data-editor-page-gap')
      ? prev?.breaksByKey.get(key)
      : undefined;
  const collapsedMarginTop = existingBreak
    ? rawGap - existingBreak.extraPush
    : rawGap;
  const marginChanged = Boolean(
    existingBreak &&
    el &&
    prevEl &&
    hasBreakMarginChanged(refs, key, el, prevEl)
  );

  return { collapsedMarginTop, existingBreak, marginChanged };
};

export const tryWarmSingleBlockFastPath = (
  editable: HTMLElement,
  metrics: ResolvedPageMetrics,
  refs: LayoutPassRefs,
  dirtyIndices: readonly number[],
  prev: PageSliceState,
  zoom: number
): boolean => {
  if (
    refs.hasChromeChildrenRef.current ||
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
    getDirectBlockKey(el, idx) !== prev.keys[idx] ||
    blockFlowFlags(readBlockFlowHints(el)) !== (prev.flowFlags[idx] ?? 0) ||
    findOwnedTable(el)
  ) {
    return false;
  }

  const rect = el.getBoundingClientRect();

  if (Math.abs(rect.height / zoom - (prev.heights[idx] ?? 0)) > 0.5) {
    return false;
  }

  if (idx === 0) {
    const firstOffset = Math.max(
      0,
      (rect.top - editable.getBoundingClientRect().top) / zoom -
        metrics.margins.top
    );

    if (Math.abs(firstOffset - (prev.collapsedMargins[0] ?? 0)) > 0.5) {
      return false;
    }
  } else {
    const prevEl = editable.children[idx - 1];

    if (prevEl instanceof HTMLElement) {
      const rawGap = (rect.top - prevEl.getBoundingClientRect().bottom) / zoom;
      const { collapsedMarginTop, marginChanged } = resolveDirectBlockGap(
        refs,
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
        refs,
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
};

const hasInlineFlowInsertions = (
  flowSnap: PageFlowSnapshot | null
): boolean => {
  if (!flowSnap) return false;
  if (
    flowSnap.footnoteDefinitionKeys &&
    flowSnap.footnoteDefinitionKeys.size > 0
  ) {
    return true;
  }
  for (const hint of flowSnap.blocks.values()) {
    if (
      (hint.footnotes && hint.footnotes.length > 0) ||
      (hint.markers && hint.markers.length > 0)
    ) {
      return true;
    }
  }

  return false;
};

export const trySparseIncrementalPass = (
  commitCtx: LayoutCommitContext,
  dirtyIndices: readonly number[],
  prev: PageSliceState,
  zoom: number
): boolean => {
  const {
    applyRootMetrics,
    editable,
    gapSheet,
    layoutSettings,
    metrics,
    pagedId,
    refs,
  } = commitCtx;
  const flowActive = hasInlineFlowInsertions(refs.flowSnapshotRef.current);

  if (
    settingsHasMultiColumn(layoutSettings) ||
    flowActive ||
    refs.hasTableRef.current ||
    refs.hasChromeChildrenRef.current ||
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
      getDirectBlockKey(el, idx) !== prev.keys[idx] ||
      findOwnedTable(el)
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
  const sparseBreakChecks: PendingBreakMarginCheck[] = [];
  const sparseItems = new Array<PageFlowBlock>(count);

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
          (rect.top - editable.getBoundingClientRect().top) / zoom -
            metrics.margins.top
        );
      }
    } else if (i > 0 && (isDirty || prevWasDirty)) {
      const rect = measuredRects.get(i);
      const prevRect = measuredRects.get(i - 1);
      const targetEl = editable.children[i];

      if (rect && prevRect) {
        const rawGap = (rect.top - prevRect.bottom) / zoom;
        const el = targetEl instanceof HTMLElement ? targetEl : null;
        const prevTargetEl = editable.children[i - 1];
        const prevEl =
          prevTargetEl instanceof HTMLElement ? prevTargetEl : null;
        const {
          collapsedMarginTop: nextGap,
          existingBreak,
          marginChanged,
        } = resolveDirectBlockGap(refs, key, el, prevEl, rawGap, prev);

        collapsedMarginTop = nextGap;
        if (marginChanged && existingBreak && el && prevEl) {
          sparseBreakChecks.push({
            el,
            existingBreak,
            index: i,
            prevEl,
            rawGap,
          });
        }
      }
    }

    const dirtyEl = isDirty ? editable.children[i] : undefined;
    const flowHints =
      dirtyEl instanceof HTMLElement
        ? readBlockFlowHints(dirtyEl)
        : flowHintsFromFlags(prev.flowFlags[i] ?? 0);

    sparseItems[i] = { ...flowHints, collapsedMarginTop, height, key };
  }

  if (sparseBreakChecks.length > 0) {
    const measuredGaps = measureNaturalGapsAcrossBreaks(
      editable,
      sparseBreakChecks,
      zoom
    );

    for (const [index, gap] of measuredGaps) {
      const item = sparseItems[index];

      if (item) sparseItems[index] = { ...item, collapsedMarginTop: gap };
    }
  }

  const nextState = computeIncrementalPageBreaks(
    prev,
    sparseItems,
    dirtyIndices,
    metrics,
    layoutSettings,
    { budget: refs.budgetRef.current, trustedPrefix: true }
  );

  refs.sliceStateRef.current = nextState;

  const nextBreakMargins = new Map<string, number>();
  const indexByKey = new Map<string, number>();

  for (const [key, entry] of nextState.breaksByKey) {
    nextBreakMargins.set(key, entry.appliedMarginTop);
    indexByKey.set(key, entry.index);
  }

  const resolveBlockEl = (_key: string, index: number) => {
    const child = editable.children[index];

    return child instanceof HTMLElement ? child : undefined;
  };

  applyRootMetrics(totalPagesHeight(nextState.pages, metrics));
  gapSheet.syncBreaks(pagedId, nextBreakMargins, resolveBlockEl, indexByKey);
  syncBreakMarginSignatures(
    refs,
    nextState.breaksByKey,
    resolveBlockEl,
    (index) => {
      const prevChild = index > 0 ? editable.children[index - 1] : null;

      return prevChild instanceof HTMLElement ? prevChild : undefined;
    }
  );

  if (nextState.breaksByKey.size > 0) {
    for (let pass = 0; pass < MAX_CONVERGENCE_PASSES; pass += 1) {
      const maxResidual = applyMountedResidualCorrections(
        commitCtx,
        nextState,
        readMountedResidualCorrections(
          commitCtx,
          nextState,
          resolveBlockEl,
          zoom
        )
      );

      if (maxResidual <= 0.5) break;
    }
  }

  const styleHash = computeStyleHash(
    editable,
    metrics,
    layoutSettings,
    zoom,
    refs.fontEpochRef.current
  );
  const sparseBlockByKey = new Map<string, HTMLElement>();

  for (let i = 0; i < nextState.keys.length; i += 1) {
    const child = editable.children[i];
    const key = nextState.keys[i];

    if (child instanceof HTMLElement && key) {
      sparseBlockByKey.set(key, child);
      refs.measuredKeysRef.current.add(key);
    }
  }
  syncHeightMapAndCache(
    commitCtx,
    nextState,
    refs.measuredKeysRef.current,
    styleHash,
    sparseBlockByKey,
    zoom
  );
  publishSliceResult(commitCtx, nextState, true);
  return true;
};

export type MeasuredBlockBatch = Readonly<{
  empty: boolean;
  items: PageFlowBlock[];
  modelKeys: readonly string[];
  mountedIndexSet: Set<number> | null;
  mountedMarginsChanged: boolean;
  nextMeasuredKeys: Set<string>;
  tableMetaByIndex: Map<number, MeasuredTableMeta>;
}>;

export const measureVirtualizedBlocks = ({
  activeVirtualizedChild,
  blockByKey,
  dirtyIndices,
  editable,
  editor,
  elements,
  gapSheet,
  keys,
  layoutSettings,
  metrics,
  pageGap,
  pagedId,
  prev,
  refs,
  styleHash,
  zoom,
}: Readonly<{
  activeVirtualizedChild: VirtualizedPaginationChildConfig;
  blockByKey: ReadonlyMap<string, HTMLElement>;
  dirtyIndices: readonly number[];
  editable: HTMLElement;
  editor: EditorType;
  elements: readonly HTMLElement[];
  gapSheet: InstanceGapSheet;
  keys: readonly string[];
  layoutSettings: PageSettings;
  metrics: ResolvedPageMetrics;
  pageGap: number;
  pagedId: string;
  prev: PageSliceState | null;
  refs: LayoutPassRefs;
  styleHash: string;
  zoom: number;
}>): MeasuredBlockBatch => {
  const modelInfo = editor.read((state) => {
    const rootChildren = state.nodes.children();
    const out = new Array<{ hash: string; key: NodeKey }>(rootChildren.length);

    for (let i = 0; i < rootChildren.length; i += 1) {
      const node = rootChildren[i] as EditorElementNode;
      const key = state.key([i]) as NodeKey;
      const cachedHash = refs.blockHashByKeyRef.current.get(key);
      const mountedEl = blockByKey.get(key);
      const isVirtualTable =
        mountedEl !== undefined &&
        (getVirtualizedGridHost(mountedEl) !== null ||
          (() => {
            const tbl = findOwnedTable(mountedEl);

            return tbl !== null && getVirtualizedGridHost(tbl) !== null;
          })());
      const hash = isVirtualTable
        ? ''
        : cachedHash && !dirtyIndices.includes(i) && prev?.keys[i] === key
          ? cachedHash
          : hashLayoutBlock(node);

      if (hash) refs.blockHashByKeyRef.current.set(key, hash);
      out[i] = { hash, key };
    }

    return out;
  });

  if (modelInfo.length === 0) {
    return {
      empty: true,
      items: [],
      modelKeys: [],
      mountedIndexSet: new Set(),
      mountedMarginsChanged: false,
      nextMeasuredKeys: new Set(),
      tableMetaByIndex: new Map(),
    };
  }

  const modelKeys = modelInfo.map((info) => info.key);
  const modelIndexByKey = new Map<string, number>();

  for (let i = 0; i < modelInfo.length; i += 1) {
    modelIndexByKey.set(modelInfo[i].key, i);
  }

  gapSheet.prepareColumnSlots(
    pagedId,
    layoutSettings,
    pageGap,
    elements,
    (el, domIdx) => {
      const k = el.getAttribute('data-editor-node-key');

      return (k ? modelIndexByKey.get(k) : undefined) ?? domIdx;
    }
  );

  const mountedRectsByKey = new Map<string, DOMRect>();

  for (let i = 0; i < elements.length; i += 1) {
    const el = elements[i];
    const key = keys[i];

    if (el && key) mountedRectsByKey.set(key, el.getBoundingClientRect());
  }

  const measureEditableTop = editable.getBoundingClientRect().top;
  const items = new Array<PageFlowBlock>(modelInfo.length);
  const nextMeasuredKeys = new Set<string>();
  const mountedIndexSet = new Set<number>();
  const tableMetaByIndex = new Map<number, MeasuredTableMeta>();
  const prevIndexByKey = refs.indexByKeyRef.current;
  const prevMarginBottomByIdx = new Array<number>(modelInfo.length);
  const breakChecks: PendingBreakMarginCheck[] = [];
  let mountedMarginsChanged = false;

  for (let i = 0; i < modelInfo.length; i += 1) {
    const { hash, key } = modelInfo[i];
    const el = blockByKey.get(key);
    const rect = mountedRectsByKey.get(key);
    const prevIdx = prevIndexByKey.get(key);

    if (el && rect && rect.height > 0) {
      mountedIndexSet.add(i);
      nextMeasuredKeys.add(key);
      const height = rect.height / zoom;
      let collapsedMarginTop =
        prev && prevIdx !== undefined
          ? (prev.collapsedMargins[prevIdx] ?? 0)
          : 0;

      if (i === 0) {
        collapsedMarginTop = Math.max(
          0,
          (rect.top - measureEditableTop) / zoom - metrics.margins.top
        );
      } else if (mountedIndexSet.has(i - 1)) {
        const prevKey = modelInfo[i - 1]?.key;
        const prevRect = prevKey ? mountedRectsByKey.get(prevKey) : undefined;

        if (prevRect) {
          const rawGap = (rect.top - prevRect.bottom) / zoom;
          const prevEl = prevKey ? blockByKey.get(prevKey) : undefined;
          const {
            collapsedMarginTop: nextGap,
            existingBreak,
            marginChanged,
          } = resolveDirectBlockGap(refs, key, el, prevEl, rawGap, prev);

          collapsedMarginTop = nextGap;
          if (marginChanged && existingBreak && prevEl) {
            breakChecks.push({ el, existingBreak, index: i, prevEl, rawGap });
          }
        }
      }

      const flowHints = readBlockFlowHints(el);
      const tbl = findOwnedTable(el);
      const view = el.ownerDocument.defaultView;
      const computed = view ? view.getComputedStyle(el) : null;
      const marginBottom = computed
        ? (Number.parseFloat(computed.marginBottom) || 0) / zoom
        : 0;
      const prevStoredMargins = refs.blockMarginsRef.current.get(key);
      const hasGapAttr = el.hasAttribute('data-editor-page-gap');
      const naturalMarginTop = !hasGapAttr
        ? computed
          ? (Number.parseFloat(computed.marginTop) || 0) / zoom
          : 0
        : (prevStoredMargins?.marginTop ?? collapsedMarginTop);

      if (
        !prevStoredMargins ||
        Math.abs(prevStoredMargins.marginTop - naturalMarginTop) > 0.25 ||
        Math.abs(prevStoredMargins.marginBottom - marginBottom) > 0.25
      ) {
        refs.blockMarginsRef.current.set(key, {
          marginBottom,
          marginTop: naturalMarginTop,
        });
        mountedMarginsChanged = true;
      }

      prevMarginBottomByIdx[i] = marginBottom;
      const prevMarginBottom = i > 0 ? (prevMarginBottomByIdx[i - 1] ?? 0) : 0;

      items[i] = {
        ...flowHints,
        ...(tbl ? { columnSpan: 'all' as const } : {}),
        collapsedMarginTop,
        height,
        key,
        ...(prevMarginBottom !== 0 ? { prevMarginBottom } : {}),
      };

      if (tbl && (getVirtualizedGridHost(tbl) || getVirtualizedGridHost(el))) {
        const meta = measureTableMeta(el, rect, zoom);

        if (meta?.virtualGridHost) {
          tableMetaByIndex.set(i, meta);
        }
      }
    } else {
      const prevWidth =
        prevIdx !== undefined ? prev?.blockWidths?.[prevIdx] : undefined;
      const isLayoutDependent = Boolean(
        refs.flowSnapshotRef.current?.blocks.get(key)?.layoutDependent
      );
      const cached =
        hash && !isLayoutDependent
          ? refs.frameCacheRef.current.get({
              blockHash: hash,
              contentWidthPx: prevWidth ?? metrics.contentWidth,
              styleHash,
            })
          : null;
      const wasMeasuredPreviously =
        prev !== null &&
        prevIdx !== undefined &&
        refs.measuredKeysRef.current.has(key) &&
        !dirtyIndices.includes(i);

      if (wasMeasuredPreviously && prev && prevIdx !== undefined) {
        nextMeasuredKeys.add(key);
        const flowHints = flowHintsFromFlags(prev.flowFlags[prevIdx] ?? 0);

        prevMarginBottomByIdx[i] =
          refs.blockMarginsRef.current.get(key)?.marginBottom ?? 0;
        items[i] = {
          ...flowHints,
          collapsedMarginTop: prev.collapsedMargins[prevIdx] ?? 0,
          height:
            prev.heights[prevIdx] ?? activeVirtualizedChild.estimatedBlockSize,
          key,
        };
      } else if (cached) {
        const flowHints = flowHintsFromFlags(cached.flowFlags);
        const collapsedMarginTop =
          i === 0
            ? 0
            : collapseVerticalMargins(
                prevMarginBottomByIdx[i - 1] ?? 0,
                cached.marginTop
              );

        prevMarginBottomByIdx[i] = cached.marginBottom;
        items[i] = {
          ...flowHints,
          collapsedMarginTop,
          height: cached.naturalHeight,
          key,
        };
      } else {
        prevMarginBottomByIdx[i] = 0;
        items[i] = {
          collapsedMarginTop: 0,
          height: activeVirtualizedChild.estimatedBlockSize,
          key,
        };
      }
    }
  }

  if (breakChecks.length > 0) {
    const measuredGaps = measureNaturalGapsAcrossBreaks(
      editable,
      breakChecks,
      zoom
    );

    for (const [index, gap] of measuredGaps) {
      const item = items[index];

      if (item) items[index] = { ...item, collapsedMarginTop: gap };
    }
  }

  return {
    empty: false,
    items,
    modelKeys,
    mountedIndexSet,
    mountedMarginsChanged,
    nextMeasuredKeys,
    tableMetaByIndex,
  };
};

export const measureMountedBlocks = ({
  editable,
  elements,
  gapSheet,
  keys,
  layoutSettings,
  metrics,
  pageGap,
  pagedId,
  prev,
  refs,
  zoom,
}: Readonly<{
  editable: HTMLElement;
  elements: readonly HTMLElement[];
  gapSheet: InstanceGapSheet;
  keys: readonly string[];
  layoutSettings: PageSettings;
  metrics: ResolvedPageMetrics;
  pageGap: number;
  pagedId: string;
  prev: PageSliceState | null;
  refs: LayoutPassRefs;
  zoom: number;
}>): MeasuredBlockBatch => {
  if (elements.length === 0) {
    return {
      empty: true,
      items: [],
      modelKeys: [],
      mountedIndexSet: null,
      mountedMarginsChanged: false,
      nextMeasuredKeys: new Set(),
      tableMetaByIndex: new Map(),
    };
  }

  const hasAnyTable = elements.some((el) => Boolean(findOwnedTable(el)));

  refs.hasTableRef.current = hasAnyTable;
  gapSheet.prepareColumnSlots(pagedId, layoutSettings, pageGap, elements);

  const rects = elements.map((el) => el.getBoundingClientRect());
  const tableMetaByIndex = new Map<number, MeasuredTableMeta>();

  if (hasAnyTable) {
    for (let i = 0; i < elements.length; i += 1) {
      const blockEl = elements[i];
      const blockRect = rects[i];

      if (!blockEl || !blockRect) continue;
      const meta = measureTableMeta(blockEl, blockRect, zoom);

      if (meta) tableMetaByIndex.set(i, meta);
    }
  }

  const measureEditableTop = editable.getBoundingClientRect().top;
  const items = new Array<PageFlowBlock>(elements.length);
  const nextMeasuredKeys = new Set<string>();
  const breakChecks: PendingBreakMarginCheck[] = [];
  const docView = editable.ownerDocument.defaultView;
  const isMultiCol = settingsHasMultiColumn(layoutSettings);
  let prevComputedMarginBottom = 0;

  for (let i = 0; i < elements.length; i += 1) {
    const key = keys[i] ?? '';
    const blockEl = elements[i];
    const rect = rects[i];
    const height = (rect?.height ?? 0) / zoom;
    let collapsedMarginTop = 0;

    nextMeasuredKeys.add(key);
    if (i === 0) {
      collapsedMarginTop = rect
        ? Math.max(
            0,
            (rect.top - measureEditableTop) / zoom - metrics.margins.top
          )
        : 0;
    } else {
      const prevRect = rects[i - 1];
      const rawGap = rect && prevRect ? (rect.top - prevRect.bottom) / zoom : 0;
      const prevBlockEl = elements[i - 1];
      const {
        collapsedMarginTop: nextGap,
        existingBreak,
        marginChanged,
      } = resolveDirectBlockGap(refs, key, blockEl, prevBlockEl, rawGap, prev);

      collapsedMarginTop = nextGap;
      if (marginChanged && existingBreak && blockEl && prevBlockEl) {
        breakChecks.push({
          el: blockEl,
          existingBreak,
          index: i,
          prevEl: prevBlockEl,
          rawGap,
        });
      }
    }

    const flowHints = blockEl ? readBlockFlowHints(blockEl) : {};
    const isOwnedTable = blockEl ? Boolean(findOwnedTable(blockEl)) : false;
    const prevMarginBottom = i > 0 ? prevComputedMarginBottom : 0;

    if (isMultiCol && blockEl && docView) {
      prevComputedMarginBottom =
        (Number.parseFloat(docView.getComputedStyle(blockEl).marginBottom) ||
          0) / zoom;
    } else {
      prevComputedMarginBottom = 0;
    }

    items[i] = {
      ...flowHints,
      ...(isOwnedTable ? { columnSpan: 'all' as const } : {}),
      collapsedMarginTop,
      height,
      key,
      ...(prevMarginBottom !== 0 ? { prevMarginBottom } : {}),
    };
  }

  if (breakChecks.length > 0) {
    const measuredGaps = measureNaturalGapsAcrossBreaks(
      editable,
      breakChecks,
      zoom
    );

    for (const [index, gap] of measuredGaps) {
      const item = items[index];

      if (item) items[index] = { ...item, collapsedMarginTop: gap };
    }
  }

  return {
    empty: false,
    items,
    modelKeys: keys,
    mountedIndexSet: null,
    mountedMarginsChanged: false,
    nextMeasuredKeys,
    tableMetaByIndex,
  };
};

export const enrichFlowHints = (
  editable: HTMLElement,
  refs: LayoutPassRefs,
  items: PageFlowBlock[],
  blockByKey: ReadonlyMap<string, HTMLElement>,
  zoom: number,
  reserveFootnotes = true
): Readonly<{
  items: PageFlowBlock[];
  markersByKey: Map<string, readonly PageFlowMarker[]>;
}> => {
  const flowSnap = refs.flowSnapshotRef.current;
  const markersByKey = new Map<string, readonly PageFlowMarker[]>();

  if (!flowSnap) return { items, markersByKey };

  const defHeights = refs.definitionHeightsRef.current;

  if (reserveFootnotes) {
    measureFootnoteDefinitionHeights(
      editable,
      flowSnap,
      blockByKey,
      zoom,
      defHeights
    );
  }

  const enriched: PageFlowBlock[] = new Array(items.length);

  for (let idx = 0; idx < items.length; idx += 1) {
    const base = items[idx];
    const hint = flowSnap.blocks.get(base.key);

    if (!hint) {
      enriched[idx] = base;
      continue;
    }

    if (hint.markers && hint.markers.length > 0) {
      markersByKey.set(base.key, hint.markers);
    }

    const resolvedFootnotes: PageFlowFootnote[] | undefined =
      reserveFootnotes && hint.footnotes && hint.footnotes.length > 0
        ? hint.footnotes.map((citation) => ({
            height: defHeights.get(citation.definitionKey) ?? 28,
            id: citation.definitionKey,
          }))
        : undefined;

    enriched[idx] = {
      ...base,
      ...(base.columnBreakBefore === undefined && hint.columnBreakBefore
        ? { columnBreakBefore: true }
        : {}),
      ...(base.columnSpan === undefined && hint.columnSpan
        ? { columnSpan: hint.columnSpan }
        : {}),
      ...(resolvedFootnotes ? { footnotes: resolvedFootnotes } : {}),
      ...(base.keepLinesTogether === undefined && hint.keepLinesTogether
        ? { keepLinesTogether: true }
        : {}),
      ...(base.keepWithNext === undefined && hint.keepWithNext
        ? { keepWithNext: true }
        : {}),
      ...(hint.markers ? { markers: hint.markers } : {}),
      ...(base.pageBreakBefore === undefined && hint.pageBreakBefore
        ? { pageBreakBefore: true }
        : {}),
    };
  }

  return { items: enriched, markersByKey };
};
