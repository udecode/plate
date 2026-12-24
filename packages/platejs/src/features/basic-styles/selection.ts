import {
  type TextNode,
  type Transaction,
  type Path,
  getNodeAtDoc,
  isElementNode,
  isTextNode,
  type Descendant,
  type DocumentValue,
  type Point,
  pathEquals,
  type Editor,
  type Selection as CoreSelection,
  type ElementNode,
  LockPolicyPort,
  selectionRoot,
  marksAdd,
  marksGet,
  nodeGet,
  nodesBlocks,
  nodesById,
  selectionGet,
  toggleMark,
  valueGet,
  nodesSet,
} from '../../core';
import {
  isTransactionTarget,
  resolveEditorFromTarget,
} from '../basic/block-utils';

function hasSameLeafMarksForMerge(a: TextNode, b: TextNode): boolean {
  const aKeys = Object.keys(a).filter(
    (k) => k !== 'text' && a[k] !== undefined
  );
  const bKeys = Object.keys(b).filter(
    (k) => k !== 'text' && b[k] !== undefined
  );
  if (aKeys.length !== bKeys.length) return false;
  for (const k of aKeys) {
    if (!Object.is(a[k], b[k])) return false;
  }
  return true;
}

export function mergeAdjacentEqualMarkLeaves(
  tx: Transaction,
  parentPath: Path,
  root?: string
): void {
  if (parentPath.length === 0) return;
  const initial = getNodeAtDoc(tx.getValue(), parentPath, root);
  if (!initial || !isElementNode(initial) || initial.children.length <= 1) {
    return;
  }
  for (let i = initial.children.length - 1; i >= 1; i -= 1) {
    const live = getNodeAtDoc(tx.getValue(), parentPath, root);
    if (!live || !isElementNode(live) || i >= live.children.length) continue;
    const left = live.children[i - 1];
    const right = live.children[i];
    if (
      isTextNode(left) &&
      isTextNode(right) &&
      hasSameLeafMarksForMerge(left, right)
    ) {
      tx.joinNodes([...parentPath, i], root);
    }
  }
}

export function collectBlockTextLeaves(
  node: Descendant,
  prefix: Path,
  out: Array<readonly [TextNode, Path]> = []
): Array<readonly [TextNode, Path]> {
  if (isTextNode(node)) {
    out.push([node, prefix]);
    return out;
  }
  if (isElementNode(node)) {
    for (let i = 0; i < node.children.length; i += 1) {
      collectBlockTextLeaves(node.children[i], [...prefix, i], out);
    }
  }
  return out;
}

export function calcFlatOffsetInParent(
  doc: DocumentValue,
  parentPath: Path,
  point: Point,
  root?: string
): number {
  const parent = getNodeAtDoc(doc, parentPath, root);
  if (!parent || !isElementNode(parent)) return point.offset;
  let acc = 0;
  for (const [leaf, p] of collectBlockTextLeaves(parent, parentPath)) {
    if (pathEquals(p, point.path)) {
      return acc + Math.max(0, Math.min(point.offset, leaf.text.length));
    }
    acc += leaf.text.length;
  }
  return acc;
}

export function resolveFlatOffsetInParent(
  doc: DocumentValue,
  parentPath: Path,
  flatOffset: number,
  edge: 'end' | 'start',
  root?: string
): Point | null {
  const parent = getNodeAtDoc(doc, parentPath, root);
  if (!parent || !isElementNode(parent)) return null;
  const leaves = collectBlockTextLeaves(parent, parentPath);
  if (leaves.length === 0) return null;
  let acc = 0;
  for (const [leaf, p] of leaves) {
    const nextAcc = acc + leaf.text.length;
    if (
      edge === 'start'
        ? flatOffset >= acc && flatOffset < nextAcc
        : flatOffset >= acc && flatOffset <= nextAcc
    ) {
      return { offset: flatOffset - acc, path: p };
    }
    acc = nextAcc;
  }
  const last = leaves.at(-1);
  return last ? { offset: last[0].text.length, path: last[1] } : null;
}

function collectWritableNodeSelectionLeaves(
  editor: Editor,
  sel: Extract<CoreSelection, { kind: 'node' }>
): Array<readonly [TextNode, Path]> {
  if (sel.paths.length === 0) return [];
  const doc = valueGet(editor);
  const root = sel.root ?? undefined;
  const seen = new Set<string>();
  const leafEntries: Array<readonly [TextNode, Path]> = [];
  for (const selectedPath of sel.paths) {
    const node = getNodeAtDoc(doc, selectedPath, root);
    if (!node) continue;
    for (const [leaf, leafPath] of collectBlockTextLeaves(node, selectedPath)) {
      const leafKey = leafPath.join(',');
      if (seen.has(leafKey)) continue;
      if (!writableFormatTarget(editor, doc, leafPath, root)) continue;
      seen.add(leafKey);
      leafEntries.push([leaf, leafPath]);
    }
  }
  return leafEntries;
}

function pickRepresentativeLeaves(
  leaves: ReadonlyArray<readonly [TextNode, Path]>
): ReadonlyArray<readonly [TextNode, Path]> {
  const nonEmpty = leaves.filter(([leaf]) => leaf.text.length > 0);
  return nonEmpty.length > 0 ? nonEmpty : leaves;
}

export function applySelectionMarks(
  target: Editor | Transaction,
  patch: Readonly<Record<string, unknown>>
): boolean {
  if (isTransactionTarget(target)) {
    const editor = resolveEditorFromTarget(target);
    const sel = target.selection();
    if (!sel) return false;
    if (
      sel.kind === 'node' &&
      collectWritableNodeSelectionLeaves(editor, sel).length === 0
    ) {
      return false;
    }
    if (sel.kind !== 'text' && sel.kind !== 'node' && sel.kind !== 'grid') {
      return false;
    }
    marksAdd(target, patch);
    return true;
  }
  const editor = target;
  const sel = selectionGet(editor);
  if (!sel) return false;
  if (
    sel.kind === 'node' &&
    collectWritableNodeSelectionLeaves(editor, sel).length === 0
  ) {
    return false;
  }
  if (sel.kind !== 'text' && sel.kind !== 'node' && sel.kind !== 'grid') {
    return false;
  }
  return (
    editor.tx((tx) => {
      marksAdd(tx, patch);
    }) !== null
  );
}

export function applySelectionMarkValue(
  target: Editor | Transaction,
  key: string,
  value: unknown
): boolean {
  return applySelectionMarks(target, { [key]: value });
}

export const getSelectionRoot = (
  sel: CoreSelection | null | undefined
): string | undefined => {
  if (!sel) return undefined;
  return selectionRoot(sel);
};

export type BlockStyleTarget = {
  at?: Path | { id: string };
  match?: (node: ElementNode, path: Path) => boolean;
};
export function setBlockProps(
  target: Editor | Transaction,
  props:
    | Readonly<Record<string, unknown>>
    | ((block: ElementNode) => Readonly<Record<string, unknown>>),
  opts?: BlockStyleTarget
): boolean {
  if (isTransactionTarget(target)) {
    const editor = resolveEditorFromTarget(target);
    const at = opts?.at;
    const byId = at && 'id' in at ? nodesById(editor, at.id) : undefined;
    if (at && 'id' in at && !byId) return false;
    const sel = target.selection();
    const root = byId?.root ?? getSelectionRoot(sel);
    const loc = byId?.path ?? (at && !('id' in at) ? at : (sel ?? [0]));
    const blocks = nodesBlocks(target, { at: loc, mode: 'lowest', root });
    for (const [node, path] of blocks) {
      if (
        !writableFormatTarget(editor, target.getValue(), path, root) ||
        (opts?.match && !opts.match(node, path))
      ) {
        continue;
      }
      nodesSet(target, typeof props === 'function' ? props(node) : props, {
        at: path,
        root,
      });
    }
    return true;
  }
  const editor = target;
  const at = opts?.at;
  const byId = at && 'id' in at ? nodesById(editor, at.id) : undefined;
  if (at && 'id' in at && !byId) return false;
  const sel = selectionGet(editor);
  const root = byId?.root ?? getSelectionRoot(sel);
  const loc = byId?.path ?? (at && !('id' in at) ? at : (sel ?? [0]));
  const blocks = nodesBlocks(editor, { at: loc, mode: 'lowest', root });
  return (
    editor.tx((tx) => {
      for (const [node, path] of blocks) {
        if (
          !writableFormatTarget(editor, tx.getValue(), path, root) ||
          (opts?.match && !opts.match(node, path))
        ) {
          continue;
        }
        nodesSet(tx, typeof props === 'function' ? props(node) : props, {
          at: path,
          root,
        });
      }
    }) !== null
  );
}

export const toggleMarkOnSelection = (
  target: Editor | Transaction,
  key: string
): boolean => {
  if (isTransactionTarget(target)) {
    const editor = resolveEditorFromTarget(target);
    const sel = target.selection();
    if (!sel) return false;
    if (
      sel.kind === 'node' &&
      collectWritableNodeSelectionLeaves(editor, sel).length === 0
    ) {
      return false;
    }
    if (sel.kind !== 'text' && sel.kind !== 'node' && sel.kind !== 'grid') {
      return false;
    }
    toggleMark(target, key, true);
    return true;
  }
  const editor = target;
  const sel = selectionGet(editor);
  if (!sel) return false;
  if (
    sel.kind === 'node' &&
    collectWritableNodeSelectionLeaves(editor, sel).length === 0
  ) {
    return false;
  }
  if (sel.kind !== 'text' && sel.kind !== 'node' && sel.kind !== 'grid') {
    return false;
  }
  return (
    editor.tx((tx) => {
      toggleMark(tx, key, true);
    }) !== null
  );
};

export function readSelectionMarkValue(editor: Editor, key: string): unknown {
  const sel = selectionGet(editor);
  if (!sel) return undefined;
  if (sel.kind === 'node') {
    const targetLeaves = pickRepresentativeLeaves(
      collectWritableNodeSelectionLeaves(editor, sel)
    );
    const firstLeaf = targetLeaves[0]?.[0];
    return firstLeaf ? (firstLeaf as Record<string, unknown>)[key] : undefined;
  }
  if (sel.kind !== 'text') return undefined;
  const stored = marksGet(editor);
  if (stored !== null) {
    return stored[key];
  }
  const leaf = nodeGet(editor, sel.anchor.path, sel.root);
  if (!leaf || !isTextNode(leaf)) return undefined;
  return (leaf as Record<string, unknown>)[key];
}

export function readSelectionBlockValue<T = unknown>(
  editor: Editor,
  key: string
): T | undefined {
  const sel = selectionGet(editor);
  const root = getSelectionRoot(sel);
  const blockPath =
    sel?.kind === 'text' && sel.anchor.path.length > 0
      ? sel.anchor.path.length > 1
        ? sel.anchor.path.slice(0, -1)
        : [sel.anchor.path[0]]
      : sel?.kind === 'node' && sel.paths.length > 0
        ? sel.paths[0]
        : [0];
  const block = nodeGet(editor, blockPath, root) as Record<
    string,
    unknown
  > | null;
  return block?.[key] as T | undefined;
}

export function writableFormatTarget(
  editor: Editor,
  doc: DocumentValue,
  path: Path,
  root?: string
) {
  if (editor.getPort(LockPolicyPort)?.isPathLocked(path, root)) return false;
  for (let i = path.length; i > 0; i--) {
    const n = getNodeAtDoc(doc, path.slice(0, i), root);
    if (!n || !isElementNode(n)) continue;
    const def = editor.state.schema.nodes.get(n.type);
    if (n.locked || def?.readOnly || (def?.void && !def.markableVoid)) {
      return false;
    }
  }
  return true;
}
