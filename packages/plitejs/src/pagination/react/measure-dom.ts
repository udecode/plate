import { isEditorIndex } from '../../core/index-definition';
import { isDefinedStateField } from '../../core/state-handles';
import type { EditorIndex, EditorStateField } from '../../index';
import type {
  PageFlowBlock,
  PageFlowSnapshot,
  PageSettings,
  PageSettingsSource,
} from '../index';
import type { ResolvedPageMetrics } from '../settings.internal';
import type { PageSliceState } from '../slice-types.internal';
import {
  MAX_INCREMENTAL_DIRTY_INDICES,
  type PendingBreakMarginCheck,
} from './contracts';

export const isStateFieldSource = (
  source: PageSettingsSource
): source is
  | EditorStateField<PageSettings>
  | EditorStateField<PageSettings | null> => isDefinedStateField(source);

export const isSingletonIndexSource = (
  source: PageSettingsSource
): source is EditorIndex<PageSettings> | EditorIndex<PageSettings | null> => {
  if (!isEditorIndex(source)) return false;
  if (source.kind !== 'singleton') {
    throw new TypeError(
      `PaginationSurface page index "${source.name}" must be a singleton EditorIndex.`
    );
  }

  return true;
};

export const resolveZoom = (editable: HTMLElement): number => {
  if (editable.offsetWidth <= 0) return 1;
  const ratio = editable.getBoundingClientRect().width / editable.offsetWidth;

  return Number.isFinite(ratio) && ratio > 0.05 ? ratio : 1;
};

export const getDirectBlockKey = (el: HTMLElement, index: number): string => {
  const direct = el.getAttribute('data-editor-node-key');

  if (direct) return direct;
  const nested = el.querySelector<HTMLElement>(
    ':scope [data-editor-node="element"][data-editor-node-key]'
  );

  return nested?.getAttribute('data-editor-node-key') ?? `idx:${index}`;
};

export const readBlockFlowHints = (
  el: HTMLElement
): Pick<
  PageFlowBlock,
  | 'columnBreakBefore'
  | 'columnSpan'
  | 'keepLinesTogether'
  | 'keepWithNext'
  | 'pageBreakBefore'
> => {
  const target =
    el.getAttribute('data-editor-node') === 'element'
      ? el
      : (el.querySelector<HTMLElement>(':scope [data-editor-node="element"]') ??
        el);
  const hasAttr = (name: string, expected = 'true') =>
    el.getAttribute(name) === expected ||
    (target !== el && target.getAttribute(name) === expected);
  const pageBreakBefore = hasAttr('data-editor-page-break-before');
  const keepWithNext = hasAttr('data-editor-keep-with-next');
  const keepLinesTogether = hasAttr('data-editor-keep-lines-together');
  const columnBreakBefore = hasAttr('data-editor-column-break-before');
  const columnSpanAll = hasAttr('data-editor-column-span', 'all');

  return {
    ...(columnBreakBefore ? { columnBreakBefore: true } : {}),
    ...(columnSpanAll ? { columnSpan: 'all' as const } : {}),
    ...(keepLinesTogether ? { keepLinesTogether: true } : {}),
    ...(keepWithNext ? { keepWithNext: true } : {}),
    ...(pageBreakBefore ? { pageBreakBefore: true } : {}),
  };
};

export const collectDirectBlocks = (editable: HTMLElement) => {
  const elements: HTMLElement[] = [];
  const keys: string[] = [];
  const blockByKey = new Map<string, HTMLElement>();

  for (const child of editable.children) {
    if (
      !(child instanceof HTMLElement) ||
      child.hasAttribute('data-editor-root-chrome-ignore')
    ) {
      continue;
    }

    const key = getDirectBlockKey(child, elements.length);

    elements.push(child);
    keys.push(key);
    blockByKey.set(key, child);
  }

  return { blockByKey, elements, keys };
};

export const findDirectBlockByKey = (
  editable: HTMLElement,
  key: string
): HTMLElement | null => {
  for (const child of editable.children) {
    if (
      child instanceof HTMLElement &&
      !child.hasAttribute('data-editor-root-chrome-ignore') &&
      !child.hasAttribute('data-editor-viewport-spacer') &&
      child.getAttribute('data-editor-node-key') === key
    ) {
      return child;
    }
  }

  return null;
};

/**
 * Return the owned `<table>` ONLY when `blockEl` itself represents a top-level
 * table block (never a table nested inside a columnGroup, callout, or toggle).
 */
export const findOwnedTable = (
  blockEl: HTMLElement
): HTMLTableElement | null => {
  const table =
    blockEl instanceof HTMLTableElement
      ? blockEl
      : blockEl.querySelector('table');

  if (!table) return null;
  const closestEditor = table.closest('[data-editor]');

  if (closestEditor && closestEditor !== blockEl.closest('[data-editor]')) {
    return null;
  }

  let cur: HTMLElement | null = table;
  let seenTableElement = false;

  while (cur && cur !== blockEl) {
    if (cur.getAttribute('data-editor-node') === 'element') {
      if (seenTableElement) return null;
      seenTableElement = true;
    }
    cur = cur.parentElement;
  }

  if (
    seenTableElement &&
    blockEl.getAttribute('data-editor-node') === 'element'
  ) {
    return null;
  }

  return table;
};

export const computeStyleHash = (
  editable: HTMLElement,
  metrics: ResolvedPageMetrics,
  settings: PageSettings,
  zoom: number,
  fontEpoch: number
): string => {
  const view = editable.ownerDocument.defaultView;
  const computed = view ? view.getComputedStyle(editable) : null;
  const typography = computed
    ? `${computed.fontFamily}|${computed.fontSize}|${computed.lineHeight}|${computed.letterSpacing}|${computed.direction}`
    : '';
  const formatCols = (cols: PageSettings['columns']) =>
    cols
      ? `${cols.count}:${cols.fill ?? 'balance'}:${cols.spacePx ?? 0}:${cols.separator ? 1 : 0}`
      : '1';
  const sectionCols = settings.sections
    ? settings.sections
        .map((s) => `${s.afterBlockIndex ?? ''}:${formatCols(s.columns)}`)
        .join(',')
    : '';

  return `${editable.className}|${typography}|z${Math.round(zoom * 1000)}|f${fontEpoch}|c${formatCols(settings.columns)}|sc${sectionCols}|m${metrics.margins.left}:${metrics.margins.right}`;
};

// WebKit never fires `loadingdone`; subscribe to `loading -> fonts.ready`
// alongside `loadingdone` and coalesce each load cycle so Chromium/Firefox
// never double-invalidate font caches or fire on already-loaded scroll updates.
export const subscribeFontLoads = (
  doc: Document,
  onLoad: () => void,
  options?: Readonly<{ awaitUnsetStatus?: boolean }>
): (() => void) => {
  const { fonts } = doc;

  if (!fonts) return () => {};

  let disposed = false;
  let pendingReady = false;
  let cycleSettled = false;

  const fireOnceForCycle = () => {
    if (disposed || cycleSettled) return;
    cycleSettled = true;
    pendingReady = false;
    onLoad();
  };

  const armReady = () => {
    if (disposed || pendingReady) return;
    pendingReady = true;
    void fonts.ready?.then(() => {
      if (!disposed && pendingReady) {
        fireOnceForCycle();
      }
    });
  };

  const onLoading = () => {
    if (disposed) return;
    cycleSettled = false;
    armReady();
  };

  const onLoadingDone = () => {
    if (disposed) return;
    if (pendingReady) {
      fireOnceForCycle();
    } else if (!cycleSettled) {
      onLoad();
    }
  };

  fonts.addEventListener?.('loading', onLoading);
  fonts.addEventListener?.('loadingdone', onLoadingDone);

  if (
    fonts.status === 'loading' ||
    (options?.awaitUnsetStatus && fonts.status === undefined)
  ) {
    armReady();
  }

  return () => {
    disposed = true;
    pendingReady = false;
    fonts.removeEventListener?.('loading', onLoading);
    fonts.removeEventListener?.('loadingdone', onLoadingDone);
  };
};

export const collectMountedBreakState = (
  state: PageSliceState,
  blockByKey: ReadonlyMap<string, HTMLElement>,
  existingMountedSet?: ReadonlySet<number>
): Readonly<{
  activeBreakMargins: Map<string, number>;
  breakIndexByKey: Map<string, number>;
  mountedSet: ReadonlySet<number>;
}> => {
  let mountedSet: ReadonlySet<number>;

  if (existingMountedSet) {
    mountedSet = existingMountedSet;
  } else {
    const built = new Set<number>();

    for (let i = 0; i < state.keys.length; i += 1) {
      const key = state.keys[i];

      if (key && blockByKey.has(key)) {
        built.add(i);
      }
    }
    mountedSet = built;
  }

  const activeBreakMargins = new Map<string, number>();
  const breakIndexByKey = new Map<string, number>();

  for (const [key, entry] of state.breaksByKey) {
    if (
      mountedSet.has(entry.index) &&
      (entry.index === 0 || mountedSet.has(entry.index - 1))
    ) {
      activeBreakMargins.set(key, entry.appliedMarginTop);
      breakIndexByKey.set(key, entry.index);
    }
  }

  return { activeBreakMargins, breakIndexByKey, mountedSet };
};

export const readBreakMarginSignature = (
  el: HTMLElement,
  prevEl: HTMLElement | undefined
): string =>
  `${el.style.marginTop}|${el.className}|${el.tagName}|${prevEl?.style.marginBottom ?? ''}|${prevEl?.className ?? ''}|${prevEl?.tagName ?? ''}`;

export const measureNaturalGapsAcrossBreaks = (
  editable: HTMLElement,
  checks: readonly PendingBreakMarginCheck[],
  zoom: number
): Map<number, number> => {
  const results = new Map<number, number>();

  if (checks.length === 0) return results;

  const view = editable.ownerDocument.defaultView;

  if (!view) {
    for (const check of checks) {
      results.set(check.index, check.rawGap - check.existingBreak.extraPush);
    }

    return results;
  }

  const beforeMargins = checks.map((check) =>
    Number.parseFloat(view.getComputedStyle(check.el).marginTop)
  );
  const wasMeasuring = editable.hasAttribute(
    'data-editor-pagination-measuring'
  );

  // Batch all break-boundary margin checks under a single attribute toggle so
  // multi-page documents never incur per-break synchronous layout thrashing.
  if (!wasMeasuring) {
    editable.setAttribute('data-editor-pagination-measuring', 'true');
  }
  try {
    for (let i = 0; i < checks.length; i += 1) {
      const check = checks[i];
      const beforeMargin = beforeMargins[i];
      const afterMargin = Number.parseFloat(
        view.getComputedStyle(check.el).marginTop
      );
      const rectGap =
        (check.el.getBoundingClientRect().top -
          check.prevEl.getBoundingClientRect().bottom) /
        zoom;

      if (Math.abs(rectGap - check.rawGap) > 0.5) {
        results.set(check.index, rectGap);
        continue;
      }

      if (
        Number.isFinite(beforeMargin) &&
        Number.isFinite(afterMargin) &&
        Math.abs(afterMargin - beforeMargin) > 0.5
      ) {
        const prevBottomPx =
          (Number.parseFloat(
            view.getComputedStyle(check.prevEl).marginBottom
          ) || 0) / zoom;

        results.set(check.index, Math.max(afterMargin / zoom, prevBottomPx));
        continue;
      }

      if (check.el.style.marginTop || check.prevEl.style.marginBottom) {
        const topPx = (Number.parseFloat(check.el.style.marginTop) || 0) / zoom;
        const prevBottomPx =
          (Number.parseFloat(check.prevEl.style.marginBottom) || 0) / zoom;

        results.set(check.index, Math.max(topPx, prevBottomPx));
        continue;
      }

      results.set(check.index, check.rawGap - check.existingBreak.extraPush);
    }
  } finally {
    if (!wasMeasuring) {
      editable.removeAttribute('data-editor-pagination-measuring');
    }
  }

  return results;
};

/**
 * Measure mounted footnote definitions in both mounted and virtualized paths,
 * briefly unhiding placed definitions via `data-editor-pagination-measuring`
 * so edited definitions always report live height instead of 0.
 */
export const measureFootnoteDefinitionHeights = (
  editable: HTMLElement,
  flowSnap: PageFlowSnapshot | null,
  blockByKey: ReadonlyMap<string, HTMLElement>,
  zoom: number,
  defHeights: Map<string, number>
): void => {
  if (!flowSnap?.footnoteDefinitionKeys) return;

  const hadMeasuring = editable.hasAttribute(
    'data-editor-pagination-measuring'
  );
  let toggledMeasuring = false;

  try {
    for (const defKey of flowSnap.footnoteDefinitionKeys) {
      const defEl = blockByKey.get(defKey);

      if (!defEl) continue;
      if (
        !hadMeasuring &&
        !toggledMeasuring &&
        defEl.getAttribute('data-editor-page-placed-insertion') === 'true'
      ) {
        editable.setAttribute('data-editor-pagination-measuring', 'true');
        toggledMeasuring = true;
      }
      const h = defEl.getBoundingClientRect().height / zoom;

      if (h > 0) {
        defHeights.set(defKey, h);
      }
    }
  } finally {
    if (toggledMeasuring) {
      editable.removeAttribute('data-editor-pagination-measuring');
    }
  }
};

export const extractDirtyTopLevelIndices = (
  ranges: ReadonlyArray<readonly [number, number]>
): number[] => {
  const dirty = new Set<number>();

  for (const [start, end] of ranges) {
    const low = Math.max(0, start);
    const high = Math.max(low, end);

    if (high - low + 1 > MAX_INCREMENTAL_DIRTY_INDICES) {
      return [];
    }
    for (let index = low; index <= high; index += 1) {
      dirty.add(index);
      if (dirty.size > MAX_INCREMENTAL_DIRTY_INDICES) {
        return [];
      }
    }
  }

  return Array.from(dirty).sort((a, b) => a - b);
};

export const clearEditablePaginationAttrs = (editable: HTMLElement) => {
  editable.removeAttribute('data-editor-paged');
  editable.removeAttribute('data-editor-paged-id');
  editable.removeAttribute('data-editor-pagination-measuring');
  const placed = editable.querySelectorAll<HTMLElement>(
    '[data-editor-page-placed-insertion="true"]'
  );

  for (const el of placed) {
    el.removeAttribute('data-editor-page-placed-insertion');
  }
};
