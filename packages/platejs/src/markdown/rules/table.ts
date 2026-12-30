import {
  type ElementNode,
  isElementNode,
  type NodeJSON as Descendant,
} from '../../core';
import type { IrNode } from '../types';
import { type RuleCollector, withPreservedProperties } from './codec';

const MAX_MERGED_EMPTY = 10_000;
const spanInt = (n: ElementNode, k: 'colSpan' | 'rowSpan') =>
  typeof n[k] === 'number' && Number.isInteger(n[k]) && n[k] > 1 ? n[k] : 1;

type Slot = Readonly<{ cellIndex: number; col: number; row: number }>;
const compileGrid = (rows: readonly ElementNode[]) => {
  if (
    !rows.some((r) =>
      r.children.some(
        (c) =>
          isElementNode(c) &&
          (spanInt(c, 'colSpan') > 1 || spanInt(c, 'rowSpan') > 1)
      )
    )
  ) {
    return null;
  }
  const slots: Array<Array<Slot | undefined>> = rows.map(() => []);
  let width = 0;
  let empty = 0;
  for (let r = 0; r < rows.length; r += 1) {
    let col = 0;
    for (const [cellIndex, cell] of rows[r].children.entries()) {
      if (!isElementNode(cell)) continue;
      while (slots[r][col]) col += 1;
      const [cs, rs] = [spanInt(cell, 'colSpan'), spanInt(cell, 'rowSpan')];
      const anchor: Slot = { cellIndex, col, row: r };
      for (let dr = 0; dr < rs && r + dr < rows.length; dr += 1) {
        for (let dc = 0; dc < cs; dc += 1) {
          if ((dr || dc) && (empty += 1) > MAX_MERGED_EMPTY) return 'too-large';
          slots[r + dr][col + dc] = anchor;
        }
      }
      width = Math.max(width, col + cs);
      col += cs;
    }
  }
  for (const row of slots) {
    for (let c = 0; c < width; c += 1) {
      if (!row[c] && (empty += 1) > MAX_MERGED_EMPTY) return 'too-large';
    }
  }
  return { slots, width };
};

export const addTableRules = ({ has, pushElement, typeOf }: RuleCollector) => {
  if (has('tableCell')) {
    pushElement(
      'tableCell',
      typeOf('tableCell') ?? 'tableCell',
      ['header', 'colSpan', 'rowSpan', 'background'],
      {
        encode: ({ encodeLine, node, path, preserve }) => {
          if (spanInt(node, 'colSpan') === 1) preserve('colSpan');
          if (spanInt(node, 'rowSpan') === 1) preserve('rowSpan');
          if ((path.at(-2) === 0) === (node.header === true)) {
            preserve('header');
          }
          return { children: encodeLine(node.children), type: 'tableCell' };
        },
      }
    );
  }
  if (has('tableRow')) {
    pushElement('tableRow', typeOf('tableRow') ?? 'tableRow', ['height'], {
      encode: ({ encode, node, refuse }) => {
        const children = encode(node.children);
        if (!children.every((c) => c.type === 'tableCell')) {
          throw new Error('Markdown table rows can only contain table cells.');
        }
        return children.length !== node.children.length
          ? refuse('Markdown table row contains a cell it cannot represent.')
          : { children, type: 'tableRow' };
      },
    });
  }
  if (!has('table')) return;
  const type = typeOf('table') ?? 'table';
  pushElement('table', type, ['colSizes'], {
    decode: ({ decodeLine, marks, node, registry, report, schema }) => {
      const [cellType, pType, rowType] = [
        registry.type('tableCell'),
        registry.type('paragraph'),
        registry.type('tableRow'),
      ];
      if (!cellType || !pType || !rowType) {
        throw new Error(
          'Table Markdown decoding requires table cells, table rows, and paragraphs.'
        );
      }
      const aligns = node.align ?? [];
      let omittedAlign = false;
      const applyAlign = (
        blocks: readonly Descendant[],
        col: number
      ): Descendant[] => {
        const align = aligns[col];
        if (align !== 'left' && align !== 'center' && align !== 'right') {
          return [...blocks];
        }
        return blocks.map((b) => {
          if (!isElementNode(b)) return b;
          if (
            !schema.property({
              key: 'textAlign',
              placement: 'element',
              type: b.type,
            })
          ) {
            omittedAlign = true;
            return b;
          }
          return b.textAlign === undefined ? { ...b, textAlign: align } : b;
        });
      };
      const width = Math.max(
        0,
        ...(node.children ?? []).map((r) => r.children?.length ?? 0)
      );
      const cell = (r: number, c: number, ch: readonly Descendant[]) => ({
        children: applyAlign(
          ch.length ? ch : [{ children: [{ text: '' }], type: pType }],
          c
        ),
        ...(r === 0 ? { header: true } : {}),
        type: cellType,
      });
      const rows = (node.children ?? []).map((row, r) => {
        const kids = row.children ?? [];
        return {
          children: Array.from(
            { length: Math.max(width, kids.length) },
            (_, c) =>
              cell(
                r,
                c,
                kids[c] ? decodeLine(kids[c].children ?? [], marks) : []
              )
          ),
          type: rowType,
        };
      });
      if (omittedAlign) {
        report({
          key: 'align',
          message:
            'Markdown table column alignment was omitted because the installed schema does not support textAlign on all column blocks.',
        });
      }
      return { children: rows, type };
    },
    encode: ({ encode, node, refuse }) => {
      const rows = node.children.filter(isElementNode);
      const grid = compileGrid(rows);
      if (grid === 'too-large') {
        return refuse(
          `Markdown table would need more than ${MAX_MERGED_EMPTY} empty cells to write its merged cells.`
        );
      }
      const cols = grid
        ? grid.width
        : Math.max(0, ...rows.map((r) => r.children.length));
      const align: Array<'center' | 'left' | 'right' | null> = Array.from(
        { length: cols },
        () => null
      );
      const preserved: ElementNode[] = [];
      for (let col = 0; col < cols; col += 1) {
        let uniform: 'center' | 'left' | 'right' | undefined;
        const blks: ElementNode[] = [];
        let ok = true;
        for (let r = 0; r < rows.length && ok; r += 1) {
          const s = grid?.slots[r]?.[col];
          const cell = grid
            ? s?.row === r && s.col === col
              ? rows[r].children[s.cellIndex]
              : undefined
            : rows[r].children[col];
          if (!cell) continue;
          if (!isElementNode(cell)) {
            ok = false;
            break;
          }
          for (const c of cell.children) {
            if (!isElementNode(c)) continue;
            const a = c.textAlign;
            if (
              (a !== 'left' && a !== 'center' && a !== 'right') ||
              (uniform !== undefined && uniform !== a)
            ) {
              ok = false;
              break;
            }
            uniform = a;
            blks.push(c);
          }
        }
        if (ok && uniform && blks.length) {
          align[col] = uniform;
          preserved.push(...blks);
        }
      }
      const children = withPreservedProperties(preserved, 'textAlign', () =>
        encode(node.children)
      );
      if (!children.every((c) => c.type === 'tableRow')) {
        throw new Error('Markdown tables can only contain table rows.');
      }
      if (children.length !== node.children.length) {
        return refuse('Markdown table contains a row it cannot represent.');
      }
      return {
        ...(align.some(Boolean) ? { align } : {}),
        children: grid
          ? children.map((row, r) => ({
              ...row,
              children: grid.slots[r].map((a, c): IrNode =>
                a?.row === r && a.col === c
                  ? (row.children?.[a.cellIndex] ?? {
                      children: [],
                      type: 'tableCell',
                    })
                  : { children: [], type: 'tableCell' }
              ),
            }))
          : children,
        type: 'table',
      };
    },
    node: 'table',
  });
};
