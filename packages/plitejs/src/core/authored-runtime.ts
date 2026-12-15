import type {
  AnyEditor as Editor,
  EditorCommit,
  EditorDocumentValue,
  EditorSelectionTarget,
  EditorViewOptions,
  Value,
} from '../interfaces/editor';
import type { EditorJsonObject } from '../interfaces/json';
import type { Descendant } from '../interfaces/node';
import type { Path } from '../interfaces/path';
import type { Point } from '../interfaces/point';
import { type Range, RangeApi } from '../interfaces/range';
import { type Selection, SelectionApi } from '../interfaces/selection';
import { getActiveScopeFrame, withActiveScopeField } from './active-scope';
import { getDocumentViewDocument, isDocumentView } from './document-view-read';
import {
  getEditorRuntimeOwner,
  setEditorTxInterestBit,
  TX_INTEREST,
} from './editor-runtime';
import {
  getViewLensSession,
  isLensRangeVisibleInSnapshot,
  liftLensViewRangeInSnapshot,
  projectLensSnapshotForView,
  registerViewProjectionBridge,
} from './lens-host';
import { definePluginPoint } from './plugin-point';
import { toInternalRoot } from './public-root';
import { EMPTY_RECORD_STORE } from './record-store';
import type { SyncAuthoredCapability } from './sync-runtime';

/**
 * Contribute element property keys that apply directly in place during
 * Suggesting mode without recording format suggestion tags.
 *
 * @internal
 */
export const authoredDirectProperties = definePluginPoint<readonly string[]>(
  'authored.direct-properties'
);

type AuthoredView = NonNullable<EditorViewOptions['authored']>;

type AuthoredLocation = Path | Point | Range;

export type StoredTarget =
  | Readonly<{ kind: 'stored'; target: EditorSelectionTarget }>
  | Readonly<{ kind: 'unmapped' }>;

type AuthoredChangeBridge = Readonly<{
  change: (
    id: string,
    incarnation?: string
  ) => Readonly<{
    id: string;
    incarnations: readonly string[];
    ranges: readonly Range[];
  }> | null;
  groupMembers: (
    changeId: string
  ) => ReadonlyArray<
    Readonly<{ id: string; incarnations: readonly string[] }>
  > | null;
  groupOf: (changeId: string) => Readonly<{ id: string }> | null;
  outcome: (
    id: string,
    incarnation?: string
  ) => 'accepted' | 'contested' | 'pending' | 'rejected' | null;
  subscribeChanges: (listener: () => void) => () => void;
}>;

type AuthoredRuntime = {
  authorOf: (view: Editor) => string | null;
  changeBridge: (view: Editor) => AuthoredChangeBridge;
  /** Whether any pending authored change touches `path` in `root` as `view` reads it. */
  hasChangesAt: (view: Editor, root: string, path: Path) => boolean;
  /** Pure preview range lift for a view's current mode or an explicit preview mode. */
  liftRange: (
    view: Editor,
    root: string,
    range: Range,
    mode?: 'accepted' | 'proposed'
  ) => Range | null;
  /** A preview location of `root` as stored coordinates, or null when unstored. Throws when out of bounds in the preview. */
  mapFromView: <T extends AuthoredLocation>(
    view: Editor,
    root: string,
    value: T,
    association: 'backward' | 'forward' | 'inward' | 'outward',
    deletion?: 'drop' | 'nearest'
  ) => T | null;
  /** A stored location of `root` as `view` reads it, or null when it reads none of it. */
  mapToView: <T extends AuthoredLocation>(
    view: Editor,
    root: string,
    value: T
  ) => T | null;
  onCommit?: (commit: EditorCommit) => void;
  previewDocument: (view: Editor) => Readonly<{
    document: EditorDocumentValue;
    lane: 'accepted' | 'proposed';
  }> | null;
  proposeInUpdate?: (
    view: Editor,
    input?: Readonly<{ changeId?: string; data?: EditorJsonObject }>
  ) => string;
  /** Read a root's projected children directly from the ledger for an explicit preview mode. */
  readProjectedRoot: (
    view: Editor,
    mode: 'accepted' | 'proposed',
    root: string
  ) => readonly Descendant[] | null;
  readStored: <T>(view: Editor, read: () => T) => T;
  readView: <T>(view: Editor, read: () => T) => T;
  requestView: (view: Editor, value: AuthoredView) => void;
  setView: (view: Editor, value: AuthoredView) => void;
  sync?: SyncAuthoredCapability;
  toStored: (
    view: Editor,
    root: string,
    target: EditorSelectionTarget,
    recordBuiltPlacement?: boolean
  ) => StoredTarget;
  toView: (view: Editor, root: string, selection: Selection) => Selection;
  view: (view: Editor) => AuthoredView;
  viewCommit: (view: Editor, commit: EditorCommit) => EditorCommit;
};

const AUTHORED_RUNTIMES = new WeakMap<Editor, AuthoredRuntime>();

const resolveViewLensSnapshot = (
  view: Editor,
  lensSession: NonNullable<ReturnType<typeof getViewLensSession>>
) => {
  if (isDocumentView(view)) {
    const doc = getDocumentViewDocument(view) as
      | EditorDocumentValue
      | undefined;

    return doc
      ? lensSession.project(doc, EMPTY_RECORD_STORE, 'document')
      : lensSession.projectCurrent('document');
  }

  const installed = AUTHORED_RUNTIMES.get(getEditorRuntimeOwner(view));
  const preview = installed?.previewDocument(view) ?? null;

  return preview
    ? lensSession.projectOver(preview.document, preview.lane)
    : lensSession.projectCurrent('stored');
};

registerViewProjectionBridge({
  getDocumentIdentity: (view) =>
    isDocumentView(view) ? getDocumentViewDocument(view) : undefined,
  isDocumentView,
  mapFromAuthoredView: (view, root, value) => {
    const installed = AUTHORED_RUNTIMES.get(getEditorRuntimeOwner(view));

    return installed
      ? installed.mapFromView(view, root, value, 'inward', 'drop')
      : value;
  },
  mapToAuthoredView: (view, root, value) => {
    const installed = AUTHORED_RUNTIMES.get(getEditorRuntimeOwner(view));

    return installed ? installed.mapToView(view, root, value) : value;
  },
  projectAuthoredSelection: (view, root, selection) => {
    const installed = AUTHORED_RUNTIMES.get(getEditorRuntimeOwner(view));

    return installed ? installed.toView(view, root, selection) : selection;
  },
  projectLensSnapshot: resolveViewLensSnapshot,
  readPreviewLane: (view) =>
    isDocumentView(view)
      ? undefined
      : AUTHORED_RUNTIMES.get(getEditorRuntimeOwner(view))?.view(view).preview,
});

/**
 * Projects a canonical stored `selection` (in `canonicalRoot` when rootless)
 * into `view`'s shown coordinates, composing authored preview and lens in the
 * exact same order as view reads. Detached document views always project to
 * `null`.
 */
export const projectSelectionToView = (
  view: Editor,
  selection: Selection,
  canonicalRoot: string
): Selection => {
  if (!selection || isDocumentView(view)) return null;

  const owner = getEditorRuntimeOwner(view);
  const viewRoot = toInternalRoot(view.read.view.root());
  const explicitRoot = SelectionApi.root(selection);
  const effectiveRoot =
    explicitRoot !== undefined ? toInternalRoot(explicitRoot) : canonicalRoot;

  if (effectiveRoot !== viewRoot) return null;
  const installed = AUTHORED_RUNTIMES.get(owner);
  const authoredSelection = installed
    ? installed.toView(view, effectiveRoot, selection)
    : selection;

  if (!authoredSelection) return null;

  const lensSession = getViewLensSession(view);

  if (!lensSession) return authoredSelection;

  return lensSession.mapSelectionToView(
    authoredSelection,
    effectiveRoot,
    projectLensSnapshotForView(view, lensSession)
  );
};

export const toStoredTarget = (
  view: Editor,
  target: EditorSelectionTarget,
  options?: Readonly<{ recordBuiltPlacement?: boolean }>
): StoredTarget => {
  if (isDocumentView(view)) return { kind: 'unmapped' };

  const root = toInternalRoot(view.read.view.root());
  const lensSession = getViewLensSession(view);
  let effectiveTarget: EditorSelectionTarget = target;

  if (lensSession) {
    const lifted = lensSession.liftSelectionTarget(
      target,
      root,
      projectLensSnapshotForView(view, lensSession)
    );

    if (!lifted) return { kind: 'unmapped' };
    effectiveTarget = lifted;
  }

  const installed = AUTHORED_RUNTIMES.get(getEditorRuntimeOwner(view));

  return installed
    ? installed.toStored(
        view,
        root,
        effectiveTarget,
        options?.recordBuiltPlacement ?? true
      )
    : { kind: 'stored', target: effectiveTarget };
};

/** `read` with every view of `view`'s editor reading the stored document. */
export const withStoredAuthoredRead = <T>(view: Editor, read: () => T): T => {
  const installed = AUTHORED_RUNTIMES.get(getEditorRuntimeOwner(view));

  return installed ? installed.readStored(view, read) : read();
};

export const mapFromAuthoredView = <T extends AuthoredLocation>(
  view: Editor,
  root: string,
  value: T,
  association: 'backward' | 'forward' | 'inward' | 'outward',
  deletion?: 'drop' | 'nearest'
): T | null => {
  const lensSession = getViewLensSession(view);
  let effectiveValue: T = value;

  if (lensSession) {
    const snap = projectLensSnapshotForView(view, lensSession);

    if (!lensSession.isRootAllowedInSnapshot(root, snap)) {
      return null;
    }
    const lifted = lensSession.liftLocationForAnchor(value, root, snap);

    if (!lifted) return null;
    effectiveValue = lifted as T;
  }

  const installed = AUTHORED_RUNTIMES.get(getEditorRuntimeOwner(view));

  return installed
    ? installed.mapFromView(view, root, effectiveValue, association, deletion)
    : effectiveValue;
};

export const mapToAuthoredView = <T extends AuthoredLocation>(
  view: Editor,
  root: string,
  value: T
): T | null => {
  const installed = AUTHORED_RUNTIMES.get(getEditorRuntimeOwner(view));
  const authoredMapped = installed
    ? installed.mapToView(view, root, value)
    : value;

  if (authoredMapped === null) return null;

  const lensSession = getViewLensSession(view);

  if (!lensSession) return authoredMapped;

  const snap = projectLensSnapshotForView(view, lensSession);

  if (!lensSession.isRootAllowedInSnapshot(root, snap)) {
    return null;
  }

  return lensSession.projectLocationForAnchor(
    authoredMapped,
    root,
    snap
  ) as T | null;
};

export const hasAuthoredRuntime = (view: Editor): boolean =>
  AUTHORED_RUNTIMES.has(getEditorRuntimeOwner(view));

export const proposeInAuthoredUpdate = (
  view: Editor,
  input?: Readonly<{ changeId?: string; data?: EditorJsonObject }>
): string | undefined =>
  AUTHORED_RUNTIMES.get(getEditorRuntimeOwner(view))?.proposeInUpdate?.(
    view,
    input
  );

export const hasAuthoredChangesAt = (view: Editor, path: Path): boolean => {
  const installed = AUTHORED_RUNTIMES.get(getEditorRuntimeOwner(view));

  return installed
    ? installed.hasChangesAt(view, toInternalRoot(view.read.view.root()), path)
    : false;
};

export const resolveAuthoredAuthor = (view: Editor): string | null =>
  AUTHORED_RUNTIMES.get(getEditorRuntimeOwner(view))?.authorOf(view) ?? null;

/**
 * Pure range lift from a view's current projection to stored coordinates.
 * Rejects collapsed, cross-root, built-content, empty-stored, or
 * non-round-tripping ranges without mutating preview lens state.
 */
export const liftAuthoredViewRange = (
  view: Editor,
  range: Range
): Range | null => {
  if (isDocumentView(view)) return null;

  const publicRoot = view.read.view.root();
  const defaultRoot = toInternalRoot(publicRoot);
  const anchorRoot = toInternalRoot(range.anchor.root ?? publicRoot);
  const focusRoot = toInternalRoot(range.focus.root ?? publicRoot);

  if (anchorRoot !== focusRoot || RangeApi.isCollapsed(range)) return null;

  const lensSession = getViewLensSession(view);
  let lensLifted: Range = range;

  if (lensSession) {
    const snap = projectLensSnapshotForView(view, lensSession);
    const lifted = liftLensViewRangeInSnapshot(
      lensSession,
      snap,
      range,
      defaultRoot
    );

    if (
      !lifted ||
      !isLensRangeVisibleInSnapshot(lensSession, snap, lifted, defaultRoot)
    ) {
      return null;
    }
    lensLifted = lifted;
  }

  const installed = AUTHORED_RUNTIMES.get(getEditorRuntimeOwner(view));

  if (!installed) {
    const owner = getEditorRuntimeOwner(view);

    return owner.read.ranges.isEmpty(lensLifted) ? null : lensLifted;
  }

  return installed.liftRange(view, defaultRoot, lensLifted);
};

/**
 * Pure range lift from an explicit authored preview projection (`accepted` or
 * `proposed`) to stored coordinates, without constructing a child view.
 */
export const liftAuthoredRange = (
  view: Editor,
  mode: 'accepted' | 'proposed',
  range: Range
): Range | null => {
  const installed = AUTHORED_RUNTIMES.get(getEditorRuntimeOwner(view));

  if (!installed) return null;

  return installed.liftRange(
    view,
    toInternalRoot(view.read.view.root()),
    range,
    mode
  );
};

/**
 * Read a root's projected children directly from the authored ledger for an
 * explicit preview mode without constructing a child view.
 */
export const readAuthoredProjectedRoot = (
  view: Editor,
  mode: 'accepted' | 'proposed',
  root?: string
): readonly Descendant[] | null => {
  const installed = AUTHORED_RUNTIMES.get(getEditorRuntimeOwner(view));

  if (!installed) return null;

  return installed.readProjectedRoot(
    view,
    mode,
    toInternalRoot(root ?? view.read.view.root())
  );
};

/** Optional authored change/group/outcome bridge for packages without a direct authored dependency. */
export const readAuthoredChangeBridge = (
  view: Editor
): AuthoredChangeBridge | null =>
  AUTHORED_RUNTIMES.get(getEditorRuntimeOwner(view))?.changeBridge(view) ??
  null;

export const readAuthoredView = (view: Editor) =>
  AUTHORED_RUNTIMES.get(getEditorRuntimeOwner(view))?.view(view);

export const getAuthoredSyncCapability = (
  editor: Editor
): SyncAuthoredCapability | undefined =>
  AUTHORED_RUNTIMES.get(getEditorRuntimeOwner(editor))?.sync;

export const isAuthoredPreview = (view: Editor) => {
  const authored = readAuthoredView(view);

  return authored?.preview !== undefined;
};

export const readShownPreview = (view: Editor) => {
  const authored = isDocumentView(view) ? undefined : readAuthoredView(view);

  return authored?.preview;
};

export const readAuthoredViewKey = (view: Editor): string | undefined => {
  const authored = readAuthoredView(view);

  if (!authored) return undefined;

  return authored.preview !== undefined
    ? `preview:${authored.preview}`
    : `intent:${authored.intent}`;
};

export const withAuthoredViewRead = <T>(
  source: Editor,
  view: Editor,
  read: () => T
): T => {
  const installed = AUTHORED_RUNTIMES.get(getEditorRuntimeOwner(source));

  return installed ? installed.readView(view, read) : read();
};

export const configureAuthoredView = (view: Editor, value?: AuthoredView) => {
  const installed = AUTHORED_RUNTIMES.get(getEditorRuntimeOwner(view));

  if (!installed) {
    if (value) throw new Error('Authored changes are not installed.');
    return;
  }
  if (value) installed.setView(view, value);
};

/** Switch a live view's authored setting once its composition, if any, ends. */
export const requestAuthoredView = (view: Editor, value: AuthoredView) => {
  const installed = AUTHORED_RUNTIMES.get(getEditorRuntimeOwner(view));

  if (!installed) throw new Error('Authored changes are not installed.');
  installed.requestView(view, value);
};

/** Run an update as one view's, so the recorder reads that view's intent. */
export const withAuthoredUpdateView = <T>(
  source: Editor,
  view: Editor,
  update: () => T
): T => withActiveScopeField(source, 'authoredUpdateView', view, update);

export const getAuthoredUpdateView = (editor: Editor) =>
  getActiveScopeFrame(editor).authoredUpdateView ?? editor;

/**
 * Run an update applying a pre-lifted authored proposal so `AuthoredPlugin`
 * preserves its marks/records without marking the commit as remote `'collaboration'`.
 *
 * @internal
 */
export const withAuthoredPreLiftedProposal = <T>(
  editor: Editor,
  update: () => T
): T => withActiveScopeField(editor, 'authoredPreLiftedProposal', true, update);

/** @internal */
export const isAuthoredPreLiftedProposal = (editor: Editor): boolean =>
  getActiveScopeFrame(editor).authoredPreLiftedProposal;

const VIEW_COMMIT_SOURCES = new WeakMap<EditorCommit, EditorCommit>();

export const getViewCommitSource = (commit: EditorCommit) =>
  VIEW_COMMIT_SOURCES.get(commit) ?? commit;

export const getAuthoredViewCommit = <V extends Value>(
  view: Editor,
  commit: EditorCommit<V>
): EditorCommit<V> => {
  const shown = (AUTHORED_RUNTIMES.get(getEditorRuntimeOwner(view))?.viewCommit(
    view,
    commit
  ) ?? commit) as EditorCommit<V>;

  if (shown !== commit) VIEW_COMMIT_SOURCES.set(shown, commit);

  return shown;
};

export const notifyAuthoredCommit = (editor: Editor, commit: EditorCommit) => {
  AUTHORED_RUNTIMES.get(getEditorRuntimeOwner(editor))?.onCommit?.(commit);
};

export const registerAuthoredRuntime = (
  editor: Editor,
  runtime: AuthoredRuntime
) => {
  const owner = getEditorRuntimeOwner(editor);

  AUTHORED_RUNTIMES.set(owner, runtime);
  setEditorTxInterestBit(owner, TX_INTEREST.AUTHORED, true);

  return () => {
    if (AUTHORED_RUNTIMES.get(owner) === runtime) {
      AUTHORED_RUNTIMES.delete(owner);
      setEditorTxInterestBit(owner, TX_INTEREST.AUTHORED, false);
    }
  };
};
