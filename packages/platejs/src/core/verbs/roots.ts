import {
  assertSafeObjectKey as assertKey,
  cloneValue,
  isSafeObjectKey as safeKey,
  pathCompare,
  pathIsAncestor,
} from '../clone';
import type { Editor } from '../editor-types';
import { asObject, isFunction, isString } from '../plugin-utils';
import { resolveSelectionRoot, trySelectionRoot } from '../selection-root';
import { normalizeRoot as normR } from '../step-validate';
import { getTxDraft as draftOf } from '../tx';
import {
  assertOpen,
  createRoot,
  deleteRoot,
  getNode,
  setNodeProps,
} from '../tx-operations';
import type { Transaction, TxDraft } from '../tx-types';
import { readRootSafe as readR, visitAllRootRefs } from '../tx-utils';
import {
  type Descendant,
  type DocumentValue,
  type NodeKey,
  type Path,
  type Point,
  isElementNode,
  isTextNode,
} from '../types';
import { resolveLocationPath } from './nodes';
import { setSelection } from './selection';
import { copyWithRoots } from './slice';
import { diffChildList } from './value';

export interface ChildRootOwner {
  readonly childRoot: string;
  readonly ownerPath: Path;
  readonly ownerRoot: string;
  readonly slot?: string;
}

const pick = (r: Record<string, unknown>, k: string) => {
  const v = asObject(r.value);
  return (
    r[k] ??
    asObject(r.lifecycle)?.[k] ??
    v?.[k] ??
    asObject(v?.opts)?.[k] ??
    asObject(r.opts)?.[k]
  );
};

export function applyCopyPropertyPolicies(
  d: TxDraft,
  list: readonly Descendant[]
): Descendant[] {
  return list.map((node) => {
    if (!isElementNode(node)) return node;
    const copy = { ...node };
    const elDef = d.activeSchema.element(node.type) as
      | { properties?: Record<string, unknown> }
      | undefined;
    const props = elDef?.properties;
    const allKeys = new Set([
      ...Object.keys(props ?? {}),
      ...Object.keys(node),
    ]);
    for (const k of allKeys) {
      if (k === 'type' || k === 'children') continue;
      if (props && Object.hasOwn(props, k)) {
        const rec = asObject(props[k]);
        if (!rec || !safeKey(k) || pick(rec, 'copy') !== 'drop') continue;
        const gen = pick(rec, 'generate');
        if (isFunction(gen)) copy[k] = gen();
        else delete copy[k];
      } else {
        const p = d.activeSchema.property({
          key: k,
          placement: 'element',
          type: node.type,
        });
        if (p?.lifecycle?.copy === 'drop') delete copy[k];
      }
    }
    copy.children = applyCopyPropertyPolicies(d, node.children);
    return copy;
  });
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
  const d = draftOf(tx);
  assertOpen(d);
  assertKey(newRoot, 'root name');
  if (newRoot === 'main' || readR(d.curValue.roots, newRoot) !== undefined) {
    throw new Error(`Root "${newRoot}" exists`);
  }
  const loc = resolveLocationPath(d, o.at, normR(o.root));
  const oNode = loc ? getNode(d, loc.path, loc.root) : null;
  if (!loc || !isElementNode(oNode)) {
    throw new Error(`Invalid target for root slot "${o.slot}"`);
  }
  const cr = asObject(oNode.childRoots) as Record<string, string> | undefined;
  const oldR = cr && Object.hasOwn(cr, o.slot) ? cr[o.slot] : undefined;
  if (!isString(oldR) || !safeKey(oldR)) {
    throw new Error(`No root in slot "${o.slot}"`);
  }
  const src = readR(d.curValue.roots, oldR);
  if (src === undefined) throw new Error(`Missing root "${oldR}"`);
  let seen = false;
  const shared = visitAllRootRefs(
    d.curValue.children,
    d.curValue.roots,
    (ref, n, s, or) => {
      if (ref !== oldR) return false;
      if (seen || n !== oNode || s !== o.slot || or !== loc.root) return true;
      seen = true;
      return false;
    }
  );
  const remap = new Map([[oldR, newRoot]]);
  const prev = d.curSel;
  const kids = shared
    ? copyWithRoots(d, src, remap)
    : cloneValue(src as Descendant[]);
  createRoot(d, newRoot, kids);
  const nextCr = { ...cr, [o.slot]: newRoot };
  setNodeProps(d, loc.path, { childRoots: nextCr }, loc.root);
  if (!shared) deleteRoot(d, oldR);
  const fc = (
    d.params.editor as
      | { __focusedContentRootCopy?: Partial<ChildRootOwner> | null }
      | undefined
  )?.__focusedContentRootCopy;
  if (shared && fc) {
    const cR = normR(fc.ownerRoot);
    const p = fc.ownerPath;
    const sameSlot = !fc.slot || fc.slot === o.slot;
    const sameP =
      Array.isArray(p) &&
      (pathIsAncestor(loc.path, p) || (!pathCompare(p, loc.path) && sameSlot));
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
  const selR = normR(prev.root ?? r0);
  const root = selR && remap.get(selR);
  if (!root) return;
  const rm = (r: { anchor: Point; focus: Point }) => ({
    anchor: { ...r.anchor, root },
    focus: { ...r.focus, root },
  });
  if (multi) {
    try {
      const ok = !prev.ranges.some(
        (r) => normR(resolveSelectionRoot(r) ?? prev.root) !== selR
      );
      if (ok) setSelection(d, { ...prev, ranges: prev.ranges.map(rm), root });
    } catch {
      // ignore mixed-root multi-range
    }
  } else if (prev.kind === 'text') {
    setSelection(d, { ...prev, ...rm(prev), root });
  } else if (prev.kind === 'node' || prev.kind === 'grid') {
    setSelection(d, { ...prev, root });
  }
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
  if (!n || !isElementNode(n)) return null;
  const rec = n as Record<string, unknown>;
  for (const f of ['childRoots', 'contentRoots'] as const) {
    for (const [slot, val] of Object.entries(asObject(rec[f]) ?? {})) {
      if (tgt !== undefined) {
        if (val === tgt) return slot;
      } else if (typeof val === 'string' && val.length) return val;
    }
  }
  if (tgt !== undefined) return rec.childRoot === tgt ? 'default' : null;
  return typeof rec.childRoot === 'string' && rec.childRoot.length
    ? rec.childRoot
    : null;
}

export const elementReferencesChildRoot = (
  n: Descendant | null | undefined,
  t: string
) => scanRefs(n, t);
export const getFirstChildRootOfElement = (n: Descendant) => scanRefs(n);

function leafEdge(
  ns: readonly Descendant[],
  end: boolean,
  pre: Path = []
): Point | null {
  const s = end ? -1 : 1;
  for (let i = end ? ns.length - 1 : 0; end ? i >= 0 : i < ns.length; i += s) {
    const n = ns[i];
    const p = [...pre, i];
    if (isTextNode(n)) return { offset: end ? n.text.length : 0, path: p };
    const hit = isElementNode(n) ? leafEdge(n.children, end, p) : null;
    if (hit) return hit;
  }
  return null;
}

export const getRootBoundaryPointInEditor = (
  e: Editor,
  k: string,
  edge: 'end' | 'start'
) => leafEdge(e.read.children(k === 'main' ? undefined : k), edge === 'end');

export const getBlockBoundaryPointInEditor = (
  e: Editor,
  i: number,
  r: string | undefined,
  edge: 'end' | 'start'
) => {
  const b = e.read.blockAt(i, r);
  if (!b) return null;
  const end = edge === 'end';
  return isElementNode(b)
    ? leafEdge(b.children, end, [i])
    : { offset: end ? b.text.length : 0, path: [i] };
};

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
  const roots: Array<readonly [string, unknown]> = [
    ['main', val.children],
    ...Object.entries(val.roots ?? {}),
  ];
  for (const [rk, ns] of roots) {
    if (rk === ck || !Array.isArray(ns)) continue;
    const hit = scan(ns, rk, []);
    if (hit) return hit;
  }
  return null;
}
