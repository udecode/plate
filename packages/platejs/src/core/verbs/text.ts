import { hasSameLeafMarks, sameValue } from '../clone';
import { isNumber, isObj, isString } from '../plugin-utils';
import {
  getTxScope,
  resolveScopeOpts,
  resolveScopeRoot,
  resolveScopeTextPoint,
} from '../scope-coords';
import { normalizeRoot } from '../step-validate';
import { INVALID_ROOT, isRangeExpanded, isRangeLike } from '../tx-delete';
import {
  draftNode,
  getTxDraft,
  isTxIntercepted,
  spliceRawText,
} from '../tx-internal';
import {
  getDefaultBlockType,
  matchingTextSelection,
  resolveTxTarget,
} from '../tx-operations';
import { setCollapsedSelection } from '../tx-selection';
import type { Transaction, TxDraft } from '../tx-types';
import {
  diffRecordMaps,
  extractLeafMarks,
  optRoot,
  parentAndIndex,
} from '../tx-utils';
import {
  isElementNode,
  isTextNode,
  type Path,
  type Point,
  type Selection,
  type TextNode,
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
    collapsedAfterDelete = draft.operations.deleteExpandedTextRange(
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
    const leaf = draftNode(draft, pt.path, pt.root);
    if (!isTextNode(leaf)) return;
    const safeOffset = Math.max(0, Math.min(pt.offset, leaf.text.length));
    const isNonInclusiveMark = (key: string): boolean => {
      const prop = draft.activeSchema.property?.({ key, placement: 'text' }) as
        | { readonly lifecycle?: { readonly inclusive?: boolean } }
        | undefined;
      return prop?.lifecycle?.inclusive === false;
    };
    const finishInsertion = (path: Path, offset: number) => {
      if (activeStoredMarks !== null) draft.curStoredMarks = null;
      if (!opts?.at && sel) {
        setCollapsedSelection(
          draft,
          { offset: offset + text.length, path },
          pt.root
        );
      }
    };
    const spliceAndFinish = (
      offset: number,
      keepMarks?: Readonly<Record<string, unknown>> | null
    ) => {
      const keep = Boolean(
        keepMarks &&
        safeOffset === leaf.text.length &&
        Object.keys(keepMarks).some(isNonInclusiveMark)
      );
      rawTx.pushStep({
        insert: text,
        kind: 'spliceText',
        offset,
        path: pt.path,
        removed: '',
        ...optRoot(pt.root),
      });
      finishInsertion(pt.path, offset);
      if (keep && keepMarks) draft.curStoredMarks = { ...keepMarks };
    };
    if (activeStoredMarks !== null) {
      const nextMarks = extractLeafMarks(activeStoredMarks);
      const leafMarks = extractLeafMarks(leaf);
      if (leaf.text.length === 0) {
        const markPatch: Record<string, unknown> = {};
        diffRecordMaps(
          leafMarks,
          nextMarks,
          (k) => {
            markPatch[k] = undefined;
          },
          (k, v) => {
            markPatch[k] = v;
          }
        );
        if (Object.keys(markPatch).length > 0) {
          rawTx.setLeafMarks(pt.path, markPatch, pt.root);
        }
      }
      if (!leaf.text.length || sameValue(leafMarks, nextMarks)) {
        spliceAndFinish(
          leaf.text.length ? safeOffset : 0,
          leaf.text.length ? nextMarks : null
        );
        return;
      }
      const [parentPath, leafIdx] = parentAndIndex(pt.path);
      if (safeOffset > 0 && safeOffset < leaf.text.length) {
        rawTx.splitLeaf(pt.path, safeOffset, pt.root);
      }
      const insertIdx = safeOffset > 0 ? leafIdx + 1 : leafIdx;
      rawTx.insertNodes(
        parentPath,
        insertIdx,
        [{ ...nextMarks, text }],
        pt.root
      );
      finishInsertion([...parentPath, insertIdx], 0);
      return;
    }
    if (
      !collapsedAfterDelete &&
      leaf.text.length > 0 &&
      safeOffset === leaf.text.length
    ) {
      const leafMarks = extractLeafMarks(leaf);
      const markKeys = Object.keys(leafMarks);
      const [parentPath, leafIdx] = parentAndIndex(pt.path);
      const nextSibPath: Path = [...parentPath, leafIdx + 1];
      const nextSib = draftNode(draft, nextSibPath, pt.root);
      const nextMarks =
        nextSib && isTextNode(nextSib) ? extractLeafMarks(nextSib) : null;
      const shouldDrop = (k: string) =>
        isNonInclusiveMark(k) &&
        !(nextMarks && sameValue(nextMarks[k], leafMarks[k]));
      if (markKeys.some(shouldDrop)) {
        const keptMarks: Record<string, unknown> = {};
        for (const k of markKeys) {
          if (!shouldDrop(k)) keptMarks[k] = leafMarks[k];
        }
        const targetLeaf: TextNode = { ...keptMarks, text };
        if (
          nextSib &&
          isTextNode(nextSib) &&
          hasSameLeafMarks(targetLeaf, nextSib)
        ) {
          rawTx.pushStep({
            insert: text,
            kind: 'spliceText',
            offset: 0,
            path: nextSibPath,
            removed: '',
            ...optRoot(pt.root),
          });
        } else {
          rawTx.insertNodes(parentPath, leafIdx + 1, [targetLeaf], pt.root);
        }
        finishInsertion(nextSibPath, 0);
        return;
      }
    }
    spliceAndFinish(
      safeOffset,
      collapsedAfterDelete ? extractLeafMarks(leaf) : null
    );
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

/** Low-level raw draft text insertion wired into EditorSurface.insertText. */
export const insertTextRaw = (
  draft: TxDraft,
  path: Path | string,
  offset?:
    | number
    | {
        readonly at?: Path | Point | Selection | null;
        readonly root?: string;
      },
  text?: string,
  root?: string
) => {
  if (isString(path)) {
    insertTextAtSelection(draft, path, isObj(offset) ? offset : undefined);
    return;
  }
  if (!isString(text) || text.length === 0) return;
  (draft.basePushStep ?? draft.txHandle.pushStep)({
    insert: text,
    kind: 'spliceText',
    offset: isNumber(offset) ? offset : 0,
    path,
    removed: '',
    ...optRoot(normalizeRoot(root)),
  });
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
  if (isTxIntercepted(draft, textInsert)) {
    draft.txHandle.text.insert(str, rawOpts, text, resolveScopeRoot(tx, root));
    return;
  }
  insertTextAtSelection(draft, str, rawOpts);
};
