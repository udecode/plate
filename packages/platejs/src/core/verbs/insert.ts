import { isInline } from '../repair';
import {
  getTxScope,
  mintRawPath,
  RAW_ROOT_PATH,
  rawChild,
  rawParent,
  rawParentAndIndex,
  type RawPath,
} from '../scope-coords';
import {
  deleteExpandedTextRange,
  INVALID_ROOT,
  isPointLike,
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
  getNode,
  getRootChildren,
  matchingTextSelection,
  resolveTxTarget,
} from '../tx-operations';
import { selectEdge } from '../tx-selection';
import type { Transaction, TxDraft } from '../tx-types';
import {
  type Descendant,
  isElementNode,
  isTextNode,
  type Point,
} from '../types';
import { resolveLocationPath } from './resolve';
import { sliceDelete } from './slice';
import { beginSuggestion, insertInlineAtPoint } from './text-helpers';

export const collapseExpandedRange = (
  tx: Transaction,
  draft: TxDraft,
  sel: {
    readonly anchor: Point;
    readonly focus: Point;
    readonly root?: string;
  },
  root: string | undefined,
  proposing: boolean
): Point | null => {
  if (proposing) {
    sliceDelete(draft.txHandle, { at: { ...sel, kind: 'text', root } });
    const collapsed = draft.txHandle.selection();
    return collapsed?.kind === 'text' ? collapsed.anchor : null;
  }
  return deleteExpandedTextRange(draft, sel.anchor, sel.focus, root);
};

/** Inserts nodes at a target path, point, range, or current selection in a transaction. */
export const nodesInsert = (
  tx: Transaction,
  nodes: Descendant | readonly Descendant[],
  opts?: {
    readonly at?: any;
    readonly root?: string;
    readonly select?: boolean;
    readonly split?: unknown;
  }
) => {
  const draft = getTxDraft(tx);
  const scope = getTxScope(tx);
  let inputNodes = nodes;
  let effectiveOpts = opts;
  if (scope) {
    if (scope.isProjected && scope.hasInsertProjection) {
      let nextOpts = opts;
      if (nextOpts?.at === undefined && !scope.getViewSelection()) {
        nextOpts = {
          ...nextOpts,
          at: [scope.getViewChildren(scope.resolveRoot(nextOpts?.root)).length],
        };
      }
      if (!Array.isArray(nextOpts?.at) || nextOpts.at.length === 1) {
        inputNodes = Array.isArray(nodes)
          ? nodes.map(scope.prepareInsertBlock)
          : scope.prepareInsertBlock(nodes as Descendant);
      }
      effectiveOpts = scope.toRawOpts(nextOpts, true);
    } else {
      effectiveOpts = scope.toRawOpts(opts, true);
    }
    if (
      scope.isProjected &&
      opts?.at === undefined &&
      !scope.hasInsertProjection &&
      draft.curSel !== null &&
      !scope.getViewSelection()
    ) {
      return;
    }
  }
  const intercepted = runVerbInterceptor(draft, nodesInsert, [
    draft.txHandle,
    inputNodes,
    effectiveOpts,
  ]);
  if (intercepted !== NOT_INTERCEPTED) return;
  const rawTx = draft.txHandle;
  const list = Array.isArray(inputNodes) ? inputNodes : [inputNodes];
  const targetRoot = resolveTxTarget(
    draft,
    effectiveOpts?.root,
    effectiveOpts?.at
  );
  if (targetRoot === INVALID_ROOT || !list.length) return;
  const isPointInput = isPointLike(effectiveOpts?.at);
  const sel = matchingTextSelection(draft, effectiveOpts?.root, targetRoot);
  const isImplicitTextSel = effectiveOpts?.at === undefined && sel !== null;
  const loc =
    effectiveOpts?.at !== undefined
      ? resolveLocationPath(draft, effectiveOpts.at, targetRoot)
      : sel
        ? { path: mintRawPath(sel.anchor.path), root: targetRoot }
        : {
            path: rawChild(
              RAW_ROOT_PATH,
              getRootChildren(draft, targetRoot).length
            ),
            root: targetRoot,
          };
  if (!loc?.path.length) return;
  const insertAt = (parent: RawPath, index: number) => {
    rawTx.insertNodes(parent, index, list, loc.root);
    if (effectiveOpts?.select) {
      selectEdge(draft, rawChild(parent, index + list.length - 1), loc.root);
    }
  };
  const insertingBlock = list.some(
    (n) => isElementNode(n) && !draft.activeSchema.isInline(n.type)
  );
  if (
    (isPointInput || isImplicitTextSel) &&
    insertingBlock &&
    loc.path.length >= 2
  ) {
    let at: RawPath = loc.path;
    let hoisted = false;
    const schema = draft.activeSchema;
    while (at.length > 1) {
      const parentPath = rawParent(at);
      const parent = getNode(draft, parentPath, loc.root);
      if (
        !isElementNode(parent) ||
        (!parent.children.some(isTextNode) &&
          schema.isBlockContent(parent.type) &&
          !list.some(
            (n) =>
              isElementNode(n) && !schema.allowsElementType(parent.type, n.type)
          ))
      ) {
        break;
      }
      at = parentPath;
      hoisted = true;
    }
    const [parentPath, blockIdx] = rawParentAndIndex(at);
    const ptOffset = isPointInput
      ? ((effectiveOpts?.at as { readonly offset?: number } | undefined)
          ?.offset ?? 0)
      : sel?.kind === 'text'
        ? sel.anchor.offset
        : 0;
    if (
      isPointInput &&
      at.length === loc.path.length - 1 &&
      isTextNode(getNode(draft, loc.path, loc.root)) &&
      canInsertNodesAt(draft, parentPath, list, loc.root)
    ) {
      rawTx.splitNode(loc.path, ptOffset, undefined, loc.root);
      insertAt(parentPath, blockIdx + 1);
      return;
    }
    insertAt(
      parentPath,
      hoisted && ptOffset === 0 ? blockIdx : blockIdx + (hoisted ? 1 : 0)
    );
    return;
  }
  if (
    (isImplicitTextSel || isPointInput) &&
    !insertingBlock &&
    list.some(isInline.bind(null, draft))
  ) {
    const start = isPointInput
      ? {
          offset:
            (effectiveOpts?.at as { readonly offset?: number } | undefined)
              ?.offset ?? 0,
          path: loc.path,
          ...(targetRoot !== undefined ? { root: targetRoot } : {}),
        }
      : sel
        ? orderRangePoints(sel.anchor, sel.focus)[0]
        : null;
    if (
      !start ||
      !canInsertNodesAt(
        draft,
        rawParent(mintRawPath(start.path)),
        list,
        targetRoot
      )
    ) {
      return;
    }
    let pt: Point = start;
    if (isImplicitTextSel && sel && isRangeExpanded(sel.anchor, sel.focus)) {
      const collapsed = collapseExpandedRange(
        rawTx,
        draft,
        sel,
        targetRoot,
        beginSuggestion(draft)
      );
      if (!collapsed) return;
      pt = collapsed;
    }
    insertInlineAtPoint(draft, pt, list, targetRoot, {
      ...effectiveOpts,
      explicitPoint: isPointInput,
    });
    return;
  }
  const [parentPath, index] = rawParentAndIndex(loc.path);
  insertAt(parentPath, index);
};
