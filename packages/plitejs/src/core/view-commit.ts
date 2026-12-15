import type {
  AnyEditor as Editor,
  EditorCommit,
  EditorCommitContext,
  EditorCommitListener,
  EditorSnapshot,
  EditorUpdateContext,
  Value,
} from '../interfaces/editor';
import { withActiveScopeFrame } from './active-scope';
import { getAuthoredViewCommit, readShownPreview } from './authored-runtime';
import { getEditorCommitSnapshot } from './commit';
import { getEditorDocumentValue } from './document-revisions';
import { getEditorRuntimeOwner } from './editor-runtime';
import type { ActiveLensDraftScope } from './lens-runtime';
import { getEditorSessionRecords, getOwnerStore } from './owner-store';
import { MAIN_ROOT_KEY } from './public-root';
import {
  getViewScope,
  projectViewLensSnapshot,
  type ViewScope,
  withViewSnapshot,
} from './view-scope';

type ProjectedViewCommit<V extends Value = Value> = Readonly<{
  commit: EditorCommit<V>;
  getSnapshot: () => EditorSnapshot<V>;
}>;

const PROJECTED_VIEW_COMMITS = new WeakMap<
  EditorCommit,
  WeakMap<ViewScope, ProjectedViewCommit | null>
>();

const resolveLensCommitStream = <V extends Value>(
  editor: Editor<V>,
  scope: ViewScope,
  viewEditor: Editor<V> | null,
  sourceChange: EditorCommit<V>
): Readonly<{
  baseLane: 'accepted' | 'proposed' | 'stored';
  commit: EditorCommit<V>;
  streamKey: object | undefined;
}> => {
  const activeView = viewEditor ?? editor;
  const commit = getAuthoredViewCommit(activeView, sourceChange);
  const baseLane = readShownPreview(activeView) ?? 'stored';

  return {
    baseLane,
    commit,
    streamKey:
      commit === sourceChange && baseLane === 'stored'
        ? undefined
        : scope.presentation,
  };
};

export const readLensLastVisibleCommit = <V extends Value>(
  editor: Editor<V>,
  scope: ViewScope,
  viewEditor: Editor<V> | null,
  activeLens: NonNullable<ViewScope['lensSession']>
): EditorCommit<V> | null => {
  const ownerLast = editor.read.lastCommit();

  if (!ownerLast) {
    return activeLens.getLastVisibleCommit(null) as EditorCommit<V> | null;
  }

  const { baseLane, commit, streamKey } = resolveLensCommitStream(
    editor,
    scope,
    viewEditor,
    ownerLast
  );

  return activeLens.getLastVisibleCommit(
    commit,
    streamKey,
    baseLane
  ) as EditorCommit<V> | null;
};

const projectViewCommit = <V extends Value>(
  editor: Editor<V>,
  scope: ViewScope,
  getViewEditor: () => Editor<V> | null,
  sourceChange: EditorCommit<V>
): ProjectedViewCommit<V> | null => {
  let byView = PROJECTED_VIEW_COMMITS.get(sourceChange);

  if (byView?.has(scope)) {
    return (byView.get(scope) ?? null) as ProjectedViewCommit<V> | null;
  }

  const resolved = resolveLensCommitStream(
    editor,
    scope,
    getViewEditor(),
    sourceChange
  );
  let { commit } = resolved;

  if (scope.lensSession) {
    const lensProjected = scope.lensSession.projectCommit(
      commit,
      resolved.streamKey,
      resolved.baseLane
    );

    if (!lensProjected) {
      if (!byView) {
        byView = new WeakMap();
        PROJECTED_VIEW_COMMITS.set(sourceChange, byView);
      }
      byView.set(scope, null);
      return null;
    }
    commit = lensProjected;
  }
  let snapshot: EditorSnapshot<V> | undefined;
  const projected: ProjectedViewCommit<V> = {
    commit,
    getSnapshot: () =>
      (snapshot ??= withViewSnapshot(
        getEditorCommitSnapshot(commit, scope.root),
        scope,
        scope.root
      )),
  };

  if (!byView) {
    byView = new WeakMap();
    PROJECTED_VIEW_COMMITS.set(sourceChange, byView);
  }
  byView.set(scope, projected);

  return projected;
};

export const projectLiveEditorViewCommit = <V extends Value>(
  editor: Editor<V>,
  sourceChange: EditorCommit<V>
): EditorCommit<V> | null => {
  const scope = getViewScope(editor);

  if (!scope) return sourceChange;
  if (scope.document) return null;
  if (!scope.lensSession) {
    return getAuthoredViewCommit(editor, sourceChange);
  }

  const owner = getEditorRuntimeOwner(editor) as Editor<V>;

  return (
    projectViewCommit(owner, scope, () => editor, sourceChange)?.commit ?? null
  );
};

type ProjectedEditorViewCommit<V extends Value = Value> = {
  commit: EditorCommit<V>;
  getBeforeSnapshot: () => EditorSnapshot<V>;
  getSnapshot: () => EditorSnapshot<V>;
};

export const projectEditorViewCommit = <V extends Value>(
  editor: Editor<V>,
  sourceChange: EditorCommit<V>
): ProjectedEditorViewCommit<V> => {
  const scope = getViewScope(editor);

  if (!scope) {
    let beforeSnapshot: EditorSnapshot<V> | undefined;
    let snapshot: EditorSnapshot<V> | undefined;

    return {
      commit: sourceChange,
      getBeforeSnapshot: () =>
        (beforeSnapshot ??= getEditorCommitSnapshot(
          sourceChange,
          MAIN_ROOT_KEY,
          'before'
        )),
      getSnapshot: () =>
        (snapshot ??= getEditorCommitSnapshot(
          sourceChange,
          MAIN_ROOT_KEY,
          'after'
        )),
    };
  }

  const owner = getEditorRuntimeOwner(editor) as Editor<V>;
  const projected = projectViewCommit(owner, scope, () => editor, sourceChange);

  if (!projected) {
    let beforeSnapshot: EditorSnapshot<V> | undefined;
    let snapshot: EditorSnapshot<V> | undefined;
    const activeLens = scope.lensSession;
    const { baseLane, streamKey } = resolveLensCommitStream(
      owner,
      scope,
      editor,
      sourceChange
    );
    const lastVisible = activeLens
      ? readLensLastVisibleCommit(owner, scope, editor, activeLens)
      : undefined;

    if (activeLens && !lastVisible) {
      const snap = projectViewLensSnapshot(scope);
      const emptyCommit = activeLens.createEmptyProjectedCommit<V>(
        snap,
        sourceChange.tags,
        streamKey,
        scope.document ? 'document' : baseLane
      );

      return {
        commit: emptyCommit,
        getBeforeSnapshot: () =>
          (beforeSnapshot ??= withViewSnapshot(
            getEditorCommitSnapshot(emptyCommit, scope.root, 'before'),
            scope,
            scope.root
          )),
        getSnapshot: () =>
          (snapshot ??= withViewSnapshot(
            getEditorCommitSnapshot(emptyCommit, scope.root, 'after'),
            scope,
            scope.root
          )),
      };
    }

    const fallbackCommit = lastVisible ?? sourceChange;

    return {
      commit: fallbackCommit,
      getBeforeSnapshot: () =>
        (beforeSnapshot ??= withViewSnapshot(
          getEditorCommitSnapshot(fallbackCommit, scope.root, 'before'),
          scope,
          scope.root
        )),
      getSnapshot: () =>
        (snapshot ??= withViewSnapshot(
          getEditorCommitSnapshot(fallbackCommit, scope.root, 'after'),
          scope,
          scope.root
        )),
    };
  }
  let beforeSnapshot: EditorSnapshot<V> | undefined;

  return {
    commit: projected.commit,
    getBeforeSnapshot: () =>
      (beforeSnapshot ??= withViewSnapshot(
        getEditorCommitSnapshot(projected.commit, scope.root, 'before'),
        scope,
        scope.root
      )),
    getSnapshot: projected.getSnapshot,
  };
};

export const notifyViewCommitListener = <V extends Value>(
  editor: Editor<V>,
  scope: ViewScope,
  getViewEditor: () => Editor<V> | null,
  sourceChange: EditorCommit<V>,
  listener: EditorCommitListener<V>
) => {
  const projected = projectViewCommit(
    editor,
    scope,
    getViewEditor,
    sourceChange
  );

  if (!projected) return;
  listener(projected.commit, projected.getSnapshot());
};

export const withViewUpdateContext = <V extends Value>(
  editor: Editor<V>,
  baseContext: EditorUpdateContext<Editor<V>>,
  scope: ViewScope,
  getViewEditor: () => Editor<V> | null
): EditorUpdateContext<Editor<V>> =>
  Object.freeze({
    afterCommit(handler) {
      baseContext.afterCommit((context) => {
        const projected = projectViewCommit<V>(
          editor,
          scope,
          getViewEditor,
          context.commit
        );

        if (!projected) return;
        const viewContext = {
          commit: projected.commit,
          editor: getViewEditor() ?? editor,
          snapshot: projected.getSnapshot(),
        } as EditorCommitContext<Editor<V>>;

        handler(viewContext);
      });
    },
  });

const cloneLensDraftScope = (
  source: ActiveLensDraftScope
): ActiveLensDraftScope => {
  const authorizedRecordCreates = new Map<string, Map<string, Set<string>>>();

  for (const [setName, creates] of source.authorizedRecordCreates) {
    const clonedSet = new Map<string, Set<string>>();

    for (const [id, fields] of creates) {
      clonedSet.set(id, new Set(fields));
    }
    authorizedRecordCreates.set(setName, clonedSet);
  }

  const authorizedRecordDrops = new Map<string, Set<string>>();

  for (const [setName, drops] of source.authorizedRecordDrops) {
    authorizedRecordDrops.set(setName, new Set(drops));
  }

  return {
    authorizedRecordCreates,
    authorizedRecordDrops,
    beforeDoc: source.beforeDoc,
    beforeSessionRecords: source.beforeSessionRecords,
    beforeSnapshot: source.beforeSnapshot,
    dryRun: true,
    liftedChangeBypass: source.liftedChangeBypass,
    pinnedSubtrees: new Map(source.pinnedSubtrees),
    session: source.session,
  };
};

const mergeLensDraftAuthorizations = (
  target: ActiveLensDraftScope,
  source: ActiveLensDraftScope
): void => {
  for (const [setName, creates] of source.authorizedRecordCreates) {
    let dest = target.authorizedRecordCreates.get(setName);

    if (!dest) {
      dest = new Map();
      target.authorizedRecordCreates.set(setName, dest);
    }
    for (const [id, fields] of creates) {
      const existing = dest.get(id);

      if (!existing) {
        dest.set(id, new Set(fields));
      } else {
        for (const f of fields) existing.add(f);
      }
    }
  }
  for (const [setName, drops] of source.authorizedRecordDrops) {
    let dest = target.authorizedRecordDrops.get(setName);

    if (!dest) {
      dest = new Set();
      target.authorizedRecordDrops.set(setName, dest);
    }
    for (const id of drops) dest.add(id);
  }
};

export const hasActiveLensDraftSession = (
  editor: Editor,
  session: unknown
): boolean =>
  (
    getOwnerStore(editor).draft.activeLensDraft as
      | ActiveLensDraftScope
      | undefined
  )?.session === session;

export const withLensDraftScope = <V extends Value, T>(
  editor: Editor<V>,
  scope: ViewScope,
  dryRun: boolean,
  runInner: () => T
): T => {
  if (!scope.lensSession) return runInner();

  const runUnprojected = () =>
    withActiveScopeFrame(
      editor,
      {
        lensProjection: undefined,
        readProjection: undefined,
        readProjectionRoot: undefined,
        readSelection: undefined,
      },
      runInner
    );

  const ownerStore = getOwnerStore(editor);
  const prevDraft = ownerStore.draft.activeLensDraft as
    | ActiveLensDraftScope
    | undefined;

  if (!dryRun && prevDraft && prevDraft.session === scope.lensSession) {
    return runUnprojected();
  }

  let draftScope: ActiveLensDraftScope;

  if (dryRun && prevDraft && prevDraft.session === scope.lensSession) {
    draftScope = cloneLensDraftScope(prevDraft);
  } else {
    const beforeDoc = withActiveScopeFrame(
      editor,
      { lensProjection: undefined, readProjection: undefined },
      () => getEditorDocumentValue(editor)
    );
    const beforeSessionRecords = getEditorSessionRecords(editor);
    const beforeSnapshot = scope.lensSession.project(
      beforeDoc,
      beforeSessionRecords,
      'stored'
    );

    draftScope = {
      authorizedRecordCreates: new Map(),
      authorizedRecordDrops: new Map(),
      beforeDoc,
      beforeSessionRecords,
      beforeSnapshot,
      dryRun,
      liftedChangeBypass: false,
      pinnedSubtrees: new Map(),
      session: scope.lensSession,
    };
  }

  ownerStore.draft.activeLensDraft = draftScope;
  try {
    const result = runUnprojected();

    if (!dryRun && prevDraft) {
      mergeLensDraftAuthorizations(prevDraft, draftScope);
    }

    return result;
  } finally {
    ownerStore.draft.activeLensDraft = prevDraft;
  }
};
