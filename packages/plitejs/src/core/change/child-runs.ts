import { getDefined } from '../../internal/get-defined';
import type { DocumentIndex } from './document-index';
import { jsonEqual } from './json';
import { isElementNode, type JsonNode } from './tokens';

export type ChildRun = Readonly<{
  children: readonly JsonNode[];
  index: number;
  path: readonly number[];
  removeCount: number;
}>;

export const TRIE_VALUE = Symbol('trieValue');

export type PathTrie<V> = Map<number | typeof TRIE_VALUE, PathTrie<V> | V>;

export function pathTrie<V>(
  root: PathTrie<V>,
  path: readonly number[],
  create: true,
  depth?: number
): PathTrie<V>;
export function pathTrie<V>(
  root: PathTrie<V>,
  path: readonly number[],
  create?: false,
  depth?: number
): PathTrie<V> | undefined;
export function pathTrie<V>(
  root: PathTrie<V>,
  path: readonly number[],
  create = false,
  depth = path.length
): PathTrie<V> | undefined {
  let node: PathTrie<V> | undefined = root;

  for (let i = 0; i < depth; i += 1) {
    const seg = path[i];
    let next = node.get(seg) as PathTrie<V> | undefined;

    if (!next) {
      if (!create) return undefined;
      next = new Map();
      node.set(seg, next);
    }
    node = next;
  }

  return node;
}

export const normalizeChildRuns = <T extends ChildRun>(
  source: DocumentIndex | ((path: readonly number[]) => readonly JsonNode[]),
  runs: readonly T[],
  mergeMeta?: (left: T, right: T) => Omit<T, keyof ChildRun>
): readonly T[] => {
  if (runs.length === 0) return runs;

  const siblingsAt = (
    path: readonly number[]
  ): {
    readonly length: number;
    at?: (index: number) => JsonNode | undefined;
    readonly [index: number]: JsonNode | undefined;
  } => {
    if (typeof source === 'function') return source(path);
    const parent = path.length === 0 ? null : source.node(path);

    if (parent && !isElementNode(parent)) {
      throw new Error(`Node at [${path}] is not an element.`);
    }

    return parent ? parent.children : source.nodes;
  };
  const isNoOpRun = (
    siblings: ReturnType<typeof siblingsAt>,
    index: number,
    removeCount: number,
    children: readonly JsonNode[]
  ) => {
    if (
      index < 0 ||
      index > siblings.length ||
      removeCount !== children.length
    ) {
      return false;
    }
    for (let i = 0; i < removeCount; i += 1) {
      const sibling = Array.isArray(siblings)
        ? siblings[index + i]
        : siblings.at?.(index + i);

      if (!jsonEqual(sibling, children[i])) return false;
    }

    return true;
  };

  const filtered: T[] = [];

  for (const run of runs) {
    const siblings = siblingsAt(run.path);
    const totalLength = siblings.length;
    const inBounds = run.index >= 0 && run.index <= totalLength;
    const effectiveRemove = inBounds
      ? Math.max(0, Math.min(run.removeCount, totalLength - run.index))
      : Math.max(0, run.removeCount);

    if (isNoOpRun(siblings, run.index, effectiveRemove, run.children)) {
      continue;
    }

    filtered.push(
      effectiveRemove === run.removeCount
        ? run
        : { ...run, removeCount: effectiveRemove }
    );
  }

  if (filtered.length <= 1) return filtered;

  const slotTrie: PathTrie<Map<number, number>> = new Map();
  const coalesced: T[] = [];
  let coalescedAny = false;

  for (const run of filtered) {
    const slotNode = pathTrie(slotTrie, run.path, true);
    let slotMap = slotNode.get(TRIE_VALUE) as Map<number, number> | undefined;

    if (!slotMap) {
      slotMap = new Map();
      slotNode.set(TRIE_VALUE, slotMap);
    }
    const prevIdx = slotMap.get(run.index);

    if (prevIdx !== undefined) {
      const prev = getDefined(coalesced[prevIdx]);

      if (prev.removeCount === 0 || run.removeCount === 0) {
        coalescedAny = true;
        coalesced[prevIdx] = {
          ...prev,
          ...(mergeMeta ? mergeMeta(prev, run) : {}),
          children: [...prev.children, ...run.children],
          removeCount: prev.removeCount + run.removeCount,
        };
        continue;
      }
    }

    slotMap.set(run.index, coalesced.length);
    coalesced.push(run);
  }

  return coalescedAny
    ? coalesced.filter(
        (run) =>
          !isNoOpRun(
            siblingsAt(run.path),
            run.index,
            run.removeCount,
            run.children
          )
      )
    : coalesced;
};
