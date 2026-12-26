import {
  blockCount,
  type Descendant,
  type ElementNode,
  getNodeAtDoc,
  isElementNode,
  isTextNode,
  nodesInsert,
  nodesReplaceChildren,
  type Path,
  pathCompare,
  pathEquals,
  type Point,
  textDeleteAt,
  type Transaction,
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
import { isCellElement } from './table-map';

function findEnclosingPath(
  read: (path: Path) => Descendant | null,
  path: Path,
  match: (el: ElementNode) => boolean
): Path | null {
  for (let len = path.length - 1; len >= 1; len -= 1) {
    const prefix = path.slice(0, len);
    const node = read(prefix);
    if (isElementNode(node) && match(node)) return prefix;
  }
  return null;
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
  if (!isElementNode(cellNode) || !cellNode.children.length) return;
  if (
    cellNode.children.some(
      (c) => isElementNode(c) && !isInlineTypeName(c.type, isInline)
    )
  ) {
    nodesReplaceChildren(tx, [], {
      at: cellPath,
      count: cellNode.children.length,
      index: 0,
      root,
    });
    const after = getNodeAtDoc(tx.getValue(), cellPath, root);
    nodesInsert(
      tx,
      [{ children: [{ text: '' }], type: defaultParagraphType }],
      {
        at: [...cellPath, isElementNode(after) ? after.children.length : 0],
        root,
      }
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
  if (isTextNode(firstLeaf) && firstLeaf.text.length > 0) {
    textDeleteAt(
      tx,
      { offset: 0, path: firstLeafPath },
      firstLeaf.text.length,
      root
    );
  } else if (isElementNode(firstLeaf)) {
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
    comparePoints,
    editor,
    erase,
    findFirstLeafPath,
    findLastLeafPoint,
    getBlockElement,
    isInlineTypeName,
    root,
  }: TableDeleteContext
): Point | null {
  const { schema } = editor.state;
  const isInlinePred = (type: string) => schema.isInline(type);
  const isCell = (el: ElementNode) =>
    schema.element(el.type)?.structure?.role === 'cell' || isCellElement(el);
  const isGrid = (el: ElementNode) =>
    schema.element(el.type)?.structure?.role === 'grid' || el.type === 'table';
  const defPara =
    schema.element('p') && !schema.element('paragraph') ? 'p' : 'paragraph';
  const read = (p: Path) => getNodeAtDoc(tx.getValue(), p, root);

  const fromCell = findEnclosingPath(read, from.path, isCell);
  const toCell = findEnclosingPath(read, to.path, isCell);
  if (
    (!fromCell && !toCell) ||
    (fromCell && toCell && pathEquals(fromCell, toCell))
  ) {
    return null;
  }
  const fromTable = fromCell ? findEnclosingPath(read, fromCell, isGrid) : null;
  const toTable = toCell ? findEnclosingPath(read, toCell, isGrid) : null;
  const tablePath = fromTable ?? toTable;
  if (!tablePath || (fromTable && toTable && !pathEquals(fromTable, toTable))) {
    return null;
  }
  const tableNode = read(tablePath);
  if (!isElementNode(tableNode)) return null;

  const allCells: Path[] = [];
  const collectCells = (node: Descendant, prefix: Path) => {
    if (!isElementNode(node)) return;
    if (isCell(node)) allCells.push(prefix);
    else node.children.forEach((c, i) => collectCells(c, [...prefix, i]));
  };
  collectCells(tableNode, tablePath);

  const startIdx = fromCell
    ? allCells.findIndex((p) => pathEquals(p, fromCell))
    : 0;
  const endIdx = toCell
    ? allCells.findIndex((p) => pathEquals(p, toCell))
    : allCells.length - 1;
  if (startIdx < 0 || endIdx < startIdx) return null;

  const clearCell = (p: Path) =>
    clearCellContents(tx, p, root, isInlineTypeName, isInlinePred, defPara);
  const cellStartPt = (node: ElementNode, p: Path): Point => ({
    offset: 0,
    path: findFirstLeafPath(node.children, p),
  });
  const siblingPoint = (path: Path, dir: -1 | 1): Point | null => {
    for (let cur = path; cur.length > 0; cur = cur.slice(0, -1)) {
      const parentPath = cur.slice(0, -1);
      const idx = cur.at(-1) ?? 0;
      if (dir === -1) {
        if (idx > 0) {
          const prevPath = [...parentPath, idx - 1];
          const prev = read(prevPath);
          if (prev) return findLastLeafPoint(prev, prevPath);
        }
      } else {
        const parent = parentPath.length ? read(parentPath) : null;
        const siblings = parentPath.length
          ? isElementNode(parent)
            ? parent.children
            : []
          : tx.children(root);
        if (idx + 1 < siblings.length) {
          const nextPath = [...parentPath, idx + 1];
          const next = siblings[idx + 1];
          return isElementNode(next)
            ? cellStartPt(next, nextPath)
            : { offset: 0, path: nextPath };
        }
      }
    }
    return null;
  };

  if (fromCell && !toCell) {
    const nextStart = siblingPoint(tablePath, 1);
    if (nextStart && comparePoints(nextStart, to) < 0) {
      erase(tx, { anchor: nextStart, focus: to, kind: 'text' }, mode);
    }
  }

  let landing = from;
  let endCovered = false;
  for (let i = endIdx; i >= startIdx; i -= 1) {
    const cellPath = allCells[i];
    const node = read(cellPath);
    if (!isElementNode(node)) continue;
    const isStart = Boolean(fromCell) && i === startIdx;
    const isEnd = Boolean(toCell) && i === endIdx;
    const full =
      (fromCell && toCell && mode === 'replace') ||
      (!isStart && !isEnd) ||
      (isStart && comparePoints(from, cellStartPt(node, cellPath)) <= 0) ||
      (isEnd && comparePoints(to, findLastLeafPoint(node, cellPath)) >= 0);
    if (isEnd && full) endCovered = true;
    if (full) {
      clearCell(cellPath);
      if (isStart && !toCell) {
        const cleared = read(cellPath);
        if (isElementNode(cleared)) landing = cellStartPt(cleared, cellPath);
      }
    } else if (isEnd) {
      const start = cellStartPt(node, cellPath);
      if (comparePoints(start, to) < 0) {
        erase(tx, { anchor: start, focus: to, kind: 'text' }, mode);
      }
    } else if (isStart) {
      const end = findLastLeafPoint(node, cellPath);
      if (comparePoints(from, end) < 0) {
        landing = erase(tx, { anchor: from, focus: end, kind: 'text' }, mode);
      }
    }
  }

  if (!fromCell) {
    const prevEnd = siblingPoint(tablePath, -1);
    return prevEnd && comparePoints(from, prevEnd) < 0
      ? erase(tx, { anchor: from, focus: prevEnd, kind: 'text' }, mode)
      : from;
  }
  if (!toCell) return landing;

  if (endCovered || mode === 'replace') {
    const endCell = read(toCell);
    if (isElementNode(endCell) && endCell.children.length > 0) {
      const isTextOnly = endCell.children.every(
        (c) =>
          isTextNode(c) ||
          (isElementNode(c) && isInlineTypeName(c.type, isInlinePred))
      );
      if (getBlockElement) {
        let done = false;
        const unsub = editor.subscribe(() => {
          if (done) return;
          done = true;
          unsub();
          const b = getBlockElement(tablePath[0]);
          const t = b?.tagName === 'TABLE' ? b : b?.querySelector('table');
          if (!t) return;
          const d = t.style.display;
          t.style.display = d === 'inline-table' ? 'table' : 'inline-table';
          void t.offsetHeight;
          t.style.display = d;
        });
      }
      if (mode === 'delete' && isTextOnly) return from;
      const lastIdx = endCell.children.length - 1;
      const lastChild = endCell.children[lastIdx];
      return isElementNode(lastChild)
        ? cellStartPt(lastChild, [...toCell, lastIdx])
        : { offset: 0, path: [...toCell, lastIdx] };
    }
  }
  return from;
}

const SIDE_IGNORE_SELECTOR =
  'table, button, input, textarea, select, [role="button"], [role="menuitem"], [data-toolbar], [data-table-overlay], [data-table-resize-handle], [data-table-column-handle], [data-table-row-handle-slot], [data-table-extend-bar]';

function handleTableSidePaddingPointerDown(
  ctx: InputPointerDragContext,
  event: Event,
  mouseEv: MouseEvent
): boolean {
  const { compLease, editable, foreignSurfaces, inEditable, isSetRoot } = ctx;
  const view = editable.ownerDocument.defaultView;
  if (
    !view ||
    mouseEv.detail !== 1 ||
    mouseEv.shiftKey ||
    mouseEv.ctrlKey ||
    mouseEv.metaKey ||
    mouseEv.altKey ||
    ctx.isReadOnly() ||
    isSetRoot() ||
    compLease.active ||
    !(event.target instanceof view.HTMLElement) ||
    (event.target !== editable &&
      (!inEditable(event.target) ||
        foreignSurfaces.contains(event.target) ||
        ctx.isInsideNestedEditorRoot(editable, event.target) ||
        Boolean(event.target.closest(SIDE_IGNORE_SELECTOR))))
  ) {
    return false;
  }

  let sideBlock: EditorDomElement | null = null;
  const hintIdx = ctx.getSelectionHintIdx();
  const tryBlock = (el: Element) => {
    const cand = ctx.findEnclosingBlockEl(editable, el, hintIdx);
    if (!cand || typeof cand.__edBlockIdx !== 'number') return null;
    const node = ctx.getBlock(cand.__edBlockIdx);
    return node && ctx.isTableGridNode(node) ? cand : null;
  };
  if (event.target === editable) {
    for (const kid of Array.from(editable.children)) {
      if (ctx.isForeign(kid)) continue;
      const targetKid =
        ctx.getAttr(kid, 'data-virtual-slot') === 'true' &&
        typeof (kid as EditorDomElement).__edBlockIdx !== 'number'
          ? kid.firstElementChild
          : kid;
      const cand = targetKid ? tryBlock(targetKid) : null;
      if (!cand) continue;
      const r = cand.getBoundingClientRect();
      if (
        (r.width > 0 || r.height > 0) &&
        mouseEv.clientY >= r.top - 4 &&
        mouseEv.clientY <= r.bottom + 4
      ) {
        sideBlock = cand;
        break;
      }
    }
  } else {
    sideBlock = tryBlock(event.target);
  }
  if (!sideBlock || typeof sideBlock.__edBlockIdx !== 'number') return false;

  const tableIdx = sideBlock.__edBlockIdx;
  const tableNode = ctx.getBlock(tableIdx);
  const tableEl =
    sideBlock.tagName === 'TABLE'
      ? sideBlock
      : sideBlock.querySelector('table');
  if (!isElementNode(tableNode) || !tableEl) return false;
  const tr = tableEl.getBoundingClientRect();
  const isLeft = mouseEv.clientX < tr.left;
  if (
    !(tr.width > 0 && tr.height > 0) ||
    (!isLeft && mouseEv.clientX <= tr.right) ||
    mouseEv.clientY < tr.top - 4 ||
    mouseEv.clientY > tr.bottom + 4
  ) {
    return false;
  }
  const trEls = Array.from(tableEl.querySelectorAll('tr')).filter(
    (el) => el.closest('table') === tableEl
  );
  let bestRowIdx = -1;
  let bestDist = Infinity;
  for (let r = 0; r < trEls.length; r += 1) {
    const rect = trEls[r].getBoundingClientRect();
    if (!rect.height && !rect.width) continue;
    if (mouseEv.clientY >= rect.top && mouseEv.clientY <= rect.bottom) {
      bestRowIdx = r;
      break;
    }
    const dist =
      mouseEv.clientY < rect.top
        ? rect.top - mouseEv.clientY
        : mouseEv.clientY - rect.bottom;
    if (dist < bestDist) {
      bestDist = dist;
      bestRowIdx = r;
    }
  }
  const rowNode = tableNode.children[bestRowIdx];
  if (!isElementNode(rowNode) || !rowNode.children.length) return false;
  const cellIdx = isLeft ? 0 : rowNode.children.length - 1;
  const cellNode = rowNode.children[cellIdx];
  if (!cellNode) return false;
  const cellPath: Path = [tableIdx, bestRowIdx, cellIdx];
  const targetPt: Point = isLeft
    ? isElementNode(cellNode)
      ? { offset: 0, path: ctx.findFirstLeafPath(cellNode.children, cellPath) }
      : { offset: 0, path: cellPath }
    : ctx.findLastLeafPoint(cellNode, cellPath);
  ctx.ps.pointerDownInEditable = true;
  ctx.ps.pendingKeyNavClamp = null;
  ctx.ps.focusNonTextGuardUntil = 0;
  // native-override: place caret in the edge table cell when clicking side padding
  mouseEv.preventDefault();
  ctx.editor.tx((tx) => ctx.commitCollapsedSelection(tx, targetPt), {
    origin: 'dom:padding-click',
    save: false,
  });
  editable.focus({ preventScroll: true });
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
      isCellElement(node) ||
      (isElementNode(node) && node.type === 'tableHeaderCell'));
  const cellAt =
    ctx.findEnclosingTableCellPath ??
    ((path: Path) => findEnclosingPath(ctx.readNode, path, isCell));

  if (event.key === 'Enter') {
    const focus = ctx.getActiveSelection()?.focus;
    const path = focus && cellAt(focus.path);
    if (path && path.length + 1 === focus.path.length) {
      // native-override: prevent Enter from splitting a text-only table cell
      event.preventDefault();
      return true;
    }
    return false;
  }
  const sel = ctx.getActiveSelection();
  if (event.key === 'ArrowDown') {
    if (!sel || !ctx.isCollapsedSelection(sel)) return false;
    const tablePath = ctx.findEnclosingTablePath
      ? ctx.findEnclosingTablePath(sel.anchor.path)
      : findEnclosingPath(
          ctx.readNode,
          sel.anchor.path,
          (n) => n.type === 'table'
        );
    const tableNode =
      tablePath?.length === 1 &&
      tablePath[0] === blockCount(ctx.editor, ctx.root) - 1
        ? ctx.readNode(tablePath)
        : null;
    const cellPath = isElementNode(tableNode) ? cellAt(sel.anchor.path) : null;
    const leaf =
      isElementNode(tableNode) &&
      cellPath &&
      cellPath[1] === tableNode.children.length - 1
        ? ctx.readNode(sel.anchor.path)
        : undefined;
    if (
      leaf !== undefined &&
      (!isTextNode(leaf) || !leaf.text.includes('\n'))
    ) {
      // native-override: keep ArrowDown inside the final table row at document end
      event.preventDefault();
      return true;
    }
    return false;
  }
  if (
    event.key === 'ArrowLeft' &&
    !ctx.isReadOnly() &&
    sel &&
    sel.anchor.offset === 0 &&
    sel.focus.offset === 0 &&
    pathCompare(sel.anchor.path, sel.focus.path) === 0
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
      let prevCellPath: Path | null =
        cellIdx > 0 ? [...rowPath, cellIdx - 1] : null;
      if (!prevCellPath && (rowPath.at(-1) ?? 0) > 0) {
        const prevRowPath = [
          ...rowPath.slice(0, -1),
          (rowPath.at(-1) ?? 1) - 1,
        ];
        const prevRow = ctx.readNode(prevRowPath);
        if (isElementNode(prevRow) && prevRow.children.length > 0) {
          prevCellPath = [...prevRowPath, prevRow.children.length - 1];
        }
      }
      const prevCell = prevCellPath ? ctx.readNode(prevCellPath) : null;
      if (
        prevCellPath &&
        isElementNode(prevCell) &&
        isCell(prevCell) &&
        prevCell.children.length === 1 &&
        isTextNode(prevCell.children[0]) &&
        prevCell.children[0].text.length === 0
      ) {
        // native-override: move caret cleanly into an adjacent empty text-only cell
        event.preventDefault();
        ctx.editor.tx(
          (tx) =>
            ctx.commitCollapsedSelection(tx, {
              offset: 0,
              path: [...prevCellPath, 0],
            }),
          { origin: 'input:arrowLeftEmptyCell', save: false }
        );
        ctx.syncSelectionToDOM();
        return true;
      }
    }
  }
  return false;
}

/** Adds table keyboard, pointer and clipboard handling to a custom grid plugin. */
export function tableInputSlots() {
  return inputStages<FeatureStage>(
    { intent: deleteSelectedTableRange, table: 'deleteSelectedTableRange' },
    { intent: extractTableCopySlice, table: 'extractTableCopySlice' },
    { intent: handleTableKeyDown, table: 'handleTableKeyDown' },
    {
      intent: handleTableSidePaddingPointerDown,
      table: 'handleTableSidePaddingPointerDown',
    },
    {
      intent: serializeTableClipboardHtml,
      table: 'serializeTableClipboardHtml',
    },
    { intent: tryPasteTableRectangle, table: 'tryPasteTableRectangle' },
    {
      intent: tryToggleTableMultiCellMark,
      table: 'tryToggleTableMultiCellMark',
    }
  );
}
