import type { Doc, NodeKey } from '../../model/types';
import { tableNode } from './bridge';
import { canonicalStringify } from './canonical';
import type { Roles } from './grid-plan';
import {
  cellKinds,
  gridOf,
  plainWidth,
  type Cell,
  type Grid,
} from './rectangular';
import {
  type ElementJSON,
  type Tree,
  childBy,
  contentOf,
  eachChild,
  elementId,
} from './tree';

type TableReader = Pick<Doc, 'node' | 'byId'>;

function tableView(doc: TableReader, key: NodeKey) {
  const entry = doc.node(key);
  if (!entry?.value.children || !entry.value.id) return null;
  const { root, pos: at } = entry.at;
  return {
    at,
    root,
    node: entry.value as ElementJSON,
    keyOf(id: string) {
      const cell = doc.byId(id, root);
      if (!cell) throw new RangeError('Unknown cell');
      return cell;
    },
  };
}

/** Where the cells of a table without spans are. It needs no layout, so it reads a changed row and nothing else. */
export function plainGrid(doc: TableReader, table: NodeKey, roles: Roles) {
  const found = tableNode(doc, table);
  const rows = (found?.node.children ?? []) as readonly ElementJSON[];
  const columns = rows[0] ? plainWidth(rows[0]) : 0;
  if (
    !found ||
    columns < 1 ||
    !rows.every(
      (row) =>
        row.type === roles.row &&
        plainWidth(row) === columns &&
        cellKinds(row).every((kind) => roles.cells.includes(kind))
    )
  ) {
    return null;
  }
  return {
    rows: rows.length,
    columns,
    cell(row: number, column: number) {
      const cell = rows[row]?.children?.[column] as ElementJSON | undefined;
      return cell
        ? {
            key: found.keyOf(elementId(cell)),
            column,
            row,
            colSpan: 1,
            rowSpan: 1,
          }
        : null;
    },
  };
}
/** Some columns of a table without spans, and how many it has. */
export type Columns = readonly [from: number, to: number, width: number];
/** Every row of a table without spans, with the cells of some columns only. */
function columnsOf(
  content: Tree,
  start: number,
  [from, to, width]: Columns
): Grid {
  const slots: Cell[][] = [];
  const rows: Array<Grid['rows'][number]> = [];
  eachChild(content, 0, content.size, (child, at) => {
    const node = child as ElementJSON;
    const row = rows.length;
    const own: Cell[] = [];
    const cells: Cell[] = [];
    for (let i = Math.max(from, 0); i < Math.min(to, width);) {
      const hit = childBy(contentOf(node), i);
      const cell = {
        node: hit.node as ElementJSON,
        start: start + at + 1 + hit.start,
        row,
        column: i,
        width: 1,
        height: 1,
      };
      own[i] = cell;
      cells.push(cell);
      i += 1;
    }
    slots.push(own);
    rows.push({ node, start: start + at, cells });
  });
  return { rows, slots, width, overlaps: [], overflows: [] };
}
export function locate(
  doc: TableReader,
  table: NodeKey,
  roles: Roles,
  only?: Columns
) {
  const native = tableNode(doc, table);
  const found = native ?? tableView(doc, table);
  if (!found) return null;
  const content = contentOf(found.node);
  const limit = Math.max(
    1,
    Math.min(1000, Math.floor(250_000 / content.count))
  );
  const grid = only
    ? columnsOf(content, found.at + 1, only)
    : gridOf(
        content,
        found.at + 1,
        native
          ? undefined
          : (slots, start, width) => {
              let n = 0;
              while (n < width && start + n < limit && !slots[start + n]) {
                n += 1;
              }
              return n;
            }
      );
  const keys = new Map<NodeKey, Cell>();
  for (const row of grid.rows) {
    if (row.node.type !== roles.row) return null;
    for (const cell of row.cells) {
      if (!roles.cells.includes(cell.node.type)) return null;
      keys.set(found.keyOf(elementId(cell.node)), cell);
    }
  }
  let fingerprint: string | undefined;
  return {
    ...found,
    grid,
    keys,
    get topology() {
      fingerprint ??= canonicalStringify(
        grid.rows.map(({ node, cells }) => [
          elementId(node),
          cells.map((c) => [
            elementId(c.node),
            c.node.type,
            c.column,
            c.width,
            c.height,
          ]),
        ])
      );
      return fingerprint;
    },
  };
}
