import { getNodeAt, hasSameLeafMarks, pathCompare, sameValue } from '../clone';
import { findEdgeTextPointIn } from '../node-query';
import { isNumber, isObj, isString } from '../plugin-utils';
import {
  getTxScope,
  resolveScopeOpts,
  resolveScopeRoot,
  resolveScopeTextPoint,
} from '../scope-coords';
import { explicitRootOf, trySelectionRoot } from '../selection-root';
import { normalizeRoot } from '../step-validate';
import {
  getRawChildren,
  getTxDraft,
  isTxIntercepted,
  spliceRawText,
} from '../tx-internal';
import type { Transaction, TxDraft } from '../tx-types';
import {
  diffRecordMaps,
  extractLeafMarks,
  optRoot,
  parentAndIndex,
} from '../tx-utils';
import {
  type Descendant,
  isElementNode,
  isTextNode,
  type Path,
  type Point,
  type Selection,
  type TextNode,
} from '../types';
import { rootTextLength } from './text-helpers';

const INVALID_ROOT = Symbol('invalid-root');

const draftNode = (
  draft: TxDraft,
  path: Path,
  root?: string
): Descendant | null => getNodeAt(getRawChildren(draft, root), path);

const isPtLike = (v: unknown): v is Point =>
  isObj(v) && Array.isArray(v.path) && isNumber(v.offset);

const isRngLike = (
  v: unknown
): v is {
  readonly anchor: Point;
  readonly focus: Point;
  readonly root?: string;
} => isObj(v) && isPtLike(v.anchor) && isPtLike(v.focus);

const isExpandedRange = (a: Point, f: Point): boolean =>
  pathCompare(a.path, f.path) !== 0 || a.offset !== f.offset;

const orderPts = (a: Point, b: Point): readonly [Point, Point] => {
  const cmp = pathCompare(a.path, b.path);
  return cmp < 0 || (cmp === 0 && a.offset <= b.offset) ? [a, b] : [b, a];
};

const hasVoidAnc = (draft: TxDraft, path: Path, root?: string): boolean => {
  for (let len = 1; len <= path.length; len += 1) {
    const node = draftNode(draft, path.slice(0, len), root);
    if (isElementNode(node) && draft.activeSchema.isVoid(node.type)) {
      return true;
    }
  }
  return false;
};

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

const defaultBlockType = (draft: TxDraft) =>
  draft.activeSchema.nodes.has('paragraph') ||
  !draft.activeSchema.nodes.has('p')
    ? 'paragraph'
    : 'p';

const resolveTargetRoot = (
  draft: TxDraft,
  rawOptRoot?: string,
  rawAt?: unknown
): string | undefined | typeof INVALID_ROOT => {
  if (isRngLike(rawAt)) {
    const optVal = normalizeRoot(rawOptRoot);
    const outerVal = normalizeRoot(rawAt.root);
    let selRoot: string | undefined;
    try {
      selRoot = normalizeRoot(trySelectionRoot(rawAt));
    } catch {
      return INVALID_ROOT;
    }
    const eff = selRoot ?? optVal;
    return (rawAt.root !== undefined && eff !== outerVal) ||
      (rawOptRoot !== undefined && eff !== optVal)
      ? INVALID_ROOT
      : eff;
  }
  const optVal = normalizeRoot(rawOptRoot);
  const reqRoot = Array.isArray(rawAt) ? undefined : explicitRootOf(rawAt);
  if (reqRoot !== undefined) {
    const atRoot = normalizeRoot(reqRoot);
    return rawOptRoot !== undefined && optVal !== atRoot
      ? INVALID_ROOT
      : atRoot;
  }
  if (rawOptRoot !== undefined) return optVal;
  return rawAt === undefined &&
    (draft.curSel?.kind === 'text' || draft.curSel?.kind === 'node')
    ? normalizeRoot(draft.curSel.root ?? undefined)
    : undefined;
};

const matchTextSel = (
  draft: TxDraft,
  rawOptRoot: string | undefined,
  targetRoot: string | undefined
) =>
  draft.curSel?.kind === 'text' &&
  (rawOptRoot === undefined || targetRoot === normalizeRoot(draft.curSel.root))
    ? draft.curSel
    : null;

const resolveTextPt = (
  draft: TxDraft,
  at?: Path | Point | Selection | null,
  root?: string,
  hasExplicitRoot = false
): {
  readonly offset: number;
  readonly path: Path;
  readonly root?: string;
} | null => {
  const normRoot = normalizeRoot(root);
  const optR = hasExplicitRoot ? (normRoot ?? 'main') : undefined;
  if (isRngLike(at) || isPtLike(at)) {
    const r = resolveTargetRoot(draft, optR, at);
    if (r === INVALID_ROOT) return null;
    const pt = isRngLike(at) ? at.anchor : at;
    return { offset: pt.offset, path: pt.path, root: r };
  }
  const sel = !Array.isArray(at) && matchTextSel(draft, optR, normRoot);
  if (sel) {
    const [start] = orderPts(sel.anchor, sel.focus);
    return {
      offset: start.offset,
      path: start.path,
      root: hasExplicitRoot ? normRoot : normalizeRoot(sel.root),
    };
  }
  const lastPt = edgeTextPt(draft, Array.isArray(at) ? at : [], true, normRoot);
  return lastPt
    ? { offset: lastPt.offset, path: lastPt.path, root: normRoot }
    : null;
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
  const targetRoot = resolveTargetRoot(draft, rawOptRoot, opts?.at);
  if (targetRoot === INVALID_ROOT) return;
  const sel = matchTextSel(draft, rawOptRoot, targetRoot);

  let collapsedAfterDelete: Point | null = null;
  const rangeToDelete = isRngLike(opts?.at)
    ? opts.at
    : !opts?.at && sel
      ? sel
      : null;
  if (
    rangeToDelete &&
    isExpandedRange(rangeToDelete.anchor, rangeToDelete.focus)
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
    const type = defaultBlockType(draft);
    rawTx.slice.replace({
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
    : resolveTextPt(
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
        collapseSel(draft, { offset: offset + text.length, path }, pt.root);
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
export const insertText = (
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
      normRoot,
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
  if (isTxIntercepted(draft, insertText)) {
    draft.txHandle.text.insert(str, rawOpts, text, resolveScopeRoot(tx, root));
    return;
  }
  insertTextAtSelection(draft, str, rawOpts);
};

export { textString } from './text-helpers';
