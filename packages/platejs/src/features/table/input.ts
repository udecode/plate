import {
  type Descendant,
  type ElementNode,
  escapeHtmlAttr,
  getNodeAtDoc,
  isElementNode,
  isTextNode,
  isUnsafeCssValue,
  type Path,
  pathCompare,
  pathEquals,
  type Point,
  type Selection,
  serializeAttrs,
  serializeStyle,
  type TextNode,
  type Transaction,
} from '../../core';
import { inputStages } from '../../core/input-stages';
import type { FeatureStage } from '../../dom/input/features';
import type { InputPointerDragContext } from '../../dom/input/pointer-types';
import type {
  TableClipboardCtx,
  TableDeleteContext,
  TableKeydownCtx,
} from '../../dom/input/table-types';
import type { EditorDomElement } from '../../dom/types';

function findEnclosingGridPath(
  getCurNode: (path: Path) => Descendant | null,
  path: Path,
  match: (el: ElementNode) => boolean
): Path | null {
  for (let len = path.length - 1; len >= 1; len -= 1) {
    const prefix = path.slice(0, len);
    const node = getCurNode(prefix);
    if (node && isElementNode(node) && match(node)) return prefix;
  }
  return null;
}

function collectTableCellPaths(
  node: Descendant,
  prefix: Path,
  isCell: (el: ElementNode) => boolean,
  out: Path[]
): void {
  if (!isElementNode(node)) return;
  if (isCell(node)) {
    out.push(prefix);
    return;
  }
  for (let i = 0; i < node.children.length; i += 1) {
    collectTableCellPaths(node.children[i], [...prefix, i], isCell, out);
  }
}

function clearCellContents(
  tx: Transaction,
  cellPath: Path,
  root: string | undefined,
  isInlineTypeName: (t: string, pred?: (t: string) => boolean) => boolean,
  isInline?: (t: string) => boolean,
  defaultParagraphType = 'paragraph'
): void {
  const cellNode = getNodeAtDoc(tx.getValue(), cellPath, root);
  if (!cellNode || !isElementNode(cellNode) || cellNode.children.length === 0) {
    return;
  }
  const hasBlockChildren = cellNode.children.some(
    (c) => isElementNode(c) && !isInlineTypeName(c.type, isInline)
  );
  if (hasBlockChildren) {
    tx.removeNodes(cellPath, 0, cellNode.children.length, root);
    const afterCell = getNodeAtDoc(tx.getValue(), cellPath, root);
    const insertAt =
      afterCell && isElementNode(afterCell) ? afterCell.children.length : 0;
    tx.insertNodes(
      cellPath,
      insertAt,
      [{ children: [{ text: '' }], type: defaultParagraphType }],
      root
    );
    return;
  }
  if (cellNode.children.length > 1) {
    tx.removeNodes(cellPath, 1, cellNode.children.length - 1, root);
  }
  const firstLeafPath = [...cellPath, 0];
  const firstLeaf = getNodeAtDoc(tx.getValue(), firstLeafPath, root);
  if (firstLeaf && isTextNode(firstLeaf) && firstLeaf.text.length > 0) {
    tx.deleteText(firstLeafPath, 0, firstLeaf.text.length, root);
  } else if (firstLeaf && isElementNode(firstLeaf)) {
    tx.removeNodes(cellPath, 0, 1, root);
    tx.insertNodes(cellPath, 0, [{ text: '' }], root);
  }
}

function deleteSelectedTableRange(
  tx: Transaction,
  from: Point,
  to: Point,
  mode: 'delete' | 'replace',
  {
    root,
    editor,
    findFirstLeafPath,
    findLastLeafPoint,
    comparePoints,
    isInlineTypeName,
    erase,
  }: TableDeleteContext
): Point | null {
  const { schema } = editor.kit;
  const isInlinePred = schema.isInline;
  const isCell = (el: ElementNode) =>
    schema.element(el.type)?.structure?.role === 'cell' ||
    ['tableCell', 'tableHeader', 'td', 'th', 'table-cell'].includes(el.type);
  const isGrid = (el: ElementNode) =>
    schema.element(el.type)?.structure?.role === 'grid' || el.type === 'table';
  const defaultParagraphType =
    schema.element('p') && !schema.element('paragraph') ? 'p' : 'paragraph';
  const getCurNode = (path: Path) => getNodeAtDoc(tx.getValue(), path, root);
  const fromCellPath = findEnclosingGridPath(getCurNode, from.path, isCell);
  const toCellPath = findEnclosingGridPath(getCurNode, to.path, isCell);
  if (!fromCellPath || !toCellPath || pathEquals(fromCellPath, toCellPath)) {
    return null;
  }
  const fromTablePath = findEnclosingGridPath(getCurNode, fromCellPath, isGrid);
  const toTablePath = findEnclosingGridPath(getCurNode, toCellPath, isGrid);
  if (
    !fromTablePath ||
    !toTablePath ||
    !pathEquals(fromTablePath, toTablePath)
  ) {
    return null;
  }
  const tableNode = getCurNode(fromTablePath);
  if (!tableNode || !isElementNode(tableNode)) return null;
  const allCells: Path[] = [];
  collectTableCellPaths(tableNode, fromTablePath, isCell, allCells);
  const startIdx = allCells.findIndex((p) => pathEquals(p, fromCellPath));
  const endIdx = allCells.findIndex((p) => pathEquals(p, toCellPath));
  if (startIdx === -1 || endIdx < startIdx) return null;

  const isCellCovered = (idx: number, cellPath: Path): boolean => {
    if (mode === 'replace') return true;
    if (idx > startIdx && idx < endIdx) return true;
    const cellNode = getCurNode(cellPath);
    if (!cellNode || !isElementNode(cellNode)) return false;
    if (idx === startIdx) {
      const cellStart: Point = {
        offset: 0,
        path: findFirstLeafPath(cellNode.children, cellPath),
      };
      return comparePoints(from, cellStart) <= 0;
    }
    if (idx === endIdx) {
      const cellEnd = findLastLeafPoint(cellNode, cellPath);
      return comparePoints(to, cellEnd) >= 0;
    }
    return false;
  };
  const endCovered = isCellCovered(endIdx, toCellPath);
  for (let i = endIdx; i >= startIdx; i -= 1) {
    const cellPath = allCells[i];
    if (!cellPath) continue;
    if (isCellCovered(i, cellPath)) {
      clearCellContents(
        tx,
        cellPath,
        root,
        isInlineTypeName,
        isInlinePred,
        defaultParagraphType
      );
      continue;
    }
    const cellNode = getCurNode(cellPath);
    if (!cellNode || !isElementNode(cellNode)) continue;
    if (i === endIdx) {
      const cellStart: Point = {
        offset: 0,
        path: findFirstLeafPath(cellNode.children, cellPath),
      };
      if (comparePoints(cellStart, to) < 0) {
        erase(tx, { anchor: cellStart, focus: to, kind: 'text' }, mode);
      }
    } else if (i === startIdx) {
      const cellEnd = findLastLeafPoint(cellNode, cellPath);
      if (comparePoints(from, cellEnd) < 0) {
        erase(tx, { anchor: from, focus: cellEnd, kind: 'text' }, mode);
      }
    }
  }
  if (endCovered || mode === 'replace') {
    const endCell = getCurNode(toCellPath);
    if (endCell && isElementNode(endCell) && endCell.children.length > 0) {
      const isTextOnlyEndCell = endCell.children.every(
        (c) =>
          isTextNode(c) ||
          (isElementNode(c) && isInlineTypeName(c.type, isInlinePred))
      );
      if (mode === 'delete' && isTextOnlyEndCell) return from;
      const lastIdx = endCell.children.length - 1;
      const lastChild = endCell.children[lastIdx];
      return {
        offset: 0,
        path:
          lastChild && isElementNode(lastChild)
            ? findFirstLeafPath(lastChild.children, [...toCellPath, lastIdx])
            : [...toCellPath, lastIdx],
      };
    }
  }
  return from;
}

function resolveSelectedTableCells(
  ctx: TableClipboardCtx,
  rawSel: Selection | null,
  targetRoot: string | undefined = ctx.root
): {
  readonly cellPaths: readonly Path[];
  readonly maxCol: number;
  readonly maxRow: number;
  readonly minCol: number;
  readonly minRow: number;
  readonly tableNode: ElementNode;
  readonly tablePath: Path;
} | null {
  if (!rawSel) return null;
  const rawSelRoot =
    'root' in rawSel && typeof rawSel.root === 'string'
      ? rawSel.root === 'main'
        ? undefined
        : rawSel.root
      : undefined;
  if (rawSelRoot !== targetRoot) return null;
  const readNodeAt = (p: Path) => ctx.editor.read.node(p, targetRoot);

  let tablePath: Path | null = null;
  let candidatePaths: readonly Path[] = [];

  if (rawSel.kind === 'grid') {
    ({ tablePath } = rawSel);
    const explicitPaths =
      'paths' in rawSel &&
      Array.isArray((rawSel as { readonly paths?: unknown }).paths)
        ? ((rawSel as { readonly paths: readonly Path[] }).paths ?? [])
        : [];
    if (explicitPaths.length > 0) {
      candidatePaths = explicitPaths;
    } else {
      const minR = Math.min(rawSel.anchorCell[0], rawSel.focusCell[0]);
      const maxR = Math.max(rawSel.anchorCell[0], rawSel.focusCell[0]);
      const minC = Math.min(rawSel.anchorCell[1], rawSel.focusCell[1]);
      const maxC = Math.max(rawSel.anchorCell[1], rawSel.focusCell[1]);
      const derived: Path[] = [];
      for (let r = minR; r <= maxR; r += 1) {
        for (let c = minC; c <= maxC; c += 1) {
          derived.push([...tablePath, r, c]);
        }
      }
      candidatePaths = derived;
    }
  } else if (rawSel.kind === 'node' && rawSel.paths.length > 0) {
    const first = rawSel.paths[0];
    if (first.length < 3) return null;
    const firstNode = readNodeAt(first);
    if (!ctx.isTableCellNode(firstNode)) return null;
    const commonTablePath = first.slice(0, -2);
    const tbl = readNodeAt(commonTablePath);
    if (!tbl || !isElementNode(tbl) || !ctx.isTableGridNode(tbl)) return null;
    for (const p of rawSel.paths) {
      if (p.length !== commonTablePath.length + 2) return null;
      for (let d = 0; d < commonTablePath.length; d += 1) {
        if (p[d] !== commonTablePath[d]) return null;
      }
      if (!ctx.isTableCellNode(readNodeAt(p))) return null;
    }
    tablePath = commonTablePath;
    candidatePaths = rawSel.paths;
  } else {
    return null;
  }

  if (!tablePath || candidatePaths.length === 0) return null;
  const tableNode = readNodeAt(tablePath);
  if (
    !tableNode ||
    !isElementNode(tableNode) ||
    !ctx.isTableGridNode(tableNode)
  ) {
    return null;
  }

  const depth = tablePath.length;
  let minRow = Number.POSITIVE_INFINITY;
  let maxRow = Number.NEGATIVE_INFINITY;
  let minCol = Number.POSITIVE_INFINITY;
  let maxCol = Number.NEGATIVE_INFINITY;
  const validPaths: Path[] = [];
  for (const p of candidatePaths) {
    if (p.length !== depth + 2) continue;
    const r = p[depth];
    const c = p[depth + 1];
    if (typeof r !== 'number' || typeof c !== 'number') continue;
    if (r < minRow) minRow = r;
    if (r > maxRow) maxRow = r;
    if (c < minCol) minCol = c;
    if (c > maxCol) maxCol = c;
    validPaths.push(p);
  }
  if (validPaths.length === 0 || !Number.isFinite(minRow)) return null;
  return {
    cellPaths: validPaths,
    maxCol,
    maxRow,
    minCol,
    minRow,
    tableNode,
    tablePath,
  };
}

function tryToggleTableMultiCellMark(
  ctx: TableClipboardCtx,
  markKey: string,
  rawSel: Selection | null
): boolean {
  const tableSel = resolveSelectedTableCells(ctx, rawSel, ctx.root);
  if (!tableSel || !rawSel || ctx.isReadOnly()) return false;
  const leafEntries: Array<{ readonly leaf: TextNode; readonly path: Path }> =
    [];
  const collectCellLeaves = (node: Descendant, path: Path) => {
    if (isTextNode(node)) {
      leafEntries.push({ leaf: node, path });
      return;
    }
    if (!isElementNode(node) || ctx.isVoidBlock(node)) return;
    for (let i = 0; i < node.children.length; i += 1) {
      collectCellLeaves(node.children[i], [...path, i]);
    }
  };
  for (const cellPath of tableSel.cellPaths) {
    const cellNode = ctx.readNode(cellPath);
    if (cellNode) collectCellLeaves(cellNode, cellPath);
  }
  if (leafEntries.length === 0) return false;
  const nonEmptyLeaves = leafEntries.filter(
    (item) => item.leaf.text.length > 0
  );
  const checkLeaves = nonEmptyLeaves.length > 0 ? nonEmptyLeaves : leafEntries;
  const allActive = checkLeaves.every((item) => Boolean(item.leaf[markKey]));
  const nextVal = allActive ? undefined : true;
  ctx.editor.tx(
    (tx) => {
      for (const item of leafEntries) {
        tx.setLeafMarks(item.path, { [markKey]: nextVal }, ctx.root);
      }
      tx.setSelection(rawSel);
    },
    { merge: false, origin: 'input:mark' }
  );
  ctx.syncSelectionToDOM();
  return true;
}

function tryPasteTableRectangle(
  ctx: TableClipboardCtx,
  slice: {
    readonly content: readonly Descendant[];
    readonly openEnd: number;
    readonly openStart: number;
  }
): boolean {
  if (slice.content.length !== 1) return false;
  const pastedTable = slice.content[0];
  if (!isElementNode(pastedTable) || !ctx.isTableGridNode(pastedTable)) {
    return false;
  }
  const pastedRows: ElementNode[] = [];
  for (const child of pastedTable.children) {
    if (!isElementNode(child)) continue;
    if (ctx.isTableRowNode(child)) {
      pastedRows.push(child);
    } else if (
      child.type === 'tbody' ||
      child.type === 'thead' ||
      child.type === 'tfoot'
    ) {
      for (const sub of child.children) {
        if (isElementNode(sub) && ctx.isTableRowNode(sub)) {
          pastedRows.push(sub);
        }
      }
    }
  }
  if (pastedRows.length === 0) return false;
  const pasteColCount = pastedRows.reduce(
    (max, row) => Math.max(max, row.children.length),
    0
  );
  if (pasteColCount === 0) return false;

  const rawSel = ctx.editor.read.selection();
  let targetTablePath: Path | null = null;
  let anchorRow = 0;
  let anchorCol = 0;

  const tableSel = resolveSelectedTableCells(ctx, rawSel, ctx.root);
  if (tableSel) {
    targetTablePath = tableSel.tablePath;
    anchorRow = tableSel.minRow;
    anchorCol = tableSel.minCol;
  } else if (rawSel?.kind === 'text') {
    const activeSel = ctx.getActiveSelection();
    if (!activeSel) return false;
    const anchorCellPath = ctx.findEnclosingTableCellPath(
      activeSel.anchor.path
    );
    if (!anchorCellPath) return false;
    const anchorTablePath = ctx.findEnclosingTablePath(anchorCellPath);
    if (
      !anchorTablePath ||
      anchorCellPath.length !== anchorTablePath.length + 2
    ) {
      return false;
    }
    if (!ctx.isCollapsedSelection(activeSel)) {
      const focusCellPath = ctx.findEnclosingTableCellPath(
        activeSel.focus.path
      );
      const focusTablePath = focusCellPath
        ? ctx.findEnclosingTablePath(focusCellPath)
        : null;
      if (
        !focusCellPath ||
        !focusTablePath ||
        !pathEquals(anchorTablePath, focusTablePath) ||
        focusCellPath.length !== anchorTablePath.length + 2
      ) {
        return false;
      }
      anchorRow = Math.min(
        anchorCellPath[anchorTablePath.length],
        focusCellPath[anchorTablePath.length]
      );
      anchorCol = Math.min(
        anchorCellPath[anchorTablePath.length + 1],
        focusCellPath[anchorTablePath.length + 1]
      );
    } else {
      anchorRow = anchorCellPath[anchorTablePath.length];
      anchorCol = anchorCellPath[anchorTablePath.length + 1];
    }
    targetTablePath = anchorTablePath;
  } else {
    return false;
  }

  const targetTable = ctx.readNode(targetTablePath);
  if (
    !targetTable ||
    !isElementNode(targetTable) ||
    !ctx.isTableGridNode(targetTable)
  ) {
    return false;
  }

  const anchorRowNode = targetTable.children[anchorRow];
  const targetCell =
    anchorRowNode && isElementNode(anchorRowNode)
      ? anchorRowNode.children[anchorCol]
      : null;
  if (
    targetCell &&
    isElementNode(targetCell) &&
    ctx.isTextOnlyCellNode(targetCell) &&
    (pastedRows.length === 1 || !ctx.editor.kit.pluginsByKey.has('table'))
  ) {
    return false;
  }

  const existingRows = targetTable.children;
  const existingRowCount = existingRows.length;
  const existingColCount = existingRows.reduce(
    (max, row) =>
      isElementNode(row) && ctx.isTableRowNode(row)
        ? Math.max(max, row.children.length)
        : max,
    0
  );
  const firstRow = existingRows.find(
    (row): row is ElementNode => isElementNode(row) && ctx.isTableRowNode(row)
  );
  const lastRow = [...existingRows]
    .reverse()
    .find(
      (row): row is ElementNode => isElementNode(row) && ctx.isTableRowNode(row)
    );
  const rowType = firstRow?.type ?? 'tr';
  const sampleCell = lastRow?.children.find(
    (c): c is ElementNode => isElementNode(c) && ctx.isTableCellNode(c)
  );
  const defaultCellType =
    sampleCell?.type === 'th'
      ? 'td'
      : sampleCell?.type === 'tableHeader' ||
          sampleCell?.type === 'tableHeaderCell'
        ? 'tableCell'
        : (sampleCell?.type ?? (rowType === 'tableRow' ? 'tableCell' : 'td'));
  const defaultParagraphType = ctx.getDefaultParagraphType();
  const makeEmptyCell = (cellType: string, isHeader = false): ElementNode => ({
    children: [{ children: [{ text: '' }], type: defaultParagraphType }],
    ...(isHeader ? { header: true } : {}),
    type: cellType,
  });
  const clonePastedNode = (node: Descendant): Descendant => {
    const stripped = ctx.stripReviewMarks(node);
    if (isTextNode(stripped)) return { ...stripped };
    const next: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(stripped)) {
      if (k === 'id' || k === 'children') continue;
      next[k] = v;
    }
    next.children = stripped.children.map(clonePastedNode);
    return next as unknown as ElementNode;
  };

  const neededRows = anchorRow + pastedRows.length;
  const neededCols = anchorCol + pasteColCount;
  const finalColCount = Math.max(existingColCount, neededCols);
  const tablePathFinal = targetTablePath;

  const committed = ctx.editor.tx(
    (tx) => {
      if (finalColCount > existingColCount) {
        for (let r = 0; r < existingRowCount; r += 1) {
          const row = existingRows[r];
          if (!isElementNode(row) || !ctx.isTableRowNode(row)) continue;
          const missing = finalColCount - row.children.length;
          if (missing <= 0) continue;
          const lastCell = row.children.at(-1);
          const rowCellType =
            lastCell && isElementNode(lastCell) && ctx.isTableCellNode(lastCell)
              ? lastCell.type
              : defaultCellType;
          const allHeaders =
            row.children.length > 0 &&
            row.children.every(
              (c) =>
                isElementNode(c) &&
                Boolean((c as Record<string, unknown>).header)
            );
          tx.insertNodes(
            [...tablePathFinal, r],
            row.children.length,
            Array.from({ length: missing }, () =>
              makeEmptyCell(rowCellType, allHeaders)
            ),
            ctx.root
          );
        }
        const tableRec = targetTable as Record<string, unknown>;
        const extendWidths = (arr: readonly unknown[]): unknown[] => {
          const copy = [...arr];
          let fallback = 120;
          for (let i = arr.length - 1; i >= 0; i -= 1) {
            const w = arr[i];
            if (typeof w === 'number' && Number.isFinite(w) && w >= 48) {
              fallback = w;
              break;
            }
          }
          while (copy.length < finalColCount) copy.push(fallback);
          return copy;
        };
        const widthPatch: Record<string, unknown> = {};
        if (Array.isArray(tableRec.columnWidths)) {
          widthPatch.columnWidths = extendWidths(tableRec.columnWidths);
        }
        if (Array.isArray(tableRec.colSizes)) {
          widthPatch.colSizes = extendWidths(tableRec.colSizes);
        }
        if (Object.keys(widthPatch).length > 0) {
          tx.setNodeProps(tablePathFinal, widthPatch, ctx.root);
        }
      }
      if (neededRows > existingRowCount) {
        const missingRows = neededRows - existingRowCount;
        const newRows: ElementNode[] = Array.from(
          { length: missingRows },
          () => ({
            children: Array.from({ length: finalColCount }, () =>
              makeEmptyCell(defaultCellType)
            ),
            type: rowType,
          })
        );
        tx.insertNodes(tablePathFinal, existingRowCount, newRows, ctx.root);
      }
      const pastedPaths: Path[] = [];
      for (let dr = 0; dr < pastedRows.length; dr += 1) {
        const srcRow = pastedRows[dr];
        for (let dc = 0; dc < srcRow.children.length; dc += 1) {
          const srcCell = srcRow.children[dc];
          const targetCellPath: Path = [
            ...tablePathFinal,
            anchorRow + dr,
            anchorCol + dc,
          ];
          const liveCell = getNodeAtDoc(
            tx.getValue(),
            targetCellPath,
            ctx.root
          );
          if (!liveCell || !isElementNode(liveCell)) continue;
          const nextChildren: Descendant[] =
            isElementNode(srcCell) && srcCell.children.length > 0
              ? srcCell.children.map(clonePastedNode)
              : [
                  {
                    children: [{ text: '' }],
                    type: defaultParagraphType,
                  },
                ];
          if (liveCell.children.length > 0) {
            tx.removeNodes(
              targetCellPath,
              0,
              liveCell.children.length,
              ctx.root
            );
          }
          tx.insertNodes(targetCellPath, 0, nextChildren, ctx.root);
          pastedPaths.push(targetCellPath);
        }
      }
      if (pastedPaths.length > 0) {
        const endRow = anchorRow + pastedRows.length - 1;
        const endCol = anchorCol + pasteColCount - 1;
        tx.setSelection({
          anchorCell: [anchorRow, anchorCol],
          anchorPath: [...tablePathFinal, anchorRow, anchorCol],
          focusCell: [endRow, endCol],
          focusPath: [...tablePathFinal, endRow, endCol],
          kind: 'grid',
          paths: pastedPaths,
          tablePath: tablePathFinal,
          ...(ctx.root !== undefined ? { root: ctx.root } : {}),
        } as unknown as Selection);
      }
    },
    {
      merge: false,
      origin: ctx.ORIGIN_PASTE,
      tags: ['paste', 'semantic-command'],
    }
  );
  if (committed !== null) {
    ctx.syncSelectionToDOM();
    return true;
  }
  return false;
}

function extractTableCopySlice(
  ctx: TableClipboardCtx,
  rawSel: Selection | null,
  targetRoot: string | undefined
) {
  const tableSel = resolveSelectedTableCells(ctx, rawSel, targetRoot);
  if (!tableSel) return null;
  const depth = tableSel.tablePath.length;
  const colsByRow = new Map<number, Set<number>>();
  for (const p of tableSel.cellPaths) {
    const r = p[depth];
    const c = p[depth + 1];
    if (typeof r !== 'number' || typeof c !== 'number') continue;
    let colSet = colsByRow.get(r);
    if (!colSet) {
      colSet = new Set<number>();
      colsByRow.set(r, colSet);
    }
    colSet.add(c);
  }
  const sortedRowIndices = Array.from(colsByRow.keys()).sort((a, b) => a - b);
  const slicedRows: ElementNode[] = [];
  for (const r of sortedRowIndices) {
    const rowNode = tableSel.tableNode.children[r];
    if (!rowNode || !isElementNode(rowNode)) continue;
    const sortedColIndices = Array.from(colsByRow.get(r) ?? []).sort(
      (a, b) => a - b
    );
    const slicedCells: Descendant[] = [];
    for (const c of sortedColIndices) {
      const cellNode = rowNode.children[c];
      if (cellNode) slicedCells.push(ctx.stripReviewMarks(cellNode));
    }
    if (slicedCells.length > 0) {
      slicedRows.push({ ...rowNode, children: slicedCells });
    }
  }
  if (slicedRows.length === 0) return null;
  const slicedTable: ElementNode = {
    ...tableSel.tableNode,
    children: slicedRows,
  };
  const roots = ctx.collectReferencedRoots(
    [slicedTable],
    ctx.editor.read.value().roots
  );
  return {
    content: [slicedTable],
    openEnd: 0,
    openStart: 0,
    ...(roots ? { roots } : {}),
  };
}

function handleTableSidePaddingPointerDown(
  ctx: InputPointerDragContext,
  event: Event,
  mouseEv: MouseEvent
): boolean {
  const { compLease, editable, foreignSurfaces, inEditable, isSetRoot } = ctx;
  const view = editable.ownerDocument.defaultView;
  if (!view) return false;
  if (
    !(
      mouseEv.detail === 1 &&
      !mouseEv.shiftKey &&
      !mouseEv.ctrlKey &&
      !mouseEv.metaKey &&
      !mouseEv.altKey &&
      !ctx.isReadOnly() &&
      !isSetRoot() &&
      !compLease.active &&
      event.target instanceof view.HTMLElement &&
      (event.target === editable ||
        (inEditable(event.target) &&
          !foreignSurfaces.contains(event.target) &&
          !ctx.isInsideNestedEditorRoot(editable, event.target) &&
          !event.target.closest(
            'table, button, input, textarea, select, [role="button"], [role="menuitem"], [data-toolbar], [data-table-overlay], [data-table-resize-handle], [data-table-column-handle], [data-table-row-handle-slot], [data-table-extend-bar]'
          )))
    )
  ) {
    return false;
  }
  let sideTableBlockEl: EditorDomElement | null = null;
  if (event.target === ctx.editable) {
    const hintIdx = ctx.getSelectionHintIdx();
    for (const kid of Array.from(ctx.editable.children)) {
      if (ctx.isForeign(kid)) continue;
      const targetKid =
        ctx.getAttr(kid, 'data-virtual-slot') === 'true' &&
        typeof (kid as EditorDomElement).__edBlockIdx !== 'number'
          ? kid.firstElementChild
          : kid;
      if (!targetKid) continue;
      const cand = ctx.findEnclosingBlockEl(ctx.editable, targetKid, hintIdx);
      if (!cand || typeof cand.__edBlockIdx !== 'number') continue;
      const candNode = ctx.getBlock(cand.__edBlockIdx);
      if (!candNode || !ctx.isTableGridNode(candNode)) continue;
      const r = cand.getBoundingClientRect();
      if (
        (r.width > 0 || r.height > 0) &&
        mouseEv.clientY >= r.top - 4 &&
        mouseEv.clientY <= r.bottom + 4
      ) {
        sideTableBlockEl = cand;
        break;
      }
    }
  } else if (event.target instanceof view.Node) {
    const cand = ctx.findEnclosingBlockEl(
      ctx.editable,
      event.target,
      ctx.getSelectionHintIdx()
    );
    if (cand && typeof cand.__edBlockIdx === 'number') {
      const candNode = ctx.getBlock(cand.__edBlockIdx);
      if (candNode && ctx.isTableGridNode(candNode)) {
        sideTableBlockEl = cand;
      }
    }
  }
  if (!sideTableBlockEl || typeof sideTableBlockEl.__edBlockIdx !== 'number') {
    return false;
  }
  const tableIdx = sideTableBlockEl.__edBlockIdx;
  const tableNode = ctx.getBlock(tableIdx);
  const tableEl =
    sideTableBlockEl.tagName === 'TABLE'
      ? sideTableBlockEl
      : sideTableBlockEl.querySelector('table');
  if (!tableNode || !isElementNode(tableNode) || !tableEl) return false;
  const tableRect = tableEl.getBoundingClientRect();
  const isLeftSide = mouseEv.clientX < tableRect.left;
  const isRightSide = mouseEv.clientX > tableRect.right;
  if (
    !(tableRect.width > 0 && tableRect.height > 0) ||
    (!isLeftSide && !isRightSide) ||
    mouseEv.clientY < tableRect.top - 4 ||
    mouseEv.clientY > tableRect.bottom + 4
  ) {
    return false;
  }
  const trEls = Array.from(tableEl.querySelectorAll('tr')).filter(
    (tr) => tr.closest('table') === tableEl
  );
  let bestRowIdx = -1;
  let bestRowDist = Number.POSITIVE_INFINITY;
  for (let rIdx = 0; rIdx < trEls.length; rIdx += 1) {
    const trRect = trEls[rIdx].getBoundingClientRect();
    if (trRect.height === 0 && trRect.width === 0) continue;
    if (mouseEv.clientY >= trRect.top && mouseEv.clientY <= trRect.bottom) {
      bestRowIdx = rIdx;
      break;
    }
    const dist =
      mouseEv.clientY < trRect.top
        ? trRect.top - mouseEv.clientY
        : mouseEv.clientY - trRect.bottom;
    if (dist < bestRowDist) {
      bestRowDist = dist;
      bestRowIdx = rIdx;
    }
  }
  if (bestRowIdx < 0 || bestRowIdx >= tableNode.children.length) return false;
  const rowNode = tableNode.children[bestRowIdx];
  if (!rowNode || !isElementNode(rowNode) || rowNode.children.length === 0) {
    return false;
  }
  const cellIdx = isLeftSide ? 0 : rowNode.children.length - 1;
  const cellNode = rowNode.children[cellIdx];
  const cellPath: Path = [tableIdx, bestRowIdx, cellIdx];
  if (!cellNode) return false;
  const targetPt: Point = isLeftSide
    ? isElementNode(cellNode)
      ? { offset: 0, path: ctx.findFirstLeafPath(cellNode.children, cellPath) }
      : { offset: 0, path: cellPath }
    : ctx.findLastLeafPoint(cellNode, cellPath);
  ctx.ps.pointerDownInEditable = true;
  ctx.ps.pendingKeyNavClamp = null;
  ctx.ps.focusNonTextGuardUntil = 0;
  // native-override: clicking table cell padding snaps caret into clicked cell in model instead of wrong edge
  mouseEv.preventDefault();
  ctx.editor.tx(
    (tx) => {
      ctx.commitCollapsedSelection(tx, targetPt);
    },
    { origin: 'dom:padding-click', save: false }
  );
  ctx.editable.focus({ preventScroll: true });
  ctx.syncSelectionToDOM(undefined, true);
  return true;
}

function handleTableKeyDown(
  ctx: TableKeydownCtx,
  event: KeyboardEvent
): boolean {
  if (
    event.defaultPrevented ||
    event.metaKey ||
    event.ctrlKey ||
    event.altKey ||
    event.shiftKey
  ) {
    return false;
  }
  const isCell =
    ctx.isTableCellNode ??
    ((node: Descendant | null) =>
      !!node &&
      isElementNode(node) &&
      [
        'tableCell',
        'tableHeader',
        'tableHeaderCell',
        'td',
        'th',
        'table-cell',
      ].includes(node.type));
  const cellAt =
    ctx.findEnclosingTableCellPath ??
    ((path: Path) => findEnclosingGridPath(ctx.readNode, path, isCell));
  if (event.key === 'Enter') {
    const focus = ctx.getActiveSelection()?.focus;
    const path = focus && cellAt(focus.path);
    if (path && path.length + 1 === focus.path.length) {
      // native-override: flat cells have no paragraph to split.
      event.preventDefault();
      return true;
    }
  }
  if (event.key === 'ArrowDown') {
    const sel = ctx.getActiveSelection();
    if (sel && ctx.isCollapsedSelection(sel)) {
      const tablePath = ctx.findEnclosingTablePath
        ? ctx.findEnclosingTablePath(sel.anchor.path)
        : findEnclosingGridPath(
            ctx.readNode,
            sel.anchor.path,
            (node) => node.type === 'table'
          );
      if (
        tablePath &&
        tablePath.length === 1 &&
        tablePath[0] === ctx.editor.read.blockCount(ctx.root) - 1
      ) {
        const tableNode = ctx.readNode(tablePath);
        const cellPath = cellAt(sel.anchor.path);
        if (
          tableNode &&
          isElementNode(tableNode) &&
          cellPath &&
          cellPath.length >= 2 &&
          cellPath[1] === tableNode.children.length - 1
        ) {
          const leaf = ctx.readNode(sel.anchor.path);
          if (!leaf || !isTextNode(leaf) || !leaf.text.includes('\n')) {
            // native-override: prevent browser ArrowDown from escaping last table row when cell has single visual line
            event.preventDefault();
            return true;
          }
        }
      }
    }
    return false;
  }
  if (event.key === 'ArrowLeft' && !ctx.isReadOnly()) {
    const sel = ctx.getActiveSelection();
    if (
      sel &&
      sel.anchor.offset === 0 &&
      pathCompare(sel.anchor.path, sel.focus.path) === 0 &&
      sel.anchor.offset === sel.focus.offset
    ) {
      const cellPath = cellAt(sel.anchor.path);
      if (
        cellPath &&
        cellPath.length >= 3 &&
        sel.anchor.path.length === cellPath.length + 1 &&
        sel.anchor.path[cellPath.length] === 0
      ) {
        const rowPath = cellPath.slice(0, -1);
        const cellIdx = cellPath.at(-1) ?? 0;
        let prevCellPath: Path | null = null;
        if (cellIdx > 0) {
          prevCellPath = [...rowPath, cellIdx - 1];
        } else {
          const rowIdx = rowPath.at(-1) ?? 0;
          if (rowIdx > 0) {
            const prevRowPath = [...rowPath.slice(0, -1), rowIdx - 1];
            const prevRow = ctx.readNode(prevRowPath);
            if (
              prevRow &&
              isElementNode(prevRow) &&
              prevRow.children.length > 0
            ) {
              prevCellPath = [...prevRowPath, prevRow.children.length - 1];
            }
          }
        }
        const prevCell = prevCellPath ? ctx.readNode(prevCellPath) : null;
        if (
          prevCellPath &&
          prevCell &&
          isElementNode(prevCell) &&
          isCell(prevCell) &&
          prevCell.children.length === 1 &&
          isTextNode(prevCell.children[0]) &&
          prevCell.children[0].text.length === 0
        ) {
          // native-override: place caret directly into empty previous table cell in model instead of browser skip
          event.preventDefault();
          const targetPt: Point = { offset: 0, path: [...prevCellPath, 0] };
          ctx.editor.tx(
            (tx) => {
              ctx.commitCollapsedSelection(tx, targetPt);
            },
            { origin: 'input:arrowLeftEmptyCell', save: false }
          );
          ctx.syncSelectionToDOM();
          return true;
        }
      }
    }
  }
  return false;
}

function serializeTableBorderStyles(
  borders: unknown
): Readonly<Record<string, string>> {
  const styles: Record<string, string> = {};
  if (!borders || typeof borders !== 'object') return styles;
  for (const side of ['top', 'right', 'bottom', 'left'] as const) {
    const b = (borders as Record<string, unknown>)[side] as
      | {
          readonly color?: string;
          readonly style?: string;
          readonly width?: number;
        }
      | undefined;
    if (!b || typeof b !== 'object') continue;
    const width = typeof b.width === 'number' ? `${b.width}px` : '1px';
    const style = typeof b.style === 'string' ? b.style : 'solid';
    const color = typeof b.color === 'string' ? b.color : 'currentColor';
    const val = `${width} ${style} ${color}`;
    if (!isUnsafeCssValue(val)) {
      styles[`border-${side}`] = val;
    }
  }
  return styles;
}

function serializeTableClipboardHtml(
  el: ElementNode,
  path: Path,
  renderChildren: (children: readonly Descendant[], basePath: Path) => string
): string | null {
  const { type } = el;
  if (type === 'table') {
    const styles: Record<string, string | number> = {};
    if (typeof el.marginLeft === 'number' && Number.isFinite(el.marginLeft)) {
      styles['margin-left'] = `${el.marginLeft}px`;
    }
    const styleStr = serializeStyle(styles);
    const tableAttrs = styleStr ? ` style="${escapeHtmlAttr(styleStr)}"` : '';
    let colgroup = '';
    if (Array.isArray(el.columnWidths) && el.columnWidths.length > 0) {
      const cols = (el.columnWidths as readonly unknown[])
        .map((w) =>
          typeof w === 'number' && Number.isFinite(w) && w > 0
            ? `<col style="width: ${w}px" />`
            : '<col />'
        )
        .join('');
      colgroup = `<colgroup>${cols}</colgroup>`;
    }
    return `<table${tableAttrs}>${colgroup}<tbody>${renderChildren(el.children, path)}</tbody></table>`;
  }
  if (type === 'tableRow' || type === 'tr') {
    const styles: Record<string, string | number> = {};
    if (typeof el.height === 'number' && Number.isFinite(el.height)) {
      styles.height = `${el.height}px`;
    }
    const styleStr = serializeStyle(styles);
    const trAttrs = styleStr ? ` style="${escapeHtmlAttr(styleStr)}"` : '';
    return `<tr${trAttrs}>${renderChildren(el.children, path)}</tr>`;
  }
  if (type === 'tableCell' || type === 'td' || type === 'th') {
    const tag = type === 'th' || el.header === true ? 'th' : 'td';
    const styles: Record<string, string | number> = {
      ...serializeTableBorderStyles(el.borders),
    };
    if (
      typeof el.backgroundColor === 'string' &&
      !isUnsafeCssValue(el.backgroundColor)
    ) {
      styles['background-color'] = el.backgroundColor;
    }
    const attrs: Record<string, string | undefined> = {
      colspan:
        typeof el.colSpan === 'number' && el.colSpan > 1
          ? String(el.colSpan)
          : undefined,
      rowspan:
        typeof el.rowSpan === 'number' && el.rowSpan > 1
          ? String(el.rowSpan)
          : undefined,
      style: serializeStyle(styles) || undefined,
    };
    return `<${tag}${serializeAttrs(attrs)}>${renderChildren(el.children, path)}</${tag}>`;
  }
  return null;
}

/** Adds table keyboard, pointer and clipboard handling to a custom grid plugin. */
export function tableInputSlots() {
  return inputStages<FeatureStage>(
    { table: 'deleteSelectedTableRange', intent: deleteSelectedTableRange },
    { table: 'extractTableCopySlice', intent: extractTableCopySlice },
    { table: 'handleTableKeyDown', intent: handleTableKeyDown },
    {
      table: 'handleTableSidePaddingPointerDown',
      intent: handleTableSidePaddingPointerDown,
    },
    {
      table: 'serializeTableClipboardHtml',
      intent: serializeTableClipboardHtml,
    },
    { table: 'tryPasteTableRectangle', intent: tryPasteTableRectangle },
    {
      table: 'tryToggleTableMultiCellMark',
      intent: tryToggleTableMultiCellMark,
    }
  );
}
