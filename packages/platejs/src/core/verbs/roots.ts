import type { Editor } from '../editor-types';
import { findEdgeTextPointIn } from '../node-query';
import { asObject, nonEmptyString } from '../plugin-utils';
import { getRichRuntimeHelpers } from '../service-registry';
import { getTxDraft as draftOf } from '../tx';
import { createRoot, deleteRoot } from '../tx-operations';
import type { Transaction, TxDraft } from '../tx-types';
import { readRootSafe as readR } from '../tx-utils';
import {
  type Descendant,
  type DocumentValue,
  type NodeKey,
  type Path,
  isElementNode,
} from '../types';
import { diffChildList } from './text';

export interface ChildRootOwner {
  readonly childRoot: string;
  readonly ownerPath: Path;
  readonly ownerRoot: string;
  readonly slot?: string;
}

export function applyCopyPropertyPolicies(
  d: TxDraft,
  list: readonly Descendant[]
): Descendant[] {
  const fn = d.activeSchema.hasPropertyValidators
    ? getRichRuntimeHelpers()?.applyCopyPropertyPolicies
    : undefined;
  return fn ? fn(d, list) : (list as Descendant[]);
}

export const rootsCreate = (
  tx: Transaction,
  name: string,
  kids?: readonly Descendant[]
) => createRoot(draftOf(tx), name, kids);
export const rootsDelete = (tx: Transaction, name: string) =>
  deleteRoot(draftOf(tx), name);

export function rootsFork(
  tx: Transaction,
  newRoot: string,
  o: Readonly<{
    at: Path | Descendant | NodeKey | string;
    root?: string;
    slot: string;
  }>
) {
  const fn = getRichRuntimeHelpers()?.rootsFork;
  if (fn) fn(tx, newRoot, o);
  else throw new Error(`No root in slot "${o.slot}"`);
}

export const rootsReplace = (
  tx: Transaction,
  name: string,
  kids: DocumentValue | readonly Descendant[]
) => {
  const d = draftOf(tx);
  const next = Array.isArray(kids) ? kids : (kids as DocumentValue).children;
  const cur = readR(d.curValue.roots, name);
  if (cur === undefined) tx.createRoot(name, next);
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

export const getRootBoundaryPointInEditor = (
  e: Editor,
  k: string,
  edge: 'end' | 'start'
) =>
  findEdgeTextPointIn(
    e.read.node,
    e.read.children,
    [],
    edge === 'end',
    k === 'main' ? undefined : k,
    undefined,
    undefined
  );

export const getBlockBoundaryPointInEditor = (
  e: Editor,
  i: number,
  r: string | undefined,
  edge: 'end' | 'start'
) =>
  findEdgeTextPointIn(
    () => e.read.blockAt(i, r),
    e.read.children,
    [i],
    edge === 'end',
    r,
    undefined,
    undefined
  );

export function findChildRootOwner(
  e: Editor,
  ck: string
): ChildRootOwner | null {
  const val = e.read.value();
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
