import type {
  AnyEditor as Editor,
  EditorDocumentValue,
  EditorMarks,
  RootKey,
  Selection,
} from '../interfaces/editor';
import { ElementApi } from '../interfaces/element';
import {
  type Descendant,
  type Node as PliteNode,
  NodeApi,
} from '../interfaces/node';
import { type Path, PathApi } from '../interfaces/path';
import type { Point } from '../interfaces/point';
import { type Range, RangeApi } from '../interfaces/range';
import { type EditorSelection, SelectionApi } from '../interfaces/selection';
import { TextApi } from '../interfaces/text';
import { stripLocationRoots } from '../internal/root-location';
import { setActiveSpecNodeKeyOverlay } from '../utils/node-keys';
import { getActiveScopeFrame, pushActiveScopeFrame } from './active-scope';
import { suspendAnchorScopes } from './anchor-state';
import { childAtPathIndex, type NodeList } from './change/document-index';
import { cloneValue } from './clone';
import { unplacedIn } from './command-document';
import { getEditorDocumentValue } from './document-revisions';
import { getEditorRuntimeOwner, getEditorSchema } from './editor-runtime';
import { getViewLensSession } from './lens-host';
import {
  bumpMutationVersion,
  flushDeferredSpecBookmarks,
  getActiveUpdateRoot,
  getCurrentChildrenRoot,
  getDocumentState,
  getEditorChildrenRoot,
  getOwnerStore,
  getTransactionSnapshot,
  getTransactionSpecContext,
  getUpdateStartSnapshot,
  markTransactionChanged,
  peekOwnerStore,
  rootSourceOf,
  setDocumentState,
  syncActiveSpecKeyOverlay,
  type TransactionDraft,
  type TransactionSnapshot,
  type TypedMarks,
  withEditorUpdateRoot,
} from './owner-store';
import { clearSnapshotCache, getChangeValue } from './projection-index';
import { MAIN_ROOT_KEY, toInternalRoot } from './public-root';
import { normalizeSelectionRoot } from './selection-helpers';
import {
  assertSelectionSupported,
  getSelectionRange,
  isValidEditorSelection,
} from './selection-protocol';
import {
  getSelectionStateCaret,
  setSelectionStateCaret,
} from './selection-state';
import {
  carryCaret,
  NO_CARET,
  type SetSite,
  settleCaret,
  type SettledCaret,
  type SettledSelection,
  settleShown,
} from './set-root';
import {
  getEditorDocumentRoots,
  getEditorRootChildren,
  getStoredChildrenSource,
} from './state-live-queries';
import { getSelectionMarks } from './state-selection-queries';
import { snapshotEditorJsonValue } from './value-codec';
import { placeInDraft } from './view-carets';

/**
 * Allow one internal state read to observe the active command-spec draft.
 *
 * @internal
 */
export const withTransactionSpecDraftRead = <T>(
  editor: Editor,
  fn: () => T
): T => {
  const store = getOwnerStore(editor);

  store.draft.specDraftReadDepth += 1;

  try {
    return fn();
  } finally {
    store.draft.specDraftReadDepth -= 1;
  }
};

export const suspendTransactionSpecDraft = (editor: Editor) => {
  const owner = getEditorRuntimeOwner(editor);
  const store = peekOwnerStore(owner);

  if (!store || store.draft.specContexts.length === 0) return () => {};

  const contexts = store.draft.specContexts;

  store.draft.specContexts = [];
  setActiveSpecNodeKeyOverlay(owner, null);
  const restoreAnchorScopes = suspendAnchorScopes(owner);

  return () => {
    if (store.draft.specContexts.length > 0) {
      throw new Error(
        'Transaction spec contexts leaked from an ambient editor read.'
      );
    }

    restoreAnchorScopes();
    store.draft.specContexts = contexts;
    syncActiveSpecKeyOverlay(owner);
  };
};

export const getUpdateStartValue = (
  editor: Editor
): EditorDocumentValue | undefined => {
  const snapshot = getUpdateStartSnapshot(editor);

  return (
    snapshot &&
    (getChangeValue(snapshot.roots, snapshot.records) as EditorDocumentValue)
  );
};

export const snapshotInitialDocumentState = (editor: Editor) => {
  const state = getDocumentState(editor);

  if (state) {
    setDocumentState(
      editor,
      snapshotEditorJsonValue(state, 'initialValue.meta')
    );
  }
};

/** @internal */
export const assertRootPlaced = (
  editor: Editor,
  { reservedRoots, roots }: TransactionSnapshot,
  root: string
) => {
  if (reservedRoots.has(root) && !Object.hasOwn(roots, root)) {
    throw unplacedIn(editor, `root "${root}"`);
  }
};

export const VIEW_ROOT_CHILDREN_OVERRIDE_DEPTH = new WeakMap<Editor, number>();

export const nodeAtPath = (
  children: NodeList<Descendant> | undefined,
  path: Path
): Descendant | undefined => {
  let node: Descendant | undefined;
  let nodes = children;

  for (const index of path) {
    node = nodes && childAtPathIndex(nodes, index);
    nodes = node && ElementApi.isElement(node) ? node.children : undefined;
  }

  return node;
};

export const withEditorRootChildren = <T>(
  editor: Editor,
  root: string,
  fn: () => T
): T => {
  const restoreRootChildren = enterEditorRootChildren(editor, root);

  if (!restoreRootChildren) {
    return fn();
  }

  try {
    return fn();
  } finally {
    restoreRootChildren();
  }
};

export const withEditorRootChildrenGenerator = <T>(
  editor: Editor,
  root: string | null | undefined,
  create: () => Iterable<T>
): Generator<T, void, undefined> =>
  (function* editorRootChildrenGenerator() {
    const createIterator = () => {
      const restoreRootChildren = enterEditorRootChildren(editor, root);

      try {
        return create()[Symbol.iterator]();
      } finally {
        restoreRootChildren?.();
      }
    };
    const iterator = createIterator();
    let done = false;

    try {
      while (true) {
        const restoreRootChildren = enterEditorRootChildren(editor, root);
        let result: IteratorResult<T>;

        try {
          result = iterator.next();
        } finally {
          restoreRootChildren?.();
        }

        if (result.done) {
          done = true;
          return;
        }

        yield result.value;
      }
    } finally {
      if (!done) {
        const restoreRootChildren = enterEditorRootChildren(editor, root);

        try {
          iterator.return?.();
        } finally {
          restoreRootChildren?.();
        }
      }
    }
  })();

const enterEditorRootChildren = (
  editor: Editor,
  root: string | null | undefined
): (() => void) | undefined => {
  const targetRoot = root ?? MAIN_ROOT_KEY;
  const context = getTransactionSpecContext(editor);

  if (context) {
    if (
      context.currentChildrenRoot === targetRoot &&
      (context.activeChildrenRoot === undefined ||
        context.activeChildrenRoot === targetRoot)
    ) {
      return undefined;
    }

    const previousRoot = context.currentChildrenRoot;
    const previousActiveRoot = context.activeChildrenRoot;

    context.currentChildrenRoot = targetRoot;
    context.activeChildrenRoot = targetRoot;

    return () => {
      context.currentChildrenRoot = previousRoot;
      context.activeChildrenRoot = previousActiveRoot;
    };
  }

  const owner = getEditorRuntimeOwner(editor);

  if (getActiveScopeFrame(owner).readProjection !== undefined) {
    return pushActiveScopeFrame(owner, { readProjectionRoot: targetRoot });
  }

  const previousRoot = getCurrentChildrenRoot(owner);
  const previousChildren = getStoredChildrenSource(owner);
  const previousRoots = getEditorDocumentRoots(owner);

  if (
    previousRoot === targetRoot &&
    Object.hasOwn(previousRoots, previousRoot) &&
    rootSourceOf(previousRoots, previousRoot) === previousChildren
  ) {
    if (editor === owner) return undefined;
    const depth = VIEW_ROOT_CHILDREN_OVERRIDE_DEPTH.get(editor) ?? 0;

    VIEW_ROOT_CHILDREN_OVERRIDE_DEPTH.set(editor, depth + 1);
    const restoreScope =
      getActiveScopeFrame(owner).activeChildrenRoot !== targetRoot
        ? pushActiveScopeFrame(owner, { activeChildrenRoot: targetRoot })
        : undefined;

    return () => {
      restoreScope?.();
      if (depth === 0) VIEW_ROOT_CHILDREN_OVERRIDE_DEPTH.delete(editor);
      else VIEW_ROOT_CHILDREN_OVERRIDE_DEPTH.set(editor, depth);
    };
  }

  const hadTargetRoot = Object.hasOwn(previousRoots, targetRoot);
  const store = getOwnerStore(owner);

  store.roots = previousRoots;
  store.children = rootSourceOf(previousRoots, targetRoot);
  store.currentChildrenRoot = targetRoot;
  const viewDepth =
    editor === owner
      ? -1
      : (VIEW_ROOT_CHILDREN_OVERRIDE_DEPTH.get(editor) ?? 0);

  if (viewDepth >= 0) {
    VIEW_ROOT_CHILDREN_OVERRIDE_DEPTH.set(editor, viewDepth + 1);
  }
  const restoreScope = pushActiveScopeFrame(owner, {
    activeChildrenRoot: targetRoot,
  });

  return () => {
    const currentRoots = store.roots ?? previousRoots;
    const nextRoots =
      hadTargetRoot || Object.hasOwn(currentRoots, targetRoot)
        ? getEditorDocumentRoots(owner)
        : previousRoots;
    store.children = rootSourceOf(nextRoots, previousRoot);
    store.roots = nextRoots;
    store.currentChildrenRoot = previousRoot;
    restoreScope();
    if (viewDepth === 0) VIEW_ROOT_CHILDREN_OVERRIDE_DEPTH.delete(editor);
    else if (viewDepth > 0) {
      VIEW_ROOT_CHILDREN_OVERRIDE_DEPTH.set(editor, viewDepth);
    }
  };
};

export const withEditorUpdateRootChildren = <T>(
  editor: Editor,
  root: string | null | undefined,
  fn: () => T
): T => {
  const restoreRootChildren = enterEditorRootChildren(editor, root);

  if (!restoreRootChildren) {
    return fn();
  }

  try {
    return fn();
  } finally {
    restoreRootChildren();
  }
};

export const withEditorUpdateRootScope = <T>(
  editor: Editor,
  root: string | null | undefined,
  fn: () => T
): T => {
  const targetRoot = root ?? MAIN_ROOT_KEY;

  return withEditorUpdateRoot(editor, targetRoot, () =>
    withEditorUpdateRootChildren(editor, targetRoot, fn)
  );
};

/**
 * Reads the owner's document, because a view's own document outside an update
 * holds only its root, where no set's owner is found.
 *
 * @internal
 */
export const getSetSite = (editor: Editor): SetSite => {
  const owner = getEditorRuntimeOwner(editor);

  return {
    rootChildren: (root) => getEditorRootChildren(owner, root),
    get schema() {
      return getEditorSchema(owner);
    },
    value: () => getEditorDocumentValue(owner),
  };
};

/** @internal */
export const carryCurrentCaret = (
  editor: Editor,
  previous: SettledCaret,
  write: Readonly<{ root: string; selection: Selection }>
): SettledCaret => carryCaret(getSetSite(editor), previous, write);

/**
 * Runs keyboard motion: each selection write inside `run` keeps the member
 * of a set root that the previous selection held, so an arrow, a word move,
 * Home or End never carries a caret into the next member.
 */
export const asSelectionMotion = <T>(editor: Editor, run: () => T): T => {
  const store = getOwnerStore(editor);

  if (store.draft.movingSelection) return run();
  store.draft.movingSelection = true;
  try {
    return run();
  } finally {
    store.draft.movingSelection = false;
  }
};

const normalizeDraftCaretSelection = (
  selection: SettledCaret['selection'],
  root: string
): SettledCaret['selection'] =>
  selection && !SelectionApi.isText(selection)
    ? normalizeSelectionRoot(selection, root)
    : selection;

export const storeCaret = (editor: Editor, caret: SettledCaret) => {
  const context = getTransactionSpecContext(editor);
  const { root, session, inSetRoot } = caret;
  const selection = normalizeDraftCaretSelection(caret.selection, root);

  if (context) {
    context.caret = { ...context.caret, root, selection, session, inSetRoot };
  } else {
    setSelectionStateCaret(editor, { root, selection, session, inSetRoot });
  }
};

const setEditorSelection = (
  editor: Editor,
  selection: Selection,
  root: string
) => {
  const owner = getEditorRuntimeOwner(editor);
  const context = getTransactionSpecContext(editor);
  const typed = readTypedRecord(owner);

  if (
    typed &&
    !(
      SelectionApi.isText(selection) &&
      RangeApi.isCollapsed(selection) &&
      root === typed.root &&
      samePlace(selection.anchor, typed)
    )
  ) {
    writeTypedRecord(owner, null);
  }

  storeCaret(
    editor,
    settleCaret(
      getSetSite(editor),
      context ? context.caret : getSelectionStateCaret(owner),
      { root, selection: cloneValue(selection) },
      peekOwnerStore(owner)?.draft.movingSelection ? 'move' : 'place'
    )
  );
};

export const getCurrentMarks = (editor: Editor): EditorMarks | null => {
  const selection = getCurrentSelection(editor);

  return SelectionApi.isText(selection) && RangeApi.isCollapsed(selection)
    ? (cloneValue(selection.marks) ?? null)
    : null;
};

export const setCurrentMarks = (editor: Editor, marks: EditorMarks | null) => {
  const owner = getEditorRuntimeOwner(editor);
  const selection = getCurrentSelection(owner);

  if (!SelectionApi.isText(selection) || !RangeApi.isCollapsed(selection)) {
    if (marks === null) return;

    throw new Error(
      'Pending insertion marks require a collapsed text selection.'
    );
  }

  const { marks: _marks, ...selectionWithoutMarks } = selection;
  const nextSelection = marks
    ? { ...selectionWithoutMarks, marks: cloneValue(marks) }
    : selectionWithoutMarks;

  if (SelectionApi.equals(selection, nextSelection)) return;

  const context = getTransactionSpecContext(owner);

  // Marks belong to the caret where it is, so changing them places nothing.
  if (context) context.selectionWritten = true;
  setCurrentSelection(owner, nextSelection, getCurrentSelectionRoot(owner));
  syncImplicitTargetToCurrentSelection(owner);
};

const readTypedRecord = (owner: Editor) => {
  const store = peekOwnerStore(owner);
  const draft = store?.draft.specContexts.findLast(
    (context) => context.typedMarks !== undefined
  );

  return draft ? draft.typedMarks : store?.typedMarks;
};

const writeTypedRecord = (owner: Editor, typed: TypedMarks | null) => {
  const context = getTransactionSpecContext(owner);

  if (context) context.typedMarks = typed;
  else if (typed) getOwnerStore(owner).typedMarks = typed;
  else {
    const store = peekOwnerStore(owner);

    if (store) store.typedMarks = undefined;
  }
};

export const samePlace = (
  point: Pick<Point, 'offset' | 'path'>,
  another: Pick<Point, 'offset' | 'path'>
) =>
  point.offset === another.offset && PathApi.equals(point.path, another.path);

const readCaretText = (editor: Editor, root: string, path: Path) => {
  const owner = getEditorRuntimeOwner(editor);

  return withEditorRootChildren(owner, root, () =>
    NodeApi.has(owner, path) ? NodeApi.get(owner, path) : null
  );
};

const sameText = (text: PliteNode | null, another: PliteNode | null) =>
  TextApi.isText(text) &&
  TextApi.isText(another) &&
  TextApi.equals(text, another);

export const setTypedMarks = (editor: Editor, marks: EditorMarks | null) => {
  const owner = getEditorRuntimeOwner(editor);
  const selection = getCurrentSelection(editor);

  if (
    !marks ||
    !SelectionApi.isText(selection) ||
    !RangeApi.isCollapsed(selection)
  ) {
    writeTypedRecord(owner, null);
    return;
  }

  const root = SelectionApi.root(selection) ?? getCurrentSelectionRoot(editor);
  const { offset, path } = selection.anchor;

  writeTypedRecord(owner, {
    marks: cloneValue(marks),
    offset,
    path,
    root,
    text: readCaretText(editor, root, path),
  });
};

export const getTypedMarks = (editor: Editor): EditorMarks | null => {
  const typed = readTypedRecord(getEditorRuntimeOwner(editor));

  if (!typed) return null;

  const selection = getCurrentSelection(editor);

  return SelectionApi.isText(selection) &&
    RangeApi.isCollapsed(selection) &&
    (SelectionApi.root(selection) ?? getCurrentSelectionRoot(editor)) ===
      typed.root &&
    samePlace(selection.anchor, typed) &&
    sameText(readCaretText(editor, typed.root, typed.path), typed.text)
    ? cloneValue(typed.marks)
    : null;
};

export const getRestorableMarks = (editor: Editor): EditorMarks | null => {
  const owner = getEditorRuntimeOwner(editor);

  return (
    getCurrentMarks(owner) ??
    (getTypedMarks(owner) ? null : getSelectionMarks(owner))
  );
};

export const publishTypedMarks = (
  editor: Editor,
  context: TransactionDraft
) => {
  const owner = getEditorRuntimeOwner(editor);
  const typed = context.typedMarks;

  if (typed !== undefined) writeTypedRecord(owner, typed);
  const store = peekOwnerStore(owner);

  if (
    store?.typedMarks !== undefined &&
    !getTransactionSpecContext(owner) &&
    !getTypedMarks(owner)
  ) {
    store.typedMarks = undefined;
  }
};

export const readCurrentSelection = (editor: Editor): SettledSelection => {
  const owner = getEditorRuntimeOwner(editor);
  const context = getTransactionSpecContext(owner);
  const scope = getActiveScopeFrame(owner);

  const readRoot = scope.viewReadRoot;
  if (readRoot !== undefined && readRoot !== getCurrentSelectionRoot(owner)) {
    return null;
  }
  const frame = scope.readSelection;

  // A lens frame maps the draft caret into the lens's own paths, which its
  // node reads use, so it wins over the canonical draft caret.
  if (context && !(scope.lensProjection && frame)) {
    return context.caret.selection;
  }

  return frame
    ? settleShown(getSetSite(owner), frame.root, frame.selection())
    : getSelectionStateCaret(owner).selection;
};

export const withActiveSchemaReadScope = <T>(
  editor: Editor,
  fn: () => T
): T => {
  const owner = getEditorRuntimeOwner(editor);
  const activeReadView = getTransactionSpecContext(owner)
    ? undefined
    : getActiveScopeFrame(owner).activeReadViewWrapper;

  return activeReadView ? activeReadView(fn) : fn();
};

export const getActiveSchemaDefaultRoot = (editor: Editor): RootKey => {
  const owner = getEditorRuntimeOwner(editor);

  return (
    getEditorChildrenRoot(owner) ?? getActiveUpdateRoot(owner) ?? MAIN_ROOT_KEY
  );
};

export const getCurrentSelection = (editor: Editor): SettledSelection =>
  cloneValue(readCurrentSelection(editor));

export const getCurrentSelectionRoot = (editor: Editor): string => {
  const owner = getEditorRuntimeOwner(editor);
  const scope = getActiveScopeFrame(owner);
  const lensRoot = scope.lensProjection ? scope.readSelection?.root : undefined;

  return (
    lensRoot ??
    getTransactionSpecContext(owner)?.caret.root ??
    scope.readSelection?.root ??
    getSelectionStateCaret(owner).root
  );
};

export const getCurrentCaret = (editor: Editor): SettledCaret => {
  const owner = getEditorRuntimeOwner(editor);
  const context = getTransactionSpecContext(owner);

  if (context) return context.caret;

  return carryCaret(getSetSite(owner), getSelectionStateCaret(owner), {
    root: getCurrentSelectionRoot(editor),
    selection: getCurrentSelection(editor),
  });
};

export const getSelectionRoot = (
  editor: Editor,
  selection: NonNullable<Selection> | Range
): string => SelectionApi.root(selection) ?? getCurrentSelectionRoot(editor);

export const getBaseCallRoot = (editor: Editor): string =>
  readCurrentSelection(editor) ||
  getTransactionSnapshot(editor)?.selectionInDroppedRoot
    ? getCurrentSelectionRoot(editor)
    : MAIN_ROOT_KEY;

export const getPublicSelection = (editor: Editor): Range | null => {
  const owner = getEditorRuntimeOwner(editor);
  const selection = readCurrentSelection(owner);

  if (selection === undefined || selection === null) return null;
  if (!SelectionApi.isText(selection)) {
    return getSelectionRange(
      owner,
      selection,
      getEditorDocumentValue(owner),
      getCurrentSelectionRoot(owner)
    );
  }

  return getSelectionRange(owner, selection);
};

export const setCurrentSelection = (
  editor: Editor,
  selection: Selection,
  root?: string
) => {
  const owner = getEditorRuntimeOwner(editor);
  const explicitRoot = selection ? SelectionApi.root(selection) : undefined;
  const targetRoot =
    explicitRoot ??
    root ??
    getActiveUpdateRoot(owner) ??
    getCurrentSelectionRoot(owner);
  const snapshot = getTransactionSnapshot(owner);

  if (snapshot && selection) {
    assertRootPlaced(owner, snapshot, targetRoot);
  }
  assertSelectionSupported(
    owner,
    selection,
    getEditorDocumentValue(owner),
    targetRoot
  );
  setEditorSelection(owner, selection, targetRoot);
  bumpMutationVersion(owner);
  clearSnapshotCache(owner);
  markTransactionChanged(owner);
};

/**
 * Stores a caret a change carried or landed, as `setCurrentSelection` stores
 * a written one, without settling it again or starting an edit session.
 */
export const setCurrentCaret = (editor: Editor, caret: SettledCaret) => {
  const owner = getEditorRuntimeOwner(editor);
  const snapshot = getTransactionSnapshot(owner);

  if (snapshot && caret.selection) {
    assertRootPlaced(
      owner,
      snapshot,
      SelectionApi.root(caret.selection) ?? caret.root
    );
  }
  assertSelectionSupported(
    owner,
    caret.selection,
    getEditorDocumentValue(owner),
    caret.root
  );
  storeCaret(owner, caret);
  bumpMutationVersion(owner);
  clearSnapshotCache(owner);
  markTransactionChanged(owner);
};

/**
 * Replace bootstrap selection without creating mutation authority.
 *
 * @internal
 */
export const initializeEditorSchemaSelection = (
  editor: Editor,
  selection: Selection,
  root?: string
) => {
  const owner = getEditorRuntimeOwner(editor);
  const targetRoot =
    (selection ? SelectionApi.root(selection) : undefined) ??
    root ??
    getCurrentSelectionRoot(editor);

  assertSelectionSupported(
    owner,
    selection,
    getEditorDocumentValue(owner),
    targetRoot
  );
  storeCaret(
    owner,
    settleCaret(
      getSetSite(owner),
      { ...NO_CARET, session: getSelectionStateCaret(owner).session },
      { root: targetRoot, selection: cloneValue(selection) },
      'place'
    )
  );
  clearSnapshotCache(owner);
};

/**
 * Invalidate detached specs after one successful bootstrap.
 *
 * @internal
 */
export const invalidateEditorTransactionSpecs = (editor: Editor) => {
  getOwnerStore(editor).mutationVersion += 1;
};

export const syncImplicitTargetToCurrentSelection = (editor: Editor) => {
  const owner = getEditorRuntimeOwner(editor);
  const snapshot = getTransactionSnapshot(owner);

  if (!snapshot) {
    return;
  }

  snapshot.implicitTarget = cloneValue(getCurrentSelection(owner));
  snapshot.implicitTargetResolved = true;
};

export const mapSelectionRoot = (
  selection: Exclude<Selection, null>,
  root: string | undefined
): Exclude<Selection, null> => {
  const mapPoint = (point: Point) =>
    root !== undefined ? { ...point, root } : stripLocationRoots(point);

  switch (selection.kind) {
    case 'node': {
      return SelectionApi.nodes(selection.paths, {
        anchorPath: selection.anchorPath,
        focusPath: selection.focusPath,
        mode: selection.mode,
        ...(root !== undefined ? { root } : {}),
      });
    }

    case 'grid': {
      return SelectionApi.grid({
        anchorCellPath: selection.anchorCellPath,
        focusCellPath: selection.focusCellPath,
        ...(root !== undefined ? { root } : {}),
      });
    }

    case 'multi-range': {
      return Object.freeze({
        ...selection,
        ranges: Object.freeze(
          selection.ranges.map((range) =>
            Object.freeze({
              anchor: mapPoint(range.anchor),
              focus: mapPoint(range.focus),
            })
          )
        ) as typeof selection.ranges,
      });
    }

    case 'record': {
      return selection;
    }

    case 'text': {
      return {
        ...selection,
        anchor: mapPoint(selection.anchor),
        focus: mapPoint(selection.focus),
      };
    }

    default: {
      const _exhaustive: never = selection;

      return _exhaustive;
    }
  }
};

export const withSelectionRoot = (
  selection: Exclude<Selection, null>,
  root: string
): Exclude<Selection, null> =>
  root === MAIN_ROOT_KEY || SelectionApi.root(selection) !== undefined
    ? selection
    : mapSelectionRoot(selection, root);

export const sameTargetPlacement = (
  left: Selection,
  leftRoot: string,
  right: Selection,
  rightRoot: string
): boolean => {
  if (left === null || right === null) return left === right;
  if (leftRoot !== rightRoot) return false;
  if (!SelectionApi.isText(left) || !SelectionApi.isText(right)) {
    return SelectionApi.equals(left, right);
  }

  return (
    left.anchor.offset === right.anchor.offset &&
    left.focus.offset === right.focus.offset &&
    PathApi.equals(left.anchor.path, right.anchor.path) &&
    PathApi.equals(left.focus.path, right.focus.path)
  );
};

export const applySpeculativeCaretSelection = (
  owner: Editor,
  context: TransactionDraft,
  snapshot: TransactionSnapshot,
  normalizedTarget: EditorSelection,
  targetRoot: string,
  documentValue: EditorDocumentValue,
  requiresDocumentChange?: boolean
) => {
  flushDeferredSpecBookmarks(context);
  const beforeCaret = context.caret;
  const beforeChanged = context.changed;
  const baseMutationVersion = context.mutationVersion;
  const hadTypedRecord = context.typedMarks !== undefined;
  const typedRecord = context.typedMarks ?? null;

  setEditorSelection(owner, normalizedTarget, targetRoot);

  const placed = placeInDraft(
    owner,
    beforeCaret,
    context.caret,
    () => documentValue
  );

  if (placed) context.caret = placed;

  clearSnapshotCache(owner);
  markTransactionChanged(owner);

  if (!context.speculativeCaret) {
    context.speculativeCaret = {
      baseMutationVersion,
      caret: beforeCaret,
      changed: beforeChanged,
      hadTypedRecord,
      mintedGeneration: placed?.generation,
      ...(requiresDocumentChange ? { requiresDocumentChange: true } : {}),
      typedRecord,
      writtenCaret: context.caret,
    };
  }

  snapshot.implicitTarget = cloneValue(getCurrentSelection(owner));
  snapshot.implicitTargetResolved = true;
};

/** @internal */
export const hasActiveTransactionDocumentChange = (editor: Editor): boolean =>
  !(
    getTransactionSnapshot(getEditorRuntimeOwner(editor))?.activeChange.change
      .empty ?? true
  );

/** @internal */
export const setSpeculativeTransactionSelection = (
  editor: Editor,
  selection: Range | EditorSelection,
  options?: Readonly<{ requiresDocumentChange?: boolean }>
): boolean => {
  const owner = getEditorRuntimeOwner(editor);
  const context = getTransactionSpecContext(owner);
  const snapshot = context?.snapshot;

  if (!context || !snapshot) return false;

  let selectionValue: EditorSelection;
  let explicitRoot: ReturnType<typeof SelectionApi.root>;

  try {
    selectionValue = SelectionApi.isSelection(selection)
      ? selection
      : SelectionApi.text(selection);
    explicitRoot = SelectionApi.root(selectionValue);
  } catch {
    return false;
  }

  const targetRoot =
    explicitRoot === undefined
      ? getCurrentChildrenRoot(editor)
      : toInternalRoot(explicitRoot);
  const lensSession = getViewLensSession(editor);
  const effectiveSelection = lensSession
    ? lensSession.liftSelectionTarget(
        selectionValue,
        targetRoot,
        lensSession.projectCurrent('stored')
      )
    : selectionValue;

  if (!effectiveSelection) return false;

  const normalizedTarget = withSelectionRoot(
    cloneValue(effectiveSelection),
    targetRoot
  );
  const documentValue = getEditorDocumentValue(owner);

  if (
    (snapshot.reservedRoots.has(targetRoot) &&
      !Object.hasOwn(snapshot.roots, targetRoot)) ||
    !isValidEditorSelection(owner, normalizedTarget, documentValue, targetRoot)
  ) {
    return false;
  }

  if (
    sameTargetPlacement(
      context.caret.selection,
      context.caret.root,
      normalizedTarget,
      targetRoot
    )
  ) {
    snapshot.implicitTarget = cloneValue(normalizedTarget);
    snapshot.implicitTargetResolved = true;

    return true;
  }

  applySpeculativeCaretSelection(
    owner,
    context,
    snapshot,
    normalizedTarget,
    targetRoot,
    documentValue,
    options?.requiresDocumentChange
  );

  return true;
};
