import {
  cloneValue,
  pathCompare as cmpP,
  pathStartsWith as startsP,
} from './clone';
import * as U from './plugin-utils';
import type { CompiledSchema } from './schema';
import { nodeText } from './tree';
import { findInListDir, isRangeLike } from './tx-delete';
import { optRoot } from './tx-utils';
import {
  type Descendant,
  type ElementNode,
  isElementNode as isEl,
  isTextNode as isTxt,
  type Path,
  type Point,
  type TextNode,
} from './types';

type N = Descendant;
type E = ElementNode;
type Txt = TextNode;
type P = Path;
type Pt = Point;
type GetNode = (p: P, r?: string) => N | null;
type Bounds = readonly [P, P] | null;
const { isArray } = Array;

export const collectNodeText = (n: N | null | undefined): string =>
  n ? nodeText(n) : '';

export function queryBounds(at: unknown): Bounds {
  if (isRangeLike(at)) {
    const { path: a } = at.anchor;
    const { path: b } = at.focus;
    return cmpP(a, b) <= 0 ? [a, b] : [b, a];
  }
  return U.isObj(at) && isArray(at.path) ? [at.path, at.path] : null;
}

export const intersectsRange = (p: P, b: Bounds): boolean =>
  !b || startsP(b[0], p) || (cmpP(b[0], p) <= 0 && cmpP(p, b[1]) <= 0);

export function extractFilterNodeTypes(
  spec: unknown
): ReadonlySet<string> | null {
  if (spec == null) return null;
  const out = new Set<string>();
  for (const x of isArray(spec) ? spec : [spec]) {
    if (U.isString(x)) out.add(x);
    else if (U.isObj(x)) {
      const h = U.asObject(x.handle) ?? U.asObject(x.base);
      const s = U.asObject(h?.spec) ?? U.asObject(x.spec);
      const bag = (k: 'node' | 'schema') =>
        (U.asObject(x[k]) ?? U.asObject(h?.[k]) ?? U.asObject(s?.[k]))?.type;
      const t =
        U.nonEmptyString(bag('schema')) ??
        U.nonEmptyString(bag('node')) ??
        U.nonEmptyString(h?.key ?? x.key ?? h?.name ?? x.name);
      if (t) out.add(t);
    }
  }
  return out;
}

export function findAncestor(
  get: GetNode,
  path: P,
  root: string | undefined,
  types: ReadonlySet<string> | null,
  match?: (n: E, p: P) => boolean,
  start = path.length - 1,
  min = 1
) {
  for (let len = start; len >= min; len -= 1) {
    const at = path.slice(0, len);
    const n = get(at, root);
    if (isEl(n) && (!types || types.has(n.type)) && (!match || match(n, at))) {
      return [n, at] as const;
    }
  }
  return undefined;
}

export const enclosingBlockPath = (
  get: GetNode,
  s: CompiledSchema,
  leaf: P,
  r?: string
): P =>
  findAncestor(
    get,
    leaf,
    r,
    null,
    (n) => !s.isInline(n.type),
    leaf.length - 1,
    2
  )?.[1] ?? leaf.slice(0, 1);

export const isEmptyNode = (
  n: N | null | undefined,
  isVoid: (n: E) => boolean
): boolean =>
  isTxt(n)
    ? !n.text
    : isEl(n) && !isVoid(n) && n.children.every((c) => isEmptyNode(c, isVoid));

export function findEdgeTextPointIn(
  get: GetNode,
  getRoot: (r?: string) => readonly N[],
  target: P,
  last: boolean,
  root?: string,
  skipVoid?: (n: E) => boolean,
  ptRoot: string | null | undefined = root
): Pt | null {
  const walkList = (list: readonly N[], pre: P): Pt | null =>
    findInListDir(list, last, (n, i) => walk(n, [...pre, i]));
  const walk = (n: N, path: P): Pt | null =>
    isTxt(n)
      ? {
          offset: last ? n.text.length : 0,
          path,
          ...optRoot(ptRoot ?? undefined),
        }
      : skipVoid?.(n)
        ? null
        : walkList(n.children, path);
  if (!target.length) return walkList(getRoot(root), []);
  const node = get(target, root);
  return node ? walk(node, target) : null;
}

type WalkOpts = {
  readonly bounds?: Bounds;
  readonly match?: (n: N, p: P) => boolean;
  readonly onVisit?: (chk: boolean) => void;
  readonly scopePath?: P | null;
  readonly types?: ReadonlySet<string> | null;
};

export function* walkNodeEntries(
  getAt: (p: P) => N | null,
  count: number,
  getBlock: (i: number) => N | undefined,
  o?: WalkOpts
): IterableIterator<readonly [N, P]> {
  const {
    bounds = null,
    match,
    onVisit,
    scopePath = null,
    types = null,
  } = o ?? {};
  function* visit(n: N, p: P, chk: boolean): IterableIterator<readonly [N, P]> {
    onVisit?.(chk);
    if (
      chk &&
      bounds &&
      !intersectsRange(p, bounds) &&
      !startsP(p, bounds[1])
    ) {
      return;
    }
    if ((!types || (isEl(n) && types.has(n.type))) && (!match || match(n, p))) {
      yield [n, p] as const;
    }
    if (
      isEl(n) &&
      !(
        chk &&
        bounds &&
        p.length >= bounds[1].length &&
        cmpP(p, bounds[1]) >= 0
      )
    ) {
      for (let i = 0; i < n.children.length; i += 1) {
        yield* visit(n.children[i], [...p, i], chk);
      }
    }
  }
  if (scopePath?.length) {
    const t = getAt(scopePath);
    if (t) yield* visit(t, [...scopePath], false);
    return;
  }
  const from = bounds?.[0].length ? Math.max(0, bounds[0][0]) : 0;
  const to = bounds?.[1].length ? Math.min(count - 1, bounds[1][0]) : count - 1;
  for (let i = from; i <= to; i += 1) {
    const b = getBlock(i);
    if (b) yield* visit(b, [i], Boolean(bounds));
  }
}

type StepOpts = {
  readonly advanceAcrossLeaves: boolean;
  readonly clampAtBoundary?: boolean;
  readonly enclosingBlock: (p: P) => P;
  readonly findNextLeaf: (p: P) => readonly [Txt, P, boolean] | null;
  readonly getNode: (p: P) => N | null;
  readonly stepOffset: (t: string, off: number) => number;
};

export function stepTextPoint(
  origin: Pt,
  dist: number,
  rev: boolean,
  o: StepOpts
): Pt | null {
  let cur: Pt = { offset: origin.offset, path: origin.path };
  for (let s = 0; s < dist; s += 1) {
    const leaf = o.getNode(cur.path);
    if (!isTxt(leaf)) return o.clampAtBoundary ? cur : null;
    if (rev ? cur.offset > 0 : cur.offset < leaf.text.length) {
      cur = { offset: o.stepOffset(leaf.text, cur.offset), path: cur.path };
      continue;
    }
    const adj = o.findNextLeaf(cur.path);
    if (!adj) return o.clampAtBoundary ? cur : null;
    const [aLeaf, aPath, crossed] = adj;
    const edge = rev ? aLeaf.text.length : 0;
    const same =
      o.advanceAcrossLeaves &&
      !crossed &&
      aLeaf.text.length > 0 &&
      !cmpP(o.enclosingBlock(cur.path), o.enclosingBlock(aPath));
    cur = { offset: same ? o.stepOffset(aLeaf.text, edge) : edge, path: aPath };
  }
  return cur;
}

type FitOpts = {
  readonly coalesceInline?: (l: readonly N[]) => N[];
  readonly createWrapper?: (t: string, ch: N[]) => readonly N[];
  readonly isInline?: (n: E) => boolean;
  readonly recurseAllowed?: boolean;
};

export function fitNodesToParent(
  s: CompiledSchema,
  nodes: readonly N[],
  parentType: string,
  o?: FitOpts
): N[] {
  const rec = o?.recurseAllowed !== false;
  const isInl = o?.isInline ?? ((n: E) => s.isInline(n.type));
  const fit = (list: readonly N[], target: string): N[] => {
    const out: N[] = [];
    const pend: N[] = [];
    const flush = () => {
      if (!pend.length) return;
      const items = o?.coalesceInline
        ? o.coalesceInline(pend.splice(0))
        : pend.splice(0);
      if (o?.createWrapper) {
        out.push(...o.createWrapper(target, items));
        return;
      }
      const w = s.createDefaultChild(target);
      out.push(...(isEl(w) ? [{ ...cloneValue(w), children: items }] : items));
    };
    const allowTxt = !o?.createWrapper && s.allowsElementType(target, 'text');
    const expBlk =
      Boolean(o?.createWrapper) || (!allowTxt && s.isBlockContent(target));
    for (const n of list) {
      const leaf = isTxt(n);
      const allow = leaf ? allowTxt : s.allowsElementType(target, n.type);
      if (leaf || isInl(n)) {
        const c =
          leaf || !rec
            ? cloneValue(n)
            : { ...cloneValue(n), children: fit(n.children, n.type) };
        if (!o?.createWrapper && allow) out.push(c);
        else if (expBlk) pend.push(c);
      } else {
        flush();
        if (allow) {
          out.push(
            rec
              ? {
                  ...cloneValue(n),
                  children: s.isVoid(n.type)
                    ? cloneValue(n.children)
                    : fit(n.children, n.type),
                }
              : cloneValue(n)
          );
        } else out.push(...fit(n.children, target));
      }
    }
    flush();
    return out;
  };
  return fit(nodes, parentType);
}

export function findFirstRangeLeaf(
  entries: Iterable<readonly [N, P]>,
  start: Pt,
  end: Pt,
  accept?: (n: Txt, p: P) => boolean
): Txt | null {
  for (const [n, p] of entries) {
    if (!isTxt(n)) continue;
    const cs = cmpP(p, start.path);
    const ce = cmpP(p, end.path);
    if (
      cs < 0 ||
      ce > 0 ||
      (!cs && n.text.length && start.offset >= n.text.length) ||
      (!ce && !end.offset) ||
      (accept && !accept(n, p))
    ) {
      continue;
    }
    return n;
  }
  return null;
}
