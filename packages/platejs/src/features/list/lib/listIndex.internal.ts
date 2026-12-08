import {
  ElementApi,
  PathApi,
  type Descendant,
  type Editor,
  type EditorCommit,
  type EditorCoreStateView,
  type EditorDocumentValue,
  type EditorSnapshot,
  type Element,
  type NamedRootKey,
  type NodeKey,
  type Path,
  type RootKey,
} from '../../../core';
import {
  getEditorCommitSnapshot,
  getInternalEditorRuntimeOwner,
  isDocumentView,
  readDocumentRootChildren,
  readShownPreview,
} from '../../../facade';
import { failInvariant } from '../../../internal/failInvariant';
import { BaseHeadingPlugin } from '../../basic-nodes';
import {
  changeLanes,
  countAll,
  createLanes,
  DEFAULT_LIST_ID,
  hasCompoundLevelLabel,
  latestAtOrAbove,
  type EntryOrder,
  type ListEntry,
  type ListFacts,
  type ListLanes,
  numberingMetrics,
  readAncestorEntries,
  restartLimit,
  sitsBetweenAnchors,
} from './listNumbering.internal';
import {
  type AncestorValue,
  buildListMarker,
  isListItem,
  isListLevels,
  isListOrdinal,
  listItemDepth,
  type ListMarker,
  type ListStyleScheme,
} from './listSchemes.internal';

export {
  DEFAULT_LIST_STYLE_SCHEME,
  getElementListStyle,
  isCompatibleLevelLabel,
  isCompatibleLevelStyle,
  isListItem,
  isListLevels,
  isListOrdinal,
  isListType,
  LIST_TYPES,
  listDepth,
  listItemDepth,
  normalizeListStyle,
  resolveDefaultListStyle,
  resolveElementListStyle,
  type ListLevel,
  type ListLevels,
  type ListMarker,
  type ListStyleScheme,
} from './listSchemes.internal';

export const LIST_FIELDS = [
  'checked',
  'listId',
  'listLevels',
  'listRestart',
  'listStart',
  'listStyle',
  'listType',
] as const;

export const getHeadingType = (editor: Editor) => {
  const heading = editor.plugin(BaseHeadingPlugin);

  return heading.installed ? heading.schema.type : undefined;
};

export const getHeadingLevel = (
  editor: Editor,
  node: Readonly<Element>
): number | undefined => {
  const heading = editor.plugin(BaseHeadingPlugin);

  return heading.installed ? heading.read.level(node) : undefined;
};

const readListFacts = (element: Element): ListFacts | undefined => {
  if (!isListItem(element)) return undefined;

  return {
    id: typeof element.listId === 'string' ? element.listId : DEFAULT_LIST_ID,
    level: listItemDepth(element),
    levels: isListLevels(element.listLevels) ? element.listLevels : undefined,
    numbered: element.listType === 'numbered',
    restart: isListOrdinal(element.listRestart)
      ? element.listRestart
      : undefined,
    start: isListOrdinal(element.listStart) ? element.listStart : undefined,
    style:
      typeof element.listStyle === 'string' && element.listStyle.length > 0
        ? element.listStyle
        : undefined,
  };
};

const sameFacts = (left: ListFacts, right: ListFacts) =>
  left.id === right.id &&
  left.level === right.level &&
  left.levels === right.levels &&
  left.numbered === right.numbered &&
  left.restart === right.restart &&
  left.start === right.start &&
  left.style === right.style;

const nodeAt = (children: readonly Descendant[], path: Path) => {
  let node: Descendant | undefined;
  let nodes = children;

  for (const index of path) {
    node = nodes[index];
    if (!node) return undefined;
    nodes = ElementApi.isElement(node) ? node.children : [];
  }

  return node;
};

const visitElements = (
  children: readonly Descendant[],
  visit: (element: Element, path: Path) => void,
  parentPath: Path = []
) => {
  children.forEach((node, index) => {
    if (!ElementApi.isElement(node)) return;

    const path = [...parentPath, index];

    visit(node, path);
    visitElements(node.children, visit, path);
  });
};

type RootIndex = {
  byKey: Map<NodeKey, ListEntry<NodeKey>>;
  /** The children this index was built for; other children rebuild it or count on their own. */
  children: readonly Descendant[];
  /** Keys whose number changed, per revision, for the writers in each view. */
  changes: Array<{ keys: NodeKey[]; revision: number }>;
  lists: Map<string, ListLanes<NodeKey>>;
  revision: number;
  snapshot: EditorSnapshot;
};

const CHANGE_LOG_LIMIT = 64;

const compareDocumentOrder = (left: Path, right: Path) =>
  PathApi.compare(left, right) || left.length - right.length;

export const getListIndexMetrics = () => Object.freeze({ ...numberingMetrics });

type ListIndexLane = 'stored' | 'accepted' | 'proposed';

const indexes = new WeakMap<
  object,
  Map<ListIndexLane, Map<RootKey, RootIndex>>
>();

const laneOf = (editor: Editor): ListIndexLane =>
  readShownPreview(editor) ?? 'stored';

const getLaneRoots = (editor: Editor): Map<RootKey, RootIndex> | undefined =>
  indexes.get(getInternalEditorRuntimeOwner(editor))?.get(laneOf(editor));

const ensureLaneRoots = (editor: Editor): Map<RootKey, RootIndex> => {
  const owner = getInternalEditorRuntimeOwner(editor);
  const lane = laneOf(editor);
  let byLane = indexes.get(owner);

  if (!byLane) {
    byLane = new Map();
    indexes.set(owner, byLane);
  }

  let roots = byLane.get(lane);

  if (!roots) {
    roots = new Map();
    byLane.set(lane, roots);
  }

  return roots;
};

type FactsReader = (element: Element) => ListFacts | undefined;

type ContentCheck = EditorCoreStateView['nodes']['isContent'];

const contentReaders = new WeakMap<ContentCheck, FactsReader>();

const contentFacts = (isContent: ContentCheck): FactsReader => {
  let reader = contentReaders.get(isContent);

  if (!reader) {
    reader = (element) => {
      const facts = readListFacts(element);

      return facts && isContent(element) ? facts : undefined;
    };
    contentReaders.set(isContent, reader);
  }

  return reader;
};

const buildRootIndex = (
  snapshot: EditorSnapshot,
  factsOf: FactsReader
): RootIndex => {
  const { children } = snapshot;
  const byKey = new Map<NodeKey, ListEntry<NodeKey>>();
  const entries = new Map<string, Array<ListEntry<NodeKey>>>();
  const lists = new Map<string, ListLanes<NodeKey>>();

  visitElements(children, (element, path) => {
    const facts = factsOf(element);
    const key = facts && snapshot.index.keyAt(path);

    if (!facts || !key) return;

    const entry = { facts, key, ordinal: undefined };
    const list = entries.get(facts.id);

    byKey.set(key, entry);
    if (list) list.push(entry);
    else entries.set(facts.id, [entry]);
  });

  for (const [id, list] of entries) {
    countAll(list);
    lists.set(id, createLanes(list));
  }

  return { byKey, changes: [], children, lists, revision: 0, snapshot };
};

// A rebuild moves the revision and logs every key, so each view rewrites its
// mounted numbers.
const rebuildRootIndex = (
  editor: Editor,
  root: RootKey,
  snapshot: EditorSnapshot,
  factsOf: FactsReader
) => {
  const roots = ensureLaneRoots(editor);

  const previous = roots.get(root);
  const index = buildRootIndex(snapshot, factsOf);

  if (previous) {
    index.revision = previous.revision + 1;
    index.changes = [
      { keys: [...index.byKey.keys()], revision: index.revision },
    ];
  }
  roots.set(root, index);

  return index;
};

export const syncListRootIndex = (
  editor: Editor,
  root: RootKey,
  snapshot: EditorSnapshot,
  isContent: ContentCheck
) => {
  const existing = getLaneRoots(editor)?.get(root);

  if (existing?.children === snapshot.children) return existing;

  return rebuildRootIndex(editor, root, snapshot, contentFacts(isContent));
};

/**
 * Apply one commit to every root this editor has numbered. A key whose list
 * facts and path are unchanged costs nothing, so typing and marks do no work.
 */
export const applyListCommit = (editor: Editor, commit: EditorCommit) => {
  const roots = getLaneRoots(editor);

  if (!roots) return;

  let factsOf: FactsReader | undefined;
  const content = () =>
    (factsOf ??= editor.read((state) => contentFacts(state.nodes.isContent)));

  for (const [root, index] of roots) {
    const named = root === 'main' ? undefined : root;
    const { changed } = commit;
    const before = getEditorCommitSnapshot(commit, root, 'before');
    const after = getEditorCommitSnapshot(commit, root, 'after');

    if (index.children === after.children) continue;
    if (
      !changed.has('structure', named) &&
      !changed.has('properties', named) &&
      !changed.has('replace', named)
    ) {
      if (index.children === before.children) {
        index.children = after.children;
        index.snapshot = after;
      } else {
        rebuildRootIndex(editor, root, after, content());
      }
      continue;
    }
    if (changed.has('replace', named) || index.children !== before.children) {
      rebuildRootIndex(editor, root, after, content());
      continue;
    }

    try {
      updateRootIndex(index, commit, named, before, after, content());
    } catch (error) {
      rebuildRootIndex(editor, root, after, content());
      throw error;
    }
  }
};

const orderIn =
  (snapshot: EditorSnapshot): EntryOrder<NodeKey> =>
  (left, right) => {
    const leftPath = snapshot.index.pathOf(left.key);
    const rightPath = snapshot.index.pathOf(right.key);

    if (!(leftPath && rightPath)) {
      throw new Error('A list item is not in its root.');
    }

    return compareDocumentOrder(leftPath, rightPath);
  };

const SAME_PATH_REACH = 4;
const SHIFTED_REACH = 1;

const keptEntries = (
  held: ReadonlyArray<{ entry: ListEntry<NodeKey>; samePath: boolean }>,
  lists: ReadonlyMap<string, ListLanes<NodeKey>>,
  orderBefore: EntryOrder<NodeKey>,
  orderAfter: EntryOrder<NodeKey>,
  untouched: (entry: ListEntry<NodeKey>) => boolean,
  structural: boolean
) => {
  const kept = new Set<ListEntry<NodeKey>>();
  const anchored = (entry: ListEntry<NodeKey>) =>
    untouched(entry) || kept.has(entry);
  const sits = (
    entry: ListEntry<NodeKey>,
    isAnchor: (entry: ListEntry<NodeKey>) => boolean,
    reach: number
  ) =>
    sitsBetweenAnchors(
      lists.get(entry.facts.id) ??
        failInvariant('A held list entry has no lanes.'),
      entry,
      orderBefore,
      orderAfter,
      isAnchor,
      reach
    );

  for (const { entry, samePath } of held) {
    if (samePath && (!structural || sits(entry, untouched, SAME_PATH_REACH))) {
      kept.add(entry);
    }
  }
  for (const { entry, samePath } of held) {
    if (!samePath && sits(entry, anchored, SHIFTED_REACH)) kept.add(entry);
  }

  return kept;
};

const updateRootIndex = (
  index: RootIndex,
  commit: EditorCommit,
  named: NamedRootKey | undefined,
  before: EditorSnapshot,
  after: EditorSnapshot,
  factsOf: FactsReader
) => {
  const candidates = new Set(commit.changed.nodeKeys('node', named));

  for (const key of commit.changed.nodeKeys('presence', named)) {
    candidates.add(key);
  }

  const orderBefore = orderIn(before);
  const orderAfter = orderIn(after);
  const structural = commit.changed.has('structure', named);
  const untouched = (entry: ListEntry<NodeKey>) =>
    !candidates.has(entry.key) && after.index.pathOf(entry.key) !== null;
  const changes = new Map<
    string,
    {
      placed: Array<ListEntry<NodeKey>>;
      removed: Map<ListEntry<NodeKey>, ListFacts>;
    }
  >();
  const changeOf = (id: string) => {
    let change = changes.get(id);

    if (!change) {
      change = { placed: [], removed: new Map() };
      changes.set(id, change);
    }

    return change;
  };
  const changedKeys: NodeKey[] = [];
  const onChange = (entry: ListEntry<NodeKey>) => {
    changedKeys.push(entry.key);
  };

  const read = [...candidates].map((key) => {
    const entry = index.byKey.get(key);
    const afterPath = after.index.pathOf(key);
    const afterNode = afterPath ? nodeAt(after.children, afterPath) : undefined;
    const facts = ElementApi.isElement(afterNode)
      ? factsOf(afterNode)
      : undefined;
    const beforePath =
      entry && facts && sameFacts(entry.facts, facts)
        ? before.index.pathOf(key)
        : null;
    const held =
      entry && beforePath && afterPath
        ? { entry, samePath: PathApi.equals(beforePath, afterPath) }
        : undefined;

    return { entry, facts, held, key };
  });
  const kept = keptEntries(
    read.flatMap(({ held }) => (held ? [held] : [])),
    index.lists,
    orderBefore,
    orderAfter,
    untouched,
    structural
  );

  for (const { entry, facts, key } of read) {
    if (entry && kept.has(entry)) continue;
    if (entry) {
      changeOf(entry.facts.id).removed.set(entry, entry.facts);
      if (!facts) {
        index.byKey.delete(key);
        continue;
      }
      entry.facts = facts;
      changeOf(facts.id).placed.push(entry);
    } else if (facts) {
      const created = { facts, key, ordinal: undefined };

      index.byKey.set(key, created);
      changeOf(facts.id).placed.push(created);
    }
  }

  for (const [id, { placed, removed }] of changes) {
    const lanes = changeLanes(
      index.lists.get(id) ?? createLanes<NodeKey>([]),
      removed,
      placed,
      orderBefore,
      orderAfter,
      onChange
    );

    if (lanes.size === 0) index.lists.delete(id);
    else index.lists.set(id, lanes);
    for (const entry of placed) {
      if (!entry.facts.numbered && entry.ordinal !== undefined) {
        entry.ordinal = undefined;
        onChange(entry);
      }
    }
  }

  index.children = after.children;
  index.snapshot = after;
  if (changedKeys.length > 0) {
    index.revision += 1;
    index.changes.push({ keys: changedKeys, revision: index.revision });
    if (index.changes.length > CHANGE_LOG_LIMIT) index.changes.shift();
  }
};

const readIndexAncestors = (
  index: RootIndex,
  entry: ListEntry<NodeKey>
): ReadonlyMap<number, AncestorValue> | undefined => {
  if (!hasCompoundLevelLabel(entry.facts)) return undefined;

  const lanes = index.lists.get(entry.facts.id);

  if (!lanes) return undefined;

  const entries = readAncestorEntries(lanes, entry, orderIn(index.snapshot));

  if (entries.size === 0) return undefined;

  const result = new Map<number, AncestorValue>();

  for (const [level, ancestor] of entries) {
    if (ancestor.ordinal === undefined) continue;
    const ancestorPath = index.snapshot.index.pathOf(ancestor.key);
    const ancestorNode = ancestorPath
      ? nodeAt(index.snapshot.children, ancestorPath)
      : undefined;

    result.set(level, {
      element: ElementApi.isElement(ancestorNode) ? ancestorNode : undefined,
      ordinal: ancestor.ordinal,
    });
  }

  return result;
};

/**
 * Resolves the full visual marker (style, optional expanded compound/custom label,
 * CSS `listStyleType`, and numeric ordinal) for a list item.
 */
export const readListMarker = (
  editor: Editor,
  state: EditorCoreStateView,
  element: Element,
  _path: Path,
  scheme?: ListStyleScheme
): ListMarker | undefined => {
  if (!isListItem(element)) return undefined;
  if (element.listType !== 'numbered') {
    return buildListMarker(element, undefined, undefined, scheme);
  }

  const snapshot = state.runtime.snapshot();
  const root = state.view.root() ?? 'main';
  const factsOf = contentFacts(state.nodes.isContent);

  if (isDocumentView(editor)) {
    const counted = countDetached(snapshot.children, factsOf).get(element);

    return buildListMarker(
      element,
      counted?.ordinal,
      counted?.ancestors,
      scheme
    );
  }

  const roots = getLaneRoots(editor);
  const index = roots?.get(root);

  if (index && index.children !== snapshot.children) {
    const counted = countDetached(snapshot.children, factsOf).get(element);

    return buildListMarker(
      element,
      counted?.ordinal,
      counted?.ancestors,
      scheme
    );
  }

  const key = state.key(element);

  if (!key) return buildListMarker(element, undefined, undefined, scheme);
  if (snapshot.index.pathOf(key) === null) {
    if (state.view.root() !== undefined) {
      return buildListMarker(element, undefined, undefined, scheme);
    }

    for (const [candidateRoot, candidateIndex] of roots ?? []) {
      const item = candidateIndex.byKey.get(key);

      if (item && candidateIndex.children === state.root(candidateRoot)) {
        return buildListMarker(
          element,
          item.ordinal,
          readIndexAncestors(candidateIndex, item),
          scheme
        );
      }
    }

    return buildListMarker(element, undefined, undefined, scheme);
  }

  const activeIndex =
    index ?? rebuildRootIndex(editor, root, snapshot, factsOf);
  const entry = activeIndex.byKey.get(key);

  return buildListMarker(
    element,
    entry?.ordinal,
    entry ? readIndexAncestors(activeIndex, entry) : undefined,
    scheme
  );
};

/**
 * Number of a numbered item in the state's root. A snapshot that matches the
 * live index reads it, and the first read builds that index; any other
 * snapshot, such as one inside a transaction, is counted on its own.
 */
export const readListOrdinal = (
  editor: Editor,
  state: Pick<
    EditorCoreStateView,
    'key' | 'nodes' | 'root' | 'runtime' | 'view'
  >,
  element: Element,
  _path: Path
): number | undefined => {
  if (element.listType !== 'numbered') return undefined;

  const snapshot = state.runtime.snapshot();
  const root = state.view.root() ?? 'main';
  const factsOf = contentFacts(state.nodes.isContent);

  if (isDocumentView(editor)) {
    return countDetached(snapshot.children, factsOf).get(element)?.ordinal;
  }

  const roots = getLaneRoots(editor);
  const index = roots?.get(root);

  if (index && index.children !== snapshot.children) {
    return countDetached(snapshot.children, factsOf).get(element)?.ordinal;
  }

  const key = state.key(element);

  if (!key) return undefined;
  if (snapshot.index.pathOf(key) === null) {
    if (state.view.root() !== undefined) return undefined;

    for (const [candidateRoot, candidateIndex] of roots ?? []) {
      const item = candidateIndex.byKey.get(key);

      if (item && candidateIndex.children === state.root(candidateRoot)) {
        return item.ordinal;
      }
    }

    return undefined;
  }

  return (index ?? rebuildRootIndex(editor, root, snapshot, factsOf)).byKey.get(
    key
  )?.ordinal;
};

/**
 * Numbers changed since `revision` in one root, for a view that writes them
 * onto its mounted lists. `keys` is `undefined` when the log no longer reaches
 * back that far, so the view rewrites every mounted list.
 */
export const readListOrdinalChanges = (
  editor: Editor,
  root: RootKey,
  revision: number
):
  | Readonly<{ keys: readonly NodeKey[] | undefined; revision: number }>
  | undefined => {
  const index = getLaneRoots(editor)?.get(root);

  if (!index) return undefined;
  if (revision === index.revision) return { keys: [], revision };

  const first = index.changes[0];

  if (!first || first.revision > revision + 1) {
    return { keys: undefined, revision: index.revision };
  }

  const keys = new Set<NodeKey>();

  for (const change of index.changes) {
    if (change.revision > revision) {
      for (const key of change.keys) keys.add(key);
    }
  }

  return { keys: [...keys], revision: index.revision };
};

export const readListRevisions = (editor: Editor) =>
  new Map(
    [...(getLaneRoots(editor) ?? [])].map(([root, index]) => [
      root,
      index.revision,
    ])
  );

/** The current marker of one key, including expanded compound labels when present. */
export const readListMarkerByKey = (
  editor: Editor,
  root: RootKey | undefined,
  key: NodeKey,
  scheme?: ListStyleScheme
): ListMarker | undefined => {
  const roots = getLaneRoots(editor);
  const readFrom = (index: RootIndex): ListMarker | undefined => {
    const item = index.byKey.get(key);

    if (!item) return undefined;
    const path = index.snapshot.index.pathOf(key);
    const node = path ? nodeAt(index.snapshot.children, path) : undefined;

    if (!ElementApi.isElement(node)) return undefined;

    return buildListMarker(
      node,
      item.ordinal,
      readIndexAncestors(index, item),
      scheme
    );
  };

  if (root !== undefined) {
    const index = roots?.get(root);
    const fromIndex = index ? readFrom(index) : undefined;

    if (fromIndex) return fromIndex;
  } else {
    for (const index of roots?.values() ?? []) {
      const marker = readFrom(index);

      if (marker) return marker;
    }
  }

  // Fallback for bullet-only roots that have not built a numbered list index.
  const entry = editor.read((state) =>
    state.nodes.get(key, { match: ElementApi.isElement })
  );

  if (!entry || !isListItem(entry[0]) || entry[0].listType === 'numbered') {
    return undefined;
  }

  return buildListMarker(entry[0], undefined, undefined, scheme);
};

type DetachedListCount = Readonly<{
  ancestors?: ReadonlyMap<number, AncestorValue>;
  ordinal: number;
}>;

const detachedOrdinals = new WeakMap<
  readonly Descendant[],
  WeakMap<FactsReader, WeakMap<Element, DetachedListCount>>
>();

// One count of a root's content keyed by element, cached for the content's
// lifetime: encoders and uncommitted states read it.
const countDetached = (
  children: readonly Descendant[],
  factsOf: FactsReader
) => {
  let byReader = detachedOrdinals.get(children);

  if (!byReader) {
    byReader = new WeakMap();
    detachedOrdinals.set(children, byReader);
  }

  const known = byReader.get(factsOf);

  if (known) return known;

  const values = new WeakMap<Element, DetachedListCount>();
  const lists = new Map<string, Array<ListEntry<Element>>>();

  byReader.set(factsOf, values);
  visitElements(children, (node) => {
    const facts = factsOf(node);

    if (!facts) return;

    const entry = { facts, key: node, ordinal: undefined };
    const list = lists.get(facts.id);

    if (list) list.push(entry);
    else lists.set(facts.id, [entry]);
  });
  for (const list of lists.values()) {
    countAll(list);
    const needsAncestors = list.some((entry) =>
      hasCompoundLevelLabel(entry.facts)
    );
    const lastNumbered = needsAncestors
      ? new Map<
          number,
          Readonly<{ entry: ListEntry<Element>; index: number }>
        >()
      : undefined;
    const ancestorStack: Array<{ index: number; level: number }> = [];

    list.forEach((entry, index) => {
      if (entry.ordinal !== undefined) {
        let ancestors: Map<number, AncestorValue> | undefined;

        if (lastNumbered && hasCompoundLevelLabel(entry.facts)) {
          ancestors = new Map<number, AncestorValue>();
          for (const [ancestorLevel, candidate] of lastNumbered) {
            if (
              ancestorLevel >= entry.facts.level ||
              candidate.entry.ordinal === undefined
            ) {
              continue;
            }

            const limit = restartLimit({
              ...candidate.entry.facts,
              level: ancestorLevel,
              levels: entry.facts.levels ?? candidate.entry.facts.levels,
            });
            const closed =
              latestAtOrAbove(
                ancestorStack,
                Math.min(ancestorLevel - 1, limit)
              ) > candidate.index;

            if (!closed) {
              ancestors.set(ancestorLevel, {
                element: candidate.entry.key,
                ordinal: candidate.entry.ordinal,
              });
            }
          }
        }

        values.set(entry.key, {
          ...(ancestors && ancestors.size > 0 ? { ancestors } : {}),
          ordinal: entry.ordinal,
        });
        lastNumbered?.set(entry.facts.level, { entry, index });
      }
      if (needsAncestors) {
        while (
          (ancestorStack.at(-1)?.level ?? Number.NEGATIVE_INFINITY) >=
          entry.facts.level
        ) {
          ancestorStack.pop();
        }
        ancestorStack.push({ index, level: entry.facts.level });
      }
    });
  }

  return values;
};

const getDocumentRoot = (document: EditorDocumentValue, root: RootKey) =>
  readDocumentRootChildren(document, root) ?? [];

export const getDocumentListOrdinal = (
  document: EditorDocumentValue,
  root: RootKey,
  element: Element
): number | undefined =>
  element.listType === 'numbered'
    ? countDetached(getDocumentRoot(document, root), readListFacts).get(element)
        ?.ordinal
    : undefined;

export const getDocumentListMarker = (
  document: EditorDocumentValue,
  root: RootKey,
  element: Element,
  scheme?: ListStyleScheme
): ListMarker | undefined => {
  if (!isListItem(element)) return undefined;
  if (element.listType !== 'numbered') {
    return buildListMarker(element, undefined, undefined, scheme);
  }
  const counted = countDetached(
    getDocumentRoot(document, root),
    readListFacts
  ).get(element);

  return buildListMarker(element, counted?.ordinal, counted?.ancestors, scheme);
};
