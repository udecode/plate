import { withTransactionSpecDraftRead } from '../core/public-state';
import type {
  Anchor,
  Descendant,
  NamedRootKey,
  NodeKey,
  Path,
  Point,
  Range,
  RootKey,
} from '../index';
import { ElementApi, NodeApi, PathApi, RangeApi, TextApi } from '../index';
import { MAIN_ROOT_KEY } from '../internal/root-location';
import {
  getActiveTelemetrySink,
  TELEMETRY_WORK_COUNTER_INDEX,
} from '../telemetry/internal';
import {
  addRootKey,
  freezeMatch,
  getMinimalTextEditWindow,
  getTextAtPath,
  isPureTopShiftOfUnchangedBlock,
  type OwnerGraph,
  resolveOwnerPath,
  rootOfMatch,
  type RootOwnerEdge,
  sameSingleLeafOffsets,
  stampRoot,
} from './controller-helpers';
import type {
  CompiledFindRunner,
  ControllerRuntime,
  FoundRanges,
} from './controller-state';
import type { NormalizedSearchOptions } from './query';
import type { IndexedSearchMatch } from './types';

export const createControllerMatcher = (rt: ControllerRuntime) => {
  const anchorTo = (
    match: IndexedSearchMatch | undefined,
    owners: OwnerGraph | undefined = rt.search?.owners
  ) => {
    rt.releaseAnchored();
    if (!match) return;
    const matchRoot = rootOfMatch(match);
    const primary = rt.inRoot(matchRoot, () =>
      rt.editor.anchor(match.range, {
        association: 'inward',
        deletion: 'nearest',
      })
    );
    const fallbacks: Array<Anchor<Point>> = [];

    if (owners && matchRoot !== MAIN_ROOT_KEY) {
      let current: RootKey = matchRoot;
      const seen = new Set<RootKey>([current]);

      while (current !== MAIN_ROOT_KEY) {
        const edge = owners.edgeByRoot.get(current);

        if (!edge || seen.has(edge.parentRoot)) break;
        const ownerPath = resolveOwnerPath(owners, edge);
        const ownerPoint = withTransactionSpecDraftRead(rt.editor, () => {
          const parentChildren = rt.readCommittedChildren(edge.parentRoot);

          if (ownerPath.length === 0) return null;
          let nodes = parentChildren;
          let node: Descendant | undefined;

          for (const index of ownerPath) {
            node = nodes[index];
            if (!node) return null;
            if (ElementApi.isElement(node)) nodes = node.children;
          }
          const textPath = [...ownerPath];

          while (node && ElementApi.isElement(node)) {
            if (node.children.length === 0) return null;
            textPath.push(0);
            node = node.children[0];
          }
          if (!node || !TextApi.isText(node)) return null;

          return edge.parentRoot === MAIN_ROOT_KEY
            ? { offset: 0, path: textPath }
            : { offset: 0, path: textPath, root: edge.parentRoot };
        });

        if (ownerPoint) {
          fallbacks.push(
            rt.inRoot(edge.parentRoot, () =>
              rt.editor.anchor(ownerPoint, {
                association: 'forward',
                deletion: 'nearest',
              })
            )
          );
        }
        seen.add(edge.parentRoot);
        current = edge.parentRoot;
      }
    }
    const rootOrder =
      owners && matchRoot !== MAIN_ROOT_KEY && !owners.edgeByRoot.has(matchRoot)
        ? (owners.orderIndex.get(matchRoot) ?? null)
        : null;

    rt.anchored = { anchor: primary, fallbacks, match, rootOrder };
  };

  const resolveActiveStart = (): Point | null => {
    if (!rt.anchored) return null;
    const primaryRange = rt.anchored.anchor.resolve();

    if (primaryRange) return RangeApi.start(primaryRange);
    for (const fallback of rt.anchored.fallbacks) {
      const point = fallback.resolve();

      if (point) return point;
    }

    return null;
  };

  const readOwnerGraph = (): OwnerGraph =>
    withTransactionSpecDraftRead(rt.editor, () => {
      const entries = rt.editor.read.roots();
      const edgeByRoot = new Map<RootKey, RootOwnerEdge>();
      const order: NamedRootKey[] = [];
      const orderIndex = new Map<RootKey, number>();

      entries.forEach((entry, index) => {
        order.push(entry.root);
        orderIndex.set(entry.root, index);
        const firstOwner = entry.owners[0];

        if (!firstOwner) return;
        edgeByRoot.set(entry.root, {
          ownerPath: firstOwner.path,
          parentRoot: firstOwner.root ?? MAIN_ROOT_KEY,
        });
      });

      const state = new Map<RootKey, 'done' | 'visiting'>();

      for (const startRoot of order) {
        if (state.has(startRoot)) continue;
        const chain: RootKey[] = [];
        const chainIndex = new Map<RootKey, number>();
        let current: RootKey = startRoot;

        while (current !== MAIN_ROOT_KEY) {
          const mark = state.get(current);

          if (mark === 'done') break;
          if (mark === 'visiting') {
            const cycleStart = chainIndex.get(current) ?? 0;
            let canonical = chain[cycleStart];
            let bestOrder =
              orderIndex.get(canonical) ?? Number.MAX_SAFE_INTEGER;

            for (let i = cycleStart + 1; i < chain.length; i += 1) {
              const candidate = chain[i];
              const candidateOrder =
                orderIndex.get(candidate) ?? Number.MAX_SAFE_INTEGER;

              if (candidateOrder < bestOrder) {
                canonical = candidate;
                bestOrder = candidateOrder;
              }
            }
            edgeByRoot.delete(canonical);
            break;
          }
          state.set(current, 'visiting');
          chainIndex.set(current, chain.length);
          chain.push(current);
          const edge = edgeByRoot.get(current);

          if (!edge) break;
          current = edge.parentRoot;
        }
        for (const node of chain) state.set(node, 'done');
      }

      const parentsWithChildren = new Set<RootKey>();

      for (const edge of edgeByRoot.values()) {
        parentsWithChildren.add(edge.parentRoot);
      }

      return {
        edgeByRoot,
        order,
        orderIndex,
        parentsWithChildren,
        shiftsByParent: new Map(),
      };
    });

  const findIn = (
    root: RootKey,
    children: readonly Descendant[],
    compiled: CompiledFindRunner,
    opts: NormalizedSearchOptions,
    at?: Path
  ): FoundRanges =>
    withTransactionSpecDraftRead(rt.editor, () => {
      const ranges = NodeApi.findTextRanges(
        {
          children: () => children,
          nodes: rt.editor.read.nodes,
          schema: rt.editor.read.schema,
        },
        compiled,
        { at, caseSensitive: opts.caseSensitive }
      );
      const sink = getActiveTelemetrySink();

      if (sink !== null) {
        sink.countWorkByIndex(
          TELEMETRY_WORK_COUNTER_INDEX.searchBlocksScanned,
          at ? 1 : Math.max(1, children.length)
        );
        if (ranges.length > 0) {
          sink.countWorkByIndex(
            TELEMETRY_WORK_COUNTER_INDEX.searchMatchesFound,
            ranges.length
          );
        }
      }

      if (ranges.length === 0) return { keys: [], ranges };

      return {
        keys: ranges.map((range) =>
          rt.editor.key(
            root === MAIN_ROOT_KEY
              ? range.anchor.path
              : { offset: 0, path: range.anchor.path, root }
          )
        ),
        ranges,
      };
    });

  const toMatches = (
    root: RootKey,
    found: FoundRanges,
    previous: readonly IndexedSearchMatch[],
    previousKeys: ReadonlyArray<NodeKey | null>,
    prevChildren: readonly Descendant[] | undefined,
    nextChildren: readonly Descendant[],
    changedKeys: Map<RootKey, Set<NodeKey>>
  ): Readonly<{
    anchorKeys: ReadonlyArray<NodeKey | null>;
    changed: boolean;
    matches: readonly IndexedSearchMatch[];
  }> => {
    const prevByKey = new Map<
      NodeKey | null,
      Array<Readonly<{ index: number; match: IndexedSearchMatch }>>
    >();

    for (let i = 0; i < previous.length; i += 1) {
      const key = previousKeys[i] ?? null;
      let list = prevByKey.get(key);

      if (!list) {
        list = [];
        prevByKey.set(key, list);
      }
      list.push({ index: i, match: previous[i] });
    }

    const nextByKey = new Map<
      NodeKey | null,
      Array<Readonly<{ index: number; range: Range }>>
    >();

    for (let i = 0; i < found.ranges.length; i += 1) {
      const range = stampRoot(found.ranges[i], root);
      const key = found.keys[i] ?? null;
      let list = nextByKey.get(key);

      if (!list) {
        list = [];
        nextByKey.set(key, list);
      }
      list.push({ index: i, range });
    }

    const result: IndexedSearchMatch[] = new Array(found.ranges.length);
    let reusedAll = found.ranges.length === previous.length;

    for (const [key, nextGroup] of nextByKey) {
      const prevGroup = prevByKey.get(key);

      prevByKey.delete(key);

      if (!prevGroup || prevGroup.length === 0) {
        reusedAll = false;
        addRootKey(changedKeys, root, key);
        for (const item of nextGroup) {
          result[item.index] = freezeMatch(rt.allocMatchId(key), item.range);
        }
        continue;
      }

      const usedPrev = new Set<number>();
      const matchedPrevForNext = new Map<number, IndexedSearchMatch>();

      const allSingleLeaf =
        key !== null &&
        prevGroup.every((p) =>
          PathApi.equals(p.match.range.anchor.path, p.match.range.focus.path)
        ) &&
        nextGroup.every((n) =>
          PathApi.equals(n.range.anchor.path, n.range.focus.path)
        );

      if (allSingleLeaf) {
        const prevText = getTextAtPath(
          prevChildren,
          prevGroup[0].match.range.anchor.path
        );
        const nextText = getTextAtPath(
          nextChildren,
          nextGroup[0].range.anchor.path
        );

        if (prevText !== null && nextText !== null) {
          const { delta, editStart, prevEditEnd } = getMinimalTextEditWindow(
            prevText,
            nextText
          );
          const prevByOffset = new Map<string, number>();

          for (let i = 0; i < prevGroup.length; i += 1) {
            const r = prevGroup[i].match.range;

            if (r.focus.offset <= editStart) {
              prevByOffset.set(`${r.anchor.offset}:${r.focus.offset}`, i);
            } else if (r.anchor.offset >= prevEditEnd) {
              prevByOffset.set(
                `${r.anchor.offset + delta}:${r.focus.offset + delta}`,
                i
              );
            }
          }
          for (const item of nextGroup) {
            const prevIdx = prevByOffset.get(
              `${item.range.anchor.offset}:${item.range.focus.offset}`
            );

            if (prevIdx !== undefined && !usedPrev.has(prevIdx)) {
              usedPrev.add(prevIdx);
              matchedPrevForNext.set(item.index, prevGroup[prevIdx].match);
            }
          }
        }
      }

      for (const item of nextGroup) {
        if (matchedPrevForNext.has(item.index)) continue;
        for (let i = 0; i < prevGroup.length; i += 1) {
          if (usedPrev.has(i)) continue;
          const oldMatch = prevGroup[i].match;

          if (
            RangeApi.equals(oldMatch.range, item.range) ||
            isPureTopShiftOfUnchangedBlock(
              prevChildren,
              nextChildren,
              oldMatch.range,
              item.range
            )
          ) {
            usedPrev.add(i);
            matchedPrevForNext.set(item.index, oldMatch);
            break;
          }
        }
      }

      let groupPaintChanged = usedPrev.size !== prevGroup.length;

      for (const item of nextGroup) {
        const old = matchedPrevForNext.get(item.index);

        if (old && RangeApi.equals(old.range, item.range)) {
          if (old !== previous[item.index]) reusedAll = false;
          if (
            !PathApi.equals(item.range.anchor.path, item.range.focus.path) &&
            (!prevChildren ||
              prevChildren[old.range.anchor.path[0]] !==
                nextChildren[item.range.anchor.path[0]])
          ) {
            groupPaintChanged = true;
          }
          result[item.index] = old;
          continue;
        }
        reusedAll = false;
        if (old) {
          if (
            !sameSingleLeafOffsets(old.range, item.range) &&
            !isPureTopShiftOfUnchangedBlock(
              prevChildren,
              nextChildren,
              old.range,
              item.range
            )
          ) {
            groupPaintChanged = true;
          }
          result[item.index] = freezeMatch(old.id, item.range);
        } else {
          groupPaintChanged = true;
          result[item.index] = freezeMatch(rt.allocMatchId(key), item.range);
        }
      }

      if (groupPaintChanged) {
        addRootKey(changedKeys, root, key);
      }
    }

    for (const [removedKey, removedGroup] of prevByKey) {
      if (removedGroup.length > 0) {
        reusedAll = false;
        addRootKey(changedKeys, root, removedKey);
      }
    }

    if (reusedAll) {
      return {
        anchorKeys: previousKeys,
        changed: false,
        matches: previous,
      };
    }

    return {
      anchorKeys: found.keys,
      changed: true,
      matches: Object.freeze(result),
    };
  };

  return {
    anchorTo,
    findIn,
    readOwnerGraph,
    resolveActiveStart,
    toMatches,
  };
};

export type ControllerMatcher = ReturnType<typeof createControllerMatcher>;
