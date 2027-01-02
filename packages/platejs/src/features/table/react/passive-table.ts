import {
  countTableLeadingHeaderRows,
  resolveTableConfig,
  type TableElement,
  tableColumnWidths,
} from '..';
import { type Editor, hasPlugin, type NodeKey } from '../../../core';
import type { Mounted } from '../../../dom';
import {
  displayTableWidths,
  lastPanes,
  readAuthoredViewState,
  sameTableShape,
  tableBlockOf,
  tableDomOf,
} from './dom-utils';

const COLGROUP = ':scope > colgroup[data-table-passive-colgroup="true"]';

export const columnVariable = (index: number) => `--col-${index}-w`;

/**
 * Writes the widths of the columns into the `<colgroup>`, or takes it out without any. A preview reads them from
 * variables of the table, so a drag changes one variable for each move and renders nothing.
 */
export function paintTableColumns(
  tableEl: HTMLTableElement,
  element: TableElement,
  widths: readonly number[] | null | undefined,
  isPreview = false
): void {
  const { ownerDocument: doc, parentElement: wrapperEl, style } = tableEl;
  for (let i = 0; style.getPropertyValue(columnVariable(i)); i += 1) {
    style.removeProperty(columnVariable(i));
  }
  let colgroup = tableEl.querySelector(COLGROUP);
  if (!widths?.length) {
    colgroup?.remove();
    style.width = '';
    style.minWidth = '';
    wrapperEl?.removeAttribute('data-table-fit-width');
    return;
  }
  if (!colgroup) {
    colgroup = doc.createElement('colgroup');
    // A draw of the view leaves only what is both hidden and not editable.
    colgroup.setAttribute('aria-hidden', 'true');
    colgroup.setAttribute('contenteditable', 'false');
    colgroup.setAttribute('data-table-passive-colgroup', 'true');
    tableEl.prepend(colgroup);
  }
  if (colgroup.children.length !== widths.length) {
    colgroup.replaceChildren(...widths.map(() => doc.createElement('col')));
  }
  const sizes = widths.map((width, i) => {
    if (!isPreview) return `${width}px`;
    style.setProperty(columnVariable(i), `${width}px`);
    return `var(${columnVariable(i)})`;
  });
  for (const [i, col] of [...colgroup.children].entries()) {
    (col as HTMLElement).style.width = sizes[i];
  }
  const isWide = element.layout === 'wide' || element.layout === 'full';
  style.minWidth = isWide ? '100%' : '';
  style.width = isPreview
    ? `calc(${sizes.join(' + ')})`
    : `${widths.reduce((sum, width) => sum + width, 0)}px`;
  if (isWide) wrapperEl?.removeAttribute('data-table-fit-width');
  else wrapperEl?.setAttribute('data-table-fit-width', 'true');
}

/** Writes what the spec of a table cannot, from the document. */
export function syncTableDom(
  editor: Editor,
  tableEl: HTMLTableElement,
  element: TableElement
): void {
  const widths = displayTableWidths(editor, element);
  const isSized =
    hasPlugin(editor, 'table') &&
    typeof resolveTableConfig(editor).defaultTableWidth === 'number';
  paintTableColumns(
    tableEl,
    element,
    widths ?? (isSized ? tableColumnWidths(editor, element) : null)
  );
}

const mountListeners = new WeakMap<Editor, Set<() => void>>();

const notifyTableDom = (editor: Editor) => {
  for (const listener of mountListeners.get(editor) ?? []) listener();
};

/** Runs after each draw of a view, after React puts a table on the page, as another pane takes the focus, and on a thaw. */
export function subscribeTableDom(
  editor: Editor,
  mounted: Mounted | null,
  listener: (thaw?: Event) => void
): () => void {
  const listeners = mountListeners.get(editor) ?? new Set();
  mountListeners.set(editor, listeners);
  listeners.add(listener);
  const stop = mounted?.view.subscribe(() => listener());
  mounted?.host.addEventListener('editor-dom-freeze-change', listener);
  return () => {
    listeners.delete(listener);
    stop?.();
    mounted?.host.removeEventListener('editor-dom-freeze-change', listener);
  };
}

/** Sizes a table that a component renders, before the page paints it. Call it from the `ref` of the `<table>`. */
export function bindPassiveTableElement(
  editor: Editor,
  element: TableElement,
  tableEl: HTMLTableElement | null
): void {
  if (!tableEl) return;
  syncTableDom(editor, tableEl, element);
  notifyTableDom(editor);
}

/** Syncs the tables in a view with the document, each one when its shape changed. */
export function syncTables(mounted: Mounted): () => void {
  const { editor, host, view } = mounted;
  const synced = new WeakMap<
    HTMLTableElement,
    Readonly<{ element: TableElement; key: NodeKey; mode: string | null }>
  >();
  // The list is live, so the page is not searched again for each draw.
  const tables = host.getElementsByTagName('table');
  const sync = (thaw?: Event) => {
    const mode = readAuthoredViewState(editor).previewMode;
    for (const tableEl of tables) {
      if (tableEl.dataset.tablePassive !== 'true') continue;
      const last = synced.get(tableEl);
      const key = last?.key ?? tableDomOf(tableEl)?.key;
      const element = tableBlockOf(editor, key ?? '')?.node;
      if (!key || !element) {
        synced.delete(tableEl);
        continue;
      }
      const isSame =
        last?.mode === mode && sameTableShape(last.element, element);
      // Set first, because a pinned header draws again.
      synced.set(tableEl, { element, key, mode });
      if (isSame && !thaw) continue;
      syncTableDom(editor, tableEl, element);
      const { tBodies, tHead } = tableEl;
      if (!tHead) continue;
      // The header rows that repeat on each page go into the `<thead>`, which printing and paging read.
      const to = countTableLeadingHeaderRows(element);
      view.slice(tBodies[0], [{ from: 0, host: tHead, to }]);
    }
  };
  const onFocus = () => {
    if (lastPanes.get(editor) === mounted) return;
    lastPanes.set(editor, mounted);
    notifyTableDom(editor);
  };
  sync();
  host.addEventListener('focusin', onFocus);
  const stop = subscribeTableDom(editor, mounted, sync);
  return () => {
    stop();
    host.removeEventListener('focusin', onFocus);
    if (lastPanes.get(editor) === mounted) lastPanes.delete(editor);
  };
}
