import type {
  Commit,
  Descendant,
  Editor,
  HistoryReplayPortApi,
  NodeKey,
  Range,
} from '../../core';

export interface AuthoredChangeBridgeLike {
  readonly change?: (
    id: string,
    incarnation?: string
  ) => { readonly ranges?: readonly Range[] } | null | undefined;
  readonly groupOf?: (id: string) => { readonly id: string } | null | undefined;
  readonly outcome?: (
    id: string,
    incarnation?: string
  ) => CommentChangeTargetStatus | null | undefined;
  readonly view?: () => { readonly preview?: unknown } | null | undefined;
}

/** JSON-compatible metadata value stored on a comment thread or message. */
export type CommentDataValue =
  | boolean
  | null
  | number
  | string
  | CommentDataList
  | CommentData;

/** Readonly array of JSON-compatible comment metadata values. */
export interface CommentDataList extends ReadonlyArray<CommentDataValue> {}

/** Key-value metadata map attached to a comment thread or message. */
export interface CommentData {
  readonly [key: string]: CommentDataValue | undefined;
}

/** Rich-text node array representing the body of a comment message. */
export type CommentBodyValue = readonly Descendant[];

/** Single authored message inside a comment thread. */
export type CommentMessage = Readonly<{
  body: CommentBodyValue;
  createdAt: string;
  data?: CommentData;
  editedAt?: string;
  id: string;
  userId: string;
}>;

/** Tracked-change member reference associated with a change-targeted comment thread. */
export type CommentChangeMember = Readonly<{
  id: string;
  incarnations?: readonly string[];
}>;

/** Target descriptor attaching a comment thread to a text range or tracked change. */
export type CommentTarget =
  | Readonly<{ type: 'range' }>
  | Readonly<{
      id: string;
      incarnation?: string;
      members?: readonly CommentChangeMember[];
      type: 'change';
    }>;

/** Resolution timestamp and actor metadata for a resolved comment thread. */
export type CommentResolution = Readonly<{
  resolvedAt: string | null;
  userId: string | null;
}> | null;

/** Lifecycle status of a tracked change targeted by a comment thread. */
export type CommentChangeTargetStatus =
  | 'accepted'
  | 'contested'
  | 'deleted'
  | 'pending'
  | 'rejected'
  | 'unavailable';

/** Resolved live document range or tracked-change attachment for a comment thread. */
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
      activeChangeId: string | null;
      groupId: string | null;
      id: string;
      incarnation?: string;
      locations: ReadonlyArray<Readonly<{ changeId: string; range: Range }>>;
      members?: readonly CommentChangeMember[];
      ranges: readonly Range[];
      status: CommentChangeTargetStatus;
      type: 'change';
    }>;

/** Block element ID and character offset marking one end of a comment anchor. */
export type CommentAnchorEndpoint = Readonly<{
  elementId: string;
  offset: number;
}>;

/** Exact quoted text and surrounding context used to reanchor comments. */
export type CommentAnchorQuote = Readonly<{
  exact: string;
  prefix?: string;
  suffix?: string;
}>;

/** Persistent document anchor locating a range-targeted comment thread. */
export type CommentAnchor = Readonly<{
  end: CommentAnchorEndpoint;
  quote: CommentAnchorQuote;
  revision?: string;
  root?: string;
  start: CommentAnchorEndpoint;
}>;

/** Map of comment thread IDs to their persistent document anchors. */
export type CommentAnchors = Readonly<Record<string, CommentAnchor>>;

/** Comment thread containing messages, target metadata, and resolution state. */
export type CommentThread = Readonly<{
  /** Optional M3 shorthand metadata preserved alongside canonical messages. */
  authorId?: string;
  /** Optional M3 shorthand plain-text body preserved alongside canonical messages. */
  body?: string;
  createdAt: string;
  data?: CommentData;
  excerpt: string;
  id: string;
  messages: readonly CommentMessage[];
  resolution: CommentResolution;
  /** Optional M3 shorthand boolean mirror of `resolution !== null`. */
  resolved?: boolean;
  target: CommentTarget;
  userId: string;
  version?: number;
}>;

/** Draft comment anchor awaiting submission in the editor. */
export type PendingComment = Readonly<{
  excerpt: string;
  id: string;
}>;

/** Serializable bundle of comment threads and their persistent anchors. */
export type SavedComments = Readonly<{
  anchors: CommentAnchors;
  threads: readonly CommentThread[];
}>;

/** Diagnostic issue reported while loading saved comment threads or anchors. */
export type CommentsLoadIssue = Readonly<{
  code:
    | 'duplicate-thread'
    | 'invalid-anchor'
    | 'invalid-thread'
    | 'orphan-anchor';
  id: string | null;
}>;

/** Target specifier for creating a comment thread on a range, element, or change. */
export type CreateCommentThreadTarget =
  | Readonly<{ range?: Range; type: 'range' }>
  | Readonly<{
      id: string;
      occurrence?: number;
      projection?: 'accepted' | 'proposed' | 'stored';
      quote?: string;
      root?: string;
      type: 'element';
    }>
  | Readonly<{
      id: string;
      incarnation?: string;
      members?: readonly CommentChangeMember[];
      type: 'change';
    }>;

/** Controls whether comment mutations record undo history entries. */
export type CommentHistoryMode = 'record' | 'skip';

/** Input payload for creating a new comment thread on a target. */
export type CreateCommentThreadInput = Readonly<{
  body: CommentBodyValue | string;
  data?: CommentData;
  excerpt?: string;
  history?: CommentHistoryMode;
  id?: string;
  signal?: AbortSignal;
  target: CreateCommentThreadTarget;
}>;

/** History and abort signal options passed to comment mutation commands. */
export type CommentMutationOptions = Readonly<{
  history?: CommentHistoryMode;
  signal?: AbortSignal;
}>;

/** Options passed when creating a comment thread or pending comment. */
export type CommentCreateOptions = CommentMutationOptions &
  Readonly<{
    history?: CommentHistoryMode;
  }>;

/** Mutation operation kind sent to an external comment persistence adapter. */
export type CommentOperation =
  | 'createThread'
  | 'edit'
  | 'removeMessage'
  | 'removeThread'
  | 'reopen'
  | 'reply'
  | 'resolve'
  | 'setData';

/** Proposed comment mutation request passed to an external mutator callback. */
export type CommentMutationRequest = Readonly<{
  actorId: string;
  anchor?: CommentAnchor;
  mutationId: string;
  operation: CommentOperation;
  previous: CommentThread | null;
  proposed: CommentThread | null;
  signal?: AbortSignal;
}>;

/** Commit or reject decision returned by an external comment mutator. */
export type CommentMutationDecision =
  | Readonly<{
      status: 'commit';
      thread: CommentThread | null;
      version?: number;
    }>
  | Readonly<{ code?: string; status: 'reject' }>;

/** Validation failure code explaining why a comment mutation was rejected locally. */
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

/** Outcome returned by a comment mutation command. */
export type CommentMutationResult<T = undefined> =
  | Readonly<{ status: 'applied'; value: T }>
  | Readonly<{ status: 'aborted' }>
  | Readonly<{ reason: CommentInvalidReason; status: 'invalid' }>
  | Readonly<{ code?: string; status: 'rejected' }>
  | Readonly<{ status: 'stale' }>;

/** Remote thread creation or update payload applied from sync. */
export type CommentRemoteUpsert = Readonly<{
  anchor?: CommentAnchor;
  mutationId?: string;
  thread: CommentThread;
}>;

/** Remote thread deletion payload applied from sync. */
export type CommentRemoteDelete = Readonly<{
  id: string;
  mutationId?: string;
  version?: number;
}>;

/** Batch of remote comment thread upserts and deletes from sync. */
export type CommentRemoteUpdate = Readonly<{
  deletes?: readonly CommentRemoteDelete[];
  upserts?: readonly CommentRemoteUpsert[];
}>;

/** Snapshot of loaded comment thread IDs, visibility, pending draft, and issues. */
export type CommentsSnapshot = Readonly<{
  issues: readonly CommentsLoadIssue[];
  pending: PendingComment | null;
  threadIds: readonly string[];
  visibleThreadIds: readonly string[];
}>;

/** Event payload listing comment thread IDs affected by a change. */
export type CommentsChange = Readonly<{
  ids: readonly string[];
}>;

/** Persistence strategy controlling whether comments live in CRDT or external storage. */
export type CommentStorageMode = 'crdt' | 'external';

/** Runtime state configuring comment storage, history mode, and external mutator. */
export type CommentsPluginState = {
  history: CommentHistoryMode;
  initialComments: SavedComments | null;
  mutate: (
    request: CommentMutationRequest
  ) => CommentMutationDecision | Promise<CommentMutationDecision>;
  storage: CommentStorageMode;
};

/** Per-view state tracking which comment thread IDs are currently active. */
export type CommentsPluginViewState = Readonly<{
  activeIds: readonly string[];
}>;

/** Parsed high-level comment mutation command derived from a mutation request. */
export type CommentCommand =
  | {
      anchor?: CommentAnchor;
      kind: 'create';
      thread: CommentThread;
    }
  | { kind: 'edit'; message: CommentMessage; previous: CommentMessage }
  | { kind: 'removeMessage'; previous: CommentMessage }
  | { kind: 'removeThread'; previous: CommentThread }
  | { kind: 'reopen' | 'resolve'; previous: CommentThread }
  | { kind: 'reply'; message: CommentMessage }
  | {
      data: CommentMessage['data'];
      kind: 'setMessageData';
      previous: CommentMessage;
    }
  | {
      data: CommentThread['data'];
      kind: 'setThreadData';
      previous: CommentThread;
    };

/** Authorization verdict permitting or rejecting a parsed comment command. */
export type CommentCommandDecision =
  | { code: string; ok: false; reason?: string }
  | { ok: true };

/** Actor permissions and current thread context for authorizing comment commands. */
export type CommentCommandContext = {
  actorId: string;
  canCreateMessage?: (
    message: CommentMessage,
    actorId: string,
    info: { kind: 'create' | 'reply'; thread?: CommentThread }
  ) => boolean;
  canSpeakFor?: (
    thread: CommentThread,
    message: CommentMessage,
    actorId: string
  ) => boolean;
  canWrite: boolean;
  current: CommentThread | null;
  isOwner: boolean;
  isValidBody?: (body: unknown) => boolean;
};

/** Source and destination editor options for fitting a comment body. */
export type FitCommentBodyOptions = Readonly<{
  from?: Editor;
  to: Editor;
}>;

/** Flexible decision return shape accepted from external comment mutator hooks. */
export type ExternalCommentMutateDecision =
  | CommentMutationDecision
  | boolean
  | null
  | undefined
  | Readonly<{
      code?: string;
      ok?: boolean;
      reason?: string;
      status?:
        | 'aborted'
        | 'applied'
        | 'commit'
        | 'reject'
        | 'rejected'
        | 'stale';
      thread?: CommentThread | null;
      version?: number;
    }>;

/** Callback persisting or rejecting proposed comment mutations externally. */
export type ExternalCommentMutator = (
  request: CommentMutationRequest
) => ExternalCommentMutateDecision | Promise<ExternalCommentMutateDecision>;

/** Configuration options for the headless comments plugin. */
export interface CommentsPluginOptions {
  readonly decorate?: Readonly<{
    attributes?: unknown;
    [key: string]: unknown;
  }>;
  readonly history?: CommentHistoryMode;
  readonly initialComments?: SavedComments | null;
  readonly initialState?: Partial<CommentsPluginState>;
  readonly mutate?: ExternalCommentMutator;
  readonly onMutate?: ExternalCommentMutator;
  readonly storage?: CommentStorageMode;
  readonly [key: string]: unknown;
}

export interface ObservedRange {
  handle: { release: () => void; resolve: (editor: Editor) => Range | null };
  observers: number;
  preview?: unknown;
  revision?: number;
  resolved?: Range | null;
}

export interface CommentCreationHistoryValue {
  readonly anchor?: CommentAnchor;
  readonly previous: CommentThread | null;
  readonly threadId: string;
  readonly value: CommentThread | null;
}

export interface CommentResolutionHistoryValue {
  readonly previous: CommentResolution;
  readonly threadId: string;
  readonly value: CommentResolution;
}

export interface HistoryPortWithEffects extends HistoryReplayPortApi {
  readonly record?: (
    effect: unknown,
    value: unknown,
    options?: {
      readonly firstWrite?: Promise<unknown>;
      visible?: (editor: Editor) => boolean | 'unavailable';
    }
  ) => unknown;
  readonly register?: <T = any>(
    effect: unknown,
    regOptions: {
      readonly replay?: (
        value: T,
        ctx: {
          readonly direction: 'redo' | 'undo';
          readonly editor: Editor;
        }
      ) => unknown;
    }
  ) => () => void;
}

type CommentChange = { readonly ids: readonly string[] };

export type AttachmentChange = CommentChange & {
  readonly reason: 'editor' | 'comments';
  readonly nodeKeys: readonly NodeKey[];
};

export interface SessionCommentsState {
  readonly mutations: Map<string, Promise<void>>;
  notifiedThreads: Map<string, CommentThread>;
  notifiedAnchors: Map<string, CommentAnchor>;
  readonly anchorListeners: Set<() => void>;
  readonly anchorRedoStack: Array<{
    after: ReadonlyMap<string, CommentAnchor>;
    readonly before: ReadonlyMap<string, CommentAnchor>;
    readonly firstUndoTs?: number;
    readonly historyDepth?: number;
    readonly lastUndoId?: number;
  }>;
  readonly anchorUndoStack: Array<{
    after: ReadonlyMap<string, CommentAnchor>;
    readonly before: ReadonlyMap<string, CommentAnchor>;
    readonly firstUndoTs?: number;
    readonly historyDepth?: number;
    readonly lastUndoId?: number;
  }>;
  readonly attachmentListeners: Set<(change: AttachmentChange) => void>;
  readonly carriedCutThreadIds: Set<string>;
  commitUnsub: (() => void) | null;
  readonly deletedRecordIds: Set<string>;
  readonly inFlight: Map<
    string,
    { id: string; echo?: ExternalCommentMutateDecision }
  >;
  readonly tombstones: Map<string, number>;
  lastHandledCommit: Commit | null;
  lastNotifiedSnapshot: CommentsSnapshot | null;
  lastSnapshot: CommentsSnapshot | null;
  readonly loadIssues: CommentsLoadIssue[];
  readonly lastEncoded: WeakMap<CommentAnchor, CommentAnchor>;
  readonly unresolved: WeakSet<CommentAnchor>;
  readonly localAnchors: Map<string, CommentAnchor>;
  readonly localThreads: Map<string, CommentThread>;
  messageSeq: number;
  mutationSeq: number;
  onCommit: ((commit: Commit) => void) | null;
  pendingComment: PendingComment | null;
  pendingActivation?: { id: string; activate: () => void };
  pendingAnchor?: CommentAnchor;
  pendingRangeState: Range | null;
  pendingSeq: number;
  seeded: boolean;
  readonly snapshotListeners: Set<() => void>;
  readonly threadListeners: Set<(change: CommentChange) => void>;
}

export type NotifyScope = Readonly<{
  reason?: 'editor' | 'comments';
  commit?: Commit;
  anchors?: boolean;
  attachments?: boolean;
  snapshot?: boolean;
  threads?: boolean;
}>;
