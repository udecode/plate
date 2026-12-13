/**
 * Zero-baseline formal invariant checker for `#23 structured-multirange-and-grid-selection`:
 *   1. `MultiRangeSelection` canonicalization (sorting, touching/overlap merge,
 *      primary direction preservation, 1-range collapse, JSON round-trip) and
 *      reverse-order document algebra (`insert`, `delete`, `marks`).
 *   2. 2D `GridCellSelection` occupancy, bounded fixed-point span closure,
 *      non-row AST index preservation, nested tables, ID-less docs, colliding
 *      spans, named roots, and 5,000-row table O(1) layout-cache work count.
 *   3. Pure-JSON, snapshot-free `SelectionBookmark` capture, serialization,
 *      V4 CRDT / `#3` branch / `#14` history transform mapping, `fill.*` ID
 *      exclusion, unbound-change `options.base` requirement, marked-leaf
 *      affinity, and partial-deletion clamping across all 4 selection arms.
 *   4. Calibration must-fail tests against independent reference oracles.
 *
 * Run:
 *   pnpm check:structured-selection-invariants
 *   pnpm check:structured-selection-invariants --light
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import nodePath from 'node:path';
import { fileURLToPath } from 'node:url';

import fc from 'fast-check';

import {
  createBranch,
  createEditor,
  createEditorView,
  createSelectionBookmark,
  definePlugin,
  DocumentChange,
  type EditorDocumentValue,
  type EditorSelection,
  isSelectionBookmark,
  mapSelectionBookmark,
  PathApi,
  PointApi,
  property,
  type Range,
  RangeApi,
  resolveSelectionBookmark,
  schema,
  SelectionApi,
} from '../src';
import {
  resolveGridSelectionInValue,
  resolveGridSelectionInWindow,
} from '../src/core/grid-selection';
import { getCompiledEditorSchema } from '../src/core/plugin-registry';
import { createDOMCoverageSession } from '../src/dom/plugin/dom-coverage';
import { History, history } from '../src/history';
import {
  extractSelectionCellsForGrid,
  readEditorRowTracks,
  registerGridCoverageBoundaries,
} from '../src/react/virtualized/grid-window-helpers.internal';
import { assertCalibration, assertReached } from './oracle-assertions';

const isLight = process.argv.includes('--light');
const seedArg = process.argv.find((arg) => arg.startsWith('--seed='));
const seed = seedArg
  ? Number.parseInt(seedArg.slice('--seed='.length), 10)
  : 20_261_206;

const reached = new Set<string>();
const markReached = (label: string): void => {
  reached.add(label);
};

// Shared grid schema plugin matching Plate's structure declaration.
const StructuredSelectionSchemaPlugin = definePlugin(
  'structured-selection-schema',
  {
    schema: {
      elements: {
        badge: {
          content: schema.content.text({ default: 'text', min: 1 }),
          inline: true,
        },
        caption: schema.element.textBlock(),
        p: schema.element.textBlock(),
        root_host: schema.element.textBlock(),
        table: {
          content: schema.content.types(['caption', 'tr'], {
            default: { type: 'tr' },
            min: 1,
          }),
          structure: {
            kind: 'grid',
            role: 'grid',
          },
        },
        td: {
          content: schema.content.types(['p', 'table'], {
            default: { type: 'p' },
            min: 1,
          }),
          properties: {
            colSpan: property.number(),
            rowSpan: property.number(),
          },
          structure: {
            columnSpan: 'colSpan',
            kind: 'grid',
            role: 'cell',
            rowSpan: 'rowSpan',
          },
        },
        tr: {
          content: schema.content.types(['td'], {
            default: { type: 'td' },
            min: 1,
          }),
          structure: {
            kind: 'grid',
            role: 'row',
          },
        },
      },
      properties: [
        schema.textProperty('bold', property.boolean()),
        schema.textProperty('italic', property.boolean()),
      ],
      root: schema.content.openBlocks({ default: { type: 'p' } }),
      roots: {
        notes: schema.content.openBlocks({ default: { type: 'p' } }),
      },
    },
  }
);

const BASE_PLUGINS = [StructuredSelectionSchemaPlugin] as const;

const cellNode = (
  text: string,
  opts?: Readonly<{ colSpan?: number; id?: string; rowSpan?: number }>
) => ({
  ...(opts?.id ? { id: opts.id } : {}),
  ...(opts?.colSpan && opts.colSpan > 1 ? { colSpan: opts.colSpan } : {}),
  ...(opts?.rowSpan && opts.rowSpan > 1 ? { rowSpan: opts.rowSpan } : {}),
  children: [{ children: [{ text }], type: 'p' }],
  type: 'td',
});

const rowNode = (cells: Array<ReturnType<typeof cellNode>>, id?: string) => ({
  ...(id ? { id } : {}),
  children: cells,
  type: 'tr',
});

const tableNode = (children: Array<Record<string, unknown>>, id?: string) => ({
  ...(id ? { id } : {}),
  children,
  type: 'table',
});

const makeParagraphsDoc = (
  lines: readonly string[],
  withIds = true
): EditorDocumentValue => ({
  children: lines.map((text, index) => ({
    ...(withIds ? { id: `p-${index}` } : {}),
    children: [{ text }],
    type: 'p',
  })),
});

const readBlockTexts = (
  editor: ReturnType<typeof createEditor>,
  root?: string
): string[] => {
  const value = editor.read.value();
  const nodes = root ? (value.roots?.[root] ?? []) : value.children;

  return nodes.map((node) =>
    'children' in node
      ? (node.children as ReadonlyArray<{ text?: string }>)
          .map((child) => child.text ?? '')
          .join('')
      : ''
  );
};

// Law 1: MultiRangeSelection canonicalization + reverse-order editing algebra

type OracleSpan = {
  backward: boolean;
  block: number;
  end: number;
  isPrimary: boolean;
  start: number;
};

const oracleCanonicalizeMultiRange = (
  rawRanges: readonly Range[],
  primaryIndex: number
): EditorSelection => {
  assert.ok(rawRanges.length > 0, 'Oracle requires >= 1 range');
  const clampedPrimary = Math.max(
    0,
    Math.min(rawRanges.length - 1, primaryIndex)
  );
  const items: OracleSpan[] = rawRanges.map((range, index) => {
    const backward = PointApi.compare(range.anchor, range.focus) > 0;
    const [startPt, endPt] = RangeApi.edges(range);

    assert.equal(startPt.path[0], endPt.path[0], 'Single-block oracle spans');
    return {
      backward,
      block: startPt.path[0],
      end: endPt.offset,
      isPrimary: index === clampedPrimary,
      start: startPt.offset,
    };
  });

  items.sort((a, b) => {
    if (a.block !== b.block) return a.block - b.block;
    if (a.start !== b.start) return a.start - b.start;
    if (a.end !== b.end) return a.end - b.end;
    return 0;
  });

  const merged: OracleSpan[] = [];
  for (const item of items) {
    const prev = merged.at(-1);
    if (prev && prev.block === item.block && prev.end >= item.start) {
      const nextEnd = Math.max(prev.end, item.end);
      const nextPrimary = prev.isPrimary || item.isPrimary;
      const nextBackward = item.isPrimary
        ? item.backward
        : prev.isPrimary
          ? prev.backward
          : prev.backward;
      merged[merged.length - 1] = {
        backward: nextBackward,
        block: prev.block,
        end: nextEnd,
        isPrimary: nextPrimary,
        start: prev.start,
      };
    } else {
      merged.push(item);
    }
  }

  const toRange = (span: OracleSpan): Range => {
    const start = { offset: span.start, path: [span.block, 0] };
    const end = { offset: span.end, path: [span.block, 0] };
    return span.backward
      ? { anchor: end, focus: start }
      : { anchor: start, focus: end };
  };

  if (merged.length === 1) {
    return SelectionApi.text(toRange(merged[0]));
  }

  const outPrimary = merged.findIndex((item) => item.isPrimary);
  return {
    kind: 'multi-range',
    primaryIndex: Math.max(outPrimary, 0),
    ranges: merged.map(toRange) as [Range, Range, ...Range[]],
  };
};

const assertMultiRangeMatchesOracle = (
  lawId: string,
  actual: EditorSelection,
  expected: EditorSelection
): void => {
  assert.deepEqual(
    actual,
    expected,
    `[${lawId}] MultiRangeSelection mismatch:\nactual=${JSON.stringify(actual)}\nexpected=${JSON.stringify(expected)}`
  );
};

const runLaw1MultiRange = (): void => {
  const runs = isLight ? 40 : 120;

  fc.assert(
    fc.property(
      fc.array(
        fc.record({
          backward: fc.boolean(),
          block: fc.integer({ max: 3, min: 0 }),
          o1: fc.integer({ max: 12, min: 0 }),
          o2: fc.integer({ max: 12, min: 0 }),
        }),
        { maxLength: 6, minLength: 1 }
      ),
      fc.integer({ max: 5, min: 0 }),
      (specs, rawPrimary) => {
        const primaryIndex = rawPrimary % specs.length;
        const ranges: Range[] = specs.map((spec) => {
          const s = Math.min(spec.o1, spec.o2);
          const e = Math.max(spec.o1, spec.o2);
          const start = { offset: s, path: [spec.block, 0] };
          const end = { offset: e, path: [spec.block, 0] };
          return spec.backward
            ? { anchor: end, focus: start }
            : { anchor: start, focus: end };
        });

        const expected = oracleCanonicalizeMultiRange(ranges, primaryIndex);
        const actual = SelectionApi.multiRange(ranges, { primaryIndex });

        assertMultiRangeMatchesOracle(
          'MULTI_RANGE_CANONICAL_AND_ALGEBRA',
          actual,
          expected
        );

        // JSON round-trip check
        const roundTripped = JSON.parse(JSON.stringify(actual));
        assert.ok(
          SelectionApi.isSelection(roundTripped),
          '[MULTI_RANGE_CANONICAL_AND_ALGEBRA] JSON round-trip failed SelectionApi.isSelection'
        );
        assert.deepEqual(roundTripped, actual);

        if (specs.length >= 2 && actual.kind === 'text') {
          markReached('multi-range:single-collapse');
        }
        if (actual.kind === 'multi-range') {
          markReached('multi-range:json-roundtrip');
          // Verify strict ascending disjoint invariant
          for (let i = 1; i < actual.ranges.length; i += 1) {
            const [, prevEnd] = RangeApi.edges(actual.ranges[i - 1]);
            const [currStart] = RangeApi.edges(actual.ranges[i]);
            assert.ok(
              PointApi.compare(prevEnd, currStart) < 0,
              '[MULTI_RANGE_CANONICAL_AND_ALGEBRA] Ranges must be strictly disjoint and ascending'
            );
          }
        }
      }
    ),
    { numRuns: runs, seed }
  );

  // Explicit deterministic witnesses for touching merge + primary direction priority
  const touching = SelectionApi.multiRange(
    [
      {
        anchor: { offset: 0, path: [0, 0] },
        focus: { offset: 3, path: [0, 0] },
      },
      {
        anchor: { offset: 6, path: [0, 0] },
        focus: { offset: 3, path: [0, 0] },
      },
    ],
    { primaryIndex: 1 }
  );
  assert.deepEqual(touching, {
    anchor: { offset: 6, path: [0, 0] },
    focus: { offset: 0, path: [0, 0] },
    kind: 'text',
  });
  markReached('multi-range:touching-merge');
  markReached('multi-range:primary-direction-wins');

  const overlapping = SelectionApi.multiRange(
    [
      {
        anchor: { offset: 1, path: [0, 0] },
        focus: { offset: 5, path: [0, 0] },
      },
      {
        anchor: { offset: 3, path: [0, 0] },
        focus: { offset: 7, path: [0, 0] },
      },
      {
        anchor: { offset: 0, path: [1, 0] },
        focus: { offset: 2, path: [1, 0] },
      },
    ],
    { primaryIndex: 0 }
  );
  assert.equal(overlapping.kind, 'multi-range');
  if (overlapping.kind === 'multi-range') {
    assert.equal(overlapping.ranges.length, 2);
    assert.deepEqual(overlapping.ranges[0], {
      anchor: { offset: 1, path: [0, 0] },
      focus: { offset: 7, path: [0, 0] },
    });
  }
  markReached('multi-range:overlapping-merge');

  // Reverse-order document algebra: insert, delete, toggleMark
  const editor = createEditor({
    initialValue: makeParagraphsDoc(['alpha beta', 'gamma delta', 'epsilon']),
    plugins: [...BASE_PLUGINS],
  });

  // Insert text simultaneously at 3 carets/ranges across blocks
  editor.update((tx) => {
    tx.selection.set(
      SelectionApi.multiRange([
        {
          anchor: { offset: 0, path: [0, 0] },
          focus: { offset: 5, path: [0, 0] },
        },
        {
          anchor: { offset: 6, path: [0, 0] },
          focus: { offset: 10, path: [0, 0] },
        },
        {
          anchor: { offset: 0, path: [1, 0] },
          focus: { offset: 5, path: [1, 0] },
        },
      ])
    );
  });
  editor.update((tx) => {
    tx.text.insert('X');
  });
  assert.deepEqual(readBlockTexts(editor), ['X X', 'X delta', 'epsilon']);
  markReached('multi-range:insert-text');

  // Reverse-order delete across 2 ranges
  editor.update((tx) => {
    tx.selection.set(
      SelectionApi.multiRange([
        {
          anchor: { offset: 0, path: [0, 0] },
          focus: { offset: 1, path: [0, 0] },
        },
        {
          anchor: { offset: 2, path: [1, 0] },
          focus: { offset: 7, path: [1, 0] },
        },
      ])
    );
  });
  editor.update((tx) => {
    tx.text.delete();
  });
  assert.deepEqual(readBlockTexts(editor), [' X', 'X ', 'epsilon']);
  markReached('multi-range:delete');

  // Reverse-order mark add / toggle / remove across 2 ranges
  const markEditor = createEditor({
    initialValue: makeParagraphsDoc(['hello world', 'foo bar']),
    plugins: [...BASE_PLUGINS],
  });
  markEditor.update((tx) => {
    tx.selection.set(
      SelectionApi.multiRange([
        {
          anchor: { offset: 0, path: [0, 0] },
          focus: { offset: 5, path: [0, 0] },
        },
        {
          anchor: { offset: 4, path: [1, 0] },
          focus: { offset: 7, path: [1, 0] },
        },
      ])
    );
  });
  markEditor.update((tx) => {
    tx.marks.toggle('bold');
  });
  const afterToggleOn = markEditor.read.value().children;
  assert.deepEqual(afterToggleOn[0].children, [
    { bold: true, text: 'hello' },
    { text: ' world' },
  ]);
  assert.deepEqual(afterToggleOn[1].children, [
    { text: 'foo ' },
    { bold: true, text: 'bar' },
  ]);
  markEditor.update((tx) => {
    tx.marks.toggle('bold');
  });
  assert.deepEqual(markEditor.read.value().children[0].children, [
    { text: 'hello world' },
  ]);
  assert.deepEqual(markEditor.read.value().children[1].children, [
    { text: 'foo bar' },
  ]);
  markReached('multi-range:toggle-mark');
};

// Law 2: 2D GridCellSelection occupancy, bounded fixed-point closure, & O(1) cache

type OracleCell = Readonly<{
  col: number;
  colSpan: number;
  path: readonly number[];
  row: number;
  rowSpan: number;
}>;

const oracleResolveGridSelection = (
  table: { children: ReadonlyArray<Record<string, unknown>> },
  gridPath: readonly number[],
  anchorCellPath: readonly number[],
  focusCellPath: readonly number[]
): {
  bounds: { maxCol: number; maxRow: number; minCol: number; minRow: number };
  cellPaths: ReadonlyArray<readonly number[]>;
} | null => {
  const occupied = new Map<string, OracleCell>();
  const cells: OracleCell[] = [];
  const totalRows = table.children.filter(
    (child) => child.type === 'tr'
  ).length;
  let rowIndex = 0;

  for (let childIdx = 0; childIdx < table.children.length; childIdx += 1) {
    const child = table.children[childIdx];
    if (child.type !== 'tr') continue;
    const rowChildren =
      (child.children as ReadonlyArray<Record<string, unknown>>) ?? [];
    let colIndex = 0;

    for (let cellIdx = 0; cellIdx < rowChildren.length; cellIdx += 1) {
      const cell = rowChildren[cellIdx];
      if (cell.type !== 'td') continue;
      while (occupied.has(`${rowIndex}:${colIndex}`)) {
        colIndex += 1;
      }
      const rawRowSpan =
        typeof cell.rowSpan === 'number' && cell.rowSpan > 1 ? cell.rowSpan : 1;
      const rowSpan = Math.min(rawRowSpan, totalRows - rowIndex);
      const colSpan =
        typeof cell.colSpan === 'number' && cell.colSpan > 1 ? cell.colSpan : 1;
      const entry: OracleCell = {
        col: colIndex,
        colSpan,
        path: [...gridPath, childIdx, cellIdx],
        row: rowIndex,
        rowSpan,
      };
      cells.push(entry);
      for (let r = rowIndex; r < rowIndex + rowSpan; r += 1) {
        for (let c = colIndex; c < colIndex + colSpan; c += 1) {
          if (!occupied.has(`${r}:${c}`)) {
            occupied.set(`${r}:${c}`, entry);
          }
        }
      }
      colIndex += colSpan;
    }
    rowIndex += 1;
  }

  const findCell = (path: readonly number[]) =>
    cells.find((cell) => PathApi.equals(cell.path, path));
  const anchor = findCell(anchorCellPath);
  const focus = findCell(focusCellPath);
  if (!anchor || !focus) return null;

  let minRow = Math.min(anchor.row, focus.row);
  let maxRow = Math.max(
    anchor.row + anchor.rowSpan - 1,
    focus.row + focus.rowSpan - 1
  );
  let minCol = Math.min(anchor.col, focus.col);
  let maxCol = Math.max(
    anchor.col + anchor.colSpan - 1,
    focus.col + focus.colSpan - 1
  );

  // Brute-force fixed point over all cells intersecting [minRow..maxRow] x [minCol..maxCol]
  let changed = true;
  while (changed) {
    changed = false;
    for (const cell of cells) {
      const cMinR = cell.row;
      const cMaxR = cell.row + cell.rowSpan - 1;
      const cMinC = cell.col;
      const cMaxC = cell.col + cell.colSpan - 1;
      const intersects =
        cMinR <= maxRow &&
        cMaxR >= minRow &&
        cMinC <= maxCol &&
        cMaxC >= minCol;
      if (!intersects) continue;
      if (cMinR < minRow) {
        minRow = cMinR;
        changed = true;
      }
      if (cMaxR > maxRow) {
        maxRow = cMaxR;
        changed = true;
      }
      if (cMinC < minCol) {
        minCol = cMinC;
        changed = true;
      }
      if (cMaxC > maxCol) {
        maxCol = cMaxC;
        changed = true;
      }
    }
  }

  const seen = new Set<OracleCell>();
  const cellPaths: Array<readonly number[]> = [];
  for (let r = minRow; r <= maxRow; r += 1) {
    for (let c = minCol; c <= maxCol; c += 1) {
      const cell = occupied.get(`${r}:${c}`);
      if (cell && !seen.has(cell)) {
        seen.add(cell);
        cellPaths.push(cell.path);
      }
    }
  }

  return {
    bounds: { maxCol, maxRow, minCol, minRow },
    cellPaths,
  };
};

const runLaw2GridSelection = (): void => {
  // Witness 1: Sol's 2x2 A, B(rowSpan=2), C counterexample
  const abcTable = tableNode(
    [
      rowNode(
        [cellNode('A', { id: 'A' }), cellNode('B', { id: 'B', rowSpan: 2 })],
        'r0'
      ),
      rowNode([cellNode('C', { id: 'C' })], 'r1'),
    ],
    't-abc'
  );
  const abcEditor = createEditor({
    initialValue: { children: [abcTable] },
    plugins: [...BASE_PLUGINS],
  });
  abcEditor.update((tx) => {
    tx.selection.set(
      SelectionApi.grid({
        anchorCellPath: [0, 0, 0],
        focusCellPath: [0, 1, 0],
      })
    );
  });
  const abcResolved = abcEditor.read.selection.grid();
  assert.ok(
    abcResolved !== null,
    '[GRID_SELECTION_OCCUPANCY_AND_CLOSURE] A..C failed'
  );
  assert.deepEqual(abcResolved.cellPaths, [
    [0, 0, 0],
    [0, 1, 0],
  ]);
  // A..B closes across row 0..1 col 0..1 to include A, B, and C!
  abcEditor.update((tx) => {
    tx.selection.set(
      SelectionApi.grid({
        anchorCellPath: [0, 0, 0],
        focusCellPath: [0, 0, 1],
      })
    );
  });
  const abResolved = abcEditor.read.selection.grid();
  assert.ok(abResolved !== null);
  assert.deepEqual(abResolved.bounds, {
    maxCol: 1,
    maxRow: 1,
    minCol: 0,
    minRow: 0,
  });
  assert.deepEqual(abResolved.cellPaths, [
    [0, 0, 0],
    [0, 0, 1],
    [0, 1, 0],
  ]);
  assert.deepEqual(
    abcEditor.read.selection.nodes().map(([, p]) => p),
    abResolved.cellPaths
  );
  assert.equal(abcEditor.read.selection.ranges().length, 3);
  markReached('grid:span-closure-2x2-abc');

  // Witness: span-closed and anti-diagonal representative selection() in both directions
  const abForwardRange = abcEditor.read.selection();
  assert.deepEqual(abForwardRange, {
    anchor: { offset: 0, path: [0, 0, 0, 0, 0] },
    focus: { offset: 1, path: [0, 1, 0, 0, 0] },
  });
  abcEditor.update((tx) => {
    tx.selection.set(
      SelectionApi.grid({
        anchorCellPath: [0, 0, 1],
        focusCellPath: [0, 0, 0],
      })
    );
  });
  const abBackwardRange = abcEditor.read.selection();
  assert.deepEqual(abBackwardRange, {
    anchor: { offset: 1, path: [0, 1, 0, 0, 0] },
    focus: { offset: 0, path: [0, 0, 0, 0, 0] },
  });
  const antiDiagEditor = createEditor({
    initialValue: {
      children: [
        tableNode([
          rowNode([cellNode('R0C0'), cellNode('R0C1')]),
          rowNode([cellNode('R1C0'), cellNode('R1C1')]),
        ]),
      ],
    },
    plugins: [...BASE_PLUGINS],
  });
  antiDiagEditor.update((tx) => {
    tx.selection.set(
      SelectionApi.grid({
        anchorCellPath: [0, 0, 1],
        focusCellPath: [0, 1, 0],
      })
    );
  });
  assert.deepEqual(antiDiagEditor.read.selection(), {
    anchor: { offset: 0, path: [0, 0, 0, 0, 0] },
    focus: { offset: 4, path: [0, 1, 1, 0, 0] },
  });
  antiDiagEditor.update((tx) => {
    tx.selection.set(
      SelectionApi.grid({
        anchorCellPath: [0, 1, 0],
        focusCellPath: [0, 0, 1],
      })
    );
  });
  assert.deepEqual(antiDiagEditor.read.selection(), {
    anchor: { offset: 4, path: [0, 1, 1, 0, 0] },
    focus: { offset: 0, path: [0, 0, 0, 0, 0] },
  });
  markReached('grid:span-closed-and-antidiagonal-range');

  // Witness 2: Caption child before rows preserves true AST indices ([0, 1, 0], not [0, 0, 0])
  const captionTable = tableNode(
    [
      { children: [{ text: 'Title' }], id: 'cap', type: 'caption' },
      rowNode([cellNode('R0C0'), cellNode('R0C1')]),
      rowNode([cellNode('R1C0'), cellNode('R1C1')]),
    ],
    't-cap'
  );
  const capEditor = createEditor({
    initialValue: { children: [captionTable] },
    plugins: [...BASE_PLUGINS],
  });
  capEditor.update((tx) => {
    tx.selection.set(
      SelectionApi.grid({
        anchorCellPath: [0, 1, 0],
        focusCellPath: [0, 2, 1],
      })
    );
  });
  const capGrid = capEditor.read.selection.grid();
  assert.ok(capGrid !== null);
  assert.deepEqual(capGrid.cellPaths, [
    [0, 1, 0],
    [0, 1, 1],
    [0, 2, 0],
    [0, 2, 1],
  ]);
  markReached('grid:non-row-caption-ast-index');

  // Witness 3: Nested table inside outer cell
  const nestedDoc: EditorDocumentValue = {
    children: [
      tableNode([
        rowNode([
          {
            children: [
              tableNode([
                rowNode([cellNode('N00'), cellNode('N01')]),
                rowNode([cellNode('N10'), cellNode('N11')]),
              ]),
            ],
            type: 'td',
          },
          cellNode('Outer'),
        ]),
      ]),
    ],
  };
  const nestedEditor = createEditor({
    initialValue: nestedDoc,
    plugins: [...BASE_PLUGINS],
  });
  nestedEditor.update((tx) => {
    tx.selection.set(
      SelectionApi.grid({
        anchorCellPath: [0, 0, 0, 0, 0, 0],
        focusCellPath: [0, 0, 0, 0, 1, 1],
      })
    );
  });
  const nestedGrid = nestedEditor.read.selection.grid();
  assert.ok(nestedGrid !== null);
  assert.deepEqual(nestedGrid.gridPath, [0, 0, 0, 0]);
  assert.equal(nestedGrid.cellPaths.length, 4);
  markReached('grid:nested-table');

  // Witness 4: ID-less table + named root ('notes')
  const namedRootEditor = createEditor({
    initialValue: {
      children: [{ children: [{ text: '' }], type: 'root_host' }],
      roots: {
        notes: [
          tableNode([
            rowNode([cellNode('N1'), cellNode('N2')]),
            rowNode([cellNode('N3'), cellNode('N4')]),
          ]),
        ],
      },
    },
    plugins: [...BASE_PLUGINS],
  });
  namedRootEditor.update((tx) => {
    tx.selection.set(
      SelectionApi.grid({
        anchorCellPath: [0, 0, 0],
        focusCellPath: [0, 1, 1],
        root: 'notes',
      })
    );
  });
  const namedGrid = namedRootEditor.read.selection.grid();
  assert.ok(namedGrid !== null);
  assert.equal(namedGrid.root, 'notes');
  assert.equal(namedGrid.cellPaths.length, 4);
  markReached('grid:idless-table');
  markReached('grid:named-root');

  // Witness 5: Colliding / overflowing spans degrade safely without throwing
  const collidingTable = tableNode([
    rowNode([cellNode('A', { colSpan: 2, rowSpan: 2 }), cellNode('B')]),
    rowNode([cellNode('C', { colSpan: 3 })]),
  ]);
  const collideEditor = createEditor({
    initialValue: { children: [collidingTable] },
    plugins: [...BASE_PLUGINS],
  });
  collideEditor.update((tx) => {
    tx.selection.set(
      SelectionApi.grid({
        anchorCellPath: [0, 0, 0],
        focusCellPath: [0, 1, 0],
      })
    );
  });
  const collideGrid = collideEditor.read.selection.grid();
  assert.ok(collideGrid !== null && collideGrid.cellPaths.length >= 2);
  markReached('grid:collision-tolerance');

  // Property-based differential check against brute-force occupancy + fixed-point oracle
  const propRuns = isLight ? 35 : 100;
  fc.assert(
    fc.property(
      fc.integer({ max: 5, min: 2 }),
      fc.integer({ max: 4, min: 2 }),
      fc.boolean(),
      fc.array(
        fc.record({
          colSpan: fc.integer({ max: 2, min: 1 }),
          rowSpan: fc.integer({ max: 2, min: 1 }),
        }),
        { maxLength: 20, minLength: 20 }
      ),
      fc.integer({ max: 19, min: 0 }),
      fc.integer({ max: 19, min: 0 }),
      (rows, cols, withCaption, spanPool, pickA, pickB) => {
        const occupied = new Set<string>();
        const tableChildren: Array<Record<string, unknown>> = [];
        if (withCaption) {
          tableChildren.push({ children: [{ text: 'Cap' }], type: 'caption' });
        }
        const validCellPaths: number[][] = [];
        let poolIdx = 0;

        for (let r = 0; r < rows; r += 1) {
          const rowCells: Array<ReturnType<typeof cellNode>> = [];
          for (let c = 0; c < cols; c += 1) {
            if (occupied.has(`${r}:${c}`)) continue;
            const spec = spanPool[poolIdx % spanPool.length];
            poolIdx += 1;
            const maxColSpan = Math.min(spec.colSpan, cols - c);
            const maxRowSpan = Math.min(spec.rowSpan, rows - r);
            let colSpan = 1;
            let rowSpan = 1;
            let fits = true;
            for (let rr = r; rr < r + maxRowSpan && fits; rr += 1) {
              for (let cc = c; cc < c + maxColSpan; cc += 1) {
                if (occupied.has(`${rr}:${cc}`)) {
                  fits = false;
                  break;
                }
              }
            }
            if (fits) {
              colSpan = maxColSpan;
              rowSpan = maxRowSpan;
            }
            for (let rr = r; rr < r + rowSpan; rr += 1) {
              for (let cc = c; cc < c + colSpan; cc += 1) {
                occupied.add(`${rr}:${cc}`);
              }
            }
            const astRowIdx = tableChildren.length;
            const astCellIdx = rowCells.length;
            validCellPaths.push([0, astRowIdx, astCellIdx]);
            rowCells.push(cellNode(`r${r}c${c}`, { colSpan, rowSpan }));
          }
          if (rowCells.length > 0) {
            tableChildren.push(rowNode(rowCells));
          }
        }

        if (validCellPaths.length === 0) return;

        const table = tableNode(tableChildren);
        const anchorPath = validCellPaths[pickA % validCellPaths.length];
        const focusPath = validCellPaths[pickB % validCellPaths.length];
        const expected = oracleResolveGridSelection(
          table,
          [0],
          anchorPath,
          focusPath
        );
        assert.ok(expected !== null);

        const editor = createEditor({
          initialValue: { children: [table] },
          plugins: [...BASE_PLUGINS],
        });
        editor.update((tx) => {
          tx.selection.set(
            SelectionApi.grid({
              anchorCellPath: anchorPath,
              focusCellPath: focusPath,
            })
          );
        });
        const actual = editor.read.selection.grid();
        assert.ok(
          actual !== null,
          '[GRID_SELECTION_OCCUPANCY_AND_CLOSURE] Expected non-null grid resolution'
        );
        assert.deepEqual(
          actual.bounds,
          expected.bounds,
          '[GRID_SELECTION_OCCUPANCY_AND_CLOSURE] Bounds mismatch vs oracle'
        );
        assert.deepEqual(
          actual.cellPaths,
          expected.cellPaths,
          '[GRID_SELECTION_OCCUPANCY_AND_CLOSURE] Cell paths mismatch vs oracle'
        );
      }
    ),
    { numRuns: propRuns, seed: seed + 1 }
  );

  // Witness 6: 5,000-row table drag-edge O(1) WeakMap layout cache work-count proof
  const rowCount = 5000;
  const largeRows = Array.from({ length: rowCount }, (_, row) =>
    rowNode([cellNode(`${row}:0`), cellNode(`${row}:1`), cellNode(`${row}:2`)])
  );
  let rowScanCount = 0;
  const proxiedRows = new Proxy(largeRows, {
    get(target, prop, receiver) {
      if (typeof prop === 'string' && /^\d+$/.test(prop)) {
        rowScanCount += 1;
      }
      return Reflect.get(target, prop, receiver);
    },
  });
  const rawLargeTable = Object.freeze(tableNode(proxiedRows));
  const largeDoc = {
    children: [rawLargeTable],
  } as unknown as EditorDocumentValue;
  const schemaHost = createEditor({
    initialValue: { children: [tableNode([rowNode([cellNode('x')])])] },
    plugins: [...BASE_PLUGINS],
  });
  const compiledSchema = getCompiledEditorSchema(schemaHost);

  const firstDrag = resolveGridSelectionInValue(
    compiledSchema,
    SelectionApi.grid({
      anchorCellPath: [0, 100, 0],
      focusCellPath: [0, 100, 2],
    }),
    largeDoc
  );
  assert.ok(firstDrag !== null && firstDrag.cellPaths.length === 3);
  const afterInitialCompileScans = rowScanCount;
  assert.equal(afterInitialCompileScans, rowCount);

  for (let step = 1; step <= 50; step += 1) {
    const dragStep = resolveGridSelectionInValue(
      compiledSchema,
      SelectionApi.grid({
        anchorCellPath: [0, 100, 0],
        focusCellPath: [0, 100 + step, 2],
      }),
      largeDoc
    );
    assert.ok(dragStep !== null);
    assert.equal(dragStep.cellPaths.length, (step + 1) * 3);
  }
  assert.equal(
    rowScanCount,
    afterInitialCompileScans,
    '[GRID_SELECTION_OCCUPANCY_AND_CLOSURE] 5,000-row drag-edge resolution re-scanned rows instead of hitting WeakMap cache'
  );
  markReached('grid:5000-row-cache-o1');
};

// Law 3: SelectionBookmark JSON purity, V4 CRDT / branch / history transforms

const assertPureJsonNoFillIds = (lawId: string, bookmark: unknown): void => {
  const serialized = JSON.stringify(bookmark);
  const parsed = JSON.parse(serialized);
  assert.deepEqual(parsed, bookmark, `[${lawId}] Bookmark is not pure JSON`);
  assert.ok(
    isSelectionBookmark(parsed),
    `[${lawId}] Parsed JSON failed isSelectionBookmark`
  );
  assert.ok(
    !serialized.includes('"fill.'),
    `[${lawId}] Bookmark leaked synthetic fill.* elementId: ${serialized}`
  );
};

const captureChange = (
  editor: ReturnType<typeof createEditor>,
  fn: () => void
): DocumentChange => {
  fn();
  const commit = editor.read.lastCommit();
  assert.ok(commit !== null, 'Expected transaction to emit a commit');
  return commit.changes;
};

const runLaw3SelectionBookmark = (): void => {
  // Witness 1: All 4 arms round-trip cleanly as pure JSON
  const docEditor = createEditor({
    initialValue: {
      children: [
        { children: [{ text: 'hello world' }], id: 'b0', type: 'p' },
        { children: [{ text: 'second line' }], id: 'b1', type: 'p' },
        tableNode(
          [
            rowNode(
              [cellNode('A', { id: 'cA' }), cellNode('B', { id: 'cB' })],
              'r0'
            ),
            rowNode(
              [cellNode('C', { id: 'cC' }), cellNode('D', { id: 'cD' })],
              'r1'
            ),
          ],
          't0'
        ),
      ],
    },
    plugins: [...BASE_PLUGINS],
  });

  const fourSelections: readonly EditorSelection[] = [
    SelectionApi.text({
      anchor: { offset: 2, path: [0, 0] },
      focus: { offset: 7, path: [0, 0] },
    }),
    SelectionApi.nodes([[0], [1]], {
      anchorPath: [0],
      focusPath: [1],
      mode: 'block',
    }),
    SelectionApi.multiRange([
      {
        anchor: { offset: 1, path: [0, 0] },
        focus: { offset: 4, path: [0, 0] },
      },
      {
        anchor: { offset: 2, path: [1, 0] },
        focus: { offset: 6, path: [1, 0] },
      },
    ]),
    SelectionApi.grid({
      anchorCellPath: [2, 0, 0],
      focusCellPath: [2, 1, 1],
    }),
  ];

  for (const sel of fourSelections) {
    const bm = createSelectionBookmark(docEditor, sel);
    assert.ok(bm !== null);
    assertPureJsonNoFillIds('SELECTION_BOOKMARK_ROUNDTRIP_AND_TRANSFORM', bm);
    const resolved = resolveSelectionBookmark(
      docEditor,
      JSON.parse(JSON.stringify(bm))
    );
    assert.deepEqual(resolved, sel);
  }
  markReached('bookmark:all-4-arms-json');

  // Witness 2: Synthetic `fill.0` IDs are never captured as durable elementId
  const fillEditor = createEditor({
    initialValue: {
      children: [
        { children: [{ text: 'fill node' }], id: 'fill.0', type: 'p' },
      ],
    },
    plugins: [...BASE_PLUGINS],
  });
  const fillTextBm = createSelectionBookmark(
    fillEditor,
    SelectionApi.text({
      anchor: { offset: 2, path: [0, 0] },
      focus: { offset: 5, path: [0, 0] },
    })
  );
  assert.ok(fillTextBm !== null);
  assertPureJsonNoFillIds(
    'SELECTION_BOOKMARK_ROUNDTRIP_AND_TRANSFORM',
    fillTextBm
  );
  assert.deepEqual(resolveSelectionBookmark(fillEditor, fillTextBm), {
    anchor: { offset: 2, path: [0, 0] },
    focus: { offset: 5, path: [0, 0] },
    kind: 'text',
  });
  markReached('bookmark:fill-id-excluded');

  // Witness 3: Marked-leaf boundary affinity ('backward' vs 'forward')
  const markEditor = createEditor({
    initialValue: {
      children: [
        {
          children: [{ bold: true, text: 'ab' }, { text: 'cd' }],
          id: 'm0',
          type: 'p',
        },
      ],
    },
    plugins: [...BASE_PLUGINS],
  });
  const leftEdgeSel = SelectionApi.text({
    anchor: { offset: 2, path: [0, 0] },
    focus: { offset: 2, path: [0, 0] },
  });
  const rightEdgeSel = SelectionApi.text({
    anchor: { offset: 0, path: [0, 1] },
    focus: { offset: 0, path: [0, 1] },
  });
  const leftBm = createSelectionBookmark(markEditor, leftEdgeSel);
  const rightBm = createSelectionBookmark(markEditor, rightEdgeSel);
  assert.ok(leftBm !== null && rightBm !== null);
  assert.deepEqual(resolveSelectionBookmark(markEditor, leftBm), leftEdgeSel);
  assert.deepEqual(resolveSelectionBookmark(markEditor, rightBm), rightEdgeSel);
  markReached('bookmark:marked-leaf-affinity');

  // Witness 4: V4 CRDT step transforms (insert_text, delete_text, split_node, join_nodes, move_node, unwrap_inline)
  const v4Editor = createEditor({
    initialValue: {
      children: [
        { children: [{ text: 'hello world' }], id: 'p0', type: 'p' },
        {
          children: [
            { text: 'pre ' },
            { children: [{ text: 'tag' }], id: 'in0', type: 'badge' },
            { text: ' post' },
          ],
          id: 'p1',
          type: 'p',
        },
        { children: [{ text: 'tail' }], id: 'p2', type: 'p' },
      ],
    },
    plugins: [...BASE_PLUGINS],
  });

  // Track multi-range bookmark across insert_text + split_node + move_node + join_nodes
  let bm = createSelectionBookmark(
    v4Editor,
    SelectionApi.multiRange([
      {
        anchor: { offset: 6, path: [0, 0] },
        focus: { offset: 11, path: [0, 0] },
      },
      {
        anchor: { offset: 1, path: [2, 0] },
        focus: { offset: 4, path: [2, 0] },
      },
    ])
  );
  assert.ok(bm !== null);

  // 4a. insert_text before first range
  const c1 = captureChange(v4Editor, () => {
    v4Editor.update((tx) => {
      tx.text.insert('XX', { at: { offset: 0, path: [0, 0] } });
    });
  });
  bm = mapSelectionBookmark(bm, c1);
  assert.ok(bm !== null);
  let resolved = resolveSelectionBookmark(v4Editor, bm);
  assert.deepEqual(resolved, {
    kind: 'multi-range',
    primaryIndex: 0,
    ranges: [
      {
        anchor: { offset: 8, path: [0, 0] },
        focus: { offset: 13, path: [0, 0] },
      },
      {
        anchor: { offset: 1, path: [2, 0] },
        focus: { offset: 4, path: [2, 0] },
      },
    ],
  });

  // 4b. move_node moving p2 to index 0
  const c2 = captureChange(v4Editor, () => {
    v4Editor.update((tx) => {
      tx.nodes.move({ at: [2], to: [0] });
    });
  });
  bm = mapSelectionBookmark(bm, c2);
  assert.ok(bm !== null);
  resolved = resolveSelectionBookmark(v4Editor, bm);
  assert.equal(resolved?.kind, 'multi-range');
  if (resolved?.kind === 'multi-range') {
    assert.deepEqual(resolved.ranges[0], {
      anchor: { offset: 1, path: [0, 0] },
      focus: { offset: 4, path: [0, 0] },
    });
    assert.deepEqual(resolved.ranges[1], {
      anchor: { offset: 8, path: [1, 0] },
      focus: { offset: 13, path: [1, 0] },
    });
  }

  // 4c. split_node before the tracked word in p0 (now at path [1])
  const c3 = captureChange(v4Editor, () => {
    v4Editor.update((tx) => {
      tx.nodes.split({ at: { offset: 3, path: [1, 0] } });
    });
  });
  bm = mapSelectionBookmark(bm, c3);
  assert.ok(bm !== null);
  resolved = resolveSelectionBookmark(v4Editor, bm);
  assert.equal(resolved?.kind, 'multi-range');
  if (resolved?.kind === 'multi-range') {
    // 'XXhello world' split at 3 -> 'XXh' at [1] and 'ello world' at [2]; 'world' is [5..10]
    assert.deepEqual(resolved.ranges[1], {
      anchor: { offset: 5, path: [2, 0] },
      focus: { offset: 10, path: [2, 0] },
    });
  }

  // 4d. join_nodes back together ([1] + [2])
  const c4 = captureChange(v4Editor, () => {
    v4Editor.update((tx) => {
      tx.nodes.merge({ at: [2] });
    });
  });
  bm = mapSelectionBookmark(bm, c4);
  assert.ok(bm !== null);
  resolved = resolveSelectionBookmark(v4Editor, bm);
  assert.equal(resolved?.kind, 'multi-range');
  if (resolved?.kind === 'multi-range') {
    assert.deepEqual(resolved.ranges[1], {
      anchor: { offset: 8, path: [1, 0] },
      focus: { offset: 13, path: [1, 0] },
    });
  }

  // 4e. unwrap_inline on badge while bookmark points inside badge text
  const badgeBm = createSelectionBookmark(
    v4Editor,
    SelectionApi.text({
      anchor: { offset: 1, path: [2, 1, 0] },
      focus: { offset: 3, path: [2, 1, 0] },
    })
  );
  assert.ok(badgeBm !== null);
  const c5 = captureChange(v4Editor, () => {
    v4Editor.update((tx) => {
      tx.nodes.unwrap({ at: [2, 1] });
    });
  });
  const mappedBadge = mapSelectionBookmark(badgeBm, c5);
  assert.ok(mappedBadge !== null);
  const resolvedBadge = resolveSelectionBookmark(v4Editor, mappedBadge);
  assert.ok(resolvedBadge !== null && resolvedBadge.kind === 'text');
  markReached('bookmark:v4-move-split-join-unwrap');

  // Witness 5: Unbound V4 DocumentChange requires options.base (throws without it, succeeds with it)
  const unboundBaseEditor = createEditor({
    initialValue: makeParagraphsDoc(['abcdef', 'ghijkl']),
    plugins: [...BASE_PLUGINS],
  });
  const beforeBase = unboundBaseEditor.read.value();
  const baseBm = createSelectionBookmark(
    unboundBaseEditor,
    SelectionApi.text({
      anchor: { offset: 3, path: [0, 0] },
      focus: { offset: 5, path: [0, 0] },
    })
  );
  assert.ok(baseBm !== null);
  const editChange = captureChange(unboundBaseEditor, () => {
    unboundBaseEditor.update((tx) => {
      tx.text.insert('12', { at: { offset: 0, path: [0, 0] } });
    });
  });
  const unboundChange = DocumentChange.fromJSON(editChange.toJSON());
  assert.throws(
    () => mapSelectionBookmark(baseBm, unboundChange),
    /base/i,
    '[SELECTION_BOOKMARK_ROUNDTRIP_AND_TRANSFORM] Unbound V4 change must require options.base'
  );
  const mappedUnbound = mapSelectionBookmark(baseBm, unboundChange, {
    base: beforeBase,
  });
  assert.ok(mappedUnbound !== null);
  assert.deepEqual(resolveSelectionBookmark(unboundBaseEditor, mappedUnbound), {
    anchor: { offset: 5, path: [0, 0] },
    focus: { offset: 7, path: [0, 0] },
    kind: 'text',
  });
  markReached('bookmark:unbound-base-required');

  // Witness 6: Partial deletion clamping on multi-range (2 -> 1 collapses to TextSelection; all -> null)
  const clampMultiEditor = createEditor({
    initialValue: makeParagraphsDoc(['one', 'two', 'three']),
    plugins: [...BASE_PLUGINS],
  });
  const multiBm = createSelectionBookmark(
    clampMultiEditor,
    SelectionApi.multiRange([
      {
        anchor: { offset: 0, path: [0, 0] },
        focus: { offset: 3, path: [0, 0] },
      },
      {
        anchor: { offset: 0, path: [2, 0] },
        focus: { offset: 5, path: [2, 0] },
      },
    ])
  );
  assert.ok(multiBm !== null);
  const removeLast = captureChange(clampMultiEditor, () => {
    clampMultiEditor.update((tx) => {
      tx.nodes.remove({ at: [2] });
    });
  });
  const afterPartialMulti = mapSelectionBookmark(multiBm, removeLast);
  assert.ok(afterPartialMulti !== null);
  const resolvedPartialMulti = resolveSelectionBookmark(
    clampMultiEditor,
    afterPartialMulti
  );
  assert.deepEqual(resolvedPartialMulti, {
    anchor: { offset: 0, path: [0, 0] },
    focus: { offset: 3, path: [0, 0] },
    kind: 'text',
  });
  markReached('bookmark:partial-delete-multi-range-collapse');

  // Witness 7: Partial deletion clamping on grid (deleting focus row clamps to surviving cell; deleting table -> null)
  const clampGridEditor = createEditor({
    initialValue: {
      children: [
        tableNode(
          [
            rowNode(
              [cellNode('A', { id: 'gA' }), cellNode('B', { id: 'gB' })],
              'gr0'
            ),
            rowNode(
              [cellNode('C', { id: 'gC' }), cellNode('D', { id: 'gD' })],
              'gr1'
            ),
          ],
          'gt0'
        ),
        { children: [{ text: 'after' }], id: 'gp', type: 'p' },
      ],
    },
    plugins: [...BASE_PLUGINS],
  });
  const gridBm = createSelectionBookmark(
    clampGridEditor,
    SelectionApi.grid({
      anchorCellPath: [0, 0, 0],
      focusCellPath: [0, 1, 1],
    })
  );
  assert.ok(gridBm !== null);
  const removeFocusRow = captureChange(clampGridEditor, () => {
    clampGridEditor.update((tx) => {
      tx.nodes.remove({ at: [0, 1] });
    });
  });
  const afterRowDel = mapSelectionBookmark(gridBm, removeFocusRow);
  assert.ok(afterRowDel !== null);
  const resolvedGridClamp = resolveSelectionBookmark(
    clampGridEditor,
    afterRowDel
  );
  assert.ok(resolvedGridClamp !== null && resolvedGridClamp.kind === 'grid');
  assert.deepEqual(resolvedGridClamp.anchorCellPath, [0, 0, 0]);
  assert.deepEqual(resolvedGridClamp.focusCellPath, [0, 0, 0]);

  const removeWholeTable = captureChange(clampGridEditor, () => {
    clampGridEditor.update((tx) => {
      tx.nodes.remove({ at: [0] });
    });
  });
  const afterTableDel = mapSelectionBookmark(afterRowDel, removeWholeTable);
  assert.equal(
    afterTableDel
      ? resolveSelectionBookmark(clampGridEditor, afterTableDel)
      : null,
    null
  );
  markReached('bookmark:partial-delete-grid-clamp');

  // Witness 8: #3 Branch fork + rebase bookmark survival
  const branchEditor = createEditor({
    initialValue: makeParagraphsDoc(['first paragraph', 'second paragraph']),
    plugins: [...BASE_PLUGINS],
  });
  const branch = createBranch(branchEditor);
  const branchBm = createSelectionBookmark(
    branchEditor,
    SelectionApi.multiRange([
      {
        anchor: { offset: 6, path: [0, 0] },
        focus: { offset: 15, path: [0, 0] },
      },
      {
        anchor: { offset: 7, path: [1, 0] },
        focus: { offset: 16, path: [1, 0] },
      },
    ])
  );
  assert.ok(branchBm !== null);
  const mainChange = captureChange(branchEditor, () => {
    branchEditor.update((tx) => {
      tx.text.insert('TOP ', { at: { offset: 0, path: [0, 0] } });
    });
  });
  branch.update((tx) => {
    tx.text.insert('BOT ', { at: { offset: 0, path: [1, 0] } });
  });
  const mergeChange = captureChange(branchEditor, () => {
    const mergeResult = branch.merge();
    assert.equal(mergeResult.status, 'merged');
  });
  let mappedBranchBm = mapSelectionBookmark(branchBm, mainChange);
  assert.ok(mappedBranchBm !== null);
  mappedBranchBm = mapSelectionBookmark(mappedBranchBm, mergeChange);
  assert.ok(mappedBranchBm !== null);
  const resolvedBranchSel = resolveSelectionBookmark(
    branchEditor,
    mappedBranchBm
  );
  assert.deepEqual(resolvedBranchSel, {
    kind: 'multi-range',
    primaryIndex: 0,
    ranges: [
      {
        anchor: { offset: 10, path: [0, 0] },
        focus: { offset: 19, path: [0, 0] },
      },
      {
        anchor: { offset: 11, path: [1, 0] },
        focus: { offset: 20, path: [1, 0] },
      },
    ],
  });
  markReached('bookmark:branch-rebase');

  // Witness 9: #14 History undo/redo bookmark survival
  const historyPlugin = history();
  const histEditor = createEditor({
    initialValue: makeParagraphsDoc(['hello world']),
    plugins: [...BASE_PLUGINS, historyPlugin],
  });
  let histBm = createSelectionBookmark(
    histEditor,
    SelectionApi.text({
      anchor: { offset: 6, path: [0, 0] },
      focus: { offset: 11, path: [0, 0] },
    })
  );
  assert.ok(histBm !== null);
  const edit1 = captureChange(histEditor, () => {
    histEditor.update((tx) => {
      tx.text.insert('NEW ', { at: { offset: 0, path: [0, 0] } });
    });
  });
  histBm = mapSelectionBookmark(histBm, edit1);
  assert.ok(histBm !== null);
  assert.deepEqual(resolveSelectionBookmark(histEditor, histBm), {
    anchor: { offset: 10, path: [0, 0] },
    focus: { offset: 15, path: [0, 0] },
    kind: 'text',
  });
  const undoChange = captureChange(histEditor, () => {
    assert.equal(histEditor.api.history.undo().status, 'applied');
  });
  histBm = mapSelectionBookmark(histBm, undoChange);
  assert.ok(histBm !== null);
  assert.deepEqual(resolveSelectionBookmark(histEditor, histBm), {
    anchor: { offset: 6, path: [0, 0] },
    focus: { offset: 11, path: [0, 0] },
    kind: 'text',
  });
  markReached('bookmark:history-undo-redo');

  // Witness 10: Named root bookmark capture / map / resolve
  const rootEditor = createEditor({
    initialValue: {
      children: [{ children: [{ text: '' }], id: 'h0', type: 'root_host' }],
      roots: {
        notes: [{ children: [{ text: 'note body' }], id: 'n0', type: 'p' }],
      },
    },
    plugins: [...BASE_PLUGINS],
  });
  const rootSel = SelectionApi.text({
    anchor: { offset: 5, path: [0, 0], root: 'notes' },
    focus: { offset: 9, path: [0, 0], root: 'notes' },
  });
  const rootBm = createSelectionBookmark(rootEditor, rootSel);
  assert.ok(rootBm !== null && rootBm.root === 'notes');
  const rootChange = captureChange(rootEditor, () => {
    rootEditor.update((tx) => {
      tx.text.insert('my ', { at: { offset: 0, path: [0, 0], root: 'notes' } });
    });
  });
  const mappedRootBm = mapSelectionBookmark(rootBm, rootChange);
  assert.ok(mappedRootBm !== null);
  assert.deepEqual(resolveSelectionBookmark(rootEditor, mappedRootBm), {
    anchor: { offset: 8, path: [0, 0], root: 'notes' },
    focus: { offset: 12, path: [0, 0], root: 'notes' },
    kind: 'text',
  });
  markReached('bookmark:named-root');

  // Witness: cross-root move_node via { id, index } drops moved node + descendants, while out-and-back preserves
  const moveRootSchema = definePlugin('bookmarkCrossRootMoveSchema', {
    schema: {
      elements: {
        box: { content: schema.content.types(['p', 'box'], { min: 0 }) },
        p: schema.element.textBlock(),
      },
      root: schema.content.types(['p', 'box'], { min: 0 }),
      roots: {
        aside: schema.content.types(['p', 'box'], { min: 0 }),
      },
    },
  });
  const moveEditor = createEditor({
    initialValue: {
      children: [
        {
          children: [
            { children: [{ text: 'Child' }], id: 'child1', type: 'p' },
          ],
          id: 'box1',
          type: 'box',
        },
        {
          children: [
            { children: [{ text: 'SplitA' }], id: 'splitA', type: 'p' },
            { children: [{ text: 'SplitB' }], id: 'splitB', type: 'p' },
          ],
          id: 'box2',
          type: 'box',
        },
        { children: [{ text: 'Stay' }], id: 'stay1', type: 'p' },
      ],
      roots: {
        aside: [
          {
            children: [
              {
                children: [{ text: 'AsideInner' }],
                id: 'asideChild',
                type: 'p',
              },
            ],
            id: 'asideBox',
            type: 'box',
          },
        ],
      },
    },
    plugins: [moveRootSchema],
  });
  const baseMoveDoc = moveEditor.read.persisted().document;
  const childNodeBm = createSelectionBookmark(
    moveEditor,
    SelectionApi.nodes([[0, 0]], { mode: 'block' })
  );
  assert.ok(childNodeBm !== null && childNodeBm.kind === 'node');
  // Move parent box1 into asideBox via { id: 'asideBox', index: 0 } (no `root` property on step.to!)
  const crossRootParentMove = DocumentChange.fromJSON({
    steps: [{ id: 'box1', op: 'move_node', to: { id: 'asideBox', index: 0 } }],
    version: 4,
  });
  const mappedOutChild = mapSelectionBookmark(
    childNodeBm,
    crossRootParentMove,
    {
      base: baseMoveDoc,
    }
  );
  assert.equal(
    mappedOutChild,
    null,
    '[SELECTION_BOOKMARK_ROUNDTRIP_AND_TRANSFORM] Descendant of ancestor moved to another root via {id,index} must drop'
  );
  // Move box1 out to asideBox and back into main in one change -> child1 survives in main.
  const roundTripMove = DocumentChange.fromJSON({
    steps: [
      { id: 'box1', op: 'move_node', to: { id: 'asideBox', index: 0 } },
      { id: 'box1', op: 'move_node', to: { index: 1, root: 'main' } },
    ],
    version: 4,
  });
  const mappedBackChild = mapSelectionBookmark(childNodeBm, roundTripMove, {
    base: baseMoveDoc,
  });
  assert.ok(
    mappedBackChild !== null && mappedBackChild.kind === 'node',
    '[SELECTION_BOOKMARK_ROUNDTRIP_AND_TRANSFORM] Out-and-back cross-root move must preserve node bookmark'
  );
  // split_node moves trailing child splitB into box2Split, then move_node moves box2Split into asideBox:
  // splitB must drop (final root is aside) while splitA survives in main.
  const splitABm = createSelectionBookmark(
    moveEditor,
    SelectionApi.nodes([[1, 0]], { mode: 'block' })
  );
  const splitBBm = createSelectionBookmark(
    moveEditor,
    SelectionApi.nodes([[1, 1]], { mode: 'block' })
  );
  assert.ok(splitABm !== null && splitBBm !== null);
  const splitAndCrossRootMove = DocumentChange.fromJSON({
    steps: [
      { at: 1, id: 'box2', newId: 'box2Split', op: 'split_node' },
      { id: 'box2Split', op: 'move_node', to: { id: 'asideBox', index: 0 } },
    ],
    version: 4,
  });
  assert.ok(
    mapSelectionBookmark(splitABm, splitAndCrossRootMove, {
      base: baseMoveDoc,
    }) !== null,
    '[SELECTION_BOOKMARK_ROUNDTRIP_AND_TRANSFORM] Child staying in pre-split parent must survive in main'
  );
  assert.equal(
    mapSelectionBookmark(splitBBm, splitAndCrossRootMove, {
      base: baseMoveDoc,
    }),
    null,
    '[SELECTION_BOOKMARK_ROUNDTRIP_AND_TRANSFORM] Child split into newId and moved cross-root must drop'
  );
  markReached('bookmark:cross-root-move-and-descendant-final-root');

  // Witness: backward node bookmark preserves direction on anchor deletion & canonicalizes reordered paths
  const nodeDirEditor = createEditor({
    initialValue: {
      children: [
        { children: [{ text: 'Zero' }], id: 'n0', type: 'p' },
        { children: [{ text: 'One' }], id: 'n1', type: 'p' },
        { children: [{ text: 'Two' }], id: 'n2', type: 'p' },
      ],
    },
    plugins: [...BASE_PLUGINS],
  });
  const backwardNodeSel = SelectionApi.nodes([[0], [1], [2]], {
    anchorPath: [2],
    focusPath: [0],
    mode: 'block',
  });
  const backwardNodeBm = createSelectionBookmark(
    nodeDirEditor,
    backwardNodeSel
  );
  assert.ok(backwardNodeBm !== null && backwardNodeBm.kind === 'node');
  let removeLastChange: DocumentChange | null = null;
  nodeDirEditor.update((tx) => {
    tx.nodes.remove({ at: [2] });
  });
  removeLastChange = nodeDirEditor.read.lastCommit()?.changes ?? null;
  assert.ok(removeLastChange !== null);
  const mappedBackwardNodeBm = mapSelectionBookmark(
    backwardNodeBm,
    removeLastChange
  );
  assert.ok(
    mappedBackwardNodeBm !== null && mappedBackwardNodeBm.kind === 'node'
  );
  const resolvedMappedBackward = resolveSelectionBookmark(
    nodeDirEditor,
    mappedBackwardNodeBm
  );
  assert.ok(
    resolvedMappedBackward !== null &&
      resolvedMappedBackward.kind === 'node' &&
      PathApi.equals(resolvedMappedBackward.anchorPath, [1]) &&
      PathApi.equals(resolvedMappedBackward.focusPath, [0]),
    '[SELECTION_BOOKMARK_ROUNDTRIP_AND_TRANSFORM] Backward node bookmark must keep anchor on last survivor after anchor deletion'
  );
  // Also resolve original unmapped bookmark directly against post-delete editor.
  const resolvedDirectBackward = resolveSelectionBookmark(
    nodeDirEditor,
    backwardNodeBm
  );
  assert.ok(
    resolvedDirectBackward !== null &&
      resolvedDirectBackward.kind === 'node' &&
      PathApi.equals(resolvedDirectBackward.anchorPath, [1]) &&
      PathApi.equals(resolvedDirectBackward.focusPath, [0]),
    '[SELECTION_BOOKMARK_ROUNDTRIP_AND_TRANSFORM] Direct resolve of backward node bookmark must keep direction after anchor deletion'
  );
  // Reordering selected nodes (moving n2 before n0) must resolve canonically sorted paths
  // while keeping anchor on n2 ([0]) and focus on n0 ([1]).
  const reorderEditor = createEditor({
    initialValue: {
      children: [
        { children: [{ text: 'Zero' }], id: 'r0', type: 'p' },
        { children: [{ text: 'One' }], id: 'r1', type: 'p' },
        { children: [{ text: 'Two' }], id: 'r2', type: 'p' },
      ],
    },
    plugins: [...BASE_PLUGINS],
  });
  const reorderBm = createSelectionBookmark(
    reorderEditor,
    SelectionApi.nodes([[0], [1], [2]], {
      anchorPath: [2],
      focusPath: [0],
      mode: 'block',
    })
  );
  assert.ok(reorderBm !== null && reorderBm.kind === 'node');
  reorderEditor.update((tx) => {
    tx.nodes.move({ at: [2], to: [0] });
  });
  const resolvedReordered = resolveSelectionBookmark(reorderEditor, reorderBm);
  assert.ok(
    resolvedReordered !== null &&
      resolvedReordered.kind === 'node' &&
      resolvedReordered.paths.length === 3 &&
      PathApi.equals(resolvedReordered.paths[0], [0]) &&
      PathApi.equals(resolvedReordered.paths[1], [1]) &&
      PathApi.equals(resolvedReordered.paths[2], [2]) &&
      PathApi.equals(resolvedReordered.anchorPath, [0]) &&
      PathApi.equals(resolvedReordered.focusPath, [1]),
    '[SELECTION_BOOKMARK_ROUNDTRIP_AND_TRANSFORM] Reordered node bookmark must canonicalize paths and track moved anchor/focus'
  );
  markReached('bookmark:backward-node-and-reordered-paths');

  // Witness: marks frozen on capture & map (no aliasing), stripped when expanded or diverging
  const marksEditor = createEditor({
    initialValue: {
      children: [{ children: [{ text: 'Hello' }], id: 'm0', type: 'p' }],
    },
    plugins: [...BASE_PLUGINS],
  });
  const callerMarks: Record<string, unknown> = { bold: true };
  const collapsedWithMarks: EditorSelection = {
    anchor: { offset: 2, path: [0, 0] },
    focus: { offset: 2, path: [0, 0] },
    kind: 'text',
    marks: callerMarks,
  };
  const marksBm = createSelectionBookmark(marksEditor, collapsedWithMarks);
  assert.ok(marksBm !== null && marksBm.kind === 'text');
  assert.ok(Object.isFrozen(marksBm.marks));
  callerMarks.bold = false;
  assert.equal(marksBm.marks?.bold, true);
  // Expanded text selection with marks is invalid and rejected by createSelectionBookmark.
  const expandedWithMarks: EditorSelection = {
    anchor: { offset: 0, path: [0, 0] },
    focus: { offset: 3, path: [0, 0] },
    kind: 'text',
    marks: { italic: true },
  };
  assert.equal(createSelectionBookmark(marksEditor, expandedWithMarks), null);
  // Mapping a JSON-parsed bookmark through a non-empty change freezes marks and does not alias input.
  const parsedMarksBm = JSON.parse(
    JSON.stringify(marksBm)
  ) as SelectionBookmark;
  marksEditor.update((tx) => {
    tx.text.insert('!', { at: { offset: 5, path: [0, 0] } });
  });
  const tailInsertChange = marksEditor.read.lastCommit()?.changes;
  assert.ok(tailInsertChange !== undefined);
  const mappedMarksBm = mapSelectionBookmark(parsedMarksBm, tailInsertChange);
  assert.ok(mappedMarksBm !== null && mappedMarksBm.kind === 'text');
  assert.ok(Object.isFrozen(mappedMarksBm.marks));
  if (parsedMarksBm.kind === 'text' && parsedMarksBm.marks) {
    (parsedMarksBm.marks as Record<string, unknown>).bold = false;
  }
  assert.equal(mappedMarksBm.marks?.bold, true);
  // Mapping a non-collapsed bookmark with stale marks strips marks.
  const nonCollapsedStaleMarksBm: SelectionBookmark = {
    anchor: { elementId: 'm0', offset: 0, pos: 1 },
    focus: { elementId: 'm0', offset: 2, pos: 3 },
    kind: 'text',
    marks: { bold: true },
  };
  const strippedMarksBm = mapSelectionBookmark(
    nonCollapsedStaleMarksBm,
    tailInsertChange
  );
  assert.ok(strippedMarksBm !== null && strippedMarksBm.kind === 'text');
  assert.equal(strippedMarksBm.marks, undefined);
  markReached('bookmark:marks-frozen-and-collapsed-only');

  // Witness: rootless MultiRangeSelection in named-root update preserves root & state.marks()
  const namedMultiEditor = createEditor({
    initialValue: {
      children: [{ children: [{ text: 'Main' }], id: 'm-main', type: 'p' }],
      roots: {
        notes: [
          {
            children: [
              { bold: true, italic: true, text: 'Alpha' },
              { text: ' ' },
              { bold: true, text: 'Beta' },
            ],
            id: 'm-notes-0',
            type: 'p',
          },
        ],
      },
    },
    plugins: [...BASE_PLUGINS],
  });
  const rootlessMulti = SelectionApi.multiRange([
    {
      anchor: { offset: 0, path: [0, 0] },
      focus: { offset: 5, path: [0, 0] },
    },
    {
      anchor: { offset: 0, path: [0, 2] },
      focus: { offset: 4, path: [0, 2] },
    },
  ]);
  assert.ok(SelectionApi.isMultiRange(rootlessMulti));
  const namedNotesView = createEditorView(namedMultiEditor, { root: 'notes' });
  namedNotesView.update((tx) => {
    tx.selection.set(rootlessMulti);
  });
  const storedNamedMulti = namedMultiEditor.read((s) => s.selection.value());
  assert.ok(
    storedNamedMulti !== null &&
      SelectionApi.isMultiRange(storedNamedMulti) &&
      SelectionApi.root(storedNamedMulti) === 'notes' &&
      storedNamedMulti.ranges.every(
        (r) => r.anchor.root === 'notes' && r.focus.root === 'notes'
      ),
    '[MULTI_RANGE_CANONICAL_AND_ALGEBRA] Rootless MultiRangeSelection in named-root update must normalize root onto every endpoint'
  );
  assert.equal(
    namedMultiEditor.read((s) => s.selection.isValid(storedNamedMulti)),
    true
  );
  const namedMultiBm = createSelectionBookmark(
    namedMultiEditor,
    storedNamedMulti
  );
  assert.ok(namedMultiBm !== null && namedMultiBm.root === 'notes');
  assert.deepEqual(
    namedMultiEditor.read((s) => s.marks()),
    { bold: true }
  );
  // Collapsed multi-range marks intersect across carets too.
  namedNotesView.update((tx) => {
    tx.selection.set(
      SelectionApi.multiRange([
        {
          anchor: { offset: 2, path: [0, 0] },
          focus: { offset: 2, path: [0, 0] },
        },
        {
          anchor: { offset: 2, path: [0, 2] },
          focus: { offset: 2, path: [0, 2] },
        },
      ])
    );
  });
  assert.deepEqual(
    namedMultiEditor.read((s) => s.marks()),
    { bold: true }
  );
  markReached('multi-range:named-root-update-and-marks');

  // Witness: GridCellSelection marks, backward windowed row-major order, and
  // extractSelectionCellsForGrid root isolation + caption logical row index.
  const gridMarksAndWindowEditor = createEditor({
    initialValue: {
      children: [
        {
          children: [
            { children: [{ text: 'Caption' }], type: 'caption' },
            rowNode([
              {
                children: [
                  {
                    children: [{ bold: true, italic: true, text: 'R0C0' }],
                    type: 'p',
                  },
                ],
                colSpan: 2,
                type: 'td',
              },
              {
                children: [
                  { children: [{ bold: true, text: 'R0C2' }], type: 'p' },
                ],
                type: 'td',
              },
            ]),
            rowNode([
              {
                children: [
                  { children: [{ bold: true, text: 'R1C0' }], type: 'p' },
                ],
                type: 'td',
              },
              {
                children: [
                  { children: [{ bold: true, text: 'R1C1' }], type: 'p' },
                ],
                type: 'td',
              },
              {
                children: [
                  { children: [{ bold: true, text: 'R1C2' }], type: 'p' },
                ],
                type: 'td',
              },
            ]),
          ],
          type: 'table',
        },
      ],
      roots: {
        notes: [
          tableNode([
            rowNode([
              {
                children: [
                  {
                    children: [{ bold: true, italic: true, text: 'N00' }],
                    type: 'p',
                  },
                ],
                type: 'td',
              },
              {
                children: [
                  { children: [{ bold: true, text: 'N01' }], type: 'p' },
                ],
                type: 'td',
              },
            ]),
          ]),
        ],
      },
    },
    plugins: [...BASE_PLUGINS],
  });
  gridMarksAndWindowEditor.update((tx) => {
    tx.selection.set(
      SelectionApi.grid({
        anchorCellPath: [0, 1, 0],
        focusCellPath: [0, 2, 1],
      })
    );
  });
  assert.deepEqual(
    gridMarksAndWindowEditor.read((s) => s.marks()),
    { bold: true }
  );
  // Caption at AST index 0 shifts first row to AST index 1 -> logical row 0;
  // colSpan: 2 on R0C0 shifts AST cell 1 of row 0 to logical col 2.
  gridMarksAndWindowEditor.update((tx) => {
    tx.selection.set(
      SelectionApi.grid({
        anchorCellPath: [0, 1, 1],
        focusCellPath: [0, 2, 1],
      })
    );
  });
  assert.deepEqual(
    extractSelectionCellsForGrid(gridMarksAndWindowEditor, [0], undefined),
    [
      { col: 2, row: 0 },
      { col: 1, row: 1 },
    ]
  );
  // readEditorRowTracks unwraps state.nodes.get(gridPath)?.[0] cleanly and skips non-row caption.
  const captionTracks = readEditorRowTracks(gridMarksAndWindowEditor, [0], 2);
  const expectedRow0Key = gridMarksAndWindowEditor.read((s) => s.key([0, 1]));
  const expectedRow1Key = gridMarksAndWindowEditor.read((s) => s.key([0, 2]));
  assert.ok(
    captionTracks !== undefined &&
      captionTracks.length === 2 &&
      captionTracks[0]?.key === expectedRow0Key &&
      captionTracks[1]?.key === expectedRow1Key,
    '[GRID_SELECTION_OCCUPANCY_AND_CLOSURE] readEditorRowTracks must skip leading caption and return schema row keys'
  );
  // registerGridCoverageBoundaries translates logical rows <-> AST rows around caption and promotes { row: 0, col: 2 }.
  const captionCoverage = createDOMCoverageSession(gridMarksAndWindowEditor);
  const promoted: Array<{ col: number; row: number }> = [];
  const scrolled: Array<{ col: number; row: number }> = [];
  const cleanupCoverage = registerGridCoverageBoundaries({
    boundaryPrefix: 'caption-grid-test',
    coverage: captionCoverage,
    editableRuntime: null,
    editor: gridMarksAndWindowEditor,
    gridNodeKey: gridMarksAndWindowEditor.read((s) => s.key([0])) ?? null,
    gridPath: [0],
    mapState: {
      rowKeyAt: (logicalRow: number) =>
        logicalRow === 0 ? expectedRow0Key : expectedRow1Key,
    } as never,
    scrollToCell: (row, col) => {
      scrolled.push({ col, row });
    },
    setPromotedCells: (updater) => {
      const next = typeof updater === 'function' ? updater([]) : updater;
      promoted.push(...next);
    },
    snapshot: {
      missingColRanges: [{ end: 2, start: 2 }],
      missingRowRanges: [],
      mountedRows: [0, 1],
    } as never,
    spansRef: { current: undefined },
  });
  try {
    const colBoundary = captionCoverage
      .getBoundaries()
      .find((b) => b.boundaryId === 'caption-grid-test:cols:2-2');
    assert.ok(colBoundary !== undefined);
    assert.deepEqual(colBoundary.coveredPathRanges, [
      { anchor: [0, 1, 1], focus: [0, 1, 1] },
      { anchor: [0, 2, 2], focus: [0, 2, 2] },
    ]);
    const materialized = captionCoverage.materializeBoundary(
      colBoundary.boundaryId,
      'selection',
      {
        range: {
          anchor: { offset: 0, path: [0, 1, 1, 0, 0] },
          focus: { offset: 0, path: [0, 1, 1, 0, 0] },
        },
      }
    );
    assert.equal(materialized.status, 'handled');
    assert.deepEqual(promoted, [{ col: 2, row: 0 }]);
    assert.deepEqual(scrolled, [{ col: 2, row: 0 }]);
    // Materializing without options.range must also resolve raw AST cell col -> logical col 2.
    promoted.length = 0;
    scrolled.length = 0;
    const materializedWithoutRange = captionCoverage.materializeBoundary(
      colBoundary.boundaryId,
      'selection'
    );
    assert.equal(materializedWithoutRange.status, 'handled');
    assert.deepEqual(promoted, [{ col: 2, row: 0 }]);
    assert.deepEqual(scrolled, [{ col: 2, row: 0 }]);
  } finally {
    cleanupCoverage();
    captionCoverage.destroy();
  }
  const tracksEditor = createEditor({
    initialValue: [
      tableNode([rowNode([cellNode('A')]), rowNode([cellNode('B')])]),
    ],
    plugins: [...BASE_PLUGINS],
  });
  const tracks = readEditorRowTracks(tracksEditor, [0], 2);
  assert.ok(tracks !== undefined && tracks.length === 2);
  // Non-schema virtualized grids keep 1:1 AST row tracking even when a schema grid exists.
  const CustomSheetPlugin = definePlugin('custom-sheet-grid', {
    schema: {
      elements: {
        sheet: { content: schema.content.types(['sheet_row'], { min: 1 }) },
        sheet_cell: schema.element.textBlock(),
        sheet_row: {
          content: schema.content.types(['sheet_cell'], { min: 1 }),
        },
      },
    },
  });
  const customSheetEditor = createEditor({
    initialValue: [
      {
        children: [
          {
            children: [{ children: [{ text: 'S0' }], type: 'sheet_cell' }],
            type: 'sheet_row',
          },
          {
            children: [{ children: [{ text: 'S1' }], type: 'sheet_cell' }],
            type: 'sheet_row',
          },
        ],
        type: 'sheet',
      },
    ],
    plugins: [...BASE_PLUGINS, CustomSheetPlugin],
  });
  const customTracks = readEditorRowTracks(customSheetEditor, [0], 2);
  assert.ok(customTracks !== undefined && customTracks.length === 2);
  // Selection in named root 'notes' must not leak into main-root grid cell extraction.
  const gridNotesView = createEditorView(gridMarksAndWindowEditor, {
    root: 'notes',
  });
  gridNotesView.update((tx) => {
    tx.selection.set(
      SelectionApi.grid({
        anchorCellPath: [0, 0, 0],
        focusCellPath: [0, 0, 1],
      })
    );
  });
  assert.deepEqual(
    gridMarksAndWindowEditor.read((s) => s.marks()),
    { bold: true }
  );
  assert.deepEqual(
    extractSelectionCellsForGrid(gridMarksAndWindowEditor, [0], undefined),
    []
  );
  // Backward windowed grid selection with unmounted endpoints stays strictly row-major.
  const tallGridValue: EditorDocumentValue = {
    children: [
      {
        children: Array.from({ length: 10 }, (_, r) =>
          rowNode([cellNode(`${r}:0`), cellNode(`${r}:1`), cellNode(`${r}:2`)])
        ),
        type: 'table',
      },
    ],
  };
  const compiledGridSchema = getCompiledEditorSchema(
    createEditor({ initialValue: tallGridValue, plugins: [...BASE_PLUGINS] })
  );
  assert.ok(compiledGridSchema !== null);
  const backwardWindowed = resolveGridSelectionInWindow(
    compiledGridSchema,
    SelectionApi.grid({
      anchorCellPath: [0, 9, 2],
      focusCellPath: [0, 0, 0],
    }),
    tallGridValue,
    {
      hasSpans: false,
      mountedCols: [1],
      mountedRows: [4, 5],
    },
    'main'
  );
  assert.ok(backwardWindowed !== null);
  for (let i = 1; i < backwardWindowed.cellPaths.length; i += 1) {
    assert.ok(
      PathApi.compare(
        backwardWindowed.cellPaths[i - 1],
        backwardWindowed.cellPaths[i]
      ) < 0,
      `[GRID_SELECTION_OCCUPANCY_AND_CLOSURE] Windowed cellPaths must stay strictly row-major: ${JSON.stringify(backwardWindowed.cellPaths)}`
    );
  }
  assert.ok(PathApi.equals(backwardWindowed.cellPaths[0], [0, 0, 0]));
  const lastWindowedCell = backwardWindowed.cellPaths.at(-1);
  assert.ok(
    lastWindowedCell !== undefined &&
      PathApi.equals(lastWindowedCell, [0, 9, 2])
  );
  markReached('grid:named-root-marks-and-window-order');
};

// Law 4: Non-vacuous calibration checks (must-fail on corrupted observations)

const runLaw4Calibrations = (): void => {
  assertCalibration(
    'multi-range-unsorted-rejected',
    'MULTI_RANGE_CANONICAL_AND_ALGEBRA',
    () => {
      const expected = oracleCanonicalizeMultiRange(
        [
          {
            anchor: { offset: 5, path: [0, 0] },
            focus: { offset: 7, path: [0, 0] },
          },
          {
            anchor: { offset: 0, path: [0, 0] },
            focus: { offset: 2, path: [0, 0] },
          },
        ],
        0
      );
      const corrupted: EditorSelection = {
        kind: 'multi-range',
        primaryIndex: 0,
        ranges: [
          {
            anchor: { offset: 5, path: [0, 0] },
            focus: { offset: 7, path: [0, 0] },
          },
          {
            anchor: { offset: 0, path: [0, 0] },
            focus: { offset: 2, path: [0, 0] },
          },
        ],
      };
      assertMultiRangeMatchesOracle(
        'MULTI_RANGE_CANONICAL_AND_ALGEBRA',
        corrupted,
        expected
      );
    }
  );

  assertCalibration(
    'grid-missing-span-closure-rejected',
    'GRID_SELECTION_OCCUPANCY_AND_CLOSURE',
    () => {
      const abc = tableNode([
        rowNode([cellNode('A'), cellNode('B', { rowSpan: 2 })]),
        rowNode([cellNode('C')]),
      ]);
      const expected = oracleResolveGridSelection(
        abc,
        [0],
        [0, 0, 0],
        [0, 0, 1]
      );
      assert.ok(expected !== null);
      const missingC = [
        [0, 0, 0],
        [0, 0, 1],
      ];
      assert.deepEqual(
        missingC,
        expected.cellPaths,
        '[GRID_SELECTION_OCCUPANCY_AND_CLOSURE] Missing rowSpan-closed cell C'
      );
    }
  );

  assertCalibration(
    'bookmark-fill-id-leak-rejected',
    'SELECTION_BOOKMARK_ROUNDTRIP_AND_TRANSFORM',
    () => {
      assertPureJsonNoFillIds('SELECTION_BOOKMARK_ROUNDTRIP_AND_TRANSFORM', {
        anchor: { elementId: 'fill.0', offset: 0, pos: 1 },
        focus: { elementId: 'fill.0', offset: 2, pos: 3 },
        kind: 'text',
      });
    }
  );
};

const MODEL_ONLY_GATE_FILES = [
  'runtime-before-input-events.ts',
  'runtime-clipboard-events.ts',
  'editable-dom-runtime.ts',
  'input-target.ts',
  'runtime-focus-mouse-events.ts',
  'selection-import.ts',
  'selection-reconciler.ts',
  'selection-runtime.ts',
] as const;

const scanBareNodeSelectionGates = (source: string): number[] => {
  const lines = source.split('\n');
  const violations: number[] = [];

  for (let i = 0; i < lines.length; i += 1) {
    if (lines[i]?.includes('SelectionApi.isNode(')) {
      violations.push(i + 1);
    }
  }

  return violations;
};

const runLaw5EditableModelOnlyGateParity = (): void => {
  const editableDir = nodePath.resolve(
    nodePath.dirname(fileURLToPath(import.meta.url)),
    '../src/react/editable'
  );

  for (const file of MODEL_ONLY_GATE_FILES) {
    const fullPath = nodePath.join(editableDir, file);
    const source = fs.readFileSync(fullPath, 'utf-8');
    const violations = scanBareNodeSelectionGates(source);

    assert.equal(
      violations.length,
      0,
      `${file} must gate model-only selection via isModelOnlySelection (not bare SelectionApi.isNode) so GridCellSelection is never dropped (lines: ${violations.join(', ')})`
    );
  }

  markReached('editable:model-only-selection-gate-parity');

  assertCalibration(
    'calibration:bare-node-selection-gate-rejected',
    'bare-node-selection-gate',
    () => {
      const synthetic =
        'if (SelectionApi.isNode(readRuntimeSelection(editor))) return;';
      const hits = scanBareNodeSelectionGates(synthetic);

      assert.equal(hits.length, 0, 'bare-node-selection-gate detected');
    }
  );
};

const runLaw6FiveArmHistorySnapshotAndApiHardening = (): void => {
  const recordsPlugin = definePlugin('fiveArmRecordsSchema', {
    schema: {
      records: {
        items: {
          fields: {
            label: property.string(),
          },
        },
      },
    },
  });
  const fiveArmPlugins = [...BASE_PLUGINS, recordsPlugin] as const;

  const makeInitialDoc = (): EditorDocumentValue => ({
    children: [
      { children: [{ text: 'alpha' }], id: 'p0', type: 'p' },
      { children: [{ text: 'beta' }], id: 'p1', type: 'p' },
      {
        children: [
          {
            children: [
              {
                children: [{ children: [{ text: 'c00' }], type: 'p' }],
                id: 'c00',
                type: 'td',
              },
              {
                children: [{ children: [{ text: 'c01' }], type: 'p' }],
                id: 'c01',
                type: 'td',
              },
            ],
            id: 'r0',
            type: 'tr',
          },
        ],
        id: 't0',
        type: 'table',
      },
    ],
    records: {
      items: {
        a: { label: 'A' },
        b: { label: 'B' },
      },
    },
    roots: {
      notes: [
        { children: [{ text: 'side-one' }], id: 's0', type: 'p' },
        { children: [{ text: 'side-two' }], id: 's1', type: 'p' },
        {
          children: [
            {
              children: [
                {
                  children: [{ children: [{ text: 'sc0' }], type: 'p' }],
                  id: 'sc0',
                  type: 'td',
                },
                {
                  children: [{ children: [{ text: 'sc1' }], type: 'p' }],
                  id: 'sc1',
                  type: 'td',
                },
              ],
              id: 'sr0',
              type: 'tr',
            },
          ],
          id: 'st0',
          type: 'table',
        },
      ],
    },
  });

  // 1. History.isHistory accepts batches carrying all 5 EditorSelection arms.
  const histEditor = createEditor({
    initialValue: makeInitialDoc(),
    plugins: [...fiveArmPlugins, history()],
  });
  const armsForHistory: EditorSelection[] = [
    SelectionApi.multiRange([
      {
        anchor: { offset: 0, path: [0, 0] },
        focus: { offset: 2, path: [0, 0] },
      },
      {
        anchor: { offset: 0, path: [1, 0] },
        focus: { offset: 2, path: [1, 0] },
      },
    ]),
    SelectionApi.grid({
      anchorCellPath: [2, 0, 0],
      focusCellPath: [2, 0, 1],
    }),
    SelectionApi.records('items', ['a', 'b'], { anchorId: 'b', focusId: 'a' }),
  ];

  for (const arm of armsForHistory) {
    histEditor.update((tx) => {
      tx.selection.set(arm);
      tx.text.insert('!', { at: { offset: 0, path: [0, 0] } });
    });
    assert.equal(
      History.isHistory(histEditor.read.history()),
      true,
      `History.isHistory must accept batches carrying ${arm.kind} selections`
    );
  }

  // 2. RecordSelection bookmark JSON round-trip and resolve.
  const recSel = SelectionApi.records('items', ['a', 'b'], {
    anchorId: 'b',
    focusId: 'a',
  });
  histEditor.update((tx) => {
    tx.selection.set(recSel);
  });
  const recBookmark = createSelectionBookmark(histEditor);
  assert.ok(recBookmark, 'RecordSelection bookmark must be captured');
  const recRoundTripped = JSON.parse(JSON.stringify(recBookmark));
  assert.equal(isSelectionBookmark(recRoundTripped), true);
  assert.deepEqual(
    resolveSelectionBookmark(histEditor, recRoundTripped),
    recSel
  );

  // 3. resolveSnapshotSelection preserves named roots across asymmetric roots
  // (main has 1 short block 'x'; notes has 2 longer blocks + a table at [2])
  // and explicit primary-root selection.grid(...) ignores an active named-root caret.
  const makeAsymmetricDoc = (): EditorDocumentValue => ({
    children: [{ children: [{ text: 'x' }], id: 'm0', type: 'p' }],
    records: {
      items: {
        a: { label: 'A' },
        b: { label: 'B' },
      },
    },
    roots: {
      notes: [
        { children: [{ text: 'side-one' }], id: 's0', type: 'p' },
        { children: [{ text: '0123456789' }], id: 's1', type: 'p' },
        {
          children: [
            {
              children: [
                {
                  children: [{ children: [{ text: 'sc0' }], type: 'p' }],
                  id: 'sc0',
                  type: 'td',
                },
                {
                  children: [{ children: [{ text: 'sc1' }], type: 'p' }],
                  id: 'sc1',
                  type: 'td',
                },
              ],
              id: 'sr0',
              type: 'tr',
            },
          ],
          id: 'st0',
          type: 'table',
        },
      ],
    },
  });

  const namedNode = SelectionApi.nodes([[0], [1]], {
    anchorPath: [1],
    focusPath: [0],
    mode: 'block',
    root: 'notes',
  });
  const nodeEd = createEditor({
    initialSelection: namedNode,
    initialValue: makeAsymmetricDoc(),
    plugins: [...fiveArmPlugins],
  });
  assert.deepEqual(nodeEd.read.selection.value(), namedNode);

  const namedGrid = SelectionApi.grid({
    anchorCellPath: [2, 0, 0],
    focusCellPath: [2, 0, 1],
    root: 'notes',
  });
  const gridEd = createEditor({
    initialSelection: namedGrid,
    initialValue: makeAsymmetricDoc(),
    plugins: [...fiveArmPlugins],
  });
  assert.deepEqual(gridEd.read.selection.value(), namedGrid);

  const namedMulti = SelectionApi.multiRange(
    [
      {
        anchor: { offset: 0, path: [0, 0], root: 'notes' },
        focus: { offset: 4, path: [0, 0], root: 'notes' },
      },
      {
        anchor: { offset: 2, path: [1, 0], root: 'notes' },
        focus: { offset: 8, path: [1, 0], root: 'notes' },
      },
    ],
    { primaryIndex: 1 }
  );
  const multiEd = createEditor({
    initialSelection: namedMulti,
    initialValue: makeAsymmetricDoc(),
    plugins: [...fiveArmPlugins],
  });
  assert.deepEqual(multiEd.read.selection.value(), namedMulti);

  const namedText = SelectionApi.text(
    {
      anchor: { offset: 8, path: [1, 0], root: 'notes' },
      focus: { offset: 8, path: [1, 0], root: 'notes' },
    },
    { marks: { bold: true } }
  );
  const textEd = createEditor({
    initialSelection: namedText,
    initialValue: makeAsymmetricDoc(),
    plugins: [...fiveArmPlugins],
  });
  assert.deepEqual(textEd.read.selection.value(), namedText);

  // Explicit primary-root GridCellSelection resolves in main even while active caret is in notes.
  const crossRootGridEd = createEditor({
    initialSelection: SelectionApi.text({
      anchor: { offset: 0, path: [0, 0], root: 'notes' },
      focus: { offset: 0, path: [0, 0], root: 'notes' },
    }),
    initialValue: makeInitialDoc(),
    plugins: [...fiveArmPlugins],
  });
  const mainGridResolved = crossRootGridEd.read.selection.grid(
    SelectionApi.grid({
      anchorCellPath: [2, 0, 0],
      focusCellPath: [2, 0, 1],
    })
  );
  assert.ok(
    mainGridResolved,
    'explicit primary-root grid must resolve in main'
  );
  assert.equal(mainGridResolved.root, undefined);
  assert.deepEqual(mainGridResolved.cellPaths, [
    [2, 0, 0],
    [2, 0, 1],
  ]);

  const recSnapEd = createEditor({
    initialSelection: SelectionApi.records('items', ['a', 'gone'], {
      anchorId: 'gone',
      focusId: 'a',
    }),
    initialValue: makeAsymmetricDoc(),
    plugins: [...fiveArmPlugins],
  });
  assert.deepEqual(
    recSnapEd.read.selection.value(),
    SelectionApi.records('items', ['a'])
  );

  // 4. SelectionApi validation hardening (malformed root, options, non-plain marks).
  assert.throws(
    () => SelectionApi.root({ kind: 'node' } as unknown as EditorSelection),
    /Invalid editor selection/
  );
  assert.throws(
    () =>
      SelectionApi.nodes([[0]], {
        extra: true,
        mode: 'block',
      } as unknown as Parameters<typeof SelectionApi.nodes>[1]),
    /Invalid node selection options/
  );
  assert.equal(
    SelectionApi.isText({
      anchor: { offset: 0, path: [0, 0] },
      focus: { offset: 0, path: [0, 0] },
      kind: 'text',
      marks: new Date(),
    }),
    false
  );
  assert.equal(
    SelectionApi.isText({
      anchor: { offset: 0, path: [0, 0] },
      focus: { offset: 0, path: [0, 0] },
      kind: 'text',
      marks: new Map(),
    }),
    false
  );

  markReached('five-arm:history-snapshot-and-api-hardening');
};

const REQUIRED_WITNESSES = [
  'multi-range:touching-merge',
  'multi-range:overlapping-merge',
  'multi-range:single-collapse',
  'multi-range:primary-direction-wins',
  'multi-range:insert-text',
  'multi-range:delete',
  'multi-range:toggle-mark',
  'multi-range:json-roundtrip',
  'grid:span-closure-2x2-abc',
  'grid:span-closed-and-antidiagonal-range',
  'grid:non-row-caption-ast-index',
  'grid:nested-table',
  'grid:idless-table',
  'grid:collision-tolerance',
  'grid:named-root',
  'grid:5000-row-cache-o1',
  'bookmark:all-4-arms-json',
  'bookmark:fill-id-excluded',
  'bookmark:marked-leaf-affinity',
  'bookmark:v4-move-split-join-unwrap',
  'bookmark:unbound-base-required',
  'bookmark:partial-delete-multi-range-collapse',
  'bookmark:partial-delete-grid-clamp',
  'bookmark:branch-rebase',
  'bookmark:history-undo-redo',
  'bookmark:named-root',
  'bookmark:cross-root-move-and-descendant-final-root',
  'bookmark:backward-node-and-reordered-paths',
  'bookmark:marks-frozen-and-collapsed-only',
  'multi-range:named-root-update-and-marks',
  'grid:named-root-marks-and-window-order',
  'editable:model-only-selection-gate-parity',
  'five-arm:history-snapshot-and-api-hardening',
] as const;

const main = (): void => {
  runLaw1MultiRange();
  runLaw2GridSelection();
  runLaw3SelectionBookmark();
  runLaw4Calibrations();
  runLaw5EditableModelOnlyGateParity();
  runLaw6FiveArmHistorySnapshotAndApiHardening();

  for (const witness of REQUIRED_WITNESSES) {
    assertReached(witness, reached.has(witness));
  }

  console.log(
    `[structured-selection-invariants] PASS (${REQUIRED_WITNESSES.length} witnesses, mode=${isLight ? 'light' : 'full'}, seed=${seed})`
  );
};

main();
