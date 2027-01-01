import {
  type TableElement,
  tableLockState,
  TableMap,
  type TableSelection,
  tableSelection,
  UNLOCKED_TABLE_LOCK_STATE,
} from '..';
import {
  blocksIn,
  byId,
  contributionFacet,
  type Editor,
  elementOf,
  facet,
  isElementNode,
  type NodeJSON,
  type NodeKey,
  point,
  type Point,
  type Reader,
  selectionOf,
  span,
} from '../../../core';
import { sameJson } from '../../../core/json';
import { type Mounted, mountsOf } from '../../../dom';
import { resolveTableBlock } from '../queries';
import { readStoredTableWidths } from '../table-map';

type TableBlock = NonNullable<ReturnType<typeof resolveTableBlock>>;

/** A table on the page, with the wrapper that its controls go into. */
export type TableDom = Readonly<{
  key: NodeKey;
  tableEl: HTMLTableElement;
  wrapperEl: HTMLDivElement;
}>;

/** The cell that a pointer is in. */
export const cellKeyOf = (target: EventTarget | null) =>
  (target instanceof Element &&
    (target
      .closest(':is(td, th)[data-editor-node-key]')
      ?.getAttribute('data-editor-node-key') as NodeKey | null)) ||
  null;

type Mark = Readonly<Record<'before' | 'change' | 'key' | 'kind', unknown>>;

const marksOf = (node: NodeJSON): readonly Mark[] => {
  const marks: unknown = Reflect.get(node, 'authored');
  return Array.isArray(marks) ? marks : [];
};

/** Whether suggestions hold the rows and columns of a table. Changes inside of a table that was itself inserted do not. */
export function isTableGridLocked(table: TableElement): boolean {
  const marks = marksOf(table);
  const own = new Set(
    marks.map(({ change, kind }) => kind === 'insert' && change)
  );
  const isHeld = (node: NodeJSON) =>
    marksOf(node).some(
      ({ change, kind }) => kind !== 'move' && !own.has(change)
    );
  return (
    marks.some(
      ({ change, kind }) =>
        kind === 'delete' || (kind === 'format' && !own.has(change))
    ) ||
    table.children.some(
      (row) => isElementNode(row) && [row, ...row.children].some(isHeld)
    )
  );
}

const areWidths = (widths: unknown, count: number): widths is number[] =>
  Array.isArray(widths) &&
  widths.length === count &&
  widths.every((width) => Number.isFinite(width) && width > 0);

/** The widths that a table shows, which are the ones from before a suggested resize until someone accepts it. */
export function displayTableWidths(
  editor: Editor,
  table: TableElement
): readonly number[] | undefined {
  const { width } = TableMap.get(table);
  const isBefore =
    readAuthoredViewState(editor).previewMode !== 'accepted' &&
    marksOf(table).find(
      ({ before, key, kind }) =>
        kind === 'format' &&
        (key === 'columnWidths' || key === 'colSizes') &&
        areWidths(before, width)
    );
  const widths = isBefore ? isBefore.before : readStoredTableWidths(table);
  return areWidths(widths, width) ? widths : undefined;
}

type ReadView = (editor: Editor) => Readonly<{ intent: string; mode: string }>;

/** What the authored plugin shows. It is optional, so its reader is found by name. */
export function readAuthoredViewState(editor: Editor) {
  const entry = facet(editor, contributionFacet).find(
    ({ id }) => id === 'authored.view'
  );
  const view = (entry?.value as ReadView | undefined)?.(editor);
  const previewMode = view && view.mode !== 'all' ? view.mode : null;
  return {
    authoredPreview: !!previewMode,
    previewMode,
    suggesting: !previewMode && view?.intent === 'propose',
  };
}

export const isRtlDomElement = (el: Element | null | undefined): boolean =>
  !!el &&
  el.ownerDocument.defaultView?.getComputedStyle(el).direction === 'rtl';

export function caretPointForKey(
  reader: Reader,
  key: NodeKey,
  end = false
): Point | null {
  const block = elementOf(reader, key);
  const texts =
    block && blocksIn(reader, span(block.start, block.end, block.root));
  const text = texts?.at(end ? -1 : 0);
  return text ? point(end ? text.end : text.start, text.root) : null;
}

/** The table with a key or the id of a saved document, or else the one around the selection. */
export function tableBlockOf(
  reader: Reader,
  nodeKey?: string | null
): TableBlock | null {
  if (nodeKey == null) return resolveTableBlock(reader);
  const key = elementOf(reader, nodeKey as NodeKey)
    ? (nodeKey as NodeKey)
    : byId(reader, nodeKey);
  const block = key && elementOf(reader, key);
  return block?.node.type === 'table' ? (block as TableBlock) : null;
}

/** Whether two versions of a table differ in nothing but the content of their cells. */
export function sameTableShape(
  a: NodeJSON | null,
  b: NodeJSON | null,
  depth = 0
): boolean {
  if (a === b || depth === 3) return true;
  if (!a || !b || !isElementNode(a) || !isElementNode(b)) return false;
  const { children: before, ...own } = a;
  const { children: after, ...other } = b;
  return (
    sameJson(own, other) &&
    (depth === 2 || before.length === after.length) &&
    before.every((child, i) => sameTableShape(child, after[i], depth + 1))
  );
}

export function readActiveTableSelection(
  editor: Editor
): TableSelection | null {
  try {
    return tableSelection(editor);
  } catch {
    // The selection still names cells that a commit took out.
    return null;
  }
}

/** What the document says about the table with the controls. */
export function readFacts(editor: Editor, key?: NodeKey) {
  const element = (key && tableBlockOf(editor, key)?.node) || null;
  const view = readActiveTableSelection(editor);
  const isOwn = view?.tableKey === key && view?.rectangular;
  const isMulti = !!isOwn && view.cells.length > 1;
  const selected = { column: -1, row: -1 };
  if (element && isOwn && (isMulti || selectionOf(editor)?.kind !== 'text')) {
    const { maxCol, maxRow, minCol, minRow } = view.bounds;
    const { height, width } = TableMap.get(element);
    const isTall = !minRow && maxRow === height - 1;
    const isWide = !minCol && maxCol === width - 1;
    if (isTall && minCol === maxCol) selected.column = minCol;
    if (isWide && minRow === maxRow) selected.row = minRow;
  }
  const locks = element
    ? tableLockState(editor, { at: key })
    : UNLOCKED_TABLE_LOCK_STATE;
  return {
    element,
    isLocked:
      editor.readOnly ||
      !element ||
      locks.tableLocked ||
      isTableGridLocked(element),
    isMulti,
    locks,
    selected,
    suggesting: readAuthoredViewState(editor).suggesting,
  };
}

export type TableFacts = ReturnType<typeof readFacts>;

/** The table on the page that a target lies in. */
export function tableDomOf(
  target: Element | null | undefined
): TableDom | null {
  const wrapperEl = target?.closest<HTMLDivElement>(
    '[data-table-wrapper="true"]'
  );
  const tableEl = wrapperEl?.querySelector<HTMLTableElement>(':scope > table');
  const key = wrapperEl
    ?.closest('[data-editor-node-key]')
    ?.getAttribute('data-editor-node-key') as NodeKey | null | undefined;
  return wrapperEl && tableEl && key ? { key, tableEl, wrapperEl } : null;
}

/** Whether a pane takes no edits. One pane of an editor can be read-only alone, and a preview of suggestions always is. */
export const isPaneFixed = ({ editor, host }: Mounted): boolean =>
  editor.readOnly ||
  host.ariaReadOnly === 'true' ||
  readAuthoredViewState(editor).authoredPreview;

/** The pane of each editor that had the focus last. A toolbar that takes the focus leaves it as it is. */
export const lastPanes = new WeakMap<Editor, Mounted>();

/** Whether a pane shows the controls for the selection. Of several that could, it is the one that had the focus. */
export function isSelectionPane(mounted: Mounted, key: NodeKey): boolean {
  const panes = [...mountsOf(mounted.editor)].filter(
    (pane) => !isPaneFixed(pane) && pane.view.elementOf(key)
  );
  const last = panes.find((pane) => pane === lastPanes.get(mounted.editor));
  return (last ?? panes.at(-1)) === mounted;
}

export function preserveTableEditorFocus(mounted: Mounted | null): void {
  if (!mounted) return;
  const { host, view } = mounted;
  if (!host.contains(host.ownerDocument.activeElement)) view.focus();
  view.flush();
}
