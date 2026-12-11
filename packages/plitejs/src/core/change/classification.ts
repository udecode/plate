import type {
  EditorTransactionTopLevelRange,
  NodeKey,
  SnapshotIndex,
  TopLevelRuntimeRange,
} from '../../interfaces/editor';
import { freezeInternal } from '../freeze-collections';
import type { ResolvedTokenNodeEntry } from '../resolved-token-cursor';
import { type PathTrie, pathTrie, TRIE_VALUE } from './child-runs';
import type { DocumentIndex, IndexedNodeRange } from './document-index';
import { jsonEqual } from './json';
import type { RootChange } from './root-change';
import {
  isTextNode,
  type JsonNode,
  nodeProps,
  PROPERTY_SECTION_LENGTH,
} from './tokens';

type ClassifyEntry = {
  flags: number;
  frozenPath: readonly number[] | null;
  node: JsonNode | null;
};

const IN_PATHS = 1;
const IN_RUNTIME = 2;
const IN_PROP_TARGETS = 4;

const getClassifyEntry = (
  trie: PathTrie<ClassifyEntry>,
  path: readonly number[]
): ClassifyEntry => {
  const slot = pathTrie(trie, path, true);
  let state = slot.get(TRIE_VALUE) as ClassifyEntry | undefined;

  if (!state) {
    state = { flags: 0, frozenPath: null, node: null };
    slot.set(TRIE_VALUE, state);
  }

  return state;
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

const rangeEvents = (
  entries: readonly ResolvedTokenNodeEntry[] | undefined,
  from: number,
  to: number
) => {
  const events: number[] = [];

  if (!entries || from === to) return events;
  for (const entry of entries) {
    if (entry.from >= to || from >= entry.to) continue;
    const isText = entry.kind === 'text' ? 1 : 0;

    if (from <= entry.from && entry.from < to) {
      events.push(entry.from * 4 + isText);
    }
    if (from <= entry.to - 1 && entry.to - 1 < to) {
      events.push((entry.to - 1) * 4 + 2 + isText);
    }
  }
  if (events.length > 1) events.sort((a, b) => a - b);

  return events;
};

const rangeMatched = (
  entries: readonly ResolvedTokenNodeEntry[] | undefined,
  from: number,
  to: number,
  textOnly: boolean
) => {
  const matched: ResolvedTokenNodeEntry[] = [];

  if (!entries || from === to) return matched;
  for (const entry of entries) {
    if (entry.from >= to || from >= entry.to) continue;
    if (
      textOnly
        ? entry.kind === 'text' &&
          Math.max(from, entry.contentFrom) < Math.min(to, entry.contentTo)
        : from <= entry.from && entry.from < to
    ) {
      matched.push(entry);
    }
  }
  if (matched.length > 1) {
    matched.sort((a, b) =>
      textOnly ? a.contentFrom - b.contentFrom : a.from - b.from
    );
  }

  return matched;
};

const textSliceOf = (
  entry: ResolvedTokenNodeEntry,
  from: number,
  to: number
) =>
  isTextNode(entry.node)
    ? entry.node.text.slice(
        Math.max(from, entry.contentFrom) - entry.contentFrom,
        Math.min(to, entry.contentTo) - entry.contentFrom
      )
    : '';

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
  const trie: PathTrie<ClassifyEntry> = new Map();
  const pathsOut: Array<readonly number[]> = [];
  const runtimeCandidatesOut: DocumentChangeRuntimeCandidate[] = [];
  const propertyTargetCandidatesOut: DocumentChangeRuntimeCandidate[] = [];
  const movedNode = change.movedNode(before);
  let nonSectionProperties = false;
  let properties = false;
  let structure = movedNode !== null;
  let text = false;

  const markPath = (
    state: ClassifyEntry,
    path: readonly number[],
    freezeCopy = false
  ) => {
    state.frozenPath ??= freezeCopy ? Object.freeze([...path]) : path;
    if ((state.flags & IN_PATHS) === 0) {
      state.flags |= IN_PATHS;
      pathsOut.push(state.frozenPath);
    }
  };
  const pushCandidate = (
    state: ClassifyEntry,
    flag: number,
    out: DocumentChangeRuntimeCandidate[],
    node: JsonNode
  ) => {
    state.node ??= node;
    if ((state.flags & flag) === 0) {
      state.flags |= flag;
      out.push(
        freezeInternal({
          node: state.node,
          path: state.frozenPath as readonly number[],
        })
      );
    }
  };

  if (movedNode) {
    markPath(getClassifyEntry(trie, movedNode.path), movedNode.path, true);
    const toState = getClassifyEntry(trie, movedNode.targetPath);

    markPath(toState, movedNode.targetPath, true);
    pushCandidate(
      toState,
      IN_RUNTIME,
      runtimeCandidatesOut,
      after.node(movedNode.targetPath)
    );
  }

  let positionBefore = 0;
  let positionAfter = 0;

  for (let index = 0; index < change.sections.length;) {
    const length = change.sections[index];
    const inserted = change.sections[index + 1];

    index += 2;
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
        ? before.nodeRangesTouching(fromBefore, toBefore, undefined, true)
        : undefined;

    if (beforeTouching) {
      for (const entry of beforeTouching) {
        if (entry.from < toBefore && fromBefore < entry.to) {
          markPath(getClassifyEntry(trie, entry.path), entry.path);
        }
      }
    }

    const afterTouching = after.nodeRangesTouching(
      fromAfter,
      toAfter,
      undefined,
      true
    );

    for (const entry of afterTouching) {
      const state = getClassifyEntry(trie, entry.path);

      state.frozenPath ??= entry.path;
      if (
        fromAfter !== toAfter &&
        entry.from < toAfter &&
        fromAfter < entry.to
      ) {
        markPath(state, entry.path);
      }
      pushCandidate(state, IN_RUNTIME, runtimeCandidatesOut, entry.node);
      if (isPropertySection && entry.from === fromAfter) {
        pushCandidate(
          state,
          IN_PROP_TARGETS,
          propertyTargetCandidatesOut,
          entry.node
        );
      }
    }

    if (isPropertySection) {
      properties = true;
      continue;
    }

    const beforeEvents = rangeEvents(beforeTouching, fromBefore, toBefore);
    const afterEvents = rangeEvents(afterTouching, fromAfter, toAfter);

    if (
      beforeEvents.length !== afterEvents.length ||
      beforeEvents.some((ev, i) => (ev & 3) !== (afterEvents[i] & 3))
    ) {
      structure = true;
      continue;
    }

    if (movedNode) continue;

    if (!text) {
      const bText = rangeMatched(beforeTouching, fromBefore, toBefore, true);
      const aText = rangeMatched(afterTouching, fromAfter, toAfter, true);

      if (
        bText.length !== aText.length ||
        bText.some(
          (entry, i) =>
            textSliceOf(entry, fromBefore, toBefore) !==
            textSliceOf(aText[i], fromAfter, toAfter)
        )
      ) {
        text = true;
      }
    }

    const bOpen = rangeMatched(beforeTouching, fromBefore, toBefore, false);
    const aOpen = rangeMatched(afterTouching, fromAfter, toAfter, false);

    if (
      bOpen.length !== aOpen.length ||
      bOpen.some(
        (entry, i) =>
          entry.node !== aOpen[i].node &&
          !jsonEqual(nodeProps(entry.node), nodeProps(aOpen[i].node))
      )
    ) {
      nonSectionProperties = true;
      properties = true;
    }
  }

  const classification = Object.freeze({
    paths: Object.freeze(pathsOut),
    properties,
    structure,
    text,
  });

  TRUSTED_ROOT_CLASSIFICATIONS.add(classification);

  return freezeInternal({
    classification,
    nonSectionProperties,
    propertyTargetCandidates: freezeInternal(propertyTargetCandidatesOut),
    runtimeCandidates: freezeInternal(runtimeCandidatesOut),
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
  const seen: PathTrie<true> = new Map();
  const pathsOut: Array<readonly number[]> = [];

  change.iterChangedRanges((_fromBefore, _toBefore, fromAfter, toAfter) => {
    for (const { path } of after.nodeRangesTouching(fromAfter, toAfter)) {
      const slot = pathTrie(seen, path, true);

      if (!slot.has(TRIE_VALUE)) {
        slot.set(TRIE_VALUE, true);
        pathsOut.push(freezeInternal([...path]));
      }
    }
  });

  return freezeInternal(pathsOut);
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
    const entries = document.nodeRangesTouching(
      side === 'before' ? fromBefore : fromAfter,
      side === 'before' ? toBefore : toAfter
    );

    for (const entry of entries) {
      const key = keyAt(entry.path);

      if (key) touched.set(key, entry);
    }
  });

  return touched;
};

type RemovedSlots = PathTrie<readonly number[] | null>;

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

  pathTrie(slots, entry.path, true).set(TRIE_VALUE, slot);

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

      const cached = pathTrie(slots, sibling);

      if (cached?.has(TRIE_VALUE)) {
        return cached.get(TRIE_VALUE) as readonly number[] | null;
      }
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
