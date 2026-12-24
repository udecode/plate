import {
  assertSafeObjectKey,
  cloneValue,
  getNodeAt,
  isSafeObjectKey,
  pathCompare,
  pathIsAncestor,
} from '../clone';
import type { Editor } from '../editor-types';
import { findEdgeTextPointIn } from '../node-query';
import { asObject, isString, nonEmptyString } from '../plugin-utils';
import { readStateOf } from '../reader';
import { getTxScope } from '../scope-coords';
import { resolveSelectionRoot, trySelectionRoot } from '../selection-root';
import { normalizeRoot } from '../step-validate';
import { getTxDraft as draftOf, isTxIntercepted } from '../tx-internal';
import {
  assertOpen,
  createRoot,
  deleteRoot,
  getNode,
  setNodeProps,
} from '../tx-operations';
import { setSelection } from '../tx-selection';
import type { Transaction } from '../tx-types';
import { readRootSafe as readR, visitAllRootRefs } from '../tx-utils';
import {
  type Descendant,
  type DocumentValue,
  type NodeKey,
  type Path,
  type Point,
  isElementNode,
} from '../types';
import { resolveLocationPath } from './resolve';
import { copyWithRoots } from './slice-helpers';
import { diffChildList } from './value';

export interface ChildRootOwner {
  readonly childRoot: string;
  readonly ownerPath: Path;
  readonly ownerRoot: string;
  readonly slot?: string;
}

/** Creates a named content root with initial children in a transaction. */
export const rootsCreate = (
  tx: Transaction,
  name: string,
  kids?: readonly any[]
) => {
  const d = draftOf(tx);
  if (isTxIntercepted(d)) {
    d.txHandle.createRoot(name, kids);
    return;
  }
  createRoot(d, name, kids);
};
/** Deletes a named content root in a transaction. */
export const rootsDelete = (tx: Transaction, name: string) => {
  const d = draftOf(tx);
  if (isTxIntercepted(d)) {
    d.txHandle.deleteRoot(name);
    return;
  }
  deleteRoot(d, name);
};

/** Forks a named content root into a new root key in a transaction. */
export function rootsFork(
  tx: Transaction,
  newRoot: string,
  o: Readonly<{
    at: Path | Descendant | NodeKey | string;
    root?: string;
    slot: string;
  }>
) {
  const scope = getTxScope(tx);
  const mapped = scope ? (scope.toRawOpts(o) as typeof o) : o;
  const d = draftOf(tx);
  assertOpen(d);
  assertSafeObjectKey(newRoot, 'root name');
  if (newRoot === 'main' || readR(d.curValue.roots, newRoot) !== undefined) {
    throw new Error(`Root "${newRoot}" exists`);
  }
  const loc = resolveLocationPath(d, mapped.at, normalizeRoot(mapped.root));
  const oNode = loc ? getNode(d, loc.path, loc.root) : null;
  if (!loc || !isElementNode(oNode)) {
    throw new Error(`Invalid target for root slot "${mapped.slot}"`);
  }
  const cr = asObject(oNode.childRoots) as Record<string, string> | undefined;
  const oldR =
    cr && Object.hasOwn(cr, mapped.slot) ? cr[mapped.slot] : undefined;
  if (!isString(oldR) || !isSafeObjectKey(oldR)) {
    throw new Error(`No root in slot "${mapped.slot}"`);
  }
  const src = readR(d.curValue.roots, oldR);
  if (src === undefined) throw new Error(`Missing root "${oldR}"`);
  let seen = false;
  const shared = visitAllRootRefs(
    d.curValue.children,
    d.curValue.roots,
    (ref, n, s, or) => {
      if (ref !== oldR) return false;
      if (seen || n !== oNode || s !== mapped.slot || or !== loc.root) {
        return true;
      }
      seen = true;
      return false;
    }
  );
  const remap = new Map([[oldR, newRoot]]);
  const prev = d.curSel;
  createRoot(
    d,
    newRoot,
    shared ? copyWithRoots(d, src, remap) : cloneValue(src as Descendant[])
  );
  setNodeProps(
    d,
    loc.path,
    { childRoots: { ...cr, [mapped.slot]: newRoot } },
    loc.root
  );
  if (!shared) deleteRoot(d, oldR);
  const fc = (
    d.params.editor as
      | { __focusedContentRootCopy?: Record<string, any> | null }
      | undefined
  )?.__focusedContentRootCopy;
  if (shared && fc) {
    const cR = normalizeRoot(fc.ownerRoot);
    const p = fc.ownerPath;
    const sameP =
      Array.isArray(p) &&
      (pathIsAncestor(loc.path, p) ||
        (!pathCompare(p, loc.path) && (!fc.slot || fc.slot === mapped.slot)));
    if (!(cR === loc.root && sameP) && !(cR !== undefined && remap.has(cR))) {
      return;
    }
  }
  if (!prev || prev.kind === 'record') return;
  const multi = prev.kind === 'multi-range';
  const r0 = multi
    ? trySelectionRoot(prev.ranges[0])
    : prev.kind === 'text'
      ? trySelectionRoot(prev)
      : undefined;
  const selR = normalizeRoot(prev.root ?? r0);
  const root = selR && remap.get(selR);
  if (!root) return;
  const rm = (r: { anchor: Point; focus: Point }) => ({
    anchor: { ...r.anchor, root },
    focus: { ...r.focus, root },
  });
  if (multi) {
    try {
      if (
        !prev.ranges.some(
          (r) => normalizeRoot(resolveSelectionRoot(r) ?? prev.root) !== selR
        )
      ) {
        setSelection(d, { ...prev, ranges: prev.ranges.map(rm), root });
      }
    } catch {
      // ignore mixed-root multi-range
    }
  } else if (prev.kind === 'text') {
    setSelection(d, { ...prev, ...rm(prev), root });
  } else if (prev.kind === 'node' || prev.kind === 'grid') {
    setSelection(d, { ...prev, root });
  }
}

/** Replaces the children of a named content root in a transaction. */
export const rootsReplace = (
  tx: Transaction,
  name: string,
  kids: DocumentValue | readonly any[]
) => {
  const d = draftOf(tx);
  const next = Array.isArray(kids) ? kids : (kids as DocumentValue).children;
  const cur = readR(d.curValue.roots, name);
  if (cur === undefined) d.txHandle.createRoot(name, next);
  else if (cur !== next) {
    diffChildList(d, [], (i) => cur[i], cur.length, next, name, true);
  }
};

function scanRefs(
  n: Descendant | null | undefined,
  tgt?: string
): string | null {
  if (!isElementNode(n)) return null;
  const rec = n as Record<string, unknown>;
  for (const f of ['childRoots', 'contentRoots'] as const) {
    for (const [slot, val] of Object.entries(asObject(rec[f]) ?? {})) {
      if (tgt !== undefined ? val === tgt : nonEmptyString(val)) {
        return tgt !== undefined ? slot : (val as string);
      }
    }
  }
  return tgt !== undefined
    ? rec.childRoot === tgt
      ? 'default'
      : null
    : (nonEmptyString(rec.childRoot) ?? null);
}

export const elementReferencesChildRoot = (
  n: Descendant | null | undefined,
  t: string
) => scanRefs(n, t);
export const getFirstChildRootOfElement = (n: Descendant) => scanRefs(n);

const boundaryPoint = (
  e: Editor,
  path: Path,
  r: string | undefined,
  edge: 'end' | 'start'
) => {
  const { doc } = readStateOf(e);
  const childrenOf = (root?: string) =>
    !root || root === 'main' ? doc.children : (readR(doc.roots, root) ?? []);
  return findEdgeTextPointIn(
    (p, root) => getNodeAt(childrenOf(root), p),
    childrenOf,
    path,
    edge === 'end',
    r
  );
};

export const getRootBoundaryPointInEditor = (
  e: Editor,
  k: string,
  edge: 'end' | 'start'
) => boundaryPoint(e, [], k === 'main' ? undefined : k, edge);

export const getBlockBoundaryPointInEditor = (
  e: Editor,
  i: number,
  r: string | undefined,
  edge: 'end' | 'start'
) => boundaryPoint(e, [i], r, edge);

export function findChildRootOwner(
  e: Editor,
  ck: string
): ChildRootOwner | null {
  const val = readStateOf(e).doc;
  const scan = (
    ns: readonly Descendant[],
    ownerRoot: string,
    pre: Path
  ): ChildRootOwner | null => {
    for (let i = 0; i < ns.length; i += 1) {
      const n = ns[i];
      if (!isElementNode(n)) continue;
      const p = [...pre, i];
      const slot = scanRefs(n, ck);
      if (slot !== null) {
        return { childRoot: ck, ownerPath: p, ownerRoot, slot };
      }
      const hit = scan(n.children, ownerRoot, p);
      if (hit) return hit;
    }
    return null;
  };
  for (const [rk, ns] of [
    ['main', val.children] as const,
    ...Object.entries(val.roots ?? {}),
  ]) {
    const hit = rk !== ck && Array.isArray(ns) ? scan(ns, rk, []) : null;
    if (hit) return hit;
  }
  return null;
}
