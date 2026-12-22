import { getNodeAt, hasSameLeafMarks } from '../clone';
import {
  collectNodeText,
  findEdgeTextPointIn,
  readTextString,
  walkNodeEntries,
} from '../node-query';
import { getTxScope, resolveScopeRoot } from '../scope-coords';
import { normalizeRoot } from '../step-validate';
import { getRawChildren, getTxDraft } from '../tx-internal';
import type { Transaction, TxDraft } from '../tx-types';
import { optRoot } from '../tx-utils';
import {
  type Descendant,
  isElementNode,
  isTextNode,
  type Path,
  type Point,
  type Selection,
} from '../types';
import { coalesceAdjacentLeaves, mergeAdjacentEqualMarkLeaves } from './marks';

const draftNode = (
  draft: TxDraft,
  path: Path,
  root?: string
): Descendant | null => getNodeAt(getRawChildren(draft, root), path);

const isInlineNode = (draft: TxDraft, node: Descendant | null | undefined) =>
  isElementNode(node) && draft.activeSchema.isInline(node.type);

const edgeTextPt = (
  draft: TxDraft,
  targetPath: Path,
  isLast: boolean,
  root?: string
): Point | null =>
  findEdgeTextPointIn(
    (p, r) => draftNode(draft, p, r),
    (r) => getRawChildren(draft, r),
    targetPath,
    isLast,
    normalizeRoot(root)
  );

const collapseSel = (draft: TxDraft, pt: Point, root?: string) => {
  draft.txHandle.setSelection({
    anchor: pt,
    focus: pt,
    kind: 'text',
    ...optRoot(root),
  });
};

export const rootTextLength = (draft: TxDraft, root?: string) =>
  getRawChildren(draft, root).reduce(
    (sum, node) => sum + collectNodeText(node).length,
    0
  );

export const beginSuggestion = (draft: TxDraft) => {
  if (draft.txTags?.has('authored:propose')) return true;
  if (!draft.params.isSuggesting?.()) return false;
  draft.txHandle.authored?.propose?.();
  return true;
};

export const splitForInsertion = (
  draft: TxDraft,
  pt: Point,
  root?: string
): number => {
  const index = pt.path.at(-1) ?? 0;
  const leaf = draftNode(draft, pt.path, root);
  if (!isTextNode(leaf) || !leaf.text.length || !(pt.offset > 0)) return index;
  if (pt.offset < leaf.text.length) {
    draft.txHandle.splitLeaf(pt.path, pt.offset, root);
  }
  return index + 1;
};

export const insertInlineAtPoint = (
  draft: TxDraft,
  pt: Point,
  nodes: readonly Descendant[],
  root?: string,
  options?: { readonly select?: boolean }
): void => {
  const parentPath = pt.path.slice(0, -1);
  const insertIdx = splitForInsertion(draft, pt, root);
  const parent = draftNode(draft, parentPath, root);
  const siblings = isElementNode(parent) ? parent.children : [];
  const nextSib = siblings[insertIdx];
  const toInsert: Descendant[] = [];
  for (const item of options ? nodes : coalesceAdjacentLeaves(nodes)) {
    if (
      (!options || !toInsert.length) &&
      isInlineNode(draft, item) &&
      !isTextNode(toInsert.at(-1) ?? siblings[insertIdx - 1])
    ) {
      toInsert.push({ text: '' });
    }
    toInsert.push(item);
  }
  const last = toInsert.at(-1);
  const lastIndex = insertIdx + toInsert.length - 1;
  const lastPath = [...parentPath, lastIndex];
  const endsInline = isInlineNode(draft, last);
  if (endsInline && !isTextNode(nextSib)) toInsert.push({ text: '' });
  draft.txHandle.insertNodes(parentPath, insertIdx, toInsert, root);
  if (options) {
    const nextAfterPath = [...parentPath, lastIndex + 1];
    const nextAfter = draftNode(draft, nextAfterPath, root);
    const endPt =
      isElementNode(last) && draft.activeSchema.isVoid(last) && !options.select
        ? isTextNode(nextAfter)
          ? { offset: 0, path: nextAfterPath, ...optRoot(root) }
          : null
        : edgeTextPt(draft, lastPath, true, root);
    if (
      isTextNode(last) &&
      isTextNode(nextSib) &&
      hasSameLeafMarks(last, nextSib)
    ) {
      draft.txHandle.joinNodes([...parentPath, lastIndex + 1], root);
    }
    if (endPt) collapseSel(draft, endPt, root);
    return;
  }
  const trailingPath = [...parentPath, lastIndex + 1];
  if (
    endsInline &&
    isElementNode(last) &&
    draft.activeSchema.isVoid(last.type) &&
    isTextNode(draftNode(draft, trailingPath, root))
  ) {
    collapseSel(draft, { offset: 0, path: trailingPath }, root);
  } else {
    const ptEnd = edgeTextPt(draft, lastPath, true, root);
    if (ptEnd) collapseSel(draft, ptEnd, root);
  }
  mergeAdjacentEqualMarkLeaves(
    draft,
    parentPath,
    root,
    Math.max(1, insertIdx),
    insertIdx + toInsert.length
  );
};

/** Reads plain text at a location or selection through the active transaction scope. */
export const textString = (
  tx: Transaction,
  at?:
    | Path
    | Selection
    | { readonly anchor: Point; readonly focus: Point; readonly root?: string },
  root?: string
): string => {
  const draft = getTxDraft(tx);
  const scope = getTxScope(tx);
  if (scope?.isProjected) {
    const getChildren = (r?: string) => scope.getViewChildren(r);
    const getViewNode = (p: Path, r?: string) => getNodeAt(getChildren(r), p);
    const entriesFn = (opts?: { readonly root?: string }) => {
      const kids = getChildren(opts?.root);
      return walkNodeEntries(
        (p) => getNodeAt(kids, p),
        kids.length,
        (i) => kids[i]
      );
    };
    return readTextString(
      getViewNode,
      getChildren,
      entriesFn,
      at,
      scope.resolveRoot(root)
    );
  }
  const normRoot = resolveScopeRoot(tx, root);
  return readTextString(
    (p, r) => draftNode(draft, p, normalizeRoot(r)),
    (r) => getRawChildren(draft, normalizeRoot(r)),
    draft.txHandle.nodes.entries,
    at,
    normRoot
  );
};
