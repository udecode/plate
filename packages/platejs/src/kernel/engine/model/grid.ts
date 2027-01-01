import type { Doc, NodeKey } from '../../model/types';
import { tableNode } from './bridge';
import { canonicalStringify } from './canonical';
import type { Roles } from './grid-plan';
import { type Cell, type Grid, gridOf, shapeOf } from './rectangular';
import {
  type ElementJSON,
  type Tree,
  childAt,
  childBy,
  contentOf,
  eachChild,
  elementId,
  typeBit,
} from './tree';

type TableReader = Pick<Doc, 'node' | 'byId'>;

const maskOf = (types: readonly string[]) =>
  types.reduce((mask, type) => mask | typeBit(type), 0n);
const fits = (content: Tree, roles: Roles) =>
  !(content.types & ~typeBit(roles.row)) &&
  !(shapeOf(content).types & ~maskOf(roles.cells));
/** Where an element is, when it is in the same root as a table. */
const placeOf = (
  doc: TableReader,
  key: NodeKey,
  { root }: NonNullable<ReturnType<typeof tableNode>>
) => {
  const found = tableNode(doc, key);
  return found && found.root === root ? found.at : 0;
};
/** Where the cells of a table without spans are. It needs no layout, so it reads a changed row and nothing else. */
export function plainGrid(doc: TableReader, table: NodeKey, roles: Roles) {
  const found = tableNode(doc, table);
  if (!found) return null;
  const { keyOf } = found;
  const content = contentOf(found.node);
  const columns = fits(content, roles) ? shapeOf(content).width : 0;
  if (columns < 1) return null;
  const rows = found.node.children as readonly ElementJSON[];
  function cell(row: number, column: number) {
    const own = rows[row]?.children?.[column];
    return own
      ? {
          key: keyOf(elementId(own)),
          column,
          row,
          colSpan: 1,
          rowSpan: 1,
        }
      : null;
  }
  return {
    rows: rows.length,
    columns,
    cell,
    find(key: NodeKey) {
      const pos = placeOf(doc, key, found) - found.at - 1;
      if (pos < 0 || pos >= content.size) return null;
      const row = childAt(content, pos);
      const inside = contentOf(row.node as ElementJSON);
      const { index } = childAt(inside, pos - row.start - 1);
      const own = cell(row.index, index);
      return own?.key === key ? own : null;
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
  return { rows, slots, width };
}
export function locate(
  doc: TableReader,
  table: NodeKey,
  roles: Roles,
  only?: Columns
) {
  const found = tableNode(doc, table);
  const content = found && contentOf(found.node);
  if (!content || !fits(content, roles)) return null;
  const grid = only
    ? columnsOf(content, found.at + 1, only)
    : gridOf(content, found.at + 1);
  let fingerprint: string | undefined;
  return {
    ...found,
    grid,
    find(key: NodeKey) {
      const pos = placeOf(doc, key, found);
      return grid.rows
        .findLast(({ start }) => start < pos)
        ?.cells.find(({ start }) => start === pos);
    },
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
