import {
  defineEffect,
  definePlugin,
  ElementApi,
  fractionalKeyBetween,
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
  type EditorCommit,
  type EditorDocumentValue,
  type EditorEffectHistoryReplayContext,
  type EditorEffectHistoryReplayResult,
  type EditorJsonValue,
  type EditorUpdateTransaction,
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
  type HistoryRangeAnchor,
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
  recordEditorHistoryEffect,
  refuseWritePolicy,
  registerEditorTransactionGuard,
  reportEditorLifecycleError,
  resolveStoredAnchor,
  restoreHistoryAnchor,
  type RuntimeAnyEditor,
  runEditorObserver,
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
  commentAnchorStillResolves,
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
import {
  registerCommentRangeReader,
  unregisterCommentRangeReader,
} from './comment-range-reader.internal';
import {
  buildMessageRecord,
  buildThreadRecord,
  COMMENT_MESSAGES_RECORD_SET,
  COMMENT_THREADS_RECORD_SET,
  commentMessagesByThreadIndex,
  commentMessagesRecordSet,
  commentThreadsRecordSet,
  computeContentRevision,
  encodeMessageRecordKey,
  encodeThreadGenerationKey,
  LOCAL_COMMENT_RECORD_WRITE,
  materializeThreadFromRecords,
  nextMessageOrder,
  nextThreadOrder,
  readRefusalCode,
} from './comment-records.internal';
import {
  type CommentAttachmentChange,
  createCommentThreadIndex,
} from './comment-thread-index.internal';
import { createUnresolvedAnchorIndex } from './comment-unresolved-index.internal';
import {
  admitThreads,
  freezeComment,
  isCallerAbort,
  isCommentId,
  isValidChangeTarget,
  isVersion,
  normalizeBody,
  ownValue,
  prepareCommentData,
  prepareCommentThread,
  record,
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

type CommentCreationHistoryTransition = Readonly<{
  anchorId: number | null;
  attachment: HistoryRangeAnchor | null;
  hadAnchor: boolean;
  lastEncodedAnchor?: CommentAnchor | null;
  messageId: string;
  previous: CommentThread | null;
  value: CommentThread | null;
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

type CommentResolutionHistoryTransition = Readonly<{
  direction: 'redo' | 'undo';
  previous: CommentResolution;
  threadId: string;
  value: CommentResolution;
}>;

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
const MAX_TOMBSTONES = 10_000;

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

type InFlightMutation = {
  echoed:
    | Readonly<{
        anchor?: CommentAnchor;
        kind: 'upsert';
        thread: CommentThread;
      }>
    | Readonly<{ kind: 'delete'; version?: number }>
    | null;
  mutationId: string;
  superseded: boolean;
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
  const localWriteToken = Symbol('comments.local-record-write');
  let suppressNextProposeOnlyCommit = false;
  const crdtThreadIds = new Set<string>();
  const threadGenerations = new Map<string, string>();
  const messageThreadIds = new Map<string, string>();
  const threads = new Map<string, CommentThread>();
  const anchors = new Map<string, Anchor<Range>>();
  // Live anchors saved while their thread is not loaded here; they paint nothing.
  const orphans = new Map<string, Anchor<Range>>();
  // Structurally valid anchors waiting for matching content to arrive.
  const unresolvedAnchors = createUnresolvedAnchorIndex();
  let stopCommitSubscription: (() => void) | null = null;
  let stopTransactionGuard: (() => void) | null = null;
  let pendingBeforeDocument: Readonly<{
    before: EditorDocumentValue;
    version: number;
  }> | null = null;
  const trackedAnchorIds = new WeakMap<ReadonlyAnchor<AnchorValue>, string>();
  const lastLiveRanges = new Map<string, Range>();
  // Last valid encoded anchor per live thread/orphan so locally emptied text still saves.
  const lastEncodedAnchors = new Map<string, CommentAnchor>();
  // Last CRDT thread-record anchor observed or written locally so metadata updates skip re-resolution.
  const lastReconciledCrdtAnchors = new Map<string, CommentAnchor>();
  const rangesAwaitingMutate = new Map<string, Anchor<Range>>();
  const deletedVersions = new Map<string, number>();
  const localUndoTombstones = new Map<string, number>();
  const inFlightMutations = new Map<string, InFlightMutation>();
  const settledMutationIds = new Set<string>();
  const lastSettledMutationByThread = new Map<string, string>();
  const rememberSettledMutationId = (id: string, mutationId: string) => {
    if (settledMutationIds.has(mutationId)) {
      settledMutationIds.delete(mutationId);
    } else if (settledMutationIds.size >= 512) {
      const oldest = settledMutationIds.values().next().value;
      if (oldest !== undefined) settledMutationIds.delete(oldest);
    }
    settledMutationIds.add(mutationId);
    lastSettledMutationByThread.set(id, mutationId);
  };
  let sourcesByRoot = new Map<
    Anchor<Range>['root'],
    Array<{ anchor: Anchor<Range>; id: string }>
  >();
  let anchorIds = new Map<ReadonlyAnchor<AnchorValue>, string>();
  let sourceOrder = new Map<string, number>();
  let composer: {
    activateHandoff?: () => void;
    anchor: Anchor<Range>;
    excerpt: string;
    id: string;
  } | null = null;
  let snapshot: CommentsSnapshot = Object.freeze({
    issues: Object.freeze([]),
    pending: null,
    threadIds: Object.freeze([]),
    visibleThreadIds: Object.freeze([]),
  });
  let destroyed = false;
  const queues = new Map<string, Promise<void>>();
  const generations = new Map<string, number>();
  const submitHolds = new Map<Anchor<Range>, number>();

  const schemaOf = (view: Editor): CommentAnchorSchema => ({
    isInline: (element) => view.read.schema.isInline(element),
    isVoid: (element) => view.read.schema.isVoid(element),
  });

  const storedRevision = () =>
    withStoredAuthoredRead(editor, () =>
      isCrdtStorage ? computeContentRevision(editor) : editor.read.revision()
    );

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

  const recordTombstone = (id: string, version: number) => {
    const current = deletedVersions.get(id);
    if (current !== undefined && current >= version) return;
    if (deletedVersions.has(id)) {
      deletedVersions.delete(id);
    } else if (deletedVersions.size >= MAX_TOMBSTONES) {
      const oldest = deletedVersions.keys().next().value;
      if (oldest !== undefined) {
        deletedVersions.delete(oldest);
        localUndoTombstones.delete(oldest);
      }
    }
    deletedVersions.set(id, version);
  };

  const releaseIfUnheld = (id: string, anchor: Anchor<Range> | undefined) => {
    if (
      !destroyed &&
      anchor &&
      anchors.get(id) !== anchor &&
      orphans.get(id) !== anchor &&
      composer?.anchor !== anchor &&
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
    const dropped = composer;
    composer = null;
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
  let lastNotifiedSnapshot = snapshot;
  let savedAnchorTokens = new Map<string, Anchor<Range> | CommentAnchor>();
  let loadIssues: readonly CommentsLoadIssue[] = [];
  let snapshotOrphanIds: readonly string[] = [];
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
    isDestroyed: () => destroyed,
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

  const currentIssues = () => {
    snapshotOrphanIds = orphanIdsNow();
    return Object.freeze([
      ...loadIssues,
      ...snapshotOrphanIds.map((id) => ({
        code: 'orphan-anchor' as const,
        id,
      })),
    ]);
  };
  const notifySnapshotIfChanged = () => {
    if (destroyed || snapshot === lastNotifiedSnapshot) return;
    lastNotifiedSnapshot = snapshot;
    deliver(snapshotListeners, 'snapshot-listener');
  };
  const refreshIssues = () => {
    if (!sameIds(orphanIdsNow(), snapshotOrphanIds)) {
      snapshot = Object.freeze({ ...snapshot, issues: currentIssues() });
      notifySnapshotIfChanged();
    }
  };
  const announceAnchors = () => {
    if (destroyed) return;
    refreshIssues();
    const next = anchorsToSave();
    if (
      sameIds(snapshotOrphanIds, announcedOrphanIds) &&
      next.size === savedAnchorTokens.size &&
      [...next].every(([id, token]) => savedAnchorTokens.get(id) === token)
    ) {
      return;
    }
    announcedOrphanIds = snapshotOrphanIds;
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
    if (snapshot.pending === null) return snapshot;
    if (maskedSnapshot?.source !== snapshot) {
      maskedSnapshot = {
        masked: Object.freeze({ ...snapshot, pending: null }),
        source: snapshot,
      };
    }
    return maskedSnapshot.masked;
  };
  const activePresentations = createActivePresentationRegistry({
    emptyIds: EMPTY_IDS,
    isDestroyed: () => destroyed,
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
    if (destroyed || stopCommitSubscription) {
      return;
    }
    stopTransactionGuard = registerEditorTransactionGuard(
      editor,
      ({ before, commit }) => {
        if (destroyed || (anchors.size === 0 && orphans.size === 0)) {
          return undefined;
        }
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
        if (!isSnapshot && !needsNamedRootBefore) {
          return undefined;
        }
        return () => {
          pendingBeforeDocument = { before, version: commit.version };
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
      if (destroyed) return;
      const consumedProposeOnlyWrite = suppressNextProposeOnlyCommit;
      if (consumedProposeOnlyWrite) {
        suppressNextProposeOnlyCommit = false;
      }
      const isOwnRecordWrite =
        consumedProposeOnlyWrite ||
        commit.annotations[LOCAL_COMMENT_RECORD_WRITE.key] === localWriteToken;
      const isSnapshotCommit = commit.tags.includes('collaboration-snapshot');
      const isReplaceCommit = commit.changed.hasAny('replace');
      const hasCrdtRecordDeltas =
        isCrdtStorage &&
        !isOwnRecordWrite &&
        (commit.changed.hasAny('records') ||
          isSnapshotCommit ||
          isReplaceCommit);

      if (
        !hasCrdtRecordDeltas &&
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
                inFlightMutations.has(id) ||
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
                    if (!isOrphan && crdtThreadIds.has(id)) {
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
                  if (!isOrphan && crdtThreadIds.has(id)) {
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
                  if (crdtThreadIds.has(id)) {
                    reverifiedLiveIds.add(id);
                  }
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
                    const exists = editor.read
                      .roots()
                      .some((entry) => entry.root === root);
                    if (exists && byElement) {
                      for (const child of editor.read.root(root)) {
                        collectElementIds(child, byElement, true);
                      }
                    }
                    return;
                  }

                  const children =
                    root === undefined
                      ? editor.read.children()
                      : editor.read.roots().some((entry) => entry.root === root)
                        ? editor.read.root(root)
                        : null;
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

                const children =
                  raw.root === undefined
                    ? editor.read.children()
                    : editor.read
                          .roots()
                          .some((entry) => entry.root === raw.root)
                      ? editor.read.root(raw.root)
                      : null;
                if (!children || children.length === 0) return null;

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
                      const cacheKey = `${targetRootKey}|${firstParent.join(',')}|${minIdx}:${maxIdx}`;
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
                            path: [...firstParent, index],
                          });
                        }
                      }
                      const built = buildCommentSliceStream(
                        sliceEntries,
                        schemaOf(editor)
                      );
                      sliceStreamCache.set(cacheKey, built);
                      return built;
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
                const cacheKey = `${targetRootKey}||${minTop}:${maxTop}`;
                if (sliceStreamCache.has(cacheKey)) {
                  return sliceStreamCache.get(cacheKey) ?? null;
                }
                const sliceEntries: Array<
                  Readonly<{ node: Descendant; path: Path }>
                > = [];
                for (let index = minTop; index <= maxTop; index += 1) {
                  const node = children[index];
                  if (node) sliceEntries.push({ node, path: [index] });
                }
                const built = buildCommentSliceStream(
                  sliceEntries,
                  schemaOf(editor)
                );
                sliceStreamCache.set(cacheKey, built);
                return built;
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

      if (hasCrdtRecordDeltas) {
        reconcileCrdtRecordsFromCommit(
          commit,
          isSnapshotCommit || isReplaceCommit,
          isSnapshotCommit,
          snapshotDetachedIds
        );
      }

      const crdtAnchorRefreshIds = new Set<string>();
      for (const id of reverifiedLiveIds) {
        if (crdtThreadIds.has(id) && anchors.has(id)) {
          crdtAnchorRefreshIds.add(id);
        }
      }
      if (
        isCrdtStorage &&
        isReplaceCommit &&
        !isOwnRecordWrite &&
        !isSnapshotCommit &&
        !commit.tags.includes('collaboration')
      ) {
        for (const id of crdtThreadIds) {
          if (anchors.has(id)) {
            crdtAnchorRefreshIds.add(id);
          }
        }
      }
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
            if (anchors.get(id) === anchor && crdtThreadIds.has(id)) {
              crdtAnchorRefreshIds.add(id);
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

      if (
        isCrdtStorage &&
        !isOwnRecordWrite &&
        !isSnapshotCommit &&
        !commit.tags.includes('collaboration') &&
        crdtThreadIds.size > 0 &&
        (commit.changed.hasAny('document') || isReplaceCommit)
      ) {
        refreshCrdtAnchorsAfterLocalEdit(commit, crdtAnchorRefreshIds);
      }
    });
  };

  const refreshCrdtAnchorsAfterLocalEdit = (
    commit: EditorCommit,
    anchorCandidates: Set<string>
  ) => {
    // Also detect in-place equal-length text replacements inside blocks holding CRDT anchors.
    const rootsToCheck = new Set<NamedRootKey | undefined>();
    for (const id of crdtThreadIds) {
      const live = anchors.get(id);
      if (live) rootsToCheck.add(live.root);
    }
    const touchedTextKeys = new Set<NodeKey>();
    for (const root of rootsToCheck) {
      for (const key of commit.changed.nodeKeys('text', root)) {
        touchedTextKeys.add(key);
      }
    }
    if (touchedTextKeys.size > 0) {
      withStoredAuthoredRead(editor, () => {
        for (const id of crdtThreadIds) {
          if (anchorCandidates.has(id)) continue;
          const live = anchors.get(id);
          if (!live) continue;
          const range = resolveStoredAnchor(live);
          if (!range) continue;
          const startKey = editor.key(RangeApi.start(range).path);
          const endKey = editor.key(RangeApi.end(range).path);
          if (
            (startKey && touchedTextKeys.has(startKey)) ||
            (endKey && touchedTextKeys.has(endKey))
          ) {
            anchorCandidates.add(id);
          }
        }
      });
    }
    if (anchorCandidates.size === 0) return;

    const patches: Array<Readonly<{ anchor: CommentAnchor; id: string }>> = [];
    let cachedRevision: string | undefined;
    const readRevision = () => {
      cachedRevision ??= storedRevision();
      return cachedRevision;
    };

    for (const id of anchorCandidates) {
      if (!crdtThreadIds.has(id)) continue;
      const live = anchors.get(id);
      if (!live) continue;
      const range = withStoredAuthoredRead(editor, () => {
        const resolved = resolveStoredAnchor(live);
        return resolved && !editor.read.ranges.isEmpty(resolved)
          ? resolved
          : null;
      });
      if (!range) continue;
      const fresh = encodeLiveRange(range, readRevision);
      if (!fresh) continue;
      const existingRec = editor.read.records.get(commentThreadsRecordSet, id);
      if (!existingRec) continue;
      const existingAnchor = existingRec.anchor as
        | CommentAnchor
        | null
        | undefined;
      // A synced rewrite that only refreshes the quote context would fan out
      // to every peer on each keystroke next to the anchor.
      if (existingAnchor && commentAnchorStillResolves(existingAnchor, fresh)) {
        continue;
      }
      lastEncodedAnchors.set(id, fresh);
      lastReconciledCrdtAnchors.set(id, fresh);
      patches.push({ anchor: fresh, id });
    }
    if (patches.length === 0) return;

    try {
      editor.update.result((tx) => {
        tx.tags.add('history-skip');
        tx.annotations.set(LOCAL_COMMENT_RECORD_WRITE, localWriteToken);
        for (const { anchor, id } of patches) {
          if (editor.read.records.has(commentThreadsRecordSet, id)) {
            tx.records.patch(commentThreadsRecordSet, id, {
              set: { anchor: anchor as unknown as EditorJsonValue },
            });
          }
        }
      });
    } catch {
      // Best-effort anchor refresh; live anchor remains mapped locally.
    }
  };

  const reconcileCrdtRecordsFromCommit = (
    commit: EditorCommit,
    fullSync: boolean,
    isSnapshotCommit: boolean,
    snapshotDetachedIds: ReadonlySet<string>
  ) => {
    const affectedThreadIds = new Set<string>();
    const threadRecordChangedIds = new Set<string>();
    if (fullSync) {
      for (const id of editor.read.records.ids(commentThreadsRecordSet)) {
        affectedThreadIds.add(id);
        if (isSnapshotCommit) threadRecordChangedIds.add(id);
      }
      for (const id of crdtThreadIds) {
        affectedThreadIds.add(id);
      }
      if (!isSnapshotCommit) {
        for (const delta of commit.changed.records(commentThreadsRecordSet)) {
          threadRecordChangedIds.add(delta.id);
        }
      }
    } else {
      for (const delta of commit.changed.records(commentThreadsRecordSet)) {
        affectedThreadIds.add(delta.id);
        threadRecordChangedIds.add(delta.id);
      }
      for (const delta of commit.changed.records(commentMessagesRecordSet)) {
        if (delta.action === 'drop') {
          const mappedThreadId = messageThreadIds.get(delta.id);
          if (mappedThreadId) affectedThreadIds.add(mappedThreadId);
          messageThreadIds.delete(delta.id);
        } else {
          const msgRec = editor.read.records.get(
            commentMessagesRecordSet,
            delta.id
          );
          if (msgRec && typeof msgRec.threadId === 'string') {
            affectedThreadIds.add(msgRec.threadId);
            messageThreadIds.set(delta.id, msgRec.threadId);
          }
        }
      }
    }
    if (affectedThreadIds.size === 0) return;

    const changedIds = new Set<string>();
    const visibilityChangedIds = new Set<string>();
    const anchorsChangedIds = new Set<string>();
    const idsToPrune = new Set<string>();
    const streamCache = new Map<string, CommentRootStream | null>();
    let cachedRevision: string | undefined;
    const readRevision = () => {
      cachedRevision ??= storedRevision();
      return cachedRevision;
    };

    for (const id of affectedThreadIds) {
      const materialized = materializeThreadFromRecords(editor, id);
      if (!materialized) {
        if (!crdtThreadIds.has(id) && !threads.has(id)) continue;
        // Only prune threads owned by CRDT records (never wipe external/applyRemote threads).
        if (!crdtThreadIds.has(id)) continue;
        crdtThreadIds.delete(id);
        threadGenerations.delete(id);
        const existing = threads.get(id);
        const previousAnchor = anchors.get(id);
        const previousOrphan = orphans.get(id);
        const hadUnresolved = unresolvedAnchors.has(id);
        threads.delete(id);
        anchors.delete(id);
        orphans.delete(id);
        lastLiveRanges.delete(id);
        deleteUnresolvedAnchor(id);
        lastEncodedAnchors.delete(id);
        lastReconciledCrdtAnchors.delete(id);
        if (queues.has(id)) {
          generations.set(id, (generations.get(id) ?? 0) + 1);
        }
        releaseIfUnheld(id, previousAnchor);
        releaseIfUnheld(id, previousOrphan);
        if (existing || previousAnchor || previousOrphan || hadUnresolved) {
          changedIds.add(id);
          if (existing) {
            visibilityChangedIds.add(id);
            idsToPrune.add(id);
          }
          if (previousAnchor || previousOrphan || hadUnresolved) {
            anchorsChangedIds.add(id);
          }
        }
        continue;
      }

      const {
        anchor: rawAnchor,
        generation,
        messageRecordKeys,
        thread,
      } = materialized;
      crdtThreadIds.add(id);
      threadGenerations.set(id, generation);
      for (const key of messageRecordKeys) {
        messageThreadIds.set(key, id);
      }

      const existing = threads.get(id);
      const previousAnchor = anchors.get(id);
      const previousOrphan = orphans.get(id);
      const hasLiveAnchor = hasAttachedLiveAnchor(previousAnchor);
      const threadChanged = !existing || !isEqual(existing, thread);
      let anchorTouched = false;

      if (thread.target.type === 'range') {
        if (snapshotDetachedIds.has(id)) {
          // Keep just-detached snapshot anchor unresolved rather than re-attaching via Tier 3.
        } else if (hasLiveAnchor) {
          orphans.delete(id);
          deleteUnresolvedAnchor(id);
          if (
            rawAnchor &&
            threadRecordChangedIds.has(id) &&
            !isEqual(lastReconciledCrdtAnchors.get(id), rawAnchor)
          ) {
            const resolved = resolveAnchorPayload(rawAnchor, {
              allowTier3: false,
              currentRevision: readRevision(),
              streamCache,
            });
            lastReconciledCrdtAnchors.set(id, rawAnchor);
            if (resolved) {
              const currentRange = previousAnchor
                ? withStoredAuthoredRead(editor, () =>
                    resolveStoredAnchor(previousAnchor)
                  )
                : null;
              if (
                !currentRange ||
                !RangeApi.equals(currentRange, resolved.range)
              ) {
                const live = anchorAt(resolved.range);
                anchors.set(id, live);
                trackLiveRange(id, live);
                if (previousAnchor && previousAnchor !== live) {
                  releaseIfUnheld(id, previousAnchor);
                }
                anchorTouched = true;
              }
              lastEncodedAnchors.set(id, resolved.encoded);
            }
          }
        } else if (rawAnchor) {
          lastReconciledCrdtAnchors.set(id, rawAnchor);
          const preservedCollapsedAnchor = previousAnchor ?? previousOrphan;
          const resolved = resolveAnchorPayload(rawAnchor, {
            allowTier3: !preservedCollapsedAnchor,
            currentRevision: readRevision(),
            streamCache,
          });
          orphans.delete(id);
          if (resolved) {
            deleteUnresolvedAnchor(id);
            const live = anchorAt(resolved.range);
            anchors.set(id, live);
            trackLiveRange(id, live);
            lastEncodedAnchors.set(id, resolved.encoded);
            if (previousAnchor && previousAnchor !== live) {
              releaseIfUnheld(id, previousAnchor);
            }
            if (previousOrphan && previousOrphan !== live) {
              releaseIfUnheld(id, previousOrphan);
            }
            anchorTouched = true;
          } else {
            if (preservedCollapsedAnchor) {
              anchors.set(id, preservedCollapsedAnchor);
            } else {
              anchors.delete(id);
            }
            if (!isEqual(unresolvedAnchors.get(id), rawAnchor)) {
              setUnresolvedAnchor(id, rawAnchor);
              anchorTouched = true;
            }
          }
        }
      } else if (
        previousAnchor ||
        previousOrphan ||
        unresolvedAnchors.has(id)
      ) {
        anchors.delete(id);
        orphans.delete(id);
        lastLiveRanges.delete(id);
        deleteUnresolvedAnchor(id);
        lastEncodedAnchors.delete(id);
        lastReconciledCrdtAnchors.delete(id);
        releaseIfUnheld(id, previousAnchor);
        releaseIfUnheld(id, previousOrphan);
        anchorTouched = true;
      }

      if (!threadChanged && !anchorTouched) continue;

      threads.set(id, thread);
      changedIds.add(id);
      if (
        Boolean(existing) !== Boolean(thread) ||
        Boolean(existing?.resolution) !== Boolean(thread.resolution)
      ) {
        visibilityChangedIds.add(id);
      }
      if (thread.resolution) {
        idsToPrune.add(id);
      }
      if (anchorTouched) {
        anchorsChangedIds.add(id);
      }
    }

    if (changedIds.size === 0) return;

    rebuildSnapshot();
    let announce = () => {
      if (visibilityChangedIds.size > 0) {
        refreshIds([...visibilityChangedIds]);
      }
    };
    if (anchorsChangedIds.size > 0) {
      syncSource();
      announce = refreshViews([...anchorsChangedIds]);
    }
    idsToPrune.forEach((id) => pruneActiveId(id));
    announce();
    publish({ threads: [...changedIds] });
  };

  const seed = store.get('initialComments');
  let initialComments = seed === null ? null : admitThreads(seed);
  if (initialComments) {
    initialComments.threads.forEach((thread, id) => threads.set(id, thread));
  }
  snapshot = Object.freeze({
    ...snapshot,
    threadIds: Object.freeze([...threads.keys()]),
    visibleThreadIds: Object.freeze(
      [...threads.values()]
        .filter((thread) => !thread.resolution)
        .map((thread) => thread.id)
    ),
  });
  lastNotifiedSnapshot = snapshot;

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
    const existingCrdtThreads = isCrdtStorage
      ? editor.read.records.ordered(commentThreadsRecordSet)
      : [];

    if (existingCrdtThreads.length > 0) {
      // CRDT records are the single source of truth when already present in the document.
      threads.clear();
      const streamCache = new Map<string, CommentRootStream | null>();
      const revision = storedRevision();

      for (const [entryId] of existingCrdtThreads) {
        const materialized = materializeThreadFromRecords(editor, entryId);
        if (!materialized) continue;
        const {
          anchor: rawAnchor,
          generation,
          messageRecordKeys,
          thread,
        } = materialized;
        crdtThreadIds.add(thread.id);
        threadGenerations.set(thread.id, generation);
        for (const key of messageRecordKeys) {
          messageThreadIds.set(key, thread.id);
        }
        threads.set(thread.id, thread);
        if (thread.target.type === 'range' && rawAnchor) {
          lastReconciledCrdtAnchors.set(thread.id, rawAnchor);
          const resolved = resolveAnchorPayload(rawAnchor, {
            allowTier3: true,
            currentRevision: revision,
            streamCache,
          });
          if (resolved) {
            const live = anchorAt(resolved.range);
            anchors.set(thread.id, live);
            trackLiveRange(thread.id, live);
            lastEncodedAnchors.set(thread.id, resolved.encoded);
          } else {
            setUnresolvedAnchor(thread.id, rawAnchor);
          }
        }
      }
      rebuildSnapshot();
    } else if (initialComments) {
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
      snapshot = Object.freeze({ ...snapshot, issues: currentIssues() });
    }
    initialComments = null;
    announcedOrphanIds = snapshotOrphanIds;
    lastNotifiedSnapshot = snapshot;
    savedAnchorTokens = anchorsToSave();
    ensureCommitSubscription();
    registerHistoryOwners();
    syncSource();
    refreshViews()();
  };

  const rebuildSnapshot = (options: { handoff?: boolean } = {}) => {
    const threadIds = retainIds(snapshot.threadIds, [...threads.keys()]);
    const visibleThreadIds = retainIds(
      snapshot.visibleThreadIds,
      threadIds.filter((key) => !threads.get(key)?.resolution)
    );
    const issuesChanged = !sameIds(orphanIdsNow(), snapshotOrphanIds);
    const nextIssues = issuesChanged ? currentIssues() : snapshot.issues;
    if (
      options.handoff ||
      issuesChanged ||
      threadIds !== snapshot.threadIds ||
      visibleThreadIds !== snapshot.visibleThreadIds
    ) {
      snapshot = Object.freeze({
        ...snapshot,
        issues: nextIssues,
        pending: options.handoff ? null : snapshot.pending,
        threadIds,
        visibleThreadIds,
      });
    }
  };

  const setThread = (
    id: string,
    thread: CommentThread | null,
    anchor?: Anchor<Range>,
    afterWrite?: () => void,
    encodedAnchor?: CommentAnchor | null,
    activateHandoff?: () => void
  ) => {
    const previous = threads.get(id);
    const previousAnchor = anchors.get(id);
    const previousOrphan = orphans.get(id);
    if (thread) {
      threads.set(id, thread);
      if (anchor) {
        anchors.set(id, anchor);
        deleteUnresolvedAnchor(id);
      }
      if (encodedAnchor) {
        lastEncodedAnchors.set(id, encodedAnchor);
      }
      orphans.delete(id);
    } else {
      threads.delete(id);
      anchors.delete(id);
      if (!orphans.has(id)) {
        deleteUnresolvedAnchor(id);
        lastEncodedAnchors.delete(id);
      }
      if (queues.has(id)) generations.set(id, (generations.get(id) ?? 0) + 1);
      else generations.delete(id);
    }
    const retiredComposer = thread && composer?.id === id ? composer : null;
    const handoff = retiredComposer !== null;
    if (handoff) composer = null;
    const visibilityChanged =
      Boolean(previous) !== Boolean(thread) ||
      Boolean(previous?.resolution) !== Boolean(thread?.resolution);
    rebuildSnapshot({ handoff });
    let announce = () => {
      if (visibilityChanged) refreshIds([id]);
    };
    if (previousAnchor !== anchors.get(id)) {
      syncSource();
      releaseIfUnheld(id, previousAnchor);
      announce = refreshViews([id]);
    }
    releaseIfUnheld(id, previousOrphan);
    releaseIfUnheld(id, retiredComposer?.anchor);
    if (handoff && activateHandoff && thread && !thread.resolution) {
      runEditorObserver(editor, 'after-commit', activateHandoff, 'comments');
    }
    if (afterWrite) {
      runEditorObserver(editor, 'after-commit', afterWrite, 'comments');
    }
    const current = threads.get(id);
    if (!current || current.resolution) {
      pruneActiveId(id);
    }
    announce();
    publish({ threads: [id] });
  };

  const applyRemoteUpdate = (update: CommentRemoteUpdate): boolean => {
    if (destroyed) return false;
    if (!record(update)) {
      throw new Error('applyRemote requires an update object');
    }
    const upsertsInput = update.upserts ?? [];
    const deletesInput = update.deletes ?? [];
    if (!Array.isArray(upsertsInput) || !Array.isArray(deletesInput)) {
      throw new Error('applyRemote upserts and deletes must be arrays');
    }

    const preparedUpserts: Array<
      Readonly<{
        anchor?: CommentAnchor;
        mutationId?: string;
        thread: CommentThread;
      }>
    > = [];
    for (const item of upsertsInput) {
      if (!record(item)) throw new Error('Invalid remote comment upsert');
      const thread = prepareCommentThread(item.thread);
      const anchor =
        item.anchor !== undefined
          ? prepareCommentAnchor(item.anchor)
          : undefined;
      if (anchor && thread.target.type !== 'range') {
        throw new Error('Remote comment anchor requires a range target');
      }
      if (
        item.mutationId !== undefined &&
        typeof item.mutationId !== 'string'
      ) {
        throw new Error('Invalid remote comment mutationId');
      }
      const { mutationId } = item;
      preparedUpserts.push({ anchor, mutationId, thread });
    }

    const preparedDeletes: Array<
      Readonly<{ id: string; mutationId?: string; version?: number }>
    > = [];
    for (const item of deletesInput) {
      if (!record(item) || !isCommentId(item.id)) {
        throw new Error('Invalid remote comment delete');
      }
      if (item.version !== undefined && !isVersion(item.version)) {
        throw new Error('Invalid remote comment delete version');
      }
      if (
        item.mutationId !== undefined &&
        typeof item.mutationId !== 'string'
      ) {
        throw new Error('Invalid remote comment delete mutationId');
      }
      const { mutationId } = item;
      preparedDeletes.push({
        id: item.id,
        mutationId,
        version: item.version,
      });
    }

    const changedIds = new Set<string>();
    const visibilityChangedIds = new Set<string>();
    const anchorsChangedIds = new Set<string>();
    const idsToPrune = new Set<string>();
    let retiredComposer: typeof composer = null;
    const streamCache = new Map<string, CommentRootStream | null>();
    let currentRevision: string | undefined;
    const readCurrentRevision = () => {
      currentRevision ??= storedRevision();
      return currentRevision;
    };

    const bufferedEchoVersionOf = (
      entry: InFlightMutation | undefined
    ): number | undefined => {
      if (!entry?.echoed) return undefined;
      return entry.echoed.kind === 'upsert'
        ? entry.echoed.thread.version
        : entry.echoed.version;
    };

    for (const upsert of preparedUpserts) {
      const { anchor: rawAnchor, mutationId, thread } = upsert;
      const { id } = thread;
      const inFlight = inFlightMutations.get(id);

      if (mutationId !== undefined && inFlight?.mutationId === mutationId) {
        const prevEchoVer = bufferedEchoVersionOf(inFlight);
        if (
          prevEchoVer === undefined ||
          (thread.version !== undefined && thread.version >= prevEchoVer)
        ) {
          inFlight.echoed = { anchor: rawAnchor, kind: 'upsert', thread };
        }
        continue;
      }
      if (mutationId !== undefined && settledMutationIds.has(mutationId)) {
        const settledExisting = threads.get(id);
        const settledTombstone = deletedVersions.get(id);
        const advancesVersion =
          settledExisting !== undefined &&
          thread.version !== undefined &&
          (settledTombstone === undefined ||
            thread.version > settledTombstone) &&
          (settledExisting.version !== undefined
            ? thread.version > settledExisting.version
            : !inFlight &&
              lastSettledMutationByThread.get(id) === mutationId &&
              isEqual({ ...settledExisting, version: thread.version }, thread));
        if (!advancesVersion) {
          continue;
        }
      }

      const echoVersion = bufferedEchoVersionOf(inFlight);
      if (
        echoVersion !== undefined &&
        (thread.version === undefined || thread.version <= echoVersion)
      ) {
        continue;
      }

      const tombstone = deletedVersions.get(id);
      if (
        tombstone !== undefined &&
        (thread.version === undefined || thread.version <= tombstone)
      ) {
        continue;
      }

      const existing = threads.get(id);
      if (
        existing?.version !== undefined &&
        (thread.version === undefined || thread.version < existing.version)
      ) {
        continue;
      }

      const previousAnchor = anchors.get(id);
      const previousOrphan = orphans.get(id);
      const matchingComposer = composer?.id === id ? composer : null;
      const hasLiveAnchor = hasAttachedLiveAnchor(previousAnchor);
      const hasLiveOrphan = hasAttachedLiveAnchor(previousOrphan);
      const hasLiveComposerAnchor = hasAttachedLiveAnchor(
        matchingComposer?.anchor
      );
      const sameVersionOrBody =
        existing !== undefined &&
        (existing.version !== undefined && thread.version === existing.version
          ? isEqual(existing, thread)
          : existing.version === undefined &&
            thread.version === undefined &&
            isEqual(existing, thread));
      const needsAnchorUpdate =
        thread.target.type === 'range'
          ? !hasLiveAnchor &&
            (Boolean(previousOrphan) ||
              Boolean(matchingComposer) ||
              (Boolean(rawAnchor) &&
                !isEqual(unresolvedAnchors.get(id), rawAnchor)))
          : Boolean(
              previousAnchor ||
              previousOrphan ||
              matchingComposer ||
              unresolvedAnchors.has(id)
            );

      if (sameVersionOrBody && !needsAnchorUpdate && !matchingComposer) {
        continue;
      }

      if (tombstone !== undefined) {
        deletedVersions.delete(id);
      }
      localUndoTombstones.delete(id);
      lastSettledMutationByThread.delete(id);

      if (inFlight) {
        inFlight.superseded = true;
      }
      if (queues.has(id)) {
        generations.set(id, (generations.get(id) ?? 0) + 1);
      }

      let anchorTouched = false;

      if (thread.target.type === 'range') {
        const promotedLiveAnchor = hasLiveOrphan
          ? previousOrphan
          : hasLiveComposerAnchor
            ? matchingComposer?.anchor
            : undefined;
        const preservedCollapsedAnchor =
          previousAnchor ?? previousOrphan ?? matchingComposer?.anchor;

        if (hasLiveAnchor) {
          // Keep the live anchor tracking local edits instead of replacing it with a stale wire anchor.
          orphans.delete(id);
          deleteUnresolvedAnchor(id);
        } else if (promotedLiveAnchor) {
          orphans.delete(id);
          deleteUnresolvedAnchor(id);
          anchors.set(id, promotedLiveAnchor);
          if (rawAnchor && !lastEncodedAnchors.has(id)) {
            lastEncodedAnchors.set(id, rawAnchor);
          }
          anchorTouched = true;
        } else if (rawAnchor) {
          // While a collapsed live anchor (attached, orphan, or pending composer)
          // exists, resolve only Tier 1/2 (never Tier 3 cross-document teleportation)
          // and keep the collapsed live anchor intact for local Undo while parking
          // the wire anchor for cross-peer delete-then-undo recovery.
          const resolved = resolveAnchorPayload(rawAnchor, {
            allowTier3: !preservedCollapsedAnchor,
            currentRevision: readCurrentRevision(),
            streamCache,
          });
          orphans.delete(id);
          if (resolved) {
            deleteUnresolvedAnchor(id);
            const live = anchorAt(resolved.range);
            anchors.set(id, live);
            lastEncodedAnchors.set(id, resolved.encoded);
          } else {
            if (preservedCollapsedAnchor) {
              anchors.set(id, preservedCollapsedAnchor);
            } else {
              anchors.delete(id);
            }
            setUnresolvedAnchor(id, rawAnchor);
          }
          anchorTouched = true;
        } else if (
          preservedCollapsedAnchor &&
          preservedCollapsedAnchor !== previousAnchor
        ) {
          orphans.delete(id);
          deleteUnresolvedAnchor(id);
          anchors.set(id, preservedCollapsedAnchor);
          anchorTouched = true;
        }
      } else {
        if (previousAnchor) {
          anchors.delete(id);
          anchorTouched = true;
        }
        orphans.delete(id);
        deleteUnresolvedAnchor(id);
        lastEncodedAnchors.delete(id);
        lastReconciledCrdtAnchors.delete(id);
      }

      const hadThread = Boolean(existing);
      const prevResolved = Boolean(existing?.resolution);
      const nextResolved = Boolean(thread.resolution);
      const threadChanged = !existing || !isEqual(existing, thread);

      threads.set(id, thread);
      if (matchingComposer && composer === matchingComposer) {
        composer = null;
        retiredComposer = matchingComposer;
      }

      if (anchorTouched || previousAnchor !== anchors.get(id)) {
        anchorsChangedIds.add(id);
        releaseIfUnheld(id, previousAnchor);
      }
      if (previousOrphan && previousOrphan !== anchors.get(id)) {
        releaseIfUnheld(id, previousOrphan);
      }
      if (threadChanged || anchorTouched || matchingComposer) {
        changedIds.add(id);
      }
      if (!hadThread || prevResolved !== nextResolved) {
        visibilityChangedIds.add(id);
      }
      if (nextResolved) {
        idsToPrune.add(id);
      } else {
        idsToPrune.delete(id);
      }
    }

    for (const del of preparedDeletes) {
      const { id, mutationId, version } = del;
      const inFlight = inFlightMutations.get(id);

      if (mutationId !== undefined && inFlight?.mutationId === mutationId) {
        const prevEchoVer = bufferedEchoVersionOf(inFlight);
        if (
          prevEchoVer === undefined ||
          (version !== undefined && version >= prevEchoVer)
        ) {
          inFlight.echoed = { kind: 'delete', version };
        }
        continue;
      }
      if (mutationId !== undefined && settledMutationIds.has(mutationId)) {
        const settledTombstone = deletedVersions.get(id);
        if (
          !threads.has(id) &&
          version !== undefined &&
          (settledTombstone === undefined || version > settledTombstone)
        ) {
          recordTombstone(id, version);
          if (localUndoTombstones.has(id)) {
            localUndoTombstones.set(id, version);
          }
        }
        continue;
      }

      const echoVersion = bufferedEchoVersionOf(inFlight);
      if (
        echoVersion !== undefined &&
        (version === undefined || version <= echoVersion)
      ) {
        continue;
      }

      const tombstone = deletedVersions.get(id);
      if (tombstone !== undefined) {
        if (version === undefined || version <= tombstone) {
          continue;
        }
        recordTombstone(id, version);
      }

      const existing = threads.get(id);
      if (
        existing?.version !== undefined &&
        (version === undefined || version < existing.version)
      ) {
        continue;
      }

      if (version !== undefined) {
        recordTombstone(id, version);
      }
      localUndoTombstones.delete(id);
      lastSettledMutationByThread.delete(id);

      if (inFlight) {
        inFlight.superseded = true;
      }
      if (queues.has(id)) {
        generations.set(id, (generations.get(id) ?? 0) + 1);
      } else {
        generations.delete(id);
      }

      const previousAnchor = anchors.get(id);
      const previousOrphan = orphans.get(id);
      const hadUnresolved = deleteUnresolvedAnchor(id);
      const hadThread = threads.delete(id);

      anchors.delete(id);
      orphans.delete(id);
      lastEncodedAnchors.delete(id);
      rangesAwaitingMutate.delete(id);

      if (previousAnchor) {
        anchorsChangedIds.add(id);
        releaseIfUnheld(id, previousAnchor);
      }
      if (previousOrphan) {
        releaseIfUnheld(id, previousOrphan);
      }
      if (hadThread || previousAnchor || previousOrphan || hadUnresolved) {
        changedIds.add(id);
      }
      if (hadThread) {
        visibilityChangedIds.add(id);
      }
      idsToPrune.add(id);
    }

    if (
      changedIds.size === 0 &&
      anchorsChangedIds.size === 0 &&
      visibilityChangedIds.size === 0 &&
      idsToPrune.size === 0 &&
      retiredComposer === null
    ) {
      return true;
    }

    rebuildSnapshot({ handoff: retiredComposer !== null });
    const changedList = [...changedIds];
    let announce = () => {
      if (visibilityChangedIds.size > 0) refreshIds([...visibilityChangedIds]);
    };
    if (anchorsChangedIds.size > 0) {
      syncSource();
      const refreshedIds =
        visibilityChangedIds.size > 0
          ? [...new Set([...anchorsChangedIds, ...visibilityChangedIds])]
          : [...anchorsChangedIds];
      announce = refreshViews(refreshedIds);
    }
    if (retiredComposer) {
      releaseIfUnheld(retiredComposer.id, retiredComposer.anchor);
      const retiredThread = threads.get(retiredComposer.id);
      if (
        retiredThread &&
        !retiredThread.resolution &&
        retiredComposer.activateHandoff
      ) {
        runEditorObserver(
          editor,
          'after-commit',
          retiredComposer.activateHandoff,
          'comments'
        );
      }
    }
    for (const id of idsToPrune) {
      const finalThread = threads.get(id);
      if (!finalThread || finalThread.resolution) {
        pruneActiveId(id);
      }
    }
    announce();
    publish({ threads: changedList });

    return true;
  };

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
        if (destroyed || generation !== (generations.get(id) ?? 0)) {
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
          if (destroyed || generation !== (generations.get(id) ?? 0)) {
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
          if (destroyed || generation !== (generations.get(id) ?? 0)) {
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

  type CrdtHistoryRecordSpec =
    | Readonly<{
        kind: 'creation';
        step: CommentCreationHistoryTransition;
      }>
    | Readonly<{
        kind: 'resolution';
        step: CommentResolutionHistoryTransition;
      }>;

  type CrdtWriteRequest = Readonly<{
    commandEditor: RuntimeAnyEditor;
    createHistoryStep?: (
      canonical: CommentThread
    ) => CrdtHistoryRecordSpec | null;
    operation: CommentOperation;
  }>;

  const commitCrdtMutation = (
    id: string,
    previous: CommentThread | null,
    canonical: CommentThread | null,
    anchor: Anchor<Range> | undefined,
    encodedAnchor: CommentAnchor | null | undefined,
    crdtWrite: CrdtWriteRequest,
    afterWrite?: () => void,
    activateHandoff?: () => void
  ): CommentMutationResult => {
    const prevThread = threads.get(id);
    const prevAnchor = anchors.get(id);
    const prevOrphan = orphans.get(id);
    const prevUnresolved = unresolvedAnchors.get(id);
    const prevLastEncoded = lastEncodedAnchors.get(id);
    const prevLastLiveRange = lastLiveRanges.get(id);
    const prevComposer = composer;
    const prevSnapshot = snapshot;
    const prevCrdtTracked = crdtThreadIds.has(id);
    const prevGeneration = threadGenerations.get(id);

    const existingRec = editor.read.records.get(commentThreadsRecordSet, id);
    let nextGeneration: string | undefined = prevGeneration;
    let nextCrdtTracked = prevCrdtTracked;
    const addedMessageKeys: string[] = [];
    const droppedMessageKeys: string[] = [];
    let hasRecordOps = false;

    const currentAnchorForThread = (
      source: CommentThread
    ): CommentAnchor | null => {
      if (source.target.type !== 'range') return null;
      if (encodedAnchor) return encodedAnchor;
      const live = anchors.get(source.id);
      if (live) {
        const range = withStoredAuthoredRead(editor, () => {
          const resolved = resolveStoredAnchor(live);
          return resolved && !editor.read.ranges.isEmpty(resolved)
            ? resolved
            : null;
        });
        if (range) {
          const encoded = encodeStoredRange(range, storedRevision());
          if (encoded) return encoded;
        }
      }
      return (
        lastEncodedAnchors.get(source.id) ??
        unresolvedAnchors.get(source.id) ??
        null
      );
    };

    let applyCrdtOps: (tx: EditorUpdateTransaction) => void = () => {};

    if (canonical === null) {
      if (existingRec) {
        hasRecordOps = true;
        const dropGen = existingRec.generation;
        const indexedKeys = editor.read.index(
          commentMessagesByThreadIndex,
          encodeThreadGenerationKey(id, dropGen)
        );
        const keysToDrop = new Set<string>(indexedKeys);
        for (const msg of previous?.messages ?? []) {
          keysToDrop.add(encodeMessageRecordKey(id, dropGen, msg.id));
        }
        droppedMessageKeys.push(...keysToDrop);
        applyCrdtOps = (tx) => {
          for (const key of keysToDrop) {
            if (editor.read.records.has(commentMessagesRecordSet, key)) {
              tx.records.drop(commentMessagesRecordSet, key);
            }
          }
          tx.records.drop(commentThreadsRecordSet, id);
        };
      }
      nextCrdtTracked = false;
      nextGeneration = undefined;
    } else if (crdtWrite.operation === 'createThread') {
      hasRecordOps = true;
      // Mint a fresh generation on every create/redo so stale offline replies from a deleted generation never resurrect.
      const generation = nanoid();
      const threadOrder = nextThreadOrder(editor);
      const threadPayload = buildThreadRecord(
        canonical,
        encodedAnchor,
        threadOrder,
        generation
      );
      const messageWrites: Array<
        Readonly<{
          key: string;
          payload: ReturnType<typeof buildMessageRecord>;
        }>
      > = [];
      let prevOrder: string | null = null;
      for (const msg of canonical.messages) {
        const msgOrder = fractionalKeyBetween(prevOrder, null);
        prevOrder = msgOrder;
        const key = encodeMessageRecordKey(id, generation, msg.id);
        addedMessageKeys.push(key);
        messageWrites.push({
          key,
          payload: buildMessageRecord(id, generation, msg, msgOrder),
        });
      }
      nextGeneration = generation;
      nextCrdtTracked = true;
      applyCrdtOps = (tx) => {
        tx.records.put(commentThreadsRecordSet, id, threadPayload);
        for (const item of messageWrites) {
          tx.records.put(commentMessagesRecordSet, item.key, item.payload);
        }
      };
    } else if (previous) {
      hasRecordOps = true;
      const needsMaterialize = !existingRec;
      const generation = existingRec?.generation ?? prevGeneration ?? 'seed';
      const seedWrites: Array<
        Readonly<{
          key: string;
          payload: ReturnType<typeof buildMessageRecord>;
        }>
      > = [];
      let seedLastOrder: string | null = null;
      let seedThreadPayload: ReturnType<typeof buildThreadRecord> | null = null;

      if (needsMaterialize) {
        seedThreadPayload = buildThreadRecord(
          previous,
          currentAnchorForThread(previous),
          nextThreadOrder(editor),
          generation
        );
        for (const msg of previous.messages) {
          const msgOrder = fractionalKeyBetween(seedLastOrder, null);
          seedLastOrder = msgOrder;
          const key = encodeMessageRecordKey(id, generation, msg.id);
          addedMessageKeys.push(key);
          seedWrites.push({
            key,
            payload: buildMessageRecord(id, generation, msg, msgOrder),
          });
        }
      }

      const prevMsgsById = new Map(previous.messages.map((m) => [m.id, m]));
      const nextMsgsById = new Map(canonical.messages.map((m) => [m.id, m]));

      const threadSet: {
        data?: EditorJsonValue;
        excerpt?: string;
        resolution?: EditorJsonValue;
      } = {};
      const threadUnset: Array<'data' | 'resolution'> = [];
      if (!isEqual(previous.resolution, canonical.resolution)) {
        if (canonical.resolution === null) {
          threadUnset.push('resolution');
        } else {
          threadSet.resolution = canonical.resolution;
        }
      }
      if (!isEqual(previous.data, canonical.data)) {
        if (canonical.data === undefined) {
          threadUnset.push('data');
        } else {
          threadSet.data = canonical.data;
        }
      }
      if (previous.excerpt !== canonical.excerpt) {
        threadSet.excerpt = canonical.excerpt;
      }

      const addedMessages: Array<
        Readonly<{
          key: string;
          payload: ReturnType<typeof buildMessageRecord>;
        }>
      > = [];
      let runningOrder = needsMaterialize ? seedLastOrder : null;
      for (const msg of canonical.messages) {
        if (prevMsgsById.has(msg.id)) continue;
        const msgOrder =
          runningOrder !== null
            ? fractionalKeyBetween(runningOrder, null)
            : nextMessageOrder(editor, id, generation);
        runningOrder = msgOrder;
        const key = encodeMessageRecordKey(id, generation, msg.id);
        addedMessageKeys.push(key);
        addedMessages.push({
          key,
          payload: buildMessageRecord(id, generation, msg, msgOrder),
        });
      }

      const patchedMessages: Array<
        Readonly<{
          key: string;
          set: {
            body?: EditorJsonValue;
            data?: EditorJsonValue;
            editedAt?: string;
          };
          unset: Array<'data' | 'editedAt'>;
        }>
      > = [];
      for (const msg of canonical.messages) {
        const prevMsg = prevMsgsById.get(msg.id);
        if (!prevMsg) continue;
        const set: {
          body?: EditorJsonValue;
          data?: EditorJsonValue;
          editedAt?: string;
        } = {};
        const unset: Array<'data' | 'editedAt'> = [];
        if (!isEqual(prevMsg.body, msg.body)) {
          set.body = msg.body as unknown as EditorJsonValue;
        }
        if (prevMsg.editedAt !== msg.editedAt) {
          if (msg.editedAt === undefined) unset.push('editedAt');
          else set.editedAt = msg.editedAt;
        }
        if (!isEqual(prevMsg.data, msg.data)) {
          if (msg.data === undefined) unset.push('data');
          else set.data = msg.data;
        }
        if (Object.keys(set).length > 0 || unset.length > 0) {
          const key = encodeMessageRecordKey(id, generation, msg.id);
          patchedMessages.push({ key, set, unset });
        }
      }

      const removedKeys: string[] = [];
      for (const prevMsg of previous.messages) {
        if (!nextMsgsById.has(prevMsg.id)) {
          const key = encodeMessageRecordKey(id, generation, prevMsg.id);
          removedKeys.push(key);
          droppedMessageKeys.push(key);
        }
      }

      nextGeneration = generation;
      nextCrdtTracked = true;

      applyCrdtOps = (tx) => {
        if (seedThreadPayload) {
          tx.records.put(commentThreadsRecordSet, id, seedThreadPayload);
          for (const item of seedWrites) {
            tx.records.put(commentMessagesRecordSet, item.key, item.payload);
          }
        }
        if (Object.keys(threadSet).length > 0 || threadUnset.length > 0) {
          tx.records.patch(commentThreadsRecordSet, id, {
            ...(Object.keys(threadSet).length > 0 ? { set: threadSet } : {}),
            ...(threadUnset.length > 0 ? { unset: threadUnset } : {}),
          });
        }
        for (const item of addedMessages) {
          tx.records.put(commentMessagesRecordSet, item.key, item.payload);
        }
        for (const item of patchedMessages) {
          tx.records.patch(commentMessagesRecordSet, item.key, {
            ...(Object.keys(item.set).length > 0 ? { set: item.set } : {}),
            ...(item.unset.length > 0 ? { unset: item.unset } : {}),
          });
        }
        for (const key of removedKeys) {
          if (editor.read.records.has(commentMessagesRecordSet, key)) {
            tx.records.drop(commentMessagesRecordSet, key);
          }
        }
      };
    }

    // Apply in-memory state first so commit observers see finished state,
    // holding displaced anchors until the CRDT write is admitted.
    if (canonical) {
      threads.set(id, canonical);
      if (anchor) {
        anchors.set(id, anchor);
        trackLiveRange(id, anchor);
        deleteUnresolvedAnchor(id);
      }
      if (encodedAnchor) {
        lastEncodedAnchors.set(id, encodedAnchor);
      }
      orphans.delete(id);
    } else {
      threads.delete(id);
      anchors.delete(id);
      lastLiveRanges.delete(id);
      if (!orphans.has(id)) {
        deleteUnresolvedAnchor(id);
        lastEncodedAnchors.delete(id);
      }
    }
    const retiredComposer = canonical && composer?.id === id ? composer : null;
    const handoff = retiredComposer !== null;
    if (handoff) composer = null;
    const visibilityChanged =
      Boolean(prevThread) !== Boolean(canonical) ||
      Boolean(prevThread?.resolution) !== Boolean(canonical?.resolution);
    rebuildSnapshot({ handoff });
    let announce = () => {
      if (visibilityChanged) refreshIds([id]);
    };
    const anchorChanged = prevAnchor !== anchors.get(id);
    if (anchorChanged) {
      syncSource();
      announce = refreshViews([id]);
    }

    const rollbackMemory = () => {
      if (anchor && anchor !== prevAnchor && anchor !== prevOrphan) {
        trackedAnchorIds.delete(anchor);
      }
      if (prevThread !== undefined) threads.set(id, prevThread);
      else threads.delete(id);
      if (prevAnchor !== undefined) {
        anchors.set(id, prevAnchor);
        trackedAnchorIds.set(prevAnchor, id);
      } else {
        anchors.delete(id);
      }
      if (prevOrphan !== undefined) {
        orphans.set(id, prevOrphan);
        trackedAnchorIds.set(prevOrphan, id);
      } else {
        orphans.delete(id);
      }
      if (prevUnresolved !== undefined) setUnresolvedAnchor(id, prevUnresolved);
      else deleteUnresolvedAnchor(id);
      if (prevLastEncoded !== undefined) {
        lastEncodedAnchors.set(id, prevLastEncoded);
      } else {
        lastEncodedAnchors.delete(id);
      }
      if (prevLastLiveRange !== undefined) {
        lastLiveRanges.set(id, prevLastLiveRange);
      } else {
        lastLiveRanges.delete(id);
      }
      composer = prevComposer;
      snapshot = prevSnapshot;
      if (anchorChanged) {
        syncSource();
        refreshViews([id]);
      }
    };

    const historyRecord =
      canonical && crdtWrite.createHistoryStep
        ? crdtWrite.createHistoryStep(canonical)
        : null;

    if (hasRecordOps) {
      const writeEditor: Editor =
        isProposeOnlyView(crdtWrite.commandEditor) ||
        !crdtWrite.commandEditor.read.view.isReadOnly()
          ? (crdtWrite.commandEditor as Editor)
          : editor;

      if (historyRecord) {
        try {
          const writeRecords = (tx: EditorUpdateTransaction) => {
            tx.annotations.set(LOCAL_COMMENT_RECORD_WRITE, localWriteToken);
            applyCrdtOps(tx);
          };
          const histResult =
            historyRecord.kind === 'creation'
              ? recordEditorHistoryEffect(
                  crdtWrite.commandEditor,
                  commentCreationHistoryEffect,
                  historyRecord.step,
                  writeRecords
                )
              : recordEditorHistoryEffect(
                  crdtWrite.commandEditor,
                  commentResolutionHistoryEffect,
                  historyRecord.step,
                  writeRecords
                );
          if (histResult.status !== 'recorded') {
            rollbackMemory();
            return {
              code:
                'reason' in histResult && typeof histResult.reason === 'string'
                  ? histResult.reason
                  : 'history-blocked',
              status: 'rejected',
            };
          }
        } catch (error) {
          rollbackMemory();
          return {
            code: readRefusalCode(error),
            status: 'rejected',
          };
        }
      } else {
        const proposeOnlyWrite = isProposeOnlyView(writeEditor);
        try {
          if (proposeOnlyWrite) {
            suppressNextProposeOnlyCommit = true;
          }
          const updateResult = writeEditor.update.result((tx) => {
            tx.tags.add('history-skip');
            if (!proposeOnlyWrite) {
              tx.annotations.set(LOCAL_COMMENT_RECORD_WRITE, localWriteToken);
            }
            applyCrdtOps(tx);
          });
          if (updateResult.status === 'refused') {
            rollbackMemory();
            return {
              code: readRefusalCode(updateResult.refusal),
              status: 'rejected',
            };
          }
        } catch (error) {
          rollbackMemory();
          return {
            code: readRefusalCode(error),
            status: 'rejected',
          };
        } finally {
          suppressNextProposeOnlyCommit = false;
        }
      }
    }

    if (nextCrdtTracked) {
      crdtThreadIds.add(id);
      if (nextGeneration !== undefined) {
        threadGenerations.set(id, nextGeneration);
      }
      if (encodedAnchor) {
        lastReconciledCrdtAnchors.set(id, encodedAnchor);
      }
    } else {
      crdtThreadIds.delete(id);
      threadGenerations.delete(id);
      lastReconciledCrdtAnchors.delete(id);
    }
    for (const key of droppedMessageKeys) {
      messageThreadIds.delete(key);
    }
    for (const key of addedMessageKeys) {
      messageThreadIds.set(key, id);
    }

    if (canonical === null) {
      if (queues.has(id)) generations.set(id, (generations.get(id) ?? 0) + 1);
      else generations.delete(id);
    }
    if (anchorChanged) {
      releaseIfUnheld(id, prevAnchor);
    }
    releaseIfUnheld(id, prevOrphan);
    releaseIfUnheld(id, retiredComposer?.anchor);
    if (handoff && activateHandoff && canonical && !canonical.resolution) {
      runEditorObserver(editor, 'after-commit', activateHandoff, 'comments');
    }
    if (afterWrite) {
      runEditorObserver(editor, 'after-commit', afterWrite, 'comments');
    }
    const current = threads.get(id);
    if (!current || current.resolution) {
      pruneActiveId(id);
    }
    announce();
    publish({ threads: [id] });
    return { status: 'applied', value: undefined };
  };

  const commitMutation = async (
    id: string,
    operation: CommentOperation,
    proposed: CommentThread | null,
    actorId: string,
    anchor?: Anchor<Range>,
    {
      activateHandoff,
      afterWrite,
      allowEmpty = false,
      crdtWrite,
      fallbackEncodedAnchor = null,
      fromReplay = false,
      isCurrent = () => true,
      signal,
    }: {
      activateHandoff?: () => void;
      afterWrite?: (canonical: CommentThread | null) => void;
      allowEmpty?: boolean;
      crdtWrite?: CrdtWriteRequest;
      fallbackEncodedAnchor?: CommentAnchor | null;
      fromReplay?: boolean;
      isCurrent?: () => boolean;
      signal?: AbortSignal;
    } = {}
  ): Promise<CommentMutationResult> => {
    const previous = threads.get(id) ?? null;
    const generation = generations.get(id) ?? 0;
    if (signal?.aborted) return { status: 'aborted' };
    if (destroyed || !isCurrent()) return { status: 'stale' };
    const location =
      operation === 'createThread' ? (anchor ?? anchors.get(id)) : undefined;
    const isStale = () =>
      destroyed ||
      !isCurrent() ||
      generation !== (generations.get(id) ?? 0) ||
      (threads.get(id) ?? null) !== previous;
    const keptByThrownAttempt = orphans.get(id);
    const dropUnwritten = () => {
      if (
        location &&
        location !== keptByThrownAttempt &&
        orphans.get(id) === location
      ) {
        orphans.delete(id);
        releaseIfUnheld(id, location);
      }
    };
    const mutationId = nanoid();
    const inFlight: InFlightMutation = {
      echoed: null,
      mutationId,
      superseded: false,
    };
    const isReplayTombstoneAllowed = (
      canonicalVersion: number | undefined,
      currentTombstone: number | undefined
    ): boolean => {
      if (currentTombstone === undefined) return true;
      if (
        canonicalVersion !== undefined &&
        canonicalVersion > currentTombstone
      ) {
        return true;
      }
      if (!fromReplay || localUndoTombstones.get(id) !== currentTombstone) {
        return false;
      }
      return (
        canonicalVersion === undefined || canonicalVersion >= currentTombstone
      );
    };
    const resolveEchoWireAnchor = (
      targetType: CommentTarget['type'],
      echoAnchor: CommentAnchor | undefined,
      baseLocation: Anchor<Range> | undefined,
      baseEncoded: CommentAnchor | null
    ): {
      nextEncoded: CommentAnchor | null;
      nextLocation: Anchor<Range> | undefined;
    } => {
      const existingLive = anchors.get(id);
      const existingAttached = hasAttachedLiveAnchor(existingLive);
      let nextLocation = baseLocation;
      let nextEncoded =
        !nextLocation && existingAttached
          ? baseEncoded
          : (echoAnchor ?? baseEncoded);
      if (
        targetType === 'range' &&
        !nextLocation &&
        !existingAttached &&
        echoAnchor
      ) {
        const resolved = resolveAnchorPayload(echoAnchor, {
          allowTier3: !existingLive,
          currentRevision: storedRevision(),
        });
        if (resolved) {
          deleteUnresolvedAnchor(id);
          nextLocation = anchorAt(resolved.range);
          nextEncoded = resolved.encoded;
        } else {
          setUnresolvedAnchor(id, echoAnchor);
        }
      }
      return { nextEncoded, nextLocation };
    };
    try {
      let encodedAnchor: CommentAnchor | null = null;
      if (location) {
        const written = () =>
          allowEmpty ? resolveStoredAnchor(location) : storedText(location);
        if (written()) {
          rangesAwaitingMutate.set(id, location);
          announceAnchors();
          if (signal?.aborted) {
            dropUnwritten();
            return { status: 'aborted' };
          }
          if (isStale()) {
            dropUnwritten();
            return { status: 'stale' };
          }
          const resolvedRange = written();
          if (resolvedRange) {
            const nonEmpty = withStoredAuthoredRead(
              editor,
              () => !editor.read.ranges.isEmpty(resolvedRange)
            );
            if (nonEmpty) {
              encodedAnchor = encodeStoredRange(
                resolvedRange,
                storedRevision()
              );
              if (!encodedAnchor && !allowEmpty) {
                dropUnwritten();
                return { reason: 'anchor-unavailable', status: 'invalid' };
              }
            } else if (!allowEmpty) {
              dropUnwritten();
              return { reason: 'empty-range', status: 'invalid' };
            } else if (fallbackEncodedAnchor) {
              encodedAnchor = fallbackEncodedAnchor;
            }
          } else {
            dropUnwritten();
            return { reason: 'anchor-unavailable', status: 'invalid' };
          }
        } else {
          dropUnwritten();
          return { reason: 'anchor-unavailable', status: 'invalid' };
        }
      }
      if (signal?.aborted) {
        dropUnwritten();
        return { status: 'aborted' };
      }

      const applyBufferedEcho = (
        echo: NonNullable<InFlightMutation['echoed']>,
        runAfterWrite: boolean
      ): CommentMutationResult => {
        if (destroyed) return { status: 'stale' };
        const currentExisting = threads.get(id);
        const currentTombstone = deletedVersions.get(id);

        if (echo.kind === 'upsert') {
          const echoThread = echo.thread;
          if (!isReplayTombstoneAllowed(echoThread.version, currentTombstone)) {
            return { status: 'stale' };
          }
          if (
            currentExisting?.version !== undefined &&
            (echoThread.version === undefined ||
              echoThread.version < currentExisting.version)
          ) {
            return { status: 'stale' };
          }
          if (inFlight.superseded) {
            const higherEchoWins =
              echoThread.version !== undefined &&
              (currentExisting?.version === undefined ||
                echoThread.version > currentExisting.version) &&
              (currentTombstone === undefined ||
                echoThread.version > currentTombstone);
            if (!higherEchoWins) {
              return { status: 'stale' };
            }
          }
          if (currentTombstone !== undefined) {
            deletedVersions.delete(id);
            localUndoTombstones.delete(id);
          }

          const { nextEncoded, nextLocation } = resolveEchoWireAnchor(
            echoThread.target.type,
            echo.anchor,
            location,
            encodedAnchor
          );

          rememberSettledMutationId(id, mutationId);
          setThread(
            id,
            echoThread,
            nextLocation,
            runAfterWrite && afterWrite
              ? () => afterWrite(echoThread)
              : undefined,
            nextEncoded,
            runAfterWrite ? activateHandoff : undefined
          );
          return { status: 'applied', value: undefined };
        }

        const deleteVersion = echo.version ?? previous?.version;
        if (
          currentTombstone !== undefined &&
          deleteVersion !== undefined &&
          deleteVersion < currentTombstone
        ) {
          return { status: 'stale' };
        }
        if (
          currentExisting?.version !== undefined &&
          (deleteVersion === undefined ||
            deleteVersion < currentExisting.version)
        ) {
          return { status: 'stale' };
        }
        if (inFlight.superseded) {
          const higherDeleteEchoWins =
            deleteVersion !== undefined &&
            (currentExisting?.version === undefined ||
              deleteVersion >= currentExisting.version) &&
            (currentTombstone === undefined ||
              deleteVersion > currentTombstone);
          if (!higherDeleteEchoWins) {
            return { status: 'stale' };
          }
        }
        if (deleteVersion !== undefined) {
          recordTombstone(id, deleteVersion);
          if (fromReplay) {
            localUndoTombstones.set(id, deleteVersion);
          } else {
            localUndoTombstones.delete(id);
          }
        }
        rememberSettledMutationId(id, mutationId);
        lastSettledMutationByThread.delete(id);
        setThread(
          id,
          null,
          undefined,
          runAfterWrite && afterWrite ? () => afterWrite(null) : undefined
        );
        return { status: 'applied', value: undefined };
      };

      inFlightMutations.set(id, inFlight);
      let decision: CommentMutationDecision;
      try {
        decision = await store.get('mutate')(
          Object.freeze({
            actorId,
            ...(encodedAnchor ? { anchor: encodedAnchor } : {}),
            mutationId,
            operation,
            previous,
            proposed,
            ...(signal ? { signal } : {}),
          })
        );
      } catch (error) {
        if (inFlightMutations.get(id) === inFlight) {
          inFlightMutations.delete(id);
        }
        // If server already echoed this exact mutationId via applyRemote before mutate threw,
        // honor commit-wins cleanly (preserving live anchor and composer handoff).
        if (inFlight.echoed && !destroyed) {
          const echoed = applyBufferedEcho(
            inFlight.echoed,
            !isCallerAbort(signal, error)
          );
          if (echoed.status === 'applied') return echoed;
        }
        if (isCallerAbort(signal, error)) {
          dropUnwritten();
          return { status: 'aborted' };
        }
        if (location && !isStale()) {
          // Server may have stored the create, so its anchor stays saved.
          if (encodedAnchor) lastEncodedAnchors.set(id, encodedAnchor);
          setOrphan(id, location);
        }
        throw error;
      } finally {
        if (inFlightMutations.get(id) === inFlight) {
          inFlightMutations.delete(id);
        }
      }

      if (decision.status === 'reject') {
        if (inFlight.echoed && !destroyed) {
          const echoed = applyBufferedEcho(inFlight.echoed, !signal?.aborted);
          if (echoed.status === 'applied') return echoed;
        }
        dropUnwritten();
        if (signal?.aborted) return { status: 'aborted' };
        if (isStale()) return { status: 'stale' };
        return {
          status: 'rejected',
          ...(decision.code === undefined ? {} : { code: decision.code }),
        };
      }
      if (
        decision.status !== 'commit' ||
        (decision.thread === null) !== (proposed === null) ||
        (decision.version !== undefined && !isVersion(decision.version))
      ) {
        throw new Error('Invalid comment mutation decision');
      }
      const rawCanonical =
        decision.thread === null ? null : prepareCommentThread(decision.thread);
      if (
        rawCanonical &&
        (rawCanonical.id !== id ||
          !isEqual(rawCanonical.target, proposed?.target))
      ) {
        throw new Error(
          'Comment mutation cannot replace thread identity or target'
        );
      }

      const echoedUpsert =
        inFlight.echoed?.kind === 'upsert' ? inFlight.echoed : null;
      const echoedDelete =
        inFlight.echoed?.kind === 'delete' ? inFlight.echoed : null;
      const canonical =
        rawCanonical &&
        echoedUpsert &&
        echoedUpsert.thread.version !== undefined &&
        (rawCanonical.version === undefined ||
          echoedUpsert.thread.version > rawCanonical.version)
          ? echoedUpsert.thread
          : rawCanonical;
      const existingAttached = hasAttachedLiveAnchor(anchors.get(id));
      const effectiveEncodedAnchor =
        !location && existingAttached
          ? encodedAnchor
          : (echoedUpsert?.anchor ?? encodedAnchor);
      const deleteVersion =
        canonical === null
          ? (() => {
              const versions = [decision.version, echoedDelete?.version].filter(
                (v): v is number => v !== undefined
              );
              return versions.length > 0
                ? Math.max(...versions)
                : previous?.version;
            })()
          : undefined;

      if (destroyed) {
        return { status: 'stale' };
      }

      const abortedAfterCommit = Boolean(signal?.aborted);
      const currentExisting = threads.get(id);
      const currentTombstone = deletedVersions.get(id);

      if (canonical === null) {
        if (
          (decision.version !== undefined &&
            previous?.version !== undefined &&
            decision.version < previous.version) ||
          (currentTombstone !== undefined &&
            deleteVersion !== undefined &&
            deleteVersion < currentTombstone) ||
          (currentExisting?.version !== undefined &&
            (deleteVersion === undefined ||
              deleteVersion < currentExisting.version))
        ) {
          return { status: 'stale' };
        }
        const higherDeleteWins =
          deleteVersion !== undefined &&
          (currentExisting?.version === undefined ||
            deleteVersion >= currentExisting.version) &&
          (currentTombstone === undefined || deleteVersion > currentTombstone);
        if (abortedAfterCommit) {
          if (inFlight.superseded && !higherDeleteWins) {
            return { status: 'stale' };
          }
        } else if (isStale() && !(isCurrent() && higherDeleteWins)) {
          return { status: 'stale' };
        }
        if (deleteVersion !== undefined) {
          recordTombstone(id, deleteVersion);
          if (fromReplay) {
            localUndoTombstones.set(id, deleteVersion);
          } else {
            localUndoTombstones.delete(id);
          }
        }
      } else {
        if (
          !isReplayTombstoneAllowed(canonical.version, currentTombstone) ||
          (currentExisting?.version !== undefined &&
            (canonical.version === undefined ||
              canonical.version < currentExisting.version))
        ) {
          return { status: 'stale' };
        }
        const alreadyPublishedCanonical =
          currentExisting !== undefined && isEqual(currentExisting, canonical);
        const higherVersionWins =
          canonical.version !== undefined &&
          (currentExisting?.version === undefined ||
            canonical.version > currentExisting.version) &&
          (currentTombstone === undefined ||
            canonical.version > currentTombstone);
        if (abortedAfterCommit) {
          if (
            inFlight.superseded &&
            !higherVersionWins &&
            !alreadyPublishedCanonical
          ) {
            return { status: 'stale' };
          }
        } else if (
          isStale() &&
          !(isCurrent() && higherVersionWins) &&
          !alreadyPublishedCanonical
        ) {
          return { status: 'stale' };
        }
        if (currentTombstone !== undefined) {
          deletedVersions.delete(id);
          localUndoTombstones.delete(id);
        }
      }

      const resolvedCommitAnchor =
        canonical !== null
          ? resolveEchoWireAnchor(
              canonical.target.type,
              echoedUpsert?.anchor,
              existingAttached && !location ? undefined : location,
              effectiveEncodedAnchor
            )
          : { nextEncoded: effectiveEncodedAnchor, nextLocation: undefined };

      rememberSettledMutationId(id, mutationId);
      if (canonical === null) {
        lastSettledMutationByThread.delete(id);
      }
      if (isCrdtStorage && crdtWrite) {
        return commitCrdtMutation(
          id,
          previous,
          canonical,
          resolvedCommitAnchor.nextLocation,
          resolvedCommitAnchor.nextEncoded,
          crdtWrite,
          !abortedAfterCommit && afterWrite
            ? () => afterWrite(canonical)
            : undefined,
          !abortedAfterCommit ? activateHandoff : undefined
        );
      }
      setThread(
        id,
        canonical,
        resolvedCommitAnchor.nextLocation,
        !abortedAfterCommit && afterWrite
          ? () => afterWrite(canonical)
          : undefined,
        resolvedCommitAnchor.nextEncoded,
        !abortedAfterCommit ? activateHandoff : undefined
      );
      return { status: 'applied', value: undefined };
    } finally {
      if (location && rangesAwaitingMutate.get(id) === location) {
        rangesAwaitingMutate.delete(id);
      }
      announceAnchors();
    }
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
              const range = withStoredAuthoredRead(editor, () => {
                const resolved = resolveStoredAnchor(removed);
                return resolved && !editor.read.ranges.isEmpty(resolved)
                  ? resolved
                  : null;
              });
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
            ...(isCrdtStorage
              ? {
                  crdtWrite: {
                    commandEditor: replayEditor,
                    operation: transition.value
                      ? 'createThread'
                      : 'removeThread',
                  },
                }
              : {}),
            fallbackEncodedAnchor: transition.value ? nextEncodedAnchor : null,
            fromReplay: true,
            isCurrent: () =>
              sameThread(threads.get(thread.id) ?? null, transition.previous),
          }
        );

        if (mutation.status !== 'applied') {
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
          };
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
        reportEditorLifecycleError({
          cause: error,
          direction: transition.value ? 'redo' : 'undo',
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
        };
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
            ...(isCrdtStorage
              ? {
                  crdtWrite: {
                    commandEditor: replayEditor,
                    operation,
                  },
                }
              : {}),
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
          };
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
        reportEditorLifecycleError({
          cause: error,
          direction: transition.direction,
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
        };
      }
    });

    return result.status === 'applied'
      ? result.value
      : { reason: `comments-${result.status}`, status: 'blocked' };
  };

  let disposeCreationHistory: (() => void) | null = null;
  let disposeResolutionHistory: (() => void) | null = null;

  const registerHistoryOwners = () => {
    const history = editor.plugin(HistoryPlugin);
    if (!history.installed) return;
    disposeCreationHistory?.();
    disposeResolutionHistory?.();
    disposeCreationHistory = history.api.register(
      commentCreationHistoryEffect,
      { replay: replayCreation }
    );
    disposeResolutionHistory = history.api.register(
      commentResolutionHistoryEffect,
      { replay: replayResolution }
    );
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
            if (!current) {
              return { reason: 'thread-not-found', status: 'invalid' };
            }
            if (!isThreadInConfinedRoot(commandEditor, id, current)) {
              return { reason: 'wrong-root', status: 'invalid' };
            }
            const proposed = propose(current);
            if (proposed !== null && 'invalid' in proposed) {
              return { reason: proposed.invalid, status: 'invalid' };
            }
            const buildResolutionHistoryStep = (
              canonical: CommentThread
            ): CommentResolutionHistoryTransition | null => {
              if (operation !== 'resolve' && operation !== 'reopen') {
                return null;
              }
              if (signal?.aborted) return null;
              if (commandEditor.read.view.isReadOnly()) return null;
              const historyMode = historyModeOption ?? store.get('history');
              if (historyMode === 'skip' || isProposeOnlyView(commandEditor)) {
                return null;
              }
              if (!commandEditor.plugin(HistoryPlugin).installed) return null;
              return Object.freeze({
                direction: 'redo',
                previous: current.resolution,
                threadId: id,
                value: canonical.resolution,
              });
            };
            return commitMutation(
              id,
              operation,
              proposed && freezeComment(proposed),
              actorId,
              undefined,
              {
                ...(isCrdtStorage
                  ? {
                      crdtWrite: {
                        commandEditor,
                        ...(operation === 'resolve' || operation === 'reopen'
                          ? {
                              createHistoryStep: (canonical) => {
                                const step =
                                  buildResolutionHistoryStep(canonical);
                                return step
                                  ? {
                                      kind: 'resolution' as const,
                                      step,
                                    }
                                  : null;
                              },
                            }
                          : {}),
                        operation,
                      },
                    }
                  : operation === 'resolve' || operation === 'reopen'
                    ? {
                        afterWrite: (canonical) => {
                          if (!canonical) return;
                          const step = buildResolutionHistoryStep(canonical);
                          if (!step) return;
                          const history = commandEditor.plugin(HistoryPlugin);
                          if (history.installed) {
                            history.api.record(
                              commentResolutionHistoryEffect,
                              step
                            );
                          }
                        },
                      }
                    : {}),
                signal,
              }
            );
          },
          signal
        );

  const cancelComposer = () => {
    if (!composer) return;
    dropComposer();
    snapshot = Object.freeze({ ...snapshot, pending: null });
    publish();
  };

  const readRangeForView = (view: Editor, id: string): Range | null => {
    if (destroyed) return null;
    const anchor = anchors.get(id);
    if (!anchor) return null;
    const cached = threadIndex.readObservedRange(view, id, anchor.root);
    return cached !== undefined ? cached : resolveIn(view, anchor);
  };

  const destroy = () => {
    if (destroyed) return;
    destroyed = true;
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
    activePresentations.clear();
    threadIndex.destroy();
    new Set([
      ...(composer ? [composer.anchor] : []),
      ...anchors.values(),
      ...orphans.values(),
      ...submitHolds.keys(),
    ]).forEach((anchor) => anchor.release());
    composer = null;
    anchors.clear();
    anchorIds.clear();
    orphans.clear();
    unresolvedAnchors.clear();
    lastEncodedAnchors.clear();
    lastReconciledCrdtAnchors.clear();
    deletedVersions.clear();
    localUndoTombstones.clear();
    lastSettledMutationByThread.clear();
    inFlightMutations.clear();
    submitHolds.clear();
    rangesAwaitingMutate.clear();
    crdtThreadIds.clear();
    threadGenerations.clear();
    messageThreadIds.clear();
    threads.clear();
    initialComments = null;
    queues.clear();
    generations.clear();
    sourcesByRoot = new Map();
    sourceOrder.clear();
    snapshot = Object.freeze({
      issues: Object.freeze([]),
      pending: null,
      threadIds: Object.freeze([]),
      visibleThreadIds: Object.freeze([]),
    });
    lastNotifiedSnapshot = snapshot;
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
        if (destroyed) return { ok: false, stale: true };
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
        claimed?: NonNullable<typeof composer>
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
              if (claimed && activateHandoff && composer === claimed) {
                claimed.activateHandoff = activateHandoff;
              }
              try {
                const buildCreationHistoryStep = (
                  canonical: CommentThread
                ): CommentCreationHistoryTransition | null => {
                  if (input.signal?.aborted) return null;
                  if (commandEditor.read.view.isReadOnly()) return null;
                  const historyMode = input.history ?? store.get('history');
                  const skipHistory =
                    historyMode === 'skip' || isProposeOnlyView(commandEditor);
                  if (skipHistory) return null;
                  const history = commandEditor.plugin(HistoryPlugin);
                  if (!history.installed) return null;
                  return {
                    anchorId: anchor ? getAnchorRuntimeId(anchor) : null,
                    attachment: anchor
                      ? captureHistoryAnchor(editor, anchor)
                      : null,
                    hadAnchor: Boolean(anchor),
                    messageId: canonical.messages[0].id,
                    previous: null,
                    value: canonical,
                  };
                };
                const result = await commitMutation(
                  thread.id,
                  'createThread',
                  thread,
                  actorId,
                  anchor,
                  {
                    activateHandoff,
                    ...(isCrdtStorage
                      ? {
                          crdtWrite: {
                            commandEditor,
                            createHistoryStep: (canonical) => {
                              const step = buildCreationHistoryStep(canonical);
                              return step
                                ? {
                                    kind: 'creation' as const,
                                    step,
                                  }
                                : null;
                            },
                            operation: 'createThread',
                          },
                        }
                      : {
                          afterWrite: (canonical) => {
                            if (!canonical) return;
                            const step = buildCreationHistoryStep(canonical);
                            if (!step) return;
                            const history = commandEditor.plugin(HistoryPlugin);
                            if (history.installed) {
                              history.api.record(
                                commentCreationHistoryEffect,
                                step
                              );
                            }
                          },
                        }),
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
          if (destroyed) {
            throw new Error('Cannot read comment anchors after destroy');
          }
          const result: Record<string, CommentAnchor> = Object.create(null);
          const streamCache = new Map<string, CommentRootStream | null>();
          const revision = storedRevision();

          anchorsToSave().forEach((token, id) => {
            if ('resolve' in token) {
              const range = withStoredAuthoredRead(editor, () => {
                const resolved = resolveStoredAnchor(token);
                return resolved && !editor.read.ranges.isEmpty(resolved)
                  ? resolved
                  : null;
              });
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
          return applyRemoteUpdate(update);
        },
        /** Resolve a live range or change attachment without copying it into the conversation. */
        attachment: (id: string): CommentAttachment | null => {
          const thread = threads.get(id);
          if (!thread) return null;
          if (isEditorLensView(commandEditor)) {
            if (thread.target.type === 'change') {
              const bridge = readAuthoredChangeBridge(commandEditor);
              const memberIds =
                thread.target.members && thread.target.members.length > 0
                  ? thread.target.members.map((member) => member.id)
                  : [thread.target.id];

              if (
                !bridge ||
                !memberIds.every((memberId) => Boolean(bridge.change(memberId)))
              ) {
                return null;
              }
            } else {
              const anchor = anchors.get(id);
              const canonicalRange = anchor ? resolveIn(editor, anchor) : null;

              if (
                !canonicalRange ||
                !isLensRangeVisible(
                  commandEditor,
                  canonicalRange,
                  SelectionApi.root(canonicalRange)
                )
              ) {
                return null;
              }
            }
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
            destroyed ||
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
          composer = { anchor, excerpt, id: nanoid() };
          snapshot = Object.freeze({
            ...snapshot,
            pending: Object.freeze({ excerpt, id: composer.id }),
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
          if (destroyed) return { status: 'stale' };
          if (isDocumentView(commandEditor)) {
            return { reason: 'document-view', status: 'invalid' };
          }
          if (isProposeOnlyView(commandEditor)) {
            return { reason: 'no-pending-comment', status: 'invalid' };
          }
          const claimed = composer;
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
          if (destroyed || threads.has(id)) return 'not-orphan';
          const orphan = orphans.get(id);
          const hadUnresolved = unresolvedAnchors.has(id);
          if (!orphan && !hadUnresolved) return 'not-orphan';
          if (orphan) {
            orphans.delete(id);
            releaseIfUnheld(id, orphan);
          }
          deleteUnresolvedAnchor(id);
          lastEncodedAnchors.delete(id);
          announceAnchors();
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
            : snapshot,
        /** Read immutable conversation data; document mapping preserves identity. */
        getThread: (id: string) => {
          const thread = threads.get(id);

          if (!thread || !isEditorLensView(commandEditor)) return thread;
          if (thread.target.type === 'change') {
            const bridge = readAuthoredChangeBridge(commandEditor);
            const memberIds =
              thread.target.members && thread.target.members.length > 0
                ? thread.target.members.map((member) => member.id)
                : [thread.target.id];

            return bridge &&
              memberIds.every((memberId) => Boolean(bridge.change(memberId)))
              ? thread
              : undefined;
          }
          const anchor = anchors.get(id);
          const canonicalRange = anchor ? resolveIn(editor, anchor) : null;

          return canonicalRange &&
            isLensRangeVisible(
              commandEditor,
              canonicalRange,
              SelectionApi.root(canonicalRange)
            )
            ? thread
            : undefined;
        },
        /** Read live semantic records. Save `anchors()` with the document. */
        getThreads: (): readonly CommentThread[] => {
          if (!isEditorLensView(commandEditor)) {
            return Object.freeze([...threads.values()]);
          }

          const visible: CommentThread[] = [];
          const bridge = readAuthoredChangeBridge(commandEditor);

          for (const thread of threads.values()) {
            if (thread.target.type === 'change') {
              const memberIds =
                thread.target.members && thread.target.members.length > 0
                  ? thread.target.members.map((member) => member.id)
                  : [thread.target.id];

              if (
                bridge &&
                memberIds.every((memberId) => Boolean(bridge.change(memberId)))
              ) {
                visible.push(thread);
              }
              continue;
            }
            const anchor = anchors.get(thread.id);
            const canonicalRange = anchor ? resolveIn(editor, anchor) : null;

            if (
              canonicalRange &&
              isLensRangeVisible(
                commandEditor,
                canonicalRange,
                SelectionApi.root(canonicalRange)
              )
            ) {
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
                  composer ? resolveIn(commandEditor, composer.anchor) : null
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
          if (destroyed || isDocumentView(commandEditor)) return () => {};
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
          if (destroyed) return () => {};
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
          if (destroyed) return () => {};
          snapshotListeners.add(listener);
          return () => {
            snapshotListeners.delete(listener);
          };
        },
        /** Observe one record; unrelated metadata writes do not wake it. */
        subscribeThread: (id: string, listener: () => void) => {
          if (destroyed) return () => {};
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
          if (destroyed) return () => {};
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
        if (destroyed || !TextApi.isText(node)) return [];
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
