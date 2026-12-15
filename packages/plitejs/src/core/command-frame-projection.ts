import type {
  AnyEditor as Editor,
  EditorCommandPlace,
  EditorDocumentValue,
  Selection,
  SnapshotIndex,
  TransactionSpec,
} from '../interfaces/editor';
import { type Descendant, NodeApi } from '../interfaces/node';
import { PointApi } from '../interfaces/point';
import { RangeApi } from '../interfaces/range';
import { SelectionApi } from '../interfaces/selection';
import { getDefined } from '../internal/get-defined';
import {
  bindNodeKeyOnce,
  deferNodeKeys,
  type SpecNodeKeyOverlay,
  withSpecNodeKeyOverlay,
} from '../utils/node-keys';
import { enterAnchorScope } from './anchor-state';
import {
  DocumentChange,
  getInternalDocumentChangeEntries,
  getInternalDocumentRootChange,
  valueRootIndex,
  valueRootNodes,
} from './change/document-change';
import type { NodeList } from './change/document-index';
import { copyRoot, copyRoots, visitRootNames } from './change/lazy-root';
import { mapRootChangePositionBackward } from './change/root-change';
import {
  type CommandProjection,
  getEditorCommandDocument,
  unplacedIn,
} from './command-document';
import type { CompositionStamp } from './composition-stamp';
import { hasEditorContent, isEditorContent } from './content';
import { nodeAt } from './content-landing';
import { getEditorDocumentValue } from './document-revisions';
import {
  assertRootPlaced,
  carryCurrentCaret,
  withEditorUpdateRootScope,
} from './draft-selection';
import { getEditorRuntimeOwner, getEditorSchema } from './editor-runtime';
import {
  getOwnerStore,
  getTransactionSnapshot,
  isEditorDryRun,
  type TransactionDraft,
} from './owner-store';
import { advanceSnapshotIndex } from './projection-index';
import { MAIN_ROOT_KEY } from './public-root';
import { changedRootsOf } from './root-ownership';
import {
  mapSnapshotIndexThroughChange,
  snapshotIndexOf,
} from './snapshot-index';
import { getSnapshot, retainTransactionSnapshotIndex } from './state-snapshots';
import { createEditorDocumentChangeBuilder } from './transaction-step';
import { mapBookThroughStep } from './view-carets';
import { countCoreWork } from './work';

export const COMMAND_FRAME_STORED = new WeakMap<Editor, EditorDocumentValue>();

/** @internal */
export const getCommandFrameStoredValue = (
  editor: Editor
): EditorDocumentValue | undefined =>
  COMMAND_FRAME_STORED.get(getEditorRuntimeOwner(editor));

/**
 * The command frame: a command runs on the document every pending change
 * accepts, which the registered command document projects, and its writes
 * record into the stored document.
 *
 * @internal
 */
export type FramedOn = Readonly<{
  children: readonly Descendant[];
  generation: number;
}>;

export const FRAMED_SPECS = new WeakMap<
  TransactionSpec,
  Readonly<{ framedOn: FramedOn; ignoresSelection: boolean }>
>();

/**
 * Locates a command's input before its frame opens, while reads still see the
 * stored document, and returns what runs in the frame.
 *
 * @internal
 */
export type EditorFrameBody<T> = (place: EditorCommandPlace) => () => T;

/** @internal */
export const assertFrameSelectionPlaced = (editor: Editor) => {
  if (!getTransactionSnapshot(editor)?.selectionInDroppedRoot) return;

  throw unplacedIn(editor, 'the selection');
};

export const assertWritesPlaced = (
  editor: Editor,
  snapshot: TransactionDraft['snapshot']
) => {
  for (const root of changedRootsOf(snapshot.builder.change).keys()) {
    assertRootPlaced(editor, snapshot, root);
  }
};

/** @internal */
export const runSelectionOnlyInEditorUpdate = <T>(
  editor: Editor,
  declaration: string,
  run: () => T
) => {
  const before = getTransactionSnapshot(editor)?.builder.value;
  const applied = run();

  if (getTransactionSnapshot(editor)?.builder.value !== before) {
    throw new Error(`${declaration}, so it cannot change content.`);
  }

  return applied;
};

export const frameIndexOf = (
  editor: Editor,
  stored: EditorDocumentValue,
  projected: CommandProjection,
  rootName: string,
  storedIndex: () => SnapshotIndex
) => {
  const carried = projected.carried?.get(rootName);
  const dryRun = isEditorDryRun(editor);
  const store = getOwnerStore(editor);
  let indexes = store.lastFrameIndexes;

  if (!indexes && !dryRun) {
    indexes = new Map();
    store.lastFrameIndexes = indexes;
  }
  const last = indexes?.get(rootName);
  const root = valueRootIndex(projected.value, rootName);
  // A block the projection shows away from its stored place is deleted and
  // inserted by the change, so its stored key goes on its projected node,
  // which the mapping then keeps as that node's own identity.
  const bindMoved = (index: SnapshotIndex) => {
    for (const path of projected.map.moved(rootName)) {
      const key = index.keyAt(path);
      const placed = projected.map.nodePath(rootName, path);

      if (key && placed) {
        bindNodeKeyOnce(root.node(placed), editor, key, 'proposed');
      }
    }

    return index;
  };
  const index =
    last?.root === root
      ? last.index
      : carried && last?.root === carried.from
        ? advanceSnapshotIndex(
            editor,
            carried.from,
            projectedIndex(projected, rootName),
            carried.change,
            last.index,
            { binding: 'inherited', lane: 'proposed' }
          )
        : mapSnapshotIndexThroughChange(
            valueRootIndex(stored, rootName),
            projectedIndex(projected, rootName),
            getDefined(
              getInternalDocumentRootChange(projected.map.change(), rootName)
            ),
            bindMoved(storedIndex()),
            editor,
            new Set(),
            undefined,
            'inherited',
            'proposed'
          );

  if (!dryRun) {
    indexes?.set(rootName, { index, root });
  }

  return index;
};

/**
 * Maps the published document's runtime index into its command projection,
 * so the first key advances it as every later key does.
 */
export const prepareCommandFrame = (editor: Editor) => {
  const document = getEditorCommandDocument(editor);
  const stored = getEditorDocumentValue(editor) as EditorDocumentValue;
  const projected = document?.project(stored);

  for (const root of projected?.map.roots ?? []) {
    frameIndexOf(editor, stored, getDefined(projected), root, () =>
      withEditorUpdateRootScope(editor, root, () => getSnapshot(editor).index)
    );
  }
};

export const projectedIndex = (projected: CommandProjection, root: string) => {
  const index = projected.indexes.get(root);

  if (index) return index;
  if (projected.map.roots.includes(root)) {
    countCoreWork('projectedIndexes');
  }

  return valueRootIndex(projected.value, root);
};

export const enterFrameDraft = (
  editor: Editor,
  frame: TransactionDraft,
  stored: EditorDocumentValue,
  projected: CommandProjection,
  storedIndex: (root: string) => SnapshotIndex,
  storedSelection: Selection,
  storedSelectionRoot: string,
  selection: Selection,
  bookCaret: (selection: Selection, root: string) => Selection,
  outerOverlay: SpecNodeKeyOverlay | null
) => {
  const { snapshot } = frame;

  frame.isCommandFrame = true;
  const roots: Record<string, readonly Descendant[]> = {};

  copyRoot(roots, MAIN_ROOT_KEY, projected.value, 'children');
  copyRoots(roots, projected.value.roots ?? {});
  snapshot.roots = roots;
  snapshot.contentSliceRoots = new Set();
  snapshot.reservedRoots = new Set(visitRootNames(stored.roots));
  countCoreWork('snapshotRoots', visitRootNames(snapshot.roots).length);
  snapshot.rootIndexes = new Map();
  snapshot.baseRuntimeIndexes = new Map();
  snapshot.baseSnapshots = new Map();
  const frameOwner = getEditorRuntimeOwner(editor);

  for (const root of projected.map.roots) {
    let mapped: SnapshotIndex | undefined;
    const settle = () =>
      (mapped ??= withSpecNodeKeyOverlay(frameOwner, outerOverlay, () =>
        frameIndexOf(editor, stored, projected, root, () => storedIndex(root))
      ));

    snapshot.baseRuntimeIndexes.set(root, settle);
    deferNodeKeys(frameOwner, frame.id, root, settle);
  }
  for (const root of visitRootNames(roots)) {
    if (!snapshot.baseRuntimeIndexes.has(root)) {
      snapshot.baseRuntimeIndexes.set(root, () => storedIndex(root));
    }
  }
  // The accept-all projection of a valid review tree is valid, so the frame
  // adopts it as its validated baseline.
  getEditorSchema(editor).adoptDocumentBaseline(projected.value);
  countCoreWork('baselines');
  snapshot.builder = createEditorDocumentChangeBuilder(
    editor,
    projected.value,
    {
      view: true,
    }
  );
  countCoreWork('builders');
  const { book } = frame.caret;

  frame.caret = {
    ...frame.caret,
    book:
      book.nodes.size === 0
        ? book
        : mapBookThroughStep(book, {
            before: (root) => valueRootIndex(stored, root),
            deletedRoots: [],
            keys: (root) => ({
              after: retainTransactionSnapshotIndex(editor, snapshot, root),
              before: storedIndex(root),
            }),
            map: bookCaret,
            roots: getInternalDocumentChangeEntries(projected.map.change()),
          }),
    ...carryCurrentCaret(editor, frame.caret, {
      root: frame.caret.root,
      selection,
    }),
  };
  frame.baseCaret = frame.caret;
  snapshot.selection = selection;
  snapshot.frameSelection = (at) => bookCaret(at, storedSelectionRoot);
  const selectedRoot =
    storedSelection &&
    (SelectionApi.root(storedSelection) ?? storedSelectionRoot);

  snapshot.selectionInDroppedRoot =
    selection === null &&
    !!selectedRoot &&
    Object.hasOwn(stored.roots ?? {}, selectedRoot) &&
    !Object.hasOwn(projected.value.roots ?? {}, selectedRoot);
  frame.exitAnchorScope();
  frame.exitAnchorScope = enterAnchorScope(editor, projected.value);
  countCoreWork('anchorScopes');
};

/**
 * The change from what a frame wrote to the document the update commits, for
 * effects to map through. Composing it costs the whole document, so it is
 * composed only when an effect reads more than an untracked position in a
 * root the frame did not create.
 */
export const effectChange = (
  projected: CommandProjection,
  stored: EditorDocumentValue,
  wrote: DocumentChange,
  recorded: DocumentChange | null
): DocumentChange => {
  let whole: DocumentChange | null = null;
  const composed = () => {
    if (!whole) {
      const projection = projected.map.change();

      for (const [, rootChange] of getInternalDocumentChangeEntries(
        projection
      )) {
        countCoreWork(
          'composedProjectionSections',
          rootChange.sections.length / 2
        );
      }

      const out = projection.compose(wrote).invert(stored);

      whole = recorded ? out.compose(recorded) : out;
    }

    return whole;
  };
  const mapPosition: DocumentChange['mapPosition'] = (position, options) => {
    const root = options?.root ?? MAIN_ROOT_KEY;

    // Where the projection moves content, the composed change deletes and
    // inserts it, so a tracked position inside it maps through the map's
    // places instead.
    if (
      (options?.track !== undefined && !projected.map.reorders(root)) ||
      wrote.createRoots.has(root)
    ) {
      return composed().mapPosition(position, options);
    }
    countCoreWork('adapterMappings');

    const assoc = options?.association === 'forward' ? 1 : -1;
    const written = getInternalDocumentRootChange(wrote, root);
    const before = written
      ? mapRootChangePositionBackward(written, position, assoc, options?.track)
      : position;

    if (before === null) return null;

    const at = projected.map.toStored(root, before, assoc);

    if (at === null) return null;

    return recorded ? recorded.mapPosition(at, options) : at;
  };

  return new Proxy(Object.create(DocumentChange.prototype) as DocumentChange, {
    get: (_target, key) => {
      if (key === 'mapPosition') return mapPosition;

      const change = composed();
      const value = Reflect.get(change, key, change);

      return typeof value === 'function' ? value.bind(change) : value;
    },
  });
};

export const hiddenCaretStamp = (
  editor: Editor,
  stored: EditorDocumentValue,
  projected: CommandProjection,
  target: unknown,
  fallbackRoot: string
): CompositionStamp | null => {
  if (!hasEditorContent(editor)) return null;

  const point =
    !NodeApi.isDescendant(target) && PointApi.isPoint(target)
      ? target
      : !NodeApi.isDescendant(target) &&
          RangeApi.isRange(target) &&
          PointApi.equals(target.anchor, target.focus)
        ? target.anchor
        : null;

  if (!point) return null;

  const root = point.root ?? fallbackRoot;

  if (!projected.map.roots.includes(root)) return null;

  const leaf = nodeAt(
    valueRootNodes(stored, root) as NodeList<Descendant>,
    point.path
  );

  return leaf !== undefined && !isEditorContent(editor, leaf)
    ? { place: point }
    : null;
};

export const publishedStoredIndex = (
  editor: Editor,
  stored: EditorDocumentValue,
  projected: CommandProjection,
  parent: TransactionDraft['snapshot'] | null | undefined
) => {
  const published = new Map(
    parent
      ? []
      : projected.map.roots.map((rootName) => [
          rootName,
          withEditorUpdateRootScope(editor, rootName, () =>
            getSnapshot(editor)
          ),
        ])
  );

  return (rootName: string) =>
    parent
      ? retainTransactionSnapshotIndex(editor, parent, rootName)
      : (published.get(rootName)?.index ??
        snapshotIndexOf(
          getEditorRuntimeOwner(editor),
          valueRootNodes(stored, rootName)
        ));
};
