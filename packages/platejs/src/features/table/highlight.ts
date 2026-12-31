// Marks what a selection covers in a table: its cells and their outer edges, a whole row, and the table. Styles read the
// marks. Each view has one writer, which runs after a commit and after a draw, so nothing has to watch the page for them.
import {
  type EditorState,
  isCollapsed,
  isElementNode,
  type NodeKey,
  span,
} from '../../core';
import type { MountedHost } from '../../core/mounted';
import { readTableSelectionInfo } from './queries';
import {
  findCellSlotInGrid,
  openTableGrid,
  type TableCellSlot,
} from './table-map';

type Marks = Readonly<Record<string, string>>;
interface Highlight {
  readonly table: NodeKey;
  readonly tableMarks: Marks;
  readonly cells: ReadonlyArray<
    Readonly<{ slot: TableCellSlot; marks: Marks }>
  >;
  /** Whether it is one whole row. */
  readonly isRow: boolean;
}
const ON = 'true';
const CARET = 'caret-color';
const ROW: Marks = { 'data-table-row-selected': ON };
const HIDDEN_CARET: Marks = { [CARET]: 'transparent' };

/** The sides of cells that have no other cell of the selection next to them. */
function edgesIn(slots: readonly TableCellSlot[]) {
  const taken = new Set<string>();
  for (const { row, rowSpan, col, colSpan } of slots) {
    for (let r = row; r < row + rowSpan; r += 1) {
      for (let c = col; c < col + colSpan; c += 1) taken.add(`${r}:${c}`);
    }
  }
  const isOpen = (count: number, at: (i: number) => string) =>
    Array.from({ length: count }, (_, i) => at(i)).some(
      (place) => !taken.has(place)
    );
  return ({ row, rowSpan, col, colSpan }: TableCellSlot) =>
    [
      isOpen(colSpan, (i) => `${row - 1}:${col + i}`) && 'top',
      isOpen(colSpan, (i) => `${row + rowSpan}:${col + i}`) && 'bottom',
      isOpen(rowSpan, (i) => `${row + i}:${col - 1}`) && 'start',
      isOpen(rowSpan, (i) => `${row + i}:${col + colSpan}`) && 'end',
    ]
      .filter(Boolean)
      .join(' ');
}

function highlightOf(state: EditorState): Highlight | null {
  const { selection } = state;
  if (
    !selection ||
    (selection.kind === 'text' && isCollapsed(selection.range))
  ) {
    return null;
  }
  const covered = readTableSelectionInfo(state);
  const grid = covered && openTableGrid(state, covered.tableKey);
  if (!covered || !grid) return null;
  const { bounds, cells, rectangular, tableKey } = covered;
  const isMany = cells.length > 1;
  if (!cells.length || (selection.kind === 'text' && !isMany)) return null;
  const isTable =
    selection.kind === 'node' &&
    selection.keys.every((key) => key === tableKey);
  const isOneRow = bounds.minRow === bounds.maxRow;
  const slots = cells.flatMap(([, key]) => findCellSlotInGrid(grid, key) ?? []);
  const edgesOf = edgesIn(slots);
  return {
    table: tableKey,
    tableMarks: {
      ...(isTable && { 'data-table-block-selected': ON }),
      ...(isMany && { 'data-table-expanded-selection': ON }),
      ...(isMany &&
        !isTable &&
        rectangular &&
        !isOneRow && { 'data-multi-row-selection': ON }),
    },
    cells: slots.map((slot) => {
      const edges = isTable ? '' : edgesOf(slot);
      return {
        slot,
        marks: {
          'data-table-cell-selected': ON,
          ...(selection.kind === 'grid' && {
            'data-editor-grid-cell-selected': ON,
          }),
          ...(edges && { 'data-table-cell-selection-edges': edges }),
        },
      };
    }),
    isRow:
      !isTable &&
      rectangular &&
      isOneRow &&
      bounds.minCol === 0 &&
      bounds.maxCol >= grid.columns - 1,
  };
}

type ClosestTarget = Parameters<MountedHost['closest']>[0];
interface HighlightEl extends NonNullable<ClosestTarget> {
  readonly localName?: string;
  readonly parentElement: HighlightEl | null;
  readonly parentNode: ClosestTarget;
  readonly style: {
    readonly caretColor: string;
    removeProperty(name: string): string;
    setProperty(name: string, value: string): void;
  };
  getAttribute(name: string): string | null;
  querySelector(selector: string): HighlightTableEl | null;
  querySelectorAll(selector: string): ArrayLike<ClosestTarget>;
  removeAttribute(name: string): void;
  setAttribute(name: string, value: string): void;
}

interface HighlightTableEl extends HighlightEl {
  readonly rows: ArrayLike<{
    readonly cells: ArrayLike<ClosestTarget>;
  }>;
}

function clear(
  el: HighlightEl,
  marks: Marks,
  ownedCaret: WeakSet<HighlightEl>,
  kept: Marks = {}
) {
  for (const name of Object.keys(marks)) {
    if (kept[name]) continue;
    if (name === CARET) {
      if (ownedCaret.has(el)) {
        el.style.removeProperty(name);
        ownedCaret.delete(el);
      }
    } else el.removeAttribute(name);
  }
}

/** Keeps the marks in a view in step with the selection. The result takes them away. */
export function highlightTableSelection(mounted: MountedHost): () => void {
  const { editor, root, view } = mounted;
  const closest = (target: ClosestTarget) =>
    mounted.closest(target) as readonly [NodeKey, HighlightEl] | null;
  let state: EditorState | undefined;
  let highlight: Highlight | null = null;
  let shown = new Map<HighlightEl, Marks>();
  const ownedCaret = new WeakSet<HighlightEl>();

  /** The element of a table. In another block only its first line has a place on the page to start from. */
  const tableOf = (key: NodeKey): HighlightEl | null => {
    const { doc } = editor;
    const at = doc.node(key)?.at;
    if (!at || at.root !== root) return null;
    let { pos } = at;
    for (const [, start, node] of doc.nodes(span(pos, doc.size(root), root))) {
      // What the table is inside of comes first.
      if (start.pos < pos) continue;
      if (start.pos > pos) break;
      const [on, offset = 0] = view.toDOM(start) ?? [];
      let hit = closest(on?.childNodes[offset] ?? on ?? null);
      while (hit && hit[0] !== key) hit = closest(hit[1].parentNode);
      if (hit) return hit[1];
      if (isElementNode(node)) pos += 1;
    }
    return null;
  };
  const find = () => {
    const found = new Map<HighlightEl, Marks>();
    const add = (el: HighlightEl | null | undefined, marks: Marks) => {
      if (el) found.set(el, { ...found.get(el), ...marks });
    };
    const table = highlight && tableOf(highlight.table);
    if (!highlight || !table) return found;
    add(table, highlight.tableMarks);
    const drawn =
      table.localName === 'table'
        ? (table as HighlightTableEl)
        : table.querySelector('table');
    const bodies = new Set<HighlightEl | null>();
    let all: ReadonlyMap<NodeKey, HighlightEl> | undefined;
    for (const { slot, marks } of highlight.cells) {
      const near = closest(drawn?.rows[slot.row]?.cells[slot.col] ?? null);
      let cell = near?.[0] === slot.key ? near[1] : undefined;
      if (!cell) {
        // A span before it, or a table drawn in parts, puts the cell in another place.
        all ??= new Map(
          Array.from(table.querySelectorAll('td, th'), closest).filter(
            (hit) => hit !== null
          )
        );
        cell = all.get(slot.key);
      }
      // On the table this would restyle every cell in it.
      add(cell, { ...marks, ...HIDDEN_CARET });
      const row = cell?.parentElement;
      if (!row) continue;
      if (highlight.isRow) add(closest(row)?.[1], ROW);
      bodies.add(row.parentElement);
    }
    // The browser keeps its caret in the text that had it last, which can be in a cell beside the selected ones.
    const tree = view.host.getRootNode() as Node & {
      getSelection?(): Selection | null;
    };
    const native =
      tree.getSelection?.() ?? view.host.ownerDocument.getSelection();
    let around = closest(native?.anchorNode ?? null);
    while (around) {
      const [, el] = around;
      const body = el.parentElement?.parentElement;
      if (body && bodies.has(body)) add(el, HIDDEN_CARET);
      around = closest(el.parentNode);
    }
    return found;
  };
  const show = () => {
    if (state !== editor.state) {
      ({ state } = editor);
      highlight = highlightOf(state);
    }
    if (!highlight && !shown.size) return;
    const found = find();
    for (const [el, marks] of shown) {
      clear(el, marks, ownedCaret, found.get(el));
    }
    for (const [el, marks] of found) {
      for (const [name, value] of Object.entries(marks)) {
        if (name === CARET) {
          if (!el.style.caretColor) {
            el.style.setProperty(name, value);
            ownedCaret.add(el);
          }
        } else if (el.getAttribute(name) !== value) {
          el.setAttribute(name, value);
        }
      }
    }
    shown = found;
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
    for (const [el, marks] of shown) clear(el, marks, ownedCaret);
  };
}
