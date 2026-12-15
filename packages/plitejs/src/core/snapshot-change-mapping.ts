import type {
  AnyEditor as Editor,
  NodeKey,
  SnapshotIndex,
} from '../interfaces/editor';
import type { Path } from '../interfaces/path';
import { getDefined } from '../internal/get-defined';
import {
  allocateNodeKey,
  assignFreshNodeKey,
  bindNodeKeyOnce,
  getNodeKeyForNode,
  getOwnNodeKeyForLane,
  type ProjectionLane,
} from '../utils/node-keys';
import type { DocumentChangeRuntimeCandidate } from './change/classification';
import type { DocumentIndex } from './change/document-index';
import { jsonEqual } from './change/json';
import {
  compareRelocationPaths,
  groupRelocationCandidates,
  hasIndexedPathAncestor,
  type RelocationCandidate,
  type StructuralFingerprint,
} from './change/mapping';
import {
  isRootChangePositionReplaced,
  mapRootChangePositionBackward,
  type RootChange,
} from './change/root-change';
import {
  DOCUMENT_SLICE_DEFERRED_VIEWS,
  PreparedTokenSlice,
  getDocumentSliceNodeKeys,
  getPreparedDocumentNodeKey,
  getPreparedDocumentSlice,
  isDeferredPreparedDocumentSlice,
  type JsonNode,
} from './change/tokens';
import { countCoreWork } from './work';

export const pathKey = (path: Path) => {
  switch (path.length) {
    case 0: {
      return '';
    }
    case 1: {
      return String(path[0]);
    }
    case 2: {
      return `${path[0]}.${path[1]}`;
    }
    default: {
      return path.join('.');
    }
  }
};

export type MappingSegment = {
  readonly after: DocumentIndex;
  readonly before: DocumentIndex;
  readonly change: RootChange;
  mayRelocate?: boolean;
  move?: ReturnType<RootChange['movedNode']>;
  relocations?: ReadonlyArray<Readonly<{ path: Path; targetPath: Path }>>;
};

export const assertMappingLengths = (
  before: DocumentIndex,
  after: DocumentIndex,
  change: RootChange
) => {
  if (change.length !== before.length) {
    throw new Error(
      `Snapshot index change source length ${change.length} does not match document length ${before.length}.`
    );
  }
  if (change.newLength !== after.length) {
    throw new Error(
      `Snapshot index change target length ${change.newLength} does not match document length ${after.length}.`
    );
  }
};

let nextDraftNodeKeyOrdinal = 0;

export const allocateDraftNodeKey = (): NodeKey => {
  const ordinal = nextDraftNodeKeyOrdinal;

  nextDraftNodeKeyOrdinal += 1;

  return `d${ordinal.toString(36)}` as NodeKey;
};

export const getSegmentMove = (segment: MappingSegment) => {
  if (segment.move !== undefined) return segment.move;

  const move = segment.change.movedNode(segment.before);

  segment.move = move;

  return move;
};

const segmentMayRelocate = (segment: MappingSegment) => {
  let { mayRelocate } = segment;

  if (mayRelocate === undefined) {
    countCoreWork('relocationReads');
    mayRelocate = segment.change.data.some(
      (data) =>
        data instanceof PreparedTokenSlice &&
        !getPreparedDocumentSlice(data) &&
        !isDeferredPreparedDocumentSlice(data) &&
        data.tokens.some((token) => token.kind === 'open')
    );
    segment.mayRelocate = mayRelocate;
  }

  return mayRelocate;
};

const keepsNodeInPlace = (
  before: DocumentIndex,
  after: DocumentIndex,
  path: readonly number[]
) => {
  const shares = (left: JsonNode, right: JsonNode): boolean => {
    if (left === right) return true;
    if (!left.children || !right.children) return false;
    const rightChildren = right.children;

    return left.children.some(
      (child, index) =>
        index < rightChildren.length && shares(child, rightChildren[index])
    );
  };
  const left = before.find(path);
  const right = after.find(path);

  return !!left && !!right && shares(left, right);
};

const getSegmentRelocations = (segment: MappingSegment) => {
  let { relocations } = segment;

  if (relocations) return relocations;
  const moved = getSegmentMove(segment);

  if (moved) {
    relocations = Object.freeze([
      Object.freeze({
        path: [...moved.path] as Path,
        targetPath: [...moved.targetPath] as Path,
      }),
    ]);
    segment.relocations = relocations;
    return relocations;
  }
  const beforeRanges: Array<readonly [number, number]> = [];
  const afterRanges: Array<readonly [number, number]> = [];

  segment.change.iterChangedRanges((fromA, toA, fromB, toB) => {
    beforeRanges.push([fromA, toA]);
    afterRanges.push([fromB, toB]);
  });
  type Straddler = { length: number; path: readonly number[] };
  const touching = (
    document: DocumentIndex,
    ranges: ReadonlyArray<readonly [number, number]>
  ) => {
    const inside = new Map<string, RelocationCandidate & { length: number }>();
    const straddling = new Map<string, Straddler>();

    for (const [from, to] of ranges) {
      for (const range of document.nodeRangesTouching(from, to)) {
        const key = pathKey(range.path);

        if (range.from >= from && range.to <= to) {
          if (!inside.has(key)) {
            countCoreWork('identityClaimsExamined');
            inside.set(key, {
              length: range.to - range.from,
              node: document.node(range.path),
              path: range.path,
            });
          }
        } else if (!straddling.has(key)) {
          straddling.set(key, {
            length: range.to - range.from,
            path: range.path,
          });
        }
      }
    }

    return { inside, straddling };
  };
  const emptyRelocations = () => {
    relocations = Object.freeze([]);
    segment.relocations = relocations;
    return relocations;
  };
  const beforeTouching = touching(segment.before, beforeRanges);

  if (
    beforeTouching.inside.size === 0 &&
    beforeTouching.straddling.size === 0
  ) {
    return emptyRelocations();
  }
  const afterTouching = touching(segment.after, afterRanges);

  if (afterTouching.inside.size === 0 && afterTouching.straddling.size === 0) {
    return emptyRelocations();
  }
  const lengthsOf = (found: ReturnType<typeof touching>) =>
    new Set(
      [...found.inside.values(), ...found.straddling.values()].map(
        ({ length }) => length
      )
    );
  const contained = (
    document: DocumentIndex,
    found: ReturnType<typeof touching>,
    otherLengths: ReadonlySet<number>
  ) => {
    const candidates: RelocationCandidate[] = [];

    for (const entry of found.inside.values()) {
      if (otherLengths.has(entry.length)) candidates.push(entry);
    }

    for (const straddler of found.straddling.values()) {
      if (!otherLengths.has(straddler.length)) continue;
      countCoreWork('identityClaimsExamined');
      candidates.push({
        node: document.node(straddler.path),
        path: straddler.path,
      });
    }

    return candidates;
  };
  const beforeCandidates = contained(
    segment.before,
    beforeTouching,
    lengthsOf(afterTouching)
  );

  if (beforeCandidates.length === 0) {
    return emptyRelocations();
  }
  const afterCandidates = contained(
    segment.after,
    afterTouching,
    lengthsOf(beforeTouching)
  );

  if (afterCandidates.length === 0) {
    return emptyRelocations();
  }
  const fingerprints = new WeakMap<object, StructuralFingerprint>();
  const beforeBuckets = groupRelocationCandidates(
    beforeCandidates,
    fingerprints
  );
  const afterBuckets = groupRelocationCandidates(afterCandidates, fingerprints);
  const candidates: Array<{ path: Path; targetPath: Path }> = [];

  for (const [key, sourceGroups] of beforeBuckets) {
    const targetGroups = afterBuckets.get(key);

    if (!targetGroups) continue;
    for (const sourceGroup of sourceGroups) {
      if (sourceGroup.candidates.length !== 1) continue;
      const targetGroup = targetGroups.find((group) =>
        jsonEqual(sourceGroup.node, group.node)
      );

      if (!targetGroup || targetGroup.candidates.length !== 1) continue;
      const source = sourceGroup.candidates[0];
      const target = targetGroup.candidates[0];

      if (pathKey(source.path) === pathKey(target.path)) {
        continue;
      }
      if (
        keepsNodeInPlace(segment.before, segment.after, source.path) ||
        keepsNodeInPlace(segment.before, segment.after, target.path)
      ) {
        continue;
      }
      candidates.push({
        path: [...source.path] as Path,
        targetPath: [...target.path] as Path,
      });
    }
  }
  candidates.sort(
    (left, right) =>
      left.path.length - right.path.length ||
      compareRelocationPaths(left.path, right.path)
  );
  const selected: Array<Readonly<{ path: Path; targetPath: Path }>> = [];
  const selectedSources = new Set<string>();
  const selectedTargets = new Set<string>();

  for (const candidate of candidates) {
    if (
      hasIndexedPathAncestor(selectedSources, candidate.path) ||
      hasIndexedPathAncestor(selectedTargets, candidate.targetPath)
    ) {
      continue;
    }
    selected.push(Object.freeze(candidate));
    selectedSources.add(pathKey(candidate.path));
    selectedTargets.add(pathKey(candidate.targetPath));
  }
  relocations = Object.freeze(selected);
  segment.relocations = relocations;

  return relocations;
};

const mapRelocatedPath = (
  segment: MappingSegment,
  path: Path,
  direction: 'backward' | 'forward'
): Path | null => {
  if (!segmentMayRelocate(segment)) return null;

  for (const relocation of getSegmentRelocations(segment)) {
    const source =
      direction === 'forward' ? relocation.path : relocation.targetPath;
    const target =
      direction === 'forward' ? relocation.targetPath : relocation.path;

    if (
      path.length >= source.length &&
      source.every((part, depth) => path[depth] === part)
    ) {
      return [...target, ...path.slice(source.length)] as Path;
    }
  }

  return null;
};

export const mapPathForward = (
  segment: MappingSegment,
  path: Path
): Path | null => {
  const moved = getSegmentMove(segment);

  if (
    moved &&
    path.length >= moved.path.length &&
    moved.path.every((part, depth) => path[depth] === part)
  ) {
    return [...moved.targetPath, ...path.slice(moved.path.length)] as Path;
  }

  let position: number;

  try {
    position = segment.before.nodeRange(path).from;
  } catch {
    return null;
  }

  if (isRootChangePositionReplaced(segment.change, position, 'before')) {
    return mapRelocatedPath(segment, path, 'forward');
  }

  const mapped = segment.change.mapPos(position, 1, 'after');

  if (mapped === null) return mapRelocatedPath(segment, path, 'forward');
  const entry = segment.after.nodeStartingAt(mapped);

  return entry?.from === mapped
    ? ([...entry.path] as Path)
    : mapRelocatedPath(segment, path, 'forward');
};

// The inverse's move and relocations are this segment's, read the other way,
// so a path maps back through the sections without inverting the change.
export const mapPathBackward = (
  segment: MappingSegment,
  path: Path
): Path | null => {
  const moved = getSegmentMove(segment);

  if (
    moved &&
    path.length >= moved.targetPath.length &&
    moved.targetPath.every((part, depth) => path[depth] === part)
  ) {
    return [...moved.path, ...path.slice(moved.targetPath.length)] as Path;
  }

  let position: number;

  try {
    position = segment.after.nodeRange(path).from;
  } catch {
    return null;
  }

  if (isRootChangePositionReplaced(segment.change, position, 'after')) {
    return mapRelocatedPath(segment, path, 'backward');
  }

  const mapped = mapRootChangePositionBackward(
    segment.change,
    position,
    1,
    'after'
  );

  if (mapped === null) return mapRelocatedPath(segment, path, 'backward');
  const entry = segment.before.nodeStartingAt(mapped);

  return entry?.from === mapped
    ? ([...entry.path] as Path)
    : mapRelocatedPath(segment, path, 'backward');
};

type PreparedRuntimePlacement = Readonly<{
  fromDeferredView: boolean;
  index: number;
  offset: number;
  parentPath: Path;
  rootCount: number;
  slice: PreparedTokenSlice;
}>;

export const placementKeysAdopted = (
  placement: PreparedRuntimePlacement,
  editor: Editor
) => {
  const nodes = getPreparedDocumentSlice(placement.slice)?.nodes;

  return [placement.offset, placement.offset + placement.rootCount - 1].some(
    (offset) => {
      const node = nodes?.[offset];

      return (
        node !== undefined &&
        getNodeKeyForNode(node, editor) ===
          getPreparedDocumentNodeKey(placement.slice, [offset])
      );
    }
  );
};

export const preparedRuntimePlacementsFromSegment = (
  segment: MappingSegment
): readonly PreparedRuntimePlacement[] => {
  const placements: PreparedRuntimePlacement[] = [];
  let position = 0;

  for (
    let sectionIndex = 0, dataIndex = 0;
    sectionIndex < segment.change.sections.length;
    dataIndex++
  ) {
    const length = segment.change.sections[sectionIndex];

    sectionIndex += 1;
    const inserted = segment.change.sections[sectionIndex];

    sectionIndex += 1;
    const data = segment.change.data[dataIndex];
    const outputLength = inserted < 0 ? length : inserted;
    const slice =
      inserted >= 0 && data instanceof PreparedTokenSlice ? data : null;
    const view = slice && DOCUMENT_SLICE_DEFERRED_VIEWS.get(slice);
    const viewSource = view ? getPreparedDocumentSlice(view.source) : undefined;

    if (slice && view && viewSource && inserted === slice.length) {
      const roots = viewSource.index;
      let first = roots.locate(view.from);

      if (first >= 0 && roots.startOf(first) < view.from) first += 1;
      let count = 0;

      if (first >= 0) {
        while (
          first + count < viewSource.nodes.length &&
          roots.startOf(first + count) +
            getDefined(roots.at(first + count)).length <=
            view.to
        ) {
          count += 1;
        }
      }
      const entry =
        count > 0
          ? segment.after.nodeStartingAt(
              position + roots.startOf(first) - view.from
            )
          : null;

      if (entry) {
        const firstPath = [...entry.path] as Path;
        const parentPath = firstPath.slice(0, -1) as Path;
        const index = getDefined(firstPath.at(-1));

        if (
          segment.after.node(firstPath) === viewSource.nodes[first] &&
          segment.after.node([...parentPath, index + count - 1] as Path) ===
            viewSource.nodes[first + count - 1]
        ) {
          placements.push(
            Object.freeze({
              fromDeferredView: true,
              index,
              offset: first,
              parentPath: Object.freeze(parentPath),
              rootCount: count,
              slice: view.source,
            })
          );
        }
      }
    }

    if (inserted >= 0 && data instanceof PreparedTokenSlice) {
      const prepared = getPreparedDocumentSlice(data);
      const boundary =
        prepared && prepared.nodes.length > 0
          ? segment.after.childBoundaryAt(position)
          : null;

      if (prepared && boundary && inserted === data.length) {
        const firstPath = [...boundary.parentPath, boundary.index] as Path;
        const lastPath = [
          ...boundary.parentPath,
          boundary.index + prepared.nodes.length - 1,
        ] as Path;

        if (
          segment.after.node(firstPath) === prepared.nodes[0] &&
          segment.after.node(lastPath) === prepared.nodes.at(-1)
        ) {
          placements.push(
            Object.freeze({
              fromDeferredView: false,
              index: boundary.index,
              offset: 0,
              parentPath: Object.freeze([...boundary.parentPath]),
              rootCount: prepared.nodes.length,
              slice: data,
            })
          );
        }
      }
    }

    position += outputLength;
  }

  return Object.freeze(placements);
};

const preparedLocalPath = (
  placement: PreparedRuntimePlacement,
  originPath: Path
): Path | null => {
  if (
    originPath.length <= placement.parentPath.length ||
    !placement.parentPath.every((part, depth) => originPath[depth] === part)
  ) {
    return null;
  }
  const rootIndex = originPath[placement.parentPath.length] - placement.index;

  if (rootIndex < 0 || rootIndex >= placement.rootCount) return null;

  return [
    rootIndex + placement.offset,
    ...originPath.slice(placement.parentPath.length + 1),
  ];
};

export const indexPlacementsByParent = (
  placements: readonly PreparedRuntimePlacement[]
) => {
  const byParent = new Map<string, PreparedRuntimePlacement[]>();

  for (const placement of placements) {
    const key = pathKey(placement.parentPath);
    const list = byParent.get(key);

    if (list) list.push(placement);
    else byParent.set(key, [placement]);
  }

  return byParent;
};

export const forEachMatchingPlacement = (
  byParent: ReadonlyMap<string, readonly PreparedRuntimePlacement[]>,
  originPath: Path,
  visit: (placement: PreparedRuntimePlacement, local: Path) => boolean
): boolean => {
  if (byParent.size === 0 || originPath.length === 0) return false;

  let key = '';

  for (let depth = 0; depth < originPath.length; depth++) {
    const list = byParent.get(key);

    if (list) {
      for (const placement of list) {
        const local = preparedLocalPath(placement, originPath);

        if (local && visit(placement, local)) return true;
      }
    }
    key = depth === 0 ? `${originPath[0]}` : `${key}.${originPath[depth]}`;
  }

  return false;
};

export const comparePaths = (left: Path, right: Path) => {
  for (let index = 0; index < Math.min(left.length, right.length); index++) {
    const difference = left[index] - right[index];

    if (difference !== 0) return difference;
  }

  return left.length - right.length;
};

const orderPaths = (paths: Iterable<Path>) => {
  const ordered = [...paths];

  for (let index = 1; index < ordered.length; index++) {
    if (comparePaths(ordered[index - 1], ordered[index]) > 0) {
      return ordered.sort(comparePaths);
    }
  }

  return ordered;
};

export type KeyAvailability = (nodeKey: NodeKey, targetPath: Path) => boolean;

export const mapChangedNodeKeys = (
  segment: MappingSegment,
  index: SnapshotIndex,
  editor: Editor,
  discarded: ReadonlySet<NodeKey>,
  preparedRuntimePlacements: readonly PreparedRuntimePlacement[],
  binding: NodeKeyBinding,
  available: KeyAvailability,
  runtimeCandidates?: readonly DocumentChangeRuntimeCandidate[],
  lane: ProjectionLane = 'stored',
  isKeyLiveInOtherRoot?: (key: NodeKey, changedRootsOnly?: boolean) => boolean,
  onPublishRemapNeeded?: () => void,
  onBoundNode?: (node: object, key: NodeKey) => void,
  onKeyRebind?: (previousKey: NodeKey | null, nextKey: NodeKey) => void
) => {
  const publishNodeKeys = binding !== 'inherited';
  const sourcePaths = new Map<string, Path>();
  const targetPaths = new Map<string, Path>();
  const addTouching = (
    document: DocumentIndex,
    paths: Map<string, Path>,
    from: number,
    to: number,
    boundaries = false
  ) => {
    if (!boundaries) {
      document.forEachNodeTouching(from, to, (path) => {
        const key = pathKey(path);

        if (!paths.has(key)) {
          countCoreWork('pathComponents', path.length);
          paths.set(key, [...path] as Path);
        }
      });

      return;
    }
    for (const position of from === to ? [from] : [from, to]) {
      document.forEachNodeTouching(position, position, (path) => {
        const key = pathKey(path);

        if (!paths.has(key)) {
          countCoreWork('pathComponents', path.length);
          paths.set(key, [...path] as Path);
        }
      });
    }
  };

  // A node wholly inside a section that deletes and inserts nothing is gone,
  // and only a relocation, added below, carries its key on, so such a section
  // reads only the nodes at its ends.
  for (
    let section = 0, position = 0;
    section < segment.change.sections.length;
    section += 2
  ) {
    const length = segment.change.sections[section];
    const inserted = segment.change.sections[section + 1];

    if (inserted !== -1) {
      addTouching(
        segment.before,
        sourcePaths,
        position,
        position + length,
        inserted === 0
      );
    }
    position += length;
  }
  const placedSpans = preparedRuntimePlacements
    .map(
      ({ index: first, parentPath, rootCount }) =>
        [
          segment.after.childPosition(parentPath, first),
          segment.after.childPosition(parentPath, first + rootCount),
        ] as const
    )
    .sort(([a], [b]) => a - b);
  const addUnplacedTargets = (from: number, to: number) => {
    let start = from;

    for (const [placedFrom, placedTo] of placedSpans) {
      if (placedTo <= start || placedFrom >= to) continue;
      if (placedFrom > start) {
        addTouching(segment.after, targetPaths, start, placedFrom);
      }
      start = placedTo;
    }
    if (start < to || start === from) {
      addTouching(segment.after, targetPaths, start, to);
    }
  };

  segment.change.iterChangedRanges(
    (_fromBefore, _toBefore, fromAfter, toAfter) => {
      if (!runtimeCandidates || runtimeCandidates.length === 0) {
        addUnplacedTargets(fromAfter, toAfter);
      }
    }
  );

  for (const candidate of runtimeCandidates ?? []) {
    const path = [...candidate.path] as Path;

    if (segment.after.node(path) !== candidate.node) {
      throw new Error(
        `Node key candidate at [${path}] does not belong to the published document.`
      );
    }
    targetPaths.set(pathKey(path), path);
  }

  const placementsByParent = indexPlacementsByParent(preparedRuntimePlacements);
  const hasReservedKey = (path: Path) =>
    forEachMatchingPlacement(placementsByParent, path, () => true);
  const relocations = segmentMayRelocate(segment)
    ? getSegmentRelocations(segment)
    : [];

  for (const relocation of relocations) {
    sourcePaths.set(pathKey(relocation.path), [...relocation.path]);
    targetPaths.set(pathKey(relocation.targetPath), [...relocation.targetPath]);
  }

  const orderedSources = orderPaths(sourcePaths.values());
  const orderedTargets = orderPaths(targetPaths.values());
  const usedNodeKeys = new Set<NodeKey>();
  const usedTargetPaths = new Set<string>();
  const assignments = new Map<string, NodeKey>();
  const targetNodeCache = new Map<
    string,
    ReturnType<typeof segment.after.node>
  >();
  const getTargetNode = (targetPath: Path, targetKey: string) => {
    let cached = targetNodeCache.get(targetKey);

    if (!cached) {
      cached = segment.after.node(targetPath);
      targetNodeCache.set(targetKey, cached);
    }

    return cached;
  };
  const claim = (
    nodeKey: NodeKey,
    targetPath: Path,
    targetKey = pathKey(targetPath)
  ) => {
    countCoreWork('identityClaimsExamined');

    if (
      discarded.has(nodeKey) ||
      usedNodeKeys.has(nodeKey) ||
      usedTargetPaths.has(targetKey) ||
      !available(nodeKey, targetPath)
    ) {
      return false;
    }

    const targetNode = getTargetNode(targetPath, targetKey);

    if (!bindNodeKeyOnce(targetNode, editor, nodeKey, lane)) {
      return false;
    }
    onBoundNode?.(targetNode, nodeKey);
    usedNodeKeys.add(nodeKey);
    usedTargetPaths.add(targetKey);
    assignments.set(targetKey, nodeKey);

    return true;
  };

  // Runtime identities attached to an inserted slice move with that slice
  // through compose/transform. Claim them before positional heuristics.
  let outputPosition = 0;

  for (
    let sectionIndex = 0, dataIndex = 0;
    sectionIndex < segment.change.sections.length;
    dataIndex++
  ) {
    const length = segment.change.sections[sectionIndex];

    sectionIndex += 1;
    const inserted = segment.change.sections[sectionIndex];

    sectionIndex += 1;
    const outputLength = inserted < 0 ? length : inserted;
    const data = segment.change.data[dataIndex];

    if (inserted >= 0 && data instanceof PreparedTokenSlice) {
      for (const [offset, nodeKey] of getDocumentSliceNodeKeys(data)) {
        const position = outputPosition + offset;
        const entry = segment.after.nodeStartingAt(position);

        if (entry?.from === position) {
          const targetPath = [...entry.path] as Path;
          const sourcePath = index.pathOf(nodeKey);
          const survivingPath = sourcePath
            ? mapPathForward(segment, sourcePath)
            : null;
          const survivingNode = survivingPath
            ? segment.after.node(survivingPath)
            : null;

          const collidesInSameRoot =
            survivingPath &&
            pathKey(survivingPath) !== pathKey(targetPath) &&
            survivingNode &&
            getNodeKeyForNode(survivingNode, editor, lane) === nodeKey;
          const collidesInOtherRoot =
            isKeyLiveInOtherRoot?.(nodeKey, sourcePath != null) === true;

          if (collidesInSameRoot || collidesInOtherRoot) {
            // A skipped edit can revive the deleted object (in the same root or
            // a sibling root) before its inverse insertion is replayed. The live
            // continuation owns the old key; the duplicate restored by history
            // receives a fresh identity without mutating a shared node's WeakMap.
            if (collidesInSameRoot && survivingPath) {
              claim(nodeKey, survivingPath);
            }
            if (publishNodeKeys) {
              const targetNode = segment.after.node(targetPath);

              if (getOwnNodeKeyForLane(targetNode, editor, lane) === nodeKey) {
                const freshKey = allocateNodeKey(editor);
                const targetKey = pathKey(targetPath);

                onKeyRebind?.(nodeKey, freshKey);
                usedNodeKeys.add(freshKey);
                usedTargetPaths.add(targetKey);
                assignments.set(targetKey, freshKey);
              } else {
                const previousKey = getNodeKeyForNode(targetNode, editor, lane);
                const freshKey = assignFreshNodeKey(targetNode, editor, lane);

                if (previousKey !== null && previousKey !== freshKey) {
                  onKeyRebind?.(previousKey, freshKey);
                }
                claim(freshKey, targetPath);
              }
            } else {
              onPublishRemapNeeded?.();
            }
          } else {
            claim(nodeKey, targetPath);
          }
        }
      }
    }

    outputPosition += outputLength;
  }

  // A live target's own key in this lane outranks relocations and positional
  // continuation. Non-stored lanes check only their own overlay so a stored
  // key on a shared node does not override a projection relocation.
  for (const targetPath of orderedTargets) {
    const targetKey = pathKey(targetPath);
    const nodeKey = getOwnNodeKeyForLane(
      getTargetNode(targetPath, targetKey),
      editor,
      lane
    );

    if (
      nodeKey &&
      (index.pathOf(nodeKey) != null
        ? isKeyLiveInOtherRoot?.(nodeKey, true) !== true
        : isKeyLiveInOtherRoot?.(nodeKey) !== true)
    ) {
      claim(nodeKey, targetPath, targetKey);
    }
  }

  // Exact subtree relocations own their source identities before positional
  // survivors compete for the same target paths.
  if (relocations.length > 0) {
    const relocationsByTargetKey = new Map<
      string,
      Array<
        Readonly<{ order: number; relocation: (typeof relocations)[number] }>
      >
    >();

    for (let order = 0; order < relocations.length; order += 1) {
      const relocation = relocations[order];
      const key = pathKey(relocation.targetPath);
      const bucket = relocationsByTargetKey.get(key);

      if (bucket) {
        bucket.push({ order, relocation });
      } else {
        relocationsByTargetKey.set(key, [{ order, relocation }]);
      }
    }

    for (const targetPath of orderedTargets) {
      const targetKey = pathKey(targetPath);

      if (usedTargetPaths.has(targetKey)) continue;

      let matched: Array<
        Readonly<{ order: number; relocation: (typeof relocations)[number] }>
      > | null = null;
      let prefixKey = '';

      for (let depth = 0; depth < targetPath.length; depth += 1) {
        prefixKey =
          depth === 0
            ? String(targetPath[0])
            : `${prefixKey}.${targetPath[depth]}`;
        const bucket = relocationsByTargetKey.get(prefixKey);

        if (bucket) {
          matched ??= [];
          for (const item of bucket) matched.push(item);
        }
      }

      if (!matched) continue;
      if (matched.length > 1) {
        matched.sort((left, right) => left.order - right.order);
      }
      for (const { relocation } of matched) {
        const sourcePath = [
          ...relocation.path,
          ...targetPath.slice(relocation.targetPath.length),
        ] as Path;
        const nodeKey = index.keyAt(sourcePath);

        if (
          nodeKey &&
          isKeyLiveInOtherRoot?.(nodeKey, true) !== true &&
          claim(nodeKey, targetPath, targetKey)
        ) {
          break;
        }
      }
    }
  }

  for (const sourcePath of orderedSources) {
    const targetPath = mapPathForward(segment, sourcePath);
    const nodeKey = index.keyAt(sourcePath);

    if (
      targetPath &&
      nodeKey &&
      isKeyLiveInOtherRoot?.(nodeKey, true) !== true
    ) {
      claim(nodeKey, targetPath);
    }
  }

  for (const targetPath of orderedTargets) {
    const targetKey = pathKey(targetPath);

    if (usedTargetPaths.has(targetKey)) continue;
    if (hasReservedKey(targetPath)) continue;
    const targetNode = getTargetNode(targetPath, targetKey);
    const currentNodeKey = getNodeKeyForNode(targetNode, editor, lane);

    if (
      currentNodeKey &&
      !discarded.has(currentNodeKey) &&
      !usedNodeKeys.has(currentNodeKey) &&
      isKeyLiveInOtherRoot?.(
        currentNodeKey,
        index.pathOf(currentNodeKey) != null
      ) !== true &&
      claim(currentNodeKey, targetPath, targetKey)
    ) {
      continue;
    }

    if (publishNodeKeys) {
      const liveElsewhere =
        currentNodeKey !== null &&
        (usedNodeKeys.has(currentNodeKey) ||
          isKeyLiveInOtherRoot?.(
            currentNodeKey,
            index.pathOf(currentNodeKey) != null
          ) === true);
      const freshKey = liveElsewhere
        ? allocateNodeKey(editor)
        : assignFreshNodeKey(targetNode, editor, lane);

      if (currentNodeKey !== null && currentNodeKey !== freshKey) {
        onKeyRebind?.(currentNodeKey, freshKey);
      }
      claim(freshKey, targetPath, targetKey);
    } else {
      if (getOwnNodeKeyForLane(targetNode, editor, lane) !== null) {
        onPublishRemapNeeded?.();
      }
      claim(allocateDraftNodeKey(), targetPath, targetKey);
    }
  }

  return { assignments, usedNodeKeys };
};

export type NodeKeyBinding = 'inherited' | 'publish';

export type Window = Readonly<{
  hiAfter: number;
  hiBefore: number;
  loAfter: number;
  loBefore: number;
  parentAfter: Path;
  parentBefore: Path;
}>;

type Retyped = Readonly<{ after: Path; before: Path }>;

export const WINDOW_PAGE = 32;

const startsWith = (path: readonly number[], prefix: readonly number[]) =>
  path.length >= prefix.length &&
  prefix.every((part, depth) => path[depth] === part);

const containerOf = (document: DocumentIndex, from: number, to: number) => {
  let deepest: readonly number[] = [];

  for (const range of document.nodeRangesTouching(from, to)) {
    if (
      range.kind === 'element' &&
      range.contentFrom <= from &&
      to <= range.contentTo &&
      range.path.length > deepest.length
    ) {
      deepest = range.path;
    }
  }

  return deepest;
};

const tokenOwnerOf = (document: DocumentIndex, from: number, to: number) => {
  if (from >= to) return null;
  for (const range of document.nodeRangesTouching(from, to)) {
    if (range.from <= from && to <= range.contentFrom) {
      return [...range.path] as Path;
    }
  }

  return null;
};

const childWindowOf = (
  document: DocumentIndex,
  from: number,
  to: number,
  parent: readonly number[],
  container: readonly number[]
): readonly [number, number] => {
  if (container.length > parent.length) {
    const index = container[parent.length];

    return [index, index];
  }
  let lo = Number.POSITIVE_INFINITY;
  let hi = Number.NEGATIVE_INFINITY;
  let boundary: number | null = null;

  const targetDepth = parent.length + 1;

  document.forEachNodeTouching(from, to, (path, nodeFrom, nodeTo) => {
    if (path.length <= parent.length) {
      return path.at(-1) === parent[path.length - 1];
    }
    if (path.length === targetDepth) {
      const index = path[parent.length];
      const overlaps =
        from === to
          ? nodeFrom < from && from < nodeTo
          : nodeFrom < to && nodeTo > from;

      if (overlaps) {
        lo = Math.min(lo, index);
        hi = Math.max(hi, index);
      } else if (nodeTo <= from) {
        boundary = Math.max(boundary ?? 0, index + 1);
      } else if (nodeFrom >= to && boundary === null) {
        boundary = index;
      }
    }

    return false;
  });
  if (lo <= hi) return [lo, hi];
  const at = boundary ?? 0;

  return [at, at - 1];
};

const childCountAt = (document: DocumentIndex, parent: Path) => {
  if (parent.length === 0) return document.nodes.length;
  const node = document.node(parent);

  return 'children' in node && Array.isArray(node.children)
    ? node.children.length
    : 0;
};

const holdsSlotOf = (
  window: Window,
  path: readonly number[],
  side: 'after' | 'before'
) => {
  const parent = side === 'before' ? window.parentBefore : window.parentAfter;
  const lo = side === 'before' ? window.loBefore : window.loAfter;
  const hi = side === 'before' ? window.hiBefore : window.hiAfter;

  return (
    path.length > parent.length &&
    startsWith(path, parent) &&
    path[parent.length] >= lo &&
    path[parent.length] <= hi
  );
};

export const indexWindowsByParent = (
  windows: readonly Window[],
  side: 'after' | 'before'
) => {
  const byParent = new Map<string, Window[]>();

  for (const window of windows) {
    const key = pathKey(
      side === 'before' ? window.parentBefore : window.parentAfter
    );
    const list = byParent.get(key);

    if (list) list.push(window);
    else byParent.set(key, [window]);
  }

  return byParent;
};

export const holdsAnyWindow = (
  byParent: ReadonlyMap<string, readonly Window[]>,
  path: readonly number[],
  side: 'after' | 'before'
) => {
  if (byParent.size === 0 || path.length === 0) return false;

  let key = '';

  for (let depth = 0; depth < path.length; depth++) {
    const list = byParent.get(key);

    if (list) {
      const slot = path[depth];

      for (const window of list) {
        const lo = side === 'before' ? window.loBefore : window.loAfter;
        const hi = side === 'before' ? window.hiBefore : window.hiAfter;

        if (slot >= lo && slot <= hi) return true;
      }
    }
    key = depth === 0 ? `${path[0]}` : `${key}.${path[depth]}`;
  }

  return false;
};

export const changedWindowsOf = (
  segment: MappingSegment,
  countBefore: (parent: Path) => number
) => {
  const raw: Window[] = [];
  const retyped: Retyped[] = [];

  segment.change.iterChangedRanges(
    (fromBefore, toBefore, fromAfter, toAfter) => {
      const ownerBefore = tokenOwnerOf(segment.before, fromBefore, toBefore);
      const ownerAfter =
        ownerBefore && tokenOwnerOf(segment.after, fromAfter, toAfter);

      if (ownerBefore && ownerAfter?.length === ownerBefore.length) {
        retyped.push({ after: ownerAfter, before: ownerBefore });
        return;
      }
      const containerBefore = containerOf(segment.before, fromBefore, toBefore);
      const containerAfter = containerOf(segment.after, fromAfter, toAfter);
      let parentBefore: Path = [];
      let parentAfter: Path = [];

      for (let length = 1; length <= containerBefore.length; length++) {
        const prefix = containerBefore.slice(0, length) as Path;
        const mapped = mapPathForward(segment, prefix);

        if (
          !mapped ||
          mapped.length !== length ||
          !startsWith(containerAfter, mapped)
        ) {
          break;
        }
        parentBefore = prefix;
        parentAfter = mapped;
      }
      const [loBefore, hiBefore] = childWindowOf(
        segment.before,
        fromBefore,
        toBefore,
        parentBefore,
        containerBefore
      );
      const [loAfter, hiAfter] = childWindowOf(
        segment.after,
        fromAfter,
        toAfter,
        parentAfter,
        containerAfter
      );

      raw.push({
        hiAfter,
        hiBefore,
        loAfter,
        loBefore,
        parentAfter,
        parentBefore,
      });
    }
  );

  const groups = new Map<string, Window[]>();

  for (const window of raw) {
    const key = pathKey(window.parentBefore);
    const group = groups.get(key) ?? [];

    group.push(window);
    groups.set(key, group);
  }
  const merged: Window[] = [];

  for (const group of groups.values()) {
    group.sort((left, right) => left.loBefore - right.loBefore);
    const joined: Window[] = [];

    for (const window of group) {
      const last = joined.at(-1);

      if (
        last &&
        (window.loBefore <= last.hiBefore + 1 ||
          window.loAfter <= last.hiAfter + 1)
      ) {
        joined[joined.length - 1] = {
          ...last,
          hiAfter: Math.max(last.hiAfter, window.hiAfter),
          hiBefore: Math.max(last.hiBefore, window.hiBefore),
          loAfter: Math.min(last.loAfter, window.loAfter),
          loBefore: Math.min(last.loBefore, window.loBefore),
        };
      } else {
        joined.push(window);
      }
    }
    const { parentAfter, parentBefore } = joined[0];
    const oldCount = countBefore(parentBefore);
    const newCount = childCountAt(segment.after, parentAfter);
    let shift = 0;
    let aligned = true;

    for (const window of joined) {
      if (window.loAfter !== window.loBefore + shift) aligned = false;
      shift +=
        window.hiAfter - window.loAfter - (window.hiBefore - window.loBefore);
    }
    if (aligned && oldCount + shift === newCount) {
      merged.push(...joined);
      continue;
    }
    const first = joined[0];
    const last = getDefined(joined.at(-1));
    const lo = Math.min(first.loBefore, first.loAfter);
    const suffix = Math.min(
      oldCount - 1 - last.hiBefore,
      newCount - 1 - last.hiAfter
    );

    merged.push({
      hiAfter: newCount - 1 - suffix,
      hiBefore: oldCount - 1 - suffix,
      loAfter: lo,
      loBefore: lo,
      parentAfter,
      parentBefore,
    });
  }
  const covered = (path: readonly number[], except?: Window) =>
    merged.some(
      (window) => window !== except && holdsSlotOf(window, path, 'before')
    );
  const windows = merged
    .filter((window) => !covered(window.parentBefore, window))
    .map((window) => ({
      position: segment.before.childPosition(
        window.parentBefore,
        window.loBefore
      ),
      window,
    }))
    .sort((left, right) => right.position - left.position)
    .map(({ window }) => window);

  return {
    retyped: retyped.filter(({ before }) => !covered(before)),
    windows,
  };
};
