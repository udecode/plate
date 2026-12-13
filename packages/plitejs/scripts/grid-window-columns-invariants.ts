import {
  createEditor,
  definePlugin,
  type Element,
  type NodeKey,
  property,
  schema,
  SelectionApi,
} from '../src';
import { getSelectionGridInWindow } from '../src/core/state-selection-queries';
import {
  createGridWindowMap,
  type GridCellCoord,
  type GridCellSpan,
  type GridTrackInput,
} from '../src/layout/grid-window-map';
import {
  balancePageColumns,
  type ColumnBalanceBlock,
  resolveColumnGeometry,
} from '../src/pagination/columns.internal';
import { collapseVerticalMargins } from '../src/pagination/frame-cache.internal';
import {
  type PageColumns,
  type PageFlowBlock,
  type PageSettings,
  pageSettingsCodec,
} from '../src/pagination/index';
import { computePageBreaks } from '../src/pagination/placement.internal';
import { computeIncrementalPageBreaks } from '../src/pagination/replay.internal';
import { resolvePageMetrics } from '../src/pagination/settings.internal';
import type { TableRowCellSpan } from '../src/pagination/slice-types.internal';
import {
  buildPageLayoutSnapshot,
  samePageLayoutSnapshot,
} from '../src/pagination/snapshot.internal';
import {
  computeSparseTableRowSpanGroups,
  computeTableRowBreaks,
  computeTableRowSpanGroups,
} from '../src/pagination/table-rows.internal';
import { createSimRng } from '../src/testing/core';
import { assertCalibration, assertReached } from './oracle-assertions';

const args = new Set(process.argv.slice(2));
const isLight = args.has('--light');
const seedArg = process.argv.slice(2).find((arg) => arg.startsWith('--seed='));
const BASE_SEED = seedArg
  ? Number.parseInt(seedArg.slice('--seed='.length), 10) || 20_261_207
  : 20_261_207;

const createPrng = (seed: number) => createSimRng(seed).next;

const assert = (condition: unknown, message: string): void => {
  if (!condition) {
    throw new Error(`[grid-window-columns-invariants] ${message}`);
  }
};

const assertApprox = (
  actual: number,
  expected: number,
  label: string,
  tol = 1e-3
): void => {
  if (!Number.isFinite(actual) || Math.abs(actual - expected) > tol) {
    throw new Error(
      `[grid-window-columns-invariants] ${label}: expected ${expected}, got ${actual}`
    );
  }
};

// Check 1: GridWindowMap 2D Differential Linear Oracle & Pixel Conservation

type RefTrack = {
  estimatedSize: number | null;
  key: NodeKey;
  measured: boolean;
  pageBreakPush: number;
  size: number;
};

const refTrackSize = (track: RefTrack, defaultSize: number): number =>
  track.measured ? track.size : (track.estimatedSize ?? defaultSize);

const refAxisTotal = (
  tracks: readonly RefTrack[],
  defaultSize: number,
  paged: boolean
): number => {
  let total = 0;

  for (const t of tracks) {
    total += refTrackSize(t, defaultSize) + (paged ? t.pageBreakPush : 0);
  }

  return total;
};

const refTrackOffset = (
  tracks: readonly RefTrack[],
  index: number,
  defaultSize: number,
  paged: boolean
): { bottom: number; size: number; top: number } => {
  let y = 0;

  for (let i = 0; i < index; i += 1) {
    y +=
      refTrackSize(tracks[i], defaultSize) +
      (paged ? tracks[i].pageBreakPush : 0);
  }

  const size = refTrackSize(tracks[index], defaultSize);
  const top = y + (paged ? tracks[index].pageBreakPush : 0);

  return { bottom: top + size, size, top };
};

const runGridWindowDifferentialOracle = () => {
  const rng = createPrng(BASE_SEED + 101);
  const trials = isLight ? 18 : 50;
  let seq = 1;
  let reachedPinnedShrink = false;
  let reachedPagedConservation = false;
  let reachedSpanClip = false;
  let reachedStaleKeyReject = false;

  for (let trial = 0; trial < trials; trial += 1) {
    const initialRows = 8 + Math.floor(rng() * 35);
    const initialCols = 4 + Math.floor(rng() * 14);
    const defaultRowHeight = 24 + Math.floor(rng() * 24);
    const defaultColWidth = 80 + Math.floor(rng() * 80);

    const refRows: RefTrack[] = Array.from({ length: initialRows }, () => ({
      estimatedSize: rng() < 0.3 ? 20 + Math.floor(rng() * 40) : null,
      key: `r:${(seq += 1)}` as NodeKey,
      measured: false,
      pageBreakPush: 0,
      size: 0,
    }));
    const refCols: RefTrack[] = Array.from({ length: initialCols }, () => ({
      estimatedSize: rng() < 0.3 ? 60 + Math.floor(rng() * 120) : null,
      key: `c:${(seq += 1)}` as NodeKey,
      measured: false,
      pageBreakPush: 0,
      size: 0,
    }));

    const toInputs = (list: readonly RefTrack[]): GridTrackInput[] =>
      list.map((t) => ({
        estimatedSize: t.estimatedSize,
        key: t.key,
        measured: t.measured,
        size: t.size,
      }));

    let spans: GridCellSpan[] = [];
    let requestedPinnedRows = Math.floor(rng() * 3);
    let requestedPinnedCols = Math.floor(rng() * 2);
    let pagedRows = false;

    let map = createGridWindowMap({
      cols: toInputs(refCols),
      defaultColWidth,
      defaultRowHeight,
      pinnedCols: requestedPinnedCols,
      pinnedRows: requestedPinnedRows,
      rows: toInputs(refRows),
      spans,
    });

    const ops = isLight ? 25 : 60;

    for (let step = 0; step < ops; step += 1) {
      const action = rng();

      if (action < 0.22 && refRows.length > 0) {
        // Measure rows (including one deliberately stale key check).
        const rIdx = Math.floor(rng() * refRows.length);
        const h = 18 + Math.floor(rng() * 64);

        const beforeTotal = map.totalHeight;
        const staleAttempt = map.setRowsMeasured([
          { expectedKey: 'stale-key' as NodeKey, height: 999, row: rIdx },
        ]);

        assert(
          staleAttempt === map && staleAttempt.totalHeight === beforeTotal,
          'stale expectedKey must be ignored by setRowsMeasured'
        );
        reachedStaleKeyReject = true;

        refRows[rIdx].measured = true;
        refRows[rIdx].size = h;
        refRows[rIdx].estimatedSize = null;
        map = map.setRowsMeasured([
          { expectedKey: refRows[rIdx].key, height: h, row: rIdx },
        ]);
      } else if (action < 0.38 && refCols.length > 0) {
        const cIdx = Math.floor(rng() * refCols.length);
        const w = 50 + Math.floor(rng() * 160);

        refCols[cIdx].measured = true;
        refCols[cIdx].size = w;
        refCols[cIdx].estimatedSize = null;
        map = map.setColsMeasured([
          { col: cIdx, expectedKey: refCols[cIdx].key, width: w },
        ]);
      } else if (action < 0.52) {
        // Splice rows.
        const start = Math.floor(rng() * (refRows.length + 1));
        const del = Math.min(refRows.length - start, Math.floor(rng() * 4));
        const insCount = Math.floor(rng() * 4);
        const ins: RefTrack[] = Array.from({ length: insCount }, () => ({
          estimatedSize: null,
          key: `r:${(seq += 1)}` as NodeKey,
          measured: false,
          pageBreakPush: 0,
          size: 0,
        }));

        refRows.splice(start, del, ...ins);
        map = map.spliceRows(start, del, toInputs(ins));
      } else if (action < 0.64) {
        // Splice cols.
        const start = Math.floor(rng() * (refCols.length + 1));
        const del = Math.min(refCols.length - start, Math.floor(rng() * 3));
        const insCount = Math.floor(rng() * 3);
        const ins: RefTrack[] = Array.from({ length: insCount }, () => ({
          estimatedSize: null,
          key: `c:${(seq += 1)}` as NodeKey,
          measured: false,
          pageBreakPush: 0,
          size: 0,
        }));

        refCols.splice(start, del, ...ins);
        map = map.spliceCols(start, del, toInputs(ins));
      } else if (action < 0.78 && refRows.length > 2 && refCols.length > 2) {
        // Set sparse non-overlapping spans (including one straddling pinnedRows).
        const nextSpans: GridCellSpan[] = [];
        const spanCount = 1 + Math.floor(rng() * 4);

        for (let s = 0; s < spanCount; s += 1) {
          const r = s === 0 ? 0 : Math.floor(rng() * (refRows.length - 1));
          const c = Math.floor(rng() * (refCols.length - 1));
          const rSpan = Math.min(refRows.length - r, 2 + Math.floor(rng() * 3));
          const cSpan = Math.min(refCols.length - c, 1 + Math.floor(rng() * 2));

          const overlaps = nextSpans.some(
            (e) =>
              r < e.row + e.rowSpan &&
              r + rSpan > e.row &&
              c < e.col + e.colSpan &&
              c + cSpan > e.col
          );

          if (!overlaps) {
            nextSpans.push({ col: c, colSpan: cSpan, row: r, rowSpan: rSpan });
          }
        }
        spans = nextSpans;
        requestedPinnedRows = Math.min(
          refRows.length,
          1 + Math.floor(rng() * 2)
        );
        requestedPinnedCols = Math.min(refCols.length, Math.floor(rng() * 2));
        map = map
          .setSpans(spans)
          .setPinned(requestedPinnedRows, requestedPinnedCols);
        if (map.pinnedRows < requestedPinnedRows) {
          reachedPinnedShrink = true;
        }
      } else if (refRows.length > 2) {
        // Apply paged row breaks.
        pagedRows = true;
        const pushes = [];

        for (let i = 0; i < 3; i += 1) {
          const rIdx = 1 + Math.floor(rng() * (refRows.length - 1));
          const push = rng() < 0.5 ? 60 + Math.floor(rng() * 140) : 0;

          refRows[rIdx].pageBreakPush = push;
          pushes.push({
            index: rIdx,
            key: refRows[rIdx].key,
            pageBreakPush: push,
          });
        }
        map = map.applyRowPageBreakPushes(pushes, true);
      }

      // Verify totals against linear reference oracle.
      const expectedTotalH = refAxisTotal(refRows, defaultRowHeight, pagedRows);
      const expectedTotalW = refAxisTotal(refCols, defaultColWidth, false);

      assertApprox(
        map.totalHeight,
        expectedTotalH,
        `trial=${trial} step=${step} totalHeight`
      );
      assertApprox(
        map.totalWidth,
        expectedTotalW,
        `trial=${trial} step=${step} totalWidth`
      );
      assert(map.rowCount === refRows.length, 'rowCount mismatch');
      assert(map.colCount === refCols.length, 'colCount mismatch');

      // Verify window segment pixel conservation and strict ascending mounted order.
      if (refRows.length > 0 && refCols.length > 0) {
        const scrollTop = rng() * Math.max(1, expectedTotalH);
        const scrollLeft = rng() * Math.max(1, expectedTotalW);
        const retained: GridCellCoord[] = [
          {
            col: Math.floor(rng() * refCols.length),
            row: Math.floor(rng() * refRows.length),
          },
        ];
        const win = map.window({
          colOverscan: 1,
          retainedCells: retained,
          rowOverscan: 1,
          scrollLeft,
          scrollTop,
          viewportHeight: 160,
          viewportWidth: 320,
        });

        let rowSegSum = 0;
        let expectedRowIdx = 0;

        for (const seg of win.rowSegments) {
          if (seg.kind === 'mounted') {
            assert(
              seg.index === expectedRowIdx,
              'rowSegments non-contiguous mounted'
            );
            rowSegSum += seg.size + seg.pageBreakPush;
            expectedRowIdx += 1;
          } else {
            assert(
              seg.start === expectedRowIdx && seg.end >= seg.start,
              'rowSegments non-contiguous missing'
            );
            rowSegSum += seg.size;
            expectedRowIdx = seg.end + 1;
          }
        }
        assert(
          expectedRowIdx === refRows.length,
          'rowSegments must partition [0..rowCount-1]'
        );
        assertApprox(
          rowSegSum,
          expectedTotalH,
          'rowSegments pixel conservation'
        );
        if (pagedRows && win.missingRowRanges.length > 0) {
          reachedPagedConservation = true;
        }

        let colSegSum = 0;
        let expectedColIdx = 0;

        for (const seg of win.colSegments) {
          if (seg.kind === 'mounted') {
            assert(
              seg.index === expectedColIdx,
              'colSegments non-contiguous mounted'
            );
            colSegSum += seg.size;
            expectedColIdx += 1;
          } else {
            assert(
              seg.start === expectedColIdx && seg.end >= seg.start,
              'colSegments non-contiguous missing'
            );
            colSegSum += seg.size;
            expectedColIdx = seg.end + 1;
          }
        }
        assert(
          expectedColIdx === refCols.length,
          'colSegments must partition [0..colCount-1]'
        );
        assertApprox(
          colSegSum,
          expectedTotalW,
          'colSegments pixel conservation'
        );

        if (win.spanningCells.length > 0) {
          reachedSpanClip = true;
          for (const sc of win.spanningCells) {
            assert(
              sc.visibleRowStart >= sc.row &&
                sc.visibleRowEnd <= sc.row + sc.rowSpan - 1 &&
                sc.visibleColStart >= sc.col &&
                sc.visibleColEnd <= sc.col + sc.colSpan - 1,
              'clipped span intersection out of span bounds'
            );
          }
        }

        // Verify cellRect and cellAtPoint agreement on a sampled cell.
        const probeR = Math.floor(rng() * refRows.length);
        const probeC = Math.floor(rng() * refCols.length);
        const rect = map.cellRect(probeR, probeC);

        assert(rect !== null, 'cellRect returned null for valid coordinate');
        if (rect) {
          const rStart = refTrackOffset(
            refRows,
            rect.row,
            defaultRowHeight,
            pagedRows
          );
          const rEnd = refTrackOffset(
            refRows,
            rect.row + rect.rowSpan - 1,
            defaultRowHeight,
            pagedRows
          );
          const cStart = refTrackOffset(
            refCols,
            rect.col,
            defaultColWidth,
            false
          );
          const cEnd = refTrackOffset(
            refCols,
            rect.col + rect.colSpan - 1,
            defaultColWidth,
            false
          );

          assertApprox(rect.top, rStart.top, 'cellRect.top');
          assertApprox(rect.bottom, rEnd.bottom, 'cellRect.bottom');
          assertApprox(rect.left, cStart.top, 'cellRect.left');
          assertApprox(rect.right, cEnd.bottom, 'cellRect.right');

          if (rect.width > 0 && rect.height > 0) {
            const hit = map.cellAtPoint(
              rect.left + rect.width * 0.5,
              rect.top + rect.height * 0.5
            );

            assert(
              hit !== null && hit.row === rect.row && hit.col === rect.col,
              `cellAtPoint mismatch: expected (${rect.row},${rect.col}), got (${hit?.row},${hit?.col})`
            );
          }
        }
      }
    }
  }

  assertReached('grid-pinned-shrink', reachedPinnedShrink);
  assertReached('grid-paged-conservation', reachedPagedConservation);
  assertReached('grid-span-clip', reachedSpanClip);
  assertReached('grid-stale-key-reject', reachedStaleKeyReject);
};

// Check 2: 50,000 x 50 Scale, Bounded Staircase Spans, Paged Row Breaks, #23 Selection

const runScaleAndSelectionGate = () => {
  const ROWS = 50_000;
  const COLS = 50;

  // Build adversarial alternating 2-row staircase + 50,000-row full-height span.
  const adversarialSpans: GridCellSpan[] = [
    { col: 0, colSpan: 1, row: 1, rowSpan: ROWS - 1 },
  ];

  for (let r = 2; r < 1000; r += 2) {
    adversarialSpans.push({ col: 1, colSpan: 1, row: r, rowSpan: 2 });
    adversarialSpans.push({ col: 2, colSpan: 1, row: r + 1, rowSpan: 2 });
  }

  let bigMap = createGridWindowMap({
    colCount: COLS,
    defaultColWidth: 120,
    defaultRowHeight: 36,
    pinnedCols: 1,
    pinnedRows: 1,
    rowCount: ROWS,
    spans: adversarialSpans,
  });

  // Apply 500 page breaks across rows 1..49,999 (simulating a multi-hundred-page table).
  const rowKeys = new Array<string>(ROWS);
  const pushes = [];

  for (let r = 0; r < ROWS; r += 1) {
    rowKeys[r] = bigMap.rowKeyAt(r) as string;
  }
  for (let r = 100; r < ROWS; r += 100) {
    pushes.push({
      index: r,
      key: rowKeys[r] as NodeKey,
      pageBreakPush: 168,
    });
  }
  bigMap = bigMap.applyRowPageBreakPushes(pushes, true);

  const expectedPagedHeight = ROWS * 36 + pushes.length * 168;

  assertApprox(
    bigMap.totalHeight,
    expectedPagedHeight,
    '50k paged totalHeight'
  );

  const win = bigMap.window({
    colOverscan: 1,
    retainedCells: [{ col: 49, row: 0 }],
    rowOverscan: 2,
    scrollLeft: 1200,
    scrollTop: 900_000,
    viewportHeight: 600,
    viewportWidth: 960,
  });

  const mountedCells = win.mountedRows.length * win.mountedCols.length;

  assert(
    mountedCells <= 400,
    `50k x 50 adversarial-span window exceeded 400-cell bound: mounted ${mountedCells} (${win.mountedRows.length}x${win.mountedCols.length})`
  );
  assert(
    win.spanningCells.some((s) => s.row === 1 && s.rowSpan === ROWS - 1),
    '50k-row crossing span must be reported as clipped spanningCell'
  );

  let conservedHeight = 0;

  for (const seg of win.rowSegments) {
    conservedHeight +=
      seg.kind === 'mounted' ? seg.size + seg.pageBreakPush : seg.size;
  }
  assertApprox(
    conservedHeight,
    expectedPagedHeight,
    '50k paged row-break conservation across unmounted gaps'
  );

  // Verify O(1) span-free `#23` resolveGridSelectionInWindow on a 5,000 x 50 live AST table.
  const astRows = isLight ? 1500 : 5000;
  const astCols = 50;
  const GridTestSchemaPlugin = definePlugin('grid-window-test-schema', {
    schema: {
      elements: {
        p: schema.element.textBlock(),
        table: {
          content: schema.content.types(['tr'], {
            default: { type: 'tr' },
            min: 1,
          }),
          structure: { kind: 'grid', role: 'grid' },
        },
        td: {
          content: schema.content.types(['p'], {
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
          structure: { kind: 'grid', role: 'row' },
        },
      },
    },
  });
  const makeRow = (r: number): Element => ({
    children: Array.from({ length: astCols }, (_, c) => ({
      children: [{ children: [{ text: `${r}:${c}` }], type: 'p' }],
      type: 'td',
    })),
    type: 'tr',
  });
  const tableNode: Element = {
    children: Array.from({ length: astRows }, (_, r) => makeRow(r)),
    type: 'table',
  };
  const editor = createEditor({
    initialValue: [tableNode],
    plugins: [GridTestSchemaPlugin],
  });

  const fullGridSel = SelectionApi.grid({
    anchorCellPath: [0, 0, 0],
    focusCellPath: [0, astRows - 1, astCols - 1],
  });
  const mountedWindowRows = Array.from({ length: 18 }, (_, i) => 500 + i);
  const mountedWindowCols = Array.from({ length: 8 }, (_, i) => 10 + i);
  const windowed = getSelectionGridInWindow(editor, fullGridSel, {
    hasSpans: false,
    mountedCols: mountedWindowCols,
    mountedRows: mountedWindowRows,
  });

  if (windowed === null) {
    throw new Error('getSelectionGridInWindow returned null');
  }
  assert(
    windowed.cellPaths.length === 18 * 8 + 2,
    `expected 146 windowed + endpoint paths, got ${windowed.cellPaths.length}`
  );
  assert(
    windowed.bounds.minRow === 0 &&
      windowed.bounds.maxRow === astRows - 1 &&
      windowed.bounds.minCol === 0 &&
      windowed.bounds.maxCol === astCols - 1,
    'windowed grid selection bounds mismatch'
  );

  // Ragged row with rowSpan from earlier row must close selection bounds cleanly.
  const raggedEditor = createEditor({
    initialValue: [
      {
        children: [
          {
            children: [
              {
                children: [{ children: [{ text: 'A' }], type: 'p' }],
                type: 'td',
              },
              {
                children: [{ children: [{ text: 'B' }], type: 'p' }],
                type: 'td',
              },
              {
                children: [{ children: [{ text: 'C' }], type: 'p' }],
                type: 'td',
              },
              {
                children: [{ children: [{ text: 'D' }], type: 'p' }],
                colSpan: 2,
                rowSpan: 2,
                type: 'td',
              },
            ],
            type: 'tr',
          },
          {
            children: [
              {
                children: [{ children: [{ text: 'E' }], type: 'p' }],
                type: 'td',
              },
            ],
            type: 'tr',
          },
          {
            children: [
              {
                children: [{ children: [{ text: 'F' }], type: 'p' }],
                type: 'td',
              },
              {
                children: [{ children: [{ text: 'G' }], type: 'p' }],
                type: 'td',
              },
              {
                children: [{ children: [{ text: 'H' }], type: 'p' }],
                type: 'td',
              },
              {
                children: [{ children: [{ text: 'I' }], type: 'p' }],
                type: 'td',
              },
            ],
            type: 'tr',
          },
        ],
        type: 'table',
      },
    ],
    plugins: [GridTestSchemaPlugin],
  });
  const raggedResolved = raggedEditor.read((state) =>
    state.selection.grid(
      SelectionApi.grid({
        anchorCellPath: [0, 1, 0],
        focusCellPath: [0, 2, 3],
      })
    )
  );

  if (!raggedResolved) {
    throw new Error('ragged rowSpan grid selection returned null');
  }
  assert(
    raggedResolved.bounds.minRow === 0 &&
      raggedResolved.bounds.maxRow === 2 &&
      raggedResolved.bounds.minCol === 0 &&
      raggedResolved.bounds.maxCol === 4,
    `ragged rowSpan bounds failed: ${JSON.stringify(raggedResolved.bounds)}`
  );

  // Retained off-viewport spanning cell must still appear in GridWindowMap.spanningCells.
  const retainedSpanMap = createGridWindowMap({
    colCount: 10,
    rowCount: 1000,
    spans: [{ col: 2, colSpan: 2, row: 5, rowSpan: 1 }],
  });
  const retainedSpanWin = retainedSpanMap.window({
    colOverscan: 0,
    retainedCells: [{ col: 2, row: 5 }],
    rowOverscan: 0,
    scrollLeft: 0,
    scrollTop: 555 * 36,
    viewportHeight: 360,
    viewportWidth: 600,
  });

  assert(
    retainedSpanWin.spanningCells.some((s) => s.row === 5 && s.col === 2),
    'retained off-viewport span missing from spanningCells'
  );

  // Verify sparse vs dense table row span groups parity.
  const sparseSpans = [
    { row: 2, rowSpan: 4 },
    { row: 4, rowSpan: 3 },
    { row: 10, rowSpan: 2 },
  ];
  const denseRows: TableRowCellSpan[][] = Array.from({ length: 16 }, () => [
    { colSpan: 1, rowSpan: 1 },
    { colSpan: 1, rowSpan: 1 },
  ]);

  denseRows[2][0] = { colSpan: 1, rowSpan: 4 };
  denseRows[4][1] = { colSpan: 1, rowSpan: 3 };
  denseRows[10][0] = { colSpan: 1, rowSpan: 2 };
  const denseGroups = computeTableRowSpanGroups(denseRows);
  const sparseGroups = computeSparseTableRowSpanGroups(16, sparseSpans);

  assert(
    denseGroups.length === sparseGroups.length &&
      denseGroups.every((v, idx) => v === sparseGroups[idx]),
    `sparse row-span groups diverged: dense=${denseGroups.join(',')} sparse=${sparseGroups.join(',')}`
  );

  // Verify paged table row breaks with sparse groups.
  const tableMetrics = resolvePageMetrics({ margins: 72, preset: 'letter' });
  const rowBreakRes = computeTableRowBreaks(
    {
      blockTop: 72,
      firstRowOffset: 0,
      groupStartRow: sparseGroups,
      pinnedHeaderRowCount: 1,
      rowHeights: Array.from({ length: 16 }, () => 120),
      rowKeys: Array.from({ length: 16 }, (_, i) => `tr:${i}`),
    },
    tableMetrics
  );

  assert(
    rowBreakRes.breaks.size > 0 && rowBreakRes.addedHeight > 0,
    'expected table row breaks'
  );
  assertReached('scale-50k-window-and-sparse-breaks', true);
};

// Check 3: balancePageColumns Minimax Optimality Oracle & Margin Collapse Inverse

/** Independent exhaustive O(G^2 * C) DP oracle for single-band minimax optimality. */
const exhaustiveMinimaxOracle = (
  blocks: readonly ColumnBalanceBlock[],
  columnCount: number
): number => {
  // Group keepWithNext chains.
  const groups: Array<{
    breakBefore: boolean;
    height: number;
    leadingMargin: number;
  }> = [];
  let i = 0;

  while (i < blocks.length) {
    const first = blocks[i];
    let h = Math.max(0, first.height);
    let end = i;

    while (
      blocks[end].keepWithNext &&
      end + 1 < blocks.length &&
      !blocks[end + 1].columnBreakBefore
    ) {
      end += 1;
      h +=
        (blocks[end].collapsedMarginTop ?? 0) + Math.max(0, blocks[end].height);
    }
    groups.push({
      breakBefore: Boolean(first.columnBreakBefore),
      height: Math.max(0, h),
      leadingMargin: first.collapsedMarginTop ?? 0,
    });
    i = end + 1;
  }

  const n = groups.length;

  if (n === 0) return 0;

  const segCost = (a: number, b: number): number => {
    let h = groups[a].height;

    for (let k = a + 1; k <= b; k += 1) {
      if (groups[k].breakBefore) return Number.POSITIVE_INFINITY;
      h = Math.max(0, h + groups[k].leadingMargin + groups[k].height);
    }

    return h;
  };

  const dp = Array.from({ length: columnCount + 1 }, () =>
    new Array<number>(n + 1).fill(Number.POSITIVE_INFINITY)
  );

  for (let c = 0; c <= columnCount; c += 1) dp[c][0] = 0;

  for (let c = 1; c <= columnCount; c += 1) {
    for (let end = 1; end <= n; end += 1) {
      let best = dp[c - 1][end];

      for (let split = 0; split < end; split += 1) {
        const prev = dp[c - 1][split];

        if (!Number.isFinite(prev)) continue;
        const cost = segCost(split, end - 1);

        if (!Number.isFinite(cost)) continue;
        const cand = Math.max(prev, cost);

        if (cand < best) best = cand;
      }
      dp[c][end] = best;
    }
  }

  return dp[columnCount][n];
};

const runColumnBalanceOracle = () => {
  const rng = createPrng(BASE_SEED + 303);
  const trials = isLight ? 40 : 120;
  let reachedNegativeMarginDP = false;
  let reachedSpanAllBand = false;
  let reachedSeparatorLines = false;

  for (let trial = 0; trial < trials; trial += 1) {
    const colCount = 2 + Math.floor(rng() * 5);
    const blockCount = 2 + Math.floor(rng() * 18);
    const includeNegative = trial % 5 === 0;
    const blocks: ColumnBalanceBlock[] = [];

    for (let i = 0; i < blockCount; i += 1) {
      const margin =
        includeNegative && rng() < 0.25
          ? -Math.floor(rng() * 12)
          : Math.floor(rng() * 16);

      blocks.push({
        collapsedMarginTop: margin,
        columnBreakBefore: i > 0 && rng() < 0.08,
        height: 16 + Math.floor(rng() * 90),
        keepWithNext: i < blockCount - 1 && rng() < 0.12,
        key: `b:${i}`,
      });
    }

    const expectedOpt = exhaustiveMinimaxOracle(blocks, colCount);

    if (!Number.isFinite(expectedOpt)) continue;

    const columns: PageColumns = {
      count: colCount,
      fill: 'balance',
      separator: trial % 2 === 0,
      spacePx: 24,
    };
    const res = balancePageColumns(blocks, {
      columns,
      contentWidth: 672,
      originLeft: 72,
      originTop: 72,
    });

    assert(
      res.consumedCount === blocks.length,
      'unbounded band must consume all blocks'
    );
    assertApprox(
      res.bandHeight,
      expectedOpt,
      `trial=${trial} colCount=${colCount} minimax optimality`,
      0.05
    );
    if (includeNegative) reachedNegativeMarginDP = true;
    if (columns.separator && res.separatorLines.length === colCount - 1) {
      reachedSeparatorLines = true;
    }

    // Verify zero vertical overlap within every column and exact column widths.
    const geom = resolveColumnGeometry(columns, 672);
    const lastBottomByCol = new Array<number>(colCount).fill(72);

    for (const a of res.assignments) {
      assertApprox(a.width, geom.columnWidth, 'assignment column width');
      assertApprox(
        a.left,
        72 + a.columnIndex * (geom.columnWidth + geom.spacePx),
        'assignment column left'
      );
      if (!includeNegative) {
        assert(
          a.top >= lastBottomByCol[a.columnIndex] - 0.5,
          `vertical overlap in col ${a.columnIndex}`
        );
      }
      lastBottomByCol[a.columnIndex] =
        a.top + (blocks[a.blockIndex]?.height ?? 0);
    }
  }

  // Test `columnSpan: 'all'` splitting a page into upper and lower balanced bands.
  const mixedBlocks: ColumnBalanceBlock[] = [
    { height: 80, key: 'm0' },
    { height: 80, key: 'm1' },
    { columnSpan: 'all', height: 50, key: 'm2' },
    { height: 60, key: 'm3' },
    { height: 60, key: 'm4' },
  ];
  const mixedRes = balancePageColumns(mixedBlocks, {
    columns: { count: 2, fill: 'balance', separator: true, spacePx: 36 },
    contentWidth: 672,
    originLeft: 72,
    originTop: 72,
  });

  assert(mixedRes.consumedCount === 5, 'span-all mixed blocks consumed');
  assertApprox(
    mixedRes.bandHeight,
    80 + 50 + 60,
    'span-all stacked bandHeight'
  );
  assertApprox(mixedRes.assignments[2].width, 672, 'span-all full width');
  assertApprox(mixedRes.assignments[3].top, 72 + 80 + 50, 'lower band top');
  reachedSpanAllBand = true;

  // Verify exact CSS 2.1 §8.3.1 margin-collapse inverse via multi-column slicing across prevBottom signs.
  const collapseSettings: PageSettings = {
    columns: { count: 2, fill: 'balance', spacePx: 24 },
    margins: 72,
    preset: 'letter',
  };
  const collapseMetrics = resolvePageMetrics(collapseSettings);

  for (const prevBottom of [-24, -8, 0, 8, 16, 32]) {
    const blocks: PageFlowBlock[] = [
      {
        collapsedMarginTop: 0,
        height: 120,
        key: 'mc-0',
      },
      {
        collapsedMarginTop: collapseVerticalMargins(prevBottom, 12),
        height: 120,
        key: 'mc-1',
        prevMarginBottom: prevBottom,
      },
    ];
    const sliced = computePageBreaks(blocks, collapseMetrics, collapseSettings);
    const secondBreak = sliced.breaksByKey.get('mc-1');

    assert(secondBreak !== undefined, 'column 2 break emitted');
    const desiredGap = -120;
    const collapsed = collapseVerticalMargins(
      prevBottom,
      secondBreak.appliedMarginTop
    );

    assertApprox(
      collapsed,
      desiredGap,
      `CSS 2.1 collapse inverse prevBottom=${prevBottom} desired=${desiredGap}`
    );
  }

  // Verify PageColumns codec round-trip with `fill`.
  const encoded = pageSettingsCodec.encode({
    columns: { count: 3, fill: 'auto', separator: true, spacePx: 28 },
    margins: 72,
    preset: 'letter',
  });
  const decoded = pageSettingsCodec.decode(encoded);

  assert(
    decoded.columns?.count === 3 &&
      decoded.columns.fill === 'auto' &&
      decoded.columns.separator === true &&
      decoded.columns.spacePx === 28,
    'pageSettingsCodec PageColumns.fill round-trip failed'
  );

  assertReached('columns-negative-margin-dp', reachedNegativeMarginDP);
  assertReached('columns-span-all-band', reachedSpanAllBand);
  assertReached('columns-separator-lines', reachedSeparatorLines);
};

// Check 4: Multi-Column Full vs Incremental Slicer Parity + Continuous Sections

const runMultiColumnSlicerParity = () => {
  const metrics = resolvePageMetrics({ margins: 72, preset: 'letter' });
  const twoColSettings: PageSettings = {
    columns: { count: 2, fill: 'balance', separator: true, spacePx: 36 },
    margins: 72,
    preset: 'letter',
  };
  const threeColSettings: PageSettings = {
    columns: { count: 3, fill: 'balance', separator: false, spacePx: 24 },
    margins: 72,
    preset: 'letter',
  };

  // Counterexample A (Sol C7): [10, 10, 10, 10] -> [10, 10, 10, 30] shifts 2|2 to 3|1.
  const solBase: PageFlowBlock[] = [0, 1, 2, 3].map((i) => ({
    collapsedMarginTop: 0,
    height: 10,
    key: `s${i}`,
  }));
  const solPrev = computePageBreaks(solBase, metrics, twoColSettings);

  assert(
    solPrev.blockColumns?.[2] === 1 && solPrev.blockColumns?.[3] === 1,
    'Sol base should split 2|2'
  );
  const solNextItems: PageFlowBlock[] = solBase.map((b, i) =>
    i === 3 ? { ...b, height: 30 } : b
  );
  const solInc = computeIncrementalPageBreaks(
    solPrev,
    solNextItems,
    [3],
    metrics,
    twoColSettings
  );
  const solFull = computePageBreaks(solNextItems, metrics, twoColSettings);

  assert(
    solInc.blockColumns?.[2] === 0 && solInc.blockColumns?.[3] === 1,
    'Sol incremental must rebalance block 2 into col 0'
  );
  assert(
    samePageLayoutSnapshot(
      buildPageLayoutSnapshot(
        solInc.pageCount,
        twoColSettings,
        24,
        solInc.pages
      ),
      buildPageLayoutSnapshot(
        solFull.pageCount,
        twoColSettings,
        24,
        solFull.pages
      )
    ),
    'Sol incremental vs full snapshot mismatch'
  );

  // Counterexample B (Fable C3): 3 cols [200, 100, 100, 50] -> [150, 100, 100, 50].
  const fableBase: PageFlowBlock[] = [200, 100, 100, 50].map((h, i) => ({
    collapsedMarginTop: 0,
    height: h,
    key: `f${i}`,
  }));
  const fablePrev = computePageBreaks(fableBase, metrics, threeColSettings);
  const fableNextItems = fableBase.map((b, i) =>
    i === 0 ? { ...b, height: 150 } : b
  );
  const fableInc = computeIncrementalPageBreaks(
    fablePrev,
    fableNextItems,
    [0],
    metrics,
    threeColSettings
  );
  const fableFull = computePageBreaks(
    fableNextItems,
    metrics,
    threeColSettings
  );

  for (let i = 0; i < fableNextItems.length; i += 1) {
    assert(
      fableInc.blockColumns?.[i] === fableFull.blockColumns?.[i] &&
        Math.abs(
          (fableInc.blockTops[i] ?? 0) - (fableFull.blockTops[i] ?? 0)
        ) <= 1e-3,
      `Fable counterexample diverged at block ${i}`
    );
  }

  // Continuous section break: 2-col balanced band above 1-col band on the SAME page.
  const continuousSettings: PageSettings = {
    margins: 72,
    preset: 'letter',
    sections: [
      {
        afterBlockIndex: 3,
        columns: { count: 2, fill: 'balance', separator: true, spacePx: 36 },
      },
      { breakType: 'continuous', columns: { count: 1 } },
    ],
  };
  const contBlocks: PageFlowBlock[] = [
    { collapsedMarginTop: 0, height: 120, key: 'c0' },
    { collapsedMarginTop: 0, height: 100, key: 'c1' },
    { collapsedMarginTop: 0, height: 80, key: 'c2' },
    { collapsedMarginTop: 0, height: 60, key: 'c3' },
    { collapsedMarginTop: 0, height: 90, key: 'c4', prevMarginBottom: 12 },
  ];
  const contSlice = computePageBreaks(contBlocks, metrics, continuousSettings);

  assert(
    contSlice.pageCount === 1,
    'continuous 2-col -> 1-col should stay on page 1'
  );
  assert(
    (contSlice.blockTops[4] ?? 0) >= 72 + 200 - 0.5,
    `1-col block after balanced 2-col section must clear tallest column: got ${contSlice.blockTops[4]}`
  );
  assert(
    (contSlice.blockWidths?.[4] ?? 0) === metrics.contentWidth,
    '1-col continuous section block must restore full contentWidth'
  );

  // Randomized multi-page full vs incremental parity (growth, shrink, insert, delete).
  const rng = createPrng(BASE_SEED + 404);
  const trials = isLight ? 15 : 40;

  for (let trial = 0; trial < trials; trial += 1) {
    const count = 24 + Math.floor(rng() * 40);
    const settings: PageSettings = {
      columns: {
        count: 2 + Math.floor(rng() * 2),
        fill: trial % 3 === 0 ? 'auto' : 'balance',
        separator: true,
        spacePx: 28,
      },
      margins: 72,
      preset: 'letter',
    };
    const items: PageFlowBlock[] = Array.from({ length: count }, (_, i) => ({
      collapsedMarginTop: Math.floor(rng() * 12),
      columnSpan: i > 0 && rng() < 0.06 ? 'all' : undefined,
      height: 60 + Math.floor(rng() * 140),
      key: `p${trial}:${i}`,
      prevMarginBottom: Math.floor(rng() * 12),
    }));

    const prev = computePageBreaks(items, metrics, settings);
    const dirtyIdx = Math.floor(rng() * count);
    const nextItems = items.slice();

    // Mutate height (shrink or grow) at dirtyIdx.
    nextItems[dirtyIdx] = {
      ...nextItems[dirtyIdx],
      height: 30 + Math.floor(rng() * 220),
    };

    const inc = computeIncrementalPageBreaks(
      prev,
      nextItems,
      [dirtyIdx],
      metrics,
      settings
    );
    const full = computePageBreaks(nextItems, metrics, settings);

    assert(
      inc.pageCount === full.pageCount,
      `trial=${trial} pageCount diverged: inc=${inc.pageCount} full=${full.pageCount}`
    );
    for (let i = 0; i < nextItems.length; i += 1) {
      assert(
        inc.blockPages[i] === full.blockPages[i] &&
          inc.blockColumns?.[i] === full.blockColumns?.[i] &&
          Math.abs((inc.blockTops[i] ?? 0) - (full.blockTops[i] ?? 0)) <= 0.5 &&
          Math.abs((inc.blockLefts?.[i] ?? 0) - (full.blockLefts?.[i] ?? 0)) <=
            0.5,
        `trial=${trial} block=${i} inc vs full diverged`
      );
    }
  }

  // Panel regressions: mid-page overflow deferral, multi-page splittable blocks,
  // negative-margin band height, prevMarginBottom incremental fast path, and O(N) convergence.
  const spanThenBig = computePageBreaks(
    [
      { collapsedMarginTop: 0, columnSpan: 'all', height: 700, key: 's0' },
      { collapsedMarginTop: 0, height: 400, key: 's1' },
    ],
    metrics,
    twoColSettings
  );

  assert(
    spanThenBig.blockPages[0] === 0 && spanThenBig.blockPages[1] === 1,
    `block exceeding remaining height after span-all must move to page 1, got page ${spanThenBig.blockPages[1]}`
  );

  const contMidOverflow = computePageBreaks(
    [
      { collapsedMarginTop: 0, height: 800, key: 'cm0' },
      { collapsedMarginTop: 0, height: 200, key: 'cm1' },
      { collapsedMarginTop: 0, height: 200, key: 'cm2' },
    ],
    metrics,
    {
      margins: 72,
      preset: 'letter',
      sections: [
        { afterBlockIndex: 0, columns: { count: 1 } },
        { breakType: 'continuous', columns: { count: 2, fill: 'balance' } },
      ],
    }
  );

  assert(
    contMidOverflow.blockPages[1] === 1 && contMidOverflow.blockPages[2] === 1,
    `continuous 2-col section overflowing page 0 must move to page 1, got ${contMidOverflow.blockPages[1]}`
  );

  const directAutoOverflow = balancePageColumns(
    [
      { height: 100, key: 'a0' },
      { height: 250, key: 'a1' },
    ],
    {
      columns: { count: 2, fill: 'auto' },
      contentWidth: 672,
      maxColumnHeight: 200,
    }
  );

  assert(
    directAutoOverflow.consumedCount === 1 &&
      directAutoOverflow.bandHeight <= 200 + 0.5,
    `auto overflow must stop at consumedCount=1, got ${directAutoOverflow.consumedCount} height=${directAutoOverflow.bandHeight}`
  );

  const midPageReject = balancePageColumns([{ height: 300, key: 'm0' }], {
    columns: { count: 2, fill: 'balance' },
    contentWidth: 672,
    maxColumnHeight: 50,
    pageHasContent: true,
  });

  assert(
    midPageReject.consumedCount === 0,
    `mid-page oversized band must return consumedCount=0, got ${midPageReject.consumedCount}`
  );

  const negMarginBand = balancePageColumns(
    [
      { collapsedMarginTop: 0, height: 10, key: 'n0' },
      { collapsedMarginTop: -20, height: 10, key: 'n1' },
      { collapsedMarginTop: 0, columnSpan: 'all', height: 20, key: 'n2' },
    ],
    {
      columns: { count: 2, fill: 'auto' },
      contentWidth: 672,
      maxColumnHeight: 500,
    }
  );

  assert(
    (negMarginBand.assignments[2]?.top ?? 0) >= 10 - 0.5,
    `spanning block after negative-margin band must clear earlier blocks, got top=${negMarginBand.assignments[2]?.top}`
  );

  // Oversized splittable table in multi-column run: starts on page 0 and never overlaps followers.
  const multiPageTableItems: PageFlowBlock[] = [
    { collapsedMarginTop: 0, height: 40, key: 't_p0' },
    { collapsedMarginTop: 0, height: 2280, key: 't_tbl', splittable: true },
    { collapsedMarginTop: 0, height: 40, key: 't_p1' },
    { collapsedMarginTop: 0, height: 40, key: 't_p2' },
  ];
  const multiPageTableSlice = computePageBreaks(
    multiPageTableItems,
    metrics,
    twoColSettings
  );

  assert(
    multiPageTableSlice.blockPages[1] === 0 &&
      Math.abs((multiPageTableSlice.blockTops[1] ?? 0) - 112) <= 0.5,
    `splittable table should start on page 0 at 112, got page=${multiPageTableSlice.blockPages[1]} top=${multiPageTableSlice.blockTops[1]}`
  );
  assert(
    (multiPageTableSlice.blockTops[2] ?? 0) >= 2392 - 0.5,
    `follower after 2280px table must not overlap (expected >= 2392), got ${multiPageTableSlice.blockTops[2]}`
  );

  // Incremental edit after a 3000px table must match full computePageBreaks.
  const tallItems: PageFlowBlock[] = [
    { collapsedMarginTop: 0, height: 3000, key: 'tall0', splittable: true },
    { collapsedMarginTop: 0, height: 100, key: 'tall1' },
    { collapsedMarginTop: 0, height: 80, key: 'tall2' },
  ];
  const tallPrev = computePageBreaks(tallItems, metrics, twoColSettings);
  const tallNext = tallItems.map((it, idx) =>
    idx === 1 ? { ...it, height: 40 } : it
  );
  const tallInc = computeIncrementalPageBreaks(
    tallPrev,
    tallNext,
    [1],
    metrics,
    twoColSettings
  );
  const tallFull = computePageBreaks(tallNext, metrics, twoColSettings);

  for (let i = 0; i < tallNext.length; i += 1) {
    assert(
      tallInc.blockPages[i] === tallFull.blockPages[i] &&
        Math.abs((tallInc.blockTops[i] ?? 0) - (tallFull.blockTops[i] ?? 0)) <=
          0.5,
      `tall table incremental diverged at block ${i}`
    );
  }

  // prevMarginBottom mutation must bypass unchanged fast path.
  const mbBase: PageFlowBlock[] = [
    { collapsedMarginTop: 0, height: 100, key: 'mb0', prevMarginBottom: 0 },
    { collapsedMarginTop: 0, height: 100, key: 'mb1', prevMarginBottom: 0 },
  ];
  const mbPrev = computePageBreaks(mbBase, metrics, twoColSettings);
  const mbNext: PageFlowBlock[] = [
    mbBase[0],
    { collapsedMarginTop: 0, height: 100, key: 'mb1', prevMarginBottom: 24 },
  ];
  const mbInc = computeIncrementalPageBreaks(
    mbPrev,
    mbNext,
    [1],
    metrics,
    twoColSettings
  );
  const mbFull = computePageBreaks(mbNext, metrics, twoColSettings);

  assertApprox(
    mbInc.breaksByKey.get('mb1')?.appliedMarginTop ?? 0,
    mbFull.breaksByKey.get('mb1')?.appliedMarginTop ?? 0,
    'prevMarginBottom incremental fast-path stale appliedMarginTop'
  );

  // O(N) multi-column scale & incremental early-cutoff convergence.
  const largeCount = isLight ? 1200 : 5000;
  const largeItems: PageFlowBlock[] = Array.from(
    { length: largeCount },
    (_, i) => ({
      collapsedMarginTop: 8,
      height: 60,
      key: `lg:${i}`,
      prevMarginBottom: 8,
    })
  );
  const largePrev = computePageBreaks(largeItems, metrics, twoColSettings);
  const largeEdited = largeItems.slice();

  largeEdited[200] = { ...largeEdited[200], height: 64 };
  const largeInc = computeIncrementalPageBreaks(
    largePrev,
    largeEdited,
    [200],
    metrics,
    twoColSettings,
    { trustedPrefix: true }
  );
  const largeFull = computePageBreaks(largeEdited, metrics, twoColSettings);

  assert(
    largeInc.pageCount === largeFull.pageCount &&
      largeInc.work.blocksVisited < 400,
    `multi-column incremental should converge early (<400 visited), visited=${largeInc.work.blocksVisited}`
  );

  // Round 2 regressions:
  // 1. Multi-column incremental rewind across earlier-column spill (Sol R2 C2).
  const spillRewindBase: PageFlowBlock[] = [650, 600, 300, 700, 700, 700].map(
    (h, i) => ({
      collapsedMarginTop: 0,
      height: h,
      keepWithNext: i === 0,
      key: `sr${i}`,
    })
  );
  const spillRewindPrev = computePageBreaks(
    spillRewindBase,
    metrics,
    twoColSettings
  );
  const spillRewindNext = spillRewindBase.map((it, i) =>
    i === 5 ? { ...it, height: 690 } : it
  );
  const spillRewindInc = computeIncrementalPageBreaks(
    spillRewindPrev,
    spillRewindNext,
    [5],
    metrics,
    twoColSettings
  );
  const spillRewindFull = computePageBreaks(
    spillRewindNext,
    metrics,
    twoColSettings
  );

  for (let i = 0; i < spillRewindNext.length; i += 1) {
    assert(
      spillRewindInc.blockPages[i] === spillRewindFull.blockPages[i] &&
        Math.abs(
          (spillRewindInc.blockTops[i] ?? 0) -
            (spillRewindFull.blockTops[i] ?? 0)
        ) <= 0.5,
      `spill-rewind incremental diverged at block ${i}: inc=${spillRewindInc.blockTops[i]} full=${spillRewindFull.blockTops[i]}`
    );
  }

  // 2. Negative-margin keep-group maxBottom prevents mid-page overflow (Sol R2 W1).
  const negKeepRes = balancePageColumns(
    [
      { collapsedMarginTop: 0, height: 80, keepWithNext: true, key: 'nk0' },
      { collapsedMarginTop: -75, height: 10, key: 'nk1' },
    ],
    {
      columns: { count: 2, fill: 'balance' },
      contentWidth: 672,
      maxColumnHeight: 62,
      pageContentHeight: 912,
      pageHasContent: true,
    }
  );

  assert(
    negKeepRes.consumedCount === 0,
    `negative-margin keep group exceeding remaining 62px must defer, got consumedCount=${negKeepRes.consumedCount}`
  );

  // 3. Long keepWithNext chain caps at pageContentHeight instead of stacking across pages (Fable R2 W1).
  const keepChainItems: PageFlowBlock[] = Array.from(
    { length: 20 },
    (_, i) => ({
      collapsedMarginTop: 0,
      height: 100,
      keepWithNext: i < 19,
      key: `kc${i}`,
    })
  );
  const keepChainSlice = computePageBreaks(
    keepChainItems,
    metrics,
    twoColSettings
  );

  for (let i = 0; i < keepChainItems.length; i += 1) {
    const p = keepChainSlice.pages[keepChainSlice.blockPages[i] ?? 0];
    const pageContentEnd = p.top + p.contentRect.top + p.contentRect.height;

    assert(
      (keepChainSlice.blockTops[i] ?? 0) + 100 <= pageContentEnd + 0.5,
      `keepWithNext chain overflowed page at block ${i}`
    );
  }

  // 4. Droppable large leading margin on block 0 must not trigger premature lookahead split (Sol R2 W2).
  const hugeMarginSlice = computePageBreaks(
    [
      { collapsedMarginTop: 5000, height: 20, key: 'hm0' },
      { collapsedMarginTop: 0, height: 20, key: 'hm1' },
    ],
    metrics,
    twoColSettings
  );

  assert(
    hugeMarginSlice.pageCount === 1 && hugeMarginSlice.blockPages[1] === 0,
    `large droppable leading margin must keep two 20px blocks on page 1, got pageCount=${hugeMarginSlice.pageCount}`
  );

  assertReached('multicolumn-incremental-parity', true);
  assertReached('multicolumn-continuous-section', true);
};

// Calibration (non-vacuous must-fail probes proving the oracle catches bugs)

const runCalibration = () => {
  assertCalibration(
    'stale-key-measurement-must-reject',
    'calibration-height-mismatch',
    () => {
      const m = createGridWindowMap({ colCount: 2, rowCount: 4 });
      const k0 = m.rowKeyAt(0);

      if (!k0) throw new Error('missing synthetic row key');
      const updated = m.setRowsMeasured([
        { expectedKey: 'wrong' as NodeKey, height: 200, row: 0 },
      ]);

      if (updated.rowHeightAt(0) === 200) {
        throw new Error('accepted stale key');
      }
      const valid = m.setRowsMeasured([
        { expectedKey: k0, height: 200, row: 0 },
      ]);

      if (valid.rowHeightAt(0) !== 200) {
        throw new Error('rejected valid key');
      }
      assertApprox(valid.rowHeightAt(0), 36, 'calibration-height-mismatch');
    }
  );

  assertCalibration(
    'minimax-suboptimal-split-must-fail',
    'suboptimal-2-2-height',
    () => {
      const blocks: ColumnBalanceBlock[] = [
        { height: 10, key: 'a' },
        { height: 10, key: 'b' },
        { height: 10, key: 'c' },
        { height: 30, key: 'd' },
      ];
      const opt = exhaustiveMinimaxOracle(blocks, 2);

      // Optimal is 30 (3|1). Deliberately assert suboptimal 40 (2|2) fails.
      assertApprox(opt, 40, 'suboptimal-2-2-height');
    }
  );
};

runCalibration();
runGridWindowDifferentialOracle();
runScaleAndSelectionGate();
runColumnBalanceOracle();
runMultiColumnSlicerParity();

console.log(
  `[grid-window-columns-invariants] PASS (${isLight ? 'light' : 'full'}, seed=${BASE_SEED})`
);
