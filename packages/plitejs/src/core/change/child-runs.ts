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

  const filtered: T[] = [];

  for (const run of runs) {
    let siblings: {
      readonly length: number;
      at?: (index: number) => JsonNode | undefined;
      readonly [index: number]: JsonNode | undefined;
    };

    if (typeof source === 'function') {
      siblings = source(run.path);
    } else {
      const parent = run.path.length === 0 ? null : source.node(run.path);

      if (parent && !isElementNode(parent)) {
        throw new Error(`Node at [${run.path}] is not an element.`);
      }
      siblings = parent ? parent.children : source.nodes;
    }

    const totalLength = siblings.length;
    const inBounds = run.index >= 0 && run.index <= totalLength;
    const effectiveRemove = inBounds
      ? Math.max(0, Math.min(run.removeCount, totalLength - run.index))
      : Math.max(0, run.removeCount);

    if (inBounds && effectiveRemove === run.children.length) {
      if (effectiveRemove === 0) continue;
      let allEqual = true;

      for (let i = 0; i < effectiveRemove; i += 1) {
        const sibling = Array.isArray(siblings)
          ? siblings[run.index + i]
          : siblings.at?.(run.index + i);

        if (!jsonEqual(sibling, run.children[i])) {
          allEqual = false;
          break;
        }
      }
      if (allEqual) continue;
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

  return coalesced;
};
