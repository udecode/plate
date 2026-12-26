import {
  cloneValue,
  type Descendant,
  type DocumentValue,
  isElementNode,
  isSafeObjectKey,
  isTextNode,
  sameValue,
  type Step,
} from '../core';

const optRoot = (r?: string) => (r !== undefined ? { root: r } : {});

export function diffRecord(
  a: Readonly<Record<string, unknown>>,
  b: Readonly<Record<string, unknown>>,
  skipKey?: string
): {
  readonly next: Record<string, unknown>;
  readonly prev: Record<string, unknown>;
} | null {
  const prev: Record<string, unknown> = {};
  const next: Record<string, unknown> = {};
  let diff = false;
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
    if (k === skipKey || sameValue(a[k], b[k])) continue;
    prev[k] = Object.hasOwn(a, k) ? cloneValue(a[k]) : undefined;
    next[k] = Object.hasOwn(b, k) ? cloneValue(b[k]) : undefined;
    diff = true;
  }
  return diff ? { next, prev } : null;
}

function diffChildLists(
  from: readonly Descendant[],
  to: readonly Descendant[],
  path: readonly number[],
  root: string | undefined,
  out: Step[]
): void {
  if (sameValue(from, to)) return;
  const rOpt = optRoot(root);
  if (from.length !== to.length) {
    out.push({
      index: 0,
      insert: cloneValue([...to]),
      kind: 'spliceChildren',
      path: [...path],
      removed: cloneValue([...from]),
      ...rOpt,
    });
    return;
  }
  for (let i = 0; i < from.length; i += 1) {
    const a = from[i];
    const b = to[i];
    if (sameValue(a, b)) continue;
    const cp = [...path, i];
    if (isTextNode(a) && isTextNode(b)) {
      if (a.text !== b.text) {
        let p = 0;
        const maxP = Math.min(a.text.length, b.text.length);
        while (p < maxP && a.text[p] === b.text[p]) p += 1;
        let s = 0;
        const maxS = Math.min(a.text.length - p, b.text.length - p);
        while (
          s < maxS &&
          a.text[a.text.length - 1 - s] === b.text[b.text.length - 1 - s]
        ) {
          s += 1;
        }
        out.push({
          insert: b.text.slice(p, b.text.length - s),
          kind: 'spliceText',
          offset: p,
          path: cp,
          removed: a.text.slice(p, a.text.length - s),
          ...rOpt,
        });
      }
      const md = diffRecord(a, b, 'text');
      if (md) {
        out.push({
          kind: 'setLeafMarks',
          next: md.next,
          path: cp,
          prev: md.prev,
          ...rOpt,
        });
      }
    } else if (isElementNode(a) && isElementNode(b) && a.type === b.type) {
      const pd = diffRecord(a, b, 'children');
      if (pd) {
        out.push({
          kind: 'setProps',
          next: pd.next,
          path: cp,
          prev: pd.prev,
          ...rOpt,
        });
      }
      diffChildLists(a.children, b.children, cp, root, out);
    } else {
      out.push({
        index: i,
        insert: [cloneValue(b)],
        kind: 'spliceChildren',
        path: [...path],
        removed: [cloneValue(a)],
        ...rOpt,
      });
    }
  }
}

/** Computes minimal steps transforming `before` into `after`. */
export function buildDocumentDiffSteps(
  before: DocumentValue,
  after: DocumentValue,
  options?: Readonly<{ readonly fineGrained?: boolean }>
): Step[] {
  if (sameValue(before, after)) return [];
  const steps: Step[] = [];
  const fine = options?.fineGrained ?? false;
  const pushChildren = (
    a: readonly Descendant[],
    b: readonly Descendant[],
    root?: string
  ) => {
    if (fine) diffChildLists(a, b, [], root, steps);
    else if (!sameValue(a, b)) {
      steps.push({
        index: 0,
        insert: cloneValue([...b]),
        kind: 'spliceChildren',
        path: [],
        removed: cloneValue([...a]),
        ...optRoot(root),
      });
    }
  };
  pushChildren(before.children, after.children);

  const pRoots = before.roots ?? {};
  const nRoots = after.roots ?? {};
  for (const rKey of new Set([
    ...Object.keys(pRoots),
    ...Object.keys(nRoots),
  ])) {
    if (!isSafeObjectKey(rKey) || rKey === 'main') continue;
    const pn = Object.hasOwn(pRoots, rKey) ? pRoots[rKey] : undefined;
    const nn = Object.hasOwn(nRoots, rKey) ? nRoots[rKey] : undefined;
    if (pn && !nn) {
      steps.push({
        kind: 'rootOp',
        op: 'delete',
        prev: cloneValue([...pn]),
        root: rKey,
      });
    } else if (!pn && nn) {
      steps.push({
        kind: 'rootOp',
        next: cloneValue([...nn]),
        op: 'create',
        root: rKey,
      });
    } else if (pn && nn) pushChildren(pn, nn, rKey);
  }

  const pRecs = before.records ?? {};
  const nRecs = after.records ?? {};
  for (const col of new Set([...Object.keys(pRecs), ...Object.keys(nRecs)])) {
    if (!isSafeObjectKey(col)) continue;
    const pc = (Object.hasOwn(pRecs, col) ? pRecs[col] : {}) ?? {};
    const nc = (Object.hasOwn(nRecs, col) ? nRecs[col] : {}) ?? {};
    for (const id of new Set([...Object.keys(pc), ...Object.keys(nc)])) {
      if (!isSafeObjectKey(id)) continue;
      const pv = Object.hasOwn(pc, id) ? pc[id] : undefined;
      const nv = Object.hasOwn(nc, id) ? nc[id] : undefined;
      if (!sameValue(pv, nv)) {
        steps.push({
          collection: col,
          id,
          kind: 'recordOp',
          next: nv !== undefined ? cloneValue(nv) : undefined,
          prev: pv !== undefined ? cloneValue(pv) : undefined,
        });
      }
    }
  }

  const pMeta = before.meta ?? {};
  const nMeta = after.meta ?? {};
  if (!sameValue(pMeta, nMeta)) {
    steps.push({
      kind: 'setMeta',
      next: cloneValue(nMeta),
      prev: cloneValue(pMeta),
    });
  }
  return steps;
}
