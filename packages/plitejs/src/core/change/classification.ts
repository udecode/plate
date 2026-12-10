import type {
  EditorTransactionTopLevelRange,
  NodeKey,
  SnapshotIndex,
  TopLevelRuntimeRange,
} from '../../interfaces/editor';
import { freezeInternal } from '../freeze-collections';
import type { DocumentIndex, IndexedNodeRange } from './document-index';
import { jsonEqual } from './json';
import type { RootChange } from './root-change';
import {
  isTextNode,
  type JsonNode,
  nodeProps,
  PROPERTY_SECTION_LENGTH,
} from './tokens';

const joinPathKey = (path: readonly number[]): string => {
  switch (path.length) {
    case 0: {
      return '';
    }
    case 1: {
      return `${path[0]}`;
    }
    case 2: {
      return `${path[0]},${path[1]}`;
    }
    case 3: {
      return `${path[0]},${path[1]},${path[2]}`;
    }
    default: {
      return path.join(',');
    }
  }
};

const TRUSTED_ROOT_CLASSIFICATIONS =
  new WeakSet<DocumentChangeRootClassification>();

export const isTrustedRootClassification = (
  value: DocumentChangeRootClassification
): boolean => TRUSTED_ROOT_CLASSIFICATIONS.has(value);

export type DocumentChangeRootClassification = Readonly<{
  paths: ReadonlyArray<readonly number[]>;
  properties: boolean;
  structure: boolean;
  text: boolean;
}>;

/**
 * Final-coordinate node candidate for node key publication.
 *
 * @internal
 */
export type DocumentChangeRuntimeCandidate = Readonly<{
  node: JsonNode;
  path: readonly number[];
}>;

const hasStructuralBoundaryInRange = (
  entries: readonly IndexedNodeRange[],
  from: number,
  to: number
): boolean => {
  for (const entry of entries) {
    if (
      (from <= entry.from && entry.from < to) ||
      (from <= entry.to - 1 && entry.to - 1 < to)
    ) {
      return true;
    }
  }

  return false;
};

const classifyDocumentRange = (
  document: DocumentIndex,
  from: number,
  to: number,
  touchingEntries?: readonly IndexedNodeRange[]
) => {
  const entries =
    from === to
      ? []
      : (touchingEntries ?? document.nodeRangesTouching(from, to)).filter(
          (entry) => entry.from < to && from < entry.to
        );
  const structure = entries
    .flatMap((entry) => [
      ...(from <= entry.from && entry.from < to
        ? [
            {
              position: entry.from,
              signature: `open:${entry.kind}`,
            },
          ]
        : []),
      ...(from <= entry.to - 1 && entry.to - 1 < to
        ? [
            {
              position: entry.to - 1,
              signature: `close:${entry.kind}`,
            },
          ]
        : []),
    ])
    .sort((left, right) => left.position - right.position)
    .map(({ signature }) => signature);
  const text = entries
    .filter((entry) => entry.kind === 'text')
    .sort((left, right) => left.contentFrom - right.contentFrom)
    .flatMap((entry) => {
      const start = Math.max(from, entry.contentFrom);
      const end = Math.min(to, entry.contentTo);

      if (start >= end) return [];

      const node = document.node(entry.path);

      return isTextNode(node)
        ? [node.text.slice(start - entry.contentFrom, end - entry.contentFrom)]
        : [];
    });
  const properties = entries
    .filter((entry) => from <= entry.from && entry.from < to)
    .sort((left, right) => left.from - right.from)
    .map((entry) => nodeProps(document.node(entry.path)));

  return { properties, structure, text };
};

export const classifyRootChangeWithRuntimeCandidates = (
  change: RootChange,
  before: DocumentIndex,
  after: DocumentIndex
): Readonly<{
  classification: DocumentChangeRootClassification;
  nonSectionProperties: boolean;
  propertyTargetCandidates: readonly DocumentChangeRuntimeCandidate[];
  runtimeCandidates: readonly DocumentChangeRuntimeCandidate[];
}> => {
  const paths = new Map<string, readonly number[]>();
  const runtimeCandidates = new Map<string, DocumentChangeRuntimeCandidate>();
  const propertyTargetCandidates = new Map<
    string,
    DocumentChangeRuntimeCandidate
  >();
  const movedNode = change.movedNode(before);
  let nonSectionProperties = false;
  let properties = false;
  let structure = movedNode !== null;
  let text = false;

  if (movedNode) {
    paths.set(joinPathKey(movedNode.path), Object.freeze([...movedNode.path]));
    paths.set(
      joinPathKey(movedNode.targetPath),
      Object.freeze([...movedNode.targetPath])
    );
    runtimeCandidates.set(
      joinPathKey(movedNode.targetPath),
      freezeInternal({
        node: after.node(movedNode.targetPath),
        path: Object.freeze([...movedNode.targetPath]),
      })
    );
  }

  let positionBefore = 0;
  let positionAfter = 0;

  for (let index = 0; index < change.sections.length;) {
    const length = change.sections[index];

    index += 1;
    const inserted = change.sections[index];

    index += 1;
    const fromBefore = positionBefore;
    const toBefore = positionBefore + length;
    const fromAfter = positionAfter;
    const toAfter = positionAfter + (inserted < 0 ? length : inserted);

    positionBefore = toBefore;
    positionAfter = toAfter;

    if (inserted === -1) continue;

    const isPropertySection = inserted === PROPERTY_SECTION_LENGTH;
    const beforeTouching =
      !isPropertySection && fromBefore !== toBefore
        ? before.nodeRangesTouching(fromBefore, toBefore)
        : undefined;

    if (beforeTouching) {
      for (const entry of beforeTouching) {
        if (entry.from >= toBefore || fromBefore >= entry.to) continue;
        const key = joinPathKey(entry.path);

        if (!paths.has(key)) paths.set(key, Object.freeze([...entry.path]));
      }
    }

    const afterTouching = after.nodeRangesTouching(fromAfter, toAfter);

    for (const entry of afterTouching) {
      const key = joinPathKey(entry.path);
      const frozenPath = paths.get(key) ?? Object.freeze([...entry.path]);

      if (
        fromAfter !== toAfter &&
        entry.from < toAfter &&
        fromAfter < entry.to &&
        !paths.has(key)
      ) {
        paths.set(key, frozenPath);
      }
      const existingCandidate = runtimeCandidates.get(key);
      const candidateNode = existingCandidate?.node ?? after.node(entry.path);

      if (!existingCandidate) {
        runtimeCandidates.set(
          key,
          freezeInternal({ node: candidateNode, path: frozenPath })
        );
      }
      if (isPropertySection && entry.from === fromAfter) {
        propertyTargetCandidates.set(
          key,
          freezeInternal({ node: candidateNode, path: frozenPath })
        );
      }
    }

    if (isPropertySection) {
      properties = true;
      continue;
    }

    if (
      (fromBefore === toBefore &&
        hasStructuralBoundaryInRange(afterTouching, fromAfter, toAfter)) ||
      (fromAfter === toAfter &&
        beforeTouching !== undefined &&
        hasStructuralBoundaryInRange(beforeTouching, fromBefore, toBefore))
    ) {
      structure = true;
      continue;
    }

    const beforeRange = classifyDocumentRange(
      before,
      fromBefore,
      toBefore,
      beforeTouching
    );
    const afterRange = classifyDocumentRange(
      after,
      fromAfter,
      toAfter,
      afterTouching
    );
    const beforeStructure = beforeRange.structure;
    const afterStructure = afterRange.structure;
    const rangeStructureChanged =
      beforeStructure.length !== afterStructure.length ||
      beforeStructure.some(
        (signature, innerIndex) => signature !== afterStructure[innerIndex]
      );

    if (rangeStructureChanged) {
      structure = true;
      continue;
    }

    if (movedNode) continue;

    const beforeText = beforeRange.text;
    const afterText = afterRange.text;

    if (
      beforeText.length !== afterText.length ||
      beforeText.some((value, innerIndex2) => value !== afterText[innerIndex2])
    ) {
      text = true;
    }

    const beforeOpen = beforeRange.properties;
    const afterOpen = afterRange.properties;

    if (
      beforeOpen.length !== afterOpen.length ||
      beforeOpen.some(
        (token, innerIndex3) =>
          !afterOpen[innerIndex3] || !jsonEqual(token, afterOpen[innerIndex3])
      )
    ) {
      nonSectionProperties = true;
      properties = true;
    }
  }

  const classification = Object.freeze({
    paths: Object.freeze([...paths.values()]),
    properties,
    structure,
    text,
  });

  TRUSTED_ROOT_CLASSIFICATIONS.add(classification);

  return freezeInternal({
    classification,
    nonSectionProperties,
    propertyTargetCandidates: freezeInternal([
      ...propertyTargetCandidates.values(),
    ]),
    runtimeCandidates: freezeInternal([...runtimeCandidates.values()]),
  });
};

export const classifyRootChange = (
  change: RootChange,
  before: DocumentIndex,
  after: DocumentIndex
): DocumentChangeRootClassification =>
  classifyRootChangeWithRuntimeCandidates(change, before, after).classification;

/**
 * Classify one root without publishing classification metadata.
 *
 * @internal
 */
export const classifyDocumentChangeRoot = (
  change: RootChange,
  before: DocumentIndex,
  after: DocumentIndex
): DocumentChangeRootClassification =>
  classifyRootChange(change, before, after);

const getTopLevelRangeForSpan = (
  document: DocumentIndex,
  from: number,
  to: number
): TopLevelRuntimeRange | null => {
  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;

  for (const entry of document.nodeRangesTouching(from, to)) {
    const first = entry.path[0];

    if (first === undefined) continue;
    if (first < min) min = first;
    if (first > max) max = first;
  }

  return min <= max ? Object.freeze([min, max]) : null;
};

/**
 * Final-coordinate paths at or inside one root change. Removed-only
 * ranges resolve to their surviving boundary; an empty result means the root.
 *
 * @internal
 */
export const getDocumentChangeAfterPaths = (
  change: RootChange,
  after: DocumentIndex
): ReadonlyArray<readonly number[]> => {
  const paths = new Map<string, readonly number[]>();

  change.iterChangedRanges((_fromBefore, _toBefore, fromAfter, toAfter) => {
    for (const entry of after.nodeRangesTouching(fromAfter, toAfter)) {
      const key = joinPathKey(entry.path);

      if (!paths.has(key)) paths.set(key, freezeInternal([...entry.path]));
    }
  });

  return freezeInternal([...paths.values()]);
};

/**
 * Bounded top-level windows for each changed root range.
 *
 * @internal
 */
export const getDocumentChangeTopLevelRanges = (
  change: RootChange,
  before: DocumentIndex,
  after: DocumentIndex
): readonly EditorTransactionTopLevelRange[] => {
  const ranges: EditorTransactionTopLevelRange[] = [];

  change.iterChangedRanges((fromBefore, toBefore, fromAfter, toAfter) => {
    ranges.push(
      Object.freeze({
        after: getTopLevelRangeForSpan(after, fromAfter, toAfter),
        before: getTopLevelRangeForSpan(before, fromBefore, toBefore),
      })
    );
  });

  return Object.freeze(ranges);
};

type IndexedRoot = Readonly<{ document: DocumentIndex; keys: SnapshotIndex }>;

/** @internal */
export const getDocumentChangeTouchedKeys = (
  change: RootChange,
  side: 'after' | 'before',
  document: DocumentIndex,
  keyAt: (path: readonly number[]) => NodeKey | null
) => {
  const touched = new Map<NodeKey, IndexedNodeRange>();

  change.iterChangedRanges((fromBefore, toBefore, fromAfter, toAfter) => {
    const entries =
      side === 'before'
        ? document.nodeRangesTouching(fromBefore, toBefore)
        : document.nodeRangesTouching(fromAfter, toAfter);

    for (const entry of entries) {
      const key = keyAt(entry.path);

      if (key) touched.set(key, entry);
    }
  });

  return touched;
};

type RemovedSlots = Map<string, readonly number[] | null>;

const removedGap = (
  change: RootChange,
  entry: IndexedNodeRange,
  before: SnapshotIndex,
  after: IndexedRoot,
  slots: RemovedSlots
) => {
  let parent: readonly number[] = [];
  let depth = entry.path.length - 1;

  for (; depth > 0; depth -= 1) {
    const key = before.keyAt(entry.path.slice(0, depth));
    const kept = key ? after.keys.pathOf(key) : null;

    if (kept) {
      parent = kept;
      break;
    }
  }

  const slot = slotAfterKeptPrevious(
    entry.path,
    depth,
    parent,
    before,
    after,
    slots
  );

  slots.set(joinPathKey(entry.path), slot);

  return Object.freeze(
    slot ?? [
      ...parent,
      after.document.childrenBefore(parent, change.mapPos(entry.from) ?? 0),
    ]
  );
};

const slotAfterKeptPrevious = (
  path: readonly number[],
  depth: number,
  parent: readonly number[],
  before: SnapshotIndex,
  after: IndexedRoot,
  slots: RemovedSlots
) => {
  for (let level = path.length; level > depth; level -= 1) {
    for (let index = path[level - 1] - 1; index >= 0; index -= 1) {
      const sibling = [...path.slice(0, level - 1), index];
      const key = before.keyAt(sibling);
      const previous = key ? after.keys.pathOf(key) : null;

      if (previous) {
        return previous.length === parent.length + 1 &&
          parent.every((part, at) => previous[at] === part)
          ? [...parent, previous[parent.length] + 1]
          : null;
      }

      const slot = slots.get(joinPathKey(sibling));

      if (slot !== undefined) return slot;
    }
  }

  return null;
};

/** @internal */
export const getDocumentChangeRemovedNodes = (
  change: RootChange,
  before: IndexedRoot,
  after: IndexedRoot | null
) => {
  const removed: Array<
    Readonly<{ key: NodeKey; node: JsonNode; path: readonly number[] }>
  > = [];
  const slots: RemovedSlots = new Map();

  for (const [key, entry] of getDocumentChangeTouchedKeys(
    change,
    'before',
    before.document,
    before.keys.keyAt
  )) {
    if (after?.keys.pathOf(key)) continue;
    removed.push(
      Object.freeze({
        key,
        node: before.document.node(entry.path),
        path: after
          ? removedGap(change, entry, before.keys, after, slots)
          : Object.freeze([0]),
      })
    );
  }

  return Object.freeze(removed);
};
