import {
  type Descendant,
  type ElementNode,
  getNodeAtDoc,
  hasPlugin,
  isElementNode,
  isTextNode,
  nodesInsert,
  nodesReplaceChildren,
  nodesSet,
  type Path,
  pathEquals,
  type Selection,
  selectionGet,
  type TextNode,
  valueGet,
} from '../../core';
import { isUnsafeCssValue, serializeStyle } from '../../core/render-spec';
import { escapeHtmlAttr } from '../../core/render-values';
import type { TableClipboardCtx } from '../../dom/input/table-types';
import { serializeAttrs } from '../../html/core-html';
import { readTableSelectionInfo } from './queries-selection';
import {
  buildTableWidthPatch,
  getTableRows,
  inferTableRowAndCellTypes,
  readStoredTableWidths,
} from './table-map';

function resolveSelectedTableCells(
  ctx: TableClipboardCtx,
  rawSel: Selection | null,
  targetRoot: string | undefined = ctx.root
) {
  if (!rawSel || (rawSel.kind !== 'grid' && rawSel.kind !== 'node')) {
    return null;
  }
  const selRoot =
    'root' in rawSel &&
    typeof rawSel.root === 'string' &&
    rawSel.root !== 'main'
      ? rawSel.root
      : undefined;
  if (selRoot !== targetRoot) return null;
  const view = readTableSelectionInfo(ctx.editor, rawSel);
  if (!view?.cells.length || !ctx.isTableGridNode(view.table[0])) return null;
  return {
    cellPaths: view.cells.map(([, p]) => p),
    minCol: view.bounds.minCol,
    minRow: view.bounds.minRow,
    tableNode: view.table[0],
    tablePath: view.table[1],
  };
}

export function tryToggleTableMultiCellMark(
  ctx: TableClipboardCtx,
  markKey: string,
  rawSel: Selection | null
): boolean {
  const tableSel = resolveSelectedTableCells(ctx, rawSel, ctx.root);
  if (!tableSel || !rawSel || ctx.isReadOnly()) return false;
  const leaves: Array<{ readonly leaf: TextNode; readonly path: Path }> = [];
  const walk = (node: Descendant, path: Path) => {
    if (isTextNode(node)) leaves.push({ leaf: node, path });
    else if (isElementNode(node) && !ctx.isVoidBlock(node)) {
      node.children.forEach((c, i) => walk(c, [...path, i]));
    }
  };
  for (const p of tableSel.cellPaths) {
    const cell = ctx.readNode(p);
    if (cell) walk(cell, p);
  }
  if (!leaves.length) return false;
  const nonEmpty = leaves.filter((item) => item.leaf.text.length > 0);
  const nextVal = (nonEmpty.length ? nonEmpty : leaves).every((item) =>
    Boolean(item.leaf[markKey])
  )
    ? undefined
    : true;
  ctx.editor.tx(
    (tx) => {
      for (const item of leaves) {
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
  const pastedRows = getTableRows(pastedTable).filter((r) =>
    ctx.isTableRowNode(r)
  );
  const pasteCols = pastedRows.reduce(
    (max, row) => Math.max(max, row.children.length),
    0
  );
  if (!pastedRows.length || !pasteCols) return false;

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
    const aCell = activeSel
      ? ctx.findEnclosingTableCellPath(activeSel.anchor.path)
      : null;
    const aTable = aCell ? ctx.findEnclosingTablePath(aCell) : null;
    if (!activeSel || !aCell || !aTable || aCell.length !== aTable.length + 2) {
      return false;
    }
    anchorRow = aCell[aTable.length];
    anchorCol = aCell[aTable.length + 1];
    if (!ctx.isCollapsedSelection(activeSel)) {
      const fCell = ctx.findEnclosingTableCellPath(activeSel.focus.path);
      const fTable = fCell ? ctx.findEnclosingTablePath(fCell) : null;
      if (
        !fCell ||
        !fTable ||
        !pathEquals(aTable, fTable) ||
        fCell.length !== aTable.length + 2
      ) {
        return false;
      }
      anchorRow = Math.min(anchorRow, fCell[aTable.length]);
      anchorCol = Math.min(anchorCol, fCell[aTable.length + 1]);
    }
    targetTablePath = aTable;
  } else {
    return false;
  }

  const targetTable = ctx.readNode(targetTablePath);
  if (!isElementNode(targetTable) || !ctx.isTableGridNode(targetTable)) {
    return false;
  }
  const anchorRowNode = targetTable.children[anchorRow];
  const targetCell = isElementNode(anchorRowNode)
    ? anchorRowNode.children[anchorCol]
    : null;
  if (
    isElementNode(targetCell) &&
    ctx.isTextOnlyCellNode(targetCell) &&
    (pastedRows.length === 1 || !hasPlugin(ctx.editor, 'table'))
  ) {
    return false;
  }

  const existingRows = targetTable.children;
  const existingCols = existingRows.reduce(
    (max, row) =>
      isElementNode(row) && ctx.isTableRowNode(row)
        ? Math.max(max, row.children.length)
        : max,
    0
  );
  const { cellType: inferredCell, rowType } =
    inferTableRowAndCellTypes(targetTable);
  const lastRow = [...existingRows]
    .reverse()
    .find((r): r is ElementNode => isElementNode(r) && ctx.isTableRowNode(r));
  const sampleCell = lastRow?.children.find(
    (c): c is ElementNode => isElementNode(c) && ctx.isTableCellNode(c)
  );
  const defaultCellType =
    sampleCell?.type === 'th'
      ? 'td'
      : sampleCell?.type === 'tableHeader' ||
          sampleCell?.type === 'tableHeaderCell'
        ? 'tableCell'
        : (sampleCell?.type ?? inferredCell);
  const defPara = ctx.getDefaultParagraphType();
  const makeCell = (type: string, header = false): ElementNode => ({
    children: [{ children: [{ text: '' }], type: defPara }],
    ...(header ? { header: true } : {}),
    type,
  });
  const cloneNode = (node: Descendant): Descendant => {
    const s = ctx.stripReviewMarks(node);
    if (isTextNode(s)) return { ...s };
    const next: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(s)) {
      if (k !== 'id' && k !== 'children') next[k] = v;
    }
    next.children = s.children.map(cloneNode);
    return next as unknown as ElementNode;
  };

  const neededRows = anchorRow + pastedRows.length;
  const finalCols = Math.max(existingCols, anchorCol + pasteCols);
  let applied = false;
  const committed = ctx.editor.tx(
    (tx) => {
      if (finalCols > existingCols) {
        for (let r = 0; r < existingRows.length; r += 1) {
          const row = existingRows[r];
          if (!isElementNode(row) || !ctx.isTableRowNode(row)) continue;
          const missing = finalCols - row.children.length;
          if (missing <= 0) continue;
          const lastCell = row.children.at(-1);
          const rowCellType =
            isElementNode(lastCell) && ctx.isTableCellNode(lastCell)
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
              makeCell(rowCellType, allHeaders)
            ),
            { at: [...targetTablePath, r, row.children.length], root: ctx.root }
          );
        }
        const stored = readStoredTableWidths(targetTable);
        if (stored) {
          const fallback =
            [...stored]
              .reverse()
              .find(
                (w): w is number =>
                  typeof w === 'number' && Number.isFinite(w) && w >= 48
              ) ?? 120;
          nodesSet(
            tx,
            buildTableWidthPatch(targetTable, [
              ...stored,
              ...Array.from(
                { length: Math.max(0, finalCols - stored.length) },
                () => fallback
              ),
            ]),
            { at: targetTablePath, root: ctx.root }
          );
        }
      }
      if (neededRows > existingRows.length) {
        nodesInsert(
          tx,
          Array.from({ length: neededRows - existingRows.length }, () => ({
            children: Array.from({ length: finalCols }, () =>
              makeCell(defaultCellType)
            ),
            type: rowType,
          })),
          { at: [...targetTablePath, existingRows.length], root: ctx.root }
        );
      }
      const pastedPaths: Path[] = [];
      for (let dr = 0; dr < pastedRows.length; dr += 1) {
        for (let dc = 0; dc < pastedRows[dr].children.length; dc += 1) {
          const srcCell = pastedRows[dr].children[dc];
          const cellPath: Path = [
            ...targetTablePath,
            anchorRow + dr,
            anchorCol + dc,
          ];
          const liveCell = getNodeAtDoc(tx.getValue(), cellPath, ctx.root);
          if (!isElementNode(liveCell)) continue;
          const nextChildren: Descendant[] =
            isElementNode(srcCell) && srcCell.children.length > 0
              ? srcCell.children.map(cloneNode)
              : [{ children: [{ text: '' }], type: defPara }];
          if (liveCell.children.length > 0) {
            nodesReplaceChildren(tx, [], {
              at: cellPath,
              count: liveCell.children.length,
              index: 0,
              root: ctx.root,
            });
          }
          nodesInsert(tx, nextChildren, {
            at: [...cellPath, 0],
            root: ctx.root,
          });
          pastedPaths.push(cellPath);
        }
      }
      if (pastedPaths.length) {
        const endRow = anchorRow + pastedRows.length - 1;
        const endCol = anchorCol + pasteCols - 1;
        tx.setSelection({
          anchorCell: [anchorRow, anchorCol],
          anchorPath: [...targetTablePath, anchorRow, anchorCol],
          focusCell: [endRow, endCol],
          focusPath: [...targetTablePath, endRow, endCol],
          kind: 'grid',
          paths: pastedPaths,
          tablePath: targetTablePath,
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
  if (committed !== null) ctx.syncSelectionToDOM();
  return committed !== null || applied;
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
    let set = colsByRow.get(r);
    if (!set) colsByRow.set(r, (set = new Set()));
    set.add(c);
  }
  const slicedRows: ElementNode[] = [];
  for (const r of Array.from(colsByRow.keys()).sort((a, b) => a - b)) {
    const rowNode = tableSel.tableNode.children[r];
    if (!isElementNode(rowNode)) continue;
    const cells = Array.from(colsByRow.get(r) ?? [])
      .sort((a, b) => a - b)
      .map((c) => rowNode.children[c])
      .filter((c): c is Descendant => Boolean(c))
      .map((c) => ctx.stripReviewMarks(c));
    if (cells.length) slicedRows.push({ ...rowNode, children: cells });
  }
  if (!slicedRows.length) return null;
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
    const colgroup =
      Array.isArray(el.columnWidths) && el.columnWidths.length > 0
        ? `<colgroup>${(el.columnWidths as readonly unknown[])
            .map((w) =>
              typeof w === 'number' && Number.isFinite(w) && w > 0
                ? `<col style="width: ${w}px" />`
                : '<col />'
            )
            .join('')}</colgroup>`
        : '';
    return `<table${styleStr ? ` style="${escapeHtmlAttr(styleStr)}"` : ''}>${colgroup}<tbody>${renderChildren(el.children, path)}</tbody></table>`;
  }
  if (type === 'tableRow' || type === 'tr') {
    const styleStr =
      typeof el.height === 'number' && Number.isFinite(el.height)
        ? serializeStyle({ height: `${el.height}px` })
        : '';
    return `<tr${styleStr ? ` style="${escapeHtmlAttr(styleStr)}"` : ''}>${renderChildren(el.children, path)}</tr>`;
  }
  if (type === 'tableCell' || type === 'td' || type === 'th') {
    const tag = type === 'th' || el.header === true ? 'th' : 'td';
    const styles: Record<string, string | number> = {};
    if (el.borders && typeof el.borders === 'object') {
      for (const side of ['top', 'right', 'bottom', 'left'] as const) {
        const b = (el.borders as Record<string, Record<string, unknown>>)[side];
        if (!b || typeof b !== 'object') continue;
        const val = `${typeof b.width === 'number' ? `${b.width}px` : '1px'} ${typeof b.style === 'string' ? b.style : 'solid'} ${typeof b.color === 'string' ? b.color : 'currentColor'}`;
        if (!isUnsafeCssValue(val)) styles[`border-${side}`] = val;
      }
    }
    if (
      typeof el.backgroundColor === 'string' &&
      !isUnsafeCssValue(el.backgroundColor)
    ) {
      styles['background-color'] = el.backgroundColor;
    }
    return `<${tag}${serializeAttrs({
      colspan:
        typeof el.colSpan === 'number' && el.colSpan > 1
          ? String(el.colSpan)
          : undefined,
      rowspan:
        typeof el.rowSpan === 'number' && el.rowSpan > 1
          ? String(el.rowSpan)
          : undefined,
      style: serializeStyle(styles) || undefined,
    })}>${renderChildren(el.children, path)}</${tag}>`;
  }
  return null;
}
