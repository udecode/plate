import { isNumber, isObj, isString } from '../plugin-utils';
import {
  getTxScope,
  resolveScopeOpts,
  resolveScopeRoot,
  resolveScopeTextPoint,
} from '../scope-coords';
import { normalizeRoot } from '../step-validate';
import {
  deleteExpandedTextRange,
  INVALID_ROOT,
  isRangeExpanded,
  isRangeLike,
} from '../tx-delete';
import {
  draftNode,
  getTxDraft,
  NOT_INTERCEPTED,
  runVerbInterceptor,
  spliceRawText,
} from '../tx-internal';
import {
  getDefaultBlockType,
  matchingTextSelection,
  resolveTxTarget,
} from '../tx-operations';
import { setCollapsedSelection } from '../tx-selection';
import type { Transaction, TxDraft } from '../tx-types';
import { extractLeafMarks, insertTextLeaf } from '../tx-utils';
import {
  isElementNode,
  isTextNode,
  type Path,
  type Point,
  type Selection,
} from '../types';
import { resolveActiveTextPoint } from './resolve';
import { sliceReplace } from './slice';
import { rootTextLength } from './text-helpers';

const hasVoidAnc = (draft: TxDraft, path: Path, root?: string): boolean => {
  for (let len = 1; len <= path.length; len += 1) {
    const node = draftNode(draft, path.slice(0, len), root);
    if (isElementNode(node) && draft.activeSchema.isVoid(node.type)) {
      return true;
    }
  }
  return false;
};

export const insertTextAtSelection = (
  draft: TxDraft,
  input: string,
  opts?: {
    readonly at?: Path | Point | Selection | null;
    readonly root?: string;
  }
): void => {
  let text = input;
  if (text.length === 0) return;
  const rawTx = draft.txHandle;
  const activeStoredMarks = draft.curStoredMarks;
  const rawOptRoot = opts?.root;
  const hasOptRoot = rawOptRoot !== undefined;
  const targetRoot = resolveTxTarget(draft, rawOptRoot, opts?.at);
  if (targetRoot === INVALID_ROOT) return;
  const sel = matchingTextSelection(draft, rawOptRoot, targetRoot);

  let collapsedAfterDelete: Point | null = null;
  const rangeToDelete = isRangeLike(opts?.at)
    ? opts.at
    : !opts?.at && sel
      ? sel
      : null;
  if (
    rangeToDelete &&
    isRangeExpanded(rangeToDelete.anchor, rangeToDelete.focus)
  ) {
    if (
      hasVoidAnc(draft, rangeToDelete.anchor.path, targetRoot) ||
      hasVoidAnc(draft, rangeToDelete.focus.path, targetRoot)
    ) {
      return;
    }
    collapsedAfterDelete = deleteExpandedTextRange(
      draft,
      rangeToDelete.anchor,
      rangeToDelete.focus,
      targetRoot
    );
    if (!collapsedAfterDelete) return;
  }

  if (
    Array.isArray(opts?.at) &&
    opts.at.length > 0 &&
    hasVoidAnc(draft, opts.at, targetRoot)
  ) {
    return;
  }

  if (draft.params.maxLength !== undefined) {
    const used = rootTextLength(draft, targetRoot);
    text = text.slice(0, Math.max(0, draft.params.maxLength - used));
    if (!text) return;
  }
  if (
    opts?.at === undefined &&
    draft.curSel?.kind === 'node' &&
    normalizeRoot(draft.curSel.root ?? undefined) === targetRoot
  ) {
    if (
      draft.curSel.paths.some((path) => {
        const node = draftNode(draft, path, targetRoot);
        return (
          isElementNode(node) &&
          node.childRoots &&
          draft.activeSchema.isVoid(node.type)
        );
      })
    ) {
      return;
    }
    const type = getDefaultBlockType(draft);
    sliceReplace(rawTx, {
      content: [{ type, children: [{ text, ...activeStoredMarks }] }],
    });
    return;
  }
  const pt = collapsedAfterDelete
    ? {
        offset: collapsedAfterDelete.offset,
        path: collapsedAfterDelete.path,
        root: targetRoot,
      }
    : resolveActiveTextPoint(
        draft,
        opts?.at,
        targetRoot,
        hasOptRoot || opts?.at !== undefined
      );
  if (pt) {
    if (hasVoidAnc(draft, pt.path, pt.root)) return;
    const leaf = collapsedAfterDelete
      ? draftNode(draft, pt.path, pt.root)
      : null;
    const inserted = insertTextLeaf(
      rawTx,
      pt,
      text,
      activeStoredMarks ?? (isTextNode(leaf) ? extractLeafMarks(leaf) : null),
      pt.root
    );
    if (!inserted) return;
    if (activeStoredMarks !== null) draft.curStoredMarks = null;
    if (!opts?.at && sel) setCollapsedSelection(draft, inserted.point, pt.root);
    if (inserted.keepMarks) draft.curStoredMarks = inserted.keepMarks;
  } else if (
    opts?.at === undefined ||
    (Array.isArray(opts.at) && opts.at.length === 0)
  ) {
    const nextLeaf = {
      text,
      ...(activeStoredMarks && extractLeafMarks(activeStoredMarks)),
    };
    if (activeStoredMarks) draft.curStoredMarks = null;
    rawTx.insertNodes(
      [],
      0,
      [{ children: [nextLeaf], type: 'paragraph' }],
      targetRoot
    );
  }
};

/** Scope-aware free verb for text insertion (supports string + opts or positional `(path, offset, text)`). */
export const textInsert = (
  tx: Transaction,
  textOrPath: string | Path,
  offsetOrOpts?: number | { readonly at?: any; readonly root?: string },
  text?: string,
  root?: string
): void => {
  const draft = getTxDraft(tx);
  if (Array.isArray(textOrPath)) {
    if (!isString(text) || !text.length) return;
    const normRoot = resolveScopeRoot(tx, root);
    const rawPt = resolveScopeTextPoint(
      tx,
      textOrPath,
      isNumber(offsetOrOpts) ? offsetOrOpts : 0,
      root,
      0
    );
    spliceRawText(draft, rawPt, text, normRoot);
    return;
  }
  const str = textOrPath as string;
  const scope = getTxScope(tx);
  const rawOpts = isObj(offsetOrOpts)
    ? resolveScopeOpts(tx, offsetOrOpts as Record<string, unknown>)
    : scope?.defaultRoot
      ? ({ root: scope.defaultRoot } as Record<string, unknown>)
      : undefined;
  if (
    scope?.isProjected &&
    !(isObj(offsetOrOpts) && offsetOrOpts.at !== undefined) &&
    !scope.getViewSelection() &&
    draft.curSel !== null
  ) {
    return;
  }
  const intercepted = runVerbInterceptor(draft, textInsert, [
    draft.txHandle,
    str,
    rawOpts,
    text,
    resolveScopeRoot(tx, root),
  ]);
  if (intercepted !== NOT_INTERCEPTED) return;
  insertTextAtSelection(draft, str, rawOpts);
};
