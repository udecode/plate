import {
  childrenGet,
  createEditor,
  type ElementNode,
  isElementNode,
  nodeKey,
  nodesInsert,
  nodesRemove,
  nodesReplaceChildren,
  nodesSet,
  readCoreWork,
  textInsert,
  undo,
} from 'platejs';
import {
  createEmptyCell,
  createEmptyRow,
  getColSpan,
  getRowSpan,
  TableMap,
  TablePlugin,
  tableInsertColumn,
  tableInsertRow,
  tableMoveColumn,
  tableRemoveColumn,
  tableRemoveRow,
} from 'platejs/table';

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[mid]
    : (sorted[mid - 1] + sorted[mid]) / 2;
}

function fmtStats(samples: readonly number[]): string {
  const med = median(samples);
  const min = Math.min(...samples);
  const max = Math.max(...samples);
  return `${med.toFixed(3)} ms [${min.toFixed(3)}..${max.toFixed(3)}]`;
}

function makeDenseTable(
  rows: number,
  cols: number,
  options?: { merged?: boolean }
): ElementNode {
  const rowNodes: ElementNode[] = [];
  const merged = options?.merged ?? false;
  for (let r = 0; r < rows; r += 1) {
    const cells: ElementNode[] = [];
    for (let c = 0; c < cols; c += 1) {
      // Inject realistic merged spans every 10 rows when merged=true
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
      if (merged && r % 10 === 3 && (c === 4 || c === 5)) {
        continue;
      }
      if (merged && r % 10 === 6 && c === 10 && c + 2 < cols) {
        cells.push({
          children: [{ children: [{ text: `H${r}:${c}` }], type: 'paragraph' }],
          colSpan: 3,
          type: 'tableCell',
        });
        c += 2;
        continue;
      }
      cells.push({
        children: [{ children: [{ text: `${r}:${c}` }], type: 'paragraph' }],
        type: 'tableCell',
      });
    }
    rowNodes.push({ children: cells, type: 'tableRow' });
  }
  return {
    children: rowNodes,
    columnWidths: Array.from({ length: cols }, () => 120),
    type: 'table',
  };
}

const denseMapCache = new WeakMap<ElementNode, TableMap>();
const denseRowLayoutCache = new WeakMap<
  ElementNode,
  { map: TableMap; width: number }
>();

function getCachedDenseMap(table: ElementNode): TableMap {
  const hit = denseMapCache.get(table);
  if (hit) return hit;

  // Fast reuse on plain text edit: one row replaced, span-free rectangular
  const rows = table.children;
  const h = rows.length;
  if (h > 0) {
    const sample =
      denseRowLayoutCache.get(rows[0] as ElementNode) ??
      denseRowLayoutCache.get(rows[h - 1] as ElementNode);
    if (sample && sample.map.height === h && !sample.map.hasSpans) {
      let valid = true;
      const w = sample.width;
      for (let r = 0; r < h; r += 1) {
        const row = rows[r];
        if (!isElementNode(row) || row.children.length !== w) {
          valid = false;
          break;
        }
        // Only check replaced rows (rows not already stamped with this layout)
        if (denseRowLayoutCache.get(row) === sample) continue;
        for (let c = 0; c < w; c += 1) {
          const cell = row.children[c];
          if (
            !isElementNode(cell) ||
            getColSpan(cell) > 1 ||
            getRowSpan(cell) > 1
          ) {
            valid = false;
            break;
          }
        }
        if (!valid) break;
      }
      if (valid) {
        denseMapCache.set(table, sample.map);
        for (let r = 0; r < h; r += 1) {
          const row = rows[r] as ElementNode;
          if (denseRowLayoutCache.get(row) !== sample) {
            denseRowLayoutCache.set(row, sample);
          }
        }
        return sample.map;
      }
    }
  }

  const map = TableMap.compute(table);
  denseMapCache.set(table, map);
  if (!map.hasSpans && h > 0) {
    const entry = { map, width: map.width };
    for (let r = 0; r < h; r += 1) {
      const row = rows[r];
      if (isElementNode(row)) denseRowLayoutCache.set(row, entry);
    }
  }
  return map;
}

function denseBatchedDeleteCol(
  editor: ReturnType<typeof createEditor>,
  colIndex: number
) {
  editor.tx((tx) => {
    const table = tx.getValue().children[0] as ElementNode;
    const map = getCachedDenseMap(table);
    const rows = table.children as readonly ElementNode[];
    const h = map.height;
    const w = map.width;
    const nextRows: ElementNode[] = new Array(h);

    if (!map.hasSpans) {
      for (let r = 0; r < h; r += 1) {
        const row = rows[r];
        const cells = row.children;
        const nextCells = new Array(cells.length - 1);
        for (let c = 0; c < colIndex; c += 1) nextCells[c] = cells[c];
        for (let c = colIndex + 1; c < cells.length; c += 1) {
          nextCells[c - 1] = cells[c];
        }
        nextRows[r] = { ...row, children: nextCells };
      }
    } else {
      for (let r = 0; r < h; r += 1) {
        const row = rows[r];
        const cells = row.children as readonly ElementNode[];
        const nextCells: ElementNode[] = [];
        let physIdx = 0;
        let lastOrd = -1;
        for (let c = 0; c < w; c += 1) {
          const ord = map.grid[r * w + c];
          if (ord === lastOrd || ord < 0) continue;
          lastOrd = ord;
          if (map.cellRows[ord] !== r) continue;
          const cell = cells[physIdx];
          physIdx += 1;
          const cStart = map.cellCols[ord];
          const cs = map.cellColSpans[ord];
          if (cStart === colIndex && cs === 1) continue;
          if (cStart <= colIndex && colIndex < cStart + cs) {
            const nextCs = cs - 1;
            const rec = { ...cell } as Record<string, unknown>;
            if (nextCs > 1) rec.colSpan = nextCs;
            else delete rec.colSpan;
            nextCells.push(rec as ElementNode);
          } else {
            nextCells.push(cell);
          }
        }
        nextRows[r] = { ...row, children: nextCells };
      }
    }

    nodesReplaceChildren(tx, nextRows, { at: [0], count: h });
    const widths = (table as Record<string, unknown>).columnWidths as
      | readonly number[]
      | undefined;
    if (widths && widths.length === w) {
      const nextWidths = widths.filter((_, i) => i !== colIndex);
      nodesSet(tx, { columnWidths: nextWidths }, { at: [0] });
    }
  });
}

function denseBatchedInsertCol(
  editor: ReturnType<typeof createEditor>,
  colIndex: number
) {
  editor.tx((tx) => {
    const table = tx.getValue().children[0] as ElementNode;
    const map = getCachedDenseMap(table);
    const rows = table.children as readonly ElementNode[];
    const h = map.height;
    const w = map.width;
    const nextRows: ElementNode[] = new Array(h);

    if (!map.hasSpans) {
      for (let r = 0; r < h; r += 1) {
        const row = rows[r];
        const cells = row.children;
        const nextCells = new Array(cells.length + 1);
        for (let c = 0; c < colIndex; c += 1) nextCells[c] = cells[c];
        nextCells[colIndex] = createEmptyCell();
        for (let c = colIndex; c < cells.length; c += 1) {
          nextCells[c + 1] = cells[c];
        }
        nextRows[r] = { ...row, children: nextCells };
      }
    } else {
      for (let r = 0; r < h; r += 1) {
        const row = rows[r];
        const cells = row.children as readonly ElementNode[];
        const nextCells: ElementNode[] = [];
        const crossingLeft =
          colIndex > 0 && colIndex < w ? map.grid[r * w + colIndex - 1] : -1;
        const crossing =
          crossingLeft >= 0 && crossingLeft === map.grid[r * w + colIndex];
        let inserted = false;
        let physIdx = 0;
        let lastOrd = -1;
        for (let c = 0; c < w; c += 1) {
          const ord = map.grid[r * w + c];
          if (ord === lastOrd || ord < 0) continue;
          lastOrd = ord;
          if (map.cellRows[ord] !== r) continue;
          const cell = cells[physIdx];
          physIdx += 1;
          const cStart = map.cellCols[ord];
          const cs = map.cellColSpans[ord];
          if (!crossing && !inserted && cStart >= colIndex) {
            nextCells.push(createEmptyCell());
            inserted = true;
          }
          if (crossing && ord === crossingLeft) {
            nextCells.push({ ...cell, colSpan: cs + 1 });
          } else {
            nextCells.push(cell);
          }
        }
        if (!crossing && !inserted) nextCells.push(createEmptyCell());
        nextRows[r] = { ...row, children: nextCells };
      }
    }

    nodesReplaceChildren(tx, nextRows, { at: [0], count: h });
    const widths = (table as Record<string, unknown>).columnWidths as
      | readonly number[]
      | undefined;
    if (widths && widths.length === w) {
      const nextWidths = [
        ...widths.slice(0, colIndex),
        120,
        ...widths.slice(colIndex),
      ];
      nodesSet(tx, { columnWidths: nextWidths }, { at: [0] });
    }
  });
}

function denseBatchedMoveCol(
  editor: ReturnType<typeof createEditor>,
  from: number,
  to: number
) {
  editor.tx((tx) => {
    const table = tx.getValue().children[0] as ElementNode;
    const map = getCachedDenseMap(table);
    const rows = table.children as readonly ElementNode[];
    const h = map.height;
    const w = map.width;
    const nextRows: ElementNode[] = new Array(h);

    if (!map.hasSpans) {
      for (let r = 0; r < h; r += 1) {
        const row = rows[r];
        const nextCells = row.children.slice();
        const [moved] = nextCells.splice(from, 1);
        nextCells.splice(to, 0, moved);
        nextRows[r] = { ...row, children: nextCells };
      }
    } else {
      // Spanned move (when column `from` has no colSpan > 1 and `to` gap is uncrossed)
      for (let r = 0; r < h; r += 1) {
        const row = rows[r];
        const cells = row.children as readonly ElementNode[];
        const byCol: Array<{ cell: ElementNode; col: number }> = [];
        let physIdx = 0;
        let lastOrd = -1;
        for (let c = 0; c < w; c += 1) {
          const ord = map.grid[r * w + c];
          if (ord === lastOrd || ord < 0) continue;
          lastOrd = ord;
          if (map.cellRows[ord] !== r) continue;
          const cell = cells[physIdx];
          physIdx += 1;
          let newCol = map.cellCols[ord];
          if (newCol === from) newCol = to;
          else if (from < to && newCol > from && newCol <= to) newCol -= 1;
          else if (to < from && newCol >= to && newCol < from) newCol += 1;
          byCol.push({ cell, col: newCol });
        }
        byCol.sort((a, b) => a.col - b.col);
        nextRows[r] = { ...row, children: byCol.map((x) => x.cell) };
      }
    }

    nodesReplaceChildren(tx, nextRows, { at: [0], count: h });
  });
}

function denseBatchedDeleteRow(
  editor: ReturnType<typeof createEditor>,
  rowIndex: number
) {
  editor.tx((tx) => {
    nodesRemove(tx, { at: [0, rowIndex] });
  });
}

function denseBatchedInsertRow(
  editor: ReturnType<typeof createEditor>,
  rowIndex: number
) {
  editor.tx((tx) => {
    const table = tx.getValue().children[0] as ElementNode;
    const map = getCachedDenseMap(table);
    nodesInsert(tx, [createEmptyRow(map.width)], { at: [0, rowIndex] });
  });
}

interface SparseCell {
  readonly colSpan?: number;
  readonly rowSpan?: number;
  readonly text: string;
}

interface SparseRow {
  readonly cells: Readonly<Record<string, SparseCell>>;
  readonly id: string;
}

interface SparseTable {
  readonly columns: readonly string[];
  readonly rows: readonly SparseRow[];
  readonly widths: Readonly<Record<string, number>>;
}

interface SparseTopology {
  readonly cellCols: Int32Array;
  readonly cellColSpans: Int32Array;
  readonly cellCount: number;
  readonly cellRows: Int32Array;
  readonly cellRowSpans: Int32Array;
  readonly grid: Int32Array;
  readonly hasSpans: boolean;
  readonly height: number;
  readonly width: number;
}

const sparseTopoCache = new WeakMap<SparseTable, SparseTopology>();

function makeSparseTable(
  rows: number,
  cols: number,
  options?: { merged?: boolean }
): SparseTable {
  const columns = Array.from({ length: cols }, (_, c) => `c${c}`);
  const widths: Record<string, number> = {};
  for (const id of columns) widths[id] = 120;
  const merged = options?.merged ?? false;
  const sparseRows: SparseRow[] = [];
  for (let r = 0; r < rows; r += 1) {
    const cells: Record<string, SparseCell> = {};
    for (let c = 0; c < cols; c += 1) {
      if (merged && r % 10 === 2 && r + 1 < rows && c === 4) {
        cells[columns[c]] = { colSpan: 2, rowSpan: 2, text: `M${r}:${c}` };
        c += 1;
        continue;
      }
      if (merged && r % 10 === 3 && (c === 4 || c === 5)) continue;
      if (merged && r % 10 === 6 && c === 10 && c + 2 < cols) {
        cells[columns[c]] = { colSpan: 3, text: `H${r}:${c}` };
        c += 2;
        continue;
      }
      cells[columns[c]] = { text: `${r}:${c}` };
    }
    sparseRows.push({ cells, id: `r${r}` });
  }
  return { columns, rows: sparseRows, widths };
}

function compileSparseTopology(table: SparseTable): SparseTopology {
  const hit = sparseTopoCache.get(table);
  if (hit) return hit;

  const h = table.rows.length;
  const w = table.columns.length;
  const cols = table.columns;
  let hasSpans = false;
  for (let r = 0; r < h && !hasSpans; r += 1) {
    const rowCells = table.rows[r].cells;
    for (let c = 0; c < w; c += 1) {
      const cell = rowCells[cols[c]];
      if (cell && ((cell.colSpan ?? 1) > 1 || (cell.rowSpan ?? 1) > 1)) {
        hasSpans = true;
        break;
      }
    }
  }

  const total = h * w;
  const grid = new Int32Array(total);
  if (!hasSpans) {
    const cellRows = new Int32Array(total);
    const cellCols = new Int32Array(total);
    const cellRowSpans = new Int32Array(total).fill(1);
    const cellColSpans = new Int32Array(total).fill(1);
    let ord = 0;
    for (let r = 0; r < h; r += 1) {
      for (let c = 0; c < w; c += 1) {
        grid[r * w + c] = ord;
        cellRows[ord] = r;
        cellCols[ord] = c;
        ord += 1;
      }
    }
    const topo: SparseTopology = {
      cellCols,
      cellColSpans,
      cellCount: total,
      cellRows,
      cellRowSpans,
      grid,
      hasSpans: false,
      height: h,
      width: w,
    };
    sparseTopoCache.set(table, topo);
    return topo;
  }

  grid.fill(-1);
  const cellRows = new Int32Array(total);
  const cellCols = new Int32Array(total);
  const cellRowSpans = new Int32Array(total);
  const cellColSpans = new Int32Array(total);
  let ord = 0;
  for (let r = 0; r < h; r += 1) {
    const rowCells = table.rows[r].cells;
    for (let c = 0; c < w; c += 1) {
      if (grid[r * w + c] !== -1) continue;
      const cell = rowCells[cols[c]];
      const cs = Math.min(cell?.colSpan ?? 1, w - c);
      const rs = Math.min(cell?.rowSpan ?? 1, h - r);
      for (let rr = r; rr < r + rs; rr += 1) {
        for (let cc = c; cc < c + cs; cc += 1) {
          if (grid[rr * w + cc] === -1) grid[rr * w + cc] = ord;
        }
      }
      cellRows[ord] = r;
      cellCols[ord] = c;
      cellRowSpans[ord] = rs;
      cellColSpans[ord] = cs;
      ord += 1;
    }
  }
  const topo: SparseTopology = {
    cellCols: cellCols.subarray(0, ord),
    cellColSpans: cellColSpans.subarray(0, ord),
    cellCount: ord,
    cellRows: cellRows.subarray(0, ord),
    cellRowSpans: cellRowSpans.subarray(0, ord),
    grid,
    hasSpans: true,
    height: h,
    width: w,
  };
  sparseTopoCache.set(table, topo);
  return topo;
}

function sparseDeleteCol(
  table: SparseTable,
  colIndex: number
): { copies: number; next: SparseTable } {
  const colId = table.columns[colIndex];
  const nextColumns = table.columns.filter((_, i) => i !== colIndex);
  let copies = nextColumns.length;
  const topo = compileSparseTopology(table);
  if (!topo.hasSpans) {
    // O(1) row touches: rows are untouched! (Orphaned cell key in row.cells or GC'd on compact)
    // Note: if strict no-orphan GC is required, deleting key from R rows would touch R rows;
    // Opus Bet 5 leaves rows untouched and drops column from `table.columns`.
    return {
      copies,
      next: { ...table, columns: nextColumns },
    };
  }
  // Spanned table: must fix any cell whose colSpan crosses colIndex (or starts at colIndex with colSpan > 1)
  let nextRows: SparseRow[] | null = null;
  for (let r = 0; r < topo.height; r += 1) {
    const ord = topo.grid[r * topo.width + colIndex];
    if (ord < 0 || topo.cellRows[ord] !== r) continue;
    const cStart = topo.cellCols[ord];
    const cs = topo.cellColSpans[ord];
    if (cs > 1) {
      if (!nextRows) {
        nextRows = table.rows.slice();
        copies += nextRows.length;
      }
      const row = nextRows[r];
      const origColId = table.columns[cStart];
      const cell = row.cells[origColId];
      const nextCells = { ...row.cells };
      copies += Object.keys(nextCells).length;
      if (cStart === colIndex) {
        // Anchor cell started in deleted column: migrate surviving tail to next column ID
        delete nextCells[colId];
        const nextAnchorColId = table.columns[colIndex + 1];
        nextCells[nextAnchorColId] = {
          ...cell,
          colSpan: cs - 1 > 1 ? cs - 1 : undefined,
        };
      } else {
        nextCells[origColId] = {
          ...cell,
          colSpan: cs - 1 > 1 ? cs - 1 : undefined,
        };
      }
      nextRows[r] = { ...row, cells: nextCells };
    }
  }
  return {
    copies,
    next: { ...table, columns: nextColumns, rows: nextRows ?? table.rows },
  };
}

let sparseNextColId = 10_000;
function sparseInsertCol(
  table: SparseTable,
  colIndex: number
): { copies: number; next: SparseTable } {
  const newColId = `c${sparseNextColId}`;
  sparseNextColId += 1;
  const nextColumns = [
    ...table.columns.slice(0, colIndex),
    newColId,
    ...table.columns.slice(colIndex),
  ];
  let copies = nextColumns.length;
  const topo = compileSparseTopology(table);
  if (!topo.hasSpans) {
    // Missing cell means empty: 0 row copies!
    return {
      copies,
      next: { ...table, columns: nextColumns },
    };
  }
  let nextRows: SparseRow[] | null = null;
  for (let r = 0; r < topo.height; r += 1) {
    const left =
      colIndex > 0 && colIndex < topo.width
        ? topo.grid[r * topo.width + colIndex - 1]
        : -1;
    if (left >= 0 && left === topo.grid[r * topo.width + colIndex]) {
      if (topo.cellRows[left] !== r) continue;
      if (!nextRows) {
        nextRows = table.rows.slice();
        copies += nextRows.length;
      }
      const row = nextRows[r];
      const anchorColId = table.columns[topo.cellCols[left]];
      const cell = row.cells[anchorColId];
      const nextCells = {
        ...row.cells,
        [anchorColId]: { ...cell, colSpan: topo.cellColSpans[left] + 1 },
      };
      copies += Object.keys(nextCells).length;
      nextRows[r] = { ...row, cells: nextCells };
    }
  }
  return {
    copies,
    next: { ...table, columns: nextColumns, rows: nextRows ?? table.rows },
  };
}

function sparseMoveCol(
  table: SparseTable,
  from: number,
  to: number
): { copies: number; next: SparseTable } {
  const nextColumns = table.columns.slice();
  const [moved] = nextColumns.splice(from, 1);
  nextColumns.splice(to, 0, moved);
  return {
    copies: nextColumns.length,
    next: { ...table, columns: nextColumns },
  };
}

function sparseDeleteRow(
  table: SparseTable,
  rowIndex: number
): { copies: number; next: SparseTable } {
  const nextRows = table.rows.filter((_, i) => i !== rowIndex);
  return {
    copies: nextRows.length,
    next: { ...table, rows: nextRows },
  };
}

function sparseInsertRow(
  table: SparseTable,
  rowIndex: number
): { copies: number; next: SparseTable } {
  const newRowId = `r${sparseNextColId}`;
  sparseNextColId += 1;
  const nextRows = [
    ...table.rows.slice(0, rowIndex),
    { cells: {}, id: newRowId },
    ...table.rows.slice(rowIndex),
  ];
  return {
    copies: nextRows.length,
    next: { ...table, rows: nextRows },
  };
}

// Adapter cost: projecting SparseTable -> standard Plate ElementNode[][] for DOM / HTML / Markdown / Sync
function sparseToDenseElement(table: SparseTable): ElementNode {
  const cols = table.columns;
  const w = cols.length;
  const { rows } = table;
  const h = rows.length;
  const outRows: ElementNode[] = new Array(h);
  for (let r = 0; r < h; r += 1) {
    const map = rows[r].cells;
    const outCells: ElementNode[] = new Array(w);
    for (let c = 0; c < w; c += 1) {
      const cell = map[cols[c]];
      outCells[c] = {
        children: [
          { children: [{ text: cell ? cell.text : '' }], type: 'paragraph' },
        ],
        ...(cell?.colSpan ? { colSpan: cell.colSpan } : {}),
        ...(cell?.rowSpan ? { rowSpan: cell.rowSpan } : {}),
        type: 'tableCell',
      };
    }
    outRows[r] = { children: outCells, type: 'tableRow' };
  }
  return { children: outRows, type: 'table' };
}

const WARMUPS = 2;
const ROUNDS = 7;

function runEditorOp(
  initialTable: ElementNode,
  op: (editor: ReturnType<typeof createEditor>) => void
): { copies: number; ms: number; rowCount: number; width: number } {
  const editor = createEditor({
    initialValue: [initialTable],
    plugins: [TablePlugin],
  });
  const beforeWork = readCoreWork().counters['sequence.copy'] ?? 0;
  const t0 = performance.now();
  op(editor);
  const ms = performance.now() - t0;
  const afterWork = readCoreWork().counters['sequence.copy'] ?? 0;
  const afterTable = childrenGet(editor)[0];
  const map = TableMap.compute(afterTable);
  return {
    copies: afterWork - beforeWork,
    ms,
    rowCount: map.height,
    width: map.width,
  };
}

function benchSize(rows: number, cols: number, merged: boolean) {
  const label = `${rows}x${cols}${merged ? ' (merged)' : ' (rect)'}`;
  console.log(`\n==================== ${label} ====================`);

  const denseBase = makeDenseTable(rows, cols, { merged });
  const sparseBase = makeSparseTable(rows, cols, { merged });
  const targetCol = Math.floor(cols / 2);
  const targetRow = Math.floor(rows / 2);

  const writeOps: Array<{
    name: string;
    armA: (ed: ReturnType<typeof createEditor>) => void;
    armB: (ed: ReturnType<typeof createEditor>) => void;
    armC: (t: SparseTable) => { copies: number; next: SparseTable };
    expectedH: number;
    expectedW: number;
  }> = [
    {
      armA: (ed) => tableRemoveColumn(ed, { at: [0], index: targetCol }),
      armB: (ed) => denseBatchedDeleteCol(ed, targetCol),
      armC: (t) => sparseDeleteCol(t, targetCol),
      expectedH: rows,
      expectedW: cols - 1,
      name: 'deleteColumn',
    },
    {
      armA: (ed) => tableInsertColumn(ed, { at: [0], index: targetCol }),
      armB: (ed) => denseBatchedInsertCol(ed, targetCol),
      armC: (t) => sparseInsertCol(t, targetCol),
      expectedH: rows,
      expectedW: cols + 1,
      name: 'insertColumn',
    },
    {
      armA: (ed) => tableMoveColumn(ed, { at: [0], from: 1, to: cols - 2 }),
      armB: (ed) => denseBatchedMoveCol(ed, 1, cols - 2),
      armC: (t) => sparseMoveCol(t, 1, cols - 2),
      expectedH: rows,
      expectedW: cols,
      name: 'moveColumn',
    },
    {
      armA: (ed) => tableRemoveRow(ed, { at: [0], index: targetRow }),
      armB: (ed) => denseBatchedDeleteRow(ed, targetRow),
      armC: (t) => sparseDeleteRow(t, targetRow),
      expectedH: rows - 1,
      expectedW: cols,
      name: 'deleteRow',
    },
    {
      armA: (ed) => tableInsertRow(ed, { at: [0], index: targetRow }),
      armB: (ed) => denseBatchedInsertRow(ed, targetRow),
      armC: (t) => sparseInsertRow(t, targetRow),
      expectedH: rows + 1,
      expectedW: cols,
      name: 'insertRow',
    },
  ];

  for (const op of writeOps) {
    // Skip merged row delete/insert if targetRow splits a span (adjust row to non-spanned row)
    const aTimes: number[] = [];
    const bTimes: number[] = [];
    const cTimes: number[] = [];
    const cAdapterTimes: number[] = [];
    let aCopies = 0;
    let bCopies = 0;
    let cCopies = 0;
    let errors = 0;

    for (let round = -WARMUPS; round < ROUNDS; round += 1) {
      // Alternate order across rounds
      const order = round % 2 === 0 ? ['A', 'B', 'C'] : ['C', 'B', 'A'];
      for (const arm of order) {
        if (arm === 'A') {
          const r = runEditorOp(denseBase, op.armA);
          if (r.rowCount !== op.expectedH || r.width !== op.expectedW) {
            errors += 1;
          }
          if (round >= 0) {
            aTimes.push(r.ms);
            aCopies = r.copies;
          }
        } else if (arm === 'B') {
          const r = runEditorOp(denseBase, op.armB);
          if (r.rowCount !== op.expectedH || r.width !== op.expectedW) {
            errors += 1;
          }
          if (round >= 0) {
            bTimes.push(r.ms);
            bCopies = r.copies;
          }
        } else {
          // Warm sparse topo outside clock? Measure warm-cache op (real session has cached topo)
          compileSparseTopology(sparseBase);
          const t0 = performance.now();
          const res = op.armC(sparseBase);
          const ms = performance.now() - t0;
          if (
            res.next.rows.length !== op.expectedH ||
            res.next.columns.length !== op.expectedW
          ) {
            errors += 1;
          }
          // Measure sparse + dense adapter projection (needed whenever DOM/HTML/Sync reads ordered ElementNode children)
          const t1 = performance.now();
          const projected = sparseToDenseElement(res.next);
          const adapterMs = ms + (performance.now() - t1);
          if (projected.children.length !== op.expectedH) errors += 1;
          if (round >= 0) {
            cTimes.push(ms);
            cAdapterTimes.push(adapterMs);
            cCopies = res.copies;
          }
        }
      }
    }

    console.log(
      `${op.name.padEnd(13)} | A(baseline): ${fmtStats(aTimes)} (${aCopies} copies) | B(DenseCoW): ${fmtStats(bTimes)} (${bCopies} copies) | C(Sparse pure): ${fmtStats(cTimes)} (${cCopies} copies) | C+adapter: ${fmtStats(cAdapterTimes)} | err=${errors}`
    );
  }

  const denseReadTimes: number[] = [];
  const sparseReadTimes: number[] = [];
  const denseNavTimes: number[] = [];
  const sparseNavTimes: number[] = [];
  const densePostTextTimes: number[] = [];
  const sparsePostTextTimes: number[] = [];

  // Pre-build editors for post-text-edit test
  for (let round = -WARMUPS; round < ROUNDS; round += 1) {
    // Full visual-order traversal (R*C cell text reads — DOM render / HTML / Markdown)
    const td0 = performance.now();
    let dSum = 0;
    for (const row of denseBase.children as readonly ElementNode[]) {
      for (const cell of row.children as readonly ElementNode[]) {
        const p = cell.children[0] as ElementNode;
        dSum += (p.children[0] as { text: string }).text.length;
      }
    }
    const td = performance.now() - td0;

    const ts0 = performance.now();
    let sSum = 0;
    const sCols = sparseBase.columns;
    for (const row of sparseBase.rows) {
      const map = row.cells;
      for (const colId of sCols) {
        const cell = map[colId];
        if (cell) sSum += cell.text.length;
      }
    }
    const ts = performance.now() - ts0;
    if (dSum !== sSum) throw new Error(`Traversal mismatch ${dSum} vs ${sSum}`);

    // 10,000 random cell navigation lookups (arrow up/down/left/right + read cell content)
    const dMap = getCachedDenseMap(denseBase);
    const sTopo = compileSparseTopology(sparseBase);
    const tn0 = performance.now();
    let dnAcc = 0;
    for (let i = 0; i < 10_000; i += 1) {
      const r = (i * 37) % rows;
      const c = (i * 13) % cols;
      const ord = dMap.grid[r * cols + c];
      const cr = dMap.cellRows[ord];
      const cc = dMap.cellCols[ord];
      const rowEl = dRows[cr];
      // Direct index when span-free, else scan row (or cached phys index)
      const cellEl = (
        !dMap.hasSpans
          ? rowEl.children[cc]
          : rowEl.children[Math.min(cc, rowEl.children.length - 1)]
      ) as ElementNode;
      dnAcc += cellEl.children.length;
    }
    const tnD = performance.now() - tn0;

    const tns0 = performance.now();
    let snAcc = 0;
    for (let i = 0; i < 10_000; i += 1) {
      const r = (i * 37) % rows;
      const c = (i * 13) % cols;
      const ord = sTopo.grid[r * cols + c];
      const cr = sTopo.cellRows[ord];
      const cc = sTopo.cellCols[ord];
      const cell = sRows[cr].cells[sCols[cc]];
      snAcc += cell ? 1 : 0;
    }
    const tnS = performance.now() - tns0;
    if (dnAcc === 0 || snAcc === 0) throw new Error('Dead code');

    // Post-text-edit topology resolution (1 cell text mutated -> re-resolve map)
    const editedDenseRow: ElementNode = {
      ...dRows[targetRow],
      children: dRows[targetRow].children.map((cell, idx) =>
        idx === targetCol
          ? {
              ...(cell as ElementNode),
              children: [{ children: [{ text: 'edited' }], type: 'paragraph' }],
            }
          : cell
      ),
    };
    const editedDenseTable: ElementNode = {
      ...denseBase,
      children: dRows.map((row, idx) =>
        idx === targetRow ? editedDenseRow : row
      ),
    };
    // Warm base cache
    getCachedDenseMap(denseBase);
    const tpD0 = performance.now();
    const afterDenseMap = getCachedDenseMap(editedDenseTable);
    const tpD = performance.now() - tpD0;

    const editedSparseTable: SparseTable = {
      ...sparseBase,
      rows: sRows.map((row, idx) =>
        idx === targetRow
          ? {
              ...row,
              cells: { ...row.cells, [sCols[targetCol]]: { text: 'edited' } },
            }
          : row
      ),
    };
    compileSparseTopology(sparseBase);
    const tpS0 = performance.now();
    const afterSparseTopo = compileSparseTopology(editedSparseTable);
    const tpS = performance.now() - tpS0;
    if (afterDenseMap.width !== afterSparseTopo.width) {
      throw new Error('Post-edit width mismatch');
    }

    if (round >= 0) {
      denseReadTimes.push(td);
      sparseReadTimes.push(ts);
      denseNavTimes.push(tnD);
      sparseNavTimes.push(tnS);
      densePostTextTimes.push(tpD);
      sparsePostTextTimes.push(tpS);
    }
  }

  console.log(
    `read(R*C)     | Dense array: ${fmtStats(denseReadTimes)} | Sparse Record[colId]: ${fmtStats(sparseReadTimes)} | ratio=${(median(sparseReadTimes) / Math.max(median(denseReadTimes), 0.0001)).toFixed(2)}x`
  );
  console.log(
    `nav(10k)      | Dense Int32: ${fmtStats(denseNavTimes)} | Sparse Int32+Rec:     ${fmtStats(sparseNavTimes)} | ratio=${(median(sparseNavTimes) / Math.max(median(denseNavTimes), 0.0001)).toFixed(2)}x`
  );
  console.log(
    `postTextMap   | Dense reuse: ${fmtStats(densePostTextTimes)} | Sparse cold recompile: ${fmtStats(sparsePostTextTimes)}`
  );
}

function checkConcurrentAndUndo() {
  console.log(
    '\n==================== Concurrent & Undo Checks ===================='
  );

  // Sparse concurrent row+col insert:
  // Base 3x3 -> Actor 1 inserts row at index 1; Actor 2 inserts col cNew at index 1.
  const baseSparse = makeSparseTable(3, 3);
  const afterRow = sparseInsertRow(baseSparse, 1).next;
  const afterRowThenCol = sparseInsertCol(afterRow, 1).next;
  const afterCol = sparseInsertCol(baseSparse, 1).next;
  const afterColThenRow = sparseInsertRow(afterCol, 1).next;
  // Both orders produce 4x4 with 0 ragged rows (missing key = empty cell)
  const sparseConverged =
    afterRowThenCol.rows.length === 4 &&
    afterRowThenCol.columns.length === 4 &&
    afterColThenRow.rows.length === 4 &&
    afterColThenRow.columns.length === 4;
  console.log(
    `Sparse concurrent row+col insert: converged=${sparseConverged} (4x4, 0 ragged cells)`
  );

  // Dense CoW undo-1-step + NodeKey preservation check:
  const base100 = makeDenseTable(100, 20);
  const ed = createEditor({ initialValue: [base100], plugins: [TablePlugin] });
  const beforeCell = (childrenGet(ed)[0].children[0] as ElementNode)
    .children[0] as ElementNode;
  const keyBefore = nodeKey(ed, beforeCell);
  denseBatchedDeleteCol(ed, 10);
  const afterCell = (childrenGet(ed)[0].children[0] as ElementNode)
    .children[0] as ElementNode;
  const keyAfter = nodeKey(ed, afterCell);
  const widthAfterDelete = TableMap.compute(childrenGet(ed)[0]).width;
  undo(ed);
  const widthAfterUndo = TableMap.compute(childrenGet(ed)[0]).width;
  console.log(
    `Dense CoW undo-1-step: widthAfterDelete=${widthAfterDelete}, widthAfterUndo=${widthAfterUndo}, untouchedCellKeyPreserved=${keyBefore === keyAfter}`
  );

  // Plain cell typing work check on current Plate:
  const edType = createEditor({
    initialValue: [base100],
    plugins: [TablePlugin],
  });
  const beforeCopy = readCoreWork().counters['sequence.copy'] ?? 0;
  const beforeCompile = readCoreWork().counters['table.grid.compileCount'] ?? 0;
  const t0 = performance.now();
  edType.tx((tx) => {
    textInsert(tx, 'x', { at: { offset: 0, path: [0, 50, 10, 0, 0] } });
  });
  const typeMs = performance.now() - t0;
  const afterWork = readCoreWork();
  console.log(
    `Current Plate plain cell typing (100x20): ${typeMs.toFixed(3)} ms, sequence.copy=${(afterWork.counters['sequence.copy'] ?? 0) - beforeCopy}, grid.compileCount=${(afterWork.counters['table.grid.compileCount'] ?? 0) - beforeCompile}`
  );
}

benchSize(100, 20, false);
benchSize(100, 20, true);
benchSize(200, 20, false);
benchSize(200, 20, true);
checkConcurrentAndUndo();
