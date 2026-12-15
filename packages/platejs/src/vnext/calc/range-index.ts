import { calcSheetKey, cellCoordKey, rangeContainsCell } from './keys';
import type { CalcCellRef, CalcRangeRef } from './types';

const TILE_SIZE = 64;
const MAX_TILED_BUCKETS = 16;

const tileKey = (tileRow: number, tileCol: number): string =>
  `${tileRow}:${tileCol}`;

export type IndexedRangeRecord = Readonly<{
  chainParentKey: string | null;
  key: string;
  range: CalcRangeRef;
  sheetKey: string;
  /** The exact rectangular strip registered in the spatial index (tail strip only when prefix-chained). */
  spatialStrip: CalcRangeRef;
}>;

/**
 * 2D spatial index mapping `(sheet, row, col)` edits to overlapping `RangeNode` keys
 * without storing `O(area)` per-cell edges.
 */
export class CalcSpatialRangeIndex {
  private readonly byKey = new Map<string, IndexedRangeRecord>();
  private readonly largeBySheet = new Map<string, Set<string>>();
  private readonly tilesBySheet = new Map<string, Map<string, Set<string>>>();
  private readonly bySheet = new Map<string, Set<string>>();

  add(record: IndexedRangeRecord): void {
    if (this.byKey.has(record.key)) return;
    this.byKey.set(record.key, record);

    let sheetAll = this.bySheet.get(record.sheetKey);

    if (!sheetAll) {
      sheetAll = new Set();
      this.bySheet.set(record.sheetKey, sheetAll);
    }
    sheetAll.add(record.key);

    const { spatialStrip } = record;
    const minTileRow = Math.floor(spatialStrip.startRow / TILE_SIZE);
    const maxTileRow = Math.floor(spatialStrip.endRow / TILE_SIZE);
    const minTileCol = Math.floor(spatialStrip.startCol / TILE_SIZE);
    const maxTileCol = Math.floor(spatialStrip.endCol / TILE_SIZE);
    const tileCount =
      (maxTileRow - minTileRow + 1) * (maxTileCol - minTileCol + 1);

    if (tileCount > MAX_TILED_BUCKETS) {
      let large = this.largeBySheet.get(record.sheetKey);

      if (!large) {
        large = new Set();
        this.largeBySheet.set(record.sheetKey, large);
      }
      large.add(record.key);
      return;
    }

    let sheetTiles = this.tilesBySheet.get(record.sheetKey);

    if (!sheetTiles) {
      sheetTiles = new Map();
      this.tilesBySheet.set(record.sheetKey, sheetTiles);
    }

    for (let tr = minTileRow; tr <= maxTileRow; tr += 1) {
      for (let tc = minTileCol; tc <= maxTileCol; tc += 1) {
        const tk = tileKey(tr, tc);
        let bucket = sheetTiles.get(tk);

        if (!bucket) {
          bucket = new Set();
          sheetTiles.set(tk, bucket);
        }
        bucket.add(record.key);
      }
    }
  }

  remove(key: string): void {
    const record = this.byKey.get(key);

    if (!record) return;
    this.byKey.delete(key);

    const sheetAll = this.bySheet.get(record.sheetKey);

    if (sheetAll) {
      sheetAll.delete(key);
      if (sheetAll.size === 0) this.bySheet.delete(record.sheetKey);
    }

    const large = this.largeBySheet.get(record.sheetKey);

    if (large?.delete(key) && large.size === 0) {
      this.largeBySheet.delete(record.sheetKey);
    }

    const sheetTiles = this.tilesBySheet.get(record.sheetKey);

    if (sheetTiles) {
      const { spatialStrip } = record;
      const minTileRow = Math.floor(spatialStrip.startRow / TILE_SIZE);
      const maxTileRow = Math.floor(spatialStrip.endRow / TILE_SIZE);
      const minTileCol = Math.floor(spatialStrip.startCol / TILE_SIZE);
      const maxTileCol = Math.floor(spatialStrip.endCol / TILE_SIZE);

      for (let tr = minTileRow; tr <= maxTileRow; tr += 1) {
        for (let tc = minTileCol; tc <= maxTileCol; tc += 1) {
          const tk = tileKey(tr, tc);
          const bucket = sheetTiles.get(tk);

          if (bucket) {
            bucket.delete(key);
            if (bucket.size === 0) sheetTiles.delete(tk);
          }
        }
      }
      if (sheetTiles.size === 0) this.tilesBySheet.delete(record.sheetKey);
    }
  }

  /** Find every range whose spatial strip covers `cell` (O(coveringRanges) per cell edit). */
  findCovering(cell: CalcCellRef): string[] {
    const sk = calcSheetKey(cell.docId, cell.sheet);
    const hits: string[] = [];
    const sheetTiles = this.tilesBySheet.get(sk);

    if (sheetTiles) {
      const tk = tileKey(
        Math.floor(cell.row / TILE_SIZE),
        Math.floor(cell.col / TILE_SIZE)
      );
      const bucket = sheetTiles.get(tk);

      if (bucket) {
        for (const key of bucket) {
          const rec = this.byKey.get(key);

          if (rec && rangeContainsCell(rec.spatialStrip, cell)) {
            hits.push(key);
          }
        }
      }
    }

    const large = this.largeBySheet.get(sk);

    if (large) {
      for (const key of large) {
        const rec = this.byKey.get(key);

        if (rec && rangeContainsCell(rec.spatialStrip, cell)) {
          hits.push(key);
        }
      }
    }

    return hits;
  }

  /** Find every range (full logical bounds, including chained) whose full rectangle covers `cell`. */
  findFullCovering(cell: CalcCellRef): string[] {
    const sk = calcSheetKey(cell.docId, cell.sheet);
    const all = this.bySheet.get(sk);

    if (!all) return [];

    const hits: string[] = [];

    for (const key of all) {
      const rec = this.byKey.get(key);

      if (rec && rangeContainsCell(rec.range, cell)) {
        hits.push(key);
      }
    }

    return hits;
  }

  clear(): void {
    this.byKey.clear();
    this.largeBySheet.clear();
    this.tilesBySheet.clear();
    this.bySheet.clear();
  }
}

/**
 * Sparse 2D sheet occupancy tracker mapping `(row, col)` to node keys so range scans
 * and chunked segment-tree rebuilds inspect only occupied coordinates.
 */
export class CalcSheetOccupancy {
  private readonly bySheetRow = new Map<
    string,
    Map<number, Map<number, string>>
  >();
  private readonly bySheetCol = new Map<
    string,
    Map<number, Map<number, string>>
  >();
  private readonly bySheetCoord = new Map<string, Map<string, string>>();

  set(cell: CalcCellRef, nodeKey: string): void {
    const sk = calcSheetKey(cell.docId, cell.sheet);

    let rows = this.bySheetRow.get(sk);

    if (!rows) {
      rows = new Map();
      this.bySheetRow.set(sk, rows);
    }
    let rowMap = rows.get(cell.row);

    if (!rowMap) {
      rowMap = new Map();
      rows.set(cell.row, rowMap);
    }
    rowMap.set(cell.col, nodeKey);

    let cols = this.bySheetCol.get(sk);

    if (!cols) {
      cols = new Map();
      this.bySheetCol.set(sk, cols);
    }
    let colMap = cols.get(cell.col);

    if (!colMap) {
      colMap = new Map();
      cols.set(cell.col, colMap);
    }
    colMap.set(cell.row, nodeKey);

    let coords = this.bySheetCoord.get(sk);

    if (!coords) {
      coords = new Map();
      this.bySheetCoord.set(sk, coords);
    }
    coords.set(cellCoordKey(cell.row, cell.col), nodeKey);
  }

  delete(cell: CalcCellRef): void {
    const sk = calcSheetKey(cell.docId, cell.sheet);
    const rows = this.bySheetRow.get(sk);
    const rowMap = rows?.get(cell.row);

    if (rowMap) {
      rowMap.delete(cell.col);
      if (rowMap.size === 0) rows?.delete(cell.row);
      if (rows && rows.size === 0) this.bySheetRow.delete(sk);
    }

    const cols = this.bySheetCol.get(sk);
    const colMap = cols?.get(cell.col);

    if (colMap) {
      colMap.delete(cell.row);
      if (colMap.size === 0) cols?.delete(cell.col);
      if (cols && cols.size === 0) this.bySheetCol.delete(sk);
    }

    const coords = this.bySheetCoord.get(sk);

    if (coords) {
      coords.delete(cellCoordKey(cell.row, cell.col));
      if (coords.size === 0) this.bySheetCoord.delete(sk);
    }
  }

  getCoordKey(
    docId: string | undefined,
    sheet: string,
    row: number,
    col: number
  ): string | undefined {
    return this.bySheetCoord
      .get(calcSheetKey(docId, sheet))
      ?.get(cellCoordKey(row, col));
  }

  /**
   * Iterate occupied `(row, col, nodeKey)` inside `range` in deterministic row-major order.
   */
  forEachInRange(
    range: CalcRangeRef,
    visit: (row: number, col: number, nodeKey: string) => void
  ): void {
    const sk = calcSheetKey(range.docId, range.sheet);
    const height = range.endRow - range.startRow + 1;
    const width = range.endCol - range.startCol + 1;

    // Fast path for single-column ranges (e.g. A1:A50000): inspect only that column's map!
    if (width === 1) {
      const colMap = this.bySheetCol.get(sk)?.get(range.startCol);

      if (!colMap || colMap.size === 0) return;

      if (height <= colMap.size) {
        for (let r = range.startRow; r <= range.endRow; r += 1) {
          const k = colMap.get(r);

          if (k !== undefined) visit(r, range.startCol, k);
        }
      } else {
        const matchedRows: number[] = [];

        for (const r of colMap.keys()) {
          if (r >= range.startRow && r <= range.endRow) matchedRows.push(r);
        }
        matchedRows.sort((a, b) => a - b);
        for (const r of matchedRows) {
          const k = colMap.get(r);

          if (k !== undefined) visit(r, range.startCol, k);
        }
      }
      return;
    }

    const rows = this.bySheetRow.get(sk);

    if (!rows || rows.size === 0) return;

    if (height <= rows.size) {
      for (let r = range.startRow; r <= range.endRow; r += 1) {
        const rowMap = rows.get(r);

        if (!rowMap || rowMap.size === 0) continue;
        if (width <= rowMap.size) {
          for (let c = range.startCol; c <= range.endCol; c += 1) {
            const k = rowMap.get(c);

            if (k !== undefined) visit(r, c, k);
          }
        } else {
          const cols: number[] = [];

          for (const c of rowMap.keys()) {
            if (c >= range.startCol && c <= range.endCol) cols.push(c);
          }
          cols.sort((a, b) => a - b);
          for (const c of cols) {
            const k = rowMap.get(c);

            if (k !== undefined) visit(r, c, k);
          }
        }
      }
      return;
    }

    const matchedRows: number[] = [];

    for (const r of rows.keys()) {
      if (r >= range.startRow && r <= range.endRow) matchedRows.push(r);
    }
    matchedRows.sort((a, b) => a - b);
    for (const r of matchedRows) {
      const rowMap = rows.get(r);

      if (!rowMap) continue;
      const cols: number[] = [];

      for (const c of rowMap.keys()) {
        if (c >= range.startCol && c <= range.endCol) cols.push(c);
      }
      cols.sort((a, b) => a - b);
      for (const c of cols) {
        const k = rowMap.get(c);

        if (k !== undefined) visit(r, c, k);
      }
    }
  }

  clear(): void {
    this.bySheetRow.clear();
    this.bySheetCol.clear();
    this.bySheetCoord.clear();
  }
}

/**
 * Chunked binary segment tree over a monoid reducer (`combine`) so editing one cell in
 * a 50,000-cell range recomputes 1 chunk (`<= 64` rows/cols) and `log2(chunks) <= 10` combines.
 */
export class ChunkedMonoidTree<TAcc> {
  readonly axis: 'col' | 'row';
  readonly chunkSize: number;
  readonly leafCount: number;
  readonly startOffset: number;
  private readonly tree: Array<TAcc | undefined>;
  private readonly treeBase: number;

  constructor(
    axis: 'col' | 'row',
    startOffset: number,
    spanLength: number,
    chunkSize = 64
  ) {
    this.axis = axis;
    this.chunkSize = chunkSize;
    this.startOffset = startOffset;
    this.leafCount = Math.max(1, Math.ceil(spanLength / chunkSize));

    let base = 1;

    while (base < this.leafCount) base <<= 1;
    this.treeBase = base;
    this.tree = new Array<TAcc | undefined>(base * 2).fill(undefined);
  }

  chunkIndexFor(coord: number): number {
    return Math.floor((coord - this.startOffset) / this.chunkSize);
  }

  chunkBounds(chunkIndex: number, maxEnd: number): readonly [number, number] {
    const start = this.startOffset + chunkIndex * this.chunkSize;
    const end = Math.min(maxEnd, start + this.chunkSize - 1);

    return [start, end] as const;
  }

  setLeaf(chunkIndex: number, value: TAcc | undefined): void {
    this.tree[this.treeBase + chunkIndex] = value;
  }

  buildAll(combine: (left: TAcc, right: TAcc) => TAcc): void {
    for (let i = this.treeBase - 1; i >= 1; i -= 1) {
      const left = this.tree[i * 2];
      const right = this.tree[i * 2 + 1];

      if (left !== undefined && right !== undefined) {
        this.tree[i] = combine(left, right);
      } else {
        this.tree[i] = left ?? right;
      }
    }
  }

  updateLeaf(
    chunkIndex: number,
    value: TAcc | undefined,
    combine: (left: TAcc, right: TAcc) => TAcc
  ): void {
    let idx = this.treeBase + chunkIndex;

    this.tree[idx] = value;
    idx >>= 1;
    while (idx >= 1) {
      const left = this.tree[idx * 2];
      const right = this.tree[idx * 2 + 1];

      if (left !== undefined && right !== undefined) {
        this.tree[idx] = combine(left, right);
      } else {
        this.tree[idx] = left ?? right;
      }
      idx >>= 1;
    }
  }

  root(empty: () => TAcc): TAcc {
    return this.tree[1] ?? empty();
  }
}
