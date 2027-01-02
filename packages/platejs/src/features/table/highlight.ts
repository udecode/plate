// Marks what a selection covers in a table: its cells and their outer edges, a whole row, and the table. Styles read the
// marks. Each view has one writer, which runs after a commit and after a draw, so nothing has to watch the page for them.
import { type EditorState, isCollapsed, type NodeKey } from '../../core';
import type { MountedHost } from '../../core/mounted';
import { type TableCellSlot, range } from '../../kernel/model/table';
import { areaAt, rowAt } from './queries';

type Part = HTMLTableCellElement | HTMLTableElement | HTMLTableRowElement;
/** Attributes, and whether the caret hides. One without a value is not there. */
type Marks = Readonly<Record<string, string | false>>;
const ON = 'true';
const CARET = 'caret-color';
const HIDDEN_CARET: Marks = { [CARET]: 'transparent' };
/** The name of each side of a cell, and the way to the next row and column there. */
const SIDES = [
  ['top', -1, 0],
  ['bottom', 1, 0],
  ['start', 0, -1],
  ['end', 0, 1],
] as const;
/** The marks of each element, with those of the table first. */
function marksIn(state: EditorState): ReadonlyMap<NodeKey, Marks> | null {
  const { selection } = state;
  const isText = selection?.kind === 'text';
  if (!selection || (isText && isCollapsed(selection.range))) return null;
  const area = areaAt(state);
  if (!area) return null;
  const { bounds, grid, rectangular, slots, table } = area;
  const isMany = slots.length > 1;
  if (isText && !isMany) return null;
  const isTable =
    selection.kind === 'node' &&
    selection.keys.every((key) => key === table.key);
  const isOneRow = bounds.minRow === bounds.maxRow;
  const isWide = bounds.minCol === 0 && bounds.maxCol === grid.columns - 1;
  const isTall = isMany && !isTable && rectangular && !isOneRow;
  const own = {
    'data-multi-row-selection': isTall && ON,
    'data-table-block-selected': isTable && ON,
    'data-table-expanded-selection': isMany && ON,
  };
  const marks = new Map<NodeKey, Marks>([[table.key, own]]);
  if (!isTable && rectangular && isOneRow && isWide) {
    const row = rowAt(state, table, bounds.minRow);
    if (row) marks.set(row.key, { 'data-table-row-selected': ON });
  }
  const keys = new Set(slots.map(({ key }) => key));
  const isOutside = (row: number, col: number) => {
    const cell = grid.cell(row, col);
    return !cell || !keys.has(cell.key);
  };
  /** The sides of a cell that have no other cell of the selection next to them. */
  const edgesOf = ({ col, colSpan, row, rowSpan }: TableCellSlot) =>
    SIDES.filter(([, down, right]) =>
      range(row, row + rowSpan - 1).some((r) =>
        range(col, col + colSpan - 1).some((c) =>
          isOutside(r + down, c + right)
        )
      )
    ).map(([side]) => side);
  for (const slot of slots) {
    marks.set(slot.key, {
      'data-editor-grid-cell-selected': selection.kind === 'grid' && ON,
      'data-table-cell-selected': ON,
      'data-table-cell-selection-edges': !isTable && edgesOf(slot).join(' '),
      // On the table this would restyle every cell in it.
      ...HIDDEN_CARET,
    });
  }
  return marks;
}
/**
 * Each row is a layer of its own, so a browser has the rows to put in order and not every cell. What hangs out of a row
 * shows over the next ones while the pointer or the focus is in it. A view draws all rows in the body, also the first.
 */
const ROWS = `@layer platejs {
  [data-editor-root] :is([data-table-scroll], table[data-editor-node]) { isolation: isolate }
  [data-editor-root] tr[data-editor-node] { position: relative; z-index: 0 }
  [data-editor-root] tr:hover { z-index: 1 }
  [data-editor-root] tr:focus-within { z-index: 2 }
  [data-editor-root] [data-table-sticky-header=true] thead > tr { z-index: 3 }
  @media screen { [data-table-sticky-header=true] [data-editor-repeat-header-rows]:not([data-editor-paged=true] *) > :is(tbody:first-child, colgroup + tbody) > tr:first-child { background: var(--background, Canvas); position: sticky; top: 0; z-index: 3 } }
}`;
const styled = new WeakSet<Node>();
function styleRows(host: Node): void {
  const doc = host.ownerDocument;
  const tree = host.getRootNode() as Document;
  const root = tree.adoptedStyleSheets ? tree : doc;
  const Sheet = doc?.defaultView?.CSSStyleSheet;
  if (!root || !Sheet?.prototype.replaceSync || styled.has(root)) return;
  const sheet = new Sheet();
  sheet.replaceSync(ROWS);
  root.adoptedStyleSheets = [...root.adoptedStyleSheets, sheet];
  styled.add(root);
}
/** Keeps the marks in a view in step with the selection. The result takes them away. */
export function highlightTableSelection(mounted: MountedHost): () => void {
  const { editor, view } = mounted;
  styleRows(view.host);
  const hidden = new WeakSet<Part>();
  let marks: ReadonlyMap<NodeKey, Marks> | null = null;
  let shown = new Map<Part, Marks>();
  let state: EditorState | undefined;

  const find = () => {
    const found = new Map<Part, Marks>();
    for (const [key, own] of marks ?? []) {
      const el = view.elementOf(key) as Part | null;
      if (el) found.set(el, own);
    }
    // The browser keeps its caret in the text that had it last, which can be in a cell beside the selected ones.
    const drawn = [...found.keys()].at(-1)?.closest('table');
    const tree = view.host.getRootNode() as Document;
    const native =
      tree.getSelection?.() ?? view.host.ownerDocument.getSelection();
    let el = native?.anchorNode as Part | null | undefined;
    const isBeside = (cell: Part) =>
      /^t[dh]$/.test(cell.localName) && cell.closest('table') === drawn;
    while (el && !isBeside(el)) el = el.parentElement as Part | null;
    if (el && !found.has(el)) found.set(el, HIDDEN_CARET);
    return found;
  };
  /** Writes one mark, or takes it away. A caret color that a style already gives a cell stays. */
  const write = (el: Part, name: string, value?: string | false) => {
    if (name !== CARET) {
      if (!value) el.removeAttribute(name);
      else if (el.getAttribute(name) !== value) el.setAttribute(name, value);
    } else if (!value) {
      if (hidden.delete(el)) el.style.removeProperty(name);
    } else if (!el.style.caretColor) {
      el.style.setProperty(name, value);
      hidden.add(el);
    }
  };
  const put = (next: Map<Part, Marks>) => {
    for (const [el, own] of shown) {
      const kept = next.get(el);
      for (const name of Object.keys(own)) if (!kept?.[name]) write(el, name);
    }
    for (const [el, own] of next) {
      for (const [name, value] of Object.entries(own)) write(el, name, value);
    }
    shown = next;
  };
  const show = () => {
    if (state !== editor.state) {
      ({ state } = editor);
      marks = marksIn(state);
    }
    if (marks || shown.size) put(find());
  };

  const stops = [
    editor.subscribe(({ after, before }) => {
      if (after.selection !== before.selection) show();
    }),
    view.subscribe(show),
  ];
  show();
  return () => {
    for (const stop of stops) stop();
    put(new Map());
  };
}
