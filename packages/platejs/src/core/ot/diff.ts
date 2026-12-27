import { cloneValue, isSafeObjectKey, sameValue } from '../clone';
import { nonEmptyString } from '../plugin-utils';
import { computeLisIndices } from '../storage/chunk-diff';
import {
  type Descendant,
  type DocumentValue,
  isElementNode,
  isTextNode,
  type Step,
  type TextNode,
} from '../types';
import { diffRecord } from './props';

const optRoot = (r?: string) => (r !== undefined ? { root: r } : {});

const uniqueIdMap = (nodes: readonly Descendant[]): Map<string, number> => {
  const map = new Map<string, number>();
  for (let i = 0; i < nodes.length; i += 1) {
    const n = nodes[i];
    if (!isElementNode(n)) continue;
    const id = nonEmptyString(n.id);
    if (!id) continue;
    map.set(id, map.has(id) ? -1 : i);
  }
  return map;
};

const contentBucketKey = (n: Descendant): string => {
  if (isTextNode(n)) {
    const t = n.text;
    const len = t.length;
    const head = len <= 16 ? t : `${t.slice(0, 8)}\0${t.slice(-8)}`;
    return `T:${len}:${Object.keys(n).length}:${head}`;
  }
  const ch = n.children;
  const first = ch[0];
  const firstSig =
    first && isTextNode(first)
      ? `t${first.text.length}:${first.text.slice(0, 8)}`
      : first && isElementNode(first)
        ? `e:${first.type}`
        : '';
  return `E:${n.type}:${ch.length}:${Object.keys(n).length}:${firstSig}`;
};

const sameKindAndType = (a: Descendant, b: Descendant): boolean =>
  (isTextNode(a) && isTextNode(b)) ||
  (isElementNode(a) && isElementNode(b) && a.type === b.type);

interface AlignedItem {
  readonly node: Descendant;
  readonly toIdx: number;
}

function alignChildLists(
  from: readonly Descendant[],
  to: readonly Descendant[]
): { readonly fromTo: Int32Array; readonly toFrom: Int32Array } {
  const fromTo = new Int32Array(from.length).fill(-1);
  const toFrom = new Int32Array(to.length).fill(-1);

  // 1. Unique ElementNode.id matching
  const fromIds = uniqueIdMap(from);
  const toIds = uniqueIdMap(to);
  for (const [id, fi] of fromIds) {
    if (fi < 0) continue;
    const ti = toIds.get(id);
    if (ti !== undefined && ti >= 0) {
      fromTo[fi] = ti;
      toFrom[ti] = fi;
    }
  }

  // 2. Exact content matching among remaining unmatched items
  const buckets = new Map<string, number[]>();
  for (let j = 0; j < to.length; j += 1) {
    if (toFrom[j] !== -1) continue;
    const key = contentBucketKey(to[j]);
    let list = buckets.get(key);
    if (!list) {
      list = [];
      buckets.set(key, list);
    }
    list.push(j);
  }
  for (let i = 0; i < from.length; i += 1) {
    if (fromTo[i] !== -1) continue;
    const list = buckets.get(contentBucketKey(from[i]));
    if (!list) continue;
    for (let k = 0; k < list.length; k += 1) {
      const j = list[k];
      if (toFrom[j] === -1 && sameValue(from[i], to[j])) {
        fromTo[i] = j;
        toFrom[j] = i;
        list.splice(k, 1);
        break;
      }
    }
  }

  // 3. Pair unmatched same-type items in order inside gaps between anchored pairs
  const pairGap = (f0: number, f1: number, t0: number, t1: number) => {
    let tj = t0;
    for (let fi = f0; fi < f1 && tj < t1; fi += 1) {
      if (fromTo[fi] !== -1) continue;
      while (tj < t1 && toFrom[tj] !== -1) tj += 1;
      if (tj >= t1) break;
      const a = from[fi];
      const b = to[tj];
      const aId = isElementNode(a) ? nonEmptyString(a.id) : undefined;
      const bId = isElementNode(b) ? nonEmptyString(b.id) : undefined;
      if (aId && bId && aId !== bId) continue;
      if (sameKindAndType(a, b)) {
        fromTo[fi] = tj;
        toFrom[tj] = fi;
        tj += 1;
      }
    }
  };

  // Build monotone anchor skeleton via LIS on matched pairs so gaps are well-ordered
  const matchedFrom: number[] = [];
  const matchedTo: number[] = [];
  for (let i = 0; i < from.length; i += 1) {
    if (fromTo[i] !== -1) {
      matchedFrom.push(i);
      matchedTo.push(fromTo[i]);
    }
  }
  const anchors = computeLisIndices(matchedTo);
  let prevF = 0;
  let prevT = 0;
  for (const k of anchors) {
    const fi = matchedFrom[k];
    const ti = matchedTo[k];
    pairGap(prevF, fi, prevT, ti);
    prevF = fi + 1;
    prevT = ti + 1;
  }
  pairGap(prevF, from.length, prevT, to.length);

  return { fromTo, toFrom };
}

const isHiSurr = (c: number) => c >= 0xd8_00 && c <= 0xdb_ff;
const isLoSurr = (c: number) => c >= 0xdc_00 && c <= 0xdf_ff;

function emitBoundedTextSplices(
  a: string,
  b: string,
  cp: readonly number[],
  rOpt: { readonly root?: string },
  out: Step[]
): void {
  let p = 0;
  const maxP = Math.min(a.length, b.length);
  while (p < maxP && a.charCodeAt(p) === b.charCodeAt(p)) p += 1;
  if (p > 0 && isHiSurr(a.charCodeAt(p - 1))) p -= 1;
  let s = 0;
  const maxS = Math.min(a.length - p, b.length - p);
  while (
    s < maxS &&
    a.charCodeAt(a.length - 1 - s) === b.charCodeAt(b.length - 1 - s)
  ) {
    s += 1;
  }
  if (s > 0 && isLoSurr(a.charCodeAt(a.length - s))) s -= 1;

  const midA = a.slice(p, a.length - s);
  const midB = b.slice(p, b.length - s);
  const [n, m] = [midA.length, midB.length];
  if (!n || !m || n + m > 2048) {
    out.push({
      insert: midB,
      kind: 'spliceText',
      offset: p,
      path: cp,
      removed: midA,
      ...rOpt,
    });
    return;
  }

  const maxD = Math.min(128, n + m);
  const v = new Int32Array(2 * maxD + 1);
  const trace: Int32Array[] = [];
  let foundD = -1;
  for (let d = 0; d <= maxD && foundD < 0; d += 1) {
    trace.push(v.slice(maxD - d, maxD + d + 1));
    for (let k = -d; k <= d; k += 2) {
      let x =
        k === -d || (k !== d && v[k - 1 + maxD] < v[k + 1 + maxD])
          ? v[k + 1 + maxD]
          : v[k - 1 + maxD] + 1;
      let y = x - k;
      while (x < n && y < m && midA.charCodeAt(x) === midB.charCodeAt(y)) {
        x += 1;
        y += 1;
      }
      v[k + maxD] = x;
      if (x >= n && y >= m) {
        foundD = d;
        break;
      }
    }
  }
  if (foundD <= 0) {
    out.push({
      insert: midB,
      kind: 'spliceText',
      offset: p,
      path: cp,
      removed: midA,
      ...rOpt,
    });
    return;
  }

  const rev: Array<[number, number, number, number]> = [];
  let [x, y] = [n, m];
  for (let d = foundD; d > 0; d -= 1) {
    const prev = trace[d];
    const k = x - y;
    const pk =
      k === -d || (k !== d && prev[k - 1 + d] < prev[k + 1 + d])
        ? k + 1
        : k - 1;
    const px = prev[pk + d];
    const py = px - pk;
    const [a1, b1] = pk === k + 1 ? [px, py + 1] : [px + 1, py];
    const last = rev.at(-1);
    if (last && last[0] === a1 && last[2] === b1) {
      last[0] = px;
      last[2] = py;
    } else rev.push([px, a1, py, b1]);
    x = px;
    y = py;
  }

  const hunks: Array<[number, number, number, number]> = [];
  for (let i = rev.length - 1; i >= 0; i -= 1) {
    let [a0, a1, b0, b1] = rev[i];
    if (
      (a0 > 0 && isHiSurr(midA.charCodeAt(a0 - 1))) ||
      (b0 > 0 && isHiSurr(midB.charCodeAt(b0 - 1)))
    ) {
      a0 -= 1;
      b0 -= 1;
    }
    if (
      (a1 < n && isLoSurr(midA.charCodeAt(a1))) ||
      (b1 < m && isLoSurr(midB.charCodeAt(b1)))
    ) {
      a1 += 1;
      b1 += 1;
    }
    const prev = hunks.at(-1);
    if (prev && a0 <= prev[1] && b0 <= prev[3]) {
      prev[1] = Math.max(prev[1], a1);
      prev[3] = Math.max(prev[3], b1);
    } else hunks.push([a0, a1, b0, b1]);
  }

  let shift = 0;
  for (const [a0, a1, b0, b1] of hunks) {
    const removed = midA.slice(a0, a1);
    const insert = midB.slice(b0, b1);
    if (!removed && !insert) continue;
    out.push({
      insert,
      kind: 'spliceText',
      offset: p + a0 + shift,
      path: cp,
      removed,
      ...rOpt,
    });
    shift += insert.length - removed.length;
  }
}

function diffAlignedPair(
  a: Descendant,
  b: Descendant,
  path: readonly number[],
  index: number,
  root: string | undefined,
  out: Step[]
): void {
  if (sameValue(a, b)) return;
  const rOpt = optRoot(root);
  const cp = [...path, index];
  if (isTextNode(a) && isTextNode(b)) {
    if (a.text !== b.text) {
      emitBoundedTextSplices(a.text, b.text, cp, rOpt, out);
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
      index,
      insert: [cloneValue(b)],
      kind: 'spliceChildren',
      path: [...path],
      removed: [cloneValue(a)],
      ...rOpt,
    });
  }
}

const leafMarkProps = (leaf: TextNode): Record<string, unknown> => {
  const props: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(leaf)) {
    if (k !== 'text' && v !== undefined) props[k] = cloneValue(v);
  }
  return props;
};

function diffTextLeafRun(
  fromLeaves: readonly TextNode[],
  toLeaves: readonly TextNode[],
  path: readonly number[],
  startIndex: number,
  root: string | undefined,
  out: Step[]
): boolean {
  if (
    fromLeaves.length === 0 ||
    toLeaves.length === 0 ||
    fromLeaves.some((n) => n.text.length === 0) ||
    toLeaves.some((n) => n.text.length === 0)
  ) {
    return false;
  }
  let fromText = '';
  for (const n of fromLeaves) fromText += n.text;
  let toText = '';
  for (const n of toLeaves) toText += n.text;
  if (fromText !== toText || fromText.length === 0) return false;

  const rOpt = optRoot(root);
  const toBounds = new Set<number>();
  let off = 0;
  for (let i = 0; i < toLeaves.length - 1; i += 1) {
    off += toLeaves[i].text.length;
    toBounds.add(off);
  }

  const cur: TextNode[] = fromLeaves.map((n) => cloneValue(n));

  // Pass 1: split any leaf in `cur` spanning a boundary present in `toLeaves`
  let ci = 0;
  let charOff = 0;
  while (ci < cur.length) {
    const leaf = cur[ci];
    const leafEnd = charOff + leaf.text.length;
    let splitAt = -1;
    for (const b of toBounds) {
      if (b > charOff && b < leafEnd && (splitAt === -1 || b < splitAt)) {
        splitAt = b;
      }
    }
    if (splitAt !== -1) {
      const pos = splitAt - charOff;
      const props = leafMarkProps(leaf);
      out.push({
        kind: 'splitNode',
        path: [...path, startIndex + ci],
        position: pos,
        props,
        ...rOpt,
      });
      const left: TextNode = {
        ...cloneValue(leaf),
        text: leaf.text.slice(0, pos),
      };
      const right: TextNode = {
        ...cloneValue(leaf),
        text: leaf.text.slice(pos),
      };
      cur.splice(ci, 1, left, right);
    } else {
      charOff = leafEnd;
      ci += 1;
    }
  }

  // Pass 2: join adjacent leaves in `cur` whose boundary is absent from `toLeaves`
  ci = 0;
  charOff = 0;
  while (ci < cur.length - 1) {
    const boundary = charOff + cur[ci].text.length;
    if (!toBounds.has(boundary)) {
      const left = cur[ci];
      const right = cur[ci + 1];
      out.push({
        kind: 'joinNodes',
        path: [...path, startIndex + ci + 1],
        position: left.text.length,
        prevProps: leafMarkProps(right),
        ...rOpt,
      });
      cur.splice(ci, 2, { ...cloneValue(left), text: left.text + right.text });
    } else {
      charOff = boundary;
      ci += 1;
    }
  }

  // Pass 3: reconcile leaf marks on aligned leaves
  for (let i = 0; i < cur.length; i += 1) {
    const md = diffRecord(cur[i], toLeaves[i], 'text');
    if (md) {
      out.push({
        kind: 'setLeafMarks',
        next: md.next,
        path: [...path, startIndex + i],
        prev: md.prev,
        ...rOpt,
      });
    }
  }

  return true;
}

function diffChildLists(
  from: readonly Descendant[],
  to: readonly Descendant[],
  path: readonly number[],
  root: string | undefined,
  out: Step[]
): void {
  if (sameValue(from, to)) return;
  if (
    from.length > 0 &&
    to.length > 0 &&
    from.every(isTextNode) &&
    to.every(isTextNode) &&
    diffTextLeafRun(from, to, path, 0, root, out)
  ) {
    return;
  }
  const rOpt = optRoot(root);
  const { fromTo, toFrom } = alignChildLists(from, to);

  // Fast path: 0 matched items -> single spliceChildren
  let matchedCount = 0;
  for (const mapped of fromTo) {
    if (mapped !== -1) matchedCount += 1;
  }
  if (matchedCount === 0) {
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

  // Step A: Remove unmatched `from` runs in descending index order
  const cur: AlignedItem[] = [];
  for (let i = from.length - 1; i >= 0; i -= 1) {
    if (fromTo[i] !== -1) continue;
    let start = i;
    while (start > 0 && fromTo[start - 1] === -1) start -= 1;
    out.push({
      index: start,
      insert: [],
      kind: 'spliceChildren',
      path: [...path],
      removed: cloneValue(from.slice(start, i + 1)),
      ...rOpt,
    });
    i = start;
  }
  for (let i = 0; i < from.length; i += 1) {
    if (fromTo[i] !== -1) cur.push({ node: from[i], toIdx: fromTo[i] });
  }

  // Step B: Reorder matched items via LIS -> minimal moveNode steps
  if (cur.length > 1) {
    const targets = cur.map((item) => item.toIdx);
    const lisPos = computeLisIndices(targets);
    const placed = new Set<number>(lisPos.map((idx) => cur[idx].toIdx));
    if (placed.size < cur.length) {
      const toMove = cur
        .filter((item) => !placed.has(item.toIdx))
        .sort((a, b) => a.toIdx - b.toIdx);
      for (const item of toMove) {
        const fromIdx = cur.indexOf(item);
        cur.splice(fromIdx, 1);
        let toIdx = cur.length;
        for (let k = 0; k < cur.length; k += 1) {
          if (placed.has(cur[k].toIdx) && cur[k].toIdx > item.toIdx) {
            toIdx = k;
            break;
          }
        }
        cur.splice(toIdx, 0, item);
        placed.add(item.toIdx);
        if (fromIdx !== toIdx) {
          out.push({
            from: [...path, fromIdx],
            ...(root !== undefined ? { fromRoot: root } : {}),
            kind: 'moveNode',
            to: [...path, toIdx],
            ...(root !== undefined ? { toRoot: root } : {}),
          });
        }
      }
    }
  }

  // Step C: Insert unmatched `to` runs in ascending `to` index order
  const aligned: Descendant[] = cur.map((item) => item.node);
  for (let j = 0; j < to.length; j += 1) {
    if (toFrom[j] !== -1) continue;
    let end = j + 1;
    while (end < to.length && toFrom[end] === -1) end += 1;
    const batch = to.slice(j, end);
    out.push({
      index: j,
      insert: cloneValue(batch),
      kind: 'spliceChildren',
      path: [...path],
      removed: [],
      ...rOpt,
    });
    aligned.splice(j, 0, ...batch);
    j = end - 1;
  }

  // Step D: In-place recursive diff on aligned pairs
  for (let i = 0; i < to.length; i += 1) {
    diffAlignedPair(aligned[i], to[i], path, i, root, out);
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
