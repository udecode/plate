import type {
  Doc,
  Grid,
  GridPlan,
  NodeJSON,
  NodeKey,
  Point,
  Step,
  Transaction,
} from '../../model/types';
import { refuse } from './canonical';
import { columnCells, columnPlan } from './column-plan';
import { isInt } from './doc';
import { type Columns, locate, plainGrid } from './grid';
import type { Cell, Row } from './rectangular';
import { batch, snapshot } from './session';
import { elementId, sizeOf } from './tree';

export type Roles = Readonly<{
  row: string;
  cells: readonly string[];
  empty: () => NodeJSON;
}>;

const end = (item: Cell | Row) => item.start + sizeOf(item.node);
function boundary(row: Row, column: number) {
  return row.cells.find((cell) => cell.column >= column)?.start ?? end(row) - 1;
}
type Location = NonNullable<ReturnType<typeof locate>>;
const cellsOf = ({ grid }: Location) => grid.rows.flatMap((row) => row.cells);
function change(tx: Transaction, here: Location) {
  const { root } = here;
  const point = (pos: number): Point => ({
    pos,
    assoc: 1,
    ...(root !== undefined && { root }),
  });
  const span = (a: number, b: number) => ({
    anchor: point(a),
    focus: point(b),
  });
  const edits: Step[] = [];
  const resize = (cell: Cell, width: number, height: number) => {
    const set: Record<string, number> = {};
    const unset: string[] = [];
    for (const [key, value, old] of [
      [
        cell.node.colspan === undefined ? 'colSpan' : 'colspan',
        width,
        cell.width,
      ],
      [
        cell.node.rowspan === undefined ? 'rowSpan' : 'rowspan',
        height,
        cell.height,
      ],
    ] as const) {
      if (value === old) continue;
      if (value === 1) unset.push(key);
      else set[key] = value;
    }
    if (unset.length || Object.keys(set).length) {
      edits.push({ kind: 'props', at: point(cell.start), set, unset });
    }
  };
  function replace(from: number, to: number, children: readonly NodeJSON[]) {
    edits.push({
      kind: 'replace',
      fit: 'fit',
      range: span(from, to),
      insert: { openStart: 0, openEnd: 0, value: { children } },
    });
  }
  return {
    add: (pos: number, children: readonly NodeJSON[]) =>
      replace(pos, pos, children),
    remove: (item: Cell | Row) => replace(item.start, end(item), []),
    resize,
    move: (a: number, b: number, to: number) =>
      tx.step({ kind: 'move', range: span(a, b), to: point(to) }),
    finish(guard?: { element: string; plan: unknown }) {
      // Descending positions also make the receipt replayable as ordinary sequential edits.
      const at = (s: Step) =>
        'at' in s ? s.at.pos : 'range' in s ? s.range.anchor.pos : 0;
      batch(
        tx,
        edits.sort((a, b) => at(b) - at(a)),
        guard
      );
    },
  };
}

export function readGrid(
  doc: Pick<Doc, 'node' | 'byId'>,
  table: NodeKey,
  roles: Roles
): Grid {
  let found: Location | null = null;
  const initial = (): Location => {
    found ??= locate(doc, table, roles);
    if (!found) refuse('invalid-point', 'Invalid table');
    return found;
  };
  const laidOut = () => {
    const here = initial();
    const { grid } = here;
    const slot = (c?: Cell) =>
      c
        ? {
            key: here.keyOf(elementId(c.node)),
            column: c.column,
            row: c.row,
            colSpan: c.width,
            rowSpan: c.height,
          }
        : null;
    return {
      rows: grid.rows.length,
      columns: grid.width,
      cell: (row: number, column: number) => slot(grid.slots[row]?.[column]),
      find: (key: NodeKey) => slot(here.find(key)),
    };
  };
  const plain = plainGrid(doc, table, roles);
  const plan = (
    run: (
      tx: Transaction,
      here: Location,
      edits: ReturnType<typeof change>
    ) => void,
    only?: Columns
  ): GridPlan => ({
    table,
    get topology() {
      return initial().topology;
    },
    apply(tx: Transaction) {
      const now = tx.state.doc;
      const isOwn = now === doc;
      const live =
        isOwn && !only
          ? initial()
          : locate(now, table, roles, isOwn ? only : undefined);
      if (!live || (!isOwn && live.topology !== initial().topology)) {
        tx.refuse('stale-plan');
      }
      run(tx, live, change(tx, live));
    },
  });
  /** The cell that was asked for last, as it came and as its copy. */
  let blank: readonly [cell: NodeJSON, copy: NodeJSON] | undefined;
  const repeat = (n: number) =>
    Array.from({ length: n }, () => {
      const cell = roles.empty();
      if (blank?.[0] !== cell) blank = [cell, snapshot(cell)];
      return blank[1];
    });
  return {
    isPlain: !!plain,
    ...(plain ?? laidOut()),
    merge(first, last) {
      return plan((tx: Transaction, here, edits) => {
        const a = here.find(first);
        const b = here.find(last);
        if (!a || !b) tx.refuse('invalid-point');
        const left = Math.min(a.column, b.column);
        const right = Math.max(a.column + a.width, b.column + b.width);
        const top = Math.min(a.row, b.row);
        const bottom = Math.max(a.row + a.height, b.row + b.height);
        const lead = here.grid.slots[top]?.[left];
        if (!lead) tx.refuse('invalid-point');
        const selected = new Set<Cell>();
        for (let r = top; r < bottom; r++) {
          for (let c = left; c < right; c++) {
            const cell = here.grid.slots[r]?.[c];
            if (
              !cell ||
              cell.row < top ||
              cell.column < left ||
              cell.row + cell.height > bottom ||
              cell.column + cell.width > right
            ) {
              tx.refuse('partial-span');
            }
            if (cell !== lead) selected.add(cell);
          }
        }
        // Move the blocks before removing their cell shells. The moved tokens retain their identity.
        let dest = end(lead) - 1;
        for (const cell of selected) {
          const from = cell.start + 1;
          const to = end(cell) - 1;
          if (from < to) {
            edits.move(from, to, dest);
            dest += to - from;
          }
        }
        const now = locate(tx.state.doc, table, roles);
        if (!now) tx.refuse('stale-plan');
        const current = change(tx, now);
        const gone = new Set([...selected].map(({ node }) => elementId(node)));
        for (const cell of cellsOf(now)) {
          if (gone.has(elementId(cell.node))) current.remove(cell);
        }
        current.resize(lead, right - left, bottom - top);
        current.finish();
      });
    },
    split(key) {
      return plan((tx: Transaction, here, edits) => {
        const c = here.find(key);
        if (!c) tx.refuse('invalid-point');
        edits.resize(c, 1, 1);
        for (let { row } = c; row < c.row + c.height; row++) {
          const own = here.grid.rows[row];
          if (!own) tx.refuse('invalid-point');
          const n = c.width - (row === c.row ? 1 : 0);
          if (n) edits.add(boundary(own, c.column + c.width), repeat(n));
        }
        edits.finish();
      });
    },
    plan(axis, action, at, count, to) {
      const vertical = axis === 'row';
      const width = plain?.columns;
      // Rows come and go whole. A column that moves goes past others.
      const only: Columns | undefined =
        width === undefined || (!vertical && action === 'move')
          ? undefined
          : [at, vertical ? at : at + count, width];
      return plan((tx: Transaction, here, edits) => {
        const { grid } = here;
        const { rows, slots } = grid;
        const length = vertical ? rows.length : grid.width;
        const stop = at + count;
        const bad = (n: number, min: number, max = length) =>
          !isInt(n, min, max);
        if (
          bad(at, 0) ||
          bad(count, 1, Number.POSITIVE_INFINITY) ||
          (action !== 'insert' && stop > length)
        ) {
          tx.refuse('invalid-point');
        }
        const rowStart = (r: number) =>
          rows[r]?.start ?? here.at + sizeOf(here.node) - 1;
        if (action === 'move') {
          if (to === undefined || bad(to, 0) || (to > at && to < stop)) {
            tx.refuse('invalid-point');
          }
          if (to === at || to === stop) return;
          for (const cell of cellsOf(here)) {
            const from = vertical ? cell.row : cell.column;
            const until = from + (vertical ? cell.height : cell.width);
            if ([at, stop, to].some((i) => i > from && i < until)) {
              tx.refuse('partial-span');
            }
          }
          if (vertical) edits.move(rowStart(at), rowStart(stop), rowStart(to));
          else {
            for (const row of rows) {
              const start = boundary(row, at);
              const finish = boundary(row, stop);
              const dest = boundary(row, to);
              // Spans from above can take all the places between the two, and then the cells are already there.
              if (start < finish && dest !== start && dest !== finish) {
                edits.move(start, finish, dest);
              }
            }
          }
          return;
        }
        const crossing = new Set<Cell>();
        if (action === 'insert') {
          const across = vertical ? grid.width : rows.length;
          let space = across;
          for (let i = 0; i < across; i++) {
            const cell = vertical ? slots[at]?.[i] : slots[i]?.[at];
            if (cell && (vertical ? cell.row : cell.column) < at) {
              crossing.add(cell);
              space -= 1;
            } else if (!vertical) {
              const row = rows[i];
              if (row) edits.add(boundary(row, at), repeat(count));
            }
          }
          for (const c of crossing) {
            edits.resize(
              c,
              c.width + (vertical ? 0 : count),
              c.height + (vertical ? count : 0)
            );
          }
          if (vertical) {
            edits.add(
              rowStart(at),
              Array.from({ length: count }, () => ({
                type: roles.row,
                children: repeat(space),
              }))
            );
          }
          edits.finish();
          return;
        }
        if (count === length) tx.refuse('empty-grid');
        for (const cell of cellsOf(here)) {
          const from = vertical ? cell.row : cell.column;
          const span = vertical ? cell.height : cell.width;
          const overlap = Math.min(stop, from + span) - Math.max(at, from);
          if (overlap <= 0) continue;
          if (span === overlap) {
            if (!vertical) edits.remove(cell);
          } else {
            if (vertical && from >= at) tx.refuse('partial-span');
            edits.resize(
              cell,
              cell.width - (vertical ? 0 : overlap),
              cell.height - (vertical ? overlap : 0)
            );
          }
        }
        if (vertical) for (const row of rows.slice(at, stop)) edits.remove(row);
        const cells = vertical || count !== 1 ? [] : columnCells(grid, at);
        const named = cells[0];
        const guarded = tx.state.schema.rules.some(
          (r) => r.type === here.node.type && r.builtin === 'table-rect'
        );
        edits.finish(
          guarded && named
            ? { element: elementId(named.node), plan: columnPlan(cells, at) }
            : undefined
        );
      }, only);
    },
  };
}
