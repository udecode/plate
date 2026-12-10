import type { Editor as EditorType, NodeKey } from '../../index';
import type { DesiredTableMirrors } from './contracts';
import {
  isHeaderMirrorRow,
  isNativePageGapRow,
  isPageGapRow,
} from './table-breaks';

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

const sanitizeMirrorCell = (cell: HTMLTableCellElement) => {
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
};

const syncHeaderMirrorRow = (
  mirrorTr: HTMLTableRowElement,
  sourceTr: HTMLTableRowElement
) => {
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
    if (!(child instanceof HTMLTableCellElement)) continue;
    const clone = child.cloneNode(true) as HTMLTableCellElement;

    sanitizeMirrorCell(clone);
    clonedCells.push(clone);
  }

  mirrorTr.replaceChildren(...clonedCells);
};

const focusSourceHeaderRowCell = (
  editor: EditorType,
  editable: HTMLElement,
  sourceTr: HTMLTableRowElement,
  mirrorTr: HTMLTableRowElement,
  target: EventTarget | null
) => {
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

  editor.update((tx) => {
    const entry = tx.nodes.get(cellKey as NodeKey);

    if (!entry) return;
    const endPoint = tx.points.end(entry[1]);

    if (endPoint) {
      tx.selection.set({ anchor: endPoint, focus: endPoint });
    }
  });
  editable.focus();
  sourceCell.scrollIntoView?.({ block: 'nearest' });
};

export type TableHeaderMirrorManager = Readonly<{
  clearAll: () => void;
  reconcile: () => boolean;
  setDesired: (
    next: ReadonlyMap<HTMLTableElement, DesiredTableMirrors>
  ) => boolean;
}>;

export const createTableHeaderMirrorManager = (
  editor: EditorType,
  editable: HTMLElement
): TableHeaderMirrorManager => {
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
      if (editor.read.view.isReadOnly()) return;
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
    setDesired: (next) => {
      desiredTables = new Map(next);
      return reconcile();
    },
  };
};
