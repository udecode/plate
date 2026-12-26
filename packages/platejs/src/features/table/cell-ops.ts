import {
  type Descendant,
  type Editor,
  getNodeAtDoc,
  hasPlugin,
  isElementNode,
  isTextNode,
  LockPolicyPort,
  nodeKey,
  nodesInsert,
  nodesReplaceChildren,
  type Path,
  pathEquals,
  pointsEnd,
  pointsStart,
  rangeIsCollapsed,
  type Selection,
  selectionGet,
  selectionRoot,
  sliceDelete,
  textInsert,
  type Transaction,
} from '../../core';
import { isTableGridLocked } from './presentation.internal';
import { readTableSelectionInfo } from './queries-selection';
import { isCellElement, isTableRowNode } from './table-map';
import type { TableSelection } from './types';
import { hasDefaultCellContent } from './update-cells';

function isPathWritable(
  editor: Editor,
  doc: ReturnType<Transaction['getValue']>,
  path: Path,
  root: string | undefined,
  forbidLeafCellOrRow = false
): boolean {
  if (
    editor
      .getPort(LockPolicyPort)
      ?.isPathLocked(path, root, { includeDescendants: true })
  ) {
    return false;
  }
  for (let depth = 1; depth <= path.length; depth += 1) {
    const node = getNodeAtDoc(doc, path.slice(0, depth), root);
    if (
      !isElementNode(node) ||
      editor.state.schema.element(node.type)?.behavior.readOnly ||
      (forbidLeafCellOrRow &&
        depth === path.length &&
        (isCellElement(node) || isTableRowNode(node)))
    ) {
      return false;
    }
  }
  return true;
}

export function clearTableCellsInTx(
  tx: Transaction,
  editor: Editor,
  view: TableSelection | null,
  text?: string
): boolean {
  if (!view || isTableGridLocked(view.table[0])) return false;
  const { root, cells } = view;
  const doc = tx.getValue();
  for (const [, path] of cells) {
    if (!isPathWritable(editor, doc, path, root)) return false;
  }
  let cleared = false;
  for (const [, path] of cells) {
    const cell = getNodeAtDoc(doc, path, root);
    if (!isCellElement(cell) || hasDefaultCellContent(cell)) continue;
    nodesReplaceChildren(tx, [], {
      at: path,
      count: cell.children.length,
      index: 0,
      root,
    });
    const after = getNodeAtDoc(tx.getValue(), path, root);
    nodesInsert(tx, [{ children: [{ text: '' }], type: 'paragraph' }], {
      at: [...path, isElementNode(after) ? after.children.length : 0],
      root,
    });
    cleared = true;
  }
  if (text) {
    const focus =
      cells.find(([cell]) => nodeKey(editor, cell, root) === view.focus) ??
      cells.at(-1);
    const at = focus ? pointsStart(tx, focus[1], root) : null;
    if (!focus || !at) return false;
    const prev = tx.selection();
    const preserve =
      prev && (selectionRoot(prev) ?? 'main') !== (root ?? 'main');
    textInsert(tx, text, { at, root });
    if (preserve) tx.setSelection(prev);
    else {
      const end = pointsEnd(tx, focus[1], root);
      if (end) {
        tx.setSelection({
          anchor: end,
          focus: end,
          kind: 'text',
          ...(root ? { root } : {}),
        });
      }
    }
    return true;
  }
  return cleared;
}

export function insertCellText(
  editor: Editor,
  tx: Transaction,
  rawInput: unknown
) {
  const input =
    typeof rawInput === 'string'
      ? { text: rawInput }
      : ((rawInput ?? {}) as {
          at?: Selection;
          options?: { at?: Selection; root?: string };
          root?: string;
          text?: string;
        });
  if (!input.text) return undefined;
  const at = input.at ?? input.options?.at;
  const rootOpt = input.root ?? input.options?.root;
  if (at && (typeof at !== 'object' || !('anchor' in at || 'kind' in at))) {
    return undefined;
  }
  const sel =
    at && 'anchor' in at
      ? { ...at, kind: 'text' as const, root: selectionRoot(at) ?? rootOpt }
      : (at ?? tx.selection());
  if (
    !sel ||
    (sel.kind === 'text' && pathEquals(sel.anchor.path, sel.focus.path))
  ) {
    return undefined;
  }
  const view = deleteCellSelection(editor, sel);
  return view ? clearTableCellsInTx(tx, editor, view, input.text) : undefined;
}

const isDeletedAuthoredNode = (node: unknown): boolean =>
  Boolean(
    node &&
    typeof node === 'object' &&
    Array.isArray((node as { readonly authored?: unknown }).authored) &&
    (
      node as { readonly authored: ReadonlyArray<Record<string, unknown>> }
    ).authored.some((mark) => mark?.kind === 'delete')
  );

const isEmptyOrDeletedChild = (child: Descendant): boolean =>
  isDeletedAuthoredNode(child) || (isTextNode(child) && child.text === '');

export function deleteBesideTable(
  editor: Editor,
  tx: Transaction,
  forward: boolean
) {
  const sel = tx.selection();
  if (!sel) return undefined;
  const root = selectionRoot(sel) ?? undefined;
  const doc = tx.getValue();
  const isTable = (path: Path) =>
    getNodeAtDoc(doc, path, root)?.type === 'table';
  if (sel.kind === 'node') {
    const related = sel.paths.some(
      (p) =>
        isTable(p.slice(0, 1)) ||
        (p.length === 1 && isTable([p[0] + (forward ? 1 : -1)]))
    );
    if (!related) return undefined;
    for (const p of sel.paths) {
      if (!isPathWritable(editor, doc, p, root, true)) return false;
    }
    sliceDelete(tx);
    return true;
  }
  if (
    sel.kind !== 'text' ||
    !rangeIsCollapsed(sel) ||
    sel.anchor.path.length < 2
  ) {
    return undefined;
  }
  const { path, offset } = sel.anchor;
  const index = path[0];
  const step = forward ? 1 : -1;
  let tableIdx = index + step;
  while (tableIdx >= 0) {
    const sibling = getNodeAtDoc(doc, [tableIdx], root);
    if (!sibling) break;
    if (isTable([tableIdx])) {
      if (isDeletedAuthoredNode(sibling)) return undefined;
      break;
    }
    if (!isDeletedAuthoredNode(sibling)) return undefined;
    tableIdx += step;
  }
  if (tableIdx < 0 || !isTable([tableIdx])) return undefined;
  const paragraph = getNodeAtDoc(doc, [index], root);
  if (
    !isElementNode(paragraph) ||
    paragraph.type !== 'paragraph' ||
    isDeletedAuthoredNode(paragraph)
  ) {
    return undefined;
  }
  const empty =
    paragraph.children.length > 0 &&
    paragraph.children.every(isEmptyOrDeletedChild);
  if (
    (forward && !empty) ||
    (!empty &&
      (path.length !== 2 ||
        offset !== 0 ||
        !paragraph.children.slice(0, path[1]).every(isEmptyOrDeletedChild)))
  ) {
    return undefined;
  }
  if (
    editor
      .getPort(LockPolicyPort)
      ?.isPathLocked([index], root, { includeDescendants: true })
  ) {
    return false;
  }
  const trailing =
    !root &&
    index === doc.children.length - 1 &&
    hasPlugin(editor, 'trailingBlock');
  if (empty && !trailing) {
    nodesReplaceChildren(tx, [], { at: [], count: 1, index, root });
  }
  const nextTableIdx =
    forward && getNodeAtDoc(tx.getValue(), [index], root)?.type === 'table'
      ? index
      : tableIdx;
  const point = forward
    ? pointsStart(tx, [nextTableIdx], root)
    : pointsEnd(tx, [tableIdx], root);
  if (point) {
    tx.setSelection({
      anchor: point,
      focus: point,
      kind: 'text',
      ...(root ? { root } : {}),
    });
  }
  return true;
}

export function deleteCellSelection(editor: Editor, at?: Selection) {
  const sel = at ?? selectionGet(editor);
  if (
    !sel ||
    (sel.kind !== 'grid' && sel.kind !== 'node' && sel.kind !== 'text')
  ) {
    return null;
  }
  const view = readTableSelectionInfo(editor, sel);
  if (!view || (sel.kind === 'text' && view.cells.length < 2)) return null;
  const depth = view.table[1].length;
  return sel.kind === 'node' &&
    sel.paths.some((p) => p.length <= depth || p.length > depth + 2)
    ? null
    : view;
}
