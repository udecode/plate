import {
  createChunkedDocValue,
  getDocMainChunks,
  getRootChunks,
  readChunkedRoot,
} from '../chunk-list';
import { getOwn, isSafeObjectKey, pathStartsWith } from '../clone';
import type { BatchSpliceGroup, BatchSpliceOp } from '../contracts';
import { failErr as fail } from '../plugin-utils';
import { countWork } from '../ports';
import type { StepNodeObserver } from '../steps';
import type {
  Descendant,
  DocumentValue,
  ElementNode,
  Path,
  Step,
} from '../types';
import { isElementNode } from '../types';

type PointStep = Extract<
  Step,
  { readonly kind: 'setLeafMarks' | 'setProps' | 'spliceText' }
>;

interface PathTrie<T> {
  children?: Map<number, PathTrie<T>>;
  items?: T[];
}

function addToTrie<T>(root: PathTrie<T>, path: Path, item: T): void {
  let cur = root;
  for (const seg of path) {
    cur.children ??= new Map();
    const kids = cur.children;
    let next = kids.get(seg);
    if (!next) {
      next = {};
      kids.set(seg, next);
    }
    cur = next;
  }
  (cur.items ??= []).push(item);
}

const getNamed = (doc: DocumentValue, root: string) =>
  (isSafeObjectKey(root) ? getOwn(doc.roots, root) : undefined) ??
  fail(`Unknown root "${root}"`);

const withNamed = (
  doc: DocumentValue,
  root: string,
  list: readonly Descendant[]
) =>
  createChunkedDocValue(
    getDocMainChunks(doc),
    { ...doc.roots, [root]: readChunkedRoot(getRootChunks(list)) },
    doc.records,
    doc.meta
  );

function spliceListOnce(
  list: readonly Descendant[],
  ops: readonly BatchSpliceOp[],
  prepareOp: (
    list: readonly Descendant[],
    op: BatchSpliceOp
  ) => readonly Descendant[]
): Descendant[] {
  const sorted =
    ops.length > 1 ? ops.slice().sort((a, b) => a.index - b.index) : ops;
  let prevEnd = 0;
  for (const op of sorted) {
    if (op.index < prevEnd || op.index + op.deleteCount > list.length) {
      fail('Overlapping or out-of-bounds BatchSpliceOp');
    }
    prevEnd = op.index + op.deleteCount;
  }
  const out: Descendant[] = [];
  let cursor = 0;
  for (const op of sorted) {
    for (let k = cursor; k < op.index; k += 1) out.push(list[k]);
    out.push(...prepareOp(list, op));
    cursor = op.index + op.deleteCount;
  }
  for (let k = cursor; k < list.length; k += 1) out.push(list[k]);
  countWork('sequence.copy', out.length);
  return out;
}

function applySpliceTrie(
  list: readonly Descendant[],
  trie: PathTrie<BatchSpliceOp>,
  onReplace: ((prev: object, next: object) => void) | undefined,
  prepareOp: (
    list: readonly Descendant[],
    op: BatchSpliceOp
  ) => readonly Descendant[]
): Descendant[] {
  const nextList = trie.items?.length
    ? spliceListOnce(list, trie.items, prepareOp)
    : (countWork('sequence.copy', list.length), list.slice());
  if (trie.children) {
    for (const [idx, sub] of trie.children) {
      const child = nextList[idx];
      if (!child || !isElementNode(child)) {
        fail(`Expected element at index ${idx} in batchSplice`);
      }
      const updated: ElementNode = {
        ...child,
        children: applySpliceTrie(child.children, sub, onReplace, prepareOp),
      };
      countWork('allocatedNodes');
      onReplace?.(child, updated);
      nextList[idx] = updated;
    }
  }
  return nextList;
}

/** Applies a `BatchSpliceGroup` in a single CoW pass, copying shared ancestor spines once. */
export function applyBatchSpliceGroup(
  value: DocumentValue,
  group: BatchSpliceGroup,
  observer: StepNodeObserver | undefined,
  prepareOp: (
    list: readonly Descendant[],
    op: BatchSpliceOp
  ) => readonly Descendant[]
): DocumentValue {
  if (!group.ops.length) return value;
  const onReplace =
    typeof observer === 'function' ? observer : observer?.preserveNodeKey;
  const normRoot =
    group.root === 'main' || group.root === '' ? undefined : group.root;
  const trie: PathTrie<BatchSpliceOp> = {};
  for (const op of group.ops) {
    if (
      group.ownerPath.length &&
      !pathStartsWith(op.parentPath, group.ownerPath)
    ) {
      fail('BatchSpliceOp parentPath outside ownerPath');
    }
    addToTrie(trie, op.parentPath, op);
  }
  if (normRoot !== undefined) {
    return withNamed(
      value,
      normRoot,
      applySpliceTrie(getNamed(value, normRoot), trie, onReplace, prepareOp)
    );
  }
  let chunks = getDocMainChunks(value);
  if (trie.children && !trie.items?.length) {
    for (const [topIdx, sub] of trie.children) {
      const top = chunks.at(topIdx);
      if (!top || !isElementNode(top)) {
        fail(`Expected element at [${topIdx}] in batchSplice`);
      }
      const updated: ElementNode = {
        ...top,
        children: applySpliceTrie(top.children, sub, onReplace, prepareOp),
      };
      countWork('allocatedNodes');
      onReplace?.(top, updated);
      chunks = chunks.set(topIdx, updated);
    }
  } else if (trie.items?.length && !trie.children) {
    for (const op of trie.items.slice().sort((a, b) => b.index - a.index)) {
      const removed: Descendant[] = [];
      for (let k = 0; k < op.deleteCount; k += 1) {
        const item = chunks.at(op.index + k);
        if (item) removed.push(item);
      }
      chunks = chunks.replace(
        op.index,
        op.deleteCount,
        prepareOp(removed, { ...op, index: 0 })
      );
    }
  } else {
    chunks = getRootChunks(
      applySpliceTrie(chunks.toArray(), trie, onReplace, prepareOp)
    );
  }
  return createChunkedDocValue(chunks, value.roots, value.records, value.meta);
}

const isPointStep = (s: Step): s is PointStep =>
  s.kind === 'setLeafMarks' || s.kind === 'setProps' || s.kind === 'spliceText';

function applyPatchTrie(
  node: Descendant,
  trie: PathTrie<PointStep>,
  applyPoint: (target: Descendant, step: PointStep) => Descendant,
  onReplace: ((prev: object, next: object) => void) | undefined
): Descendant {
  let cur = node;
  if (trie.children) {
    if (!isElementNode(cur)) fail('Expected element in applyGroup');
    countWork('sequence.copy', cur.children.length);
    const nextKids = cur.children.slice();
    for (const [idx, sub] of trie.children) {
      const child = nextKids[idx];
      if (!child) fail(`Missing node at index ${idx}`);
      nextKids[idx] = applyPatchTrie(child, sub, applyPoint, onReplace);
    }
    cur = { ...cur, children: nextKids };
    countWork('allocatedNodes');
  }
  if (trie.items) {
    for (const st of trie.items) cur = applyPoint(cur, st);
  }
  if (cur !== node) onReplace?.(node, cur);
  return cur;
}

/** Applies canonical Steps with single-pass CoW spine sharing for point updates and multi-parent splices. */
export function applyStepGroup(
  value: DocumentValue,
  steps: readonly Step[],
  observer: StepNodeObserver | undefined,
  applySingle: (
    doc: DocumentValue,
    step: Step,
    obs?: StepNodeObserver
  ) => DocumentValue,
  applyPoint: (node: Descendant, step: PointStep) => Descendant,
  prepareSpliceOp: (
    list: readonly Descendant[],
    op: BatchSpliceOp,
    expectedRemoved: readonly Descendant[]
  ) => readonly Descendant[]
): DocumentValue {
  if (steps.length <= 1) {
    return steps.length === 1 ? applySingle(value, steps[0], observer) : value;
  }
  const onReplace =
    typeof observer === 'function' ? observer : observer?.preserveNodeKey;
  let cur = value;
  for (let i = 0; i < steps.length;) {
    const first = steps[i];
    if (isPointStep(first)) {
      let j = i + 1;
      while (j < steps.length) {
        const nxt = steps[j];
        if (!isPointStep(nxt) || nxt.root !== first.root) break;
        j += 1;
      }
      if (j - i >= 2) {
        const trie: PathTrie<PointStep> = {};
        for (let k = i; k < j; k += 1) {
          const st = steps[k] as PointStep;
          addToTrie(trie, st.path, st);
        }
        const rn = first.root;
        if (rn === undefined) {
          let chunks = getDocMainChunks(cur);
          for (const [idx, sub] of trie.children ?? []) {
            const top = chunks.at(idx) ?? fail(`Missing node [${idx}]`);
            chunks = chunks.set(
              idx,
              applyPatchTrie(top, sub, applyPoint, onReplace)
            );
          }
          cur = createChunkedDocValue(chunks, cur.roots, cur.records, cur.meta);
        } else {
          const nextList = getNamed(cur, rn).slice();
          for (const [idx, sub] of trie.children ?? []) {
            const top = nextList[idx] ?? fail(`Missing node [${idx}]`);
            nextList[idx] = applyPatchTrie(top, sub, applyPoint, onReplace);
          }
          cur = withNamed(cur, rn, nextList);
        }
        i = j;
        continue;
      }
    }
    if (first.kind === 'spliceChildren' && first.path.length > 0) {
      const seen = new Set<string>([first.path.join(',')]);
      let j = i + 1;
      while (j < steps.length) {
        const s = steps[j];
        if (
          s.kind !== 'spliceChildren' ||
          s.root !== first.root ||
          s.path.length !== first.path.length
        ) {
          break;
        }
        const key = s.path.join(',');
        if (seen.has(key)) break;
        seen.add(key);
        j += 1;
      }
      if (j - i >= 2) {
        const ops: BatchSpliceOp[] = [];
        const expected = new Map<BatchSpliceOp, readonly Descendant[]>();
        for (let k = i; k < j; k += 1) {
          const s = steps[k] as Extract<
            Step,
            { readonly kind: 'spliceChildren' }
          >;
          const op: BatchSpliceOp = {
            deleteCount: s.removed.length,
            index: s.index,
            inserted: s.insert,
            parentPath: s.path,
          };
          ops.push(op);
          expected.set(op, s.removed);
        }
        cur = applyBatchSpliceGroup(
          cur,
          { atomic: true, ops, ownerPath: [], root: first.root ?? 'main' },
          observer,
          (list, op) => prepareSpliceOp(list, op, expected.get(op) ?? [])
        );
        i = j;
        continue;
      }
    }
    cur = applySingle(cur, first, observer);
    i += 1;
  }
  return cur;
}
