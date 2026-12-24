import { hasSameLeafMarks } from '../clone';
import { collectNodeText } from '../node-query';
import { isInline } from '../repair';
import { mintRawPath } from '../scope-coords';
import { draftNode, getRawChildren } from '../tx-internal';
import { findEdgeTextPoint } from '../tx-operations';
import { setCollapsedSelection } from '../tx-selection';
import type { TxDraft } from '../tx-types';
import { optRoot } from '../tx-utils';
import {
  type Descendant,
  isElementNode,
  isTextNode,
  type Point,
} from '../types';
import { coalesceAdjacentLeaves, mergeAdjacentEqualMarkLeaves } from './marks';

export const rootTextLength = (draft: TxDraft, root?: string) =>
  getRawChildren(draft, root).reduce(
    (sum, node) => sum + collectNodeText(node).length,
    0
  );

export const beginSuggestion = (draft: TxDraft) => {
  if (draft.txTags?.has('authored:propose')) return true;
  if (!draft.params.isSuggesting?.()) return false;
  draft.txHandle.tags.add('authored:propose');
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
  options?: { readonly explicitPoint?: boolean; readonly select?: boolean }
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
      isInline(draft, item) &&
      !isTextNode(toInsert.at(-1) ?? siblings[insertIdx - 1])
    ) {
      toInsert.push({ text: '' });
    }
    toInsert.push(item);
  }
  const last = toInsert.at(-1);
  const lastIndex = insertIdx + toInsert.length - 1;
  const lastPath = mintRawPath([...parentPath, lastIndex]);
  const endsInline = isInline(draft, last);
  if (endsInline && !isTextNode(nextSib)) toInsert.push({ text: '' });
  draft.txHandle.insertNodes(parentPath, insertIdx, toInsert, root);
  const trailingPath = [...parentPath, lastIndex + 1];
  const trailingLeaf = isTextNode(draftNode(draft, trailingPath, root));
  const useTrailingVoid =
    isElementNode(last) &&
    draft.activeSchema.isVoid(last.type) &&
    (options ? !options.select : endsInline);
  const endPt = useTrailingVoid
    ? trailingLeaf
      ? { offset: 0, path: trailingPath, ...optRoot(root) }
      : null
    : findEdgeTextPoint(draft, lastPath, true, root);
  if (
    options &&
    isTextNode(last) &&
    isTextNode(nextSib) &&
    hasSameLeafMarks(last, nextSib)
  ) {
    draft.txHandle.joinNodes(trailingPath, root);
  }
  const skipSelection =
    options?.explicitPoint === true && options.select === false;
  if (endPt && !skipSelection) setCollapsedSelection(draft, endPt, root);
  if (!options) {
    mergeAdjacentEqualMarkLeaves(
      draft,
      parentPath,
      root,
      Math.max(1, insertIdx),
      insertIdx + toInsert.length
    );
  }
};
