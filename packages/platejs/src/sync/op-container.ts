const BOUNDED_MARK_KEYS =
  /*#__PURE__*/
  new Set([
    'a',
    'authored',
    'citation',
    'comment',
    'footnote',
    'kbd',
    'link',
    'suggestion',
  ]);

export type MarkBoundary = 'bounded' | 'expanding';

export function classifyMarkBoundary(key: string): MarkBoundary {
  if (
    BOUNDED_MARK_KEYS.has(key) ||
    key.startsWith('comment_') ||
    key.startsWith('suggestion_')
  ) {
    return 'bounded';
  }
  return 'expanding';
}

export interface BoxNode {
  readonly children: readonly BoxNode[];
  readonly id: string;
}

export interface BoxGap {
  readonly after: string | null;
  readonly parent: string;
}

export type BoxOp =
  | Readonly<{
      readonly nodes: readonly BoxNode[];
      readonly to: BoxGap;
      readonly type: 'insert';
    }>
  | Readonly<{ readonly id: string; readonly type: 'remove' }>
  | Readonly<{
      readonly from: BoxGap;
      readonly id: string;
      readonly to: BoxGap;
      readonly type: 'move';
    }>;

export interface BoxLoc {
  readonly index: number;
  readonly node: BoxNode;
  readonly parent: BoxNode | null;
  readonly path: readonly number[];
}

const sameGap = (a: BoxGap, b: BoxGap) =>
  a.parent === b.parent && a.after === b.after;

export function findBox(root: BoxNode, id: string): BoxLoc | null {
  if (root.id === id) return { index: -1, node: root, parent: null, path: [] };
  const path: number[] = [];
  const walk = (cur: BoxNode): BoxLoc | null => {
    for (let i = 0; i < cur.children.length; i += 1) {
      const c = cur.children[i];
      path.push(i);
      if (c.id === id) {
        return { index: i, node: c, parent: cur, path: [...path] };
      }
      const hit = walk(c);
      if (hit) return hit;
      path.pop();
    }
    return null;
  };
  return walk(root);
}

export function resolveBoxIdAtPath(
  root: BoxNode,
  path: readonly number[]
): string | null {
  let cur: BoxNode = root;
  for (const i of path) {
    const next = cur.children[i];
    if (!next) return null;
    cur = next;
  }
  return cur.id;
}

export function prevBoxGap(root: BoxNode, id: string): BoxGap {
  const loc = findBox(root, id);
  if (!loc?.parent) throw new Error(`Missing box ${id}`);
  return {
    after: loc.index > 0 ? loc.parent.children[loc.index - 1].id : null,
    parent: loc.parent.id,
  };
}

function isInsideBox(root: BoxNode, target: string, ancestor: string): boolean {
  if (target === ancestor) return false;
  const a = findBox(root, ancestor);
  return a ? findBox(a.node, target) !== null : false;
}

function spliceAtPath(
  cur: BoxNode,
  path: readonly number[],
  depth: number,
  index: number,
  del: number,
  ins: readonly BoxNode[]
): BoxNode {
  if (depth === path.length) {
    return {
      ...cur,
      children: [
        ...cur.children.slice(0, index),
        ...ins,
        ...cur.children.slice(index + del),
      ],
    };
  }
  const idx = path[depth];
  const next = cur.children.slice();
  next[idx] = spliceAtPath(cur.children[idx], path, depth + 1, index, del, ins);
  return { ...cur, children: next };
}

function gapIndex(root: BoxNode, gap: BoxGap): { index: number; loc: BoxLoc } {
  const loc = findBox(root, gap.parent);
  if (!loc) throw new Error(`Missing parent ${gap.parent}`);
  if (gap.after === null) return { index: 0, loc };
  const idx = loc.node.children.findIndex((c) => c.id === gap.after);
  if (idx === -1) throw new Error(`Missing anchor ${gap.after}`);
  return { index: idx + 1, loc };
}

export function applyBoxOp(root: BoxNode, op: BoxOp): BoxNode {
  if (op.type === 'insert') {
    if (!op.nodes.length) return root;
    const { index, loc } = gapIndex(root, op.to);
    return spliceAtPath(root, loc.path, 0, index, 0, op.nodes);
  }
  if (op.type === 'remove') {
    const loc = findBox(root, op.id);
    if (!loc?.parent) throw new Error(`Missing box ${op.id}`);
    return spliceAtPath(root, loc.path.slice(0, -1), 0, loc.index, 1, []);
  }
  if (op.to.after === op.id) return root;
  const loc = findBox(root, op.id);
  if (!loc?.parent) throw new Error(`Missing box ${op.id}`);
  if (op.to.parent === op.id || isInsideBox(root, op.to.parent, op.id)) {
    throw new Error(`Cycle move ${op.id}`);
  }
  if (sameGap(op.to, prevBoxGap(root, op.id))) return root;
  const removed = spliceAtPath(
    root,
    loc.path.slice(0, -1),
    0,
    loc.index,
    1,
    []
  );
  const { index, loc: pl } = gapIndex(removed, op.to);
  return spliceAtPath(removed, pl.path, 0, index, 0, [loc.node]);
}

export function applyBoxOps(root: BoxNode, ops: readonly BoxOp[]): BoxNode {
  let cur = root;
  for (const op of ops) cur = applyBoxOp(cur, op);
  return cur;
}

function xfBoxOp(a: BoxOp, b: BoxOp, s: BoxNode, first: boolean): BoxOp[] {
  const xfGap = (g: BoxGap): BoxGap | null => {
    if (b.type === 'remove') {
      if (g.parent === b.id || isInsideBox(s, g.parent, b.id)) return null;
      if (g.after === b.id) return prevBoxGap(s, b.id);
    }
    if (b.type === 'move' && g.after === b.id) return prevBoxGap(s, b.id);
    if (b.type === 'insert' && b.nodes.length && sameGap(b.to, g) && !first) {
      const last = b.nodes.at(-1);
      if (last) return { after: last.id, parent: g.parent };
    }
    if (
      b.type === 'move' &&
      sameGap(b.to, g) &&
      !first &&
      b.to.after !== b.id
    ) {
      return { after: b.id, parent: g.parent };
    }
    return g;
  };
  if (a.type === 'insert') {
    const to = xfGap(a.to);
    return to ? [{ ...a, to }] : [];
  }
  if (b.type === 'remove' && (a.id === b.id || isInsideBox(s, a.id, b.id))) {
    return [];
  }
  if (a.type === 'remove') {
    if (b.type === 'move') {
      const sb = applyBoxOp(s, b);
      if (isInsideBox(s, b.id, a.id) && !isInsideBox(sb, b.id, a.id)) {
        return [a, { id: b.id, type: 'remove' }];
      }
      if (
        b.id !== a.id &&
        !isInsideBox(s, b.id, a.id) &&
        isInsideBox(sb, b.id, a.id)
      ) {
        return [
          { from: b.to, id: b.id, to: prevBoxGap(sb, a.id), type: 'move' },
          a,
        ];
      }
    }
    return [a];
  }
  if (b.type === 'move' && b.id === a.id) {
    if (!first) return [];
    const to = xfGap(a.to);
    return to ? [{ from: b.to, id: a.id, to, type: 'move' }] : [];
  }
  if (b.type === 'move') {
    const t = applyBoxOp(s, b);
    if (a.to.parent === a.id || isInsideBox(t, a.to.parent, a.id)) {
      return first
        ? [{ from: b.to, id: b.id, to: prevBoxGap(s, b.id), type: 'move' }, a]
        : [];
    }
  }
  if (
    b.type === 'remove' &&
    (a.to.parent === b.id || isInsideBox(s, a.to.parent, b.id))
  ) {
    return [
      {
        from: a.from,
        id: a.id,
        to: prevBoxGap(applyBoxOp(s, a), b.id),
        type: 'move',
      },
    ];
  }
  const to = xfGap(a.to);
  return to ? [{ ...a, to }] : [];
}

export function transformBoxOpLists(
  aOps: readonly BoxOp[],
  bOps: readonly BoxOp[],
  base: BoxNode,
  aFirst: boolean
): readonly [BoxOp[], BoxOp[]] {
  let row: BoxOp[] = [...aOps];
  const bPrime: BoxOp[] = [];
  let sRow = base;
  for (const b of bOps) {
    let bCur: BoxOp[] = [b];
    const nextRow: BoxOp[] = [];
    let sCol = sRow;
    for (const a of row) {
      let aCur: BoxOp[] = [a];
      const nextB: BoxOp[] = [];
      let sCell = sCol;
      for (const bStep of bCur) {
        const nextA: BoxOp[] = [];
        let sInner = sCell;
        let bRem: BoxOp[] = [bStep];
        for (const aStep of aCur) {
          const nextBRem: BoxOp[] = [];
          let sSub = sInner;
          let aRem: BoxOp[] = [aStep];
          for (const bs of bRem) {
            const aOut: BoxOp[] = [];
            for (const as of aRem) {
              const ap = xfBoxOp(as, bs, sSub, aFirst);
              const bp = xfBoxOp(bs, as, sSub, !aFirst);
              aOut.push(...ap);
              nextBRem.push(...bp);
              sSub = applyBoxOp(sSub, as);
            }
            aRem = aOut;
          }
          nextA.push(...aRem);
          sInner = applyBoxOp(sInner, aStep);
          bRem = nextBRem;
        }
        nextB.push(...bRem);
        sCell = applyBoxOp(sCell, bStep);
        aCur = nextA;
      }
      nextRow.push(...aCur);
      sCol = applyBoxOp(sCol, a);
      bCur = nextB;
    }
    row = nextRow;
    bPrime.push(...bCur);
    sRow = applyBoxOp(sRow, b);
  }
  return [row, bPrime];
}
