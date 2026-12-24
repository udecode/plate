import {
  type Descendant,
  type Editor,
  getNodeAtDoc,
  hasPlugin,
  isElementNode,
  isTextNode,
  LockPolicyPort,
  type Path,
  type Selection,
  type Transaction,
  rangeIsCollapsed,
  selectionRoot,
  nodeKey,
  pointsEnd,
  pointsStart,
  selectionGet,
  sliceDelete,
  textInsert,
  nodesInsert,
  nodesReplaceChildren,
} from '../../core';
import { hasDefaultCellContent } from './grid-ops.internal';
import { isTableGridLocked } from './presentation.internal';
import { readTableSelectionInfo } from './queries-selection';
import { isCellElement, isTableRowNode } from './table-map';
import type { TableSelection } from './types';

export function clearTableCellsInTx(
  tx: Transaction,
  editor: Editor,
  view: TableSelection | null,
  text?: string
): boolean {
  if (!view || isTableGridLocked(view.table[0])) return false;
  const { root, cells } = view;
  const locks = editor.getPort(LockPolicyPort);
  const doc = tx.getValue();
  for (const [, path] of cells) {
    if (locks?.isPathLocked(path, root, { includeDescendants: true })) {
      return false;
    }
    for (let depth = 1; depth <= path.length; depth++) {
      const node = getNodeAtDoc(doc, path.slice(0, depth), root);
      if (
        !isElementNode(node) ||
        editor.state.schema.element(node.type)?.behavior.readOnly
      ) {
        return false;
      }
    }
  }
  let cleared = false;
  for (const [, path] of cells) {
    const cell = getNodeAtDoc(doc, path, root);
    if (!isCellElement(cell)) continue;
    if (hasDefaultCellContent(cell)) continue;
    nodesReplaceChildren(tx, [], {
      at: path,
      count: cell.children.length,
      index: 0,
      root,
    });
    const afterCell = getNodeAtDoc(tx.getValue(), path, root);
    const insertAt =
      afterCell && isElementNode(afterCell) ? afterCell.children.length : 0;
    nodesInsert(tx, [{ children: [{ text: '' }], type: 'paragraph' }], {
      at: [...path, insertAt],
      root,
    });
    cleared = true;
  }
  if (text) {
    const focus =
      cells.find(([cell]) => nodeKey(editor, cell, root) === view.focus) ??
      cells.at(-1);
    if (!focus) return false;
    const at = pointsStart(tx, focus[1], root);
    if (!at) return false;
    const previous = tx.selection();
    const preserve =
      previous && (selectionRoot(previous) ?? 'main') !== (root ?? 'main');
    textInsert(tx, text, { at, root });
    if (preserve) tx.setSelection(previous);
    else {
      const end = pointsEnd(tx, focus[1], root);
      if (end) {
        tx.setSelection({
          kind: 'text',
          anchor: end,
          focus: end,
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
  const {
    at: directAt,
    options,
    root: directRoot,
    text,
  } = typeof rawInput === 'string'
    ? { at: undefined, options: undefined, root: undefined, text: rawInput }
    : ((rawInput ?? {}) as {
        at?: Selection;
        options?: { at?: Selection; root?: string };
        root?: string;
        text?: string;
      });
  if (!text) return undefined;
  const at = directAt ?? options?.at;
  const rootOpt = directRoot ?? options?.root;
  if (at && (typeof at !== 'object' || !('anchor' in at || 'kind' in at))) {
    return undefined;
  }
  const selection =
    at && 'anchor' in at
      ? {
          ...at,
          kind: 'text' as const,
          root: selectionRoot(at) ?? rootOpt,
        }
      : (at ?? tx.selection());
  if (
    !selection ||
    (selection.kind === 'text' &&
      selection.anchor.path.length === selection.focus.path.length &&
      selection.anchor.path.every(
        (part, index) => part === selection.focus.path[index]
      ))
  ) {
    return undefined;
  }
  const view = deleteCellSelection(editor, selection);
  if (!view) return undefined;
  return clearTableCellsInTx(tx, editor, view, text);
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
  const selection = tx.selection();
  if (!selection) return undefined;
  const root = selectionRoot(selection) ?? undefined;
  const doc = tx.getValue();
  const locks = editor.getPort(LockPolicyPort);
  const isTable = (path: Path) =>
    getNodeAtDoc(doc, path, root)?.type === 'table';
  if (selection.kind === 'node') {
    const related = selection.paths.some(
      (path) =>
        isTable(path.slice(0, 1)) ||
        (path.length === 1 && isTable([path[0] + (forward ? 1 : -1)]))
    );
    if (!related) return undefined;
    for (const path of selection.paths) {
      if (locks?.isPathLocked(path, root, { includeDescendants: true })) {
        return false;
      }
      for (let depth = 1; depth <= path.length; depth++) {
        const node = getNodeAtDoc(doc, path.slice(0, depth), root);
        if (
          !isElementNode(node) ||
          editor.state.schema.element(node.type)?.behavior.readOnly ||
          (isCellElement(node) && depth === path.length) ||
          (isTableRowNode(node) && depth === path.length)
        ) {
          return false;
        }
      }
    }
    sliceDelete(tx);
    return true;
  }
  if (selection.kind !== 'text' || !rangeIsCollapsed(selection)) {
    return undefined;
  }
  const { path, offset } = selection.anchor;
  if (path.length < 2) return undefined;
  const index = path[0];
  const step = forward ? 1 : -1;
  let tableIndex = index + step;
  while (tableIndex >= 0) {
    const sibling = getNodeAtDoc(doc, [tableIndex], root);
    if (!sibling) break;
    if (isTable([tableIndex])) {
      if (isDeletedAuthoredNode(sibling)) return undefined;
      break;
    }
    if (!isDeletedAuthoredNode(sibling)) return undefined;
    tableIndex += step;
  }
  if (tableIndex < 0 || !isTable([tableIndex])) return undefined;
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
  if (forward && !empty) return undefined;
  if (
    !empty &&
    (path.length !== 2 ||
      offset !== 0 ||
      !paragraph.children.slice(0, path[1]).every(isEmptyOrDeletedChild))
  ) {
    return undefined;
  }
  if (locks?.isPathLocked([index], root, { includeDescendants: true })) {
    return false;
  }
  const trailing =
    !root &&
    index === doc.children.length - 1 &&
    hasPlugin(editor, 'trailingBlock');
  if (empty && !trailing) {
    nodesReplaceChildren(tx, [], { at: [], count: 1, index, root });
  }
  const nextTableIndex =
    forward && getNodeAtDoc(tx.getValue(), [index], root)?.type === 'table'
      ? index
      : tableIndex;
  const point = forward
    ? pointsStart(tx, [nextTableIndex], root)
    : pointsEnd(tx, [tableIndex], root);
  if (point) {
    tx.setSelection({
      kind: 'text',
      anchor: point,
      focus: point,
      ...(root ? { root } : {}),
    });
  }
  return true;
}

export function deleteCellSelection(editor: Editor, at?: Selection) {
  const selection = at ?? selectionGet(editor);
  if (
    !selection ||
    (selection.kind !== 'grid' &&
      selection.kind !== 'node' &&
      selection.kind !== 'text')
  ) {
    return null;
  }
  const view = readTableSelectionInfo(editor, selection);
  if (!view || (selection.kind === 'text' && view.cells.length < 2)) {
    return null;
  }
  const depth = view.table[1].length;
  if (
    selection.kind === 'node' &&
    selection.paths.some(
      (path) => path.length <= depth || path.length > depth + 2
    )
  ) {
    return null;
  }
  return view;
}
