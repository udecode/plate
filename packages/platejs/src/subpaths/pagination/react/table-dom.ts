import type { Editor, NodeKey } from '../../../core';
import { nodesGet, pointsEnd } from '../../../core';
import { setRuntimeStyle } from '../../../dom/dom-tree';
import { subscribeEditableDomMutations } from '../../../dom/observer';
import {
  computeTableRowSpanGroups,
  type FlowSolverResult,
} from '../../../pagination/solver';
import { findOwnedTable, isVirtualSpacerElement } from './dom-helpers';
import type { DesiredTableMirrors, MeasuredTableMeta } from './types';

const MIRROR_STRIPPED_ATTRS = [
  'contenteditable',
  'data-editor-dragging',
  'data-editor-inline',
  'data-editor-leaf',
  'data-editor-node',
  'data-editor-node-key',
  'data-editor-path',
  'data-editor-placeholder',
  'data-editor-spacer',
  'data-editor-string',
  'data-editor-void',
  'data-editor-zero-width',
  'data-selected',
  'data-table-cell-selected',
  'data-table-cell-selection-edges',
  'data-table-resizing',
  'data-table-row-selected',
  'draggable',
  'id',
  'tabindex',
] as const;

const isHeaderMirrorRow = (node: Element | null | undefined): boolean =>
  typeof HTMLTableRowElement !== 'undefined' &&
  node instanceof HTMLTableRowElement &&
  node.getAttribute('data-editor-page-header-mirror') === 'true';

const isPageGapRow = (node: Element | null | undefined): boolean =>
  typeof HTMLTableRowElement !== 'undefined' &&
  node instanceof HTMLTableRowElement &&
  node.getAttribute('data-editor-page-gap-row') === 'true';

const isNativePageGapRow = (node: Element | null | undefined): boolean =>
  isPageGapRow(node) &&
  node?.getAttribute('data-editor-page-gap-native') === 'true';

function readPinnedHeaderRowCount(
  table: HTMLTableElement,
  contentRows: readonly HTMLTableRowElement[],
  theadCount: number
): number {
  const raw = table.getAttribute('data-editor-repeat-header-rows');
  if (raw === 'false' || raw === '0') return 0;
  if (raw === 'true' || raw === '') {
    if (theadCount > 0) return theadCount;
    let count = 0;
    for (const row of contentRows) {
      const cells = Array.from(row.cells).filter(
        (c) =>
          c.getAttribute('data-editor-node') === 'element' &&
          !c.hasAttribute('data-table-control-col')
      );
      if (cells.length === 0 || cells.some((c) => c.tagName !== 'TH')) break;
      count += 1;
    }
    return count;
  }
  if (raw !== null) {
    const parsed = Number.parseInt(raw, 10);
    return Number.isSafeInteger(parsed) && parsed > 0
      ? Math.min(parsed, contentRows.length)
      : 0;
  }
  return theadCount;
}

export function resolveTableDomForBlock(
  blockEl: HTMLElement | undefined
): Readonly<{
  rows: readonly HTMLTableRowElement[];
  table: HTMLTableElement;
}> | null {
  if (!blockEl?.isConnected) return null;
  const table = findOwnedTable(blockEl);
  if (!table) return null;
  const sections: HTMLTableSectionElement[] = [
    ...(table.tHead ? [table.tHead] : []),
    ...Array.from(table.tBodies),
  ];
  if (sections.length === 0) return null;
  const rows: HTMLTableRowElement[] = [];
  for (const section of sections) {
    for (const node of section.children) {
      if (
        typeof HTMLTableRowElement !== 'undefined' &&
        node instanceof HTMLTableRowElement &&
        !isPageGapRow(node) &&
        !isHeaderMirrorRow(node) &&
        node.getAttribute('data-editor-node') === 'element' &&
        !node.hasAttribute('data-editor-root-chrome-ignore') &&
        !isVirtualSpacerElement(node)
      ) {
        rows.push(node);
      }
    }
  }
  return rows.length > 0 ? { rows, table } : null;
}

export function measureTableMeta(
  blockEl: HTMLElement,
  blockRect: DOMRect,
  zoom: number
): MeasuredTableMeta | null {
  const table = findOwnedTable(blockEl);
  if (!table) return null;
  const sections: HTMLTableSectionElement[] = [
    ...(table.tHead ? [table.tHead] : []),
    ...Array.from(table.tBodies),
  ];
  if (sections.length === 0) return null;

  const hiddenCellCuts = Array.from(
    table.querySelectorAll<HTMLElement>('[data-editor-table-cell-cut="true"]')
  );
  for (const el of hiddenCellCuts) {
    el.setAttribute('data-editor-page-cut-measuring', 'true');
  }
  try {
    const measuredBlockRect =
      hiddenCellCuts.length > 0 ? blockEl.getBoundingClientRect() : blockRect;
    const contentRows: HTMLTableRowElement[] = [];
    let theadCount = 0;
    let spacerH = 0;
    let mirrorH = 0;
    for (const section of sections) {
      const isThead = section === table.tHead;
      for (const node of section.children) {
        if (
          typeof HTMLTableRowElement === 'undefined' ||
          !(node instanceof HTMLTableRowElement)
        ) {
          continue;
        }
        if (isPageGapRow(node)) {
          spacerH += node.getBoundingClientRect().height / zoom;
          continue;
        }
        if (isHeaderMirrorRow(node)) {
          mirrorH += node.getBoundingClientRect().height / zoom;
          continue;
        }
        if (
          node.getAttribute('data-editor-node') === 'element' &&
          !node.hasAttribute('data-editor-root-chrome-ignore') &&
          !isVirtualSpacerElement(node)
        ) {
          contentRows.push(node);
          if (isThead) theadCount += 1;
        }
      }
    }
    if (contentRows.length === 0) return null;

    const groupStartRow = computeTableRowSpanGroups(
      contentRows.map((tr) =>
        Array.from(tr.cells)
          .filter((c) => c.getAttribute('data-editor-node') === 'element')
          .map((c) => ({ rowSpan: c.rowSpan }))
      )
    );
    const rowRects = contentRows.map((tr) => tr.getBoundingClientRect());
    const firstRect = rowRects[0];
    if (!firstRect) return null;
    const rowHeights = rowRects.map((r) => r.height / zoom);

    let firstGroupHeight = 0;
    for (let r = 0; r < rowHeights.length && groupStartRow[r] === 0; r += 1) {
      firstGroupHeight += rowHeights[r] ?? 0;
    }
    const pinnedHeaderRowCount = readPinnedHeaderRowCount(
      table,
      contentRows,
      theadCount
    );
    let pinnedOpeningHeight = firstGroupHeight;
    if (
      pinnedHeaderRowCount > 0 &&
      pinnedHeaderRowCount < rowHeights.length &&
      (groupStartRow[pinnedHeaderRowCount] ?? pinnedHeaderRowCount) ===
        pinnedHeaderRowCount
    ) {
      let combined = 0;
      for (let r = 0; r < pinnedHeaderRowCount; r += 1) {
        combined += rowHeights[r] ?? 0;
      }
      for (
        let r = pinnedHeaderRowCount;
        r < rowHeights.length && groupStartRow[r] === pinnedHeaderRowCount;
        r += 1
      ) {
        combined += rowHeights[r] ?? 0;
      }
      pinnedOpeningHeight = Math.max(firstGroupHeight, combined);
    }

    const tableRect = table.getBoundingClientRect();
    const rowKeys = contentRows.map((tr) =>
      tr.getAttribute('data-editor-node-key')
    );
    const rowIndexByKey = new Map<string, number>();
    rowKeys.forEach((k, r) => {
      if (k != null) rowIndexByKey.set(k, r);
    });

    return {
      firstGroupHeight,
      firstRowOffset: Math.max(
        0,
        (firstRect.top - measuredBlockRect.top) / zoom
      ),
      groupStartRow,
      naturalHeight: Math.max(
        0,
        measuredBlockRect.height / zoom - spacerH - mirrorH
      ),
      pinnedHeaderRowCount,
      pinnedOpeningHeight,
      rowCantSplit: contentRows.map(
        (tr) =>
          tr.getAttribute('data-editor-cant-split') === 'true' ||
          tr.getAttribute('data-editor-keep-lines-together') === 'true'
      ),
      rowHeights,
      rowIndexByKey,
      rowKeys,
      trailingPadding: Math.max(
        0,
        (measuredBlockRect.bottom - tableRect.bottom) / zoom
      ),
    };
  } finally {
    for (const el of hiddenCellCuts) {
      el.removeAttribute('data-editor-page-cut-measuring');
    }
  }
}

/** Applies or clears synchronized CSS exclusion cuts inside tall non-cantSplit table rows. */
export function syncTableCellSplits(
  editable: HTMLElement,
  solverResult: FlowSolverResult | undefined,
  tableMetaByIndex: ReadonlyMap<number, MeasuredTableMeta>,
  resolveBlockEl: (index: number) => HTMLElement | undefined,
  zoom = 1
): void {
  const activeCells = new Set<HTMLElement>();
  if (solverResult && tableMetaByIndex.size > 0) {
    for (const pl of solverResult.placements) {
      if (!pl.cellSplits?.length) continue;
      const meta = tableMetaByIndex.get(pl.blockIndex);
      if (!meta) continue;
      const dom = resolveTableDomForBlock(resolveBlockEl(pl.blockIndex));
      if (!dom) continue;
      const byRow = new Map<
        string,
        Array<{ cutLocalY: number; resumeLocalY: number }>
      >();
      for (const sp of pl.cellSplits) {
        const list = byRow.get(sp.rowKey) ?? [];
        list.push({ cutLocalY: sp.cutLocalY, resumeLocalY: sp.resumeLocalY });
        byRow.set(sp.rowKey, list);
      }
      for (const [rowKey, bands] of byRow) {
        const rowIdx = meta.rowIndexByKey.get(rowKey);
        if (rowIdx === undefined) continue;
        const tr = dom.rows[rowIdx];
        if (!tr) continue;
        bands.sort((a, b) => a.cutLocalY - b.cutLocalY);
        const maxH = bands.at(-1)?.resumeLocalY ?? 0;
        if (maxH <= 0.5) continue;
        const pts: string[] = ['0 0'];
        for (const b of bands) {
          pts.push(
            `0 ${b.cutLocalY}px`,
            `100% ${b.cutLocalY}px`,
            `100% ${b.resumeLocalY}px`,
            `0 ${b.resumeLocalY}px`
          );
        }
        const fullPoly = `polygon(${pts.join(', ')})`;
        for (const cell of Array.from(tr.cells)) {
          if (cell.getAttribute('data-editor-node') !== 'element') continue;
          const kids = Array.from(cell.children).filter(
            (c): c is HTMLElement =>
              c instanceof HTMLElement &&
              !c.hasAttribute('data-editor-root-chrome-ignore')
          );
          if (kids.length === 1) {
            const target = kids[0];
            activeCells.add(target);
            target.setAttribute('data-editor-page-cut', 'p');
            target.setAttribute('data-editor-table-cell-cut', 'true');
            setRuntimeStyle(target, 'pagination', {
              '--editor-cut-h': `${maxH}px`,
              '--editor-cut-poly': fullPoly,
            });
          } else if (kids.length > 1) {
            const kidBands = new Map<
              HTMLElement,
              Array<{ cutY: number; resumeY: number }>
            >();
            const cutKids = kids.filter((k) =>
              k.hasAttribute('data-editor-page-cut')
            );
            for (const k of cutKids) {
              k.setAttribute('data-editor-page-cut-measuring', 'true');
            }
            const top0 = tr.getBoundingClientRect().top;
            const rects = kids.map((k) => {
              const r = k.getBoundingClientRect();
              return {
                bottom: (r.bottom - top0) / zoom,
                top: (r.top - top0) / zoom,
              };
            });
            for (const k of cutKids) {
              k.removeAttribute('data-editor-page-cut-measuring');
            }
            let shift = 0;
            const inner = new Map<HTMLElement, number>();
            for (const b of bands) {
              const y = b.cutLocalY - shift;
              const jump = b.resumeLocalY - b.cutLocalY;
              shift += jump;
              const ki = rects.findIndex((r) => y < r.bottom);
              if (ki === -1) continue;
              const owner = kids[ki];
              const used = inner.get(owner) ?? 0;
              const cutY = Math.max(0, y - rects[ki].top) + used;
              inner.set(owner, used + jump);
              const list = kidBands.get(owner) ?? [];
              list.push({ cutY, resumeY: cutY + jump });
              kidBands.set(owner, list);
            }
            for (const [kid, list] of kidBands) {
              list.sort((a, b) => a.cutY - b.cutY);
              const kPts: string[] = ['0 0'];
              let kMaxH = 0;
              for (const kb of list) {
                kPts.push(
                  `0 ${kb.cutY}px`,
                  `100% ${kb.cutY}px`,
                  `100% ${kb.resumeY}px`,
                  `0 ${kb.resumeY}px`
                );
                if (kb.resumeY > kMaxH) kMaxH = kb.resumeY;
              }
              activeCells.add(kid);
              kid.setAttribute('data-editor-page-cut', 'p');
              kid.setAttribute('data-editor-table-cell-cut', 'true');
              setRuntimeStyle(kid, 'pagination', {
                '--editor-cut-h': `${kMaxH}px`,
                '--editor-cut-poly': `polygon(${kPts.join(', ')})`,
              });
            }
          } else {
            activeCells.add(cell);
            cell.setAttribute('data-editor-page-cut', 'p');
            cell.setAttribute('data-editor-table-cell-cut', 'true');
            setRuntimeStyle(cell, 'pagination', {
              '--editor-cut-h': `${maxH}px`,
              '--editor-cut-poly': fullPoly,
            });
          }
        }
      }
    }
  }
  for (const prev of editable.querySelectorAll<HTMLElement>(
    '[data-editor-table-cell-cut="true"]'
  )) {
    if (activeCells.has(prev)) continue;
    prev.removeAttribute('data-editor-table-cell-cut');
    prev.removeAttribute('data-editor-page-cut');
    setRuntimeStyle(prev, 'pagination', {
      '--editor-cut-h': null,
      '--editor-cut-poly': null,
    });
  }
}

function syncHeaderMirrorRow(
  mirrorTr: HTMLTableRowElement,
  sourceTr: HTMLTableRowElement
): void {
  mirrorTr.className = sourceTr.className;
  mirrorTr.setAttribute('aria-hidden', 'true');
  mirrorTr.setAttribute('contenteditable', 'false');
  mirrorTr.setAttribute('data-editor-page-header-mirror', 'true');
  mirrorTr.setAttribute('data-editor-root-chrome-ignore', 'true');
  mirrorTr.style.userSelect = 'none';
  mirrorTr.style.setProperty('-webkit-user-select', 'none');
  const rowMinHeight = sourceTr.style.getPropertyValue('--tableRowMinHeight');
  if (rowMinHeight) {
    mirrorTr.style.setProperty('--tableRowMinHeight', rowMinHeight);
  } else mirrorTr.style.removeProperty('--tableRowMinHeight');

  const stripEl = (el: Element) => {
    for (const attr of MIRROR_STRIPPED_ATTRS) el.removeAttribute(attr);
    if (el.tagName === 'A') el.setAttribute('tabindex', '-1');
  };
  const clones: HTMLTableCellElement[] = [];
  for (const child of sourceTr.children) {
    if (
      typeof HTMLTableCellElement === 'undefined' ||
      !(child instanceof HTMLTableCellElement)
    ) {
      continue;
    }
    const clone = child.cloneNode(true) as HTMLTableCellElement;
    if (clone.hasAttribute('data-table-control-col')) clone.replaceChildren();
    else {
      for (const el of clone.querySelectorAll(
        '[data-editor-root-chrome-ignore], button, [role="button"], input, select, textarea'
      )) {
        el.remove();
      }
    }
    stripEl(clone);
    for (const d of clone.querySelectorAll('*')) stripEl(d);
    clones.push(clone);
  }
  mirrorTr.replaceChildren(...clones);
}

export type TableHeaderMirrorManager = Readonly<{
  clearAll: () => void;
  reconcile: () => boolean;
  sync: (next: ReadonlyMap<HTMLTableElement, DesiredTableMirrors>) => boolean;
}>;

export function createTableHeaderMirrorManager(
  editor: Editor | null,
  editable: HTMLElement
): TableHeaderMirrorManager {
  let desiredTables = new Map<HTMLTableElement, DesiredTableMirrors>();
  const mounted = new Map<
    HTMLTableRowElement,
    {
      mirrors: HTMLTableRowElement[];
      sourceRows: readonly HTMLTableRowElement[];
    }
  >();
  const mirrorSource = new WeakMap<HTMLTableRowElement, HTMLTableRowElement>();
  let activeBodies = new Set<HTMLTableSectionElement>();
  let activeSources = new Set<HTMLTableRowElement>();
  let stopWatch: (() => void) | null = null;

  const syncWatch = () => {
    const need = activeBodies.size > 0 || activeSources.size > 0;
    if (!need) {
      stopWatch?.();
      stopWatch = null;
      return;
    }
    if (stopWatch) return;
    stopWatch = subscribeEditableDomMutations(editable, (records) => {
      let needReconcile = false;
      const dirtySources = new Set<HTMLTableRowElement>();
      for (const r of records) {
        if (
          r.type === 'childList' &&
          activeBodies.has(r.target as HTMLTableSectionElement)
        ) {
          const relevant = [...r.addedNodes, ...r.removedNodes].some(
            (n) =>
              !(n instanceof Element) ||
              (!isHeaderMirrorRow(n) && !isNativePageGapRow(n))
          );
          if (relevant) needReconcile = true;
        }
        if (activeSources.size > 0) {
          for (const src of activeSources) {
            if (src.isConnected && src.contains(r.target)) {
              dirtySources.add(src);
            }
          }
        }
      }
      if (needReconcile) reconcile();
      for (const src of dirtySources) {
        for (const entry of mounted.values()) {
          entry.mirrors.forEach((m, i) => {
            if (entry.sourceRows[i] === src) syncHeaderMirrorRow(m, src);
          });
        }
      }
    });
  };

  const removeForBreak = (row: HTMLTableRowElement): boolean => {
    const entry = mounted.get(row);
    if (!entry) return false;
    for (const m of entry.mirrors) m.remove();
    mounted.delete(row);
    return true;
  };

  const createMirror = (
    doc: Document,
    sourceTr: HTMLTableRowElement
  ): HTMLTableRowElement => {
    const mirrorTr = doc.createElement('tr');
    mirrorSource.set(mirrorTr, sourceTr);
    mirrorTr.addEventListener('mousedown', (event) => {
      if (event.button !== 0) return;
      // native-override: continuation header mirror is non-editable view chrome so primary click routes selection to the real first-page header cell instead of placing a broken caret
      event.preventDefault();
      event.stopPropagation();
      if (!editor || editor.state.readOnly) return;
      const src = mirrorSource.get(mirrorTr);
      if (!src?.isConnected) return;
      const mirrorCell =
        event.target instanceof Element ? event.target.closest('td, th') : null;
      const idx = mirrorCell
        ? Array.from(mirrorTr.cells).indexOf(mirrorCell as HTMLTableCellElement)
        : -1;
      const cand = idx >= 0 ? src.cells[idx] : undefined;
      const sourceCell =
        cand?.getAttribute('data-editor-node') === 'element'
          ? cand
          : Array.from(src.cells).find(
              (c) => c.getAttribute('data-editor-node') === 'element'
            );
      const key = sourceCell?.getAttribute('data-editor-node-key');
      if (!key || !sourceCell) return;
      const entry = nodesGet(editor, key as unknown as NodeKey);
      const endPoint = entry ? pointsEnd(editor, entry[1]) : null;
      if (endPoint) {
        editor.tx((tx) =>
          tx.setSelection({ anchor: endPoint, focus: endPoint, kind: 'text' })
        );
      }
      editable.focus();
      sourceCell.scrollIntoView?.({ block: 'nearest' });
    });
    syncHeaderMirrorRow(mirrorTr, sourceTr);
    return mirrorTr;
  };

  const reconcile = (): boolean => {
    let changed = false;
    const desiredBreaks = new Set<HTMLTableRowElement>();
    for (const spec of desiredTables.values()) {
      for (const item of spec.breakRows) {
        if (item.repeatHeaderCount > 0) desiredBreaks.add(item.breakRowEl);
      }
    }
    for (const row of Array.from(mounted.keys())) {
      if (
        (!desiredBreaks.has(row) || !row.isConnected) &&
        removeForBreak(row)
      ) {
        changed = true;
      }
    }

    const nextBodies = new Set<HTMLTableSectionElement>();
    const nextSources = new Set<HTMLTableRowElement>();
    for (const spec of desiredTables.values()) {
      if (!spec.table.isConnected) continue;
      if (spec.breakRows.length > 0) {
        for (const tb of spec.table.tBodies) nextBodies.add(tb);
        for (const sr of spec.sourceHeaderRows) {
          if (sr.isConnected) nextSources.add(sr);
        }
      }
      const doc = spec.table.ownerDocument;
      for (const { breakRowEl, repeatHeaderCount } of spec.breakRows) {
        if (!breakRowEl.isConnected || !breakRowEl.parentElement) continue;
        let cursor = breakRowEl.previousElementSibling;
        while (cursor && isHeaderMirrorRow(cursor)) {
          cursor = cursor.previousElementSibling;
        }
        const count = isPageGapRow(cursor)
          ? Math.min(repeatHeaderCount, spec.sourceHeaderRows.length)
          : 0;
        if (count <= 0) {
          if (removeForBreak(breakRowEl)) changed = true;
          continue;
        }

        const existing = mounted.get(breakRowEl);
        const headerRows = spec.sourceHeaderRows.slice(0, count);
        const nextMirrors = headerRows.map((src, i) => {
          const prev = existing?.mirrors[i];
          if (!prev) {
            changed = true;
            return createMirror(doc, src);
          }
          mirrorSource.set(prev, src);
          syncHeaderMirrorRow(prev, src);
          return prev;
        });
        for (let i = count; i < (existing?.mirrors.length ?? 0); i += 1) {
          existing?.mirrors[i]?.remove();
          changed = true;
        }
        for (let i = nextMirrors.length - 1; i >= 0; i -= 1) {
          const m = nextMirrors[i];
          const nextSib = nextMirrors[i + 1] ?? breakRowEl;
          if (
            m.parentElement !== breakRowEl.parentElement ||
            m.nextElementSibling !== nextSib
          ) {
            nextSib.before(m);
            changed = true;
          }
        }
        mounted.set(breakRowEl, {
          mirrors: nextMirrors,
          sourceRows: headerRows,
        });
      }
    }

    activeBodies = nextBodies;
    activeSources = nextSources;
    syncWatch();
    return changed;
  };

  return {
    clearAll: () => {
      desiredTables = new Map();
      activeBodies = new Set();
      activeSources = new Set();
      syncWatch();
      for (const entry of mounted.values()) {
        for (const m of entry.mirrors) m.remove();
      }
      mounted.clear();
    },
    reconcile,
    sync: (next) => {
      desiredTables = new Map(next);
      return reconcile();
    },
  };
}

export type TableRowGapManager = Readonly<{
  clearAll: () => void;
  dispose: () => void;
  sync: (nextBreaks: ReadonlyMap<string, number>) => boolean;
}>;

export function createTableRowGapManager(
  editable: HTMLElement
): TableRowGapManager {
  const mounted = new Map<
    HTMLTableRowElement,
    { gapRow: HTMLTableRowElement; height: number }
  >();
  let activeParents = new Set<Node>();
  let stopWatch: (() => void) | null = null;
  let syncing = false;

  const anchorFor = (rowEl: HTMLTableRowElement): Element => {
    let anchor: Element = rowEl;
    while (
      anchor.previousElementSibling &&
      isHeaderMirrorRow(anchor.previousElementSibling)
    ) {
      anchor = anchor.previousElementSibling;
    }
    return anchor;
  };

  const reattach = () => {
    if (
      syncing ||
      mounted.size === 0 ||
      editable.getAttribute('data-editor-pagination-measuring') === 'true'
    ) {
      return;
    }
    syncing = true;
    try {
      for (const [rowEl, entry] of mounted) {
        if (!rowEl.parentNode || !rowEl.isConnected) continue;
        const anchor = anchorFor(rowEl);
        if (
          !entry.gapRow.isConnected ||
          entry.gapRow.parentNode !== rowEl.parentNode ||
          entry.gapRow.nextElementSibling !== anchor
        ) {
          anchor.before(entry.gapRow);
        }
        if (rowEl.getAttribute('data-editor-page-break-start') !== 'true') {
          rowEl.setAttribute('data-editor-page-break-start', 'true');
          rowEl.setAttribute('data-editor-page-break-start-native', 'true');
        }
      }
    } finally {
      syncing = false;
    }
  };

  const syncObservers = () => {
    const active = new Set<Node>();
    for (const rowEl of mounted.keys()) {
      if (rowEl.parentNode && rowEl.isConnected) active.add(rowEl.parentNode);
    }
    activeParents = active;
    if (!activeParents.size) {
      stopWatch?.();
      stopWatch = null;
      return;
    }
    if (stopWatch) return;
    stopWatch = subscribeEditableDomMutations(editable, (records) => {
      if (
        records.some(
          (r) => r.type === 'childList' && activeParents.has(r.target)
        )
      ) {
        reattach();
      }
    });
  };

  const removeForRow = (rowEl: HTMLTableRowElement): boolean => {
    const existing = mounted.get(rowEl);
    if (!existing) return false;
    existing.gapRow.remove();
    if (rowEl.getAttribute('data-editor-page-break-start-native') === 'true') {
      rowEl.removeAttribute('data-editor-page-break-start');
      rowEl.removeAttribute('data-editor-page-break-start-native');
    }
    mounted.delete(rowEl);
    return true;
  };

  const clearAll = () => {
    syncing = true;
    try {
      for (const rowEl of Array.from(mounted.keys())) removeForRow(rowEl);
    } finally {
      syncing = false;
    }
    syncObservers();
  };

  return {
    clearAll,
    dispose: () => {
      clearAll();
      stopWatch?.();
      stopWatch = null;
      activeParents = new Set();
    },
    sync: (nextBreaks) => {
      let changed = false;
      const desired = new Map<HTMLTableRowElement, number>();
      if (nextBreaks.size > 0) {
        for (const rowEl of editable.querySelectorAll<HTMLTableRowElement>(
          'tr[data-editor-node-key]'
        )) {
          const h =
            nextBreaks.get(rowEl.getAttribute('data-editor-node-key') ?? '') ??
            0;
          if (h > 0.5) desired.set(rowEl, h);
        }
      }
      syncing = true;
      try {
        for (const rowEl of Array.from(mounted.keys())) {
          if (
            (!desired.has(rowEl) || !rowEl.isConnected) &&
            removeForRow(rowEl)
          ) {
            changed = true;
          }
        }
        const doc = editable.ownerDocument;
        for (const [rowEl, height] of desired) {
          if (!rowEl.parentNode) continue;
          const anchor = anchorFor(rowEl);
          const existing = mounted.get(rowEl);
          const hPx = `${height}px`;
          if (existing) {
            if (Math.abs(existing.height - height) > 0.5) {
              existing.gapRow.style.height = hPx;
              const cell = existing.gapRow
                .firstElementChild as HTMLElement | null;
              if (cell) cell.style.height = hPx;
              existing.height = height;
              changed = true;
            }
            if (
              !existing.gapRow.isConnected ||
              existing.gapRow.parentNode !== rowEl.parentNode ||
              existing.gapRow.nextElementSibling !== anchor
            ) {
              anchor.before(existing.gapRow);
              changed = true;
            }
          } else {
            const gapRow = doc.createElement('tr');
            const gapCell = doc.createElement('td');
            gapRow.setAttribute('aria-hidden', 'true');
            gapRow.setAttribute('contenteditable', 'false');
            gapRow.setAttribute('data-editor-page-gap-row', 'true');
            gapRow.setAttribute('data-editor-page-gap-native', 'true');
            gapRow.setAttribute('data-editor-root-chrome-ignore', 'true');
            gapRow.style.cssText = `height:${hPx};pointer-events:none;`;
            gapCell.setAttribute('aria-hidden', 'true');
            gapCell.style.cssText = `height:${hPx};padding:0;border:0;background:transparent;box-shadow:none;pointer-events:none;`;
            gapRow.append(gapCell);
            anchor.before(gapRow);
            mounted.set(rowEl, { gapRow, height });
            changed = true;
          }
          if (rowEl.getAttribute('data-editor-page-break-start') !== 'true') {
            rowEl.setAttribute('data-editor-page-break-start', 'true');
            rowEl.setAttribute('data-editor-page-break-start-native', 'true');
          }
        }
      } finally {
        syncing = false;
      }
      syncObservers();
      return changed;
    },
  };
}
