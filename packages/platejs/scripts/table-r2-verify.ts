import { resolve } from 'node:path';
import { gzipSync } from 'node:zlib';

import {
  childrenGet,
  createEditor,
  type ElementNode,
  isElementNode,
  readCoreWork,
  textInsert,
  undo,
} from 'platejs';

import type { BatchSpliceGroup } from '../src/core/contracts';
import {
  createEmptyCell,
  TableMap,
  TablePlugin,
  tableCanSplit,
  tableInsertColumn,
  tableInsertRow,
  tableLockState,
  tableMoveColumn,
  tableRemoveColumn,
  tableRemoveRow,
} from '../src/features/table';
import { denseCowTablePilotBoundary } from '../src/features/table/axis-plan.internal';

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(`Assertion failed: ${msg}`);
}

function makeTable(rows: number, cols: number, merged = false): ElementNode {
  const rowNodes: ElementNode[] = [];
  for (let r = 0; r < rows; r += 1) {
    const cells: ElementNode[] = [];
    for (let c = 0; c < cols; c += 1) {
      if (merged && r % 10 === 2 && r + 1 < rows && c === 4) {
        cells.push({
          children: [{ children: [{ text: `M${r}:${c}` }], type: 'paragraph' }],
          colSpan: 2,
          rowSpan: 2,
          type: 'tableCell',
        });
        c += 1;
        continue;
      }
      if (merged && r % 10 === 3 && (c === 4 || c === 5)) continue;
      cells.push(createEmptyCell(`R${r}C${c}`, 'tableCell'));
    }
    rowNodes.push({ children: cells, type: 'tableRow' });
  }
  return { children: rowNodes, type: 'table' };
}

function applyGroupWithCopyCounter(
  table: ElementNode,
  group: BatchSpliceGroup
): { copies: number; nextTable: ElementNode } {
  let copies = 0;
  const rows = [...table.children];
  copies += rows.length + 1;
  const byRow = new Map<number, Array<(typeof group.ops)[number]>>();
  for (const op of group.ops) {
    if (op.parentPath.length === group.ownerPath.length) {
      rows.splice(op.index, op.deleteCount, ...op.inserted);
      copies += op.inserted.length + 1;
    } else {
      const r = op.parentPath[group.ownerPath.length];
      let list = byRow.get(r);
      if (!list) byRow.set(r, (list = []));
      list.push(op);
    }
  }
  for (const [r, ops] of byRow) {
    const row = rows[r];
    if (!isElementNode(row)) continue;
    const nextCells = [...row.children];
    copies += nextCells.length;
    for (const op of ops) {
      nextCells.splice(op.index, op.deleteCount, ...op.inserted);
      copies += op.inserted.length;
    }
    rows[r] = { ...row, children: nextCells };
    copies += 1;
  }
  return { copies, nextTable: { ...table, children: rows } };
}

function cellMatrix(table: ElementNode): string[][] {
  const map = TableMap.get(table);
  return Array.from({ length: map.height }, (_, r) =>
    Array.from({ length: map.width }, (__, c) => {
      const ord = map.ordinalAt(r, c);
      const cell = ord >= 0 ? map.cellNode(table, ord) : null;
      const p =
        cell && isElementNode(cell.children[0]) ? cell.children[0] : null;
      const firstLeaf = p?.children[0];
      const t =
        firstLeaf && 'text' in firstLeaf && typeof firstLeaf.text === 'string'
          ? firstLeaf.text
          : '';
      return `${t}@${map.cellRowSpans[ord]}x${map.cellColSpans[ord]}`;
    })
  );
}

function median(values: readonly number[]): number {
  const s = [...values].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[m] : (s[m - 1] + s[m]) / 2;
}

// 1. Zero grid scans on plain cell typing (both plain and spanned 100x20 tables)
for (const merged of [false, true]) {
  const ed = createEditor({
    plugins: [TablePlugin],
    initialValue: [makeTable(100, 20, merged)],
  });
  // Initial clean check on first edit
  ed.tx((tx) => {
    tx.setSelection({
      anchor: { offset: 0, path: [0, 0, 0, 0, 0] },
      focus: { offset: 0, path: [0, 0, 0, 0, 0] },
      kind: 'text',
    });
    textInsert(tx, 'a');
  });
  const before = readCoreWork();
  for (let i = 0; i < 20; i += 1) {
    ed.tx((tx) => textInsert(tx, 'x'));
    void tableCanSplit(ed);
    void tableCanSplit(ed, { columns: 2 });
    void tableLockState(ed);
  }
  const after = readCoreWork();
  const compiles =
    (after['table.grid.compileCount'] ?? 0) -
    (before['table.grid.compileCount'] ?? 0);
  const hits =
    (after['table.grid.cacheHitCount'] ?? 0) -
    (before['table.grid.cacheHitCount'] ?? 0);
  assert(
    compiles === 0 && hits === 0,
    `Plain typing (merged=${merged}) scanned grid: compiles=${compiles}, hits=${hits}`
  );
  console.log(
    `[OK] Zero grid scans on 20 plain cell edits (100x20 merged=${merged}): compiles=${compiles}, hits=${hits}`
  );
}

// 2. Dense CoW BatchSpliceGroup copy counters + parity against live editor verbs
for (const [rows, cols, maxCopies] of [
  [100, 20, 3000],
  [200, 20, 6000],
] as const) {
  const table = makeTable(rows, cols, false);
  const delGroup = denseCowTablePilotBoundary.buildAxisBatch(table, {
    colIndex: 5,
    kind: 'delete-col',
  });
  const delRes = applyGroupWithCopyCounter(table, delGroup);
  assert(
    delRes.copies <= maxCopies,
    `${rows}x${cols} delete-col group copies ${delRes.copies} > ${maxCopies}`
  );
  const insGroup = denseCowTablePilotBoundary.buildAxisBatch(table, {
    colIndex: 5,
    kind: 'insert-col',
  });
  const insRes = applyGroupWithCopyCounter(table, insGroup);
  assert(
    insRes.copies <= maxCopies,
    `${rows}x${cols} insert-col group copies ${insRes.copies} > ${maxCopies}`
  );
  console.log(
    `[OK] Dense CoW BatchSpliceGroup ${rows}x${cols}: delete-col=${delRes.copies} copies (<= ${maxCopies}), insert-col=${insRes.copies} copies (<= ${maxCopies})`
  );
}

// Parity on merged 12x8 table for all 5 axis mutations
for (const mutation of [
  { colIndex: 4, kind: 'delete-col' as const },
  { colIndex: 5, kind: 'insert-col' as const },
  { kind: 'delete-row' as const, rowIndex: 1 },
  { kind: 'insert-row' as const, rowIndex: 1 },
  { fromCol: 1, kind: 'move-col' as const, toCol: 7 },
]) {
  const initial = makeTable(12, 8, true);
  const group = denseCowTablePilotBoundary.buildAxisBatch(initial, mutation);
  const { nextTable: fromGroup } = applyGroupWithCopyCounter(initial, group);
  const ed = createEditor({ plugins: [TablePlugin], initialValue: [initial] });
  if (mutation.kind === 'delete-col') {
    tableRemoveColumn(ed, [0], mutation.colIndex);
  } else if (mutation.kind === 'insert-col') {
    tableInsertColumn(ed, [0], mutation.colIndex);
  } else if (mutation.kind === 'delete-row') {
    tableRemoveRow(ed, [0], mutation.rowIndex);
  } else if (mutation.kind === 'insert-row') {
    tableInsertRow(ed, [0], mutation.rowIndex);
  } else {
    tableMoveColumn(ed, {
      at: [0],
      from: mutation.fromCol,
      to: mutation.toCol,
    });
  }
  const liveTable = childrenGet(ed)[0];
  assert(
    JSON.stringify(cellMatrix(fromGroup)) ===
      JSON.stringify(cellMatrix(liveTable)),
    `BatchSpliceGroup mismatch on ${mutation.kind}`
  );
  // 1-step undo parity
  undo(ed);
  assert(
    JSON.stringify(cellMatrix(childrenGet(ed)[0])) ===
      JSON.stringify(cellMatrix(initial)),
    `1-step undo mismatch on ${mutation.kind}`
  );
}
console.log(
  '[OK] BatchSpliceGroup + 1-step undo parity across all 5 axis mutations (merged 12x8)'
);

// 3. Live timing check (100x20 delete-col, insert-col, delete-row, insert-row)
const measureOp = (
  label: string,
  fn: (ed: ReturnType<typeof createEditor>) => boolean
) => {
  const samples: number[] = [];
  for (let i = 0; i < 9; i += 1) {
    const ed = createEditor({
      plugins: [TablePlugin],
      initialValue: [makeTable(100, 20, false)],
    });
    const t0 = performance.now();
    const ok = fn(ed);
    const dt = performance.now() - t0;
    assert(ok, `${label} returned false`);
    if (i >= 2) samples.push(dt);
  }
  const med = median(samples);
  console.log(
    `[TIMING] ${label}: median=${med.toFixed(3)} ms [${Math.min(...samples).toFixed(3)}..${Math.max(...samples).toFixed(3)}]`
  );
  return med;
};

measureOp('100x20 delete-col', (ed) => tableRemoveColumn(ed, [0], 5));
measureOp('100x20 insert-col', (ed) => tableInsertColumn(ed, [0], 5));
measureOp('100x20 delete-row', (ed) => tableRemoveRow(ed, [0], 50));
measureOp('100x20 insert-row', (ed) => tableInsertRow(ed, [0], 50));

// 4. Two-column-verbs standalone gzip closure <= 25 KiB
const tableIndex = resolve(import.meta.dir, '../src/features/table/index.ts');
const probe = resolve(import.meta.dir, '.tmp-verify-two-col.ts');
await Bun.write(
  probe,
  `export { tableInsertColumn, tableRemoveColumn } from ${JSON.stringify(tableIndex)};\n`
);
try {
  const res = await Bun.build({
    entrypoints: [probe],
    external: ['react', 'react-dom'],
    format: 'esm',
    minify: true,
    splitting: false,
    target: 'browser',
  });
  assert(res.success, 'Bun.build failed for two-column-verbs');
  const out = await res.outputs[0].text();
  const gz = gzipSync(out, { level: 9 }).length;
  const kib = gz / 1024;
  assert(kib <= 25, `two-column-verbs gzip ${kib.toFixed(2)} KiB > 25 KiB`);
  console.log(
    `[OK] two-column-verbs standalone closure: ${out.length} B min / ${gz} B (${kib.toFixed(2)} KiB gz <= 25 KiB)`
  );
} finally {
  await Bun.file(probe)
    .delete()
    .catch(() => {});
}
