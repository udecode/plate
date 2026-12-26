import {
  type Descendant,
  type Editor,
  type ElementNode,
  facet,
  getNodeAtDoc,
  inputRuleFacet,
  isElementNode,
  isTextNode,
  nodeGet,
  type Path,
  pathCompare,
  pathEquals,
  type Point,
  textDeleteAt,
  textInsertAt,
  type TextNode,
  type TextSelection,
  type Transaction,
} from '../../core';
import { isString } from '../../core/plugin-utils';
import { DEFER_COMPOSITION_MERGE_TAG } from '../ime-runtime';
import {
  comparePoints,
  findFirstLeafPath,
  findLastLeafPoint,
  firstLeafPoint as firstLeaf,
  isCollapsedSelection,
  isInlineTypeName,
  nextSiblingPath,
  orderedSelectionPoints,
  sameTextLeafMarks,
} from '../input-helpers';
import { removeInlineAndMergeSiblings, textBlockPath } from '../motion';
import { inputFeatures } from './features';

export const parentOf = (p: Path) => p.slice(0, -1);
const zeroRest = (p: Path) => p.slice(1).every((i) => !i);
export const txNodeAt = (tx: Transaction, p: Path, root: string | undefined) =>
  getNodeAtDoc(tx.getValue(), p, root);
export const dropNodeAt = (
  tx: Transaction,
  p: Path,
  root: string | undefined
) => tx.removeNodes(parentOf(p), p.at(-1) ?? 0, 1, root);

export const paraTypeFor = (editor: Editor) => {
  const sc = editor.state.schema;
  return sc.element('p') && !sc.element('paragraph') ? 'p' : 'paragraph';
};

export const makeParagraphNode = (
  editor: Editor,
  text = '',
  id?: string
): Descendant => ({
  ...(id ? { id } : {}),
  children: [{ text }],
  type: paraTypeFor(editor),
});

export const firstBlockLeaf = (
  node: Descendant | null | undefined,
  p: Path
): Point | null => (isElementNode(node) ? firstLeaf(node.children, p) : null);

export function findAdjacentPoint(
  editor: Editor,
  root: string | undefined,
  p: Point,
  forward: boolean
): Point | null {
  const path = [...p.path];
  while (path.length) {
    path[path.length - 1] += forward ? 1 : -1;
    const n = (path.at(-1) ?? 0) < 0 ? null : nodeGet(editor, path, root);
    if (n) {
      return forward
        ? isTextNode(n)
          ? { offset: 0, path }
          : firstLeaf(n.children, path)
        : findLastLeafPoint(n, path);
    }
    path.pop();
  }
  return null;
}

export const resolveTextBlockPath = (
  editor: Editor,
  root: string | undefined,
  path: Path,
  tx?: Transaction
): Path =>
  textBlockPath(
    path,
    (p) => (tx ? txNodeAt(tx, p, root) : nodeGet(editor, p, root)),
    editor.state.schema.isInline
  );

function isJoinableBlock(
  editor: Editor,
  root: string | undefined,
  p: Path,
  tx: Transaction
): boolean {
  const sc = editor.state.schema;
  const n = txNodeAt(tx, p, root);
  if (!isElementNode(n) || sc.isVoid(n) || sc.isObject(n)) return false;
  const spec = sc.element(n.type);
  return (
    !spec?.isolating &&
    !spec?.behavior?.isolating &&
    !sc.getElementBehavior(n).readOnly &&
    n.children.every(
      (c) =>
        isTextNode(c) ||
        (isElementNode(c) && isInlineTypeName(c.type, sc.isInline))
    )
  );
}

const canJoinBlocks = (
  editor: Editor,
  root: string | undefined,
  a: Path,
  b: Path,
  tx: Transaction
): boolean =>
  a.length === b.length &&
  pathEquals(parentOf(a), parentOf(b)) &&
  isJoinableBlock(editor, root, a, tx) &&
  isJoinableBlock(editor, root, b, tx);

export function joinBlockBoundary(
  editor: Editor,
  root: string | undefined,
  left: Point,
  right: Point,
  leaf: TextNode,
  forward: boolean,
  origin: string,
  range: (a: Point, f?: Point) => TextSelection,
  txSync: (
    fn: (tx: Transaction) => void,
    origin: string,
    opts?: { readonly force?: boolean; readonly save?: boolean }
  ) => boolean
): void {
  const sc = editor.state.schema;
  const bp = (p: Path) => resolveTextBlockPath(editor, root, p);
  const [lp, rp] = [bp(left.path), bp(right.path)];
  const [tail, after] = [nodeGet(editor, lp, root), nodeGet(editor, rp, root)];
  const setLeft = (tx: Transaction) => tx.setSelection(range(left));
  if (lp.length > 1 && rp.length === 1 && lp[0] + 1 === rp[0]) {
    if (
      isElementNode(tail) &&
      sc.element(tail.type)?.structure?.role === 'cell'
    ) {
      txSync(
        (tx) => {
          if (
            !forward &&
            isElementNode(after) &&
            after.children.length === 1 &&
            !leaf.text
          ) {
            dropNodeAt(tx, [rp[0]], root);
          }
          setLeft(tx);
        },
        origin,
        { force: true }
      );
    } else {
      txSync((tx) => {
        if (
          !isJoinableBlock(editor, root, lp, tx) ||
          !isJoinableBlock(editor, root, rp, tx)
        ) {
          return;
        }
        const dest = nextSiblingPath(lp);
        tx.moveNode(rp, dest, root);
        tx.joinNodes(dest, root);
        setLeft(tx);
      }, origin);
    }
    return;
  }
  if (!pathEquals(parentOf(lp), parentOf(rp))) return;
  const rl = nodeGet(editor, right.path, root);
  if (
    forward &&
    isTextNode(rl) &&
    !right.offset &&
    rl.text.includes('\n') &&
    isElementNode(tail) &&
    isElementNode(after) &&
    !sc.element(tail.type)?.isolating &&
    !sc.element(after.type)?.isolating
  ) {
    const n = rl.text.indexOf('\n');
    txSync((tx) => {
      if (n) textInsertAt(tx, left, rl.text.slice(0, n), root);
      textDeleteAt(tx, { offset: 0, path: right.path }, n + 1, root);
      setLeft(tx);
    }, origin);
    return;
  }
  txSync((tx) => {
    if (!canJoinBlocks(editor, root, lp, rp, tx)) return;
    tx.joinNodes(rp, root);
    setLeft(tx);
  }, origin);
}

export function applyInputRulesAt(
  editor: Editor,
  root: string | undefined,
  point: Point,
  trigger: 'beforeInsert' | 'break' | 'insert' | 'paste' = 'insert',
  text = ''
): boolean {
  const rules = facet(editor, inputRuleFacet);
  if (!rules.length) return false;
  const leaf = nodeGet(editor, point.path, root);
  if (!isTextNode(leaf)) return false;
  const source =
    trigger === 'insert' || trigger === 'break'
      ? leaf.text.slice(0, point.offset)
      : text;
  for (const rule of rules) {
    if (!rule.match || !rule.run || (rule.on ?? 'insert') !== trigger) {
      continue;
    }
    const match = source.match(rule.match);
    if (match && rule.run(editor, match, point)) return true;
  }
  return false;
}

export function splitModelBlockAt(
  editor: Editor,
  root: string | undefined,
  tx: Transaction,
  splitPt: Point,
  resetSplit = true
): Point {
  const at = (p: Path) => txNodeAt(tx, p, root);
  const target = resolveTextBlockPath(editor, root, splitPt.path, tx);
  const beforeTarget = resetSplit ? at(target) : null;
  tx.splitNode(splitPt.path, splitPt.offset, undefined, root);
  for (let d = splitPt.path.length - 1; d > target.length; d -= 1) {
    tx.splitNode(
      splitPt.path.slice(0, d - 1),
      splitPt.path[d - 1] + 1,
      undefined,
      root
    );
  }
  const nextPath = nextSiblingPath(target);
  const nextBlock = at(nextPath);
  const splitReset =
    isElementNode(beforeTarget) && isElementNode(nextBlock)
      ? editor.state.schema.element(beforeTarget.type)?.splitReset
      : undefined;
  if (splitReset && isElementNode(nextBlock)) {
    const nextType = isString(splitReset) ? splitReset : paraTypeFor(editor);
    if (nextBlock.type !== nextType) {
      const clear: Record<string, unknown> = { type: nextType };
      for (const k of Object.keys(nextBlock)) {
        if (k !== 'type' && k !== 'children' && k !== 'id') {
          clear[k] = undefined;
        }
      }
      tx.setNodeProps(nextPath, clear, root);
    }
  }
  return (
    firstBlockLeaf(at(nextPath), nextPath) ?? {
      offset: 0,
      path: [...nextPath, 0],
    }
  );
}

export type EraseEnv = readonly [
  blockEl: (i: number) => HTMLElement | null,
  clearEditableSel: () => void,
  curTextSel: () => TextSelection | null,
  range: (a: Point, f?: Point) => TextSelection,
];

export function eraseModelRange(
  editor: Editor,
  root: string | undefined,
  tx: Transaction,
  sel: TextSelection,
  mode: 'delete' | 'replace',
  env: EraseEnv
): Point {
  const [blockEl, clearEditableSel, curTextSel, range] = env;
  const sc = editor.state.schema;
  const txNode = (p: Path) => txNodeAt(tx, p, root);
  const drop = (p: Path) => dropNodeAt(tx, p, root);
  const [a, b] = orderedSelectionPoints(sel);
  const samePath = pathEquals(a.path, b.path);
  const tablePt = !samePath
    ? inputFeatures(editor).table?.deleteSelectedTableRange(tx, a, b, mode, {
        comparePoints,
        editor,
        erase: (t, s, m = 'delete') =>
          eraseModelRange(editor, root, t, s, m, env),
        findFirstLeafPath,
        findLastLeafPoint,
        getBlockElement: blockEl,
        isInlineTypeName,
        root,
      })
    : null;
  if (tablePt) {
    clearEditableSel();
    return tablePt;
  }
  const kids = tx.children(root);
  const last = kids.length - 1;
  const noPrefix = !sc.rootConstraint?.prefix.length;
  if (noPrefix && !a.offset && !a.path[0] && zeroRest(a.path)) {
    const [first, lastNode] = [kids[0], kids[last]];
    if (
      (mode === 'delete' || !samePath) &&
      first &&
      lastNode &&
      (last > 0 ||
        !samePath ||
        !isElementNode(first) ||
        !/^p(?:aragraph)?$/.test(first.type)) &&
      !comparePoints(b, findLastLeafPoint(lastNode, [last]))
    ) {
      tx.removeNodes([], 0, kids.length, root);
      tx.insertNodes(
        [],
        0,
        [
          makeParagraphNode(
            editor,
            '',
            isElementNode(first) &&
              first.type === paraTypeFor(editor) &&
              isString(first.id)
              ? first.id
              : undefined
          ),
        ],
        root
      );
      return { offset: 0, path: [0, 0] };
    }
  }
  if (
    mode === 'delete' &&
    a.path[0] === b.path[0] &&
    a.path[1] !== b.path[1] &&
    !a.offset &&
    zeroRest(a.path) &&
    !comparePoints(b, findLastLeafPoint(kids[a.path[0]], [a.path[0]])) &&
    kids.length > 1 &&
    noPrefix
  ) {
    drop([a.path[0]]);
    const idx = Math.min(a.path[0], last - 1);
    const pt = firstBlockLeaf(tx.children(root)[idx], [idx]);
    if (pt) return pt;
  }
  if (samePath) {
    const parent = parentOf(a.path);
    const leaf = txNode(a.path);
    if (!isTextNode(leaf)) return a;
    const container = txNode(parent);
    const i = a.path.at(-1) ?? 0;
    const full = !a.offset && b.offset === leaf.text.length;
    if (
      mode === 'delete' &&
      full &&
      isElementNode(container) &&
      (isTextNode(container.children[i - 1]) ||
        isTextNode(container.children[i + 1]))
    ) {
      return removeInlineAndMergeSiblings({ root }, tx, parent, i, a, true);
    }
    if (b.offset > a.offset) textDeleteAt(tx, a, b.offset - a.offset, root);
    if (
      mode === 'delete' &&
      !full &&
      isElementNode(container) &&
      isInlineTypeName(container.type, sc.isInline) &&
      !isCollapsedSelection(curTextSel() ?? range(a))
    ) {
      if (!a.offset && !i) {
        return findAdjacentPoint(editor, root, a, false) ?? a;
      }
      if (
        b.offset === leaf.text.length &&
        i === container.children.length - 1
      ) {
        return findAdjacentPoint(editor, root, b, true) ?? a;
      }
    }
    return a;
  }
  const start = txNode(a.path);
  const startBlock = a.path.length === 2 ? txNode([a.path[0]]) : null;
  if (
    b.path[0] > a.path[0] &&
    !b.offset &&
    zeroRest(b.path) &&
    !a.offset &&
    !a.path[1] &&
    isTextNode(start) &&
    isElementNode(startBlock) &&
    noPrefix
  ) {
    if (start.text.length) textDeleteAt(tx, a, start.text.length, root);
    if (startBlock.children.length > 1) {
      tx.removeNodes([a.path[0]], 1, startBlock.children.length - 1, root);
    }
    if (b.path[0] > a.path[0] + 1) {
      tx.removeNodes([], a.path[0] + 1, b.path[0] - a.path[0] - 1, root);
    }
    return a;
  }
  if (!isTextNode(start)) return a;
  if (b.offset) textDeleteAt(tx, { offset: 0, path: b.path }, b.offset, root);
  if (start.text.length > a.offset) {
    textDeleteAt(tx, a, start.text.length - a.offset, root);
  }
  let common = 0;
  while (a.path[common] === b.path[common]) common += 1;
  for (let i = b.path.length - 1; i > common; i -= 1) {
    if (b.path[i]) tx.removeNodes(b.path.slice(0, i), 0, b.path[i], root);
  }
  for (let i = a.path.length - 1; i > common; i -= 1) {
    const parent = a.path.slice(0, i);
    const n = txNode(parent);
    const count = isElementNode(n) ? n.children.length - a.path[i] - 1 : 0;
    if (count > 0) tx.removeNodes(parent, a.path[i] + 1, count, root);
  }
  const gap = b.path[common] - a.path[common] - 1;
  if (gap > 0) {
    tx.removeNodes(a.path.slice(0, common), a.path[common] + 1, gap, root);
  }
  const left = resolveTextBlockPath(editor, root, a.path, tx);
  const nextRight = nextSiblingPath(left);
  const isVoid = (n: unknown): n is ElementNode =>
    isElementNode(n) && sc.isVoid(n);
  if (left.length === common + 1) {
    if (canJoinBlocks(editor, root, left, nextRight, tx)) {
      tx.joinNodes(nextRight, root);
    } else if (isVoid(txNode(nextRight))) drop(nextRight);
    else if (isVoid(txNode(left))) {
      drop(left);
      const pt = firstBlockLeaf(txNode(left), left);
      if (pt) return pt;
    }
  }
  const siblingPath = nextSiblingPath(a.path);
  const before = txNode(a.path);
  const after = txNode(siblingPath);
  if (
    isTextNode(before) &&
    isTextNode(after) &&
    sameTextLeafMarks(before, after) &&
    !tx.tags.has?.(DEFER_COMPOSITION_MERGE_TAG)
  ) {
    tx.joinNodes(siblingPath, root);
  }
  return a;
}

export const insertParagraphAt = (
  editor: Editor,
  root: string | undefined,
  tx: Transaction,
  at: Path,
  range: (a: Point, f?: Point) => TextSelection,
  text = ''
): void => {
  tx.insertNodes(
    parentOf(at),
    at.at(-1) ?? 0,
    [makeParagraphNode(editor, text)],
    root
  );
  tx.setSelection(range({ offset: text.length, path: [...at, 0] }));
};

export function removeNodeSelectionInTx(
  editor: Editor,
  root: string | undefined,
  tx: Transaction,
  paths: readonly Path[],
  range: (a: Point, f?: Point) => TextSelection,
  text?: string
): void {
  const sorted = paths
    .filter((p) => p.length)
    .sort((a, b) => pathCompare(b, a));
  const first = sorted.at(-1);
  if (!first) return;
  for (const p of sorted) dropNodeAt(tx, p, root);
  if (text !== undefined) {
    insertParagraphAt(editor, root, tx, first, range, text);
    return;
  }
  const rem = tx.children(root);
  if (rem.length) {
    const idx = Math.min(first[0], rem.length - 1);
    const pt = firstBlockLeaf(rem[idx], [idx]);
    if (pt) tx.setSelection(range(pt));
  } else if (editor.state.schema.rootMin !== 0) {
    insertParagraphAt(editor, root, tx, [0], range);
  }
}
