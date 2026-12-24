import type { Editor, NodeKey } from '../../../core';
import { nodesGet, pointsEnd } from '../../../core';
import {
  isHeaderMirrorRow,
  isNativePageGapRow,
  isPageGapRow,
} from './table-breaks';
import type { DesiredTableMirrors, RowBreakStore } from './types';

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

function sanitizeMirrorCell(cell: HTMLTableCellElement): void {
  if (cell.hasAttribute('data-table-control-col')) {
    cell.replaceChildren();
  } else {
    for (const interactive of cell.querySelectorAll(
      '[data-editor-root-chrome-ignore], button, [role="button"], input, select, textarea'
    )) {
      interactive.remove();
    }
  }

  const stripElement = (el: Element) => {
    for (const attr of MIRROR_STRIPPED_ATTRS) {
      el.removeAttribute(attr);
    }
    if (el.tagName === 'A') {
      el.setAttribute('tabindex', '-1');
    }
  };

  stripElement(cell);
  for (const descendant of cell.querySelectorAll('*')) {
    stripElement(descendant);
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
  } else {
    mirrorTr.style.removeProperty('--tableRowMinHeight');
  }

  const clonedCells: HTMLTableCellElement[] = [];
  for (const child of sourceTr.children) {
    if (
      typeof HTMLTableCellElement === 'undefined' ||
      !(child instanceof HTMLTableCellElement)
    ) {
      continue;
    }
    const clone = child.cloneNode(true) as HTMLTableCellElement;
    sanitizeMirrorCell(clone);
    clonedCells.push(clone);
  }

  mirrorTr.replaceChildren(...clonedCells);
}

function focusSourceHeaderRowCell(
  editor: Editor,
  editable: HTMLElement,
  sourceTr: HTMLTableRowElement,
  mirrorTr: HTMLTableRowElement,
  target: EventTarget | null
): void {
  const mirrorCell =
    target instanceof Element ? target.closest('td, th') : null;
  const cellIndex = mirrorCell
    ? Array.from(mirrorTr.cells).indexOf(mirrorCell as HTMLTableCellElement)
    : -1;
  const candidate = cellIndex >= 0 ? sourceTr.cells[cellIndex] : undefined;
  const sourceCell =
    candidate?.getAttribute('data-editor-node') === 'element'
      ? candidate
      : Array.from(sourceTr.cells).find(
          (cell) => cell.getAttribute('data-editor-node') === 'element'
        );
  const cellKey = sourceCell?.getAttribute('data-editor-node-key');
  if (!cellKey || !sourceCell) return;

  const entry = nodesGet(editor, cellKey as unknown as NodeKey);
  if (entry) {
    const endPoint = pointsEnd(editor, entry[1]);
    if (endPoint) {
      editor.tx((tx) => {
        tx.setSelection({ anchor: endPoint, focus: endPoint, kind: 'text' });
      });
    }
  }
  editable.focus();
  sourceCell.scrollIntoView?.({ block: 'nearest' });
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
  const mountedByBreakRow = new Map<
    HTMLTableRowElement,
    {
      mirrors: HTMLTableRowElement[];
      sourceRows: readonly HTMLTableRowElement[];
    }
  >();
  const mirrorSourceMap = new WeakMap<
    HTMLTableRowElement,
    HTMLTableRowElement
  >();
  const tableObservers = new Map<HTMLTableSectionElement, MutationObserver>();
  const sourceObservers = new Map<HTMLTableRowElement, MutationObserver>();

  const findPrecedingGapRow = (
    breakRowEl: HTMLTableRowElement
  ): HTMLTableRowElement | null => {
    let cursor = breakRowEl.previousElementSibling;
    while (cursor && isHeaderMirrorRow(cursor)) {
      cursor = cursor.previousElementSibling;
    }
    return isPageGapRow(cursor) ? (cursor as HTMLTableRowElement) : null;
  };

  const removeMirrorsForBreakRow = (
    breakRowEl: HTMLTableRowElement
  ): boolean => {
    const existing = mountedByBreakRow.get(breakRowEl);
    if (!existing) return false;
    for (const mirror of existing.mirrors) {
      mirror.remove();
    }
    mountedByBreakRow.delete(breakRowEl);
    return true;
  };

  const createMirrorRow = (
    doc: Document,
    sourceTr: HTMLTableRowElement
  ): HTMLTableRowElement => {
    const mirrorTr = doc.createElement('tr');
    mirrorSourceMap.set(mirrorTr, sourceTr);
    mirrorTr.addEventListener('mousedown', (event) => {
      if (event.button !== 0) return;
      // native-override: continuation header mirror is non-editable view chrome so primary click routes selection to the real first-page header cell instead of placing a broken caret
      event.preventDefault();
      event.stopPropagation();
      if (!editor || editor.state.readOnly) return;
      const currentSource = mirrorSourceMap.get(mirrorTr);
      if (currentSource?.isConnected) {
        focusSourceHeaderRowCell(
          editor,
          editable,
          currentSource,
          mirrorTr,
          event.target
        );
      }
    });
    syncHeaderMirrorRow(mirrorTr, sourceTr);
    return mirrorTr;
  };

  const syncSourceMirrors = (sourceTr: HTMLTableRowElement) => {
    for (const entry of mountedByBreakRow.values()) {
      for (let i = 0; i < entry.mirrors.length; i += 1) {
        if (entry.sourceRows[i] === sourceTr) {
          const mirror = entry.mirrors[i];
          if (mirror) syncHeaderMirrorRow(mirror, sourceTr);
        }
      }
    }
  };

  const syncObservers = () => {
    const activeBodies = new Set<HTMLTableSectionElement>();
    const activeSources = new Set<HTMLTableRowElement>();

    for (const [table, spec] of desiredTables) {
      if (table.isConnected && spec.breakRows.length > 0) {
        for (const tbody of table.tBodies) {
          activeBodies.add(tbody);
        }
        for (const sourceRow of spec.sourceHeaderRows) {
          if (sourceRow.isConnected) activeSources.add(sourceRow);
        }
      }
    }

    for (const [tbody, observer] of Array.from(tableObservers)) {
      if (!activeBodies.has(tbody)) {
        observer.disconnect();
        tableObservers.delete(tbody);
      }
    }

    if (typeof MutationObserver !== 'undefined') {
      for (const tbody of activeBodies) {
        if (tableObservers.has(tbody)) continue;
        const observer = new MutationObserver((records) => {
          let relevant = false;
          for (const record of records) {
            for (const node of [...record.addedNodes, ...record.removedNodes]) {
              if (
                !(node instanceof Element) ||
                (!isHeaderMirrorRow(node) && !isNativePageGapRow(node))
              ) {
                relevant = true;
                break;
              }
            }
            if (relevant) break;
          }
          if (relevant) reconcile();
        });
        observer.observe(tbody, { childList: true });
        tableObservers.set(tbody, observer);
      }
    }

    for (const [sourceRow, observer] of Array.from(sourceObservers)) {
      if (!activeSources.has(sourceRow)) {
        observer.disconnect();
        sourceObservers.delete(sourceRow);
      }
    }

    if (typeof MutationObserver !== 'undefined') {
      for (const sourceRow of activeSources) {
        if (sourceObservers.has(sourceRow)) continue;
        const observer = new MutationObserver(() => {
          if (sourceRow.isConnected) {
            syncSourceMirrors(sourceRow);
          }
        });
        observer.observe(sourceRow, {
          attributes: true,
          characterData: true,
          childList: true,
          subtree: true,
        });
        sourceObservers.set(sourceRow, observer);
      }
    }
  };

  const reconcile = (): boolean => {
    let changed = false;
    const desiredBreakSet = new Set<HTMLTableRowElement>();

    for (const spec of desiredTables.values()) {
      for (const item of spec.breakRows) {
        if (item.repeatHeaderCount > 0) {
          desiredBreakSet.add(item.breakRowEl);
        }
      }
    }

    for (const breakRowEl of Array.from(mountedByBreakRow.keys())) {
      if (
        (!desiredBreakSet.has(breakRowEl) || !breakRowEl.isConnected) &&
        removeMirrorsForBreakRow(breakRowEl)
      ) {
        changed = true;
      }
    }

    for (const spec of desiredTables.values()) {
      if (!spec.table.isConnected) continue;
      const doc = spec.table.ownerDocument;

      for (const { breakRowEl, repeatHeaderCount } of spec.breakRows) {
        if (!breakRowEl.isConnected) continue;
        const parent = breakRowEl.parentElement;
        if (!parent) continue;
        const gapRow = findPrecedingGapRow(breakRowEl);
        if (!gapRow) {
          if (removeMirrorsForBreakRow(breakRowEl)) changed = true;
          continue;
        }

        const count = Math.min(repeatHeaderCount, spec.sourceHeaderRows.length);
        if (count <= 0) {
          if (removeMirrorsForBreakRow(breakRowEl)) changed = true;
          continue;
        }

        const existing = mountedByBreakRow.get(breakRowEl);
        const nextMirrors: HTMLTableRowElement[] = [];
        const nextSources = spec.sourceHeaderRows.slice(0, count);

        for (let i = 0; i < count; i += 1) {
          const sourceTr = nextSources[i];
          if (!sourceTr) continue;
          let mirrorTr = existing?.mirrors[i];
          if (!mirrorTr) {
            mirrorTr = createMirrorRow(doc, sourceTr);
            changed = true;
          } else {
            mirrorSourceMap.set(mirrorTr, sourceTr);
            syncHeaderMirrorRow(mirrorTr, sourceTr);
          }
          nextMirrors.push(mirrorTr);
        }

        if (existing) {
          for (let i = count; i < existing.mirrors.length; i += 1) {
            existing.mirrors[i]?.remove();
            changed = true;
          }
        }

        for (let i = nextMirrors.length - 1; i >= 0; i -= 1) {
          const mirrorTr = nextMirrors[i];
          const expectedNext = nextMirrors[i + 1] ?? breakRowEl;
          if (
            mirrorTr &&
            (mirrorTr.parentElement !== parent ||
              mirrorTr.nextElementSibling !== expectedNext)
          ) {
            expectedNext.before(mirrorTr);
            changed = true;
          }
        }

        mountedByBreakRow.set(breakRowEl, {
          mirrors: nextMirrors,
          sourceRows: nextSources,
        });
      }
    }

    syncObservers();
    return changed;
  };

  return {
    clearAll: () => {
      desiredTables = new Map();
      for (const observer of tableObservers.values()) observer.disconnect();
      tableObservers.clear();
      for (const observer of sourceObservers.values()) observer.disconnect();
      sourceObservers.clear();
      for (const entry of mountedByBreakRow.values()) {
        for (const mirror of entry.mirrors) mirror.remove();
      }
      mountedByBreakRow.clear();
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
  editable: HTMLElement,
  rowBreakStore: RowBreakStore
): TableRowGapManager {
  const mountedByRow = new Map<
    HTMLTableRowElement,
    { gapRow: HTMLTableRowElement; height: number }
  >();
  let syncing = false;

  const resolveGapAnchor = (rowEl: HTMLTableRowElement): Element => {
    let anchor: Element = rowEl;
    while (
      anchor.previousElementSibling &&
      isHeaderMirrorRow(anchor.previousElementSibling)
    ) {
      anchor = anchor.previousElementSibling;
    }
    return anchor;
  };

  const reattachDetachedGaps = () => {
    if (
      syncing ||
      mountedByRow.size === 0 ||
      editable.getAttribute('data-editor-pagination-measuring') === 'true'
    ) {
      return;
    }
    syncing = true;
    try {
      for (const [rowEl, entry] of mountedByRow) {
        const parent = rowEl.parentNode;
        if (!parent || !rowEl.isConnected) continue;
        const anchor = resolveGapAnchor(rowEl);
        if (
          !entry.gapRow.isConnected ||
          entry.gapRow.parentNode !== parent ||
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

  const observedParents = new Set<Node>();
  const parentObserver =
    typeof MutationObserver !== 'undefined'
      ? new MutationObserver(() => {
          reattachDetachedGaps();
        })
      : null;

  const syncParentObservers = () => {
    if (!parentObserver) return;
    const needed = new Set<Node>();
    for (const rowEl of mountedByRow.keys()) {
      if (rowEl.parentNode && rowEl.isConnected) {
        needed.add(rowEl.parentNode);
      }
    }
    if (needed.size === 0) {
      if (observedParents.size > 0) {
        parentObserver.disconnect();
        observedParents.clear();
      }
      return;
    }
    let needsReset = false;
    for (const prev of observedParents) {
      if (!needed.has(prev)) {
        needsReset = true;
        break;
      }
    }
    if (needsReset) {
      parentObserver.disconnect();
      observedParents.clear();
    }
    for (const parent of needed) {
      if (!observedParents.has(parent)) {
        parentObserver.observe(parent, { childList: true });
        observedParents.add(parent);
      }
    }
  };

  const removeForRow = (rowEl: HTMLTableRowElement): boolean => {
    const existing = mountedByRow.get(rowEl);
    if (!existing) return false;
    syncing = true;
    try {
      existing.gapRow.remove();
      if (
        rowEl.getAttribute('data-editor-page-break-start-native') === 'true'
      ) {
        rowEl.removeAttribute('data-editor-page-break-start');
        rowEl.removeAttribute('data-editor-page-break-start-native');
      }
      mountedByRow.delete(rowEl);
    } finally {
      syncing = false;
    }
    return true;
  };

  const unsubSubscribed = rowBreakStore.onKeySubscribed((key) => {
    let removed = false;
    for (const rowEl of Array.from(mountedByRow.keys())) {
      if (
        rowEl.getAttribute('data-editor-node-key') === key &&
        removeForRow(rowEl)
      ) {
        removed = true;
      }
    }
    if (removed) syncParentObservers();
  });

  const clearAll = () => {
    for (const rowEl of Array.from(mountedByRow.keys())) {
      removeForRow(rowEl);
    }
    syncParentObservers();
  };

  return {
    clearAll,
    dispose: () => {
      unsubSubscribed();
      clearAll();
      parentObserver?.disconnect();
      observedParents.clear();
    },
    sync: (nextBreaks) => {
      let changed = false;
      const desired = new Map<HTMLTableRowElement, number>();

      if (nextBreaks.size > 0) {
        const rows = editable.querySelectorAll<HTMLTableRowElement>(
          'tr[data-editor-node-key]'
        );
        for (const rowEl of rows) {
          const key = rowEl.getAttribute('data-editor-node-key');
          if (!key) continue;
          const height = nextBreaks.get(key) ?? 0;
          if (height > 0.5 && !rowBreakStore.hasSubscribers(key)) {
            desired.set(rowEl, height);
          }
        }
      }

      syncing = true;
      try {
        for (const rowEl of Array.from(mountedByRow.keys())) {
          if (
            (!desired.has(rowEl) || !rowEl.isConnected) &&
            removeForRow(rowEl)
          ) {
            changed = true;
          }
        }

        const doc = editable.ownerDocument;
        for (const [rowEl, height] of desired) {
          const parent = rowEl.parentNode;
          if (!parent) continue;

          const anchor = resolveGapAnchor(rowEl);
          const existing = mountedByRow.get(rowEl);
          const heightPx = `${height}px`;

          if (existing) {
            if (Math.abs(existing.height - height) > 0.5) {
              existing.gapRow.style.height = heightPx;
              const cell = existing.gapRow
                .firstElementChild as HTMLElement | null;
              if (cell) cell.style.height = heightPx;
              existing.height = height;
              changed = true;
            }
            if (
              !existing.gapRow.isConnected ||
              existing.gapRow.parentNode !== parent ||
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
            gapRow.style.height = heightPx;
            gapRow.style.pointerEvents = 'none';
            gapCell.setAttribute('aria-hidden', 'true');
            gapCell.style.height = heightPx;
            gapCell.style.padding = '0';
            gapCell.style.border = '0';
            gapCell.style.background = 'transparent';
            gapCell.style.boxShadow = 'none';
            gapCell.style.pointerEvents = 'none';
            gapRow.append(gapCell);
            anchor.before(gapRow);
            mountedByRow.set(rowEl, { gapRow, height });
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

      syncParentObservers();
      return changed;
    },
  };
}
