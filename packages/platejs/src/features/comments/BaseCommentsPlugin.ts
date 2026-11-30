import isEqual from 'lodash/isEqual.js';

import {
  defineEffect,
  definePlugin,
  ElementApi,
  HistoryPlugin,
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
  type EditorEffectHistoryReplayResult,
  type Location,
  type NamedRootKey,
  type NodeKey,
  type Path,
  type Range,
  type Value,
} from '../../core';
import {
  type AnchorValue,
  captureHistoryAnchor,
  type EditorUpdateTransaction,
  getAnchorRuntimeId,
  getInternalEditorRuntimeOwner,
  getViewPresentation,
  type HistoryRangeAnchor,
  isDocumentView,
  isProposeOnlyView,
  liftAuthoredRange,
  liftAuthoredViewRange,
  MAIN_ROOT_KEY,
  mapHistoryAnchor,
  notifyObservers,
  onPresentationRelease,
  type ReadonlyAnchor,
  readAuthoredChangeBridge,
  readAuthoredProjectedRoot,
  readAuthoredView,
  readDocumentRange,
  recordEditorHistoryEffect,
  registerEditorTransactionGuard,
  reportEditorLifecycleError,
  resolveStoredAnchor,
  restoreHistoryAnchor,
  type RuntimeAnyEditor,
  runEditorObserver,
  type ViewPresentation,
  withStoredAuthoredRead,
} from '../../facade';
import {
  buildCommentRootStream,
  buildCommentSliceStream,
  type CommentAnchor,
  type CommentAnchorEndpoint,
  type CommentAnchorQuote,
  type CommentAnchors,
  type CommentAnchorSchema,
  type CommentRootStream,
  encodeCommentAnchor,
  prepareCommentAnchor,
  readRangeAttachmentMetadata,
  resolveCommentAnchor,
  resolveElementTargetRange,
} from '../../internal/comments/comment-anchor.internal';
import { readEditorAuthor } from '../../lib/editor/editorUser.internal';
import {
  type CommentAttachmentChange,
  createCommentThreadIndex,
} from './comment-thread-index.internal';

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
      id: string;
      incarnation?: string;
      members?: readonly CommentChangeMember[];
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
  messageId: string;
  previous: CommentThread | null;
  value: CommentThread | null;
}>;

const COMMENT_CREATION_HISTORY_REPLAYERS = new WeakMap<
  object,
  (
    editor: RuntimeAnyEditor,
    transition: CommentCreationHistoryTransition
  ) => Promise<
    EditorEffectHistoryReplayResult<CommentCreationHistoryTransition>
  >
>();

const commentCreationHistoryEffect =
  defineEffect<CommentCreationHistoryTransition>({
    history: {
      replay: (editor, transition) => {
        const replay = COMMENT_CREATION_HISTORY_REPLAYERS.get(
          getInternalEditorRuntimeOwner(editor)
        );

        return replay
          ? replay(editor, transition)
          : {
              reason: 'comments-owner-unavailable',
              status: 'blocked',
            };
      },
    },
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

export type PendingComment = Readonly<{ excerpt: string }>;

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
  | Readonly<{ range: Range; type: 'range' }>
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

export type CreateCommentThreadInput = Readonly<{
  body: Value;
  /** App data for the new thread; its first message gets none. */
  data?: CommentData;
  excerpt?: string;
  /** Whether thread creation joins session undo. Defaults to `'record'`. */
  history?: 'record' | 'skip';
  id?: string;
  /** Optional caller cancellation signal for queued or in-flight `mutate`. */
  signal?: AbortSignal;
  target: CreateCommentThreadTarget;
  /**
   * Record-only writes recorded in the same history batch as the created thread
   * once `mutate` commits. Skipped on rejection, abort, throw, or a read-only view.
   */
  withHistory?: (tx: EditorUpdateTransaction, thread: CommentThread) => void;
}>;

/** Optional per-call controls accepted by async comment mutations. */
export type CommentMutationOptions = Readonly<{
  signal?: AbortSignal;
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
  | 'rejected';

/** Live resolution of a change-targeted comment thread against installed authored state. */
export type ResolvedCommentChangeTarget = Readonly<{
  /** First pending authored change ID covered by this thread, or `null` when none is pending. */
  activeChangeId: string | null;
  /** Current authored card/group ID holding `activeChangeId`, or `null` when not pending. */
  groupId: string | null;
  /** Primary target change ID stored on the thread. */
  id: string;
  /** Pending `(changeId, range)` placements across tracked members (empty when not pending). */
  locations: ReadonlyArray<Readonly<{ changeId: string; range: Range }>>;
  /** Stored ranges of pending tracked members (empty when not pending or authored plugin is absent). */
  ranges: readonly Range[];
  /** Aggregated review outcome across the target's incarnation or members. */
  status: CommentChangeTargetStatus;
}>;

/**
 * Resolve an incarnation- or member-aware `{ type: 'change' }` comment target
 * against the editor's authored state without requiring a direct `platejs/authored`
 * import.
 */
export const resolveCommentChangeTarget = (
  editor: Editor,
  target: Extract<CommentTarget, { type: 'change' }>
): ResolvedCommentChangeTarget => {
  const bridge = readAuthoredChangeBridge(editor);

  if (!bridge) {
    return Object.freeze({
      activeChangeId: null,
      groupId: null,
      id: target.id,
      locations: Object.freeze([]),
      ranges: Object.freeze([]),
      status: 'deleted',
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
    activeChangeId,
    groupId,
    id: target.id,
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

export type CommentsPluginState = {
  /** Loaded once, before mount, against the matching initial document. */
  initialComments: SavedComments | null;
  /** Authorize and persist before publication. Throws preserve the previous state. */
  mutate: (
    request: CommentMutationRequest
  ) => CommentMutationDecision | Promise<CommentMutationDecision>;
};

/** Per-presentation comment interaction state owned by `BaseCommentsPlugin`. */
export type CommentsPluginViewState = Readonly<{
  activeIds: readonly string[];
}>;

const EMPTY_IDS: readonly string[] = Object.freeze([]);
const MAX_TOMBSTONES = 10_000;

const initialState: CommentsPluginState = {
  initialComments: null,
  mutate: ({ proposed }) => ({ status: 'commit', thread: proposed }),
};

const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const isCommentId = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0;
const isVersion = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const timestamp = (value: unknown) =>
  typeof value === 'string' &&
  /^\d{4}-\d{2}-\d{2}T/.test(value) &&
  Number.isFinite(Date.parse(value));

const isAbortError = (error: unknown): boolean =>
  (error instanceof Error && error.name === 'AbortError') ||
  (typeof DOMException !== 'undefined' &&
    error instanceof DOMException &&
    error.name === 'AbortError');

const isCallerAbort = (
  signal: AbortSignal | undefined,
  error: unknown
): boolean =>
  Boolean(signal?.aborted && (error === signal.reason || isAbortError(error)));

const snapshotCommentData = (
  value: unknown,
  ancestors = new Set<object>()
): unknown => {
  if (
    value === null ||
    typeof value === 'string' ||
    typeof value === 'boolean' ||
    (typeof value === 'number' && Number.isFinite(value))
  ) {
    return value;
  }
  if (
    !value ||
    typeof value !== 'object' ||
    ancestors.has(value) ||
    (!Array.isArray(value) &&
      Object.getPrototypeOf(value) !== Object.prototype &&
      Object.getPrototypeOf(value) !== null)
  ) {
    throw new Error('Comments must contain JSON data');
  }
  ancestors.add(value);
  if (
    Array.isArray(value) &&
    Reflect.ownKeys(value).length !== value.length + 1
  ) {
    throw new Error('Comments must contain dense JSON arrays');
  }
  const copy: unknown[] | Record<string, unknown> = Array.isArray(value)
    ? []
    : {};
  for (const key of Reflect.ownKeys(value)) {
    if (Array.isArray(value) && key === 'length') continue;
    if (
      Array.isArray(value) &&
      (typeof key !== 'string' ||
        !/^(0|[1-9]\d*)$/.test(key) ||
        Number(key) >= value.length)
    ) {
      throw new Error('Comments must contain dense JSON arrays');
    }
    const property = Object.getOwnPropertyDescriptor(value, key);
    if (
      typeof key !== 'string' ||
      !property ||
      !Object.hasOwn(property, 'value') ||
      !property.enumerable
    ) {
      throw new Error('Comments must contain JSON data');
    }
    Object.defineProperty(copy, key, {
      enumerable: true,
      value: snapshotCommentData(property.value, ancestors),
    });
  }
  ancestors.delete(value);
  return Object.freeze(copy);
};

const isValidChangeTarget = (target: Record<string, unknown>): boolean => {
  if (target.type !== 'change' || !isCommentId(target.id)) return false;

  for (const key of Object.keys(target)) {
    if (
      key !== 'type' &&
      key !== 'id' &&
      key !== 'incarnation' &&
      key !== 'members'
    ) {
      return false;
    }
  }
  if (target.incarnation !== undefined && !isCommentId(target.incarnation)) {
    return false;
  }
  if (target.members !== undefined) {
    if (!Array.isArray(target.members)) return false;

    for (const member of target.members) {
      if (!record(member) || !isCommentId(member.id)) return false;
      for (const key of Object.keys(member)) {
        if (key !== 'id' && key !== 'incarnations') return false;
      }
      if (
        member.incarnations !== undefined &&
        (!Array.isArray(member.incarnations) ||
          !member.incarnations.every(isCommentId))
      ) {
        return false;
      }
    }
  }

  return true;
};

/** Validate the external canonical record before it becomes live state. */
const validateThread = (input: unknown): CommentThread => {
  if (
    !record(input) ||
    !isCommentId(input.id) ||
    !isCommentId(input.userId) ||
    !timestamp(input.createdAt) ||
    typeof input.excerpt !== 'string' ||
    (input.version !== undefined && !isVersion(input.version)) ||
    !record(input.target) ||
    (input.target.type === 'range'
      ? Object.keys(input.target).length !== 1
      : !isValidChangeTarget(input.target)) ||
    (input.data !== undefined && !record(input.data)) ||
    (input.resolution !== null &&
      (!record(input.resolution) ||
        (input.resolution.resolvedAt !== null &&
          !timestamp(input.resolution.resolvedAt)) ||
        (input.resolution.userId !== null &&
          !isCommentId(input.resolution.userId)))) ||
    !Array.isArray(input.messages) ||
    input.messages.length === 0
  ) {
    throw new Error('Invalid comment thread');
  }
  const messageIds = new Set<string>();
  for (const message of input.messages) {
    if (
      !record(message) ||
      !isCommentId(message.id) ||
      messageIds.has(message.id) ||
      !isCommentId(message.userId) ||
      !timestamp(message.createdAt) ||
      (message.editedAt !== undefined && !timestamp(message.editedAt)) ||
      (message.data !== undefined && !record(message.data)) ||
      !NodeApi.isNodeList(message.body, { deep: true }) ||
      !(message.body as Value)
        .map((node) => NodeApi.string(node))
        .join('\n')
        .trim()
    ) {
      throw new Error('Invalid comment message');
    }
    messageIds.add(message.id);
  }
  return input as CommentThread;
};

const withoutNullData = (value: unknown) => {
  if (!record(value) || value.data !== null) return value;
  const { data: _data, ...rest } = value;
  return Object.freeze(rest);
};

const prepareCommentThread = (input: unknown): CommentThread => {
  const thread = withoutNullData(snapshotCommentData(input));
  return validateThread(
    record(thread) && Array.isArray(thread.messages)
      ? Object.freeze({
          ...thread,
          messages: Object.freeze(thread.messages.map(withoutNullData)),
        })
      : thread
  );
};

const prepareCommentData = (input: unknown): CommentData | null | undefined => {
  if (input === undefined || input === null) return null;
  try {
    const data = snapshotCommentData(input);
    return record(data) ? (data as CommentData) : undefined;
  } catch {
    return undefined;
  }
};

const replaceCommentData = <T extends Readonly<{ data?: CommentData }>>(
  { data: _previous, ...rest }: T,
  data: CommentData | null
) => (data === null ? rest : { ...rest, data });

const ownValue = (value: object, key: PropertyKey) => {
  const property = Object.getOwnPropertyDescriptor(value, key);
  return property && Object.hasOwn(property, 'value')
    ? property.value
    : undefined;
};

const admitThreads = (value: unknown) => {
  const rows = record(value) ? ownValue(value, 'threads') : undefined;
  const anchorsObj = record(value) ? ownValue(value, 'anchors') : undefined;
  if (!Array.isArray(rows) || !record(anchorsObj)) {
    throw new Error(
      'Saved comments need a threads array and an anchors record'
    );
  }
  const threads = new Map<string, CommentThread>();
  const issues: CommentsLoadIssue[] = [];
  for (let index = 0; index < rows.length; index++) {
    const row = ownValue(rows, index);
    const rowId = record(row) ? ownValue(row, 'id') : undefined;
    let thread: CommentThread;
    try {
      thread = prepareCommentThread(row);
    } catch {
      issues.push({
        code: 'invalid-thread',
        id: isCommentId(rowId) ? rowId : null,
      });
      continue;
    }
    if (threads.has(thread.id)) {
      issues.push({ code: 'duplicate-thread', id: thread.id });
    } else threads.set(thread.id, thread);
  }
  return { anchors: anchorsObj, issues, threads };
};

const freezeComment = <T>(value: T): T => {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    Object.values(value).forEach(freezeComment);
  }
  return value;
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

const rootKeyOf = (root: NamedRootKey | undefined): string =>
  root ?? MAIN_ROOT_KEY;

/**
 * Owns comment records and their native range lifetime for one editor.
 * Load `initialComments` from the app's thread rows and quote-verified
 * `CommentAnchor` records, and save `api.anchors()` alongside the document.
 * Successful local thread creation joins session undo after durable commit,
 * except when `history: 'skip'`, through a read-only view, or on a
 * `propose-only` view.
 */
export const BaseCommentsPlugin = definePlugin('comments', {
  effectTypes: [commentCreationHistoryEffect],
  initialState,
  initialViewState: (): CommentsPluginViewState => ({
    activeIds: EMPTY_IDS,
  }),
}).extend(({ editor, store }) => {
  const runtimeOwner = getInternalEditorRuntimeOwner(editor);
  const threads = new Map<string, CommentThread>();
  const anchors = new Map<string, Anchor<Range>>();
  // Live anchors saved while their thread is not loaded here; they paint nothing.
  const orphans = new Map<string, Anchor<Range>>();
  // Structurally valid anchors waiting for matching content to arrive.
  const unresolvedAnchors = new Map<string, CommentAnchor>();
  const unresolvedByRoot = new Map<string, Set<string>>();
  const unresolvedByRootElement = new Map<string, Map<string, Set<string>>>();
  const multiBlockUnresolvedByRoot = new Map<string, Set<string>>();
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
  const rangesAwaitingMutate = new Map<string, Anchor<Range>>();
  const deletedVersions = new Map<string, number>();
  const inFlightMutations = new Map<string, InFlightMutation>();
  const settledMutationIds = new Set<string>();
  const rememberSettledMutationId = (mutationId: string) => {
    if (settledMutationIds.has(mutationId)) {
      settledMutationIds.delete(mutationId);
    } else if (settledMutationIds.size >= 512) {
      const oldest = settledMutationIds.values().next().value;
      if (oldest !== undefined) settledMutationIds.delete(oldest);
    }
    settledMutationIds.add(mutationId);
  };
  const isFillElementId = (id: string) => /^fill\.\d+$/.test(id);
  let sourcesByRoot = new Map<
    Anchor<Range>['root'],
    Array<{ anchor: Anchor<Range>; id: string }>
  >();
  let anchorIds = new Map<ReadonlyAnchor<AnchorValue>, string>();
  let sourceOrder = new Map<string, number>();
  let composer: { anchor: Anchor<Range>; excerpt: string; id: string } | null =
    null;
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
    withStoredAuthoredRead(editor, () => editor.read.revision());

  const getRootStream = (
    root: NamedRootKey | undefined,
    cache?: Map<string, CommentRootStream | null>
  ): CommentRootStream | null => {
    const key = rootKeyOf(root);
    if (cache?.has(key)) return cache.get(key) ?? null;

    const children = withStoredAuthoredRead(editor, () => {
      if (root === undefined) return editor.read.children();
      const exists = editor.read.roots().some((entry) => entry.root === root);
      return exists ? editor.read.root(root) : null;
    });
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
      ? encodeCommentAnchor(stream, range, { revision, root })
      : null;
  };

  const recordTombstone = (id: string, version: number) => {
    const current = deletedVersions.get(id);
    if (current !== undefined && current >= version) return;
    if (deletedVersions.has(id)) {
      deletedVersions.delete(id);
    } else if (deletedVersions.size >= MAX_TOMBSTONES) {
      const oldest = deletedVersions.keys().next().value;
      if (oldest !== undefined) deletedVersions.delete(oldest);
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

  const indexUnresolvedElement = (
    rootKey: string,
    elementId: string,
    threadId: string
  ) => {
    let byElement = unresolvedByRootElement.get(rootKey);
    if (!byElement) {
      byElement = new Map();
      unresolvedByRootElement.set(rootKey, byElement);
    }
    let set = byElement.get(elementId);
    if (!set) {
      set = new Set();
      byElement.set(elementId, set);
    }
    set.add(threadId);
  };

  const unindexUnresolvedElement = (
    rootKey: string,
    elementId: string,
    threadId: string
  ) => {
    const byElement = unresolvedByRootElement.get(rootKey);
    const set = byElement?.get(elementId);
    if (!set) return;
    set.delete(threadId);
    if (set.size === 0) byElement?.delete(elementId);
    if (byElement && byElement.size === 0) {
      unresolvedByRootElement.delete(rootKey);
    }
  };

  const deleteUnresolvedAnchor = (id: string) => {
    const existing = unresolvedAnchors.get(id);
    if (!existing) return false;
    unresolvedAnchors.delete(id);
    const rootKey = rootKeyOf(existing.root);
    const rootSet = unresolvedByRoot.get(rootKey);
    if (rootSet) {
      rootSet.delete(id);
      if (rootSet.size === 0) unresolvedByRoot.delete(rootKey);
    }
    unindexUnresolvedElement(rootKey, existing.start.elementId, id);
    if (existing.end.elementId !== existing.start.elementId) {
      unindexUnresolvedElement(rootKey, existing.end.elementId, id);
      const multiSet = multiBlockUnresolvedByRoot.get(rootKey);
      if (multiSet) {
        multiSet.delete(id);
        if (multiSet.size === 0) multiBlockUnresolvedByRoot.delete(rootKey);
      }
    }
    return true;
  };

  const setUnresolvedAnchor = (id: string, anchor: CommentAnchor) => {
    deleteUnresolvedAnchor(id);
    unresolvedAnchors.set(id, anchor);
    const rootKey = rootKeyOf(anchor.root);
    let rootSet = unresolvedByRoot.get(rootKey);
    if (!rootSet) {
      rootSet = new Set();
      unresolvedByRoot.set(rootKey, rootSet);
    }
    rootSet.add(id);
    indexUnresolvedElement(rootKey, anchor.start.elementId, id);
    if (anchor.end.elementId !== anchor.start.elementId) {
      indexUnresolvedElement(rootKey, anchor.end.elementId, id);
      let multiSet = multiBlockUnresolvedByRoot.get(rootKey);
      if (!multiSet) {
        multiSet = new Set();
        multiBlockUnresolvedByRoot.set(rootKey, multiSet);
      }
      multiSet.add(id);
    }
  };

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
  const rangeIn = (view: Editor, anchor: Anchor<Range>) =>
    anchor.root === view.read.view.root() || isPageView(view)
      ? anchor.resolve(view)
      : null;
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

  const sameIds = (left: readonly string[], right: readonly string[]) =>
    left.length === right.length &&
    left.every((id, index) => id === right[index]);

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

  type CommentsViewStore = Readonly<{
    get: (key: 'activeIds') => readonly string[];
    set: (next: Partial<CommentsPluginViewState>) => void;
    subscribe: (listener: () => void) => () => void;
  }>;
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
  const activeStores = new Map<
    ViewPresentation,
    Readonly<{
      get: () => readonly string[];
      set: (ids: readonly string[]) => void;
    }>
  >();
  const registerPresentation = (view: Editor, viewStore: CommentsViewStore) => {
    const presentation = getViewPresentation(view);
    if (!activeStores.has(presentation)) {
      activeStores.set(presentation, {
        get: () => viewStore.get('activeIds'),
        set: (ids) => viewStore.set({ activeIds: ids }),
      });
      onPresentationRelease(presentation, () => {
        activeStores.delete(presentation);
      });
    }
    return presentation;
  };
  const activeIdsOf = (view: Editor, viewStore: CommentsViewStore) => {
    if (destroyed || isDocumentView(view)) return EMPTY_IDS;
    return viewStore.get('activeIds');
  };
  const setActiveFor = (
    view: Editor,
    ids: readonly string[],
    viewStore: CommentsViewStore
  ) => {
    if (destroyed || isDocumentView(view)) return;
    const presentation = registerPresentation(view, viewStore);
    const previous = viewStore.get('activeIds');
    const live = [...new Set(ids)].filter((id) => {
      const thread = threads.get(id);
      return Boolean(thread && !thread.resolution);
    });
    const next = live.length === 0 ? EMPTY_IDS : Object.freeze(live);
    if (sameIds(previous, next)) return;
    viewStore.set({ activeIds: next });
    threadIndex.refreshIds([...previous, ...next], presentation);
  };
  const pruneActiveId = (id: string) => {
    for (const [presentation, entry] of [...activeStores]) {
      const previous = entry.get();
      if (!previous.includes(id)) continue;
      const next = previous.filter((key) => key !== id);
      entry.set(next.length === 0 ? EMPTY_IDS : Object.freeze(next));
      threadIndex.refreshIds([id], presentation);
    }
  };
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
  const retainIds = (previous: readonly string[], next: string[]) =>
    previous.length === next.length &&
    previous.every((id, index) => id === next[index])
      ? previous
      : Object.freeze(next);
  const normalizeBody = (body: Value) => {
    if (!NodeApi.isNodeList(body, { deep: true })) return null;
    const next = structuredClone(body);
    return next
      .map((node) => NodeApi.string(node))
      .join('\n')
      .trim()
      ? freezeComment(next)
      : null;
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
        if (
          destroyed ||
          (anchors.size === 0 && orphans.size === 0) ||
          !commit.tags.includes('collaboration-snapshot')
        ) {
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
      if (
        unresolvedAnchors.size === 0 &&
        anchors.size === 0 &&
        orphans.size === 0
      ) {
        return;
      }

      const isSnapshotCommit = commit.tags.includes('collaboration-snapshot');
      if (isSnapshotCommit || unresolvedAnchors.size > 0) {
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

        if (isSnapshotCommit && (anchors.size > 0 || orphans.size > 0)) {
          const rootChangedPathsCache = new Map<string, readonly Path[]>();
          const readChangedPaths = (root: NamedRootKey | undefined) => {
            const key = rootKeyOf(root);
            const cached = rootChangedPathsCache.get(key);
            if (cached) return cached;
            const changedKeys = new Set<NodeKey>([
              ...commit.changed.nodeKeys('node', root),
              ...commit.changed.nodeKeys('presence', root),
              ...commit.changed.nodeKeys('text', root),
            ]);
            const paths: Path[] = [];
            withStoredAuthoredRead(editor, () => {
              for (const nodeKey of changedKeys) {
                const entry = editor.read.nodes.get(nodeKey);
                if (entry) paths.push(entry[1]);
              }
            });
            rootChangedPathsCache.set(key, paths);
            return paths;
          };
          const rangeTouchedBySnapshot = (
            range: Range,
            root: NamedRootKey | undefined
          ): boolean => {
            const paths = readChangedPaths(root);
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
              if (inFlightMutations.has(id) || rangesAwaitingMutate.has(id)) {
                continue;
              }
              const saved = lastEncodedAnchors.get(id);
              const { root } = live;
              const preRange = lastLiveRanges.get(id);
              const pre = preRange
                ? (() => {
                    const beforeStream = getBeforeRootStream(root);
                    return beforeStream
                      ? encodeCommentAnchor(beforeStream, preRange, { root })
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
              if (
                mappedAttached &&
                mappedRange &&
                !rangeTouchedBySnapshot(mappedRange, root)
              ) {
                continue;
              }

              const currentRevision = readRevision();
              const resolveCandidate = (candidate: CommentAnchor) => {
                const candidateStream = getRootStream(
                  candidate.root,
                  streamCache
                );
                if (!candidateStream) return null;
                const match = resolveCommentAnchor(candidateStream, candidate, {
                  allowTier3: true,
                  currentRevision,
                  root: candidate.root,
                });
                return match
                  ? { candidate, match, stream: candidateStream }
                  : null;
              };
              const matched =
                resolveCandidate(primary) ??
                (saved && saved !== primary ? resolveCandidate(saved) : null);

              if (matched) {
                const encoded =
                  encodeCommentAnchor(matched.stream, matched.match.range, {
                    revision: currentRevision,
                    root: matched.candidate.root,
                  }) ?? matched.candidate;
                if (
                  mappedAttached &&
                  mappedRange &&
                  RangeApi.equals(mappedRange, matched.match.range)
                ) {
                  lastEncodedAnchors.set(id, encoded);
                  lastLiveRanges.set(id, matched.match.range);
                  continue;
                }
                const nextLive = anchorAt(matched.match.range);
                if (isOrphan) {
                  setOrphan(id, nextLive);
                } else {
                  map.set(id, nextLive);
                  trackLiveRange(id, nextLive);
                  releaseIfUnheld(id, live);
                }
                lastEncodedAnchors.set(id, encoded);
                changedIds.add(id);
                continue;
              }

              map.delete(id);
              lastLiveRanges.delete(id);
              releaseIfUnheld(id, live);
              setUnresolvedAnchor(id, primary);
              changedIds.add(id);
            }
          };

          reverifyLiveMap(anchors, false);
          reverifyLiveMap(orphans, true);
        }

        if (initialUnresolvedIds.size > 0) {
          const touchedRootKeys = new Set<string>();
          if (isHydration) {
            unresolvedByRoot.forEach((_ids, rootKey) =>
              touchedRootKeys.add(rootKey)
            );
          } else {
            unresolvedByRoot.forEach((_ids, rootKey) => {
              const root = rootKey === MAIN_ROOT_KEY ? undefined : rootKey;
              if (
                commit.changed.has('document', root) ||
                (root !== undefined && placedRoots.has(root))
              ) {
                touchedRootKeys.add(rootKey);
              }
            });
          }

          const candidates = new Set<string>();
          if (touchedRootKeys.size > 0) {
            if (isHydration) {
              touchedRootKeys.forEach((rootKey) => {
                unresolvedByRoot.get(rootKey)?.forEach((id) => {
                  if (initialUnresolvedIds.has(id)) candidates.add(id);
                });
              });
            } else {
              // Drive ordinary retries strictly from the elements changed by this commit.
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
                  const byElement = unresolvedByRootElement.get(rootKey);
                  const multiIds = multiBlockUnresolvedByRoot.get(rootKey);
                  if (
                    (!byElement || byElement.size === 0) &&
                    (!multiIds || multiIds.size === 0)
                  ) {
                    return;
                  }

                  const root = rootKey === MAIN_ROOT_KEY ? undefined : rootKey;
                  const changedKeys = new Set<NodeKey>([
                    ...commit.changed.nodeKeys('node', root),
                    ...commit.changed.nodeKeys('presence', root),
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
                  const changedPaths: Path[] = [];
                  for (const key of changedKeys) {
                    const entry = editor.read.nodes.get(key);
                    if (!entry) continue;
                    const [node, path] = entry;
                    if (multiIds && multiIds.size > 0) changedPaths.push(path);
                    if (byElement) {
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
                      if (
                        hasStructure &&
                        path.length > 0 &&
                        !visitedBlocks.has(path[0])
                      ) {
                        visitedBlocks.add(path[0]);
                        const top = children[path[0]];
                        if (top) collectElementIds(top, byElement, true);
                      }
                    }
                  }

                  if (
                    multiIds &&
                    multiIds.size > 0 &&
                    changedPaths.length > 0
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

            const getCandidateStream = (
              raw: CommentAnchor
            ): CommentRootStream | null => {
              if (isHydration) {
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
                  return null;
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
              const stream = getCandidateStream(raw);
              if (!stream) return;
              const needsRevision =
                isHydration ||
                isFillElementId(raw.start.elementId) ||
                isFillElementId(raw.end.elementId);
              const currentRevision = needsRevision
                ? readRevision()
                : undefined;
              const resolved = resolveCommentAnchor(stream, raw, {
                allowTier3: isHydration,
                currentRevision,
                root: raw.root,
              });
              if (!resolved) return;
              const live = anchorAt(resolved.range);
              deleteUnresolvedAnchor(id);
              const thread = threads.get(id);
              if (thread) {
                if (thread.target.type === 'range') {
                  const displaced = anchors.get(id);
                  anchors.set(id, live);
                  releaseIfUnheld(id, displaced);
                } else {
                  live.release();
                  return;
                }
              } else {
                setOrphan(id, live);
              }
              const encoded =
                encodeCommentAnchor(stream, resolved.range, {
                  revision: readRevision(),
                  root: raw.root,
                }) ?? raw;
              lastEncodedAnchors.set(id, encoded);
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

      if (anchors.size > 0 || orphans.size > 0) {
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
          if (nextRange) lastLiveRanges.set(id, nextRange);
          else lastLiveRanges.delete(id);
        }
      }
    });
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

  const assertTextRange = (reader: Editor, range: Range | null) => {
    if (!range) throw new Error('Invalid comment range');
    const root = SelectionApi.root(range);
    const children =
      root === undefined ? reader.read.children() : reader.read.root(root);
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
      const currentRevision = readRevision();
      const stream = getRootStream(validAnchor.root, streamCache);
      const resolved = stream
        ? resolveCommentAnchor(stream, validAnchor, {
            allowTier3: true,
            currentRevision,
            root: validAnchor.root,
          })
        : null;
      if (resolved) {
        const live = anchorAt(resolved.range);
        (thread ? nextAnchors : nextOrphans).set(id, live);
        nextEncoded.set(
          id,
          (stream &&
            encodeCommentAnchor(stream, resolved.range, {
              revision: currentRevision,
              root: validAnchor.root,
            })) ??
            validAnchor
        );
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
    if (initialComments) {
      const loaded = admitAnchors(initialComments, orphans);
      const previousOrphans = [...orphans];
      loaded.anchors.forEach((anchor, id) => anchors.set(id, anchor));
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
    encodedAnchor?: CommentAnchor | null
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
          thread.version !== undefined &&
          (settledTombstone === undefined ||
            thread.version > settledTombstone) &&
          (settledExisting === undefined ||
            (settledExisting.version !== undefined &&
              thread.version > settledExisting.version));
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
      const hasLiveAnchor = hasAttachedLiveAnchor(previousAnchor);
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
              (Boolean(rawAnchor) &&
                !isEqual(unresolvedAnchors.get(id), rawAnchor)))
          : Boolean(
              previousAnchor || previousOrphan || unresolvedAnchors.has(id)
            );

      if (sameVersionOrBody && !needsAnchorUpdate) {
        continue;
      }

      if (tombstone !== undefined) {
        deletedVersions.delete(id);
      }

      if (inFlight) {
        inFlight.superseded = true;
      }
      if (queues.has(id)) {
        generations.set(id, (generations.get(id) ?? 0) + 1);
      }

      let anchorTouched = false;

      if (thread.target.type === 'range') {
        if (hasLiveAnchor) {
          // Keep the live anchor tracking local edits instead of replacing it with a stale wire anchor.
        } else if (rawAnchor) {
          const rev = readCurrentRevision();
          const stream = getRootStream(rawAnchor.root, streamCache);
          const resolved = stream
            ? resolveCommentAnchor(stream, rawAnchor, {
                allowTier3: true,
                currentRevision: rev,
                root: rawAnchor.root,
              })
            : null;
          orphans.delete(id);
          if (resolved) {
            deleteUnresolvedAnchor(id);
            const live = anchorAt(resolved.range);
            anchors.set(id, live);
            lastEncodedAnchors.set(
              id,
              (stream &&
                encodeCommentAnchor(stream, resolved.range, {
                  revision: rev,
                  root: rawAnchor.root,
                })) ??
                rawAnchor
            );
          } else {
            anchors.delete(id);
            setUnresolvedAnchor(id, rawAnchor);
          }
          anchorTouched = true;
        } else if (previousOrphan) {
          orphans.delete(id);
          deleteUnresolvedAnchor(id);
          anchors.set(id, previousOrphan);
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
      }

      const hadThread = Boolean(existing);
      const prevResolved = Boolean(existing?.resolution);
      const nextResolved = Boolean(thread.resolution);
      const threadChanged = !existing || !isEqual(existing, thread);

      threads.set(id, thread);

      if (anchorTouched || previousAnchor !== anchors.get(id)) {
        anchorsChangedIds.add(id);
        releaseIfUnheld(id, previousAnchor);
      }
      if (previousOrphan && previousOrphan !== anchors.get(id)) {
        releaseIfUnheld(id, previousOrphan);
      }
      if (threadChanged || anchorTouched) {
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
      idsToPrune.size === 0
    ) {
      return true;
    }

    rebuildSnapshot();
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

  const commitMutation = async (
    id: string,
    operation: CommentOperation,
    proposed: CommentThread | null,
    actorId: string,
    anchor?: Anchor<Range>,
    {
      afterWrite,
      allowEmpty = false,
      isCurrent = () => true,
      signal,
    }: {
      afterWrite?: (canonical: CommentThread | null) => void;
      allowEmpty?: boolean;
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
          if (
            currentTombstone !== undefined &&
            (echoThread.version === undefined ||
              echoThread.version <= currentTombstone)
          ) {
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
          }

          const echoAnchor = echo.anchor;
          const existingAttached = hasAttachedLiveAnchor(anchors.get(id));
          let nextLocation = location;
          let nextEncoded =
            !nextLocation && existingAttached
              ? encodedAnchor
              : (echoAnchor ?? encodedAnchor);
          if (
            echoThread.target.type === 'range' &&
            !nextLocation &&
            !existingAttached &&
            echoAnchor
          ) {
            const rev = storedRevision();
            const stream = getRootStream(echoAnchor.root);
            const resolved = stream
              ? resolveCommentAnchor(stream, echoAnchor, {
                  allowTier3: true,
                  currentRevision: rev,
                  root: echoAnchor.root,
                })
              : null;
            if (resolved) {
              deleteUnresolvedAnchor(id);
              nextLocation = anchorAt(resolved.range);
              nextEncoded =
                (stream &&
                  encodeCommentAnchor(stream, resolved.range, {
                    revision: rev,
                    root: echoAnchor.root,
                  })) ??
                echoAnchor;
            } else {
              setUnresolvedAnchor(id, echoAnchor);
            }
          }

          rememberSettledMutationId(mutationId);
          setThread(
            id,
            echoThread,
            nextLocation,
            runAfterWrite && afterWrite
              ? () => afterWrite(echoThread)
              : undefined,
            nextEncoded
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
        }
        rememberSettledMutationId(mutationId);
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
        }
      } else {
        if (
          (currentTombstone !== undefined &&
            (canonical.version === undefined ||
              canonical.version <= currentTombstone)) ||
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
        }
      }

      rememberSettledMutationId(mutationId);
      setThread(
        id,
        canonical,
        existingAttached && !location ? undefined : location,
        !abortedAfterCommit && afterWrite
          ? () => afterWrite(canonical)
          : undefined,
        effectiveEncodedAnchor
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

  const replayCreation = async (
    replayEditor: RuntimeAnyEditor,
    transition: CommentCreationHistoryTransition
  ): Promise<
    EditorEffectHistoryReplayResult<CommentCreationHistoryTransition>
  > => {
    const thread = transition.value ?? transition.previous;
    if (!thread) {
      return { reason: 'comments-thread-changed', status: 'blocked' };
    }
    const result = await enqueue<
      EditorEffectHistoryReplayResult<CommentCreationHistoryTransition>
    >(thread.id, async () => {
      const current = threads.get(thread.id) ?? null;
      if (
        !sameThread(current, transition.previous) ||
        thread.messages.length !== 1 ||
        thread.messages[0]?.id !== transition.messageId
      ) {
        return {
          status: 'applied',
          value: {
            reason: 'comments-thread-changed',
            status: 'blocked',
          } as const,
        };
      }

      let restoredAnchor: Anchor<Range> | undefined;
      try {
        if (transition.value?.target.type === 'range') {
          if (!transition.attachment) {
            return {
              status: 'applied',
              value: {
                reason: 'comments-attachment-unavailable',
                status: 'blocked',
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
                status: 'blocked',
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
        const mutation = await commitMutation(
          thread.id,
          transition.value ? 'createThread' : 'removeThread',
          transition.value,
          readEditorAuthor(replayEditor),
          restoredAnchor,
          {
            afterWrite: (canonical) => {
              value = canonical;
            },
            allowEmpty: true,
            isCurrent: () =>
              sameThread(threads.get(thread.id) ?? null, transition.previous),
          }
        );

        if (mutation.status !== 'applied') {
          return {
            status: 'applied',
            value: {
              reason:
                mutation.status === 'rejected' && mutation.code
                  ? `comments-${mutation.code}`
                  : `comments-${mutation.status}`,
              status: 'blocked',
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

  const mutateThread = (
    commandEditor: RuntimeAnyEditor,
    id: string,
    operation: CommentOperation,
    actorId: string,
    propose: (
      thread: CommentThread
    ) => CommentThread | null | Readonly<{ invalid: CommentInvalidReason }>,
    signal?: AbortSignal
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
            const proposed = propose(current);
            if (proposed !== null && 'invalid' in proposed) {
              return { reason: proposed.invalid, status: 'invalid' };
            }
            return commitMutation(
              id,
              operation,
              proposed && freezeComment(proposed),
              actorId,
              undefined,
              { signal }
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

  const destroy = () => {
    if (destroyed) return;
    destroyed = true;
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
    if (
      COMMENT_CREATION_HISTORY_REPLAYERS.get(runtimeOwner) === replayCreation
    ) {
      COMMENT_CREATION_HISTORY_REPLAYERS.delete(runtimeOwner);
    }
    activeStores.clear();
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
    unresolvedByRoot.clear();
    unresolvedByRootElement.clear();
    multiBlockUnresolvedByRoot.clear();
    lastEncodedAnchors.clear();
    deletedVersions.clear();
    inFlightMutations.clear();
    submitHolds.clear();
    rangesAwaitingMutate.clear();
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

  COMMENT_CREATION_HISTORY_REPLAYERS.set(runtimeOwner, replayCreation);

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

        if (input.target.type === 'range') {
          if (pending) {
            anchor = pending;
          } else {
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
            children = withStoredAuthoredRead(editor, () => {
              if (targetRoot === undefined) return editor.read.children();
              const exists = editor.read
                .roots()
                .some((entry) => entry.root === targetRoot);
              return exists ? editor.read.root(targetRoot) : null;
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
        hold(anchor);
        try {
          return await enqueue(
            thread.id,
            async () => {
              if (threads.has(thread.id)) {
                return { reason: 'duplicate-id', status: 'invalid' };
              }
              const result = await commitMutation(
                thread.id,
                'createThread',
                thread,
                actorId,
                anchor,
                {
                  afterWrite: (canonical) => {
                    if (!canonical || input.signal?.aborted) return;
                    if (commandEditor.read.view.isReadOnly()) return;
                    const { withHistory } = input;
                    const skipHistory =
                      input.history === 'skip' ||
                      isProposeOnlyView(commandEditor);

                    if (skipHistory) {
                      if (withHistory) {
                        commandEditor.update({ history: 'skip' }, (tx) =>
                          withHistory(tx, canonical)
                        );
                      }
                      return;
                    }

                    const history = commandEditor.plugin(HistoryPlugin);
                    if (!history.installed) {
                      if (withHistory) {
                        commandEditor.update((tx) =>
                          withHistory(tx, canonical)
                        );
                      }
                      return;
                    }
                    const step = {
                      anchorId: anchor ? getAnchorRuntimeId(anchor) : null,
                      attachment: anchor
                        ? captureHistoryAnchor(editor, anchor)
                        : null,
                      messageId: canonical.messages[0].id,
                      previous: null,
                      value: canonical,
                    };

                    recordEditorHistoryEffect(
                      commandEditor,
                      commentCreationHistoryEffect,
                      step,
                      (tx) => withHistory?.(tx, canonical)
                    );
                  },
                  signal: input.signal,
                }
              );
              return result.status === 'applied'
                ? { status: 'applied', value: thread.id }
                : result;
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
        applyRemote: applyRemoteUpdate,
        /** Resolve a live attachment without copying it into the conversation. */
        attachment: (id: string): CommentAttachment | null => {
          const thread = threads.get(id);
          if (!thread) return null;
          if (thread.target.type === 'change') return thread.target;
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
            range: structuredClone(range),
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
          if (!at || destroyed || isDocumentView(commandEditor)) return false;
          let range: Range | null;
          try {
            range = commandRange(commandEditor, at);
          } catch {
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
            pending: Object.freeze({ excerpt }),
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
          if (isDocumentView(commandEditor)) return;
          cancelComposer();
        },
        /** Publish from the pending selection; failure or abort preserves the composer. */
        create: async (
          body: Value,
          options: CommentMutationOptions = {}
        ): Promise<CommentMutationResult<string>> => {
          if (options.signal?.aborted) return { status: 'aborted' };
          if (destroyed) return { status: 'stale' };
          if (isDocumentView(commandEditor)) {
            return { reason: 'document-view', status: 'invalid' };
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
        /**
         * Encode a live range in this view into a durable `CommentAnchor`
         * stamped with the current stored document revision, or `null` when
         * invalid or empty.
         */
        encodeAnchor: (range: Range): CommentAnchor | null => {
          if (destroyed) return null;
          let viewRange: Range;
          try {
            viewRange = commandRange(commandEditor, range);
          } catch {
            return null;
          }
          const storedRange = liftAuthoredViewRange(commandEditor, viewRange);
          if (!storedRange) return null;
          return encodeStoredRange(storedRange, storedRevision());
        },
        /** Stable membership and pending-composer state for targeted UI reads. */
        getSnapshot: () =>
          isDocumentView(commandEditor) ? documentViewSnapshot() : snapshot,
        /** Read immutable conversation data; document mapping preserves identity. */
        getThread: (id: string) => threads.get(id),
        /** Read live semantic records. Save `anchors()` with the document. */
        getThreads: (): readonly CommentThread[] =>
          Object.freeze([...threads.values()]),
        idsAt: (location: Location) =>
          threadIndex.idsAt(commandEditor, location),
        /** Resolve the pending selection without exposing its native handle. */
        pendingRange: () =>
          isDocumentView(commandEditor)
            ? null
            : freezeComment(
                structuredClone(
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
        /** Reopen a resolved discussion without touching document history. */
        reopen: (
          id: string,
          options: CommentMutationOptions = {}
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
            options.signal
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
        /** Close a discussion outside document history. Reopen is its inverse. */
        resolve: (
          id: string,
          options: CommentMutationOptions = {}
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
            options.signal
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
          registerPresentation(commandEditor, viewStore);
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
        /** Observe mapped attachments without rewriting semantic thread records. */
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
          : (activeStores.get(getViewPresentation(view))?.get() ?? EMPTY_IDS);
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
