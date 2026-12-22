import { getNodeAt } from '../clone';
import {
  extractFilterNodeTypes,
  findAncestor,
  findEdgeTextPointIn,
} from '../node-query';
import {
  getTxScope,
  resolveScopeRoot,
  type TxScopeResolver,
} from '../scope-coords';
import { normalizeRoot } from '../step-validate';
import { getNodeAtDoc } from '../steps';
import { INVALID_ROOT, isPointLike, isRangeLike } from '../tx-delete';
import { getTxDraft } from '../tx-internal';
import {
  findEdgeTextPoint,
  matchingTextSelection,
  resolveTxTarget,
} from '../tx-operations';
import type { Transaction, TxDraft } from '../tx-types';
import { optRoot, parentAndIndex } from '../tx-utils';
import {
  type Descendant,
  type ElementNode,
  isTextNode,
  type NodeKey,
  type Path,
  type Point,
  type Selection,
} from '../types';
import { resolveLocationPath } from './resolve';

export type NodesMatchOpts = {
  readonly at?: any;
  readonly match?: (node: Descendant, path: Path) => boolean;
  readonly root?: string;
  readonly type?: unknown;
};

const readTxNode = (
  draft: TxDraft,
  proj: TxScopeResolver | null,
  p: Path,
  r?: string
) =>
  proj
    ? getNodeAt(proj.getViewChildren(r), p)
    : getNodeAtDoc(draft.curValue, p, normalizeRoot(r));

const txCtx = (tx: Transaction) => {
  const scope = getTxScope(tx);
  return [getTxDraft(tx), scope, scope?.isProjected ? scope : null] as const;
};

const atPathOf = (rawAt: unknown, fallbackSel?: Selection | null): Path =>
  Array.isArray(rawAt)
    ? rawAt
    : isRangeLike(rawAt)
      ? rawAt.anchor.path
      : isPointLike(rawAt)
        ? rawAt.path
        : rawAt === undefined && fallbackSel?.kind === 'text'
          ? fallbackSel.anchor.path
          : [];

export const nodesAbove = (tx: Transaction, opts?: NodesMatchOpts) => {
  const [draft, scope, proj] = txCtx(tx);
  const rawAt = opts?.at;
  const types = extractFilterNodeTypes(opts?.type);
  const match = opts?.match as
    | ((node: ElementNode, path: Path) => boolean)
    | undefined;
  if (proj) {
    const at = atPathOf(rawAt, proj.getViewSelection());
    return findAncestor(
      (p, r) => readTxNode(draft, proj, p, r),
      at,
      proj.resolveRoot(opts?.root),
      types,
      match,
      at.length
    );
  }
  const optRootArg = scope ? scope.resolveRoot(opts?.root) : opts?.root;
  const targetRoot = resolveTxTarget(draft, optRootArg, rawAt);
  if (targetRoot === INVALID_ROOT) return undefined;
  const at = atPathOf(
    rawAt,
    rawAt === undefined
      ? matchingTextSelection(draft, optRootArg, targetRoot)
      : null
  );
  return findAncestor(
    (p, r) => getNodeAtDoc(draft.curValue, p, normalizeRoot(r)),
    at,
    targetRoot,
    types,
    match
  );
};

type PointTarget = Path | Descendant | NodeKey | string;

const siblingPoint = (
  tx: Transaction,
  before: boolean,
  target: PointTarget,
  root?: string
): Point | null => {
  const [draft, , proj] = txCtx(tx);
  let locPath: Path | null = null;
  let normRoot: string | undefined;
  if (proj) {
    const nr = proj.resolveRoot(root);
    if (Array.isArray(target)) {
      locPath = target;
      normRoot = nr;
    } else {
      const hit = proj.findViewEntry(target, nr, true);
      if (hit) {
        locPath = hit[1];
        normRoot = hit[2];
      }
    }
  } else {
    const effRoot = resolveScopeRoot(tx, root);
    const loc = resolveLocationPath(draft, target, effRoot);
    if (loc) {
      locPath = loc.path;
      normRoot = normalizeRoot(loc.root ?? effRoot);
    }
  }
  if (!locPath?.length) return null;
  const [parent, index] = parentAndIndex(locPath);
  if (before && !index) return null;
  const path = [...parent, index + (before ? -1 : 1)];
  const node = readTxNode(draft, proj, path, normRoot);
  return isTextNode(node)
    ? { offset: before ? node.text.length : 0, path, ...optRoot(normRoot) }
    : before
      ? proj
        ? findEdgeTextPointIn(
            (p, rr) => readTxNode(draft, proj, p, rr),
            (rr) => proj.getViewChildren(rr),
            path,
            true,
            normRoot
          )
        : findEdgeTextPoint(draft, path as any, true, normRoot)
      : null;
};

export const pointsAfter = (tx: Transaction, t: PointTarget, r?: string) =>
  siblingPoint(tx, false, t, r);
export const pointsBefore = (tx: Transaction, t: PointTarget, r?: string) =>
  siblingPoint(tx, true, t, r);
