import {
  cloneValue,
  pathCompare,
  pathEquals,
  pathIsAncestor,
  pathStartsWith,
} from '../clone';
import { nodesEntries } from '../queries/nodes';
import {
  HIDDEN_VIEW_SEL,
  mintRawPath,
  rawChild,
  rawParentAndIndex,
  type RawPath,
  rawSlice,
  resolveVerbOpts,
} from '../scope-coords';
import {
  commonPathLength,
  INVALID_ROOT,
  isRangeExpanded,
  orderRangePoints,
} from '../tx-delete';
import {
  getTxDraft,
  NOT_INTERCEPTED,
  runVerbInterceptor,
} from '../tx-internal';
import {
  canInsertNodesAt,
  childrenAt,
  findEdgeTextPoint,
  getNode,
  insertNodes,
  matchingTextSelection,
  removeNodes,
  resolveTxTarget,
  splitLeaf,
} from '../tx-operations';
import { setSelection } from '../tx-selection';
import type { Transaction, TxPathOpts } from '../tx-types';
import { optRoot } from '../tx-utils';
import {
  type Descendant,
  type ElementNode,
  isElementNode,
  isTextNode,
  type Path,
} from '../types';
import {
  enclosingBlock,
  matchingAncestor,
  replaceWrapNode,
  resolveWrapTarget,
  spliceAndRemapSelection,
} from './resolve';

/** Unwraps matching wrapper elements around their children in a transaction. */
export const nodesUnwrap = (
  tx: Transaction,
  opts?: TxPathOpts & {
    readonly match?: (node: Descendant, path: Path) => boolean;
    readonly split?: boolean;
  }
): boolean => {
  const draft = getTxDraft(tx);
  if (opts?.at !== undefined && !Array.isArray(opts.at)) return false;
  const effectiveOpts = resolveVerbOpts(tx, draft, opts) as
    | typeof opts
    | typeof HIDDEN_VIEW_SEL;
  if (effectiveOpts === HIDDEN_VIEW_SEL) return false;
  const intercepted = runVerbInterceptor(draft, nodesUnwrap, [
    draft.txHandle,
    effectiveOpts,
  ]);
  if (intercepted !== NOT_INTERCEPTED) return Boolean(intercepted);
  if (effectiveOpts?.split && !effectiveOpts.at) {
    const hit = resolveWrapTarget(draft, effectiveOpts);
    if (!hit) return false;
    const [at, target, targetRoot] = hit;
    if (
      !isElementNode(target) ||
      (effectiveOpts.match && !effectiveOpts.match(target, at))
    ) {
      return false;
    }
    const sel = matchingTextSelection(draft, effectiveOpts.root, targetRoot);
    if (sel) {
      const [startPt, endPt] = orderRangePoints(sel.anchor, sel.focus);
      const startIdx = pathIsAncestor(at, startPt.path)
        ? startPt.path[at.length]
        : 0;
      const endIdx = pathIsAncestor(at, endPt.path)
        ? endPt.path[at.length]
        : target.children.length - 1;
      if (startIdx > 0 || endIdx < target.children.length - 1) {
        const before = target.children.slice(0, startIdx);
        const middle = target.children.slice(startIdx, endIdx + 1);
        const after = target.children.slice(endIdx + 1);
        const [parentPath, idx] = rawParentAndIndex(at);
        const beforeCount = before.length ? 1 : 0;
        spliceAndRemapSelection(
          draft,
          parentPath,
          idx,
          1,
          [
            ...(before.length
              ? [{ ...cloneValue(target), children: cloneValue(before) }]
              : []),
            ...cloneValue(middle),
            ...(after.length
              ? [{ ...cloneValue(target), children: cloneValue(after) }]
              : []),
          ],
          targetRoot,
          (p) => pathIsAncestor(at, p),
          (p) => {
            const ci = p[at.length];
            const tail = p.slice(at.length + 1);
            return ci < startIdx
              ? [...parentPath, idx, ci, ...tail]
              : ci <= endIdx
                ? [...parentPath, idx + beforeCount + ci - startIdx, ...tail]
                : [
                    ...parentPath,
                    idx + beforeCount + middle.length,
                    ci - endIdx - 1,
                    ...tail,
                  ];
          }
        );
        return true;
      }
    }
  }
  return replaceWrapNode(
    draft,
    effectiveOpts,
    (target, at) =>
      isElementNode(target) &&
      (!effectiveOpts?.match || effectiveOpts.match(target, at))
        ? cloneValue(target.children)
        : null,
    pathIsAncestor,
    (at, parentPath, idx, p) => [
      ...parentPath,
      idx + p[at.length],
      ...p.slice(at.length + 1),
    ]
  );
};

/** Wraps matching nodes inside a new wrapper element in a transaction. */
export const nodesWrap = (
  tx: Transaction,
  wrapper: ElementNode,
  opts?: TxPathOpts & {
    readonly match?: (node: Descendant, path: Path) => boolean;
    readonly replace?: boolean;
    readonly split?: boolean;
  }
): boolean => {
  const draft = getTxDraft(tx);
  if (opts?.at !== undefined && !Array.isArray(opts.at)) return false;
  const effectiveOpts = resolveVerbOpts(tx, draft, opts) as
    | typeof opts
    | typeof HIDDEN_VIEW_SEL;
  if (effectiveOpts === HIDDEN_VIEW_SEL) return false;
  const intercepted = runVerbInterceptor(draft, nodesWrap, [
    draft.txHandle,
    wrapper,
    effectiveOpts,
  ]);
  if (intercepted !== NOT_INTERCEPTED) return Boolean(intercepted);
  const rawTx = draft.txHandle;
  const targetRoot = !effectiveOpts?.at
    ? resolveTxTarget(draft, effectiveOpts?.root, undefined)
    : INVALID_ROOT;
  const getSel = () =>
    targetRoot === INVALID_ROOT
      ? null
      : matchingTextSelection(draft, effectiveOpts?.root, targetRoot);

  if (
    !effectiveOpts?.at &&
    effectiveOpts?.split &&
    draft.activeSchema.isInline(wrapper.type)
  ) {
    const selectedRange = () => {
      const sel = getSel();
      if (!sel || !isRangeExpanded(sel.anchor, sel.focus)) return null;
      const [startPt, endPt] = orderRangePoints(sel.anchor, sel.focus);
      const startPath = mintRawPath(startPt.path);
      const endPath = mintRawPath(endPt.path);
      const blockPath = enclosingBlock(
        draft,
        startPath,
        targetRoot as string | undefined
      );
      return pathCompare(
        blockPath,
        enclosingBlock(draft, endPath, targetRoot as string | undefined)
      ) === 0
        ? { blockPath, endPath, endPt, sel, startPath, startPt }
        : null;
    };
    let range = selectedRange();
    if (!range) return false;
    const root = targetRoot as string | undefined;
    if (effectiveOpts.replace) {
      for (const p of [...nodesEntries(rawTx, { at: range.sel, root })]
        .filter(([n]) => isElementNode(n) && n.type === wrapper.type)
        .map(([, entryPath]) => entryPath)
        .sort((a, b) => pathCompare(b, a))) {
        nodesUnwrap(rawTx, { at: p, root });
      }
      range = selectedRange();
      if (!range) return false;
    }
    const { blockPath, endPath, endPt, startPath, startPt } = range;
    const sameLeaf = pathEquals(startPath, endPath);
    const [parentPath, initFirst] = rawParentAndIndex(startPath);
    if (
      !sameLeaf &&
      (startPath.length !== blockPath.length + 1 ||
        endPath.length !== blockPath.length + 1)
    ) {
      return false;
    }
    const startLeaf = getNode(draft, startPath, root);
    const endLeaf = sameLeaf ? startLeaf : getNode(draft, endPath, root);
    if (!isTextNode(startLeaf) || !isTextNode(endLeaf)) return false;
    let firstIdx = initFirst;
    let lastIdx = endPath.at(-1) ?? 0;
    const endSplit = endPt.offset > 0 && endPt.offset < endLeaf.text.length;
    if (endSplit) splitLeaf(draft, endPath, endPt.offset, root);
    else if (endPt.offset === 0) lastIdx -= 1;
    const startLen =
      sameLeaf && endSplit ? endPt.offset : startLeaf.text.length;
    if (startPt.offset > 0 && startPt.offset < startLen) {
      splitLeaf(draft, startPath, startPt.offset, root);
      firstIdx += 1;
      lastIdx += 1;
    } else if (!sameLeaf && startPt.offset >= startLen && startLen > 0) {
      firstIdx += 1;
    }
    const parentNode =
      firstIdx <= lastIdx ? getNode(draft, parentPath, root) : null;
    if (!isElementNode(parentNode)) return false;
    const sliceChildren = parentNode.children.slice(firstIdx, lastIdx + 1);
    if (!sliceChildren.every(isTextNode)) return false;
    const replacement: Descendant[] = [];
    if (!firstIdx || !isTextNode(parentNode.children[firstIdx - 1])) {
      replacement.push({ text: '' });
    }
    const wrappedPath = rawChild(parentPath, firstIdx + replacement.length);
    replacement.push({
      ...cloneValue(wrapper),
      children: cloneValue(sliceChildren),
    });
    if (!isTextNode(parentNode.children[lastIdx + 1])) {
      replacement.push({ text: '' });
    }
    removeNodes(draft, parentPath, firstIdx, lastIdx - firstIdx + 1, root);
    insertNodes(draft, parentPath, firstIdx, replacement, root);
    const wrapStart = findEdgeTextPoint(draft, wrappedPath, false, root);
    const wrapEnd =
      wrapStart && findEdgeTextPoint(draft, wrappedPath, true, root);
    if (wrapStart && wrapEnd) {
      setSelection(draft, {
        anchor: wrapStart,
        focus: wrapEnd,
        kind: 'text',
        ...optRoot(root),
      });
    }
    return true;
  }

  const sel = getSel();
  if (sel?.anchor.path.length && sel.focus.path.length) {
    const [startPt, endPt] = orderRangePoints(sel.anchor, sel.focus);
    const match = effectiveOpts?.match;
    const root = targetRoot as string | undefined;
    const startRaw = mintRawPath(startPt.path);
    const endRaw = mintRawPath(endPt.path);
    const first: RawPath | undefined = match
      ? matchingAncestor(draft, startRaw, root, match)?.[0]
      : startRaw;
    const last: RawPath | undefined = match
      ? matchingAncestor(draft, endRaw, root, match)?.[0]
      : endRaw;
    if (first && last) {
      const depth = commonPathLength(first, last);
      const startIdx = first[depth];
      const endIdx = last[depth];
      if (
        startIdx >= 0 &&
        startIdx < endIdx &&
        (!match || (depth === first.length - 1 && depth === last.length - 1))
      ) {
        const parentPath = rawSlice(first, 0, depth);
        const span = childrenAt(draft, parentPath, root).slice(
          startIdx,
          endIdx + 1
        );
        if (
          match ||
          (span.length > 1 &&
            (!depth ||
              span.every(
                (n) => isElementNode(n) && !draft.activeSchema.isInline(n.type)
              )))
        ) {
          const wrappedNode = {
            ...cloneValue(wrapper),
            children: cloneValue(span),
          };
          if (!canInsertNodesAt(draft, parentPath, [wrappedNode], root)) {
            return false;
          }
          spliceAndRemapSelection(
            draft,
            parentPath,
            startIdx,
            endIdx - startIdx + 1,
            [wrappedNode],
            root,
            (p) =>
              pathStartsWith(p, parentPath) &&
              p.length > parentPath.length &&
              p[parentPath.length] >= startIdx &&
              p[parentPath.length] <= endIdx,
            (p) => [
              ...parentPath,
              startIdx,
              p[parentPath.length] - startIdx,
              ...p.slice(parentPath.length + 1),
            ]
          );
          return true;
        }
      }
    }
  }
  return replaceWrapNode(
    draft,
    effectiveOpts,
    (target) => [{ ...cloneValue(wrapper), children: [cloneValue(target)] }],
    (at, p) => pathStartsWith(p, at),
    (at, _parentPath, _idx, p) => [...at, 0, ...p.slice(at.length)]
  );
};
