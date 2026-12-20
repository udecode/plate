import { hasSameLeafMarks, sameValue } from '../clone';
import { collectNodeText, rangeText } from '../node-query';
import { isObj, isNumber, isString, asObject } from '../plugin-utils';
import { explicitRootOf } from '../selection-root';
import { normalizeRoot } from '../step-validate';
import { getTxDraft } from '../tx';
import {
  INVALID_ROOT,
  isPointLike,
  isRangeExpanded,
  isRangeLike,
} from '../tx-delete';
import {
  getNode,
  getRootChildren,
  getDefaultBlockType,
  resolveTxTarget,
  matchingTextSelection,
  pushRootStep,
  insertNodes,
  setLeafMarks,
  splitLeaf,
} from '../tx-operations';
import type { Transaction, TxDraft } from '../tx-types';
import { extractLeafMarks, parentAndIndex } from '../tx-utils';
import {
  type Path,
  type Point,
  type Selection,
  type TextNode,
  isElementNode,
  isTextNode,
} from '../types';
import {
  coversWholeRoot,
  resetWholeRootBlock,
  deleteEmptyInline,
  moveExpandedInlineEdgeDeleteOutside,
  deleteInDirection,
  deletion,
} from './delete';
import { resolveActiveTextPoint } from './nodes';
import { pointsEnd, pointsStart } from './points';
import { setCollapsedSelection } from './selection';
import { sliceReplace } from './slice';

export const rootTextLength = (draft: TxDraft, root?: string) =>
  getRootChildren(draft, root).reduce(
    (sum, node) => sum + collectNodeText(node).length,
    0
  );

export const spliceText = (
  draft: TxDraft,
  path: Path,
  offset: number,
  insert: string,
  root?: string
) =>
  pushRootStep(
    draft,
    { insert, kind: 'spliceText', offset, path, removed: '' },
    root
  );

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
      deletion(draft).hasVoidAncestor(rangeToDelete.anchor.path, targetRoot) ||
      deletion(draft).hasVoidAncestor(rangeToDelete.focus.path, targetRoot)
    ) {
      return;
    }
    collapsedAfterDelete = deletion(draft).deleteExpandedTextRange(
      rangeToDelete.anchor,
      rangeToDelete.focus,
      targetRoot
    );
    if (!collapsedAfterDelete) return;
  }

  if (
    Array.isArray(opts?.at) &&
    opts.at.length > 0 &&
    deletion(draft).hasVoidAncestor(opts.at, targetRoot)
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
        const node = getNode(draft, path, targetRoot);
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
    sliceReplace(draft.txHandle, {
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
    if (deletion(draft).hasVoidAncestor(pt.path, pt.root)) return;
    const leaf = getNode(draft, pt.path, pt.root);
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
    if (activeStoredMarks !== null) {
      const nextMarks = extractLeafMarks(activeStoredMarks);
      const leafMarks = extractLeafMarks(leaf);
      if (leaf.text.length === 0) {
        const markPatch: Record<string, unknown> = {};
        for (const k of Object.keys(leafMarks)) {
          if (!Object.hasOwn(nextMarks, k)) markPatch[k] = undefined;
        }
        for (const [k, v] of Object.entries(nextMarks)) {
          markPatch[k] = v;
        }
        if (Object.keys(markPatch).length > 0) {
          setLeafMarks(draft, pt.path, markPatch, pt.root);
        }
      }
      if (!leaf.text.length || sameValue(leafMarks, nextMarks)) {
        const keepNonInclusive =
          leaf.text.length > 0 &&
          safeOffset === leaf.text.length &&
          Object.keys(nextMarks).some(isNonInclusiveMark);
        const offset = leaf.text.length ? safeOffset : 0;
        spliceText(draft, pt.path, offset, text, pt.root);
        finishInsertion(pt.path, offset);
        if (keepNonInclusive) {
          draft.curStoredMarks = nextMarks;
        }
        return;
      }
      const [parentPath, leafIdx] = parentAndIndex(pt.path);
      let insertIdx = leafIdx;
      if (safeOffset > 0 && safeOffset < leaf.text.length) {
        splitLeaf(draft, pt.path, safeOffset, pt.root);
        insertIdx = leafIdx + 1;
      } else if (safeOffset >= leaf.text.length) {
        insertIdx = leafIdx + 1;
      }
      insertNodes(
        draft,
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
      if (markKeys.some(isNonInclusiveMark)) {
        const keptMarks: Record<string, unknown> = {};
        for (const k of markKeys) {
          if (!isNonInclusiveMark(k)) keptMarks[k] = leafMarks[k];
        }
        const [parentPath, leafIdx] = parentAndIndex(pt.path);
        const nextSibPath: Path = [...parentPath, leafIdx + 1];
        const nextSib = getNode(draft, nextSibPath, pt.root);
        const targetLeaf: TextNode = { ...keptMarks, text };
        if (
          nextSib &&
          isTextNode(nextSib) &&
          hasSameLeafMarks(targetLeaf, nextSib)
        ) {
          spliceText(draft, nextSibPath, 0, text, pt.root);
        } else {
          insertNodes(draft, parentPath, leafIdx + 1, [targetLeaf], pt.root);
        }
        finishInsertion(nextSibPath, 0);
        return;
      }
    }
    const replacedMarks =
      collapsedAfterDelete && safeOffset === leaf.text.length
        ? extractLeafMarks(leaf)
        : null;
    const keepReplacedNonInclusive = Boolean(
      replacedMarks && Object.keys(replacedMarks).some(isNonInclusiveMark)
    );
    spliceText(draft, pt.path, safeOffset, text, pt.root);
    finishInsertion(pt.path, safeOffset);
    if (keepReplacedNonInclusive && replacedMarks) {
      draft.curStoredMarks = replacedMarks;
    }
  } else if (
    opts?.at === undefined ||
    (Array.isArray(opts.at) && opts.at.length === 0)
  ) {
    const nextLeaf = {
      text,
      ...(activeStoredMarks && extractLeafMarks(activeStoredMarks)),
    };
    if (activeStoredMarks) draft.curStoredMarks = null;
    insertNodes(
      draft,
      [],
      0,
      [{ children: [nextLeaf], type: 'paragraph' }],
      targetRoot
    );
  }
};

export const insertText = (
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
  spliceText(
    draft,
    path,
    isNumber(offset) ? offset : 0,
    text,
    normalizeRoot(root)
  );
};

export const textDelete = (
  tx: Transaction,
  pathOrOpts?: Path | Record<string, unknown>,
  offset?: number,
  length?: number,
  root?: string
) => {
  const draft = getTxDraft(tx);
  if (Array.isArray(pathOrOpts)) {
    tx.deleteText(pathOrOpts, offset ?? 0, length ?? 0, root);
    return;
  }
  const opts = asObject(pathOrOpts);
  const at = opts?.at;
  const implicit = at === undefined;
  const rawRoot = explicitRootOf(opts);
  const resolved = resolveTxTarget(draft, rawRoot, at);
  if (resolved === INVALID_ROOT) return;
  const range = implicit
    ? draft.curSel?.kind === 'text'
      ? draft.curSel
      : null
    : isRangeLike(at)
      ? at
      : null;
  if (range) {
    if (implicit && normalizeRoot(range.root) !== resolved) return;
    const { anchor, focus } = range;
    if (isRangeExpanded(anchor, focus)) {
      const whole = coversWholeRoot(draft, anchor, focus, resolved);
      const before = draft.recordedSteps.length;
      const hadSelection = draft.curSel !== null;
      const next = deletion(draft).deleteExpandedTextRange(
        anchor,
        focus,
        resolved,
        opts?.hanging !== true
      );
      if ((implicit || (hadSelection && draft.curSel === null)) && next) {
        setCollapsedSelection(draft, next, resolved);
      }
      if (before === draft.recordedSteps.length) return;
      if (implicit && draft.curSel?.kind === 'text') {
        const adjusted = moveExpandedInlineEdgeDeleteOutside(
          draft,
          anchor,
          focus,
          draft.curSel.anchor,
          resolved
        );
        if (isRangeExpanded(adjusted, draft.curSel.anchor)) {
          setCollapsedSelection(draft, adjusted, resolved);
        }
      }
      if (whole) resetWholeRootBlock(draft, resolved);
      return;
    }
    const distance = opts?.distance;
    if (
      implicit &&
      (!isString(opts?.unit) || opts.unit === 'character') &&
      (!isNumber(distance) || !Number.isFinite(distance) || distance < 2) &&
      deleteEmptyInline(draft, anchor, resolved)
    ) {
      return;
    }
    deletion(draft).deleteAtPoint(anchor, resolved, implicit, opts);
  } else if (isPointLike(at)) {
    deletion(draft).deleteAtPoint(at, resolved, false, opts);
  } else if (Array.isArray(at)) {
    const point =
      opts?.reverse === false
        ? pointsStart(tx, at, resolved)
        : pointsEnd(tx, at, resolved);
    if (point) deletion(draft).deleteAtPoint(point, resolved, false, opts);
  }
};

export const textDeleteBackward = (
  tx: Transaction,
  opts?: {
    readonly distance?: number;
    readonly root?: string;
    readonly unit?: 'character' | 'line' | 'word';
  }
) => {
  const draft = getTxDraft(tx);
  deleteInDirection(draft, true, opts);
};

export const textDeleteForward = (
  tx: Transaction,
  opts?: {
    readonly distance?: number;
    readonly root?: string;
    readonly unit?: 'character' | 'line' | 'word';
  }
) => {
  const draft = getTxDraft(tx);
  deleteInDirection(draft, false, opts);
};

export const textInsert = (
  tx: Transaction,
  textOrPath: string | Path,
  offsetOrOpts?: number | { readonly at?: any; readonly root?: string },
  text?: string,
  root?: string
) => insertText(getTxDraft(tx), textOrPath, offsetOrOpts, text, root);

export const textString = (
  tx: Transaction,
  at?:
    | Path
    | Selection
    | {
        readonly anchor: Point;
        readonly focus: Point;
        readonly root?: string;
      },
  root?: string
): string => {
  const draft = getTxDraft(tx);
  if (Array.isArray(at) && at.length) {
    const n = getNode(draft, at, root);
    return n ? collectNodeText(n) : '';
  }
  if (isRangeLike(at)) {
    const rangeRoot = normalizeRoot(
      root ?? explicitRootOf(at) ?? explicitRootOf(at.anchor)
    );
    return rangeText(
      at,
      rangeRoot,
      getNode.bind(null, draft),
      tx.nodes.entries
    );
  }
  return getRootChildren(draft, root).map(collectNodeText).join('\n');
};
