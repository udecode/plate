import {
  defineEffect,
  definePlugin,
  ElementApi,
  HistoryPlugin,
  isLensPathPrunedContainer,
  isLensRangeVisible,
  nanoid,
  NodeApi,
  PathApi,
  RangeApi,
  SelectionApi,
  TextApi,
  type Anchor,
  type Descendant,
  type Editor,
  type EditorDocumentValue,
  type EditorEffectHistoryReplayContext,
  type EditorEffectHistoryReplayResult,
  type Location,
  type NamedRootKey,
  type NodeKey,
  type Path,
  type PluginSchemaDeclaration,
  type Range,
  type Value,
} from '../../core';
import {
  type AnchorValue,
  captureHistoryAnchor,
  cloneEditorJsonValue,
  getAnchorRuntimeId,
  getInternalEditorRuntimeOwner,
  isDocumentView,
  isEditorClosingOrDestroyed,
  isEditorLensView,
  isProposeOnlyView,
  isRangeReplacedAsSlice,
  liftAuthoredRange,
  liftAuthoredViewRange,
  MAIN_ROOT_KEY,
  mapHistoryAnchor,
  notifyObservers,
  type ReadonlyAnchor,
  readAuthoredChangeBridge,
  readAuthoredProjectedRoot,
  readAuthoredView,
  readDocumentRange,
  readShownPreview,
  refuseWritePolicy,
  registerEditorTransactionGuard,
  reportEditorLifecycleError,
  resolveStoredAnchor,
  restoreHistoryAnchor,
  type RuntimeAnyEditor,
  withStoredAuthoredRead,
} from '../../facade';
import {
  type AuthoredMoveInfo,
  buildCommentRootStream,
  buildCommentSliceStream,
  type CommentAnchor,
  type CommentAnchorEndpoint,
  type CommentAnchorQuote,
  type CommentAnchors,
  type CommentAnchorSchema,
  type CommentRootStream,
  encodeCommentAnchorFromStream,
  encodeCommentAnchorInChildren,
  isFillElementId,
  mayResolveCommentAnchorIn,
  prepareCommentAnchor,
  readAuthoredMoveInfoInNodes,
  readRangeAttachmentMetadata,
  relocateCommentAnchorWithPlite,
  resolveCommentAnchor,
  resolveElementTargetRange,
} from '../../internal/comments/comment-anchor.internal';
import { valueEqual as isEqual } from '../../internal/utils/valueEqual';
import { readEditorAuthor } from '../../lib/editor/editorUser.internal';
import { createActivePresentationRegistry } from './comment-active-presentations.internal';
import { createCrdtCommentStorage } from './comment-crdt-storage.internal';
import {
  type CommitCommentMutationOptions,
  createExternalCommentSync,
} from './comment-external-sync.internal';
import {
  registerCommentRangeReader,
  unregisterCommentRangeReader,
} from './comment-range-reader.internal';
import {
  COMMENT_MESSAGES_RECORD_SET,
  COMMENT_THREADS_RECORD_SET,
  commentMessagesRecordSet,
  commentThreadsRecordSet,
  computeContentRevision,
} from './comment-records.internal';
import {
  type CommentCreationHistoryTransition,
  type CommentHistoryStep,
  type CommentResolutionHistoryTransition,
  type CommentRuntimeState,
  type CommentStorageAdapter,
  type CommentTransitionContext,
  commitTransition,
  type PendingComposer,
  readAttachedStoredRange,
  type RecordCommentHistoryStep,
  stageTransition,
} from './comment-state-transition.internal';
import {
  type CommentAttachmentChange,
  createCommentThreadIndex,
} from './comment-thread-index.internal';
import { createUnresolvedAnchorIndex } from './comment-unresolved-index.internal';
import {
  admitThreads,
  freezeComment,
  isCommentId,
  isValidChangeTarget,
  normalizeBody,
  ownValue,
  prepareCommentData,
  prepareCommentThread,
  replaceCommentData,
  retainIds,
  rootKeyOf,
  sameIds,
} from './comment-validation.internal';

export type {
  CommentAnchor,
  CommentAnchorEndpoint,
  CommentAnchorQuote,
  CommentAnchors,
  CommentAttachmentChange,
};

/** A JSON value inside comment app data. */
export type CommentDataValue =
  | boolean
  | null
  | number
  | string
  | CommentDataList
  | CommentData;

/** A JSON array inside comment app data. */
export interface CommentDataList extends ReadonlyArray<CommentDataValue> {}

/**
 * App-owned JSON object on a thread or message, such as reactions or the model
 * that wrote it. Plate validates it as JSON, stores it with the record and
 * returns it unchanged; it never reads its keys.
 */
export interface CommentData {
  readonly [key: string]: CommentDataValue;
}

export type CommentMessage = Readonly<{
  body: Value;
  createdAt: string;
  id: string;
  userId: string;
  /** App data of this message. Edits keep it; `setData` changes it. */
  data?: CommentData;
  editedAt?: string;
}>;

/** One authored change member tracked by a change-targeted comment thread. */
export type CommentChangeMember = Readonly<{
  id: string;
  incarnations?: readonly string[];
}>;

/** Semantic target identity; mapped locations are read through `attachment()`. */
export type CommentTarget =
  | Readonly<{ type: 'range' }>
  | Readonly<{
      id: string;
      incarnation?: string;
      members?: readonly CommentChangeMember[];
      type: 'change';
    }>;

export type CommentResolution = Readonly<{
  resolvedAt: string | null;
  userId: string | null;
}> | null;

export type CommentAttachment =
  | Readonly<{
      elementId: string | null;
      quote: string;
      range: Range;
      status: 'attached';
      type: 'range';
    }>
  | Readonly<{ status: 'unavailable'; type: 'range' }>
  | Readonly<{
      /** First pending authored change ID covered by this thread, or `null` when none is pending. */
      activeChangeId: string | null;
      /** Current authored card/group ID holding `activeChangeId`, or `null` when not pending. */
      groupId: string | null;
      /** Primary target change ID stored on the thread. */
      id: string;
      incarnation?: string;
      /** Pending `(changeId, range)` placements across tracked members (empty when not pending or under preview). */
      locations: ReadonlyArray<Readonly<{ changeId: string; range: Range }>>;
      members?: readonly CommentChangeMember[];
      /** Stored ranges of pending tracked members (empty when not pending, absent, or under preview). */
      ranges: readonly Range[];
      /** Aggregated review outcome across the target's incarnation or members. */
      status: CommentChangeTargetStatus;
      type: 'change';
    }>;

/** JSON-compatible thread data. Timestamps use ISO 8601 strings. */
export type CommentThread = Readonly<{
  createdAt: string;
  excerpt: string;
  id: string;
  messages: readonly CommentMessage[];
  resolution: CommentResolution;
  target: CommentTarget;
  userId: string;
  /** App data of the thread. Replies, edits and resolution keep it. */
  data?: CommentData;
  /** Optional server-assigned monotonic version for `applyRemote` reconciliation. */
  version?: number;
}>;

const SKIPPABLE_HISTORY_REJECTION_CODES = new Set([
  'invalid',
  'stale',
  'thread-exists',
  'thread-missing',
]);

const commentCreationHistoryEffect =
  defineEffect<CommentCreationHistoryTransition>({
    history: 'session',
    invert: ({ previous, value, ...transition }) => ({
      ...transition,
      previous: value,
      value: previous,
    }),
    key: 'comments.creation',
    map: (transition, changes) => {
      if (!transition.attachment) return transition;
      const attachment = mapHistoryAnchor(transition.attachment, changes);

      if (attachment === transition.attachment) return transition;

      return Object.freeze({
        ...transition,
        attachment,
      });
    },
  });

const commentResolutionHistoryEffect =
  defineEffect<CommentResolutionHistoryTransition>({
    history: 'session',
    invert: ({ direction, previous, threadId, value }) => ({
      direction: direction === 'undo' ? 'redo' : 'undo',
      previous: value,
      threadId,
      value: previous,
    }),
    key: 'comments.resolution',
  });

export type PendingComment = Readonly<{ excerpt: string; id: string }>;

/**
 * Thread rows from the app's own tables and durable quote-verified anchors
 * saved beside the document. Ordinary reload starts fresh undo.
 */
export type SavedComments = Readonly<{
  anchors: CommentAnchors;
  threads: readonly CommentThread[];
}>;

/**
 * A saved row the last load dropped, or a saved anchor with no loaded thread.
 * An `orphan-anchor` keeps mapping and saving until its thread loads or the
 * app calls `discardOrphan`.
 */
export type CommentsLoadIssue = Readonly<{
  code:
    | 'duplicate-thread'
    | 'invalid-anchor'
    | 'invalid-thread'
    | 'orphan-anchor';
  id: string | null;
}>;

/** Target accepted when creating a comment thread. */
export type CreateCommentThreadTarget =
  | Readonly<{ range?: Range; type: 'range' }>
  | Readonly<{
      id: string;
      occurrence?: number;
      projection?: 'accepted' | 'proposed' | 'stored';
      quote?: string;
      root?: NamedRootKey;
      type: 'element';
    }>
  | Readonly<{
      id: string;
      incarnation?: string;
      members?: readonly CommentChangeMember[];
      type: 'change';
    }>;

/** History policy for comment creation, resolve, and reopen: `'record'` (default) or `'skip'`. */
export type CommentHistoryMode = 'record' | 'skip';

export type CreateCommentThreadInput = Readonly<{
  body: Value;
  /** App data for the new thread; its first message gets none. */
  data?: CommentData;
  excerpt?: string;
  /** Whether thread creation joins session undo. Defaults to the plugin's `history` setting (`'record'`). */
  history?: CommentHistoryMode;
  id?: string;
  /** Optional caller cancellation signal for queued or in-flight `mutate`. */
  signal?: AbortSignal;
  target: CreateCommentThreadTarget;
}>;

/** Optional per-call controls accepted by async comment mutations. */
export type CommentMutationOptions = Readonly<{
  signal?: AbortSignal;
}>;

/** Optional per-call controls accepted by `api.create`. */
export type CommentCreateOptions = CommentMutationOptions &
  Readonly<{
    /** Whether thread creation joins session undo. Defaults to the plugin's `history` setting (`'record'`). */
    history?: CommentHistoryMode;
  }>;

export type CommentOperation =
  | 'createThread'
  | 'reply'
  | 'edit'
  | 'resolve'
  | 'reopen'
  | 'removeMessage'
  | 'removeThread'
  | 'setData';

export type CommentMutationRequest = Readonly<{
  /** Resolved author ID of the view performing the mutation. */
  actorId: string;
  /** Durable anchor a create saves, when attached. */
  anchor?: CommentAnchor;
  mutationId: string;
  operation: CommentOperation;
  previous: CommentThread | null;
  proposed: CommentThread | null;
  /** Optional cancellation signal forwarded from the mutation call. */
  signal?: AbortSignal;
}>;

export type CommentMutationDecision =
  | Readonly<{
      status: 'commit';
      thread: CommentThread | null;
      version?: number;
    }>
  | Readonly<{ code?: string; status: 'reject' }>;

/** Aggregated authored outcome of a change-targeted comment thread. */
export type CommentChangeTargetStatus =
  | 'accepted'
  | 'contested'
  | 'deleted'
  | 'pending'
  | 'rejected'
  | 'unavailable';

const assertTextRange = (reader: Editor, range: Range | null) => {
  if (!range) throw new Error('Invalid comment range');
  const root = SelectionApi.root(range);
  const viewRoot = reader.read.view.root();
  const children =
    root === viewRoot
      ? reader.read.children()
      : root !== undefined
        ? reader.read.root(root)
        : null;
  if (!children) throw new Error('Invalid comment range');
  for (const point of [range.anchor, range.focus]) {
    const node = NodeApi.getIf({ children, type: '' }, point.path);
    if (!TextApi.isText(node) || point.offset > node.text.length) {
      throw new Error('Invalid comment range');
    }
  }
  return range;
};

const commandRange = (view: Editor, value: Range) =>
  assertTextRange(
    view,
    readDocumentRange(value, { view: view.read.view.root() })
  );

/**
 * Encode a live range in `editor` into a durable `CommentAnchor` stamped with
 * the current stored document revision, or `null` when the editor is destroyed,
 * the range is invalid or empty, or it lies outside a root-scoped view.
 */
export const encodeCommentAnchor = (
  editor: Editor,
  range: Range
): CommentAnchor | null => {
  if (isEditorClosingOrDestroyed(editor)) return null;
  let viewRange: Range;
  try {
    viewRange = commandRange(editor, range);
  } catch {
    return null;
  }
  const viewRoot = editor.read.view.root();
  if (viewRoot !== undefined && SelectionApi.root(viewRange) !== viewRoot) {
    return null;
  }
  const storedRange = liftAuthoredViewRange(editor, viewRange);
  if (!storedRange) return null;
  const root = SelectionApi.root(storedRange);
  const schema: CommentAnchorSchema = {
    isInline: (element) => editor.read.schema.isInline(element),
    isOpaqueUnknown: (element) =>
      editor.read.schema.element(element.type) === null &&
      editor.read.schema.isAtom(element),
    isVoid: (element) => editor.read.schema.isVoid(element),
  };
  return withStoredAuthoredRead(editor, () => {
    const children =
      root === viewRoot
        ? editor.read.children()
        : root !== undefined &&
            editor.read.roots().some((entry) => entry.root === root)
          ? editor.read.root(root)
          : null;
    if (!children) return null;
    const stream = buildCommentRootStream(children, schema);
    const commentsPlugin = editor.plugin(BaseCommentsPlugin);
    const revision =
      commentsPlugin.installed && commentsPlugin.store.get('storage') === 'crdt'
        ? computeContentRevision(editor)
        : editor.read.revision();
    return encodeCommentAnchorFromStream(stream, storedRange, {
      revision,
      root,
    });
  });
};

const resolveChangeTarget = (
  view: Editor,
  target: Extract<CommentTarget, { type: 'change' }>,
  ignorePreview = false
): Extract<CommentAttachment, { type: 'change' }> => {
  const bridge = readAuthoredChangeBridge(view);
  const baseTarget = {
    id: target.id,
    ...(target.incarnation !== undefined
      ? { incarnation: target.incarnation }
      : {}),
    ...(target.members !== undefined ? { members: target.members } : {}),
    type: 'change' as const,
  };

  if (!bridge) {
    return Object.freeze({
      ...baseTarget,
      activeChangeId: null,
      groupId: null,
      locations: Object.freeze([]),
      ranges: Object.freeze([]),
      status: 'unavailable' as const,
    });
  }

  const members =
    target.members && target.members.length > 0
      ? target.members
      : [
          {
            id: target.id,
            ...(target.incarnation !== undefined
              ? { incarnations: [target.incarnation] }
              : {}),
          },
        ];

  let activeChangeId: string | null = null;
  let hasAccepted = false;
  let hasContested = false;
  let hasPending = false;
  let hasRejected = false;
  const isPreview =
    !ignorePreview && readAuthoredView(view)?.preview !== undefined;
  const collectedRanges: Range[] = [];
  const collectedLocations: Array<
    Readonly<{ changeId: string; range: Range }>
  > = [];

  for (const member of members) {
    const incarnations =
      member.incarnations && member.incarnations.length > 0
        ? member.incarnations
        : [undefined];

    for (const incarnation of incarnations) {
      const outcome = bridge.outcome(member.id, incarnation);

      if (outcome === 'pending') {
        hasPending = true;
        activeChangeId ??= member.id;
        if (!isPreview) {
          const memberRanges = bridge.change(member.id, incarnation)?.ranges;
          if (memberRanges) {
            for (const candidate of memberRanges) {
              if (
                !collectedRanges.some((existing) =>
                  RangeApi.equals(existing, candidate)
                )
              ) {
                collectedRanges.push(candidate);
                collectedLocations.push(
                  Object.freeze({ changeId: member.id, range: candidate })
                );
              }
            }
          }
        }
      } else if (outcome === 'contested') {
        hasContested = true;
      } else if (outcome === 'accepted') {
        hasAccepted = true;
      } else if (outcome === 'rejected') {
        hasRejected = true;
      }
    }
  }

  const status: CommentChangeTargetStatus = hasPending
    ? 'pending'
    : hasContested || (hasAccepted && hasRejected)
      ? 'contested'
      : hasAccepted
        ? 'accepted'
        : hasRejected
          ? 'rejected'
          : 'deleted';
  const groupId = activeChangeId
    ? (bridge.groupOf(activeChangeId)?.id ?? null)
    : null;
  const ranges = Object.freeze(collectedRanges);
  const locations = Object.freeze(collectedLocations);

  return Object.freeze({
    ...baseTarget,
    activeChangeId,
    groupId,
    locations,
    ranges,
    status,
  });
};

/** Machine-readable reason why a comment mutation returned `{ status: 'invalid' }`. */
export type CommentInvalidReason =
  | 'ambiguous-quote'
  | 'anchor-unavailable'
  | 'document-view'
  | 'duplicate-id'
  | 'element-not-found'
  | 'empty-body'
  | 'empty-range'
  | 'invalid-data'
  | 'invalid-id'
  | 'invalid-occurrence'
  | 'invalid-projection'
  | 'invalid-range'
  | 'invalid-target'
  | 'message-not-found'
  | 'no-pending-comment'
  | 'not-resolved'
  | 'occurrence-out-of-range'
  | 'quote-not-found'
  | 'root-not-found'
  | 'thread-not-found'
  | 'thread-resolved'
  | 'wrong-root';

export type CommentMutationResult<T = undefined> =
  | Readonly<{ status: 'applied'; value: T }>
  | Readonly<{ status: 'aborted' }>
  | Readonly<{ reason: CommentInvalidReason; status: 'invalid' }>
  | Readonly<{ code?: string; status: 'rejected' }>
  | Readonly<{ status: 'stale' }>;

/** One thread upsert delivered to `applyRemote`. */
export type CommentRemoteUpsert = Readonly<{
  anchor?: CommentAnchor;
  mutationId?: string;
  thread: CommentThread;
}>;

/** One thread deletion delivered to `applyRemote`. */
export type CommentRemoteDelete = Readonly<{
  id: string;
  mutationId?: string;
  version?: number;
}>;

/** Incremental remote sync payload accepted by `applyRemote`. */
export type CommentRemoteUpdate = Readonly<{
  deletes?: readonly CommentRemoteDelete[];
  upserts?: readonly CommentRemoteUpsert[];
}>;

export type CommentsSnapshot = Readonly<{
  /** Rows the last load dropped, and one `orphan-anchor` per current orphan. */
  issues: readonly CommentsLoadIssue[];
  pending: PendingComment | null;
  threadIds: readonly string[];
  visibleThreadIds: readonly string[];
}>;

/** Semantic record changes. Document mapping uses subscribeAttachments instead. */
export type CommentsChange = Readonly<{
  ids: readonly string[];
}>;

/** Storage backend for `BaseCommentsPlugin`: `'external'` (default) or `'crdt'` (document CRDT records). */
export type CommentStorageMode = 'crdt' | 'external';

export type CommentsPluginState = {
  /** Default history policy for local thread creation: `'record'` (default) or `'skip'`. */
  history: CommentHistoryMode;
  /** Loaded once, before mount, against the matching initial document. */
  initialComments: SavedComments | null;
  /** Authorize and persist before publication. Throws preserve the previous state. */
  mutate: (
    request: CommentMutationRequest
  ) => CommentMutationDecision | Promise<CommentMutationDecision>;
  /** `'external'` (default) keeps app-owned storage; `'crdt'` backs comments with document CRDT records for native sync. */
  storage: CommentStorageMode;
};

/** Per-presentation comment interaction state owned by `BaseCommentsPlugin`. */
export type CommentsPluginViewState = Readonly<{
  activeIds: readonly string[];
}>;

const EMPTY_IDS: readonly string[] = Object.freeze([]);

const defaultMutate: CommentsPluginState['mutate'] = ({ proposed }) => ({
  status: 'commit',
  thread: proposed,
});

const initialState: CommentsPluginState = {
  history: 'record',
  initialComments: null,
  mutate: defaultMutate,
  storage: 'external',
};

/**
 * Owns comment records and their native range lifetime for one editor.
 * Load `initialComments` from the app's thread rows and quote-verified
 * `CommentAnchor` records, and save `api.anchors()` alongside the document,
 * or opt into `storage: 'crdt'` to store and sync threads, messages, resolve
 * state, and quote-verified anchors natively in document CRDT records.
 * Successful local thread creation, resolve, and reopen transitions join
 * session undo after durable commit, except when `history: 'skip'`, through a
 * read-only view, or on a `propose-only` view.
 */
export const BaseCommentsPlugin = definePlugin('comments', {
  effectTypes: [commentCreationHistoryEffect, commentResolutionHistoryEffect],
  initialState,
  initialViewState: (): CommentsPluginViewState => ({
    activeIds: EMPTY_IDS,
  }),
  schema: ({ initialState: state }): PluginSchemaDeclaration =>
    state.storage === 'crdt'
      ? {
          records: {
            [COMMENT_THREADS_RECORD_SET]: commentThreadsRecordSet,
            [COMMENT_MESSAGES_RECORD_SET]: commentMessagesRecordSet,
          },
        }
      : { records: {} },
}).extend(({ editor, store }) => {
  const runtimeOwner = getInternalEditorRuntimeOwner(editor);
  const isCrdtStorage = store.get('storage') === 'crdt';
  const state: CommentRuntimeState = {
    anchors: new Map(),
    composer: null,
    destroyed: false,
    generations: new Map(),
    lastEncodedAnchors: new Map(),
    lastLiveRanges: new Map(),
    orphans: new Map(),
    queues: new Map(),
    snapshot: Object.freeze({
      issues: Object.freeze([]),
      pending: null,
      threadIds: Object.freeze([]),
      visibleThreadIds: Object.freeze([]),
    }),
    threads: new Map(),
    trackedAnchorIds: new WeakMap(),
    unresolvedAnchors: createUnresolvedAnchorIndex(),
  };
  const {
    anchors,
    generations,
    lastEncodedAnchors,
    lastLiveRanges,
    orphans,
    queues,
    threads,
    trackedAnchorIds,
    unresolvedAnchors,
  } = state;
  let stopCommitSubscription: (() => void) | null = null;
  let stopTransactionGuard: (() => void) | null = null;
  let pendingBeforeDocument: Readonly<{
    before: EditorDocumentValue;
    version: number;
  }> | null = null;
  const rangesAwaitingMutate = new Map<string, Anchor<Range>>();
  let sourcesByRoot = new Map<
    Anchor<Range>['root'],
    Array<{ anchor: Anchor<Range>; id: string }>
  >();
  let anchorIds = new Map<ReadonlyAnchor<AnchorValue>, string>();
  let sourceOrder = new Map<string, number>();
  const submitHolds = new Map<Anchor<Range>, number>();

  const schemaOf = (view: Editor): CommentAnchorSchema => ({
    isInline: (element) => view.read.schema.isInline(element),
    isOpaqueUnknown: (element) =>
      view.read.schema.element(element.type) === null &&
      view.read.schema.isAtom(element),
    isVoid: (element) => view.read.schema.isVoid(element),
  });

  let storage: CommentStorageAdapter;
  const storedRevision = () => storage.storedRevision();

  const storedRootChildren = (root: NamedRootKey | undefined) => {
    if (root === undefined) return editor.read.children();
    const exists = editor.read.roots().some((entry) => entry.root === root);
    return exists ? editor.read.root(root) : null;
  };

  const getRootStream = (
    root: NamedRootKey | undefined,
    cache?: Map<string, CommentRootStream | null>
  ): CommentRootStream | null => {
    const key = rootKeyOf(root);
    if (cache?.has(key)) return cache.get(key) ?? null;

    const children = withStoredAuthoredRead(editor, () =>
      storedRootChildren(root)
    );
    const stream = children
      ? buildCommentRootStream(children, schemaOf(editor))
      : null;

    cache?.set(key, stream);

    return stream;
  };

  const encodeStoredRange = (
    range: Range,
    revision: string,
    cache?: Map<string, CommentRootStream | null>
  ): CommentAnchor | null => {
    const root = SelectionApi.root(range);
    const stream = getRootStream(root, cache);

    return stream
      ? encodeCommentAnchorFromStream(stream, range, { revision, root })
      : null;
  };

  const resolveAnchorPayload = (
    rawAnchor: CommentAnchor,
    options: Readonly<{
      allowFuzzy?: boolean;
      allowTier3: boolean;
      currentRevision?: string;
      restrictToElementId?: string;
      stream?: CommentRootStream | null;
      streamCache?: Map<string, CommentRootStream | null>;
    }>
  ): Readonly<{ encoded: CommentAnchor; range: Range }> | null => {
    const stream =
      options.stream !== undefined
        ? options.stream
        : getRootStream(rawAnchor.root, options.streamCache);

    const encodeResolved = (range: Range): CommentAnchor => {
      if (stream && options.currentRevision !== undefined) {
        return (
          encodeCommentAnchorFromStream(stream, range, {
            revision: options.currentRevision,
            root: rawAnchor.root,
          }) ?? rawAnchor
        );
      }
      return (
        encodeLiveRange(
          range,
          () => options.currentRevision ?? storedRevision()
        ) ?? rawAnchor
      );
    };

    if (options.restrictToElementId) {
      const twinResolved = withStoredAuthoredRead(editor, () =>
        relocateCommentAnchorWithPlite(editor, rawAnchor, {
          maxErrorRatio: options.allowFuzzy ? 0.2 : 0,
          restrictToElementId: options.restrictToElementId,
          root: rawAnchor.root,
        })
      );
      if (twinResolved) {
        return {
          encoded: encodeResolved(twinResolved.range),
          range: twinResolved.range,
        };
      }
    }

    const exact = stream
      ? resolveCommentAnchor(stream, rawAnchor, {
          allowTier3: options.allowTier3,
          currentRevision: options.currentRevision,
          root: rawAnchor.root,
        })
      : null;
    if (exact) {
      return { encoded: encodeResolved(exact.range), range: exact.range };
    }

    if (options.allowFuzzy && options.allowTier3) {
      const fuzzy = withStoredAuthoredRead(editor, () =>
        relocateCommentAnchorWithPlite(editor, rawAnchor, {
          maxErrorRatio: 0.2,
          requireContextMatch: true,
          root: rawAnchor.root,
        })
      );
      if (fuzzy) {
        return { encoded: encodeResolved(fuzzy.range), range: fuzzy.range };
      }
    }

    return null;
  };

  // Fill IDs only resolve at Tier 1 under a matching revision, so other anchors skip the whole-document content hash.
  const encodeLiveRange = (
    range: Range,
    readRevision: () => string = storedRevision
  ): CommentAnchor | null => {
    const root = SelectionApi.root(range);
    const encoded = withStoredAuthoredRead(editor, () => {
      const children = storedRootChildren(root);
      return children
        ? encodeCommentAnchorInChildren(children, range, schemaOf(editor), {
            root,
          })
        : null;
    });
    if (
      !encoded ||
      (!isFillElementId(encoded.start.elementId) &&
        !isFillElementId(encoded.end.elementId))
    ) {
      return encoded;
    }
    return Object.freeze({ ...encoded, revision: readRevision() });
  };

  const releaseIfUnheld = (id: string, anchor: Anchor<Range> | undefined) => {
    if (
      !state.destroyed &&
      anchor &&
      anchors.get(id) !== anchor &&
      orphans.get(id) !== anchor &&
      state.composer?.anchor !== anchor &&
      !submitHolds.has(anchor)
    ) {
      anchor.release();
    }
  };
  const hold = (anchor: Anchor<Range> | undefined) => {
    if (anchor) submitHolds.set(anchor, (submitHolds.get(anchor) ?? 0) + 1);
  };
  const unhold = (id: string, anchor: Anchor<Range> | undefined) => {
    if (!anchor) return;
    const held = (submitHolds.get(anchor) ?? 0) - 1;
    if (held > 0) submitHolds.set(anchor, held);
    else submitHolds.delete(anchor);
    releaseIfUnheld(id, anchor);
  };
  const trackLiveRange = (id: string, anchor: Anchor<Range>) => {
    trackedAnchorIds.set(anchor, id);
    const range = withStoredAuthoredRead(editor, () =>
      resolveStoredAnchor(anchor)
    );
    if (range) lastLiveRanges.set(id, range);
    else lastLiveRanges.delete(id);
  };
  const setOrphan = (id: string, anchor: Anchor<Range>) => {
    const displaced = orphans.get(id);
    orphans.set(id, anchor);
    trackLiveRange(id, anchor);
    releaseIfUnheld(id, displaced);
  };
  const dropComposer = () => {
    const dropped = state.composer;
    state.composer = null;
    if (dropped) releaseIfUnheld(dropped.id, dropped.anchor);
  };

  const deleteUnresolvedAnchor = (id: string) => unresolvedAnchors.delete(id);
  const setUnresolvedAnchor = (id: string, anchor: CommentAnchor) =>
    unresolvedAnchors.set(id, anchor);

  const hasAttachedLiveAnchor = (anchor: Anchor<Range> | undefined) => {
    if (!anchor) return false;
    return withStoredAuthoredRead(editor, () => {
      const resolved = resolveStoredAnchor(anchor);
      return Boolean(resolved && !editor.read.ranges.isEmpty(resolved));
    });
  };

  const threadListeners = new Map<string, Set<() => void>>();
  const snapshotListeners = new Set<() => void>();
  const dataListeners = new Set<(change: CommentsChange) => void>();
  const anchorListeners = new Set<() => void>();
  let lastNotifiedSnapshot = state.snapshot;
  let savedAnchorTokens = new Map<string, Anchor<Range> | CommentAnchor>();
  let loadIssues: readonly CommentsLoadIssue[] = [];
  let announcedOrphanIds: readonly string[] = [];

  const deliver = <TArgs extends unknown[]>(
    listeners: ReadonlySet<(...args: TArgs) => void>,
    phase: 'commit-listener' | 'snapshot-listener',
    ...args: TArgs
  ) => {
    notifyObservers(
      editor,
      listeners,
      phase,
      (listener) => listener(...args),
      'comments'
    );
  };

  const isPageView = (view: Editor) => view.read.view.root() === undefined;
  const textIn = (
    view: { read: { ranges: { isEmpty: (range: Range) => boolean } } },
    range: Range | null
  ) => (range && !view.read.ranges.isEmpty(range) ? range : null);
  const projectAuthoredMoveRange = (
    view: Editor,
    anchor: Anchor<Range>
  ): Range | null => {
    const preview = readShownPreview(view);
    if (!preview) return null;
    const storedRange = withStoredAuthoredRead(editor, () =>
      resolveStoredAnchor(anchor)
    );
    if (!storedRange) return null;
    const hiddenMoveKind = preview === 'proposed' ? 'delete' : 'insert';
    const storedChildren = withStoredAuthoredRead(editor, () =>
      storedRootChildren(anchor.root)
    );
    if (!storedChildren) return null;
    const moveInfo = readAuthoredMoveInfoInNodes(
      storedChildren,
      storedRange,
      schemaOf(editor)
    );
    if (!moveInfo || moveInfo.kind !== hiddenMoveKind) return null;
    const storedAnchor = encodeCommentAnchorInChildren(
      storedChildren,
      storedRange,
      schemaOf(editor),
      { root: anchor.root }
    );
    if (!storedAnchor) return null;
    const singleBlock =
      storedAnchor.start.elementId === storedAnchor.end.elementId;
    const targetId =
      moveInfo.kind === 'insert'
        ? (moveInfo.asElementId ?? undefined)
        : isFillElementId(storedAnchor.start.elementId)
          ? undefined
          : storedAnchor.start.elementId;
    const relocated = relocateCommentAnchorWithPlite(view, storedAnchor, {
      maxErrorRatio: 0.2,
      restrictToElementId: singleBlock ? targetId : undefined,
      root: anchor.root,
    });
    return relocated?.range ?? null;
  };
  const rangeIn = (view: Editor, anchor: Anchor<Range>) => {
    if (anchor.root !== view.read.view.root() && !isPageView(view)) {
      return null;
    }
    const resolved = anchor.resolve(view);
    if (resolved && !view.read.ranges.isEmpty(resolved)) {
      return resolved;
    }
    return projectAuthoredMoveRange(view, anchor) ?? resolved;
  };
  const resolveIn = (view: Editor, anchor: Anchor<Range>) =>
    textIn(view, rangeIn(view, anchor));
  const threadIndex = createCommentThreadIndex({
    anchors,
    editor,
    getAnchorIds: () => anchorIds,
    getSourceOrder: () => sourceOrder,
    getSourcesByRoot: () => sourcesByRoot,
    isDestroyed: () => state.destroyed,
    isResolved: (id) => Boolean(threads.get(id)?.resolution),
    rangeIn,
    textIn,
  });
  const refreshViews = (ids?: readonly string[]) =>
    threadIndex.refreshViews(ids);
  const refreshIds = (ids: readonly string[]) => threadIndex.refreshIds(ids);

  const notifyThreads = (ids: readonly string[]) => {
    ids.forEach((id) => {
      const listeners = threadListeners.get(id);
      if (listeners) deliver(listeners, 'snapshot-listener');
    });
    if (ids.length) {
      const change = Object.freeze({ ids: Object.freeze([...ids]) });
      deliver(dataListeners, 'snapshot-listener', change);
    }
  };

  const orphanIdsNow = (): string[] => {
    const ids = new Set<string>(orphans.keys());
    unresolvedAnchors.forEach((_anchor, id) => {
      if (!threads.has(id)) ids.add(id);
    });
    return [...ids];
  };

  const anchorsToSave = (): Map<string, Anchor<Range> | CommentAnchor> => {
    const saved = new Map<string, Anchor<Range> | CommentAnchor>();
    unresolvedAnchors.forEach((rawAnchor, id) => {
      saved.set(id, rawAnchor);
    });
    orphans.forEach((anchor, id) => saved.set(id, anchor));
    rangesAwaitingMutate.forEach((anchor, id) => saved.set(id, anchor));
    anchors.forEach((anchor, id) => saved.set(id, anchor));
    return saved;
  };

  const snapshotOrphanIdsOf = (snapshot: CommentsSnapshot): string[] => {
    const ids: string[] = [];
    for (const issue of snapshot.issues) {
      if (issue.code === 'orphan-anchor' && issue.id !== null) {
        ids.push(issue.id);
      }
    }
    return ids;
  };

  const currentIssues = () =>
    Object.freeze([
      ...loadIssues,
      ...orphanIdsNow().map((id) => ({
        code: 'orphan-anchor' as const,
        id,
      })),
    ]);
  const notifySnapshotIfChanged = () => {
    if (state.destroyed || state.snapshot === lastNotifiedSnapshot) return;
    lastNotifiedSnapshot = state.snapshot;
    deliver(snapshotListeners, 'snapshot-listener');
  };
  const refreshIssues = () => {
    if (!sameIds(orphanIdsNow(), snapshotOrphanIdsOf(state.snapshot))) {
      state.snapshot = Object.freeze({
        ...state.snapshot,
        issues: currentIssues(),
      });
      notifySnapshotIfChanged();
    }
  };
  const announceAnchors = () => {
    if (state.destroyed) return;
    refreshIssues();
    const currentOrphanIds = snapshotOrphanIdsOf(state.snapshot);
    const next = anchorsToSave();
    if (
      sameIds(currentOrphanIds, announcedOrphanIds) &&
      next.size === savedAnchorTokens.size &&
      [...next].every(([id, token]) => savedAnchorTokens.get(id) === token)
    ) {
      return;
    }
    announcedOrphanIds = currentOrphanIds;
    savedAnchorTokens = next;
    deliver(anchorListeners, 'snapshot-listener');
  };
  const publish = (changes: { threads?: readonly string[] } = {}) => {
    refreshIssues();
    notifySnapshotIfChanged();
    if (changes.threads) notifyThreads(changes.threads);
    announceAnchors();
  };

  let maskedSnapshot: Readonly<{
    masked: CommentsSnapshot;
    source: CommentsSnapshot;
  }> | null = null;
  const documentViewSnapshot = (): CommentsSnapshot => {
    if (state.snapshot.pending === null) return state.snapshot;
    if (maskedSnapshot?.source !== state.snapshot) {
      maskedSnapshot = {
        masked: Object.freeze({ ...state.snapshot, pending: null }),
        source: state.snapshot,
      };
    }
    return maskedSnapshot.masked;
  };
  const activePresentations = createActivePresentationRegistry({
    emptyIds: EMPTY_IDS,
    isDestroyed: () => state.destroyed,
    isThreadActive: (id) => {
      const thread = threads.get(id);
      return Boolean(thread && !thread.resolution);
    },
    refreshIds: (ids, presentation) =>
      threadIndex.refreshIds(ids, presentation),
  });
  const { activeIdsOf, pruneActiveId, setActiveFor } = activePresentations;
  const storedText = (anchor: Anchor<Range>) =>
    withStoredAuthoredRead(editor, () =>
      textIn(editor, resolveStoredAnchor(anchor))
    );
  const syncSource = () => {
    sourcesByRoot = new Map();
    anchorIds = new Map();
    anchors.forEach((anchor, id) => {
      anchorIds.set(anchor, id);
      if (trackedAnchorIds.get(anchor) !== id) {
        trackLiveRange(id, anchor);
      }
      const group = sourcesByRoot.get(anchor.root) ?? [];
      group.push({ anchor, id });
      sourcesByRoot.set(anchor.root, group);
    });
    for (const id of [...lastLiveRanges.keys()]) {
      if (!anchors.has(id) && !orphans.has(id)) {
        lastLiveRanges.delete(id);
      }
    }
    sourceOrder = new Map([...anchors.keys()].map((id, index) => [id, index]));
    threadIndex.invalidateSources();
  };
  const anchorAt = (range: Range) =>
    withStoredAuthoredRead(editor, () =>
      editor.anchor(range, { association: 'inward', deletion: 'nearest' })
    );

  const ensureCommitSubscription = () => {
    if (state.destroyed || stopCommitSubscription) {
      return;
    }
    stopTransactionGuard = registerEditorTransactionGuard(
      editor,
      ({ before, commit }) => {
        if (state.destroyed) {
          return undefined;
        }
        const onOwnRecordCommitted = storage.observeOwnRecordGuard?.(commit);
        let captureBefore = false;
        if (anchors.size > 0 || orphans.size > 0) {
          const isSnapshot = commit.tags.includes('collaboration-snapshot');
          let needsNamedRootBefore = false;
          if (!isSnapshot && commit.changed.hasAny('document')) {
            for (const anchor of anchors.values()) {
              if (
                anchor.root !== undefined &&
                commit.changed.has('document', anchor.root)
              ) {
                needsNamedRootBefore = true;
                break;
              }
            }
            if (!needsNamedRootBefore) {
              for (const anchor of orphans.values()) {
                if (
                  anchor.root !== undefined &&
                  commit.changed.has('document', anchor.root)
                ) {
                  needsNamedRootBefore = true;
                  break;
                }
              }
            }
          }
          captureBefore = isSnapshot || needsNamedRootBefore;
        }
        if (!onOwnRecordCommitted && !captureBefore) {
          return undefined;
        }
        return () => {
          onOwnRecordCommitted?.();
          if (captureBefore) {
            pendingBeforeDocument = { before, version: commit.version };
          }
        };
      }
    );
    stopCommitSubscription = editor.subscribeCommit((commit) => {
      const beforeDocument =
        pendingBeforeDocument?.version === commit.version
          ? pendingBeforeDocument.before
          : null;
      if (
        pendingBeforeDocument &&
        pendingBeforeDocument.version <= commit.version
      ) {
        pendingBeforeDocument = null;
      }
      if (state.destroyed) return;
      const isOwnRecordWrite = storage.consumeOwnRecordWrite?.(commit) ?? false;
      const isSnapshotCommit = commit.tags.includes('collaboration-snapshot');
      const isReplaceCommit = commit.changed.hasAny('replace');
      const hasRecordDeltas =
        storage.hasCommitDeltas?.(
          commit,
          isOwnRecordWrite,
          isSnapshotCommit,
          isReplaceCommit
        ) ?? false;

      if (
        !hasRecordDeltas &&
        unresolvedAnchors.size() === 0 &&
        anchors.size === 0 &&
        orphans.size === 0
      ) {
        return;
      }

      // Plite carries a `nearest` anchor onto the content of an atomic
      // replacement, even when the anchored text was only part of what was
      // replaced, so those threads re-resolve their quote like on a snapshot.
      // Whole-document replacements that insert new blocks and remove old
      // blocks also collapse live anchors onto boundaries and re-verify quotes.
      // Likewise, when a `#24` authored move settles (`decide('accept')` or
      // `decide('reject')`), the removed side collapses its anchor while the
      // paired twin survives.
      const replacedSliceIds = new Set<string>();
      const movedAuthoredIds = new Map<string, AuthoredMoveInfo>();
      if (!isSnapshotCommit && commit.changed.hasAny('document')) {
        const insertedRootCache = new Map<string, boolean>();
        const hasInsertedNodesInRoot = (root: NamedRootKey | undefined) => {
          const key = rootKeyOf(root);
          const cached = insertedRootCache.get(key);
          if (cached !== undefined) return cached;
          const found = withStoredAuthoredRead(editor, () => {
            for (const nodeKey of commit.changed.nodeKeys('presence', root)) {
              if (editor.read.nodes.get(nodeKey)) return true;
            }
            return false;
          });
          insertedRootCache.set(key, found);
          return found;
        };

        for (const changedAnchor of commit.changed.anchors()) {
          const id = trackedAnchorIds.get(changedAnchor);
          const preRange = id === undefined ? null : lastLiveRanges.get(id);
          if (!id || !preRange || RangeApi.isCollapsed(preRange)) continue;
          const { root } = changedAnchor;
          const before =
            root === undefined
              ? { children: commit.before.children }
              : beforeDocument;
          if (
            before &&
            isRangeReplacedAsSlice(commit.changes, before, preRange, root)
          ) {
            replacedSliceIds.add(id);
            continue;
          }
          const isLiveThreadAnchor = anchors.get(id) === changedAnchor;
          const liveAnchor = isLiveThreadAnchor
            ? anchors.get(id)
            : orphans.get(id) === changedAnchor
              ? orphans.get(id)
              : undefined;
          if (!liveAnchor) continue;
          const mappedRange = withStoredAuthoredRead(editor, () =>
            resolveStoredAnchor(liveAnchor)
          );
          const collapsed =
            !mappedRange ||
            withStoredAuthoredRead(editor, () =>
              editor.read.ranges.isEmpty(mappedRange)
            );
          if (!collapsed) continue;
          let handledAsMove = false;
          if (before) {
            const beforeNodes =
              root === undefined
                ? before.children
                : before.roots && Object.hasOwn(before.roots, root)
                  ? before.roots[root]
                  : undefined;
            const moveInfo = beforeNodes
              ? readAuthoredMoveInfoInNodes(
                  beforeNodes,
                  preRange,
                  schemaOf(editor)
                )
              : null;
            if (moveInfo) {
              movedAuthoredIds.set(id, moveInfo);
              handledAsMove = true;
            }
          }
          if (
            !handledAsMove &&
            isLiveThreadAnchor &&
            hasInsertedNodesInRoot(root)
          ) {
            replacedSliceIds.add(id);
          }
        }
      }

      const snapshotDetachedIds = new Set<string>();
      const reverifiedLiveIds = new Set<string>();
      if (
        isSnapshotCommit ||
        replacedSliceIds.size > 0 ||
        movedAuthoredIds.size > 0 ||
        unresolvedAnchors.size() > 0
      ) {
        const isHydration =
          commit.changed.hasAny('replace') || isSnapshotCommit;
        const placedRoots = new Set<string>(commit.changed.rootPlacements());
        const streamCache = new Map<string, CommentRootStream | null>();
        const beforeStreamCache = new Map<string, CommentRootStream | null>();
        const sliceStreamCache = new Map<string, CommentRootStream | null>();
        let cachedRevision: string | undefined;
        const readRevision = () => {
          cachedRevision ??= storedRevision();
          return cachedRevision;
        };
        const getBeforeRootStream = (root: NamedRootKey | undefined) => {
          const key = rootKeyOf(root);
          const cached = beforeStreamCache.get(key);
          if (cached !== undefined) return cached;
          const nodes =
            root === undefined
              ? (beforeDocument?.children ?? commit.before.children)
              : beforeDocument?.roots &&
                  Object.hasOwn(beforeDocument.roots, root)
                ? beforeDocument.roots[root]
                : undefined;
          const built = nodes
            ? buildCommentRootStream(nodes, schemaOf(editor))
            : null;
          beforeStreamCache.set(key, built);
          return built;
        };
        const changedIds = new Set<string>();
        const initialUnresolvedIds = new Set(unresolvedAnchors.keys());

        if (
          (isSnapshotCommit && (anchors.size > 0 || orphans.size > 0)) ||
          replacedSliceIds.size > 0 ||
          movedAuthoredIds.size > 0
        ) {
          const rootChangedPathsCache = new Map<
            string,
            Readonly<{ hasDeletedPresence: boolean; paths: readonly Path[] }>
          >();
          const readChangedPaths = (root: NamedRootKey | undefined) => {
            const key = rootKeyOf(root);
            const cached = rootChangedPathsCache.get(key);
            if (cached) return cached;
            const presenceKeys = new Set<NodeKey>(
              commit.changed.nodeKeys('presence', root)
            );
            const changedKeys = new Set<NodeKey>([
              ...commit.changed.nodeKeys('node', root),
              ...presenceKeys,
              ...commit.changed.nodeKeys('text', root),
            ]);
            const paths: Path[] = [];
            let hasDeletedPresence = false;
            withStoredAuthoredRead(editor, () => {
              for (const nodeKey of changedKeys) {
                const entry = editor.read.nodes.get(nodeKey);
                if (entry) {
                  paths.push(entry[1]);
                } else if (presenceKeys.has(nodeKey)) {
                  hasDeletedPresence = true;
                }
              }
            });
            const info = { hasDeletedPresence, paths };
            rootChangedPathsCache.set(key, info);
            return info;
          };
          const rangeTouchedBySnapshot = (
            range: Range,
            root: NamedRootKey | undefined
          ): boolean => {
            const { paths } = readChangedPaths(root);
            if (paths.length === 0) return false;
            const startPath = RangeApi.start(range).path;
            const endPath = RangeApi.end(range).path;
            for (const path of paths) {
              if (
                PathApi.isAncestor(path, startPath) ||
                PathApi.isAncestor(path, endPath) ||
                (PathApi.compare(startPath, path) <= 0 &&
                  (PathApi.compare(path, endPath) <= 0 ||
                    PathApi.isAncestor(endPath, path)))
              ) {
                return true;
              }
            }
            return false;
          };

          const reverifyLiveMap = (
            map: Map<string, Anchor<Range>>,
            isOrphan: boolean
          ) => {
            for (const [id, live] of [...map.entries()]) {
              const moveInfo = movedAuthoredIds.get(id);
              if (
                externalSync.hasInFlightMutation(id) ||
                rangesAwaitingMutate.has(id) ||
                (!isSnapshotCommit && !replacedSliceIds.has(id) && !moveInfo)
              ) {
                continue;
              }
              const saved = lastEncodedAnchors.get(id);
              const { root } = live;
              const preRange = lastLiveRanges.get(id);
              const pre = preRange
                ? (() => {
                    const beforeStream = getBeforeRootStream(root);
                    return beforeStream
                      ? encodeCommentAnchorFromStream(beforeStream, preRange, {
                          root,
                        })
                      : null;
                  })()
                : null;
              const primary = pre ?? saved;
              if (!primary) continue;
              const rootTouched =
                commit.changed.has('document', root) ||
                (root !== undefined && placedRoots.has(root)) ||
                (primary.root !== root &&
                  (commit.changed.has('document', primary.root) ||
                    (primary.root !== undefined &&
                      placedRoots.has(primary.root))));
              if (!rootTouched) continue;

              const mappedRange = withStoredAuthoredRead(editor, () =>
                resolveStoredAnchor(live)
              );
              const mappedAttached = Boolean(
                mappedRange &&
                withStoredAuthoredRead(
                  editor,
                  () => !editor.read.ranges.isEmpty(mappedRange)
                )
              );
              const { hasDeletedPresence } = readChangedPaths(root);
              const touchedByLivePaths =
                mappedAttached && mappedRange
                  ? rangeTouchedBySnapshot(mappedRange, root)
                  : true;
              if (
                !replacedSliceIds.has(id) &&
                !moveInfo &&
                mappedAttached &&
                mappedRange &&
                !touchedByLivePaths &&
                !hasDeletedPresence
              ) {
                continue;
              }

              const currentRevision = readRevision();

              // When a snapshot deletes an intervening block inside a multi-block
              // comment whose own start and end blocks survived intact, keep the
              // live span attached and refresh its saved quote instead of
              // detaching against the stale pre-deletion quote.
              if (
                mappedAttached &&
                mappedRange &&
                hasDeletedPresence &&
                primary.start.elementId !== primary.end.elementId
              ) {
                const beforeStream = getBeforeRootStream(root);
                const postStream = getRootStream(root, streamCache);
                const postEncoded = postStream
                  ? encodeCommentAnchorFromStream(postStream, mappedRange, {
                      revision: currentRevision,
                      root,
                    })
                  : null;
                const beforeStart = beforeStream?.blocksById.get(
                  primary.start.elementId
                );
                const postStart = postEncoded
                  ? postStream?.blocksById.get(postEncoded.start.elementId)
                  : undefined;
                const beforeEnd = beforeStream?.blocksById.get(
                  primary.end.elementId
                );
                const postEnd = postEncoded
                  ? postStream?.blocksById.get(postEncoded.end.elementId)
                  : undefined;
                const beforeStartBlock =
                  beforeStart?.length === 1 ? beforeStart[0] : undefined;
                const postStartBlock =
                  postStart?.length === 1 ? postStart[0] : undefined;
                const beforeEndBlock =
                  beforeEnd?.length === 1 ? beforeEnd[0] : undefined;
                const postEndBlock =
                  postEnd?.length === 1 ? postEnd[0] : undefined;
                if (
                  beforeStream &&
                  postStream &&
                  postEncoded &&
                  beforeStartBlock &&
                  postStartBlock &&
                  beforeEndBlock &&
                  postEndBlock &&
                  postEncoded.start.elementId === primary.start.elementId &&
                  postEncoded.end.elementId === primary.end.elementId &&
                  beforeStartBlock.text.slice(primary.start.offset) ===
                    postStartBlock.text.slice(postEncoded.start.offset) &&
                  beforeEndBlock.text.slice(0, primary.end.offset) ===
                    postEndBlock.text.slice(0, postEncoded.end.offset)
                ) {
                  const beforeStartIdx =
                    beforeStream.blocks.indexOf(beforeStartBlock);
                  const beforeEndIdx =
                    beforeStream.blocks.indexOf(beforeEndBlock);
                  const postStartIdx =
                    postStream.blocks.indexOf(postStartBlock);
                  const postEndIdx = postStream.blocks.indexOf(postEndBlock);
                  const beforeInterior =
                    beforeStartIdx !== -1 && beforeEndIdx > beforeStartIdx
                      ? beforeStream.blocks.slice(
                          beforeStartIdx + 1,
                          beforeEndIdx
                        )
                      : null;
                  const postInterior =
                    postStartIdx !== -1 && postEndIdx > postStartIdx
                      ? postStream.blocks.slice(postStartIdx + 1, postEndIdx)
                      : null;
                  let interiorPreserved =
                    beforeInterior !== null &&
                    postInterior !== null &&
                    postInterior.length < beforeInterior.length;
                  if (interiorPreserved && beforeInterior && postInterior) {
                    let cursor = 0;
                    for (const block of postInterior) {
                      let matched = false;
                      while (cursor < beforeInterior.length) {
                        const prev = beforeInterior[cursor];
                        cursor += 1;
                        if (
                          prev.elementId !== null &&
                          prev.elementId === block.elementId &&
                          prev.text === block.text
                        ) {
                          matched = true;
                          break;
                        }
                      }
                      if (!matched) {
                        interiorPreserved = false;
                        break;
                      }
                    }
                  }
                  if (interiorPreserved) {
                    lastEncodedAnchors.set(id, postEncoded);
                    lastLiveRanges.set(id, mappedRange);
                    if (!isOrphan) {
                      reverifiedLiveIds.add(id);
                    }
                    changedIds.add(id);
                    continue;
                  }
                }
              }

              const restrictToElementId =
                moveInfo && primary.start.elementId === primary.end.elementId
                  ? moveInfo.kind === 'insert'
                    ? (moveInfo.asElementId ?? undefined)
                    : isFillElementId(primary.start.elementId)
                      ? undefined
                      : primary.start.elementId
                  : undefined;

              const resolveCandidate = (
                candidate: CommentAnchor,
                allowFuzzy: boolean,
                allowTier3 = true
              ) =>
                resolveAnchorPayload(candidate, {
                  allowFuzzy,
                  allowTier3,
                  currentRevision,
                  restrictToElementId: allowTier3
                    ? undefined
                    : restrictToElementId,
                  streamCache,
                });
              const matched =
                (restrictToElementId
                  ? (resolveCandidate(primary, true, false) ??
                    (saved && saved !== primary
                      ? resolveCandidate(saved, true, false)
                      : null))
                  : null) ??
                resolveCandidate(primary, false) ??
                (saved && saved !== primary
                  ? resolveCandidate(saved, false)
                  : null) ??
                resolveCandidate(primary, true) ??
                (saved && saved !== primary
                  ? resolveCandidate(saved, true)
                  : null);

              if (matched) {
                const { encoded, range: matchedRange } = matched;
                if (
                  mappedAttached &&
                  mappedRange &&
                  RangeApi.equals(mappedRange, matchedRange)
                ) {
                  lastEncodedAnchors.set(id, encoded);
                  lastLiveRanges.set(id, matchedRange);
                  if (!isOrphan) {
                    reverifiedLiveIds.add(id);
                  }
                  continue;
                }
                const nextLive = anchorAt(matchedRange);
                if (isOrphan) {
                  setOrphan(id, nextLive);
                } else {
                  map.set(id, nextLive);
                  trackLiveRange(id, nextLive);
                  releaseIfUnheld(id, live);
                  reverifiedLiveIds.add(id);
                }
                lastEncodedAnchors.set(id, encoded);
                changedIds.add(id);
                continue;
              }

              map.delete(id);
              lastLiveRanges.delete(id);
              releaseIfUnheld(id, live);
              setUnresolvedAnchor(id, primary);
              snapshotDetachedIds.add(id);
              changedIds.add(id);
            }
          };

          reverifyLiveMap(anchors, false);
          reverifyLiveMap(orphans, true);
        }

        if (initialUnresolvedIds.size > 0) {
          const touchedRootKeys = new Set<string>();
          if (isHydration) {
            unresolvedAnchors.forEachRoot((_ids, rootKey) =>
              touchedRootKeys.add(rootKey)
            );
          } else {
            unresolvedAnchors.forEachRoot((_ids, rootKey) => {
              const root = rootKey === MAIN_ROOT_KEY ? undefined : rootKey;
              if (
                commit.changed.has('document', root) ||
                (root !== undefined && placedRoots.has(root))
              ) {
                touchedRootKeys.add(rootKey);
              }
            });
          }

          const MAX_NEIGHBOR_SCAN = 4;

          const nodeHasVisibleContent = (node: Descendant): boolean => {
            if (TextApi.isText(node)) return node.text.trim().length > 0;
            if (!ElementApi.isElement(node)) return false;
            if (editor.read.schema.isVoid(node)) return true;
            for (const child of node.children) {
              if (nodeHasVisibleContent(child)) return true;
            }
            return false;
          };

          const expandNeighborBounds = (
            siblings: readonly Descendant[],
            minIdx: number,
            maxIdx: number
          ): readonly [number, number] => {
            let start = minIdx;
            for (
              let step = 1;
              step <= MAX_NEIGHBOR_SCAN && minIdx - step >= 0;
              step += 1
            ) {
              start = minIdx - step;
              const sibling = siblings[start];
              if (sibling && nodeHasVisibleContent(sibling)) break;
            }
            let end = maxIdx;
            for (
              let step = 1;
              step <= MAX_NEIGHBOR_SCAN && maxIdx + step < siblings.length;
              step += 1
            ) {
              end = maxIdx + step;
              const sibling = siblings[end];
              if (sibling && nodeHasVisibleContent(sibling)) break;
            }
            return [start, end];
          };

          const candidates = new Set<string>();
          const replacedRoots = new Set<string>();
          if (touchedRootKeys.size > 0) {
            if (isHydration) {
              touchedRootKeys.forEach((rootKey) => {
                unresolvedAnchors.forRoot(rootKey)?.forEach((id) => {
                  if (initialUnresolvedIds.has(id)) candidates.add(id);
                });
              });
            } else {
              // Drive ordinary retries from changed elements, their context neighbors, and surviving unresolved elements after deletions.
              withStoredAuthoredRead(editor, () => {
                const collectElementIds = (
                  node: Descendant,
                  byElement: ReadonlyMap<string, ReadonlySet<string>>,
                  recurse: boolean
                ) => {
                  if (!ElementApi.isElement(node)) return;
                  const elementId = (node as { id?: unknown }).id;
                  if (typeof elementId === 'string') {
                    byElement.get(elementId)?.forEach((id) => {
                      if (initialUnresolvedIds.has(id)) candidates.add(id);
                    });
                  }
                  if (!recurse) return;
                  for (const child of node.children) {
                    if (ElementApi.isElement(child)) {
                      collectElementIds(child, byElement, true);
                    }
                  }
                };

                touchedRootKeys.forEach((rootKey) => {
                  const byElement = unresolvedAnchors.forRootElement(rootKey);
                  const contextByElement =
                    unresolvedAnchors.forRootElementWithContext(rootKey);
                  const multiIds = unresolvedAnchors.multiBlockForRoot(rootKey);
                  if (
                    (!byElement || byElement.size === 0) &&
                    (!multiIds || multiIds.size === 0)
                  ) {
                    return;
                  }

                  const root = rootKey === MAIN_ROOT_KEY ? undefined : rootKey;
                  const presenceKeys = new Set<NodeKey>(
                    commit.changed.nodeKeys('presence', root)
                  );
                  const changedKeys = new Set<NodeKey>([
                    ...commit.changed.nodeKeys('node', root),
                    ...presenceKeys,
                    ...commit.changed.nodeKeys('text', root),
                  ]);
                  const hasStructure = commit.changed.has('structure', root);

                  if (
                    changedKeys.size === 0 &&
                    root !== undefined &&
                    placedRoots.has(root)
                  ) {
                    const placedChildren = storedRootChildren(root);
                    if (placedChildren && byElement) {
                      for (const child of placedChildren) {
                        collectElementIds(child, byElement, true);
                      }
                    }
                    return;
                  }

                  const children = storedRootChildren(root);
                  if (!children) return;

                  const visitedBlocks = new Set<number>();
                  const changedTopBlocks = new Set<number>();
                  const changedPaths: Path[] = [];
                  let hasDeletedPresence = false;
                  let hasInsertedPresence = false;
                  for (const key of changedKeys) {
                    const entry = editor.read.nodes.get(key);
                    if (!entry) {
                      if (presenceKeys.has(key)) hasDeletedPresence = true;
                      continue;
                    }
                    if (presenceKeys.has(key)) hasInsertedPresence = true;
                    const [node, path] = entry;
                    if (multiIds && multiIds.size > 0) changedPaths.push(path);
                    if (byElement) {
                      if (path.length > 0) changedTopBlocks.add(path[0]);
                      if (ElementApi.isElement(node)) {
                        collectElementIds(node, byElement, hasStructure);
                      }
                      // Walk ancestor elements of a changed text/inline node to reach its leaf block ID.
                      for (
                        let depth = path.length - 1;
                        depth >= 1;
                        depth -= 1
                      ) {
                        const ancestor = NodeApi.getIf(
                          { children, type: '' },
                          path.slice(0, depth)
                        );
                        if (ElementApi.isElement(ancestor)) {
                          collectElementIds(ancestor, byElement, false);
                        }
                      }
                    }
                  }

                  if (hasDeletedPresence && hasInsertedPresence) {
                    replacedRoots.add(rootKey);
                    unresolvedAnchors.forRoot(rootKey)?.forEach((id) => {
                      if (initialUnresolvedIds.has(id)) candidates.add(id);
                    });
                  }

                  if (contextByElement && contextByElement.size > 0) {
                    changedTopBlocks.forEach((blockIndex) => {
                      const [startIdx, endIdx] = expandNeighborBounds(
                        children,
                        blockIndex,
                        blockIndex
                      );
                      for (let idx = startIdx; idx <= endIdx; idx += 1) {
                        if (visitedBlocks.has(idx)) continue;
                        visitedBlocks.add(idx);
                        const top = children[idx];
                        if (top) collectElementIds(top, contextByElement, true);
                      }
                    });

                    if (hasDeletedPresence) {
                      contextByElement.forEach((ids, elementId) => {
                        let needsCheck = false;
                        ids.forEach((id) => {
                          if (
                            initialUnresolvedIds.has(id) &&
                            !candidates.has(id)
                          ) {
                            needsCheck = true;
                          }
                        });
                        if (!needsCheck) return;
                        const found = editor.read.nodes.byId(elementId);
                        if (!found || rootKeyOf(found.root) !== rootKey) return;
                        ids.forEach((id) => {
                          if (initialUnresolvedIds.has(id)) candidates.add(id);
                        });
                      });
                    }
                  }

                  if (
                    multiIds &&
                    multiIds.size > 0 &&
                    (changedPaths.length > 0 || hasDeletedPresence)
                  ) {
                    multiIds.forEach((id) => {
                      if (!initialUnresolvedIds.has(id) || candidates.has(id)) {
                        return;
                      }
                      const raw = unresolvedAnchors.get(id);
                      if (!raw) return;
                      const startEntry = editor.read.nodes.byId(
                        raw.start.elementId
                      );
                      const endEntry = editor.read.nodes.byId(
                        raw.end.elementId
                      );
                      if (
                        !startEntry ||
                        !endEntry ||
                        rootKeyOf(startEntry.root) !== rootKey ||
                        rootKeyOf(endEntry.root) !== rootKey
                      ) {
                        return;
                      }
                      if (hasDeletedPresence) {
                        candidates.add(id);
                        return;
                      }
                      const [lowPath, highPath] =
                        PathApi.compare(startEntry.path, endEntry.path) <= 0
                          ? [startEntry.path, endEntry.path]
                          : [endEntry.path, startEntry.path];
                      for (const changedPath of changedPaths) {
                        if (
                          PathApi.compare(lowPath, changedPath) <= 0 &&
                          (PathApi.compare(changedPath, highPath) <= 0 ||
                            PathApi.isAncestor(highPath, changedPath))
                        ) {
                          candidates.add(id);
                          break;
                        }
                      }
                    });
                  }
                });
              });
            }
          }

          if (candidates.size > 0) {
            const getCandidateStream = (
              raw: CommentAnchor
            ): CommentRootStream | null => {
              if (isHydration || replacedRoots.has(rootKeyOf(raw.root))) {
                return getRootStream(raw.root, streamCache);
              }
              return withStoredAuthoredRead(editor, () => {
                const targetRootKey = rootKeyOf(raw.root);
                const startEntry = editor.read.nodes.byId(raw.start.elementId);
                const endEntry =
                  raw.end.elementId === raw.start.elementId
                    ? startEntry
                    : editor.read.nodes.byId(raw.end.elementId);
                const validStart =
                  startEntry && rootKeyOf(startEntry.root) === targetRootKey
                    ? startEntry
                    : undefined;
                const validEnd =
                  endEntry && rootKeyOf(endEntry.root) === targetRootKey
                    ? endEntry
                    : undefined;

                if (!validStart && !validEnd) return null;

                const children = storedRootChildren(raw.root);
                if (!children || children.length === 0) return null;

                const buildCachedSliceStream = (
                  parentPath: Path,
                  siblings: readonly Descendant[],
                  minIdx: number,
                  maxIdx: number
                ) => {
                  const cacheKey = `${targetRootKey}|${parentPath.join(',')}|${minIdx}:${maxIdx}`;
                  if (sliceStreamCache.has(cacheKey)) {
                    return sliceStreamCache.get(cacheKey) ?? null;
                  }
                  const sliceEntries: Array<
                    Readonly<{ node: Descendant; path: Path }>
                  > = [];
                  for (let index = minIdx; index <= maxIdx; index += 1) {
                    const node = siblings[index];
                    if (node) {
                      sliceEntries.push({
                        node,
                        path: [...parentPath, index],
                      });
                    }
                  }
                  const built = buildCommentSliceStream(
                    sliceEntries,
                    schemaOf(editor)
                  );
                  sliceStreamCache.set(cacheKey, built);
                  return built;
                };

                const maxBlockSpan =
                  raw.start.elementId === raw.end.elementId
                    ? 0
                    : Math.max(2, raw.quote.exact.split('\n').length + 1);

                // Prefer slicing inside the shared parent container so anchors inside
                // large containers (tables/blockquotes) serialize only nearby leaf blocks.
                const firstEntry = validStart ?? validEnd;
                const secondEntry = validEnd ?? validStart;
                if (!firstEntry || !secondEntry) return null;

                const firstParent = firstEntry.path.slice(0, -1);
                const secondParent = secondEntry.path.slice(0, -1);
                const sameParent = PathApi.equals(firstParent, secondParent);

                if (sameParent) {
                  let siblings: readonly Descendant[] | undefined;
                  if (firstParent.length === 0) {
                    siblings = children;
                  } else {
                    const parentNode = NodeApi.getIf(
                      { children, type: '' },
                      firstParent
                    );
                    if (ElementApi.isElement(parentNode)) {
                      siblings = parentNode.children;
                    }
                  }
                  const aIdx = firstEntry.path.at(-1);
                  const bIdx = secondEntry.path.at(-1);

                  if (
                    siblings &&
                    aIdx !== undefined &&
                    bIdx !== undefined &&
                    Math.abs(bIdx - aIdx) <= maxBlockSpan
                  ) {
                    const [minIdx, maxIdx] = expandNeighborBounds(
                      siblings,
                      Math.min(aIdx, bIdx),
                      Math.max(aIdx, bIdx)
                    );
                    // When a nested container slice reaches its start or end boundary,
                    // fall through to the top-level neighbor slice so cross-container
                    // quote prefix/suffix context is preserved.
                    if (
                      firstParent.length === 0 ||
                      (minIdx > 0 && maxIdx < siblings.length - 1)
                    ) {
                      return buildCachedSliceStream(
                        firstParent,
                        siblings,
                        minIdx,
                        maxIdx
                      );
                    }
                  } else if (firstParent.length === 0) {
                    return null;
                  }
                }

                const startTop = firstEntry.path[0];
                const endTop = secondEntry.path[0];
                if (
                  startTop === undefined ||
                  endTop === undefined ||
                  Math.abs(endTop - startTop) > maxBlockSpan
                ) {
                  return null;
                }
                const [minTop, maxTop] = expandNeighborBounds(
                  children,
                  Math.min(startTop, endTop),
                  Math.max(startTop, endTop)
                );
                return buildCachedSliceStream([], children, minTop, maxTop);
              });
            };

            candidates.forEach((id) => {
              const raw = unresolvedAnchors.get(id);
              if (!raw) return;
              const existingLive = anchors.get(id);
              if (hasAttachedLiveAnchor(existingLive)) {
                deleteUnresolvedAnchor(id);
                return;
              }
              if (!isHydration) {
                const block = withStoredAuthoredRead(
                  editor,
                  () => editor.read.nodes.byId(raw.start.elementId)?.node
                );
                if (block && !mayResolveCommentAnchorIn(block, raw)) return;
              }
              const stream = getCandidateStream(raw);
              if (!stream) return;
              const isReplacedRoot = replacedRoots.has(rootKeyOf(raw.root));
              const needsRevision =
                isHydration ||
                isReplacedRoot ||
                isFillElementId(raw.start.elementId) ||
                isFillElementId(raw.end.elementId);
              const currentRevision = needsRevision
                ? readRevision()
                : undefined;
              const resolved = resolveAnchorPayload(raw, {
                allowTier3: (isHydration || isReplacedRoot) && !existingLive,
                currentRevision,
                stream,
              });
              if (!resolved) return;
              const live = anchorAt(resolved.range);
              deleteUnresolvedAnchor(id);
              const thread = threads.get(id);
              if (thread) {
                if (thread.target.type === 'range') {
                  const displaced = anchors.get(id);
                  anchors.set(id, live);
                  trackLiveRange(id, live);
                  releaseIfUnheld(id, displaced);
                } else {
                  live.release();
                  return;
                }
              } else {
                setOrphan(id, live);
              }
              lastEncodedAnchors.set(
                id,
                currentRevision === undefined
                  ? (encodeCommentAnchorFromStream(stream, resolved.range, {
                      revision: readRevision(),
                      root: raw.root,
                    }) ?? resolved.encoded)
                  : resolved.encoded
              );
              changedIds.add(id);
            });
          }
        }

        if (changedIds.size > 0) {
          syncSource();
          refreshViews([...changedIds])();
          announceAnchors();
        }
      }

      if (hasRecordDeltas) {
        storage.reconcileCommit?.(
          commit,
          isReplaceCommit,
          isSnapshotCommit,
          snapshotDetachedIds
        );
      }

      const changedLiveAnchorIds = new Set<string>();
      if (anchors.size > 0 || orphans.size > 0) {
        let clearedParked = false;
        for (const changedAnchor of commit.changed.anchors()) {
          const id = trackedAnchorIds.get(changedAnchor);
          if (!id) continue;
          const anchor =
            anchors.get(id) === changedAnchor
              ? anchors.get(id)
              : orphans.get(id) === changedAnchor
                ? orphans.get(id)
                : undefined;
          if (!anchor) continue;
          const nextRange = withStoredAuthoredRead(editor, () =>
            resolveStoredAnchor(anchor)
          );
          if (nextRange) {
            lastLiveRanges.set(id, nextRange);
            if (anchors.get(id) === anchor) {
              changedLiveAnchorIds.add(id);
            }
            if (
              anchors.get(id) === anchor &&
              unresolvedAnchors.has(id) &&
              withStoredAuthoredRead(
                editor,
                () => !editor.read.ranges.isEmpty(nextRange)
              )
            ) {
              deleteUnresolvedAnchor(id);
              clearedParked = true;
            }
          } else {
            lastLiveRanges.delete(id);
          }
        }
        if (clearedParked) {
          announceAnchors();
        }
      }

      storage.refreshAnchorsAfterLocalEdit?.(commit, {
        changedLiveAnchorIds,
        isOwnRecordWrite,
        isReplaceCommit,
        isSnapshotCommit,
        reverifiedLiveIds,
      });
    });
  };

  const seed = store.get('initialComments');
  let initialComments = seed === null ? null : admitThreads(seed);
  if (initialComments) {
    initialComments.threads.forEach((thread, id) => threads.set(id, thread));
  }
  state.snapshot = Object.freeze({
    ...state.snapshot,
    threadIds: Object.freeze([...threads.keys()]),
    visibleThreadIds: Object.freeze(
      [...threads.values()]
        .filter((thread) => !thread.resolution)
        .map((thread) => thread.id)
    ),
  });
  lastNotifiedSnapshot = state.snapshot;

  const admitAnchors = (
    {
      anchors: rawAnchors,
      issues,
      threads: loaded,
    }: ReturnType<typeof admitThreads>,
    previousOrphans: ReadonlyMap<string, Anchor<Range>>
  ) => {
    const nextAnchors = new Map<string, Anchor<Range>>();
    const nextOrphans = new Map(previousOrphans);
    const nextUnresolved = new Map<string, CommentAnchor>();
    const nextEncoded = new Map<string, CommentAnchor>();
    const anchorIssues: CommentsLoadIssue[] = [];
    const streamCache = new Map<string, CommentRootStream | null>();
    let cachedRevision: string | undefined;
    const readRevision = () => {
      cachedRevision ??= storedRevision();
      return cachedRevision;
    };

    for (const id of Object.keys(rawAnchors)) {
      let validAnchor: CommentAnchor;
      try {
        validAnchor = prepareCommentAnchor(ownValue(rawAnchors, id));
      } catch {
        anchorIssues.push({ code: 'invalid-anchor', id });
        continue;
      }
      const thread = loaded.get(id);
      if (thread && thread.target.type !== 'range') {
        anchorIssues.push({ code: 'invalid-anchor', id });
        continue;
      }
      nextOrphans.delete(id);
      const resolved = resolveAnchorPayload(validAnchor, {
        allowTier3: true,
        currentRevision: readRevision(),
        streamCache,
      });
      if (resolved) {
        const live = anchorAt(resolved.range);
        (thread ? nextAnchors : nextOrphans).set(id, live);
        nextEncoded.set(id, resolved.encoded);
      } else {
        nextUnresolved.set(id, validAnchor);
      }
    }
    nextOrphans.forEach((anchor, id) => {
      const thread = loaded.get(id);
      if (!thread) return;
      nextOrphans.delete(id);
      if (thread.target.type === 'range') nextAnchors.set(id, anchor);
      else anchorIssues.push({ code: 'invalid-anchor', id });
    });
    return {
      anchors: nextAnchors,
      encoded: nextEncoded,
      issues: Object.freeze([...issues, ...anchorIssues]),
      orphans: nextOrphans,
      unresolved: nextUnresolved,
    };
  };

  const initialize = () => {
    if (!storage.initializeFromRecords?.() && initialComments) {
      const loaded = admitAnchors(initialComments, orphans);
      const previousOrphans = [...orphans];
      loaded.anchors.forEach((anchor, id) => {
        anchors.set(id, anchor);
        trackLiveRange(id, anchor);
      });
      orphans.clear();
      loaded.orphans.forEach((anchor, id) => {
        orphans.set(id, anchor);
        trackLiveRange(id, anchor);
      });
      loaded.encoded.forEach((encoded, id) =>
        lastEncodedAnchors.set(id, encoded)
      );
      loaded.unresolved.forEach((rawAnchor, id) =>
        setUnresolvedAnchor(id, rawAnchor)
      );
      previousOrphans.forEach(([id, anchor]) => releaseIfUnheld(id, anchor));
      loadIssues = loaded.issues;
      state.snapshot = Object.freeze({
        ...state.snapshot,
        issues: currentIssues(),
      });
    }
    initialComments = null;
    announcedOrphanIds = snapshotOrphanIdsOf(state.snapshot);
    lastNotifiedSnapshot = state.snapshot;
    savedAnchorTokens = anchorsToSave();
    ensureCommitSubscription();
    ensureHistoryOwners();
    syncSource();
    refreshViews()();
  };

  const rebuildSnapshot = (options: { handoff?: boolean } = {}) => {
    const threadIds = retainIds(state.snapshot.threadIds, [...threads.keys()]);
    const visibleThreadIds = retainIds(
      state.snapshot.visibleThreadIds,
      threadIds.filter((key) => !threads.get(key)?.resolution)
    );
    const issuesChanged = !sameIds(
      orphanIdsNow(),
      snapshotOrphanIdsOf(state.snapshot)
    );
    const nextIssues = issuesChanged ? currentIssues() : state.snapshot.issues;
    if (
      options.handoff ||
      issuesChanged ||
      threadIds !== state.snapshot.threadIds ||
      visibleThreadIds !== state.snapshot.visibleThreadIds
    ) {
      state.snapshot = Object.freeze({
        ...state.snapshot,
        issues: nextIssues,
        pending: options.handoff ? null : state.snapshot.pending,
        threadIds,
        visibleThreadIds,
      });
    }
  };

  const getLiveHistoryApi = (target: RuntimeAnyEditor) => {
    const history = target.plugin(HistoryPlugin);
    if (
      !history.installed ||
      typeof history.api.register !== 'function' ||
      typeof history.api.record !== 'function'
    ) {
      return null;
    }
    return history.api;
  };

  const recordHistoryStep: RecordCommentHistoryStep = (
    commandEditor,
    record,
    update
  ) => {
    const historyApi = getLiveHistoryApi(commandEditor);
    if (!historyApi) return null;
    ensureHistoryOwners();
    if (record.kind === 'creation') {
      return update
        ? historyApi.record(commentCreationHistoryEffect, record.step, {
            update,
          })
        : historyApi.record(commentCreationHistoryEffect, record.step);
    }
    return update
      ? historyApi.record(commentResolutionHistoryEffect, record.step, {
          update,
        })
      : historyApi.record(commentResolutionHistoryEffect, record.step);
  };

  const transitionCtx: CommentTransitionContext = {
    anchorAt,
    editor,
    encodeLiveRange,
    encodeStoredRange,
    hasAttachedLiveAnchor,
    onClearAnchor: (id) => storage.clearAnchorCache?.(id),
    pruneActiveId,
    publish,
    rebuildSnapshot,
    recordHistoryStep,
    refreshIds,
    refreshViews,
    releaseIfUnheld,
    resolveAnchorPayload,
    state,
    syncSource,
    trackLiveRange,
  };

  const externalSync = createExternalCommentSync({
    announceAnchors,
    getMutate: () => store.get('mutate'),
    rangesAwaitingMutate,
    setOrphan,
    storedRevision,
    storedText,
    transitionCtx,
  });

  storage = isCrdtStorage
    ? createCrdtCommentStorage(transitionCtx)
    : externalSync.createExternalStorageAdapter();

  const commitMutation = (
    id: string,
    operation: CommentOperation,
    proposed: CommentThread | null,
    actorId: string,
    anchor: Anchor<Range> | undefined,
    options: CommitCommentMutationOptions
  ) =>
    externalSync.commitMutation(
      id,
      operation,
      proposed,
      actorId,
      anchor,
      options,
      storage.commit
    );

  const enqueue = <T>(
    id: string,
    run: () => Promise<CommentMutationResult<T>>,
    signal?: AbortSignal
  ): Promise<CommentMutationResult<T>> => {
    if (signal?.aborted) {
      return Promise.resolve({ status: 'aborted' });
    }
    const generation = generations.get(id) ?? 0;
    const previousQueue = queues.get(id);

    if (!previousQueue) {
      const result = Promise.resolve().then(() => {
        if (signal?.aborted) return { status: 'aborted' as const };
        if (state.destroyed || generation !== (generations.get(id) ?? 0)) {
          return { status: 'stale' as const };
        }
        return run();
      });
      const settled = result.then(
        () => {},
        () => {}
      );
      queues.set(id, settled);
      void settled.then(() => {
        if (queues.get(id) === settled) {
          queues.delete(id);
          if (!threads.has(id)) generations.delete(id);
        }
      });
      return result;
    }

    let cancelled = false;
    let resolveDone!: () => void;
    const slotDone = new Promise<void>((resolve) => {
      resolveDone = resolve;
    });
    const queueTail = previousQueue.then(() => slotDone);
    queues.set(id, queueTail);
    void queueTail.then(() => {
      if (queues.get(id) === queueTail) {
        queues.delete(id);
        if (!threads.has(id)) generations.delete(id);
      }
    });

    if (!signal) {
      return previousQueue.then(async () => {
        try {
          if (state.destroyed || generation !== (generations.get(id) ?? 0)) {
            return { status: 'stale' as const };
          }
          return await run();
        } finally {
          resolveDone();
        }
      });
    }

    let resolveAbort: () => void = () => {};
    const abortPromise = new Promise<CommentMutationResult<T>>((resolve) => {
      resolveAbort = () => resolve({ status: 'aborted' });
    });
    const onAbort = () => {
      cancelled = true;
      resolveDone();
      resolveAbort();
    };

    if (signal.aborted) {
      onAbort();
      return abortPromise;
    }

    signal.addEventListener('abort', onAbort, { once: true });

    const runPromise = previousQueue.then(
      async (): Promise<CommentMutationResult<T>> => {
        if (cancelled || signal.aborted) {
          resolveDone();
          return { status: 'aborted' };
        }
        signal.removeEventListener('abort', onAbort);
        try {
          if (state.destroyed || generation !== (generations.get(id) ?? 0)) {
            return { status: 'stale' };
          }
          return await run();
        } finally {
          resolveDone();
        }
      }
    );
    void runPromise.catch(() => {});

    return Promise.race([abortPromise, runPromise]).finally(() => {
      signal.removeEventListener('abort', onAbort);
    });
  };

  const sameThread = (
    left: CommentThread | null,
    right: CommentThread | null
  ) => isEqual(left, right);

  const isThreadVisibleInLensView = (
    view: RuntimeAnyEditor,
    thread: CommentThread,
    anchorOverride?: Anchor<Range>
  ): boolean => {
    if (!isEditorLensView(view)) return true;
    if (thread.target.type === 'change') {
      const bridge = readAuthoredChangeBridge(view);
      const memberIds =
        thread.target.members && thread.target.members.length > 0
          ? thread.target.members.map((member) => member.id)
          : [thread.target.id];

      return Boolean(
        bridge &&
        memberIds.every((memberId) => Boolean(bridge.change(memberId)))
      );
    }
    const anchor = anchorOverride ?? anchors.get(thread.id);
    const canonicalRange = anchor ? resolveIn(editor, anchor) : null;

    return Boolean(
      canonicalRange &&
      isLensRangeVisible(
        view,
        canonicalRange,
        SelectionApi.root(canonicalRange)
      )
    );
  };

  const mapReplayMutationFailure = (
    mutation: Exclude<CommentMutationResult, { status: 'applied' }>
  ) => {
    const reason =
      mutation.status === 'rejected' && mutation.code
        ? `comments-${mutation.code}`
        : `comments-${mutation.status}`;
    const shouldSkip =
      mutation.status === 'stale' ||
      (mutation.status === 'rejected' &&
        mutation.code !== undefined &&
        SKIPPABLE_HISTORY_REJECTION_CODES.has(mutation.code));
    return {
      status: 'applied',
      value: {
        reason,
        status: shouldSkip ? 'skipped' : 'blocked',
      } as const,
    } as const;
  };

  const mapReplayException = (
    replayEditor: RuntimeAnyEditor,
    direction: 'redo' | 'undo',
    cause: unknown
  ) => {
    reportEditorLifecycleError({
      cause,
      direction,
      editor: replayEditor,
      phase: 'replay',
      source: 'history',
    });
    return {
      status: 'applied',
      value: {
        reason: 'comments-mutation-failed',
        status: 'blocked',
      } as const,
    } as const;
  };

  const replayCreation = async (
    transition: CommentCreationHistoryTransition,
    {
      editor: replayEditor,
    }: EditorEffectHistoryReplayContext<CommentCreationHistoryTransition>
  ): Promise<
    EditorEffectHistoryReplayResult<CommentCreationHistoryTransition>
  > => {
    const thread = transition.value ?? transition.previous;
    if (!thread) {
      return { reason: 'comments-thread-changed', status: 'skipped' };
    }
    const result = await enqueue<
      EditorEffectHistoryReplayResult<CommentCreationHistoryTransition>
    >(thread.id, async () => {
      const current = threads.get(thread.id) ?? null;
      if (isEditorLensView(replayEditor)) {
        if (current && !isThreadVisibleInLensView(replayEditor, current)) {
          return {
            status: 'applied',
            value: {
              reason: 'read-only',
              status: 'blocked',
            } as const,
          };
        }
        if (
          transition.value &&
          (transition.value.target.type === 'change' ||
            !transition.hadAnchor) &&
          !isThreadVisibleInLensView(replayEditor, transition.value)
        ) {
          return {
            status: 'applied',
            value: {
              reason: 'read-only',
              status: 'blocked',
            } as const,
          };
        }
      }
      if (
        !sameThread(current, transition.previous) ||
        thread.messages.length !== 1 ||
        thread.messages[0]?.id !== transition.messageId
      ) {
        return {
          status: 'applied',
          value: {
            reason: 'comments-thread-changed',
            status: 'skipped',
          } as const,
        };
      }

      let restoredAnchor: Anchor<Range> | undefined;
      try {
        if (transition.value?.target.type === 'range' && transition.hadAnchor) {
          if (!transition.attachment) {
            return {
              status: 'applied',
              value: {
                reason: 'comments-attachment-unavailable',
                status: 'skipped',
              } as const,
            };
          }
          const kept = orphans.get(thread.id);
          const candidate =
            kept &&
            transition.anchorId !== null &&
            getAnchorRuntimeId(kept) === transition.anchorId
              ? kept
              : restoreHistoryAnchor(
                  editor,
                  transition.attachment,
                  { association: 'inward', deletion: 'nearest' },
                  transition.anchorId
                );
          if (!candidate) {
            return {
              status: 'applied',
              value: {
                reason: 'comments-attachment-unavailable',
                status: 'skipped',
              } as const,
            };
          }
          restoredAnchor = candidate;
          hold(restoredAnchor);
          if (!resolveStoredAnchor(restoredAnchor)) {
            return {
              status: 'applied',
              value: {
                reason: 'comments-attachment-unavailable',
                status: 'skipped',
              } as const,
            };
          }
          if (
            isEditorLensView(replayEditor) &&
            !isThreadVisibleInLensView(replayEditor, thread, restoredAnchor)
          ) {
            return {
              status: 'applied',
              value: {
                reason: 'read-only',
                status: 'blocked',
              } as const,
            };
          }
        }

        let value: CommentThread | null = null;
        const removed = transition.value ? undefined : anchors.get(thread.id);
        const nextAttachment = removed
          ? captureHistoryAnchor(editor, removed)
          : transition.attachment;
        const nextEncodedAnchor = removed
          ? (() => {
              const range = readAttachedStoredRange(editor, removed);
              return (
                (range && encodeStoredRange(range, storedRevision())) ??
                lastEncodedAnchors.get(thread.id) ??
                transition.lastEncodedAnchor ??
                null
              );
            })()
          : (transition.lastEncodedAnchor ??
            lastEncodedAnchors.get(thread.id) ??
            null);
        const proposed = transition.value
          ? (() => {
              const { version: _version, ...rest } = transition.value;
              return freezeComment(rest);
            })()
          : null;
        const mutation = await commitMutation(
          thread.id,
          transition.value ? 'createThread' : 'removeThread',
          proposed,
          readEditorAuthor(replayEditor),
          restoredAnchor,
          {
            afterWrite: (canonical) => {
              value = canonical;
            },
            allowEmpty: true,
            commandEditor: replayEditor,
            fallbackEncodedAnchor: transition.value ? nextEncodedAnchor : null,
            fromReplay: true,
            isCurrent: () =>
              sameThread(threads.get(thread.id) ?? null, transition.previous),
          }
        );

        if (mutation.status !== 'applied') {
          return mapReplayMutationFailure(mutation);
        }

        return {
          status: 'applied',
          value: {
            status: 'applied',
            value: Object.freeze({
              ...transition,
              anchorId: removed
                ? getAnchorRuntimeId(removed)
                : transition.anchorId,
              attachment: nextAttachment,
              hadAnchor: removed ? true : transition.hadAnchor,
              lastEncodedAnchor: nextEncodedAnchor,
              previous: current,
              value,
            }),
          } as const,
        };
      } catch (error) {
        return mapReplayException(
          replayEditor,
          transition.value ? 'redo' : 'undo',
          error
        );
      } finally {
        unhold(thread.id, restoredAnchor);
      }
    });

    return result.status === 'applied'
      ? result.value
      : { reason: `comments-${result.status}`, status: 'blocked' };
  };

  const replayResolution = async (
    transition: CommentResolutionHistoryTransition,
    {
      editor: replayEditor,
    }: EditorEffectHistoryReplayContext<CommentResolutionHistoryTransition>
  ): Promise<
    EditorEffectHistoryReplayResult<CommentResolutionHistoryTransition>
  > => {
    const result = await enqueue<
      EditorEffectHistoryReplayResult<CommentResolutionHistoryTransition>
    >(transition.threadId, async () => {
      const current = threads.get(transition.threadId) ?? null;
      if (current && !isThreadVisibleInLensView(replayEditor, current)) {
        return {
          status: 'applied',
          value: {
            reason: 'read-only',
            status: 'blocked',
          } as const,
        };
      }
      if (!current || !isEqual(current.resolution, transition.previous)) {
        return {
          status: 'applied',
          value: {
            reason: 'comments-resolution-changed',
            status: 'skipped',
          } as const,
        };
      }

      try {
        let value: CommentThread | null = null;
        const { version: _version, ...rest } = current;
        const proposed = freezeComment({
          ...rest,
          resolution: transition.value,
        });
        const operation: CommentOperation = transition.value
          ? 'resolve'
          : 'reopen';
        const mutation = await commitMutation(
          transition.threadId,
          operation,
          proposed,
          readEditorAuthor(replayEditor),
          undefined,
          {
            afterWrite: (canonical) => {
              value = canonical;
            },
            allowEmpty: true,
            commandEditor: replayEditor,
            fromReplay: true,
            isCurrent: () => {
              const latest = threads.get(transition.threadId);
              return Boolean(
                latest && isEqual(latest.resolution, transition.previous)
              );
            },
          }
        );

        if (mutation.status !== 'applied') {
          return mapReplayMutationFailure(mutation);
        }

        const canonicalThread = value as CommentThread | null;
        return {
          status: 'applied',
          value: {
            status: 'applied',
            value: Object.freeze({
              direction: transition.direction,
              previous: current.resolution,
              threadId: transition.threadId,
              value: canonicalThread
                ? canonicalThread.resolution
                : transition.value,
            }),
          } as const,
        };
      } catch (error) {
        return mapReplayException(replayEditor, transition.direction, error);
      }
    });

    return result.status === 'applied'
      ? result.value
      : { reason: `comments-${result.status}`, status: 'blocked' };
  };

  let disposeCreationHistory: (() => void) | null = null;
  let disposeResolutionHistory: (() => void) | null = null;
  let registeredHistoryApi: unknown = null;

  const ensureHistoryOwners = () => {
    const historyApi = getLiveHistoryApi(editor);
    if (!historyApi) {
      disposeCreationHistory?.();
      disposeCreationHistory = null;
      disposeResolutionHistory?.();
      disposeResolutionHistory = null;
      registeredHistoryApi = null;
      return;
    }
    if (registeredHistoryApi === historyApi) return;
    disposeCreationHistory?.();
    disposeResolutionHistory?.();
    disposeCreationHistory = historyApi.register(commentCreationHistoryEffect, {
      replay: replayCreation,
    });
    disposeResolutionHistory = historyApi.register(
      commentResolutionHistoryEffect,
      { replay: replayResolution }
    );
    registeredHistoryApi = historyApi;
  };

  const isChangeTargetInRoot = (
    target: Extract<CommentTarget, { type: 'change' }>,
    confinedRoot: NamedRootKey
  ): boolean => {
    const resolved = resolveChangeTarget(editor, target, true);
    return (
      resolved.ranges.length > 0 &&
      resolved.ranges.every(
        (range) => SelectionApi.root(range) === confinedRoot
      )
    );
  };

  const isThreadInConfinedRoot = (
    commandEditor: RuntimeAnyEditor,
    id: string,
    thread: CommentThread
  ): boolean => {
    if (!isProposeOnlyView(commandEditor)) return true;
    const confinedRoot = commandEditor.read.view.root();
    if (confinedRoot === undefined) return true;
    if (thread.target.type === 'change') {
      return isChangeTargetInRoot(thread.target, confinedRoot);
    }
    const liveAnchor = anchors.get(id);
    if (liveAnchor) return liveAnchor.root === confinedRoot;
    const unresolved = unresolvedAnchors.get(id);
    if (unresolved) return unresolved.root === confinedRoot;
    return false;
  };

  const canRecordHistory = (
    commandEditor: RuntimeAnyEditor,
    historyModeOption: CommentHistoryMode | undefined,
    signal?: AbortSignal
  ): boolean => {
    if (signal?.aborted || commandEditor.read.view.isReadOnly()) return false;
    const historyMode = historyModeOption ?? store.get('history');
    if (historyMode === 'skip' || isProposeOnlyView(commandEditor)) {
      return false;
    }
    return getLiveHistoryApi(commandEditor) !== null;
  };

  const mutateThread = (
    commandEditor: RuntimeAnyEditor,
    id: string,
    operation: CommentOperation,
    actorId: string,
    propose: (
      thread: CommentThread
    ) => CommentThread | null | Readonly<{ invalid: CommentInvalidReason }>,
    signal?: AbortSignal,
    historyModeOption?: CommentHistoryMode
  ): Promise<CommentMutationResult> =>
    isDocumentView(commandEditor)
      ? Promise.resolve({ reason: 'document-view', status: 'invalid' })
      : enqueue(
          id,
          async () => {
            const current = threads.get(id);
            if (
              !current ||
              !isThreadVisibleInLensView(commandEditor, current)
            ) {
              return { reason: 'thread-not-found', status: 'invalid' };
            }
            if (!isThreadInConfinedRoot(commandEditor, id, current)) {
              return { reason: 'wrong-root', status: 'invalid' };
            }
            const proposed = propose(current);
            if (proposed !== null && 'invalid' in proposed) {
              return { reason: proposed.invalid, status: 'invalid' };
            }
            const isResolutionOp =
              operation === 'resolve' || operation === 'reopen';
            const buildResolutionHistoryStep = (
              canonical: CommentThread
            ): CommentHistoryStep | null =>
              canRecordHistory(commandEditor, historyModeOption, signal)
                ? {
                    kind: 'resolution',
                    step: Object.freeze({
                      direction: 'redo',
                      previous: current.resolution,
                      threadId: id,
                      value: canonical.resolution,
                    }),
                  }
                : null;
            return commitMutation(
              id,
              operation,
              proposed && freezeComment(proposed),
              actorId,
              undefined,
              {
                commandEditor,
                ...(isResolutionOp
                  ? { createHistoryStep: buildResolutionHistoryStep }
                  : {}),
                signal,
              }
            );
          },
          signal
        );

  const cancelComposer = () => {
    if (!state.composer) return;
    dropComposer();
    state.snapshot = Object.freeze({ ...state.snapshot, pending: null });
    publish();
  };

  const readRangeForView = (view: Editor, id: string): Range | null => {
    if (state.destroyed) return null;
    const anchor = anchors.get(id);
    if (!anchor) return null;
    const cached = threadIndex.readObservedRange(view, id, anchor.root);
    return cached !== undefined ? cached : resolveIn(view, anchor);
  };

  const destroy = () => {
    if (state.destroyed) return;
    state.destroyed = true;
    unregisterCommentRangeReader(runtimeOwner, readRangeForView);
    if (stopCommitSubscription) {
      stopCommitSubscription();
      stopCommitSubscription = null;
    }
    if (stopTransactionGuard) {
      stopTransactionGuard();
      stopTransactionGuard = null;
    }
    pendingBeforeDocument = null;
    lastLiveRanges.clear();
    disposeCreationHistory?.();
    disposeCreationHistory = null;
    disposeResolutionHistory?.();
    disposeResolutionHistory = null;
    registeredHistoryApi = null;
    activePresentations.clear();
    threadIndex.destroy();
    new Set([
      ...(state.composer ? [state.composer.anchor] : []),
      ...anchors.values(),
      ...orphans.values(),
      ...submitHolds.keys(),
    ]).forEach((anchor) => anchor.release());
    state.composer = null;
    anchors.clear();
    anchorIds.clear();
    orphans.clear();
    unresolvedAnchors.clear();
    lastEncodedAnchors.clear();
    storage.destroy?.();
    externalSync.destroy();
    submitHolds.clear();
    rangesAwaitingMutate.clear();
    threads.clear();
    initialComments = null;
    queues.clear();
    generations.clear();
    sourcesByRoot = new Map();
    sourceOrder.clear();
    state.snapshot = Object.freeze({
      issues: Object.freeze([]),
      pending: null,
      threadIds: Object.freeze([]),
      visibleThreadIds: Object.freeze([]),
    });
    lastNotifiedSnapshot = state.snapshot;
    threadListeners.forEach((listeners) => listeners.clear());
    threadListeners.clear();
    snapshotListeners.clear();
    dataListeners.clear();
    anchorListeners.clear();
  };

  registerCommentRangeReader(runtimeOwner, readRangeForView);

  return {
    activate: ({ beforePublish, onCleanup }) => {
      onCleanup(destroy);
      beforePublish(initialize);
    },
    api: ({ editor: commandEditor, viewStore }) => {
      const prepareCreation = (
        input: CreateCommentThreadInput,
        pending?: Anchor<Range>
      ):
        | Readonly<{
            anchor?: Anchor<Range>;
            ok: true;
            thread: CommentThread;
          }>
        | Readonly<{ ok: false; reason: CommentInvalidReason }>
        | Readonly<{ ok: false; stale: true }> => {
        if (state.destroyed) return { ok: false, stale: true };
        if (isDocumentView(commandEditor)) {
          return { ok: false, reason: 'document-view' };
        }
        const id = input.id ?? nanoid();
        if (!isCommentId(id)) return { ok: false, reason: 'invalid-id' };
        if (threads.has(id)) return { ok: false, reason: 'duplicate-id' };
        const body = normalizeBody(input.body);
        if (!body) return { ok: false, reason: 'empty-body' };
        const data = prepareCommentData(input.data);
        if (data === undefined) return { ok: false, reason: 'invalid-data' };

        const viewRoot = commandEditor.read.view.root();
        let storedRange: Range | undefined;
        let anchor: Anchor<Range> | undefined;
        let normalizedTarget: CommentTarget;

        const isLensViewRangePruned = (
          viewRange: Range,
          root: string | undefined
        ): boolean => {
          if (!isEditorLensView(commandEditor)) return false;
          if (
            isLensPathPrunedContainer(
              commandEditor,
              viewRange.anchor.path,
              root
            ) ||
            isLensPathPrunedContainer(commandEditor, viewRange.focus.path, root)
          ) {
            return true;
          }
          const a0 = viewRange.anchor.path[0];
          const f0 = viewRange.focus.path[0];

          if (a0 !== undefined && f0 !== undefined && a0 !== f0) {
            const startIdx = Math.min(a0, f0);
            const endIdx = Math.max(a0, f0);

            for (let idx = startIdx + 1; idx < endIdx; idx += 1) {
              if (isLensPathPrunedContainer(commandEditor, [idx], root)) {
                return true;
              }
            }
          }

          return false;
        };

        if (input.target.type === 'range') {
          if (pending) {
            anchor = pending;
          } else if (input.target.range !== undefined) {
            let viewRange: Range;
            try {
              viewRange = commandRange(commandEditor, input.target.range);
            } catch {
              return { ok: false, reason: 'invalid-range' };
            }
            if (
              viewRoot !== undefined &&
              SelectionApi.root(viewRange) !== viewRoot
            ) {
              return { ok: false, reason: 'wrong-root' };
            }
            if (isLensViewRangePruned(viewRange, viewRoot)) {
              return { ok: false, reason: 'invalid-range' };
            }
            const lifted = liftAuthoredViewRange(commandEditor, viewRange);
            if (!lifted) return { ok: false, reason: 'empty-range' };
            storedRange = lifted;
          }
          normalizedTarget = { type: 'range' };
        } else if (input.target.type === 'element') {
          const targetRoot = input.target.root ?? viewRoot;
          if (viewRoot !== undefined && targetRoot !== viewRoot) {
            return { ok: false, reason: 'wrong-root' };
          }
          const viewAuthored = readAuthoredView(commandEditor);
          const projection =
            input.target.projection ?? viewAuthored?.preview ?? 'stored';
          if (
            projection !== 'accepted' &&
            projection !== 'proposed' &&
            projection !== 'stored'
          ) {
            return { ok: false, reason: 'invalid-projection' };
          }
          let children: readonly Descendant[] | null = null;
          if (projection === 'proposed' || projection === 'accepted') {
            if (!viewAuthored) {
              return { ok: false, reason: 'invalid-projection' };
            }
            children = readAuthoredProjectedRoot(
              commandEditor,
              projection,
              targetRoot
            );
          } else {
            const readSource = isEditorLensView(commandEditor)
              ? commandEditor
              : editor;

            children = withStoredAuthoredRead(readSource, () => {
              if (targetRoot === undefined) return readSource.read.children();
              const exists = readSource.read
                .roots()
                .some((entry) => entry.root === targetRoot);
              return exists ? readSource.read.root(targetRoot) : null;
            });
          }
          if (!children) return { ok: false, reason: 'root-not-found' };
          const resolved = resolveElementTargetRange(
            children,
            schemaOf(editor),
            {
              id: input.target.id,
              occurrence: input.target.occurrence,
              quote: input.target.quote,
              root: targetRoot,
            }
          );
          if (!resolved.ok) return resolved;
          const viewRange = resolved.range;
          if (projection === 'proposed' || projection === 'accepted') {
            const lifted = liftAuthoredRange(
              commandEditor,
              projection,
              viewRange
            );
            if (!lifted) return { ok: false, reason: 'empty-range' };
            if (isEditorLensView(commandEditor)) {
              const targetEntry = commandEditor.read.nodes.byId(
                input.target.id
              );

              if (
                !targetEntry ||
                (targetRoot !== undefined &&
                  (targetEntry.root ?? 'main') !== targetRoot) ||
                isLensPathPrunedContainer(
                  commandEditor,
                  targetEntry.path,
                  targetRoot
                ) ||
                !isLensRangeVisible(commandEditor, lifted, targetRoot)
              ) {
                return { ok: false, reason: 'invalid-range' };
              }
            }
            storedRange = lifted;
          } else if (isEditorLensView(commandEditor)) {
            if (isLensViewRangePruned(viewRange, targetRoot)) {
              return { ok: false, reason: 'invalid-range' };
            }
            const lifted = liftAuthoredViewRange(commandEditor, viewRange);
            if (!lifted) return { ok: false, reason: 'empty-range' };
            storedRange = lifted;
          } else {
            const isEmpty = withStoredAuthoredRead(editor, () =>
              editor.read.ranges.isEmpty(viewRange)
            );
            if (isEmpty) return { ok: false, reason: 'empty-range' };
            storedRange = viewRange;
          }
          normalizedTarget = { type: 'range' };
        } else {
          if (
            input.target.type !== 'change' ||
            !isValidChangeTarget(input.target)
          ) {
            return { ok: false, reason: 'invalid-target' };
          }
          if (
            isProposeOnlyView(commandEditor) &&
            viewRoot !== undefined &&
            !isChangeTargetInRoot(input.target, viewRoot)
          ) {
            return { ok: false, reason: 'wrong-root' };
          }
          normalizedTarget = input.target;
        }

        const createdAt = new Date().toISOString();
        const userId = readEditorAuthor(commandEditor);
        let thread: CommentThread;
        try {
          thread = prepareCommentThread({
            createdAt,
            excerpt: input.excerpt ?? '',
            id,
            messages: [{ body, createdAt, id: nanoid(), userId }],
            resolution: null,
            target: normalizedTarget,
            userId,
            ...(data && { data }),
          });
        } catch {
          return { ok: false, reason: 'invalid-target' };
        }
        const liveAnchor =
          anchor ?? (storedRange ? anchorAt(storedRange) : undefined);

        return { anchor: liveAnchor, ok: true, thread };
      };

      const submit = async (
        input: CreateCommentThreadInput,
        claimed?: PendingComposer
      ): Promise<CommentMutationResult<string>> => {
        if (input.signal?.aborted) return { status: 'aborted' };
        const prepared = prepareCreation(input, claimed?.anchor);
        if (!prepared.ok) {
          return 'stale' in prepared
            ? { status: 'stale' }
            : { reason: prepared.reason, status: 'invalid' };
        }
        const { anchor, thread } = prepared;
        const actorId = readEditorAuthor(commandEditor);
        const activateHandoff = claimed
          ? () => {
              if (input.signal?.aborted) return;
              setActiveFor(commandEditor, [thread.id], viewStore);
            }
          : undefined;
        hold(anchor);
        try {
          return await enqueue(
            thread.id,
            async () => {
              if (threads.has(thread.id)) {
                return { reason: 'duplicate-id', status: 'invalid' };
              }
              if (claimed && activateHandoff && state.composer === claimed) {
                claimed.activateHandoff = activateHandoff;
              }
              try {
                const buildCreationHistoryStep = (
                  canonical: CommentThread
                ): CommentHistoryStep | null =>
                  canRecordHistory(commandEditor, input.history, input.signal)
                    ? {
                        kind: 'creation',
                        step: {
                          anchorId: anchor ? getAnchorRuntimeId(anchor) : null,
                          attachment: anchor
                            ? captureHistoryAnchor(editor, anchor)
                            : null,
                          hadAnchor: Boolean(anchor),
                          messageId: canonical.messages[0].id,
                          previous: null,
                          value: canonical,
                        },
                      }
                    : null;
                const result = await commitMutation(
                  thread.id,
                  'createThread',
                  thread,
                  actorId,
                  anchor,
                  {
                    activateHandoff,
                    commandEditor,
                    createHistoryStep: buildCreationHistoryStep,
                    signal: input.signal,
                  }
                );
                return result.status === 'applied'
                  ? { status: 'applied', value: thread.id }
                  : result;
              } finally {
                if (claimed && claimed.activateHandoff === activateHandoff) {
                  claimed.activateHandoff = undefined;
                }
              }
            },
            input.signal
          );
        } finally {
          unhold(thread.id, anchor);
        }
      };

      return {
        /** Active unresolved thread IDs owned by this view's presentation. */
        activeIds: () => activeIdsOf(commandEditor, viewStore),
        /**
         * Durable quote-verified anchors to save beside this document:
         * live threads, creates waiting on `mutate`, unresolved anchors,
         * and orphans. Throws once the editor is destroyed.
         */
        anchors: (): CommentAnchors => {
          if (state.destroyed) {
            throw new Error('Cannot read comment anchors after destroy');
          }
          const result: Record<string, CommentAnchor> = Object.create(null);
          const streamCache = new Map<string, CommentRootStream | null>();
          const revision = storedRevision();

          anchorsToSave().forEach((token, id) => {
            if ('resolve' in token) {
              const range = readAttachedStoredRange(editor, token);
              if (range) {
                const encoded = encodeStoredRange(range, revision, streamCache);
                if (encoded) {
                  lastEncodedAnchors.set(id, encoded);
                  result[id] = encoded;
                  return;
                }
              }
              const fallback = lastEncodedAnchors.get(id);
              if (fallback) {
                result[id] = fallback;
              }
            } else {
              result[id] = token;
            }
          });
          return Object.freeze(result);
        },
        /**
         * Incrementally reconcile remote thread upserts and deletes with
         * `mutationId` echo buffering, monotonic `version` guards, and
         * redo-safe tombstones.
         */
        applyRemote: (update: CommentRemoteUpdate): boolean => {
          if (isDocumentView(commandEditor)) return false;
          if (isProposeOnlyView(commandEditor)) {
            refuseWritePolicy('comments.applyRemote');
          }
          return externalSync.applyRemoteUpdate(update);
        },
        /** Resolve a live range or change attachment without copying it into the conversation. */
        attachment: (id: string): CommentAttachment | null => {
          const thread = threads.get(id);
          if (!thread || !isThreadVisibleInLensView(commandEditor, thread)) {
            return null;
          }
          if (thread.target.type === 'change') {
            return resolveChangeTarget(commandEditor, thread.target);
          }
          const anchor = anchors.get(id);
          const range = anchor && resolveIn(commandEditor, anchor);
          if (!range) {
            return Object.freeze({ status: 'unavailable', type: 'range' });
          }
          const rangeRoot = SelectionApi.root(range);
          const viewChildren =
            rangeRoot === undefined
              ? commandEditor.read.children()
              : commandEditor.read.root(rangeRoot);
          const { elementId, quote } = readRangeAttachmentMetadata(
            viewChildren,
            schemaOf(commandEditor),
            range
          );

          return freezeComment({
            elementId,
            quote,
            range: cloneEditorJsonValue(range),
            status: 'attached',
            type: 'range',
          });
        },
        /**
         * Start a comment at a range, or expand a caret to its text block. A
         * range without a root is in this view's root. Lifts preview selections
         * onto stored coordinates cleanly.
         */
        begin: (at: Range | null = commandEditor.read.selection()) => {
          if (
            !at ||
            state.destroyed ||
            isDocumentView(commandEditor) ||
            isProposeOnlyView(commandEditor)
          ) {
            return false;
          }
          let range: Range | null;
          try {
            range = commandRange(commandEditor, at);
          } catch {
            return false;
          }
          const viewRoot = commandEditor.read.view.root();
          if (viewRoot !== undefined && SelectionApi.root(range) !== viewRoot) {
            return false;
          }
          if (commandEditor.read.ranges.isEmpty(range)) {
            const block = commandEditor.read.nodes.block({
              at: RangeApi.start(range),
            });
            range = block
              ? (commandEditor.read.ranges.get(block[0]) ?? null)
              : null;
          }
          if (!range || commandEditor.read.ranges.isEmpty(range)) return false;
          const excerpt = commandEditor.read.text.string(range);
          const storedRange = liftAuthoredViewRange(commandEditor, range);
          if (!storedRange) return false;
          const anchor = anchorAt(storedRange);
          dropComposer();
          state.composer = { anchor, excerpt, id: nanoid() };
          state.snapshot = Object.freeze({
            ...state.snapshot,
            pending: Object.freeze({ excerpt, id: state.composer.id }),
          });
          setActiveFor(commandEditor, EMPTY_IDS, viewStore);
          publish();
          return true;
        },
        /**
         * Dismiss the pending composer. A create already saving keeps its
         * anchor until it settles.
         */
        cancel: () => {
          if (
            isDocumentView(commandEditor) ||
            isProposeOnlyView(commandEditor)
          ) {
            return;
          }
          cancelComposer();
        },
        /** Publish from the pending selection; failure or abort preserves the composer. */
        create: async (
          body: Value,
          options: CommentCreateOptions = {}
        ): Promise<CommentMutationResult<string>> => {
          if (options.signal?.aborted) return { status: 'aborted' };
          if (state.destroyed) return { status: 'stale' };
          if (isDocumentView(commandEditor)) {
            return { reason: 'document-view', status: 'invalid' };
          }
          if (isProposeOnlyView(commandEditor)) {
            return { reason: 'no-pending-comment', status: 'invalid' };
          }
          const claimed = state.composer;
          if (!claimed) {
            return { reason: 'no-pending-comment', status: 'invalid' };
          }
          const range = resolveIn(commandEditor, claimed.anchor);
          if (!range) {
            const viewRoot = commandEditor.read.view.root();
            const reason: CommentInvalidReason =
              viewRoot !== undefined && claimed.anchor.root !== viewRoot
                ? 'wrong-root'
                : 'empty-range';
            return { reason, status: 'invalid' };
          }
          return submit(
            {
              body,
              excerpt: claimed.excerpt,
              ...(options.history !== undefined
                ? { history: options.history }
                : {}),
              id: claimed.id,
              signal: options.signal,
              target: { range, type: 'range' },
            },
            claimed
          );
        },
        /**
         * Persist and publish at an explicit range, element target, or authored
         * change target. A range without a root is in this view's root.
         */
        createThread: (input: CreateCommentThreadInput) => submit(input),
        /**
         * Remove an orphan anchor (live or unresolved) whose thread never
         * loaded, such as a create the server rejected after the anchor was
         * saved.
         */
        discardOrphan: (id: string): 'discarded' | 'not-orphan' => {
          if (isDocumentView(commandEditor)) return 'not-orphan';
          if (isProposeOnlyView(commandEditor)) {
            refuseWritePolicy('comments.discardOrphan');
          }
          if (state.destroyed || threads.has(id)) return 'not-orphan';
          if (!orphans.has(id) && !unresolvedAnchors.has(id)) {
            return 'not-orphan';
          }
          commitTransition(
            transitionCtx,
            stageTransition(transitionCtx, [
              {
                clearOrphan: true,
                encodedAnchor: null,
                id,
                kind: 'anchor',
                unresolvedAnchor: null,
              },
            ])
          );
          return 'discarded';
        },
        /** Edit a message after application authorization and persistence. */
        edit: (
          id: string,
          messageId: string,
          body: Value,
          options: CommentMutationOptions = {}
        ): Promise<CommentMutationResult> => {
          const value = normalizeBody(body);
          return mutateThread(
            commandEditor,
            id,
            'edit',
            readEditorAuthor(commandEditor),
            (thread) => {
              if (!value) return { invalid: 'empty-body' };
              if (!thread.messages.some((item) => item.id === messageId)) {
                return { invalid: 'message-not-found' };
              }
              return {
                ...thread,
                messages: Object.freeze(
                  thread.messages.map((item) =>
                    item.id === messageId
                      ? Object.freeze({
                          ...item,
                          body: value,
                          editedAt: new Date().toISOString(),
                        })
                      : item
                  )
                ),
              };
            },
            options.signal
          );
        },
        /** Stable membership and pending-composer state for targeted UI reads. */
        getSnapshot: () =>
          isDocumentView(commandEditor) || isProposeOnlyView(commandEditor)
            ? documentViewSnapshot()
            : state.snapshot,
        /** Read immutable conversation data; document mapping preserves identity. */
        getThread: (id: string) => {
          const thread = threads.get(id);

          if (!thread || !isThreadVisibleInLensView(commandEditor, thread)) {
            return undefined;
          }

          return thread;
        },
        /** Read live semantic records. Save `anchors()` with the document. */
        getThreads: (): readonly CommentThread[] => {
          if (!isEditorLensView(commandEditor)) {
            return Object.freeze([...threads.values()]);
          }

          const visible: CommentThread[] = [];

          for (const thread of threads.values()) {
            if (isThreadVisibleInLensView(commandEditor, thread)) {
              visible.push(thread);
            }
          }

          return Object.freeze(visible);
        },
        idsAt: (location: Location) =>
          threadIndex.idsAt(commandEditor, location),
        /** Resolve the pending selection without exposing its native handle. */
        pendingRange: () =>
          isDocumentView(commandEditor) || isProposeOnlyView(commandEditor)
            ? null
            : freezeComment(
                cloneEditorJsonValue(
                  state.composer
                    ? resolveIn(commandEditor, state.composer.anchor)
                    : null
                )
              ),
        /** Remove a message; the final message removes the thread. */
        removeMessage: (
          id: string,
          messageId: string,
          options: CommentMutationOptions = {}
        ): Promise<CommentMutationResult> =>
          mutateThread(
            commandEditor,
            id,
            'removeMessage',
            readEditorAuthor(commandEditor),
            (thread) =>
              !thread.messages.some((message) => message.id === messageId)
                ? { invalid: 'message-not-found' }
                : thread.messages.length === 1
                  ? null
                  : {
                      ...thread,
                      messages: thread.messages.filter(
                        (message) => message.id !== messageId
                      ),
                    },
            options.signal
          ),
        /** Remove after authorization; document undo never recreates conversations. */
        removeThread: (
          id: string,
          options: CommentMutationOptions = {}
        ): Promise<CommentMutationResult> =>
          mutateThread(
            commandEditor,
            id,
            'removeThread',
            readEditorAuthor(commandEditor),
            () => null,
            options.signal
          ),
        /** Reopen a resolved discussion and record the toggle in session undo unless skipped. */
        reopen: (
          id: string,
          options: CommentMutationOptions &
            Readonly<{ history?: CommentHistoryMode }> = {}
        ): Promise<CommentMutationResult> =>
          mutateThread(
            commandEditor,
            id,
            'reopen',
            readEditorAuthor(commandEditor),
            (thread) =>
              thread.resolution
                ? { ...thread, resolution: null }
                : { invalid: 'not-resolved' },
            options.signal,
            options.history
          ),
        /**
         * Add the current user's reply to an unresolved thread, with optional
         * app data for the new message.
         */
        reply: (
          id: string,
          body: Value,
          options: Readonly<{
            data?: CommentData;
            signal?: AbortSignal;
          }> = {}
        ): Promise<CommentMutationResult> => {
          const value = normalizeBody(body);
          const data = prepareCommentData(options.data);
          const actorId = readEditorAuthor(commandEditor);
          return mutateThread(
            commandEditor,
            id,
            'reply',
            actorId,
            (current) => {
              if (!value) return { invalid: 'empty-body' };
              if (data === undefined) return { invalid: 'invalid-data' };
              if (current.resolution) return { invalid: 'thread-resolved' };
              return {
                ...current,
                messages: Object.freeze([
                  ...current.messages,
                  Object.freeze({
                    body: value,
                    createdAt: new Date().toISOString(),
                    id: nanoid(),
                    userId: actorId,
                    ...(data && { data }),
                  }),
                ]),
              };
            },
            options.signal
          );
        },
        /** Close a discussion and record the toggle in session undo unless skipped. */
        resolve: (
          id: string,
          options: CommentMutationOptions &
            Readonly<{ history?: CommentHistoryMode }> = {}
        ): Promise<CommentMutationResult> => {
          const actorId = readEditorAuthor(commandEditor);
          return mutateThread(
            commandEditor,
            id,
            'resolve',
            actorId,
            (thread) =>
              thread.resolution
                ? { invalid: 'thread-resolved' }
                : {
                    ...thread,
                    resolution: {
                      resolvedAt: new Date().toISOString(),
                      userId: actorId,
                    },
                  },
            options.signal,
            options.history
          );
        },
        /** Set the active comment IDs for this view's presentation. */
        setActive: (ids: readonly string[]) =>
          setActiveFor(commandEditor, ids, viewStore),
        /**
         * Replace the app data of a published thread, or of one of its messages
         * when `messageId` is given, after `mutate` commits it. `null` removes
         * it.
         */
        setData: (
          id: string,
          data: CommentData | null,
          options: Readonly<{
            messageId?: string;
            signal?: AbortSignal;
          }> = {}
        ): Promise<CommentMutationResult> => {
          const next = prepareCommentData(data);
          const { messageId, signal } = options;
          return mutateThread(
            commandEditor,
            id,
            'setData',
            readEditorAuthor(commandEditor),
            (thread) => {
              if (next === undefined) return { invalid: 'invalid-data' };
              if (messageId === undefined) {
                return replaceCommentData(thread, next);
              }
              if (
                !thread.messages.some((message) => message.id === messageId)
              ) {
                return { invalid: 'message-not-found' };
              }
              return {
                ...thread,
                messages: thread.messages.map((message) =>
                  message.id === messageId
                    ? replaceCommentData(message, next)
                    : message
                ),
              };
            },
            signal
          );
        },
        /** Observe active comment IDs owned by this view's presentation. */
        subscribeActive: (listener: () => void) => {
          if (state.destroyed || isDocumentView(commandEditor)) return () => {};
          return viewStore.subscribe(() => {
            listener();
          });
        },
        /**
         * Observe a thread gaining, losing, resolving, or replacing its saved
         * anchor, such as a create that changes no document value. Ordinary
         * document mapping never wakes it.
         */
        subscribeAnchors: (listener: () => void) => {
          if (state.destroyed) return () => {};
          anchorListeners.add(listener);
          return () => {
            anchorListeners.delete(listener);
          };
        },
        /**
         * Observe mapped range attachments without rewriting semantic thread
         * records. Change-target attachments observe authored review changes
         * instead of this channel.
         */
        subscribeAttachments: (
          listener: (change: CommentAttachmentChange) => void
        ) => threadIndex.subscribeAttachments(commandEditor, listener),
        /** Observe any change to `getSnapshot()` (threads, visibility, pending, or issues). */
        subscribeSnapshot: (listener: () => void) => {
          if (state.destroyed) return () => {};
          snapshotListeners.add(listener);
          return () => {
            snapshotListeners.delete(listener);
          };
        },
        /** Observe one record; unrelated metadata writes do not wake it. */
        subscribeThread: (id: string, listener: () => void) => {
          if (state.destroyed) return () => {};
          const listeners = threadListeners.get(id) ?? new Set<() => void>();
          listeners.add(listener);
          threadListeners.set(id, listeners);
          return () => {
            listeners.delete(listener);
            if (!listeners.size) threadListeners.delete(id);
          };
        },
        /** Observe semantic writes only; document mapping never wakes this channel. */
        subscribeThreads: (listener: (change: CommentsChange) => void) => {
          if (state.destroyed) return () => {};
          dataListeners.add(listener);
          return () => {
            dataListeners.delete(listener);
          };
        },
      };
    },
    decorate: {
      observe: ({ editor: view, refresh }) =>
        threadIndex.observePaint(view, refresh),
      read: ({ editor: view, entry: [node, path] }) => {
        if (state.destroyed || !TextApi.isText(node)) return [];
        const key = view.key(path);
        if (!key) return [];
        const entries = threadIndex.readPaintEntriesAt(view, key);
        const textRange = entries.length
          ? view.read.ranges.get(path)
          : undefined;
        if (!textRange) return [];
        const activeIds = isDocumentView(view)
          ? EMPTY_IDS
          : activePresentations.readActiveIdsForPresentation(view);
        return entries.flatMap(({ id, range }) => {
          const intersection = RangeApi.intersection(range, textRange);
          return !intersection || RangeApi.isCollapsed(intersection)
            ? []
            : [
                {
                  attributes: {
                    'data-comment-active': activeIds.includes(id)
                      ? ''
                      : undefined,
                    'data-comment-id': id,
                    className: 'editor-comments',
                  },
                  key: `${id}:${key}`,
                  range: intersection,
                },
              ];
        });
      },
    },
  };
});
