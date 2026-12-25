import {
  type Descendant,
  type ElementNode,
  getNodeAtDoc,
  hasPlugin,
  isElementNode,
  isTextNode,
  type Path,
  pathEquals,
  type Selection,
  type TextNode,
  nodeGet,
  selectionGet,
  valueGet,
  nodesInsert,
  nodesReplaceChildren,
  nodesSet,
} from '../../core';
import { isUnsafeCssValue, serializeStyle } from '../../core/render-spec';
import { escapeHtmlAttr } from '../../core/render-values';
import type { TableClipboardCtx } from '../../dom/input/table-types';
import { serializeAttrs } from '../../html/core-html';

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
  const readNodeAt = (p: Path) => nodeGet(ctx.editor, p, targetRoot);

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

export function tryToggleTableMultiCellMark(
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

export function tryPasteTableRectangle(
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

  const rawSel = selectionGet(ctx.editor);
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
    (pastedRows.length === 1 || !hasPlugin(ctx.editor, 'table'))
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

  let applied = false;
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
          nodesInsert(
            tx,
            Array.from({ length: missing }, () =>
              makeEmptyCell(rowCellType, allHeaders)
            ),
            { at: [...tablePathFinal, r, row.children.length], root: ctx.root }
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
          nodesSet(tx, widthPatch, { at: tablePathFinal, root: ctx.root });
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
        nodesInsert(tx, newRows, {
          at: [...tablePathFinal, existingRowCount],
          root: ctx.root,
        });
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
            nodesReplaceChildren(tx, [], {
              at: targetCellPath,
              count: liveCell.children.length,
              index: 0,
              root: ctx.root,
            });
          }
          nodesInsert(tx, nextChildren, {
            at: [...targetCellPath, 0],
            root: ctx.root,
          });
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
        applied = true;
      }
    },
    {
      merge: false,
      origin: ctx.ORIGIN_PASTE,
      tags: ['paste', 'semantic-command'],
    }
  );
  if (committed !== null || applied) {
    if (committed !== null) ctx.syncSelectionToDOM();
    return true;
  }
  return false;
}

export function extractTableCopySlice(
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
    valueGet(ctx.editor).roots
  );
  return {
    content: [slicedTable],
    openEnd: 0,
    openStart: 0,
    ...(roots ? { roots } : {}),
  };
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

export function serializeTableClipboardHtml(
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
