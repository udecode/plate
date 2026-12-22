import { findInTxDraft } from '../node-index';
import { enclosingBlockPath, findAncestor } from '../node-query';
import { isNumber, isObj, isString } from '../plugin-utils';
import {
  makeRawPoint,
  mintRawPath,
  RAW_ROOT_PATH,
  rawChild,
  rawParent,
  rawParentAndIndex,
  type RawPath,
  rawSlice,
} from '../scope-coords';
import { explicitRootOf } from '../selection-root';
import { normalizeRoot } from '../step-validate';
import { getNodeAtDoc } from '../steps';
import {
  INVALID_ROOT,
  isPointLike,
  isRangeLike,
  orderRangePoints,
} from '../tx-delete';
import {
  canInsertNodesAt,
  findEdgeTextPoint,
  getNode,
  insertNodes,
  matchingTextSelection,
  removeNodes,
  resolveTxTarget,
} from '../tx-operations';
import { setCollapsedSelection, setSelection } from '../tx-selection';
import type { TxDraft, TxPathOpts } from '../tx-types';
import { optRoot } from '../tx-utils';
import {
  type Descendant,
  isElementNode,
  isTextNode,
  type Path,
  type Point,
} from '../types';

export const resolveLocationPath = (
  draft: TxDraft,
  at: unknown,
  explicitRoot?: string
): { readonly path: RawPath; readonly root?: string } | null => {
  if (Array.isArray(at)) {
    return {
      path: mintRawPath(at as Path),
      ...optRoot(normalizeRoot(explicitRoot)),
    };
  }
  if (isString(at) || isNumber(at)) {
    const hit = findInTxDraft(draft, at, explicitRoot);
    return hit
      ? {
          path: mintRawPath(hit.entry[1]),
          ...optRoot(normalizeRoot(hit.root ?? explicitRoot)),
        }
      : null;
  }
  if (!isObj(at)) return null;
  if (isString(at.id) && !('children' in at)) {
    return resolveLocationPath(
      draft,
      at.id,
      explicitRoot ?? explicitRootOf(at)
    );
  }
  const path = Array.isArray(at.path)
    ? (at.path as Path)
    : isObj(at.anchor) && Array.isArray(at.anchor.path)
      ? (at.anchor.path as Path)
      : null;
  const resolvedRoot = normalizeRoot(explicitRoot ?? explicitRootOf(at));
  if (path) {
    return { path: mintRawPath(path), ...optRoot(resolvedRoot) };
  }
  const hit =
    'children' in at || 'text' in at
      ? findInTxDraft(draft, at, explicitRoot)
      : undefined;
  return hit
    ? {
        path: mintRawPath(hit.entry[1]),
        ...optRoot(normalizeRoot(hit.root ?? explicitRoot)),
      }
    : null;
};

export const selectBlockStart = (
  draft: TxDraft,
  path: RawPath,
  root?: string
) =>
  setCollapsedSelection(
    draft,
    findEdgeTextPoint(draft, path, false, root) ??
      makeRawPoint(rawChild(path, 0), 0, root),
    root
  );

export const resolveActiveTextPoint = (
  draft: TxDraft,
  at?: Path | Point | import('../types').Selection | null,
  root?: string,
  hasExplicitRoot = false
): {
  readonly offset: number;
  readonly path: RawPath;
  readonly root?: string;
} | null => {
  const normRoot = normalizeRoot(root);
  const optR = hasExplicitRoot ? (normRoot ?? 'main') : undefined;
  if (isRangeLike(at) || isPointLike(at)) {
    const r = resolveTxTarget(draft, optR, at);
    if (r === INVALID_ROOT) return null;
    const pt = isRangeLike(at) ? at.anchor : at;
    return {
      offset: pt.offset,
      path: mintRawPath(pt.path),
      root: r,
    };
  }
  const sel =
    !Array.isArray(at) && matchingTextSelection(draft, optR, normRoot);
  if (sel) {
    const [start] = orderRangePoints(sel.anchor, sel.focus);
    const effRoot = hasExplicitRoot ? normRoot : normalizeRoot(sel.root);
    return {
      offset: start.offset,
      path: mintRawPath(start.path),
      root: effRoot,
    };
  }
  const lastPt = findEdgeTextPoint(
    draft,
    Array.isArray(at) ? mintRawPath(at) : RAW_ROOT_PATH,
    true,
    normRoot
  );
  return lastPt
    ? { offset: lastPt.offset, path: lastPt.path, root: normRoot }
    : null;
};

export const matchingAncestor = (
  draft: TxDraft,
  path: RawPath,
  root: string | undefined,
  match: (node: Descendant, path: Path) => boolean,
  minLen = 1
): readonly [RawPath, Descendant, string | undefined] | null => {
  const hit = findAncestor(
    (p, r) => getNodeAtDoc(draft.curValue, p, normalizeRoot(r)),
    path,
    root,
    null,
    match,
    path.length - 1,
    minLen
  );
  return hit ? [rawSlice(path, 0, hit[1].length), hit[0], root] : null;
};

export const enclosingBlock = (
  draft: TxDraft,
  path: RawPath,
  root?: string
): RawPath => {
  const found = enclosingBlockPath(
    (p, r) => getNodeAtDoc(draft.curValue, p, normalizeRoot(r)),
    draft.activeSchema,
    path,
    root
  );
  return rawSlice(path, 0, found.length);
};

export const nodeSelectionAt = (draft: TxDraft, at: unknown) =>
  at === undefined && draft.curSel?.kind === 'node'
    ? draft.curSel
    : isObj(at) &&
        !Array.isArray(at) &&
        at.kind === 'node' &&
        Array.isArray(at.paths)
      ? (at as { readonly paths: readonly Path[]; readonly root?: string })
      : null;

export const resolveNodeTarget = (
  draft: TxDraft,
  at: unknown,
  root?: string
): { readonly path: RawPath; readonly root?: string } | null => {
  const loc = resolveLocationPath(draft, at ?? draft.curSel, root);
  return loc &&
    at === undefined &&
    loc.path.length > 1 &&
    isTextNode(getNode(draft, loc.path, loc.root))
    ? { path: rawParent(loc.path), root: loc.root }
    : loc;
};

export const resolveWrapTarget = (
  draft: TxDraft,
  opts?: {
    readonly at?: Path;
    readonly match?: (node: Descendant, path: Path) => boolean;
    readonly root?: string;
  }
): readonly [RawPath, Descendant, string | undefined] | null => {
  const targetRoot = resolveTxTarget(draft, opts?.root, opts?.at);
  if (targetRoot === INVALID_ROOT) return null;
  if (opts?.at) {
    const rawAt = mintRawPath(opts.at);
    const target = rawAt.length ? getNode(draft, rawAt, targetRoot) : null;
    return target ? [rawAt, target, targetRoot] : null;
  }
  const sel = matchingTextSelection(draft, opts?.root, targetRoot);
  if (!sel?.anchor.path.length) return null;
  const anchorPath = mintRawPath(sel.anchor.path);
  if (opts?.match) {
    return matchingAncestor(draft, anchorPath, targetRoot, opts.match);
  }
  const at = rawSlice(anchorPath, 0, 1);
  const target = getNode(draft, at, targetRoot);
  return target ? [at, target, targetRoot] : null;
};

export const spliceAndRemapSelection = (
  draft: TxDraft,
  parentPath: RawPath,
  idx: number,
  removeCount: number,
  replacement: readonly Descendant[],
  targetRoot: string | undefined,
  matches: (path: Path) => boolean,
  remapPath: (path: Path) => Path
): void => {
  const prevSel = draft.curSel;
  removeNodes(draft, parentPath, idx, removeCount, targetRoot);
  if (replacement.length) {
    insertNodes(draft, parentPath, idx, replacement, targetRoot);
  }
  if (
    draft.curSel === null &&
    prevSel?.kind === 'text' &&
    normalizeRoot(prevSel.root) === targetRoot &&
    matches(prevSel.anchor.path) &&
    matches(prevSel.focus.path)
  ) {
    setSelection(draft, {
      anchor: {
        offset: prevSel.anchor.offset,
        path: remapPath(prevSel.anchor.path),
      },
      focus: {
        offset: prevSel.focus.offset,
        path: remapPath(prevSel.focus.path),
      },
      kind: 'text',
      ...optRoot(targetRoot),
    });
  }
};

const checkWrapReplacement = (
  draft: TxDraft,
  at: RawPath,
  replacement: readonly Descendant[] | null,
  targetRoot?: string
) => {
  const slot =
    at.length === 1 && (!targetRoot || targetRoot === 'main')
      ? draft.activeSchema.rootConstraint?.prefix[at[0]]
      : undefined;
  if (
    replacement === null ||
    (slot &&
      (replacement.length !== 1 ||
        !isElementNode(replacement[0]) ||
        replacement[0].type !== slot.type))
  ) {
    return false;
  }
  return (
    !replacement.length ||
    canInsertNodesAt(draft, rawParent(at), replacement, targetRoot)
  );
};

export const replaceWrapNode = (
  draft: TxDraft,
  opts:
    | (TxPathOpts & {
        readonly match?: (node: Descendant, path: Path) => boolean;
        readonly replace?: boolean;
        readonly split?: boolean;
      })
    | undefined,
  buildNext: (target: Descendant, at: RawPath) => readonly Descendant[] | null,
  matchSel: (at: RawPath, p: Path) => boolean,
  remapSel: (at: RawPath, parentPath: RawPath, idx: number, p: Path) => Path
): boolean => {
  const hit = resolveWrapTarget(draft, opts);
  if (!hit) return false;
  const [at, target, targetRoot] = hit;
  const replacement = buildNext(target, at);
  if (
    !replacement ||
    !checkWrapReplacement(draft, at, replacement, targetRoot)
  ) {
    return false;
  }
  const [parentPath, idx] = rawParentAndIndex(at);
  spliceAndRemapSelection(
    draft,
    parentPath,
    idx,
    1,
    replacement,
    targetRoot,
    (p) => matchSel(at, p),
    (p) => remapSel(at, parentPath, idx, p)
  );
  return true;
};
