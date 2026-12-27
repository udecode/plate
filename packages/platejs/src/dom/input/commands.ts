import * as C from '../../core';
import { isString } from '../../core/plugin-utils';
import { extractLeafMarks, optRoot, parentAndIndex } from '../../core/tx-utils';
import { DEFER_COMPOSITION_MERGE_TAG } from '../ime-runtime';
import * as IH from '../input-helpers';
import { removeInlineAndMergeSiblings, textBlockPath } from '../motion';
import type * as T from '../types';
import { inputFeatures } from './features';
import { getDeco } from './points';

export const parentOf = (path: C.Path): C.Path => path.slice(0, -1);

export const paraTypeOf = (editor: C.Editor): string =>
  editor.state.schema.element('p') && !editor.state.schema.element('paragraph')
    ? 'p'
    : 'paragraph';

export const makePara = (
  editor: C.Editor,
  text = '',
  id?: string
): C.Descendant => ({
  ...(id ? { id } : {}),
  children: [{ text }],
  type: paraTypeOf(editor),
});

export const leafMarksOf = (
  node: C.Descendant | null | undefined
): Record<string, unknown> | null => {
  const m = C.isTextNode(node) ? extractLeafMarks(node) : null;
  return m && Object.keys(m).length ? m : null;
};

export const makeRange = (
  root: string | undefined,
  anchor: C.Point,
  focus = anchor
): C.TextSelection => ({ anchor, focus, kind: 'text', ...optRoot(root) });

export const setPoint = (
  root: string | undefined,
  tx: C.Transaction,
  anchor: C.Point,
  focus = anchor
) => tx.setSelection(makeRange(root, anchor, focus));

export const makeObjectSelection = (
  root: string | undefined,
  path: C.Path
) => ({
  anchorPath: path,
  focusPath: path,
  kind: 'node' as const,
  mode: 'object' as const,
  paths: [path],
  ...optRoot(root),
});

export const matchesRuleTrigger = (
  trigger: unknown,
  data: string | null,
  force = false
): boolean =>
  data === null ||
  force ||
  trigger === undefined ||
  trigger instanceof RegExp ||
  (isString(trigger)
    ? trigger === data
    : Array.isArray(trigger) && trigger.includes(data));

export const textBlockPathOf = (
  editor: C.Editor,
  root: string | undefined,
  path: C.Path,
  tx?: C.Transaction
): C.Path =>
  textBlockPath(
    path,
    (p) =>
      tx ? C.getNodeAtDoc(tx.getValue(), p, root) : C.nodeGet(editor, p, root),
    editor.state.schema.isInline
  );

export const adjacentPoint = (
  editor: C.Editor,
  root: string | undefined,
  point: C.Point,
  forward: boolean
): C.Point | null => {
  const path = [...point.path];
  while (path.length) {
    path[path.length - 1] += forward ? 1 : -1;
    const node = (path.at(-1) ?? 0) < 0 ? null : C.nodeGet(editor, path, root);
    if (node) {
      return forward
        ? C.isTextNode(node)
          ? { offset: 0, path }
          : IH.firstLeafPoint(node.children, path)
        : IH.findLastLeafPoint(node, path);
    }
    path.pop();
  }
  return null;
};

export const hasAncestorFlag = (
  editor: C.Editor,
  root: string | undefined,
  point: C.Point,
  checkReadOnly: boolean
): boolean => {
  const { schema } = editor.state;
  for (let i = 1; i <= point.path.length; i += 1) {
    const n = C.nodeGet(editor, point.path.slice(0, i), root);
    if (
      C.isElementNode(n) &&
      (checkReadOnly ? schema.getElementBehavior(n).readOnly : schema.isVoid(n))
    ) {
      return true;
    }
  }
  return false;
};

export const isSelectionLocked = (
  editor: C.Editor,
  root: string | undefined,
  sel: C.TextSelection
): boolean =>
  hasAncestorFlag(editor, root, sel.anchor, true) ||
  (!IH.isCollapsedSelection(sel) &&
    hasAncestorFlag(editor, root, sel.focus, true));

export const isVoidCaret = (
  editor: C.Editor,
  root: string | undefined,
  sel: C.Selection | null | undefined
): boolean =>
  Boolean(
    sel?.kind === 'text' &&
    IH.isCollapsedSelection(sel) &&
    hasAncestorFlag(editor, root, sel.focus, false)
  );

export const expandAtomicSelection = (
  editor: C.Editor,
  root: string | undefined,
  slotView: T.MountedBlockSlotView,
  sel: C.TextSelection | null
): C.TextSelection | null =>
  sel && !IH.isCollapsedSelection(sel)
    ? (getDeco()?.del(
        slotView.getBlockElement,
        (i) => C.blockAt(editor, i, root),
        sel,
        true,
        false
      ) ?? sel)
    : sel;

export const isJoinable = (
  editor: C.Editor,
  root: string | undefined,
  path: C.Path,
  tx: C.Transaction
): boolean => {
  const { schema } = editor.state;
  const n = C.getNodeAtDoc(tx.getValue(), path, root);
  if (!C.isElementNode(n) || schema.isVoid(n) || schema.isObject(n)) {
    return false;
  }
  const spec = schema.element(n.type);
  return (
    !spec?.isolating &&
    !spec?.behavior?.isolating &&
    !schema.getElementBehavior(n).readOnly &&
    n.children.every(
      (c) =>
        C.isTextNode(c) ||
        (C.isElementNode(c) && IH.isInlineTypeName(c.type, schema.isInline))
    )
  );
};

export const canJoin = (
  editor: C.Editor,
  root: string | undefined,
  a: C.Path,
  b: C.Path,
  tx: C.Transaction
) =>
  a.length === b.length &&
  C.pathEquals(parentOf(a), parentOf(b)) &&
  isJoinable(editor, root, a, tx) &&
  isJoinable(editor, root, b, tx);

export const dropAt = (
  root: string | undefined,
  tx: C.Transaction,
  path: C.Path
) => {
  const [par, idx] = parentAndIndex(path);
  tx.removeNodes(par, idx, 1, root);
};

const firstBlockLeaf = (node: C.Descendant | null | undefined, path: C.Path) =>
  C.isElementNode(node) ? IH.firstLeafPoint(node.children, path) : null;

export const insertParaAt = (
  editor: C.Editor,
  root: string | undefined,
  tx: C.Transaction,
  path: C.Path,
  text = ''
) => {
  const [par, idx] = parentAndIndex(path);
  tx.insertNodes(par, idx, [makePara(editor, text)], root);
  setPoint(root, tx, { offset: text.length, path: [...path, 0] });
};

export const removeNodeSelInTx = (
  editor: C.Editor,
  root: string | undefined,
  tx: C.Transaction,
  paths: readonly C.Path[],
  text?: string
) => {
  const sorted = paths
    .filter((p) => p.length)
    .sort((a, b) => C.pathCompare(b, a));
  const first = sorted.at(-1);
  if (!first) return;
  for (const p of sorted) dropAt(root, tx, p);
  if (text !== undefined) {
    insertParaAt(editor, root, tx, first, text);
    return;
  }
  const rem = tx.children(root);
  if (rem.length) {
    const idx = Math.min(first[0], rem.length - 1);
    const pt = firstBlockLeaf(rem[idx], [idx]);
    if (pt) setPoint(root, tx, pt);
  } else if (editor.state.schema.rootMin !== 0) {
    insertParaAt(editor, root, tx, [0]);
  }
};

export const splitBlockAt = (
  editor: C.Editor,
  root: string | undefined,
  tx: C.Transaction,
  pt: C.Point,
  resetSplit = true
): C.Point => {
  const target = textBlockPathOf(editor, root, pt.path, tx);
  const before = resetSplit
    ? C.getNodeAtDoc(tx.getValue(), target, root)
    : null;
  tx.splitNode(pt.path, pt.offset, undefined, root);
  for (let d = pt.path.length - 1; d > target.length; d -= 1) {
    tx.splitNode(pt.path.slice(0, d - 1), pt.path[d - 1] + 1, undefined, root);
  }
  const nextPath = IH.nextSiblingPath(target);
  const nextBlock = C.getNodeAtDoc(tx.getValue(), nextPath, root);
  const sr =
    C.isElementNode(before) && C.isElementNode(nextBlock)
      ? editor.state.schema.element(before.type)?.splitReset
      : undefined;
  if (sr && C.isElementNode(nextBlock)) {
    const nextType = isString(sr) ? sr : paraTypeOf(editor);
    if (nextBlock.type !== nextType) {
      const clear: Record<string, unknown> = { type: nextType };
      for (const k in nextBlock) {
        if (k !== 'type' && k !== 'children' && k !== 'id') {
          clear[k] = undefined;
        }
      }
      tx.setNodeProps(nextPath, clear, root);
    }
  }
  return (
    firstBlockLeaf(C.getNodeAtDoc(tx.getValue(), nextPath, root), nextPath) ?? {
      offset: 0,
      path: [...nextPath, 0],
    }
  );
};

export const eraseRange = (
  editor: C.Editor,
  root: string | undefined,
  slotView: T.MountedBlockSlotView,
  clearSel: () => void,
  tx: C.Transaction,
  sel: C.TextSelection,
  mode: 'delete' | 'replace'
): C.Point => {
  const { schema } = editor.state;
  const [a, b] = IH.orderedSelectionPoints(sel);
  const samePath = C.pathEquals(a.path, b.path);
  const read = (p: C.Path) => C.getNodeAtDoc(tx.getValue(), p, root);
  const rem = (p: C.Path, i: number, n: number) =>
    tx.removeNodes(p, i, n, root);
  const del = (p: C.Point, n: number) => C.textDeleteAt(tx, p, n, root);

  if (!samePath) {
    const tablePt = inputFeatures(editor).table?.deleteSelectedTableRange(
      tx,
      a,
      b,
      mode,
      {
        comparePoints: IH.comparePoints,
        editor,
        erase: (t, s, m = 'delete') =>
          eraseRange(editor, root, slotView, clearSel, t, s, m),
        findFirstLeafPath: IH.findFirstLeafPath,
        findLastLeafPoint: IH.findLastLeafPoint,
        getBlockElement: slotView.getBlockElement,
        isInlineTypeName: IH.isInlineTypeName,
        root,
      }
    );
    if (tablePt) {
      clearSel();
      return tablePt;
    }
  }

  const kids = tx.children(root);
  const last = kids.length - 1;
  const atStart =
    !schema.rootConstraint?.prefix.length &&
    !a.offset &&
    a.path.slice(1).every((i) => !i);

  if (atStart) {
    const first = kids[0];
    if (
      !a.path[0] &&
      (mode === 'delete' || !samePath) &&
      first &&
      kids[last] &&
      (last > 0 ||
        !samePath ||
        !C.isElementNode(first) ||
        !/^p(?:aragraph)?$/.test(first.type)) &&
      !IH.comparePoints(b, IH.findLastLeafPoint(kids[last], [last]))
    ) {
      rem([], 0, kids.length);
      const id =
        C.isElementNode(first) &&
        first.type === paraTypeOf(editor) &&
        isString(first.id)
          ? first.id
          : undefined;
      tx.insertNodes([], 0, [makePara(editor, '', id)], root);
      return { offset: 0, path: [0, 0] };
    }
    if (
      mode === 'delete' &&
      a.path[0] === b.path[0] &&
      a.path[1] !== b.path[1] &&
      kids.length > 1 &&
      !IH.comparePoints(b, IH.findLastLeafPoint(kids[a.path[0]], [a.path[0]]))
    ) {
      dropAt(root, tx, [a.path[0]]);
      const idx = Math.min(a.path[0], last - 1);
      const pt = firstBlockLeaf(tx.children(root)[idx], [idx]);
      if (pt) return pt;
    }
  }

  if (samePath) {
    const [parent, i] = parentAndIndex(a.path);
    const leaf = read(a.path);
    if (!C.isTextNode(leaf)) return a;
    const container = read(parent);
    const full = !a.offset && b.offset === leaf.text.length;
    if (
      mode === 'delete' &&
      full &&
      C.isElementNode(container) &&
      (C.isTextNode(container.children[i - 1]) ||
        C.isTextNode(container.children[i + 1]))
    ) {
      return removeInlineAndMergeSiblings({ root }, tx, parent, i, a, true);
    }
    if (b.offset > a.offset) del(a, b.offset - a.offset);
    const liveSel = editor.state.selection;
    if (
      mode === 'delete' &&
      !full &&
      C.isElementNode(container) &&
      IH.isInlineTypeName(container.type, schema.isInline) &&
      !(
        liveSel?.kind === 'text' &&
        IH.selectionRoot(liveSel) === root &&
        IH.isCollapsedSelection(liveSel)
      )
    ) {
      if (!a.offset && !i) return adjacentPoint(editor, root, a, false) ?? a;
      if (
        b.offset === leaf.text.length &&
        i === container.children.length - 1
      ) {
        return adjacentPoint(editor, root, b, true) ?? a;
      }
    }
    return a;
  }

  const start = read(a.path);
  const startBlock = a.path.length === 2 ? read([a.path[0]]) : null;
  if (
    atStart &&
    b.path[0] > a.path[0] &&
    !b.offset &&
    b.path.slice(1).every((i) => !i) &&
    !a.path[1] &&
    C.isTextNode(start) &&
    C.isElementNode(startBlock)
  ) {
    if (start.text.length) del(a, start.text.length);
    if (startBlock.children.length > 1) {
      rem([a.path[0]], 1, startBlock.children.length - 1);
    }
    if (b.path[0] > a.path[0] + 1) {
      rem([], a.path[0] + 1, b.path[0] - a.path[0] - 1);
    }
    return a;
  }
  if (!C.isTextNode(start)) return a;
  if (b.offset) del({ offset: 0, path: b.path }, b.offset);
  if (start.text.length > a.offset) del(a, start.text.length - a.offset);
  let common = 0;
  while (
    common < a.path.length &&
    common < b.path.length &&
    a.path[common] === b.path[common]
  ) {
    common += 1;
  }
  for (let i = b.path.length - 1; i > common; i -= 1) {
    if (b.path[i]) rem(b.path.slice(0, i), 0, b.path[i]);
  }
  for (let i = a.path.length - 1; i > common; i -= 1) {
    const p = a.path.slice(0, i);
    const n = read(p);
    const cnt = C.isElementNode(n) ? n.children.length - a.path[i] - 1 : 0;
    if (cnt > 0) rem(p, a.path[i] + 1, cnt);
  }
  const gap = b.path[common] - a.path[common] - 1;
  if (gap > 0) rem(a.path.slice(0, common), a.path[common] + 1, gap);
  const left = textBlockPathOf(editor, root, a.path, tx);
  const nextRight = IH.nextSiblingPath(left);
  if (left.length === common + 1) {
    const rn = read(nextRight);
    const ln = read(left);
    if (canJoin(editor, root, left, nextRight, tx)) {
      tx.joinNodes(nextRight, root);
    } else if (C.isElementNode(rn) && schema.isVoid(rn)) {
      dropAt(root, tx, nextRight);
    } else if (C.isElementNode(ln) && schema.isVoid(ln)) {
      dropAt(root, tx, left);
      return firstBlockLeaf(read(left), left) ?? a;
    }
  }
  const sib = IH.nextSiblingPath(a.path);
  const before = read(a.path);
  const after = read(sib);
  if (
    C.isTextNode(before) &&
    C.isTextNode(after) &&
    IH.sameTextLeafMarks(before, after) &&
    !tx.tags.has?.(DEFER_COMPOSITION_MERGE_TAG)
  ) {
    tx.joinNodes(sib, root);
  }
  return a;
};

export const applyInputRules = (
  editor: C.Editor,
  root: string | undefined,
  point: C.Point,
  trigger: 'beforeInsert' | 'break' | 'insert' | 'paste' = 'insert',
  text = ''
): boolean => {
  const rules = C.facet(editor, C.inputRuleFacet);
  if (!rules.length) return false;
  const leaf = C.nodeGet(editor, point.path, root);
  if (!C.isTextNode(leaf)) return false;
  const src =
    trigger === 'insert' || trigger === 'break'
      ? leaf.text.slice(0, point.offset)
      : text;
  for (const r of rules) {
    if (r.match && r.run && (r.on ?? 'insert') === trigger) {
      const m = src.match(r.match);
      if (m && r.run(editor, m, point)) return true;
    }
  }
  return false;
};

export const plainTextForRange = (
  editor: C.Editor,
  root: string | undefined,
  from: C.Point,
  to: C.Point
): string => {
  const blocks = C.childrenGet(editor, root);
  const lines: string[] = [];
  for (let b = from.path[0]; b <= to.path[0]; b += 1) {
    const blk = blocks[b];
    if (!blk) continue;
    let line = '';
    for (const [leaf, rel] of C.nodeTexts([blk])) {
      const p = [b, ...rel.slice(1)];
      const c0 = C.pathCompare(p, from.path);
      const c1 = C.pathCompare(p, to.path);
      if (c0 < 0) continue;
      if (c1 > 0) break;
      line += leaf.text.slice(c0 ? 0 : from.offset, c1 ? undefined : to.offset);
    }
    lines.push(line);
  }
  return lines.join('\n');
};
