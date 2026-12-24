import { getNodeAt } from '../clone';
import {
  getTxScope,
  HIDDEN_VIEW_SEL,
  mintRawPath,
  rawParentAndIndex,
  resolveVerbOpts,
} from '../scope-coords';
import { explicitRootOf } from '../selection-root';
import { normalizeRoot } from '../step-validate';
import { isPointLike, isRangeLike } from '../tx-delete';
import {
  getTxDraft,
  NOT_INTERCEPTED,
  runVerbInterceptor,
} from '../tx-internal';
import { getNode } from '../tx-operations';
import type { Transaction } from '../tx-types';
import { optRoot } from '../tx-utils';
import { isElementNode, isTextNode, type Path, type Point } from '../types';

/** Splits matching nodes at the target location or current selection in a transaction. */
export const nodesSplit = (
  tx: Transaction,
  opts?: {
    readonly always?: boolean;
    readonly at?: any;
    readonly match?: (node: any, path: Path) => boolean;
    readonly position?: number;
    readonly props?: Readonly<Record<string, unknown>>;
    readonly root?: string;
  }
) => {
  const draft = getTxDraft(tx);
  const scope = getTxScope(tx);
  if (
    opts?.at !== undefined &&
    !Array.isArray(opts.at) &&
    !isPointLike(opts.at) &&
    !isRangeLike(opts.at)
  ) {
    return;
  }
  const resolved = resolveVerbOpts(tx, draft, opts);
  if (resolved === HIDDEN_VIEW_SEL) return;
  let effectiveOpts = resolved;
  if (
    scope?.isProjected &&
    Array.isArray(opts?.at) &&
    typeof opts?.position === 'number'
  ) {
    const viewNode = getNodeAt(
      scope.getViewChildren(scope.resolveRoot(opts.root)),
      opts.at
    );
    if (isElementNode(viewNode)) {
      const rawParent = scope.toRawPath(opts.at, 'node', opts.root);
      const rawChild = scope.toRawPath(
        [...opts.at, opts.position],
        'insert',
        opts.root
      );
      effectiveOpts = {
        ...effectiveOpts,
        at: rawParent,
        position: rawChild.at(-1) ?? opts.position,
      };
    } else {
      const pt = scope.toRawTextPoint(opts.at, opts.position, opts.root, 0);
      effectiveOpts = {
        ...effectiveOpts,
        at: pt.path,
        position: pt.offset,
      };
    }
  }
  const intercepted = runVerbInterceptor(draft, nodesSplit, [
    draft.txHandle,
    effectiveOpts,
  ]);
  if (intercepted !== NOT_INTERCEPTED) return;
  const rawTx = draft.txHandle;
  const rawAt = effectiveOpts?.at;
  const pt: (Point & { readonly root?: string }) | null = isPointLike(rawAt)
    ? rawAt
    : isRangeLike(rawAt)
      ? { ...rawAt.anchor, ...optRoot(explicitRootOf(rawAt)) }
      : rawAt === undefined && draft.curSel?.kind === 'text'
        ? { ...draft.curSel.anchor, ...optRoot(draft.curSel.root) }
        : null;
  if (pt && pt.path.length >= 2) {
    const splitRoot = normalizeRoot(effectiveOpts?.root ?? pt.root);
    const rawPtPath = mintRawPath(pt.path);
    const [blockPath, leafIdx] = rawParentAndIndex(rawPtPath);
    const leaf = getNode(draft, rawPtPath, splitRoot);
    if (isTextNode(leaf)) {
      if (pt.offset > 0 && pt.offset < leaf.text.length) {
        rawTx.splitNode(rawPtPath, pt.offset, undefined, splitRoot);
        return;
      }
      const blockNode = getNode(draft, blockPath, splitRoot);
      const childCount = isElementNode(blockNode)
        ? blockNode.children.length
        : 1;
      const trailingEmptyAfterEl =
        pt.offset === 0 &&
        !leaf.text.length &&
        leafIdx > 0 &&
        leafIdx === childCount - 1 &&
        isElementNode(blockNode) &&
        isElementNode(blockNode.children[leafIdx - 1]);
      const splitPos =
        pt.offset === 0 && !trailingEmptyAfterEl ? leafIdx : leafIdx + 1;
      if (splitPos >= childCount || splitPos <= 0) {
        const [parentPath, blockIdx] = rawParentAndIndex(blockPath);
        rawTx.insertNodes(
          parentPath,
          blockIdx + (splitPos >= childCount ? 1 : 0),
          [
            {
              children: [{ text: '' }],
              type: isElementNode(blockNode) ? blockNode.type : 'paragraph',
            },
          ],
          splitRoot
        );
      } else rawTx.splitNode(blockPath, splitPos, undefined, splitRoot);
      return;
    }
  }
  if (Array.isArray(rawAt)) {
    rawTx.splitNode(
      rawAt as Path,
      effectiveOpts?.position ?? 0,
      effectiveOpts?.props,
      effectiveOpts?.root
    );
  }
};
