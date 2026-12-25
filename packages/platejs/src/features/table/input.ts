import {
  type Descendant,
  type ElementNode,
  getNodeAtDoc,
  isElementNode,
  isTextNode,
  type Path,
  pathCompare,
  pathEquals,
  type Point,
  type Transaction,
  textDeleteAt,
  blockCount,
  nodesInsert,
  nodesReplaceChildren,
} from '../../core';
import { inputStages } from '../../core/input-stages';
import type { FeatureStage } from '../../dom/input/features';
import type { InputPointerDragContext } from '../../dom/input/pointer-types';
import type {
  TableDeleteContext,
  TableKeydownCtx,
} from '../../dom/input/table-types';
import type { EditorDomElement } from '../../dom/types';
import {
  extractTableCopySlice,
  serializeTableClipboardHtml,
  tryPasteTableRectangle,
  tryToggleTableMultiCellMark,
} from './input-clipboard.internal';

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
    nodesReplaceChildren(tx, [], {
      at: cellPath,
      count: cellNode.children.length,
      index: 0,
      root,
    });
    const afterCell = getNodeAtDoc(tx.getValue(), cellPath, root);
    const insertAt =
      afterCell && isElementNode(afterCell) ? afterCell.children.length : 0;
    nodesInsert(
      tx,
      [{ children: [{ text: '' }], type: defaultParagraphType }],
      { at: [...cellPath, insertAt], root }
    );
    return;
  }
  if (cellNode.children.length > 1) {
    nodesReplaceChildren(tx, [], {
      at: cellPath,
      count: cellNode.children.length - 1,
      index: 1,
      root,
    });
  }
  const firstLeafPath = [...cellPath, 0];
  const firstLeaf = getNodeAtDoc(tx.getValue(), firstLeafPath, root);
  if (firstLeaf && isTextNode(firstLeaf) && firstLeaf.text.length > 0) {
    textDeleteAt(
      tx,
      { offset: 0, path: firstLeafPath },
      firstLeaf.text.length,
      root
    );
  } else if (firstLeaf && isElementNode(firstLeaf)) {
    nodesReplaceChildren(tx, [], { at: cellPath, count: 1, index: 0, root });
    nodesInsert(tx, [{ text: '' }], { at: [...cellPath, 0], root });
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
    getBlockElement,
    ignoreMutations,
    comparePoints,
    isInlineTypeName,
    erase,
  }: TableDeleteContext
): Point | null {
  const { schema } = editor.state;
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
  if (!fromCellPath && !toCellPath) return null;
  if (fromCellPath && toCellPath && pathEquals(fromCellPath, toCellPath)) {
    return null;
  }

  const findPrevSiblingPoint = (path: Path): Point | null => {
    let cur = path;
    while (cur.length > 0) {
      const idx = cur.at(-1) ?? 0;
      if (idx > 0) {
        const prevPath = [...cur.slice(0, -1), idx - 1];
        const prevNode = getCurNode(prevPath);
        if (prevNode) return findLastLeafPoint(prevNode, prevPath);
      }
      cur = cur.slice(0, -1);
    }
    return null;
  };
  const findNextSiblingPoint = (path: Path): Point | null => {
    let cur = path;
    while (cur.length > 0) {
      const parentPath = cur.slice(0, -1);
      const siblings =
        parentPath.length === 0
          ? tx.children(root)
          : (() => {
              const parent = getCurNode(parentPath);
              return parent && isElementNode(parent) ? parent.children : [];
            })();
      const idx = cur.at(-1) ?? 0;
      if (idx + 1 < siblings.length) {
        const nextPath = [...parentPath, idx + 1];
        const nextNode = siblings[idx + 1];
        if (nextNode && isElementNode(nextNode)) {
          return {
            offset: 0,
            path: findFirstLeafPath(nextNode.children, nextPath),
          };
        }
        return { offset: 0, path: nextPath };
      }
      cur = parentPath;
    }
    return null;
  };

  if (!fromCellPath && toCellPath) {
    const toTablePath = findEnclosingGridPath(getCurNode, toCellPath, isGrid);
    const tableNode = toTablePath ? getCurNode(toTablePath) : null;
    if (!toTablePath || !tableNode || !isElementNode(tableNode)) return null;
    const allCells: Path[] = [];
    collectTableCellPaths(tableNode, toTablePath, isCell, allCells);
    const endIdx = allCells.findIndex((p) => pathEquals(p, toCellPath));
    if (endIdx === -1) return null;
    for (let i = endIdx; i >= 0; i -= 1) {
      const cellPath = allCells[i];
      if (!cellPath) continue;
      const cellNode = getCurNode(cellPath);
      if (!cellNode || !isElementNode(cellNode)) continue;
      const cellEnd = findLastLeafPoint(cellNode, cellPath);
      if (i < endIdx || comparePoints(to, cellEnd) >= 0) {
        clearCellContents(
          tx,
          cellPath,
          root,
          isInlineTypeName,
          isInlinePred,
          defaultParagraphType
        );
      } else {
        const cellStart: Point = {
          offset: 0,
          path: findFirstLeafPath(cellNode.children, cellPath),
        };
        if (comparePoints(cellStart, to) < 0) {
          erase(tx, { anchor: cellStart, focus: to, kind: 'text' }, mode);
        }
      }
    }
    const prevEnd = findPrevSiblingPoint(toTablePath);
    if (prevEnd && comparePoints(from, prevEnd) < 0) {
      return erase(tx, { anchor: from, focus: prevEnd, kind: 'text' }, mode);
    }
    return from;
  }

  if (fromCellPath && !toCellPath) {
    const fromTablePath = findEnclosingGridPath(
      getCurNode,
      fromCellPath,
      isGrid
    );
    const tableNode = fromTablePath ? getCurNode(fromTablePath) : null;
    if (!fromTablePath || !tableNode || !isElementNode(tableNode)) return null;
    const allCells: Path[] = [];
    collectTableCellPaths(tableNode, fromTablePath, isCell, allCells);
    const startIdx = allCells.findIndex((p) => pathEquals(p, fromCellPath));
    if (startIdx === -1) return null;
    const nextStart = findNextSiblingPoint(fromTablePath);
    if (nextStart && comparePoints(nextStart, to) < 0) {
      erase(tx, { anchor: nextStart, focus: to, kind: 'text' }, mode);
    }
    let landing: Point = from;
    for (let i = allCells.length - 1; i >= startIdx; i -= 1) {
      const cellPath = allCells[i];
      if (!cellPath) continue;
      const cellNode = getCurNode(cellPath);
      if (!cellNode || !isElementNode(cellNode)) continue;
      const cellStart: Point = {
        offset: 0,
        path: findFirstLeafPath(cellNode.children, cellPath),
      };
      if (i > startIdx || comparePoints(from, cellStart) <= 0) {
        clearCellContents(
          tx,
          cellPath,
          root,
          isInlineTypeName,
          isInlinePred,
          defaultParagraphType
        );
        if (i === startIdx) {
          const clearedCell = getCurNode(cellPath);
          if (clearedCell && isElementNode(clearedCell)) {
            landing = {
              offset: 0,
              path: findFirstLeafPath(clearedCell.children, cellPath),
            };
          }
        }
      } else {
        const cellEnd = findLastLeafPoint(cellNode, cellPath);
        if (comparePoints(from, cellEnd) < 0) {
          landing = erase(
            tx,
            { anchor: from, focus: cellEnd, kind: 'text' },
            mode
          );
        }
      }
    }
    return landing;
  }

  if (!fromCellPath || !toCellPath) return null;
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
  const scheduleTableRepaint = () => {
    if (!getBlockElement) return;
    const tableBlockIdx = fromTablePath[0];
    let done = false;
    const unsub = editor.subscribe(() => {
      if (done) return;
      done = true;
      unsub();
      const b = getBlockElement(tableBlockIdx);
      const t = b?.tagName === 'TABLE' ? b : b?.querySelector('table');
      if (!t) return;
      const run = () => {
        const d = t.style.display;
        t.style.display = d === 'inline-table' ? 'table' : 'inline-table';
        void t.offsetHeight;
        t.style.display = d;
      };
      if (ignoreMutations) ignoreMutations(run);
      else run();
    });
  };
  if (endCovered || mode === 'replace') {
    const endCell = getCurNode(toCellPath);
    if (endCell && isElementNode(endCell) && endCell.children.length > 0) {
      const isTextOnlyEndCell = endCell.children.every(
        (c) =>
          isTextNode(c) ||
          (isElementNode(c) && isInlineTypeName(c.type, isInlinePred))
      );
      scheduleTableRepaint();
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
        tablePath[0] === blockCount(ctx.editor, ctx.root) - 1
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
