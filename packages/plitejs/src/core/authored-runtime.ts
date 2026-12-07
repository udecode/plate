import type {
  AnyEditor as Editor,
  EditorCommit,
  EditorDocumentValue,
  EditorSelectionTarget,
  EditorViewOptions,
  Value,
} from '../interfaces/editor';
import type { Descendant } from '../interfaces/node';
import type { Path } from '../interfaces/path';
import type { Point } from '../interfaces/point';
import { type Range, RangeApi } from '../interfaces/range';
import { type Selection, SelectionApi } from '../interfaces/selection';
import { getActiveScopeFrame, withActiveScopeFrame } from './active-scope';
import type { DocumentChange } from './change/document-change';
import { jsonEqual } from './change/json';
import type { JsonEditorValue } from './change/tokens';
import { getDocumentViewDocument, isDocumentView } from './document-view-read';
import { getEditorRuntimeOwner } from './editor-runtime';
import { getViewLensSession } from './lens-host';
import { definePluginPoint } from './plugin-point';
import { toInternalRoot } from './public-root';
import type { CompiledEditorSchema } from './schema-compiler';

/** Access level granted by a sync room for a connection or server turn. */
export type SyncAccess = 'read' | 'suggest' | 'edit';

const SYNC_STOPPED_REASON_VALUES = [
  'ahead',
  'auth',
  'epoch',
  'invalid',
  'open-failed',
  'protocol',
  'room',
  'schema',
  'size',
] as const;

/** Terminal stop reason reported when `SyncStatus.connection === 'stopped'`. */
export type SyncStoppedReason = (typeof SYNC_STOPPED_REASON_VALUES)[number];

const SYNC_STOPPED_REASONS: ReadonlySet<string> = new Set(
  SYNC_STOPPED_REASON_VALUES
);

/**
 * Transaction write refusal payload surfaced on `editor.update.result()` when a
 * sync session blocks a write or authored decision. Distinct from
 * `SyncKeptRefusal`, which reports kept-conflict recovery refusals.
 * `'sync-read-only'` covers both a read-only room grant and a revoked or
 * unauthorized delegated actor.
 */
export type SyncRefusal =
  | Readonly<{ reason: 'sync-decide-denied' }>
  | Readonly<{ reason: 'sync-opening' }>
  | Readonly<{ reason: 'sync-read-only' }>
  | Readonly<{ reason: 'sync-stopped'; stoppedReason: SyncStoppedReason }>;

/** Create a frozen `SyncRefusal` payload for `EditorRefusalError`. */
export const createSyncRefusal = <TRefusal extends SyncRefusal>(
  refusal: TRefusal
): TRefusal => Object.freeze(refusal);

/**
 * Narrow an unknown `editor.update.result()` refusal payload to a typed
 * `SyncRefusal`. Validates `'sync-stopped'` against the closed
 * `SyncStoppedReason` set so malformed objects fail closed.
 */
export const isSyncRefusal = (value: unknown): value is SyncRefusal => {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as { reason?: unknown; stoppedReason?: unknown };

  if (
    candidate.reason === 'sync-opening' ||
    candidate.reason === 'sync-read-only' ||
    candidate.reason === 'sync-decide-denied'
  ) {
    return true;
  }

  return (
    candidate.reason === 'sync-stopped' &&
    typeof candidate.stoppedReason === 'string' &&
    SYNC_STOPPED_REASONS.has(candidate.stoppedReason)
  );
};

/**
 * Delegated actor authorization inside a parent `SyncGrant`. Plain strings and
 * omitted `access` default fail-closed to `'suggest'`; `'edit'` requires a
 * parent `'edit'` grant. Prefix entries (`{ prefix }`) must end with `:` or `/`
 * and authorize strict proper extensions (`actor.length > prefix.length`).
 */
export type SyncDelegatedActor =
  | string
  | Readonly<{
      access?: 'suggest' | 'edit';
      actor: string;
    }>
  | Readonly<{
      access?: 'suggest' | 'edit';
      prefix: string;
    }>;

/** Neutral sync/authored capability contracts shared between core, authored, and sync without cross-entrypoint imports. */
export type SyncGrant = Readonly<{
  /** Immutable actor identity for this session (1..256 chars, no NUL). */
  actor: string;
  /** Optional Unix epoch milliseconds when this grant expires. */
  expiresAt?: number;
  /** Optional caller-defined JSON metadata (validated & frozen inside the 1024 B meta budget). */
  meta?: Readonly<Record<string, unknown>>;
}> &
  (
    | Readonly<{
        access: 'read';
        decide: false;
        delegatedActors?: readonly [];
      }>
    | Readonly<{
        access: 'edit' | 'suggest';
        decide: boolean;
        /** Optional delegated actors or delimiter-terminated prefixes this session may act for (always `decide: false`). */
        delegatedActors?: readonly SyncDelegatedActor[];
      }>
  );

export type SyncStep = Readonly<{
  after: JsonEditorValue;
  before: JsonEditorValue;
  change: DocumentChange;
}>;

export type ChangeClaim = Readonly<{ author: string; change: string }>;

export type SyncHead = Readonly<{
  gap: readonly DocumentChange[];
  value: JsonEditorValue;
}>;

/** The batch writes no verdict record, so the room asks again at its head. */
export type SyncAtHead = Readonly<{ kind: 'at-head' }>;

export type SyncJudgeView = Readonly<{
  merged: DocumentChange;
  own: DocumentChange;
}>;

export type SyncCover =
  | Readonly<{
      claims: readonly ChangeClaim[];
      /**
       * The room's own change at the head to the result the batch gives. When
       * set, the room logs it in place of the batch's bytes.
       */
      change?: DocumentChange;
      judge?: SyncJudgeView;
      kind: 'covered';
      /**
       * Set for a decision on a split, join, wrap or unwrap. When it crossed
       * entries, the batch rebased over them must give `change`'s result.
       */
      matchesRebased?: (
        rebased: JsonEditorValue,
        decided: JsonEditorValue
      ) => boolean;
      /**
       * Element IDs introduced solely by a server-verified withdrawal replay
       * inside a compound `withdraw + propose` batch, exempting only those IDs
       * from fresh writer-scope minting while proposal IDs remain strictly checked.
       */
      replayedIds?: ReadonlySet<string>;
      structure?: true;
    }>
  | Readonly<{
      kind: 'refused';
      /**
       * `uncovered` only for a batch that writes no verdict record, which the
       * room may still admit as its own take-back of the writer's entry.
       */
      why: Readonly<{ kind: 'uncovered' | 'unreadable' | 'unreplayed' }>;
    }>
  /** A decided change changed between the batch's base and the head. */
  | Readonly<{ kind: 'stale' }>
  | SyncTakeBack;

/**
 * The batch only drops verdict records, so the room covers it only as its own
 * take-back of the writer's entry that put every one of them.
 */
export type SyncTakeBack = Readonly<{
  claims: readonly ChangeClaim[];
  kind: 'takes-back';
  /**
   * The changes the dropped verdicts reject, or null when one accepts. When
   * the writer's actor owns each, the undo is a withdrawal's.
   */
  rejected: readonly string[] | null;
  /** The record set that holds the dropped verdicts. */
  set: string;
  verdicts: readonly [string, ...string[]];
}>;

/**
 * A batch that writes verdict records is judged at its base, with `head` the
 * room's document when that differs from the base. Any other batch is judged
 * at the room's head, so with `head` set it answers `at-head`.
 */
export type SyncWriteCheck = {
  (step: SyncStep, grant: SyncGrant, schema: CompiledEditorSchema): SyncCover;
  (
    step: SyncStep,
    grant: SyncGrant,
    schema: CompiledEditorSchema,
    head: SyncHead | undefined
  ): SyncAtHead | SyncCover;
};

export type SyncClaimsReader = (
  document: JsonEditorValue
) => readonly ChangeClaim[];

export type SyncAuthored = Readonly<{
  claimsIn: SyncClaimsReader;
  covers: SyncWriteCheck;
  decidedIn: (document: JsonEditorValue) => readonly string[];
}>;

export type SyncDecision = Readonly<{
  /** The change at `head`, or null when a change it decides reads otherwise. */
  atHead: (
    head: JsonEditorValue,
    gap?: readonly DocumentChange[]
  ) => DocumentChange | null;
  decidesStructure: boolean;
  matchesRebased?: (
    rebased: JsonEditorValue,
    decided: JsonEditorValue
  ) => boolean;
  /** True for compound `withdraw + propose` replays whose square check replaces unsplit span judgment. */
  skipJudge?: boolean;
}>;

export type SyncDecisionStep = Readonly<{
  after: JsonEditorValue;
  before: JsonEditorValue;
  change: DocumentChange;
}>;

/** What `step` decides, or null when the tab cannot decide it again. */
export type SyncDecisionOf = (
  step: SyncDecisionStep,
  actor: string,
  schema: CompiledEditorSchema
) => SyncDecision | null;

export type CommitAuthoredActors = Readonly<{
  actors: readonly string[];
  hasPlainEdit: boolean;
  hasVerdicts: boolean;
  mintedActors: readonly string[];
  mutatedActors?: readonly string[];
}>;

export type SyncAuthoredCapability = SyncAuthored &
  Readonly<{
    changesVerdicts: (change: DocumentChange) => boolean;
    commitAuthoredActors?: (step: SyncDecisionStep) => CommitAuthoredActors;
    decisionOf: SyncDecisionOf;
    isCompoundWithdrawal?: (
      step: SyncDecisionStep,
      actor: string,
      schema: CompiledEditorSchema
    ) => boolean;
    withdrawsOnlyActor?: (
      step: SyncDecisionStep,
      actor: string,
      schema: CompiledEditorSchema
    ) => boolean;
    writesAuthored: (change: DocumentChange) => boolean;
  }>;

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

export type AuthoredChangeBridge = Readonly<{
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

const projectLensSnapshotForView = (
  view: Editor,
  lensSession: NonNullable<ReturnType<typeof getViewLensSession>>
) => {
  if (isDocumentView(view)) {
    const doc = getDocumentViewDocument(view) as
      | EditorDocumentValue
      | undefined;

    return doc
      ? lensSession.projectOver(doc, 'document')
      : lensSession.projectCurrent('document');
  }

  const installed = AUTHORED_RUNTIMES.get(getEditorRuntimeOwner(view));
  const preview = installed?.previewDocument(view) ?? null;

  return preview
    ? lensSession.projectOver(preview.document, preview.lane)
    : lensSession.projectCurrent('stored');
};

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
  const defaultRoot = toInternalRoot(view.read.view.root());
  const anchorRoot = toInternalRoot(range.anchor.root ?? view.read.view.root());
  const focusRoot = toInternalRoot(range.focus.root ?? view.read.view.root());

  if (anchorRoot !== focusRoot || RangeApi.isCollapsed(range)) return null;

  const installed = AUTHORED_RUNTIMES.get(getEditorRuntimeOwner(view));

  if (!installed) {
    return view.read.ranges.isEmpty(range) ? null : range;
  }

  return installed.liftRange(view, defaultRoot, range);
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
): T => withActiveScopeFrame(source, { authoredUpdateView: view }, update);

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
): T =>
  withActiveScopeFrame(editor, { authoredPreLiftedProposal: true }, update);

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

  return () => {
    if (AUTHORED_RUNTIMES.get(owner) === runtime) {
      AUTHORED_RUNTIMES.delete(owner);
    }
  };
};

export type SyncEffectivePolicy = Readonly<{
  access: SyncAccess;
  decide: boolean;
}>;

type SyncAccessReader = () => SyncAccess | undefined;
type SyncPolicyReader = (actor?: string) => SyncEffectivePolicy | undefined;

const SYNC_ACCESS_READERS = new WeakMap<object, SyncAccessReader>();
const SYNC_POLICY_READERS = new WeakMap<object, SyncPolicyReader>();
const SYNC_POLICY_LISTENERS = new WeakMap<object, Set<() => void>>();

/** @internal */
export const registerSyncAccessReader = (
  editor: Editor,
  read: SyncAccessReader
): (() => void) => {
  const owner = getEditorRuntimeOwner(editor);

  SYNC_ACCESS_READERS.set(owner, read);

  return () => {
    if (SYNC_ACCESS_READERS.get(owner) === read) {
      SYNC_ACCESS_READERS.delete(owner);
    }
  };
};

/** @internal */
export const registerSyncPolicyReader = (
  editor: Editor,
  read: SyncPolicyReader
): (() => void) => {
  const owner = getEditorRuntimeOwner(editor);

  SYNC_POLICY_READERS.set(owner, read);

  return () => {
    if (SYNC_POLICY_READERS.get(owner) === read) {
      SYNC_POLICY_READERS.delete(owner);
    }
  };
};

/** @internal */
export const readEditorSyncPolicy = (
  editor: Editor,
  actor?: string
): SyncEffectivePolicy | undefined =>
  SYNC_POLICY_READERS.get(getEditorRuntimeOwner(editor))?.(actor);

/** @internal */
export const subscribeSyncPolicy = (
  editor: Editor,
  listener: () => void
): (() => void) => {
  const owner = getEditorRuntimeOwner(editor);
  const listeners = SYNC_POLICY_LISTENERS.get(owner) ?? new Set();

  listeners.add(listener);
  SYNC_POLICY_LISTENERS.set(owner, listeners);

  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      SYNC_POLICY_LISTENERS.delete(owner);
    }
  };
};

/** @internal */
export const notifySyncPolicySubscribers = (editor: Editor): void => {
  const owner = getEditorRuntimeOwner(editor);
  const listeners = SYNC_POLICY_LISTENERS.get(owner);

  if (!listeners) return;

  for (const listener of [...listeners]) {
    if (listeners.has(listener)) listener();
  }
};

/** @internal */
export const readEditorSyncAccess = (editor: Editor): SyncAccess | undefined =>
  SYNC_ACCESS_READERS.get(getEditorRuntimeOwner(editor))?.() ??
  SYNC_POLICY_READERS.get(getEditorRuntimeOwner(editor))?.()?.access;

const AUTHORED_MARKS_PROPERTY_KEY = 'authored';

const isAllowedFormatMark = (
  entry: unknown,
  allowedKeys: readonly string[]
): boolean => {
  if (typeof entry !== 'object' || entry === null) return false;

  const record = entry as Record<string, unknown>;

  return (
    record.kind === 'format' &&
    typeof record.key === 'string' &&
    allowedKeys.includes(record.key)
  );
};

/**
 * Check whether an uncommitted element property modification only adds, updates,
 * or removes authored `format` marks on `allowedKeys` while leaving every other
 * raw authored member (including context members) unchanged.
 *
 * @internal
 */
export const isAuthoredFormatOnlyPropertyWrite = (
  element: object,
  modification: Readonly<{
    key: string;
    type: string;
    value?: unknown;
    values?: readonly unknown[];
  }>,
  allowedKeys: readonly string[]
): boolean => {
  if (modification.key !== AUTHORED_MARKS_PROPERTY_KEY) return false;

  if (modification.type === 'add' || modification.type === 'remove') {
    return (
      Array.isArray(modification.values) &&
      modification.values.every((entry) =>
        isAllowedFormatMark(entry, allowedKeys)
      )
    );
  }

  const beforeRaw = (element as Record<string, unknown>)[
    AUTHORED_MARKS_PROPERTY_KEY
  ];
  const before = Array.isArray(beforeRaw) ? beforeRaw : [];
  const after =
    modification.type === 'set' && Array.isArray(modification.value)
      ? modification.value
      : modification.type === 'unset'
        ? []
        : null;

  if (after === null) return false;

  const beforeRest = before.filter(
    (entry) => !isAllowedFormatMark(entry, allowedKeys)
  );
  const afterRest = after.filter(
    (entry) => !isAllowedFormatMark(entry, allowedKeys)
  );

  return (
    beforeRest.length === afterRest.length &&
    beforeRest.every((entry, index) => jsonEqual(entry, afterRest[index]))
  );
};

/**
 * Check whether an element carries a pending authored `insert` mark.
 *
 * @internal
 */
export const hasAuthoredPendingInsertion = (element: object): boolean => {
  const raw = (element as Record<string, unknown>)[AUTHORED_MARKS_PROPERTY_KEY];

  if (!Array.isArray(raw)) return false;

  return raw.some(
    (entry) =>
      typeof entry === 'object' &&
      entry !== null &&
      (entry as Record<string, unknown>).kind === 'insert'
  );
};
