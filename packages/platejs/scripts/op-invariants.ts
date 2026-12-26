/**
 * Wave 0C Formal Invariant Verifier & Mutant Suite for the Unified 7-Op Kernel.
 *
 * Run full proof:  bun packages/platejs/scripts/op-invariants.ts
 * Run light gate:  bun packages/platejs/scripts/op-invariants.ts --light
 */

import {
  assertCalibration,
  assertReached,
} from '../../../tooling/scripts/oracle-assertions';
import { sameValue } from '../src/core/clone';
import type { DocumentValue, Step } from '../src/core/types';
import { EgWalkerBranchSession } from '../src/sync/local/eg-walker';
import {
  apply,
  applyOp,
  applyOps,
  applyTextChange,
  asNodeId,
  canonicalOpDoc,
  type ChangeSet,
  compose,
  composeTextChanges,
  contentLength,
  createOpDoc,
  findNode,
  type Gap,
  type Inline,
  invert,
  isInside,
  isSparseTableRectangular,
  isValidContentOffset,
  makeMarkChange,
  makeTextChange,
  mapPoint,
  type MarkOp,
  type NodeId,
  normalizeInline,
  type Op,
  OP_RULE_NAMES,
  type OpContainerNode,
  type OpDoc,
  type OpEventSpan,
  type OpNode,
  type OpTextNode,
  prevGap,
  projectSparseTable,
  replayOpDag,
  resolveChildId,
  resolveIdAtPath,
  ROOT_NODE_ID,
  runWithDisabledOpRule,
  type TextChange,
  trackOpRuleHits,
  transform,
  transformOpLists,
  transformSingleOp,
} from '../src/sync/op';

const LIGHT = process.argv.includes('--light');

// Deterministic PRNG (Park-Miller LCG)
class Rng {
  private state: number;
  constructor(seed = 1) {
    this.state = seed % 2_147_483_647 || 1;
  }
  int(max: number): number {
    this.state = (this.state * 48_271) % 2_147_483_647;
    return this.state % max;
  }
  pick<T>(arr: readonly T[]): T {
    return arr[this.int(arr.length)];
  }
}

const id = asNodeId;

function mustNode(doc: OpDoc, targetId: NodeId): OpNode {
  const loc = findNode(doc, targetId);
  if (!loc) throw new Error(`Missing node ${targetId}`);
  return loc.node;
}

function mustTextNode(doc: OpDoc, targetId: NodeId): OpTextNode {
  const node = mustNode(doc, targetId);
  if (node.kind !== 'text') throw new Error(`Expected text node ${targetId}`);
  return node;
}

function mustContainerNode(doc: OpDoc, targetId: NodeId): OpContainerNode {
  const node = mustNode(doc, targetId);
  if (node.kind !== 'container') {
    throw new Error(`Expected container node ${targetId}`);
  }
  return node;
}

function mustIdAtPath(doc: OpDoc, path: readonly number[]): NodeId {
  const nid = resolveIdAtPath(doc, path);
  if (!nid) throw new Error(`Missing node id at ${JSON.stringify(path)}`);
  return nid;
}

function textNode(
  nodeId: string | undefined,
  content: readonly Inline[],
  attrs?: Record<string, unknown>,
  type = 'p'
): OpTextNode {
  return {
    ...(attrs ? { attrs } : {}),
    content: normalizeInline(content),
    ...(nodeId !== undefined ? { id: id(nodeId) } : {}),
    kind: 'text',
    type,
  };
}

function containerNode(
  nodeId: string | undefined,
  children: readonly OpNode[],
  type = 'blockquote',
  attrs?: Record<string, unknown>
): OpContainerNode {
  return {
    ...(attrs ? { attrs } : {}),
    children,
    ...(nodeId !== undefined ? { id: id(nodeId) } : {}),
    kind: 'container',
    type,
  };
}

function plain(text: string, marks?: Record<string, unknown>): Inline {
  return { kind: 'text', ...(marks ? { marks } : {}), text };
}

function atom(
  type: string,
  atomId?: string,
  marks?: Record<string, unknown>,
  attrs?: Record<string, unknown>
): Inline {
  return {
    ...(attrs ? { attrs } : {}),
    ...(atomId ? { id: id(atomId) } : {}),
    kind: 'atom',
    ...(marks ? { marks } : {}),
    type,
  };
}

function makeRichBaseDoc(): OpDoc {
  return createOpDoc(
    [
      textNode('a', [
        plain('x', { bold: true }),
        atom('mention', 'm1'),
        plain('y'),
      ]),
      textNode('b', [plain('z'), plain('😀')]),
      containerNode('q', [textNode('d', [plain('u', { italic: true })])]),
      containerNode('p', []),
    ],
    1
  );
}

function collectValidOffsets(content: readonly Inline[]): number[] {
  const len = contentLength(content);
  const out: number[] = [];
  for (let i = 0; i <= len; i += 1) {
    if (isValidContentOffset(content, i)) out.push(i);
  }
  return out;
}

function collectNodes(doc: OpDoc): {
  readonly all: Array<{ readonly id: NodeId; readonly node: OpNode }>;
  readonly containers: Array<{
    readonly id: NodeId;
    readonly node: OpContainerNode;
  }>;
  readonly texts: Array<{ readonly id: NodeId; readonly node: OpTextNode }>;
} {
  const all: Array<{ readonly id: NodeId; readonly node: OpNode }> = [];
  const containers: Array<{
    readonly id: NodeId;
    readonly node: OpContainerNode;
  }> = [{ id: doc.rootId, node: doc.root }];
  const texts: Array<{ readonly id: NodeId; readonly node: OpTextNode }> = [];

  const walk = (parent: OpContainerNode, parentId: NodeId) => {
    for (let i = 0; i < parent.children.length; i += 1) {
      const child = parent.children[i];
      const cid = resolveChildId(parent, parentId, i);
      all.push({ id: cid, node: child });
      if (child.kind === 'container') {
        const withPref: OpContainerNode =
          child.basePrefix === undefined && child.id === undefined
            ? { ...child, basePrefix: `${cid}.` }
            : child;
        containers.push({ id: cid, node: withPref });
        walk(withPref, cid);
      } else {
        texts.push({ id: cid, node: child });
      }
    }
  };
  walk(doc.root, doc.rootId);
  return { all, containers, texts };
}

function allGaps(doc: OpDoc): Gap[] {
  const { containers } = collectNodes(doc);
  const gaps: Gap[] = [];
  for (const c of containers) {
    gaps.push({ after: null, parent: c.id });
    for (let i = 0; i < c.node.children.length; i += 1) {
      gaps.push({
        after: resolveChildId(c.node, c.id, i),
        parent: c.id,
      });
    }
  }
  return gaps;
}

// Address comparison helpers (path vs flat pos vs ID) matching Appendix A
function pathOf(doc: OpDoc, targetId: NodeId): readonly number[] {
  return findNode(doc, targetId)?.path ?? [-1];
}

function flatSize(node: OpNode): number {
  if (node.kind === 'text') return contentLength(node.content) + 2;
  let total = 2;
  for (const c of node.children) total += flatSize(c);
  return total;
}

function posOf(doc: OpDoc, targetId: NodeId): number {
  const loc = findNode(doc, targetId);
  if (!loc || !loc.parent || !loc.parentId) return -1;
  let pos = loc.parentId === doc.rootId ? 0 : posOf(doc, loc.parentId) + 1;
  for (let i = 0; i < loc.index; i += 1) {
    pos += flatSize(loc.parent.children[i]);
  }
  return pos;
}

function gapPath(doc: OpDoc, gap: Gap): readonly number[] {
  const pPath = pathOf(doc, gap.parent);
  if (gap.after === null) return [...pPath, 0];
  const afterPath = pathOf(doc, gap.after);
  return [...pPath, (afterPath.at(-1) ?? 0) + 1];
}

function gapPos(doc: OpDoc, gap: Gap): number {
  if (gap.after === null) {
    return gap.parent === doc.rootId ? 0 : posOf(doc, gap.parent) + 1;
  }
  const loc = findNode(doc, gap.after);
  if (!loc) return -1;
  return posOf(doc, gap.after) + flatSize(loc.node);
}

function opAddress(op: Op, doc: OpDoc, how: 'path' | 'pos'): string {
  const n = (nid: NodeId) =>
    how === 'path' ? pathOf(doc, nid) : posOf(doc, nid);
  const g = (gap: Gap) =>
    how === 'path' ? gapPath(doc, gap) : gapPos(doc, gap);
  switch (op.type) {
    case 'insert': {
      return JSON.stringify([g(op.to)]);
    }
    case 'move': {
      return JSON.stringify([n(op.id), g(op.to)]);
    }
    case 'join': {
      return JSON.stringify([n(op.id), n(op.source), op.at]);
    }
    case 'split': {
      return JSON.stringify([n(op.id), op.at]);
    }
    default: {
      return JSON.stringify([n(op.id)]);
    }
  }
}

// Exhaustive op generator over `makeRichBaseDoc()`
function generateExhaustiveOps(doc: OpDoc, tag: string): Op[] {
  const ops: Op[] = [];
  const gaps = allGaps(doc);
  const { all, texts } = collectNodes(doc);

  for (const { id: tid, node } of texts) {
    const len = contentLength(node.content);
    const offsets = collectValidOffsets(node.content);
    for (let oi = 0; oi < offsets.length; oi += 1) {
      const at = offsets[oi];
      // Pure insert (plain text or inline atom)
      ops.push({
        change: makeTextChange(len, at, at, [plain(tag)]),
        id: tid,
        type: 'text',
      });
      // Split
      ops.push({
        at,
        attrs: node.attrs ? { ...node.attrs } : {},
        id: tid,
        newId: id(`${tid}_${at}_${tag}`),
        type: 'split',
      });
      for (let oj = oi + 1; oj < offsets.length; oj += 1) {
        const end = offsets[oj];
        // Delete
        ops.push({
          change: makeTextChange(len, at, end, []),
          id: tid,
          type: 'text',
        });
        // Replace
        ops.push({
          change: makeTextChange(len, at, end, [plain(tag)]),
          id: tid,
          type: 'text',
        });
      }
    }
    // Rich mark ops (expanding bold + bounded link) on block 'a'
    if (tid === id('a') && len >= 2) {
      ops.push({
        change: makeMarkChange(len, [
          { from: 0, key: 'bold', to: 2, value: tag === 'P' },
        ]),
        id: tid,
        type: 'text',
      });
      ops.push({
        change: makeMarkChange(len, [
          { from: 1, key: 'link', to: len, value: `https://${tag}.test` },
        ]),
        id: tid,
        type: 'text',
      });
      // Combined text + mark op
      ops.push({
        change: makeTextChange(
          len,
          1,
          2,
          [atom('date', `dt_${tag}`)],
          [{ from: 0, key: 'italic', to: len, value: true }]
        ),
        id: tid,
        type: 'text',
      });
    }
  }

  for (const { id: nid, node } of all) {
    ops.push({
      id: nid,
      set: { align: tag === 'P' ? 'left' : 'right' },
      type: 'attrs',
      was: { align: node.attrs?.align },
    });
    ops.push({
      id: nid,
      type: 'remove',
      was: { gap: prevGap(doc, nid), node },
    });
    const from = prevGap(doc, nid);
    for (const to of gaps) {
      if (
        to.after === nid ||
        to.parent === nid ||
        isInside(doc, to.parent, nid) ||
        (to.parent === from.parent && to.after === from.after)
      ) {
        continue;
      }
      ops.push({ from, id: nid, to, type: 'move' });
    }
  }

  for (const to of gaps) {
    ops.push({
      nodes: [textNode(`ins_${tag}`, [plain(tag)])],
      to,
      type: 'insert',
    });
  }

  // Joins (end-of-block AND mid-block)
  const aLen = contentLength(mustTextNode(doc, id('a')).content);
  const bLen = contentLength(mustTextNode(doc, id('b')).content);
  ops.push({ at: aLen, id: id('a'), source: id('b'), type: 'join' });
  ops.push({ at: 1, id: id('a'), source: id('b'), type: 'join' });
  ops.push({ at: bLen, id: id('b'), source: id('a'), type: 'join' });
  ops.push({ at: aLen, id: id('a'), source: id('d'), type: 'join' });
  ops.push({ at: 0, id: id('d'), source: id('b'), type: 'join' });

  return ops;
}

let globalCtr = 0;
function randomOp(doc: OpDoc, rng: Rng, tag: string): Op | null {
  const { all, containers, texts } = collectNodes(doc);
  globalCtr += 1;
  const seq = globalCtr;
  const anyGap = (): Gap => {
    const parent = rng.pick(containers);
    const idx = rng.int(parent.node.children.length + 1);
    return {
      after: idx > 0 ? resolveChildId(parent.node, parent.id, idx - 1) : null,
      parent: parent.id,
    };
  };

  if (all.length === 0) {
    return {
      nodes: [textNode(`n_${tag}_${seq}`, [plain(tag)])],
      to: anyGap(),
      type: 'insert',
    };
  }

  const kind = rng.int(12);
  if (kind < 4 && texts.length > 0) {
    const t = rng.pick(texts);
    const len = contentLength(t.node.content);
    const offsets = collectValidOffsets(t.node.content);
    if (kind === 3 && len > 0) {
      // Mark-only op (overlapping bold/italic/link/comment)
      const i1 = rng.int(offsets.length - 1);
      const i2 = i1 + 1 + rng.int(offsets.length - 1 - i1);
      const key = rng.pick(['bold', 'italic', 'link', 'comment_1']);
      const value =
        key === 'link'
          ? rng.int(2)
            ? `https://${tag}${seq}.dev`
            : undefined
          : key === 'comment_1'
            ? rng.int(2)
              ? `c${seq}`
              : undefined
            : rng.int(2) === 0
              ? true
              : undefined;
      return {
        change: makeMarkChange(len, [
          { from: offsets[i1], key, to: offsets[i2], value },
        ]),
        id: t.id,
        type: 'text',
      };
    }
    const i1 = rng.int(offsets.length);
    const i2 = i1 + rng.int(offsets.length - i1);
    const from = offsets[i1];
    const to = offsets[i2];
    const insKind = rng.int(4);
    const ins: Inline[] =
      insKind === 0
        ? []
        : insKind === 1
          ? [plain(`${tag}${seq % 10}`)]
          : insKind === 2
            ? [atom('mention', `at_${tag}_${seq}`)]
            : [plain('😀')];
    if (from === to && ins.length === 0) return null;
    const newLen = len - (to - from) + contentLength(ins);
    let marks: MarkOp[] | undefined;
    if (rng.int(4) === 0 && newLen > 0) {
      // Validate mark endpoints on post-section text safely (just use [0, newLen])
      marks = [
        {
          from: 0,
          key: rng.pick(['bold', 'italic', 'link']),
          to: newLen,
          value: true,
        },
      ];
    }
    return {
      change: makeTextChange(len, from, to, ins, marks),
      id: t.id,
      type: 'text',
    };
  }

  if (kind === 4) {
    const n = rng.pick(all);
    const key = rng.pick(['align', 'indent']);
    const val = rng.int(3) === 0 ? undefined : seq % 5;
    return {
      id: n.id,
      set: { [key]: val },
      type: 'attrs',
      was: { [key]: n.node.attrs?.[key] },
    };
  }

  if (kind === 5) {
    const count = rng.int(3) === 0 ? 2 : 1;
    const nodes: OpNode[] = [];
    for (let i = 0; i < count; i += 1) {
      const nid = `i_${tag}_${seq}_${i}`;
      nodes.push(
        rng.int(3) > 0
          ? textNode(nid, [plain(`${tag}${i}`)])
          : containerNode(nid, [])
      );
    }
    return { nodes, to: anyGap(), type: 'insert' };
  }

  if (kind === 6) {
    const n = rng.pick(all);
    return {
      id: n.id,
      type: 'remove',
      was: { gap: prevGap(doc, n.id), node: n.node },
    };
  }

  if (kind === 7 || kind === 8) {
    const n = rng.pick(all);
    const to = anyGap();
    if (
      to.after === n.id ||
      to.parent === n.id ||
      isInside(doc, to.parent, n.id)
    ) {
      return null;
    }
    const from = prevGap(doc, n.id);
    if (from.parent === to.parent && from.after === to.after) return null;
    return { from, id: n.id, to, type: 'move' };
  }

  if (kind === 9 && texts.length > 0) {
    const t = rng.pick(texts);
    const offsets = collectValidOffsets(t.node.content);
    const at = rng.pick(offsets);
    return {
      at,
      attrs: t.node.attrs ? { ...t.node.attrs } : {},
      id: t.id,
      newId: id(`s_${tag}_${seq}`),
      type: 'split',
    };
  }

  if (texts.length >= 2) {
    const a = rng.pick(texts);
    const b = rng.pick(texts);
    if (a.id === b.id) return null;
    const offsets = collectValidOffsets(a.node.content);
    const at = rng.pick(offsets);
    return { at, id: a.id, source: b.id, type: 'join' };
  }
  return null;
}

function randomOpList(
  doc: OpDoc,
  rng: Rng,
  tag: string,
  count: number
): readonly [Op[], OpDoc] {
  const ops: Op[] = [];
  let cur = doc;
  for (let i = 0; i < count * 4 && ops.length < count; i += 1) {
    const op = randomOp(cur, rng, tag);
    if (op) {
      ops.push(op);
      cur = applyOp(cur, op);
    }
  }
  return [ops, cur];
}

interface ProofRow {
  readonly cases: number;
  readonly detail: string;
  readonly failures: number;
  readonly name: string;
}

const results: ProofRow[] = [];

function checkUndoAndCompose(): void {
  const doc = makeRichBaseDoc();
  const ops = generateExhaustiveOps(doc, 'P');
  let failures = 0;
  let firstErr = '';

  for (const op of ops) {
    const cs: ChangeSet = { base: 1, effects: [], ops: [op] };
    const after = apply(doc, cs);
    const inv = invert(cs, doc);
    const restored = apply(after, inv);
    if (canonicalOpDoc(restored) !== canonicalOpDoc(doc)) {
      failures += 1;
      if (!firstErr) firstErr = `undo mismatch on ${op.type}`;
    }
  }

  // Random multi-op compose & invert checks (including multi-section TextChange + marks)
  const rng = new Rng(101);
  const composeCount = LIGHT ? 500 : 3000;
  for (let i = 0; i < composeCount; i += 1) {
    const [opsA, s1] = randomOpList(doc, rng, 'A', 3);
    const [opsB, s2] = randomOpList(s1, rng, 'B', 3);
    const csA: ChangeSet = { base: 1, effects: [], ops: opsA };
    const csB: ChangeSet = { base: 1, effects: [], ops: opsB };
    const composed = compose(csA, csB);
    const viaComposed = apply(doc, composed);
    if (canonicalOpDoc(viaComposed) !== canonicalOpDoc(s2)) {
      failures += 1;
      if (!firstErr) firstErr = `compose mismatch at i=${i}`;
    }
    const restored = apply(viaComposed, invert(composed, doc));
    if (canonicalOpDoc(restored) !== canonicalOpDoc(doc)) {
      failures += 1;
      if (!firstErr) firstErr = `composed invert mismatch at i=${i}`;
    }
  }

  // Direct multi-section TextChange compose check (disjoint + overlapping sections + marks)
  const content: readonly Inline[] = normalizeInline([
    plain('ab', { bold: true }),
    atom('mention', 'm0'),
    plain('cd😀ef', { italic: true }),
  ]);
  const c1: TextChange = {
    inserted: [[plain('X', { bold: true })], [plain('Y')]],
    marks: [{ from: 0, key: 'underline', to: 4, value: true }],
    sections: [1, -1, 1, 1, 3, -1, 2, 1, 2, -1],
  };
  const mid = applyTextChange(content, c1);
  const midLen = contentLength(mid);
  const c2: TextChange = {
    inserted: [[plain('ZZ')], [atom('date', 'd1')]],
    marks: [
      { from: 1, key: 'underline', to: 3, value: undefined },
      { from: 2, key: 'link', to: midLen, value: 'https://platejs.org' },
    ],
    sections: [1, 2, 2, -1, 1, 1, midLen - 4, -1],
  };
  const seqRes = applyTextChange(mid, c2);
  const compRes = applyTextChange(content, composeTextChanges(c1, c2));
  if (JSON.stringify(seqRes) !== JSON.stringify(compRes)) {
    failures += 1;
    if (!firstErr) firstErr = 'multi-section composeTextChanges mismatch';
  }

  results.push({
    cases: ops.length + composeCount + 1,
    detail: firstErr || '100% exact inverse + multi-section compose',
    failures,
    name: 'undo-invert-compose',
  });
}

function runExhaustivePairs(measureRewrites = false): {
  readonly bad: number;
  readonly firstEx: string;
  readonly pairs: number;
  readonly pathRewrites: number;
  readonly posRewrites: number;
  readonly semConflicts: number;
} {
  const doc = makeRichBaseDoc();
  const opsA = generateExhaustiveOps(doc, 'P');
  const opsB = generateExhaustiveOps(doc, 'Q');
  let pairs = 0;
  let bad = 0;
  let semConflicts = 0;
  let pathRewrites = 0;
  let posRewrites = 0;
  let firstEx = '';

  for (const a of opsA) {
    const sA = applyOp(doc, a);
    for (const b of opsB) {
      pairs += 1;
      try {
        const sB = applyOp(doc, b);
        const aPrime = transformSingleOp(a, b, doc, true);
        const bPrime = transformSingleOp(b, a, doc, false);
        const left = applyOps(sA, bPrime);
        const right = applyOps(sB, aPrime);
        if (canonicalOpDoc(left) !== canonicalOpDoc(right)) {
          bad += 1;
          if (!firstEx) {
            firstEx = JSON.stringify({
              a,
              b,
              left: canonicalOpDoc(left),
              right: canonicalOpDoc(right),
            }).slice(0, 400);
          }
        }
        if (measureRewrites) {
          const stripMeta = (o: Op) =>
            o.type === 'move'
              ? { ...o, from: null }
              : o.type === 'remove'
                ? { ...o, was: null }
                : o.type === 'attrs'
                  ? { ...o, was: null }
                  : o;
          const semantic = !(
            aPrime.length === 1 &&
            JSON.stringify(stripMeta(aPrime[0])) ===
              JSON.stringify(stripMeta(a))
          );
          if (semantic) {
            semConflicts += 1;
          } else {
            if (opAddress(a, doc, 'path') !== opAddress(a, sB, 'path')) {
              pathRewrites += 1;
            }
            if (opAddress(a, doc, 'pos') !== opAddress(a, sB, 'pos')) {
              posRewrites += 1;
            }
          }
        }
      } catch (error: unknown) {
        bad += 1;
        if (!firstEx) {
          firstEx = `${a.type}|${b.type}: ${(error as Error).message}`;
        }
      }
    }
  }
  return { bad, firstEx, pairs, pathRewrites, posRewrites, semConflicts };
}

function checkRandomPairsAndHistories(): void {
  const base = makeRichBaseDoc();
  const rng = new Rng(42);
  const singleCount = LIGHT ? 10_000 : 100_000;
  let singleBad = 0;
  let singleEx = '';

  for (let i = 0; i < singleCount; i += 1) {
    const [, st] = randomOpList(base, rng, 'Z', rng.int(5));
    const [A] = randomOpList(st, rng, 'P', 1);
    const [B] = randomOpList(st, rng, 'Q', 1);
    if (A.length === 0 || B.length === 0) continue;
    try {
      const [a2, b2] = transformOpLists(A, B, st, true);
      const l = applyOps(applyOps(st, A), b2);
      const r = applyOps(applyOps(st, B), a2);
      if (canonicalOpDoc(l) !== canonicalOpDoc(r)) {
        singleBad += 1;
        if (!singleEx) singleEx = `D ${A[0].type}|${B[0].type}`;
      }
    } catch (error: unknown) {
      singleBad += 1;
      if (!singleEx) {
        singleEx = `E ${A[0].type}|${B[0].type}: ${(error as Error).message}`;
      }
    }
  }
  results.push({
    cases: singleCount,
    detail: singleEx || '0 divergences across random states & ops',
    failures: singleBad,
    name: 'random-single-pairs',
  });

  const histCount = LIGHT ? 2000 : 20_000;
  for (const n of [1, 2, 4]) {
    let bad = 0;
    let ex = '';
    for (let i = 0; i < histCount; i += 1) {
      const [A, sA] = randomOpList(base, rng, 'P', n);
      const [B, sB] = randomOpList(base, rng, 'Q', n);
      try {
        const [a2, b2] = transformOpLists(A, B, base, true);
        const l = applyOps(sA, b2);
        const r = applyOps(sB, a2);
        if (canonicalOpDoc(l) !== canonicalOpDoc(r)) {
          bad += 1;
          if (!ex) ex = `D ${A.map((x) => x.type)}|${B.map((x) => x.type)}`;
        }
      } catch (error: unknown) {
        bad += 1;
        if (!ex) ex = `E ${(error as Error).message}`;
      }
    }
    results.push({
      cases: histCount,
      detail: ex || `0 divergences on ${n}x${n} concurrent histories`,
      failures: bad,
      name: `random-histories-${n}x${n}`,
    });
  }
}

function checkRichTextMarksAtomsSurrogates(): void {
  let failures = 0;
  let cases = 0;
  let detail = '';

  // 1. Surrogate pair split MUST throw (boundary safety)
  const emojiDoc = createOpDoc([textNode('e', [plain('a😀b👨‍👩‍👧‍👦c')])], 1);
  let threwOnMidSurrogate = false;
  try {
    // Offset 2 falls between the high and low surrogates of '😀'.
    applyOp(emojiDoc, {
      at: 2,
      attrs: {},
      id: id('e'),
      newId: id('e2'),
      type: 'split',
    });
  } catch {
    threwOnMidSurrogate = true;
  }
  cases += 1;
  if (!threwOnMidSurrogate) {
    failures += 1;
    detail = 'mid-surrogate split did not throw';
  }

  // 2. Peritext expanding (bold) vs bounded (link, comment_1) boundary parity
  const base = createOpDoc([textNode('p1', [plain('hello world')])], 1);
  const len = 11;
  // Alice marks 'hello' [0..5) bold (expanding) AND [0..5) link (bounded)
  const aMark: Op = {
    change: makeMarkChange(len, [
      { from: 0, key: 'bold', to: 5, value: true },
      { from: 0, key: 'link', to: 5, value: 'https://platejs.org' },
      { from: 0, key: 'comment_1', to: 5, value: 'note' },
    ]),
    id: id('p1'),
    type: 'text',
  };
  // Bob inserts '!' at trailing edge 5
  const bIns: Op = {
    change: makeTextChange(len, 5, 5, [plain('!')]),
    id: id('p1'),
    type: 'text',
  };
  const [aPrime, bPrime] = transformOpLists([aMark], [bIns], base, true);
  const d1 = applyOps(applyOp(base, aMark), bPrime);
  const d2 = applyOps(applyOp(base, bIns), aPrime);
  cases += 1;
  if (canonicalOpDoc(d1) !== canonicalOpDoc(d2)) {
    failures += 1;
    detail = 'Peritext trailing-edge divergence';
  } else {
    const runs = mustTextNode(d1, id('p1')).content;
    // '!' is at index 5: must have bold=true (expanding) and NO link/comment_1 (bounded)
    const bangRun = runs.find((r) => r.kind === 'text' && r.text.includes('!'));
    if (
      !bangRun ||
      bangRun.marks?.bold !== true ||
      bangRun.marks?.link !== undefined ||
      bangRun.marks?.comment_1 !== undefined
    ) {
      failures += 1;
      detail = `Peritext boundary wrong: ${JSON.stringify(runs)}`;
    }
  }

  // 3. Overlapping bold + italic + link + comment + inline atom + concurrent split/join
  const richDoc = createOpDoc(
    [
      textNode('p1', [
        plain('ab', { bold: true }),
        atom('mention', 'u1', { bold: true }),
        plain('cd😀ef', { italic: true }),
      ]),
      textNode('p2', [atom('equation', 'eq1'), plain('gh')]),
    ],
    1
  );
  const richLen = contentLength(mustTextNode(richDoc, id('p1')).content);
  const opsRichA: Op[] = [
    {
      change: makeMarkChange(richLen, [
        { from: 1, key: 'comment_a', to: 5, value: 'cA' },
        { from: 0, key: 'bold', to: 4, value: false },
      ]),
      id: id('p1'),
      type: 'text',
    },
    {
      change: makeTextChange(richLen, 3, 3, [atom('date', 'dt1')]),
      id: id('p1'),
      type: 'text',
    },
    { at: 3, attrs: {}, id: id('p1'), newId: id('p1_s'), type: 'split' },
    { at: 3, id: id('p1'), source: id('p2'), type: 'join' },
  ];
  const opsRichB: Op[] = [
    {
      change: makeMarkChange(richLen, [
        { from: 2, key: 'link', to: 7, value: 'https://x.test' },
        { from: 1, key: 'bold', to: 7, value: true },
      ]),
      id: id('p1'),
      type: 'text',
    },
    {
      change: makeTextChange(richLen, 2, 5, [plain('Q😀')]),
      id: id('p1'),
      type: 'text',
    },
    { at: 5, attrs: {}, id: id('p1'), newId: id('p1_sb'), type: 'split' },
    { at: 5, id: id('p1'), source: id('p2'), type: 'join' },
  ];
  for (const a of opsRichA) {
    for (const b of opsRichB) {
      cases += 1;
      const [a2, b2] = transformOpLists([a], [b], richDoc, true);
      const l = applyOps(applyOp(richDoc, a), b2);
      const r = applyOps(applyOp(richDoc, b), a2);
      if (canonicalOpDoc(l) !== canonicalOpDoc(r)) {
        failures += 1;
        if (!detail) detail = `rich pair divergence: ${a.type}|${b.type}`;
      }
    }
  }

  // 4. mapPoint across text, split, join, remove
  const p1 = { id: id('p1'), offset: 4 };
  const splitCs: ChangeSet = {
    base: 1,
    effects: [],
    ops: [{ at: 3, attrs: {}, id: id('p1'), newId: id('p1_r'), type: 'split' }],
  };
  const mappedSplit = mapPoint(p1, splitCs, 1, richDoc);
  cases += 1;
  if (
    !mappedSplit ||
    mappedSplit.id !== id('p1_r') ||
    mappedSplit.offset !== 1
  ) {
    failures += 1;
    detail = `mapPoint over split failed: ${JSON.stringify(mappedSplit)}`;
  }

  results.push({
    cases,
    detail:
      detail || 'marks, Peritext edges, 1-unit atoms, surrogates, mapPoint',
    failures,
    name: 'rich-text-marks-atoms-surrogates',
  });
}

function makeSparseTableDoc(): OpDoc {
  const cell = (cellId: string, colId: string, txt: string) =>
    containerNode(
      cellId,
      [textNode(`${cellId}_p`, [plain(txt)])],
      'table_cell',
      {
        colId: id(colId),
      }
    );

  // Includes a nested sparse table inside cell r2_c1!
  const nestedTable = containerNode(
    'ntbl',
    [
      containerNode(
        'ntbl_cols',
        [
          containerNode('nc1', [], 'table_col'),
          containerNode('nc2', [], 'table_col'),
        ],
        'table_columns'
      ),
      containerNode('nr1', [cell('ncell1', 'nc1', 'inner')], 'table_row'),
    ],
    'table'
  );

  return createOpDoc(
    [
      containerNode(
        'tbl',
        [
          containerNode(
            'tbl_cols',
            [
              containerNode('c1', [], 'table_col', { width: 120 }),
              containerNode('c2', [], 'table_col', { width: 120 }),
              containerNode('c3', [], 'table_col', { width: 120 }),
            ],
            'table_columns'
          ),
          containerNode(
            'r1',
            [cell('k11', 'c1', 'A1'), cell('k13', 'c3', 'C1')],
            'table_row'
          ),
          containerNode(
            'r2',
            [
              containerNode('k21', [nestedTable], 'table_cell', {
                colId: id('c1'),
              }),
              cell('k22', 'c2', 'B2'),
            ],
            'table_row'
          ),
        ],
        'table'
      ),
    ],
    1
  );
}

function checkSparseTables(): void {
  const base = makeSparseTableDoc();
  const makeTableOps = (tag: string): Op[] => [
    // Insert column after c1
    {
      nodes: [containerNode(`c_${tag}`, [], 'table_col', { width: 100 })],
      to: { after: id('c1'), parent: id('tbl_cols') },
      type: 'insert',
    },
    // Delete column c2
    {
      id: id('c2'),
      type: 'remove',
      was: {
        gap: prevGap(base, id('c2')),
        node: mustNode(base, id('c2')),
      },
    },
    // Move column c3 before c1
    {
      from: prevGap(base, id('c3')),
      id: id('c3'),
      to: { after: null, parent: id('tbl_cols') },
      type: 'move',
    },
    // Insert row after r1
    {
      nodes: [
        containerNode(
          `r_${tag}`,
          [
            containerNode(
              `k_${tag}`,
              [textNode(`kp_${tag}`, [plain(tag)])],
              'table_cell',
              { colId: id('c1') }
            ),
          ],
          'table_row'
        ),
      ],
      to: { after: id('r1'), parent: id('tbl') },
      type: 'insert',
    },
    // Delete row r2
    {
      id: id('r2'),
      type: 'remove',
      was: {
        gap: prevGap(base, id('r2')),
        node: mustNode(base, id('r2')),
      },
    },
    // Move row r2 before r1 (after tbl_cols)
    {
      from: prevGap(base, id('r2')),
      id: id('r2'),
      to: { after: id('tbl_cols'), parent: id('tbl') },
      type: 'move',
    },
    // Concurrent empty sparse cell materialization at (r1, c2)
    {
      nodes: [
        containerNode(
          `mat_${tag}`,
          [textNode(`matp_${tag}`, [plain(`cell_${tag}`)])],
          'table_cell',
          { colId: id('c2') }
        ),
      ],
      to: { after: id('k11'), parent: id('r1') },
      type: 'insert',
    },
    // Edit text in cell k22 (whose column c2 may concurrently be deleted/moved)
    {
      change: makeTextChange(2, 2, 2, [plain(tag)]),
      id: id('k22_p'),
      type: 'text',
    },
    // Nested table column insert
    {
      nodes: [containerNode(`nc_${tag}`, [], 'table_col')],
      to: { after: id('nc1'), parent: id('ntbl_cols') },
      type: 'insert',
    },
  ];

  const opsA = makeTableOps('A');
  const opsB = makeTableOps('B');
  let cases = 0;
  let failures = 0;
  let detail = '';

  const verifyTablesRectangular = (doc: OpDoc): boolean => {
    const tbl = findNode(doc, id('tbl'));
    if (
      tbl &&
      tbl.node.kind === 'container' &&
      !isSparseTableRectangular(tbl.node, tbl.id)
    ) {
      return false;
    }
    const ntbl = findNode(doc, id('ntbl'));
    if (
      ntbl &&
      ntbl.node.kind === 'container' &&
      !isSparseTableRectangular(ntbl.node, ntbl.id)
    ) {
      return false;
    }
    return true;
  };

  for (const a of opsA) {
    for (const b of opsB) {
      cases += 1;
      const [a2, b2] = transformOpLists([a], [b], base, true);
      const l = applyOps(applyOp(base, a), b2);
      const r = applyOps(applyOp(base, b), a2);
      if (canonicalOpDoc(l) !== canonicalOpDoc(r)) {
        failures += 1;
        if (!detail) detail = `table divergence ${a.type}|${b.type}`;
      } else if (!verifyTablesRectangular(l)) {
        failures += 1;
        if (!detail) detail = `ragged table produced by ${a.type}|${b.type}`;
      }
    }
  }

  // Verify sparse cell projection fills missing cells without ragged rows
  const grid = projectSparseTable(
    mustContainerNode(base, id('tbl')),
    id('tbl')
  );
  cases += 1;
  if (
    grid.columns.length !== 3 ||
    grid.rows.length !== 2 ||
    grid.rows[0].cells[1].nodes.length !== 0 ||
    grid.rows[1].cells[2].nodes.length !== 0
  ) {
    failures += 1;
    detail = 'sparse table projection mismatch';
  }

  results.push({
    cases,
    detail: detail || '0 divergences, 0 ragged tables (incl. nested table)',
    failures,
    name: 'sparse-tables',
  });
}

function checkImplicitUntouchedIds(): void {
  let cases = 0;
  let failures = 0;
  let detail = '';

  const makeRaw = (): readonly OpNode[] => [
    textNode(undefined, [plain('zero')]),
    textNode(undefined, [plain('one')]),
    containerNode(undefined, [
      textNode(undefined, [plain('nested-0')]),
      textNode(undefined, [plain('nested-1')]),
    ]),
    textNode(undefined, [plain('three')]),
  ];

  // Two independent clients boot the exact same raw nodes at baseRev = 7 (zero persisted IDs)
  const clientA = createOpDoc(makeRaw(), 7);
  const clientB = createOpDoc(makeRaw(), 7);

  // Check exact agreement on all implicit IDs (top-level + nested)
  const paths: ReadonlyArray<readonly number[]> = [
    [0],
    [1],
    [2],
    [2, 0],
    [2, 1],
    [3],
  ];
  for (const path of paths) {
    cases += 1;
    const idA = resolveIdAtPath(clientA, path);
    const idB = resolveIdAtPath(clientB, path);
    if (!idA || idA !== idB) {
      failures += 1;
      detail = `implicit ID mismatch at ${JSON.stringify(path)}: ${idA} vs ${idB}`;
    }
  }

  // Client A deletes block 0 (shifting untouched siblings 1, 2, 3 via BaseOrdinalRuns!),
  // while Client B concurrently edits untouched nested block [2, 1] and moves untouched block [3]!
  const id0 = mustIdAtPath(clientA, [0]);
  const id2_1 = mustIdAtPath(clientB, [2, 1]);
  const id3 = mustIdAtPath(clientB, [3]);

  const opA: Op = {
    id: id0,
    type: 'remove',
    was: { gap: prevGap(clientA, id0), node: mustNode(clientA, id0) },
  };
  const opsB: Op[] = [
    { change: makeTextChange(8, 8, 8, [plain('!')]), id: id2_1, type: 'text' },
    {
      from: prevGap(clientB, id3),
      id: id3,
      to: { after: null, parent: ROOT_NODE_ID },
      type: 'move',
    },
  ];

  const [aPrime, bPrime] = transformOpLists([opA], opsB, clientA, true);
  const finalA = applyOps(applyOp(clientA, opA), bPrime);
  const finalB = applyOps(applyOps(clientB, opsB), aPrime);
  cases += 1;
  if (canonicalOpDoc(finalA) !== canonicalOpDoc(finalB)) {
    failures += 1;
    detail = 'implicit ID concurrent edit/delete/move diverged';
  }

  // Verify untouched sibling [1] STILL resolves to r7:1 even after block 0 was deleted!
  cases += 1;
  const afterDelA = applyOp(clientA, opA);
  if (resolveIdAtPath(afterDelA, [0]) !== id('r7:1')) {
    failures += 1;
    detail = `untouched run shifted wrong: got ${resolveIdAtPath(afterDelA, [0])}`;
  }

  // Verify undo of opA restores exact original doc with identical canonical form
  cases += 1;
  const invA = invert({ base: 7, effects: [], ops: [opA] }, clientA);
  if (canonicalOpDoc(apply(afterDelA, invA)) !== canonicalOpDoc(clientA)) {
    failures += 1;
    detail = 'undo on implicit-ID doc failed';
  }

  results.push({
    cases,
    detail:
      detail || 'zero-scan implicit (baseRev, ordinal) agreement & convergence',
    failures,
    name: 'implicit-untouched-ids',
  });
}

function checkThreeWayServerAndUndoAfterRemote(): void {
  const base = makeRichBaseDoc();
  const rng = new Rng(777);
  const trials = LIGHT ? 400 : 2500;
  let cases = 0;
  let failures = 0;
  let detail = '';

  const permutations: ReadonlyArray<readonly [number, number, number]> = [
    [0, 1, 2],
    [0, 2, 1],
    [1, 0, 2],
    [1, 2, 0],
    [2, 0, 1],
    [2, 1, 0],
  ];

  for (let t = 0; t < trials; t += 1) {
    const [ops0] = randomOpList(base, rng, 'C0', 1 + rng.int(2));
    const [ops1] = randomOpList(base, rng, 'C1', 1 + rng.int(2));
    const [ops2] = randomOpList(base, rng, 'C2', 1 + rng.int(2));
    const clientOrig = [ops0, ops1, ops2];
    const order = permutations[t % 6];

    // Central server accepts changes in `order`, server-committed ops always win ties ('before')
    let serverDoc = base;
    const serverHistory: Array<{
      readonly baseDoc: OpDoc;
      readonly clientIdx: number;
      readonly ops: readonly Op[];
    }> = [];

    for (const cIdx of order) {
      let incoming: readonly Op[] = clientOrig[cIdx];
      for (const h of serverHistory) {
        const [incPrime] = transformOpLists(incoming, h.ops, h.baseDoc, false);
        incoming = incPrime;
      }
      serverHistory.push({
        baseDoc: serverDoc,
        clientIdx: cIdx,
        ops: incoming,
      });
      serverDoc = applyOps(serverDoc, incoming);
    }

    // Each client starts with its own local change applied, then receives the server log
    const serverCanon = canonicalOpDoc(serverDoc);
    for (let cIdx = 0; cIdx < 3; cIdx += 1) {
      cases += 1;
      let localDoc = applyOps(base, clientOrig[cIdx]);
      let pending: readonly Op[] = clientOrig[cIdx];
      let acked = false;

      for (const h of serverHistory) {
        if (h.clientIdx === cIdx) {
          pending = [];
          acked = true;
          continue;
        }
        if (acked) {
          localDoc = applyOps(localDoc, h.ops);
        } else {
          // Server op `h.ops` wins ties ('before') over local `pending`
          const [remoteForLocal, nextPending] = transformOpLists(
            h.ops,
            pending,
            h.baseDoc,
            true
          );
          localDoc = applyOps(localDoc, remoteForLocal);
          pending = nextPending;
        }
      }

      if (canonicalOpDoc(localDoc) !== serverCanon) {
        failures += 1;
        if (!detail) {
          detail = `3-way server divergence at trial ${t}, client ${cIdx}`;
        }
      }
    }
  }

  // Undo after remote ops (+ redo + 2-client convergence after undo)
  const undoTrials = LIGHT ? 400 : 2000;
  for (let t = 0; t < undoTrials; t += 1) {
    cases += 1;
    const [opsA, sA] = randomOpList(base, rng, 'UA', 1 + rng.int(2));
    const [opsB, sB] = randomOpList(base, rng, 'UB', 1 + rng.int(2));
    if (opsA.length === 0 || opsB.length === 0) continue;

    try {
      const csA: ChangeSet = { base: 1, effects: [], ops: opsA };
      const invA = invert(csA, base);

      const [aPrime, bPrime] = transformOpLists(opsA, opsB, base, true);
      const sAB = applyOps(sA, bPrime);
      const sBA = applyOps(sB, aPrime);
      if (canonicalOpDoc(sAB) !== canonicalOpDoc(sBA)) {
        failures += 1;
        if (!detail) detail = `undo-setup divergence at trial ${t}`;
        continue;
      }

      // Client A transforms its undo `invA` across received remote `bPrime` (base = sA)
      const invAOverRemote = transform(
        invA,
        { base: 1, effects: [], ops: bPrime },
        sA,
        'after'
      );
      const afterUndoA = apply(sAB, invAOverRemote);
      // Client B applies Client A's undo ops directly (they're already on sAB === sBA!)
      const afterUndoB = apply(sBA, invAOverRemote);
      if (canonicalOpDoc(afterUndoA) !== canonicalOpDoc(afterUndoB)) {
        failures += 1;
        if (!detail) {
          detail = `undo-after-remote convergence failed at trial ${t}`;
        }
        continue;
      }

      // Redo restores sAB cleanly!
      const redoA = invert(invAOverRemote, sAB);
      if (canonicalOpDoc(apply(afterUndoA, redoA)) !== canonicalOpDoc(sAB)) {
        failures += 1;
        if (!detail) detail = `redo-after-remote failed at trial ${t}`;
      }
    } catch (error: unknown) {
      failures += 1;
      if (!detail) {
        detail = `undo-after-remote threw at trial ${t}: ${(error as Error).message} | A=${JSON.stringify(opsA)} | B=${JSON.stringify(opsB)}`;
      }
    }
  }

  // Deterministic commuting undo-after-remote test: A edits block 'a', B edits block 'b'; A undoes -> B's edit intact, A undone!
  cases += 1;
  const editA: ChangeSet = {
    base: 1,
    effects: [],
    ops: [
      {
        change: makeTextChange(3, 0, 0, [plain('AAA')]),
        id: id('a'),
        type: 'text',
      },
    ],
  };
  const editB: ChangeSet = {
    base: 1,
    effects: [],
    ops: [
      {
        change: makeTextChange(3, 0, 0, [plain('BBB')]),
        id: id('b'),
        type: 'text',
      },
    ],
  };
  const sA = apply(base, editA);
  const invA = invert(editA, base);
  const bPrime = transform(editB, editA, base, 'after');
  const sAB = apply(sA, bPrime);
  const invAOverB = transform(invA, bPrime, sA, 'after');
  const undone = apply(sAB, invAOverB);
  if (canonicalOpDoc(undone) !== canonicalOpDoc(apply(base, editB))) {
    failures += 1;
    detail =
      'commuting undo-after-remote failed to restore exact apply(base, B)';
  }

  results.push({
    cases,
    detail: detail || '3-way server OT + undo/redo after remote ops converged',
    failures,
    name: '3way-server-and-undo-after-remote',
  });
}

async function checkEgWalkerCompatibility(): Promise<void> {
  let cases = 0;
  let failures = 0;
  let detail = '';

  // 1. Targeted dangling-`after` stress test:
  // Peer A deletes node `a`, Peer B inserts `x` after `a`, Peer C inserts `y` after `a`,
  // Peer D moves `d` after `a` — replayed in all arrival permutations!
  const base = makeRichBaseDoc();
  const danglingSpans: readonly OpEventSpan[] = [
    {
      actor: 'alice',
      ops: [
        {
          id: id('a'),
          type: 'remove',
          was: {
            gap: prevGap(base, id('a')),
            node: mustNode(base, id('a')),
          },
        },
      ],
      parents: [],
      seq: 1,
    },
    {
      actor: 'bob',
      ops: [
        {
          nodes: [textNode('x', [plain('X')])],
          to: { after: id('a'), parent: ROOT_NODE_ID },
          type: 'insert',
        },
      ],
      parents: [],
      seq: 1,
    },
    {
      actor: 'carol',
      ops: [
        {
          nodes: [textNode('y', [plain('Y')])],
          to: { after: id('a'), parent: ROOT_NODE_ID },
          type: 'insert',
        },
      ],
      parents: [],
      seq: 1,
    },
    {
      actor: 'dave',
      ops: [
        {
          from: prevGap(base, id('d')),
          id: id('d'),
          to: { after: id('a'), parent: ROOT_NODE_ID },
          type: 'move',
        },
      ],
      parents: [],
      seq: 1,
    },
    // Critical merge follow-up span depending on all 4 concurrent tips
    {
      actor: 'alice',
      ops: [
        {
          nodes: [textNode('after_merge', [plain('OK')])],
          to: { after: null, parent: ROOT_NODE_ID },
          type: 'insert',
        },
      ],
      parents: [
        { actor: 'alice', seq: 1 },
        { actor: 'bob', seq: 1 },
        { actor: 'carol', seq: 1 },
        { actor: 'dave', seq: 1 },
      ],
      seq: 2,
    },
    // Post-critical-version span starts a fresh second window with zero transient state
    {
      actor: 'bob',
      ops: [
        {
          change: makeTextChange(2, 2, 2, [plain('!')]),
          id: id('after_merge'),
          type: 'text',
        },
      ],
      parents: [{ actor: 'alice', seq: 2 }],
      seq: 2,
    },
  ];

  const expectedReplay = replayOpDag(base, danglingSpans);
  const expectedCanon = canonicalOpDoc(expectedReplay.doc);
  // Check multiple permutations of arrival order
  const arrivalPerms = [
    [0, 1, 2, 3, 4, 5],
    [5, 3, 2, 1, 0, 4],
    [4, 2, 5, 0, 3, 1],
    [1, 3, 4, 0, 2, 5],
    [2, 0, 1, 5, 4, 3],
  ];
  for (const perm of arrivalPerms) {
    cases += 1;
    const replayed = replayOpDag(
      base,
      perm.map((idx) => danglingSpans[idx])
    );
    if (canonicalOpDoc(replayed.doc) !== expectedCanon) {
      failures += 1;
      detail = `dangling-after DAG permutation diverged: ${perm}`;
    }
    if (replayed.criticalWindowCount < 2) {
      failures += 1;
      detail = `expected >= 2 critical windows, got ${replayed.criticalWindowCount}`;
    }
  }

  // 2. Randomized 3-peer offline divergent DAGs replayed in shuffled arrival orders
  const rng = new Rng(2026);
  const dagTrials = LIGHT ? 150 : 800;
  for (let t = 0; t < dagTrials; t += 1) {
    cases += 1;
    const [a1, sA1] = randomOpList(base, rng, 'EA', 1);
    const [b1, sB1] = randomOpList(base, rng, 'EB', 1);
    const [c1] = randomOpList(base, rng, 'EC', 1);
    const [a2] = randomOpList(sA1, rng, 'EA2', 1);
    const [b2] = randomOpList(sB1, rng, 'EB2', 1);
    const spans: OpEventSpan[] = [
      { actor: 'a', ops: a1, parents: [], seq: 1 },
      { actor: 'b', ops: b1, parents: [], seq: 1 },
      { actor: 'c', ops: c1, parents: [], seq: 1 },
      { actor: 'a', ops: a2, parents: [{ actor: 'a', seq: 1 }], seq: 2 },
      { actor: 'b', ops: b2, parents: [{ actor: 'b', seq: 1 }], seq: 2 },
    ];
    try {
      const r1 = replayOpDag(base, spans);
      const r2 = replayOpDag(base, [...spans].reverse());
      if (canonicalOpDoc(r1.doc) !== canonicalOpDoc(r2.doc)) {
        failures += 1;
        if (!detail) detail = `random DAG divergence at trial ${t}`;
      }
    } catch (error: unknown) {
      failures += 1;
      if (!detail) {
        detail = `random DAG threw at trial ${t}: ${(error as Error).message}`;
      }
    }
  }

  // 3. Direct parity between `replayOpDag` and live `EgWalkerBranchSession` (no op-adapter bridge).
  const opDocSummary = (doc: OpDoc) =>
    doc.root.children.map((child) => ({
      id: child.id,
      text:
        child.kind === 'text'
          ? child.content
              .map((item) => (item.kind === 'text' ? item.text : ''))
              .join('')
          : '',
      type: child.type,
    }));
  const docValSummary = (doc: DocumentValue) =>
    doc.children.map((child) => {
      const el = child as {
        readonly children?: ReadonlyArray<{ readonly text?: string }>;
        readonly id?: string;
        readonly type?: string;
      };
      return {
        id: el.id,
        text: (el.children ?? []).map((c) => c.text ?? '').join(''),
        type: el.type,
      };
    });

  const basePlateDoc: DocumentValue = {
    children: [
      { children: [{ text: 'hello world' }], id: 'p1', type: 'p' },
      { children: [{ text: 'second line' }], id: 'p2', type: 'p' },
    ],
  };
  const baseOp = createOpDoc(
    [
      textNode('p1', [plain('hello world')]),
      textNode('p2', [plain('second line')]),
    ],
    1
  );

  // Pure-text offline divergence through real EgWalkerBranchSession vs core/op replayOpDag
  const aliceOp: ChangeSet = {
    base: 1,
    effects: [],
    ops: [
      {
        change: makeTextChange(11, 5, 5, [plain(' brave')]),
        id: id('p1'),
        type: 'text',
      },
    ],
  };
  const bobOp: ChangeSet = {
    base: 1,
    effects: [],
    ops: [
      {
        change: makeTextChange(11, 11, 11, [plain('!')]),
        id: id('p1'),
        type: 'text',
      },
    ],
  };
  const aliceSteps: readonly Step[] = [
    {
      insert: ' brave',
      kind: 'spliceText',
      offset: 5,
      path: [0, 0],
      removed: '',
    },
  ];
  const bobSteps: readonly Step[] = [
    {
      insert: '!',
      kind: 'spliceText',
      offset: 11,
      path: [0, 0],
      removed: '',
    },
  ];

  // Run both peers through live `EgWalkerBranchSession` and cross-merge!
  const sessAlice = new EgWalkerBranchSession({
    actorId: 'alice',
    baseDocument: basePlateDoc,
  });
  const sessBob = new EgWalkerBranchSession({
    actorId: 'bob',
    baseDocument: basePlateDoc,
  });
  sessAlice.appendLocal(aliceSteps, 1000);
  sessBob.appendLocal(bobSteps, 1001);

  const mergedOnAlice = await sessAlice.mergeBranch(sessBob.serialize());
  const mergedOnBob = await sessBob.mergeBranch(sessAlice.serialize());
  const opDagMerged = replayOpDag(baseOp, [
    { actor: 'alice', ops: aliceOp.ops, parents: [], seq: 1 },
    { actor: 'bob', ops: bobOp.ops, parents: [], seq: 1 },
  ]);

  cases += 1;
  const opDagSummary = opDocSummary(opDagMerged.doc);
  if (
    !sameValue(mergedOnAlice.document, mergedOnBob.document) ||
    !sameValue(docValSummary(mergedOnAlice.document), opDagSummary) ||
    mergedOnAlice.stats.transientTombstones !== 0 ||
    mergedOnBob.stats.transientTombstones !== 0
  ) {
    failures += 1;
    detail = `EgWalker live session mismatch: alice=${JSON.stringify(mergedOnAlice.document)} opDag=${JSON.stringify(opDagSummary)}`;
  }

  // Structural offline merge (delete block p1 + insert new block after p1) via live EgWalkerBranchSession!
  const structAliceOp: ChangeSet = {
    base: 1,
    effects: [],
    ops: [
      {
        id: id('p1'),
        type: 'remove',
        was: {
          gap: prevGap(baseOp, id('p1')),
          node: mustNode(baseOp, id('p1')),
        },
      },
    ],
  };
  const structBobOp: ChangeSet = {
    base: 1,
    effects: [],
    ops: [
      {
        nodes: [textNode('p3', [plain('new third')])],
        to: { after: id('p1'), parent: ROOT_NODE_ID },
        type: 'insert',
      },
    ],
  };
  const sSessA = new EgWalkerBranchSession({
    actorId: 'alice',
    baseDocument: basePlateDoc,
  });
  const sSessB = new EgWalkerBranchSession({
    actorId: 'bob',
    baseDocument: basePlateDoc,
  });
  sSessA.appendLocal(
    [
      {
        index: 0,
        insert: [],
        kind: 'spliceChildren',
        path: [],
        removed: [basePlateDoc.children[0]],
      },
    ],
    2000
  );
  sSessB.appendLocal(
    [
      {
        index: 1,
        insert: [{ children: [{ text: 'new third' }], id: 'p3', type: 'p' }],
        kind: 'spliceChildren',
        path: [],
        removed: [],
      },
    ],
    2001
  );
  const sMergeA = await sSessA.mergeBranch(sSessB.serialize());
  const sMergeB = await sSessB.mergeBranch(sSessA.serialize());
  const sOpDag = replayOpDag(baseOp, [
    { actor: 'alice', ops: structAliceOp.ops, parents: [], seq: 1 },
    { actor: 'bob', ops: structBobOp.ops, parents: [], seq: 1 },
  ]);
  cases += 1;
  if (
    !sameValue(sMergeA.document, sMergeB.document) ||
    !sameValue(docValSummary(sMergeA.document), opDocSummary(sOpDag.doc))
  ) {
    failures += 1;
    detail = `EgWalker structural parity failed`;
  }

  results.push({
    cases,
    detail:
      detail ||
      '0 dangling-after errors, 0 steady-state tombstones, live EgWalker parity',
    failures,
    name: 'eg-walker-offline-dag',
  });
}

function hasUniqueNodeIds(doc: OpDoc): boolean {
  const seen = new Set<NodeId>([doc.rootId]);
  const { all } = collectNodes(doc);
  for (const { id: nid } of all) {
    if (seen.has(nid)) return false;
    seen.add(nid);
  }
  return true;
}

function checkMutationKillRate(): void {
  const allRuleIds = Object.keys(OP_RULE_NAMES)
    .map(Number)
    .sort((a, b) => a - b);

  const resurrectDoc = createOpDoc([textNode('p1', [plain('hello')])], 1);
  const resurrectA: Op = {
    nodes: [textNode('resurrected', [plain('R')])],
    to: { after: null, parent: ROOT_NODE_ID },
    type: 'insert',
  };
  const resurrectB: Op = {
    nodes: [textNode('resurrected', [plain('R')])],
    to: { after: id('p1'), parent: ROOT_NODE_ID },
    type: 'insert',
  };

  // Verify every rule is exercised by our suite
  const { hits } = trackOpRuleHits(() => {
    runExhaustivePairs(false);
    checkRichTextMarksAtomsSurrogates();
    transformOpLists([resurrectA], [resurrectB], resurrectDoc, true);
  });
  // Remove duplicate rich-text result pushed during tracking
  results.pop();

  const unreached = allRuleIds.filter((r) => !hits.has(r));
  assertReached(
    'all-op-transform-rules-exercised',
    unreached.length === 0,
    unreached.map((r) => `${r}:${OP_RULE_NAMES[r]}`).join(', ')
  );

  // Targeted fast killer per rule class (runs exhaustive + focused mark/join/split checks)
  const detectMutant = (): boolean => {
    // 1. Check rich text Peritext / mark-split / mark-join / mark-tie rules (31-34)
    const rich = createOpDoc(
      [textNode('p1', [plain('hello world')]), textNode('p2', [plain('!')])],
      1
    );
    const markPairs: ReadonlyArray<[Op, Op]> = [
      // Rule 31: mark-same-key-tie
      [
        {
          change: makeMarkChange(11, [
            { from: 0, key: 'bold', to: 5, value: true },
          ]),
          id: id('p1'),
          type: 'text',
        },
        {
          change: makeMarkChange(11, [
            { from: 0, key: 'bold', to: 5, value: false },
          ]),
          id: id('p1'),
          type: 'text',
        },
      ],
      // Rule 32: mark-peritext-expanding-boundary
      [
        {
          change: makeMarkChange(11, [
            { from: 0, key: 'bold', to: 5, value: true },
          ]),
          id: id('p1'),
          type: 'text',
        },
        {
          change: makeTextChange(11, 5, 5, [plain('X')]),
          id: id('p1'),
          type: 'text',
        },
      ],
      // Rule 33: mark-over-split
      [
        {
          change: makeMarkChange(11, [
            { from: 2, key: 'bold', to: 8, value: true },
          ]),
          id: id('p1'),
          type: 'text',
        },
        { at: 5, attrs: {}, id: id('p1'), newId: id('p1_s'), type: 'split' },
      ],
      // Rule 34: mark-over-join-skip-source
      [
        {
          change: makeMarkChange(11, [
            { from: 2, key: 'bold', to: 8, value: true },
          ]),
          id: id('p1'),
          type: 'text',
        },
        { at: 5, id: id('p1'), source: id('p2'), type: 'join' },
      ],
      // Rule 36: insert-duplicate-id-resurrection (concurrent undo restoring same node ID)
      [
        {
          nodes: [textNode('resurrected', [plain('R')])],
          to: { after: null, parent: ROOT_NODE_ID },
          type: 'insert',
        },
        {
          nodes: [textNode('resurrected', [plain('R')])],
          to: { after: id('p1'), parent: ROOT_NODE_ID },
          type: 'insert',
        },
      ],
    ];
    for (const [a, b] of markPairs) {
      try {
        const [a2, b2] = transformOpLists([a], [b], rich, true);
        const l = applyOps(applyOp(rich, a), b2);
        const r = applyOps(applyOp(rich, b), a2);
        if (
          canonicalOpDoc(l) !== canonicalOpDoc(r) ||
          !hasUniqueNodeIds(l) ||
          !hasUniqueNodeIds(r)
        ) {
          return true;
        }
      } catch {
        return true;
      }
    }

    // 2. Check rule 32's semantic expectation directly (expanding mark must cover trailing insert)
    {
      const a: Op = {
        change: makeMarkChange(11, [
          { from: 0, key: 'bold', to: 5, value: true },
        ]),
        id: id('p1'),
        type: 'text',
      };
      const b: Op = {
        change: makeTextChange(11, 5, 5, [plain('X')]),
        id: id('p1'),
        type: 'text',
      };
      const [, b2] = transformOpLists([a], [b], rich, true);
      const after = applyOps(applyOp(rich, a), b2);
      const runs = mustTextNode(after, id('p1')).content;
      const xRun = runs.find((r) => r.kind === 'text' && r.text.includes('X'));
      if (!xRun || xRun.marks?.bold !== true) return true;
    }

    // 3. Exhaustive pair check catches rules 1..30!
    if (runExhaustivePairs(false).bad > 0) return true;

    return false;
  };

  const survivors: string[] = [];
  for (const ruleId of allRuleIds) {
    const killed = runWithDisabledOpRule(ruleId, detectMutant);
    if (!killed) {
      survivors.push(`${ruleId}:${OP_RULE_NAMES[ruleId]}`);
    }
  }

  results.push({
    cases: allRuleIds.length,
    detail:
      survivors.length === 0
        ? `${allRuleIds.length}/${allRuleIds.length} mutants killed (100%)`
        : `SURVIVORS: ${survivors.join(', ')}`,
    failures: survivors.length,
    name: 'mutation-kill-rate',
  });
}

function checkBootSpeedAndMemory10k(): void {
  const N = 10_000;
  const rawBlocks: OpTextNode[] = new Array(N);
  for (let i = 0; i < N; i += 1) {
    rawBlocks[i] = {
      content: [
        { kind: 'text', text: `Paragraph ${i} with sample text content.` },
      ],
      kind: 'text',
      type: 'p',
    };
  }

  // Warmup
  for (let w = 0; w < 5; w += 1) {
    createOpDoc(rawBlocks, 1);
  }

  // Measure median boot time over 25 runs
  const times: number[] = [];
  let booted!: OpDoc;
  for (let i = 0; i < 25; i += 1) {
    const t0 = performance.now();
    booted = createOpDoc(rawBlocks, 1);
    const t1 = performance.now();
    times.push(t1 - t0);
  }
  times.sort((a, b) => a - b);
  const medianBootMs = times[Math.floor(times.length / 2)];

  // Measure retained heap overhead of `createOpDoc` over raw blocks
  const gc = (globalThis as { Bun?: { gc?: (sync?: boolean) => void } }).Bun
    ?.gc;
  gc?.(true);
  const heapBefore = process.memoryUsage().heapUsed;
  const docs: OpDoc[] = [];
  for (let i = 0; i < 50; i += 1) {
    docs.push(createOpDoc(rawBlocks, i + 1));
  }
  gc?.(true);
  const heapAfter = process.memoryUsage().heapUsed;
  // Estimate raw 10k block footprint (~1.6 MB baseline) vs per-doc wrapper delta
  const perDocBytes = Math.max(0, (heapAfter - heapBefore) / 50);
  const rawEstimateBytes = N * 160;
  const heapPct = (perDocBytes / rawEstimateBytes) * 100;

  // Also verify O(1)/O(log R) cold lookup + edit at block 5000 + delete at block 0
  const tLookup0 = performance.now();
  const id5000 = mustIdAtPath(booted, [5000]);
  const edited = applyOp(booted, {
    change: makeTextChange(
      contentLength(mustTextNode(booted, id5000).content),
      0,
      0,
      [plain('!')]
    ),
    id: id5000,
    type: 'text',
  });
  const id0 = mustIdAtPath(edited, [0]);
  const afterDel0 = applyOp(edited, {
    id: id0,
    type: 'remove',
    was: { gap: prevGap(edited, id0), node: mustNode(edited, id0) },
  });
  const id5000AfterDel = resolveIdAtPath(afterDel0, [4999]);
  const editMs = performance.now() - tLookup0;

  let failures = 0;
  const errs: string[] = [];
  if (medianBootMs > 0.5) {
    failures += 1;
    errs.push(`boot ${medianBootMs.toFixed(4)}ms > 0.5ms`);
  }
  if (heapPct > 5) {
    failures += 1;
    errs.push(`heap +${heapPct.toFixed(2)}% > 5%`);
  }
  if (id5000 !== id('r1:5000') || id5000AfterDel !== id('r1:5000')) {
    failures += 1;
    errs.push(`10k implicit ID drift: ${id5000} -> ${id5000AfterDel}`);
  }
  // Keep `docs` alive through heap measurement
  if (docs.length !== 50) failures += 1;

  results.push({
    cases: 3,
    detail:
      errs.join('; ') ||
      `10k boot=${medianBootMs.toFixed(4)}ms (<=0.5ms), heap=+${heapPct.toFixed(3)}% (<=5%), edit+del0=${editMs.toFixed(2)}ms`,
    failures,
    name: 'memory-speed-10k-boot',
  });
}

async function main(): Promise<void> {
  const start = performance.now();

  // Calibration canary: prove our TP1 verifier actually fails on a corrupted transform rule!
  assertCalibration('tp1-corrupted-text-tie-fails', 'TP1_DIVERGENCE', () => {
    const res = runWithDisabledOpRule(7, () => runExhaustivePairs(false));
    if (res.bad > 0) {
      throw new Error(
        `TP1_DIVERGENCE: ${res.bad} pairs diverged (${res.firstEx})`
      );
    }
  });

  checkUndoAndCompose();

  const exhaustive = runExhaustivePairs(true);
  const pct = (n: number) => `${((100 * n) / exhaustive.pairs).toFixed(1)}%`;
  results.push({
    cases: exhaustive.pairs,
    detail:
      exhaustive.firstEx ||
      `conflicts=${pct(exhaustive.semConflicts)}, address-shift rewrites: path=${pct(exhaustive.pathRewrites)} pos=${pct(exhaustive.posRewrites)} id=0.0%`,
    failures: exhaustive.bad,
    name: 'exhaustive-tp1-pairs',
  });

  checkRandomPairsAndHistories();
  checkRichTextMarksAtomsSurrogates();
  checkSparseTables();
  checkImplicitUntouchedIds();
  checkThreeWayServerAndUndoAfterRemote();
  await checkEgWalkerCompatibility();
  checkMutationKillRate();
  checkBootSpeedAndMemory10k();

  const elapsedMs = performance.now() - start;
  const totalCases = results.reduce((acc, r) => acc + r.cases, 0);
  const totalFailures = results.reduce((acc, r) => acc + r.failures, 0);

  console.log(
    `\nWave 0C op-invariants (${LIGHT ? 'light' : 'full'}) — ${totalCases.toLocaleString()} cases, ${totalFailures} failures in ${(elapsedMs / 1000).toFixed(2)}s`
  );
  console.log('─'.repeat(110));
  for (const row of results) {
    const badge = row.failures === 0 ? 'PASS' : 'FAIL';
    console.log(
      `${badge.padEnd(5)} ${row.name.padEnd(34)} ${String(row.cases).padStart(8)} cases  ${String(row.failures).padStart(4)} fail  ${row.detail}`
    );
  }
  console.log('─'.repeat(110));

  if (totalFailures > 0) {
    process.exit(1);
  }
}

void main();
