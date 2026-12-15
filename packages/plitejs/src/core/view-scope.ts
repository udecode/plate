import type {
  AnyEditor as Editor,
  EditorSnapshot,
  RootKey,
  Selection,
  Value,
} from '../interfaces/editor';
import type { EditorLens } from '../interfaces/lens';
import type { Descendant } from '../interfaces/node';
import { type Range, RangeApi } from '../interfaces/range';
import type { EditorSchemaIdentity } from '../interfaces/schema';
import { SelectionApi } from '../interfaces/selection';
import { getDefined } from '../internal/get-defined';
import { withImplicitRangeRoot } from '../internal/root-location';
import {
  getActiveScopeFrame,
  withActiveScopeFrame,
  withEditorViewSelectionRead,
} from './active-scope';
import {
  getAuthoredViewCommit,
  readShownPreview,
  withAuthoredViewRead,
} from './authored-runtime';
import { copyFields } from './change/lazy-root';
import type { AdmittedDocument } from './document-admission';
import { getEditorDocumentValue } from './document-revisions';
import {
  assertNoDocumentViewRead,
  withDocumentViewRead,
} from './document-view-read';
import {
  getCurrentSelection,
  getCurrentSelectionRoot,
  withEditorRootChildren,
  withEditorUpdateRootChildren,
} from './draft-selection';
import {
  type EditorRuntimeCarrier,
  getEditorRuntime,
  getEditorRuntimeOwner,
  getEditorRuntimeViewScope,
  getEditorRuntimeViewScopeByRuntime,
  hasEditorRuntime,
  type InternalEditorRuntime,
  setEditorRuntimeViewScope,
  type ViewFocus,
  type ViewFollow,
  type ViewMadeFrom,
  type ViewPolicyTarget,
} from './editor-runtime';
import { projectLensSnapshotForView } from './lens-host';
import type { LensProjectionSnapshot, LensSession } from './lens-runtime';
import {
  getBranchAuthor,
  getEditorDocumentRecords,
  getEditorSessionRecords,
  getReadProjection,
  isInTransaction,
  withEditorUpdateRoot,
} from './owner-store';
import {
  getReadProjectionLane,
  withEditorDocumentProjection,
} from './projection-index';
import { MAIN_ROOT_KEY } from './public-root';
import {
  EMPTY_RECORD_STORE,
  getValueRecords,
  type RecordStore,
} from './record-store';
import { EditorReadOnlyError } from './refusal';
import {
  getProposeOnlyCapability,
  getViewPresentation,
  isPresentationViewing,
  type ProposeOnlyCapability,
  type ViewPresentation,
} from './view-presentation';
import {
  flushEditorViewState,
  isModelEditorReadOnly,
  notifyEditorViewState,
} from './view-state';

export const VIEW_SCHEMA_READ_METHODS = new Set<string>([
  'canPlace',
  'canWrap',
  'copy',
  'createDefaultChild',
]);

const stepIteratorInFrame = <T>(
  iterator: Iterator<T>,
  runStep: <TResult>(fn: () => TResult) => TResult
): Generator<T, void, undefined> =>
  (function* iterateInFrame() {
    let done = false;

    try {
      while (true) {
        const result = runStep(() => iterator.next());

        if (result.done) {
          done = true;

          return;
        }
        yield result.value;
      }
    } finally {
      if (!done) runStep(() => iterator.return?.());
    }
  })();

export type OwnFocus = {
  composing: boolean;
  focused: boolean;
  policySource: ViewMadeFrom | undefined;
};

export type ViewLockScope = {
  readonly children: Set<ViewLockScope>;
  link: ViewLockScope | undefined;
  locked: boolean;
  view: Editor | undefined;
};

export type ViewScope = {
  authorId: string | undefined;
  document: AdmittedDocument | undefined;
  documentSchema: EditorSchemaIdentity | undefined;
  editor: Editor | null;
  lens: EditorLens | undefined;
  lensSession: LensSession | undefined;
  lockScope: ViewLockScope | undefined;
  mountedIn: InternalEditorRuntime | undefined;
  owner: Editor;
  presentation: ViewPresentation;
  readOnly: boolean;
  root: RootKey;
  surfaces: { readOnly: number; writable: number };
} & (OwnFocus | { policySource: ViewFollow });

export const getViewScope = (editor: unknown): ViewScope | undefined =>
  getEditorRuntimeViewScope(editor) as ViewScope | undefined;

export const getViewScopeByRuntime = (
  runtime: object | undefined
): ViewScope | undefined =>
  runtime
    ? (getEditorRuntimeViewScopeByRuntime(runtime) as ViewScope | undefined)
    : undefined;

export const registerViewScope = (
  runtime: InternalEditorRuntime,
  scope: ViewScope
): void => {
  setEditorRuntimeViewScope(runtime, scope);
};

export const viewRuntimeOf = (editor: Editor | undefined) => {
  const runtime = editor && getEditorRuntime(editor);

  return runtime && getViewScopeByRuntime(runtime) ? runtime : undefined;
};

const shownOnlyReadOnly = ({ readOnly, writable }: ViewScope['surfaces']) =>
  readOnly > 0 && writable === 0;

export const isShown = ({ surfaces }: ViewScope) =>
  surfaces.readOnly > 0 || surfaces.writable > 0;

export const ownsFocus = (
  scope: ViewScope
): scope is Extract<ViewScope, OwnFocus> => 'focused' in scope;

const isLinkLocked = ({ lockScope }: ViewScope) => {
  for (let current = lockScope?.link; current; current = current.link) {
    if (current.locked) return true;
  }

  return false;
};

const isOwnLock = (scope: ViewScope) =>
  scope.readOnly || shownOnlyReadOnly(scope.surfaces) || isLinkLocked(scope);

const mountingScope = (scope: ViewScope) =>
  scope.mountedIn ? getViewScopeByRuntime(scope.mountedIn) : undefined;

const isLocked = (scope: ViewScope): boolean => {
  const mounting = mountingScope(scope);

  return isOwnLock(scope) || (mounting ? isLocked(mounting) : false);
};

const followedScope = (scope: ViewScope) => {
  const source = scope.policySource?.current();

  return source ? getViewScopeByRuntime(source) : undefined;
};

const isViewOwnReadOnly = (scope: ViewScope): boolean => {
  if (isPresentationViewing(scope.presentation) || isLocked(scope)) {
    return true;
  }

  const followed = followedScope(scope);

  return followed ? isViewOwnReadOnly(followed) : false;
};

const isViewOwnBlocksReadOnly = (scope: ViewScope): boolean => {
  if (scope.lensSession?.isBlocksReadOnly()) return true;

  const followed = followedScope(scope);

  return followed ? isViewOwnBlocksReadOnly(followed) : false;
};

export const isViewReadOnly = (scope: ViewScope): boolean =>
  isModelEditorReadOnly(scope.owner) || isViewOwnReadOnly(scope);

export const isViewBlocksReadOnly = (scope: ViewScope): boolean =>
  isViewReadOnly(scope) || isViewOwnBlocksReadOnly(scope);

// A nested view's own lock is not Viewing: only the outermost view's lock
// puts its editor root in Viewing.
export const isViewViewing = (scope: ViewScope): boolean => {
  if (isPresentationViewing(scope.presentation)) return true;

  const followed = followedScope(scope);

  if (followed) return isViewViewing(followed);

  let outermost = scope;

  for (let next = mountingScope(scope); next; next = mountingScope(next)) {
    outermost = next;
  }

  return isOwnLock(outermost);
};

export const viewFocus = (scope: ViewScope): ViewFocus | undefined =>
  ownsFocus(scope) ? scope : scope.policySource.focus();

export const assertViewWritable = (scope: ViewScope) => {
  if (isViewReadOnly(scope)) {
    throw new EditorReadOnlyError('Cannot update a read-only editor view.');
  }
};

const followedArea = (target: ViewPolicyTarget, root: RootKey) => {
  const runtime = viewRuntimeOf(target.current());
  const scope = runtime && getViewScopeByRuntime(runtime);

  return scope && ownsFocus(scope) && scope.root === root ? scope : undefined;
};

export const followOf = (
  target: ViewPolicyTarget,
  root: RootKey
): ViewFollow => ({
  current: () => viewRuntimeOf(target.current()),
  focus: () => followedArea(target, root),
  follows: target,
});

export const getViewAuthor = (editor: object): string | undefined =>
  hasEditorRuntime(editor)
    ? (getViewScope(editor)?.authorId ??
      getBranchAuthor(editor) ??
      getBranchAuthor(getEditorRuntimeOwner(editor as EditorRuntimeCarrier)))
    : getBranchAuthor(editor);

export const getViewFollowTarget = (editor: Editor) =>
  getViewScope(editor)?.policySource?.follows;

export const getOwnViewReadOnly = (editor: Editor) =>
  getViewScope(editor)?.readOnly;

export const isEditorViewOwnReadOnly = (editor: Editor): boolean => {
  const scope = getViewScope(editor);

  return scope ? isViewOwnReadOnly(scope) : false;
};

export const getViewDocument = (editor: Editor) =>
  getViewScope(editor)?.document;

const getProposeOnlyViewCapability = (
  editor: object
): ProposeOnlyCapability | undefined =>
  hasEditorRuntime(editor)
    ? getProposeOnlyCapability(getViewPresentation(editor))
    : undefined;

export const isProposeOnlyView = (editor: object): boolean =>
  getProposeOnlyViewCapability(editor) !== undefined;

const projectLiveLensSnapshot = (
  editor: Editor,
  scope: ViewScope,
  lensSession: LensSession
) =>
  withAuthoredViewRead(editor, scope.editor ?? editor, () => {
    const baseProjection = getReadProjection(editor);
    const baseLane = baseProjection
      ? getReadProjectionLane(editor)
      : ('stored' as const);
    const baseDoc =
      baseProjection ??
      withActiveScopeFrame(
        editor,
        { lensProjection: undefined, readProjection: undefined },
        () => getEditorDocumentValue(editor)
      );
    const baseSession = getEditorSessionRecords(editor);

    return {
      baseLane,
      snap: lensSession.project(baseDoc, baseSession, baseLane),
    };
  });

export const projectViewLensSnapshot = (
  scope: Pick<ViewScope, 'document' | 'editor' | 'lensSession'>
) => {
  const session = getDefined(scope.lensSession);

  if (scope.document) {
    return session.project(scope.document, EMPTY_RECORD_STORE, 'document');
  }

  return scope.editor
    ? projectLensSnapshotForView(scope.editor, session)
    : session.projectCurrent('stored');
};

export const readLensSnapForScope = (
  owner: Editor,
  scope: ViewScope
): LensProjectionSnapshot => {
  const { lensSession } = scope;

  if (!lensSession) {
    throw new Error('Expected active lens session.');
  }

  if (scope.document) {
    return lensSession.project(scope.document, EMPTY_RECORD_STORE, 'document');
  }

  const activeLens = getActiveScopeFrame(owner).lensProjection;
  const draftTx = isInTransaction(owner);
  const expectedSession = draftTx ? lensSession.draftSessionKey : lensSession;
  const expectedBaseLane = draftTx
    ? 'stored'
    : (readShownPreview(scope.editor ?? owner) ?? 'stored');

  if (
    activeLens &&
    activeLens.session === expectedSession &&
    activeLens.snapshot &&
    (activeLens.snapshot as LensProjectionSnapshot).baseLane ===
      expectedBaseLane
  ) {
    return activeLens.snapshot as LensProjectionSnapshot;
  }

  return draftTx
    ? lensSession.projectCurrent('stored')
    : projectLiveLensSnapshot(owner, scope, lensSession).snap;
};

export const withRootRead = <T>(
  editor: Editor,
  scope: ViewScope,
  fn: () => T
): T => {
  if (!scope.document) assertNoDocumentViewRead(editor);

  const read = () =>
    withEditorRootChildren(editor, scope.root, () =>
      withEditorViewSelectionRead(editor, scope.root, fn)
    );

  const { lensSession } = scope;

  if (lensSession) {
    if (scope.document) {
      const snap = lensSession.project(
        scope.document,
        EMPTY_RECORD_STORE,
        'document'
      );

      return withEditorDocumentProjection(
        editor,
        snap.document,
        () =>
          withActiveScopeFrame(
            editor,
            { lensProjection: lensSession.toActiveProjection(snap) },
            read
          ),
        {
          root: scope.root,
          selection: () => null,
        },
        'document'
      );
    }

    const draftTx = isInTransaction(editor);
    const expectedSession = draftTx ? lensSession.draftSessionKey : lensSession;
    const expectedBaseLane = draftTx
      ? 'stored'
      : (readShownPreview(scope.editor ?? editor) ?? 'stored');
    const activeFrame = getActiveScopeFrame(editor);
    const activeLens = activeFrame.lensProjection;

    if (
      activeLens &&
      activeLens.session === expectedSession &&
      activeLens.snapshot &&
      (activeLens.snapshot as LensProjectionSnapshot).baseLane ===
        expectedBaseLane &&
      activeFrame.readProjection?.value === activeLens.document &&
      activeFrame.viewReadRoot === scope.root
    ) {
      return read();
    }

    if (draftTx) {
      const snap = lensSession.projectCurrent('stored');
      const readCanon = <R>(reader: () => R) =>
        withActiveScopeFrame(
          editor,
          { lensProjection: undefined, readSelection: undefined },
          reader
        );
      const canonicalRoot = readCanon(() => getCurrentSelectionRoot(editor));

      return withEditorDocumentProjection(
        editor,
        snap.document,
        () =>
          withActiveScopeFrame(
            editor,
            {
              lensProjection: lensSession.toDraftProjection(snap),
            },
            read
          ),
        {
          root: canonicalRoot,
          selection: () =>
            canonicalRoot === scope.root
              ? lensSession.mapSelectionToView(
                  readCanon(() => getCurrentSelection(editor)),
                  canonicalRoot,
                  snap
                )
              : null,
        },
        'stored'
      );
    }

    return withActiveScopeFrame(
      editor,
      {
        lensProjection: undefined,
        readProjection: undefined,
        readSelection: undefined,
      },
      () =>
        withAuthoredViewRead(editor, scope.editor ?? editor, () => {
          const { baseLane, snap } = projectLiveLensSnapshot(
            editor,
            scope,
            lensSession
          );

          const outerReadSelection = getActiveScopeFrame(editor).readSelection;
          const canonicalSelectionRoot = withActiveScopeFrame(
            editor,
            {
              lensProjection: undefined,
              readSelection: outerReadSelection,
            },
            () => getCurrentSelectionRoot(editor)
          );

          const activeView = scope.editor ?? editor;

          return withEditorDocumentProjection(
            editor,
            snap.document,
            () =>
              withActiveScopeFrame(
                editor,
                {
                  lensProjection: lensSession.toActiveProjection(snap, {
                    resolveStream: (commit) => {
                      const effectiveCommit = getAuthoredViewCommit(
                        activeView,
                        commit
                      );
                      const liveLane = readShownPreview(activeView) ?? 'stored';

                      return {
                        baseLane: liveLane,
                        commit: effectiveCommit,
                        streamKey:
                          effectiveCommit === commit && liveLane === 'stored'
                            ? undefined
                            : scope.presentation,
                      };
                    },
                  }),
                },
                read
              ),
            {
              root: canonicalSelectionRoot,
              selection: () =>
                canonicalSelectionRoot === scope.root
                  ? lensSession.mapSelectionToView(
                      withActiveScopeFrame(
                        editor,
                        {
                          lensProjection: undefined,
                          readSelection: outerReadSelection,
                        },
                        () => getCurrentSelection(editor)
                      ),
                      canonicalSelectionRoot,
                      snap
                    )
                  : null,
            },
            baseLane
          );
        })
    );
  }

  if (scope.document) {
    return withEditorDocumentProjection(
      editor,
      scope.document,
      () => withActiveScopeFrame(editor, { lensProjection: undefined }, read),
      {
        root: scope.root,
        selection: () => null,
      },
      'document'
    );
  }

  return withActiveScopeFrame(
    editor,
    {
      lensProjection: undefined,
      readProjection: undefined,
      readSelection: undefined,
    },
    () => withAuthoredViewRead(editor, scope.editor ?? editor, read)
  );
};

const runViewReadStep = <T>(editor: Editor, scope: ViewScope, fn: () => T): T =>
  withDocumentViewRead(scope.editor ?? editor, () =>
    getEditorRuntime(editor).read(() => withRootRead(editor, scope, fn))
  );

export const withRootGenerator = <T>(
  editor: Editor,
  scope: ViewScope,
  create: () => Iterable<T>,
  readScope: boolean
): Generator<T, void, undefined> => {
  const runStep = <TResult>(fn: () => TResult): TResult =>
    readScope || !isInTransaction(editor)
      ? runViewReadStep(editor, scope, fn)
      : withDocumentViewRead(scope.editor ?? editor, () =>
          withRootRead(editor, scope, fn)
        );
  const iterator = runStep(() => create()[Symbol.iterator]());

  return stepIteratorInFrame(iterator, runStep);
};

export const runRootTransform = <T>(
  editor: Editor,
  scope: ViewScope,
  fn: () => T
): T =>
  withEditorViewSelectionRead(editor, undefined, () =>
    withEditorUpdateRoot(editor, scope.root, () =>
      withEditorUpdateRootChildren(editor, scope.root, fn)
    )
  );

export const runInEditorViewReadFrame = <T>(editor: Editor, fn: () => T): T => {
  const scope = getViewScope(editor);

  if (scope) {
    return runViewReadStep(scope.owner, scope, fn);
  }

  return editor.read(fn);
};

export const VIEW_PAGE = Symbol('view page');

export const readViewPage = (state: object) =>
  (state as { [VIEW_PAGE]?: () => readonly Descendant[] })[VIEW_PAGE]?.();

export const withViewSelection = (
  selection: Selection,
  scope: ViewScope,
  selectionRoot: RootKey
): Selection => {
  if (selectionRoot !== scope.root || !selection) return null;
  if (scope.root === MAIN_ROOT_KEY) {
    return selection;
  }
  if (SelectionApi.isNode(selection)) {
    return selection.root === scope.root
      ? selection
      : SelectionApi.nodes(selection.paths, {
          anchorPath: selection.anchorPath,
          focusPath: selection.focusPath,
          mode: selection.mode,
          root: scope.root,
        });
  }
  if (SelectionApi.isGrid(selection)) {
    return selection.root === scope.root
      ? selection
      : SelectionApi.grid({
          anchorCellPath: selection.anchorCellPath,
          focusCellPath: selection.focusCellPath,
          root: scope.root,
        });
  }
  if (SelectionApi.isMultiRange(selection)) {
    return SelectionApi.multiRange(
      selection.ranges.map((range) =>
        withImplicitRangeRoot(range, scope.root)
      ) as [Range, ...Range[]],
      { primaryIndex: selection.primaryIndex }
    );
  }
  if (!RangeApi.isRange(selection)) {
    return selection;
  }

  return {
    ...selection,
    ...withImplicitRangeRoot(selection, scope.root),
  };
};

const FROZEN_VIEW_RANGES = new WeakMap<Range, Map<RootKey, Range>>();

const freezeViewRange = (range: Range): Range =>
  Object.freeze({
    anchor: Object.freeze({
      ...range.anchor,
      path: Object.freeze([...range.anchor.path]),
    }),
    focus: Object.freeze({
      ...range.focus,
      path: Object.freeze([...range.focus.path]),
    }),
  });

export const withViewRange = (
  range: Range | null,
  scope: ViewScope,
  selectionRoot: RootKey
): Range | null => {
  if (selectionRoot !== scope.root || !range) return null;
  if (scope.root === MAIN_ROOT_KEY) return range;
  if (!Object.isFrozen(range)) {
    return withImplicitRangeRoot(range, scope.root);
  }

  let perRoot = FROZEN_VIEW_RANGES.get(range);
  const cached = perRoot?.get(scope.root);

  if (cached) return cached;

  const projected = freezeViewRange(withImplicitRangeRoot(range, scope.root));

  if (!perRoot) {
    perRoot = new Map();
    FROZEN_VIEW_RANGES.set(range, perRoot);
  }
  perRoot.set(scope.root, projected);

  return projected;
};

export const hasViewSelection = (editor: Editor, scope: ViewScope) =>
  withEditorViewSelectionRead(
    editor,
    undefined,
    () =>
      !getCurrentSelection(editor) ||
      getCurrentSelectionRoot(editor) === scope.root
  );

export const runWithViewSelection = <T>(
  editor: Editor,
  scope: ViewScope,
  fn: () => T
): T | undefined => {
  if (!hasViewSelection(editor, scope)) {
    return undefined;
  }

  return fn();
};

export const withViewSnapshot = <V extends Value>(
  snapshot: EditorSnapshot<V>,
  scope: ViewScope,
  selectionRoot: RootKey
): EditorSnapshot<V> => {
  const selection = withViewSelection(snapshot.selection, scope, selectionRoot);

  if (selection === snapshot.selection) return snapshot;

  return Object.freeze(
    Object.assign(copyFields({}, snapshot, ['selection']), { selection })
  ) as EditorSnapshot<V>;
};

export const readShownDocument = (editor: Editor) => {
  const scope = getViewScope(editor);
  const shown = () => getReadProjection(editor) ?? null;

  return scope ? withRootRead(scope.owner, scope, shown) : shown();
};

export const readShownRecords = (editor: Editor): RecordStore => {
  const scope = getViewScope(editor);

  if (scope?.lensSession) {
    return getValueRecords(projectViewLensSnapshot(scope).document);
  }

  const document = scope?.document;

  return document
    ? getValueRecords(document)
    : getEditorDocumentRecords(getEditorRuntimeOwner(editor));
};

export const createViewLockScope = (locked: boolean): ViewLockScope => ({
  children: new Set(),
  link: undefined,
  locked,
  view: undefined,
});

const linkedViews = (scope: ViewLockScope, views: Editor[] = []) => {
  for (const child of scope.children) {
    if (child.view) views.push(child.view);
    linkedViews(child, views);
  }

  return views;
};

const reportLockChange = (views: Editor[], change: () => void) => {
  const was = views.map((view) => view.read.view.isReadOnly());

  change();
  views.forEach((view, index) => {
    if (view.read.view.isReadOnly() !== was[index]) {
      notifyEditorViewState(view, 'readOnly');
    }
  });
};

export const setViewLockScopeLocked = (
  scope: ViewLockScope,
  locked: boolean
) => {
  if (scope.locked === locked) return;

  reportLockChange(linkedViews(scope), () => {
    scope.locked = locked;
  });
};

export const linkViewLockScope = (
  scope: ViewLockScope,
  link: ViewLockScope | undefined
) => {
  if (scope.link === link) return;

  reportLockChange(linkedViews(scope, scope.view ? [scope.view] : []), () => {
    scope.link?.children.delete(scope);
    scope.link = link;
    link?.children.add(scope);
  });
};

export const joinViewLockScope = (scope: ViewLockScope, view: Editor) => {
  const viewScope = getDefined(getViewScope(view));

  reportLockChange([view], () => {
    viewScope.lockScope = scope;
    scope.view = view;
  });

  return () => {
    viewScope.lockScope = undefined;
    if (scope.view === view) scope.view = undefined;
  };
};

export const flushViewLockScope = (scope: ViewLockScope) => {
  for (const view of linkedViews(scope)) flushEditorViewState(view);
};
