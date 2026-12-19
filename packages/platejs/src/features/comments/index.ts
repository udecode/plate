import {
  type Commit,
  definePlugin,
  type Descendant,
  type Editor,
  type ElementNode,
  getPlainText,
  getProjectedNodeOrigin,
  HistoryReplayPort,
  type HistoryReplayPortApi,
  isElementNode,
  isSafeObjectKey,
  isTextNode,
  LockPolicyPort,
  type NodeKey,
  type Path,
  pathCompare,
  pathEquals,
  type Point,
  type Range,
  RangeApi,
  sameValue,
  type Selection,
  SelectionApi,
  type TextNode,
  type Transaction,
} from '../../core';
import { EDITOR_INTERNALS, getRawSession } from '../../core/commit-pipeline';
import { mapPoint } from '../../core/steps';

export * from './sync';

const getRootEditor = (editor: Editor): Editor => {
  let cur = editor;
  const seen = new Set<Editor>();
  while (!seen.has(cur)) {
    seen.add(cur);
    const parent = EDITOR_INTERNALS.get(cur)?.parentEditor;
    if (!parent || parent === cur) break;
    cur = parent;
  }
  return cur;
};

interface AuthoredChangeBridgeLike {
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

const readAuthoredChangeBridge = (
  editor: Editor
): AuthoredChangeBridgeLike | null => {
  try {
    const inst = editor.plugin({ key: 'authored' }) as {
      readonly api?: AuthoredChangeBridgeLike;
      readonly installed?: boolean;
      readonly read?: AuthoredChangeBridgeLike;
    };
    if (!inst?.installed) return null;
    const { api } = inst;
    const { read } = inst;
    if (!api && !read) return null;
    return {
      change: read?.change ?? api?.change,
      groupOf: read?.groupOf ?? api?.groupOf,
      outcome: read?.outcome ?? api?.outcome,
      view: read?.view ?? api?.view,
    };
  } catch {
    return null;
  }
};

const normalizePersistedOutcome = (
  raw: unknown
): 'accepted' | 'contested' | 'rejected' | null => {
  if (raw === 'accepted' || raw === 'accept') return 'accepted';
  if (raw === 'rejected' || raw === 'reject') return 'rejected';
  if (raw === 'contested') return 'contested';
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const rec = raw as Record<string, unknown>;
    return (
      normalizePersistedOutcome(rec.outcome) ??
      normalizePersistedOutcome(rec.verdict) ??
      normalizePersistedOutcome(rec.status) ??
      normalizePersistedOutcome(rec.action) ??
      normalizePersistedOutcome(rec.decision)
    );
  }
  return null;
};

const readPersistedChangeOutcome = (
  editor: Editor,
  changeId: string,
  incarnation?: string
): 'accepted' | 'contested' | 'rejected' | null => {
  const rootEd = getRootEditor(editor);
  const rawSession = getRawSession(rootEd) as
    | {
        readonly value?: {
          readonly records?: Readonly<Record<string, unknown>>;
        };
      }
    | undefined;
  const records = rawSession?.value?.records ?? rootEd.read.value().records;
  if (!records || typeof records !== 'object') return null;

  let hasAccepted = false;
  let hasRejected = false;
  let hasContested = false;
  const recordOutcome = (
    parsed: 'accepted' | 'contested' | 'rejected' | null
  ) => {
    if (parsed === 'contested') hasContested = true;
    else if (parsed === 'accepted') hasAccepted = true;
    else if (parsed === 'rejected') hasRejected = true;
  };

  for (const collectionKey of ['authored-verdicts', 'authored-outcomes']) {
    const bucket = records[collectionKey];
    if (!bucket || typeof bucket !== 'object') continue;
    const rec = bucket as Record<string, unknown>;
    if (incarnation && Object.hasOwn(rec, incarnation)) {
      recordOutcome(normalizePersistedOutcome(rec[incarnation]));
    }
    if (Object.hasOwn(rec, changeId)) {
      recordOutcome(normalizePersistedOutcome(rec[changeId]));
    }
    for (const [k, entry] of Object.entries(rec)) {
      if (
        k === `${changeId}:accepted` ||
        k === `${changeId}:rejected` ||
        k === `${changeId}:contested` ||
        (incarnation !== undefined &&
          (k === `${incarnation}:accepted` ||
            k === `${incarnation}:rejected` ||
            k === `${incarnation}:contested`))
      ) {
        recordOutcome(normalizePersistedOutcome(entry));
        continue;
      }
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
      const obj = entry as Record<string, unknown>;
      const matchesId =
        obj.change === changeId ||
        obj.changeId === changeId ||
        obj.id === changeId ||
        obj.groupId === changeId ||
        (incarnation !== undefined &&
          (obj.incarnation === incarnation || obj.id === incarnation));
      if (!matchesId) continue;
      recordOutcome(normalizePersistedOutcome(obj));
    }
  }
  if (hasContested || (hasAccepted && hasRejected)) return 'contested';
  if (hasAccepted) return 'accepted';
  if (hasRejected) return 'rejected';
  return null;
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
  const isPreview = !ignorePreview && bridge.view?.()?.preview !== undefined;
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
      const outcome =
        bridge.outcome?.(member.id, incarnation) ??
        readPersistedChangeOutcome(view, member.id, incarnation);

      if (outcome === 'pending') {
        hasPending = true;
        activeChangeId ??= member.id;
        if (!isPreview) {
          const memberRanges = bridge.change?.(member.id, incarnation)?.ranges;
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
    ? (bridge.groupOf?.(activeChangeId)?.id ?? null)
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

const defaultCommentsOptions: CommentsPluginOptions = {};

function normalizeCommentBody(
  body: CommentBodyValue | string
): CommentBodyValue {
  if (typeof body === 'string') {
    return [{ children: [{ text: body }], type: 'paragraph' }];
  }
  return body;
}

function orderRangeEndpoints(range: Range): readonly [Point, Point] {
  const cmp = pathCompare(range.anchor.path, range.focus.path);
  if (cmp < 0) return [range.anchor, range.focus];
  if (cmp > 0) return [range.focus, range.anchor];
  return range.anchor.offset <= range.focus.offset
    ? [range.anchor, range.focus]
    : [range.focus, range.anchor];
}

function collectTextLeavesInDoc(
  nodes: readonly Descendant[],
  basePath: Path = [],
  out: Array<{ readonly node: TextNode; readonly path: Path }> = []
): Array<{ readonly node: TextNode; readonly path: Path }> {
  for (let i = 0; i < nodes.length; i += 1) {
    const child = nodes[i];
    const p = [...basePath, i];
    if (isTextNode(child)) {
      out.push({ node: child, path: p });
    } else if (isElementNode(child)) {
      collectTextLeavesInDoc(child.children, p, out);
    }
  }
  return out;
}

function getRootNodes(editor: Editor, root?: string): readonly Descendant[] {
  if (!root || root === 'main') return editor.read.children();
  const { roots } = editor.read.value();
  return roots && Object.hasOwn(roots, root) ? (roots[root] ?? []) : [];
}

function toDocRoot(root?: string): string | undefined {
  return root === undefined || root === 'main' ? undefined : root;
}

function isValidCommentTarget(value: unknown): value is CommentTarget {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const rec = value as Record<string, unknown>;
  if (rec.type === 'range') return true;
  return (
    rec.type === 'change' && typeof rec.id === 'string' && rec.id.length > 0
  );
}

const isIsoTimestamp = (value: unknown): value is string =>
  typeof value === 'string' &&
  /^\d{4}-\d{2}-\d{2}T/.test(value) &&
  Number.isFinite(Date.parse(value));

const isValidVersion = (value: unknown): value is number =>
  typeof value === 'number' &&
  Number.isSafeInteger(value) &&
  value >= 0 &&
  value < Number.MAX_SAFE_INTEGER;

const isValidCommentNodeList = (nodes: unknown): boolean => {
  if (!Array.isArray(nodes) || nodes.length === 0) return false;
  for (const node of nodes) {
    if (!isPlainRecord(node)) return false;
    if (typeof node.text === 'string') continue;
    if (typeof node.type === 'string' && Array.isArray(node.children)) {
      if (!isValidCommentNodeList(node.children)) return false;
      continue;
    }
    return false;
  }
  return true;
};

const hasCommentBodyText = (nodes: readonly unknown[]): boolean => {
  for (const node of nodes) {
    if (!isPlainRecord(node)) continue;
    if (typeof node.text === 'string' && node.text.trim().length > 0) {
      return true;
    }
    if (typeof node.ref === 'string' && node.ref.trim().length > 0) {
      return true;
    }
    if (Array.isArray(node.children) && hasCommentBodyText(node.children)) {
      return true;
    }
  }
  return false;
};

const isValidStrictCommentTarget = (value: unknown): value is CommentTarget => {
  if (!isPlainRecord(value)) return false;
  if (value.type === 'range') {
    return Object.keys(value).length === 1;
  }
  if (value.type !== 'change') return false;
  if (typeof value.id !== 'string' || value.id.length === 0) return false;
  for (const key of Object.keys(value)) {
    if (
      key !== 'type' &&
      key !== 'id' &&
      key !== 'incarnation' &&
      key !== 'members'
    ) {
      return false;
    }
  }
  if (
    value.incarnation !== undefined &&
    (typeof value.incarnation !== 'string' || value.incarnation.length === 0)
  ) {
    return false;
  }
  if (value.members !== undefined) {
    if (!Array.isArray(value.members)) return false;
    for (const member of value.members) {
      if (
        !isPlainRecord(member) ||
        typeof member.id !== 'string' ||
        member.id.length === 0
      ) {
        return false;
      }
      for (const key of Object.keys(member)) {
        if (key !== 'id' && key !== 'incarnations') return false;
      }
      if (
        member.incarnations !== undefined &&
        (!Array.isArray(member.incarnations) ||
          !member.incarnations.every(
            (inc) => typeof inc === 'string' && inc.length > 0
          ))
      ) {
        return false;
      }
    }
  }
  return true;
};

const isAdmissibleInitialThread = (value: unknown): value is CommentThread => {
  if (!isPlainRecord(value)) return false;
  if (
    typeof value.id !== 'string' ||
    value.id.length === 0 ||
    !isSafeObjectKey(value.id) ||
    typeof value.userId !== 'string' ||
    value.userId.length === 0 ||
    !isIsoTimestamp(value.createdAt) ||
    typeof value.excerpt !== 'string' ||
    (value.version !== undefined && !isValidVersion(value.version)) ||
    !isValidStrictCommentTarget(value.target) ||
    (value.data !== undefined &&
      value.data !== null &&
      !isPlainRecord(value.data)) ||
    (value.resolution !== null &&
      (!isPlainRecord(value.resolution) ||
        (value.resolution.resolvedAt !== null &&
          !isIsoTimestamp(value.resolution.resolvedAt)) ||
        (value.resolution.userId !== null &&
          (typeof value.resolution.userId !== 'string' ||
            value.resolution.userId.length === 0)))) ||
    !Array.isArray(value.messages) ||
    value.messages.length === 0
  ) {
    return false;
  }
  const seenMsgIds = new Set<string>();
  for (const msg of value.messages) {
    if (
      !isPlainRecord(msg) ||
      typeof msg.id !== 'string' ||
      msg.id.length === 0 ||
      seenMsgIds.has(msg.id) ||
      typeof msg.userId !== 'string' ||
      msg.userId.length === 0 ||
      !isIsoTimestamp(msg.createdAt) ||
      (msg.editedAt !== undefined && !isIsoTimestamp(msg.editedAt)) ||
      (msg.data !== undefined &&
        msg.data !== null &&
        !isPlainRecord(msg.data)) ||
      !isValidCommentNodeList(msg.body) ||
      !hasCommentBodyText(msg.body as readonly unknown[])
    ) {
      return false;
    }
    seenMsgIds.add(msg.id);
  }
  return true;
};

const isValidCommentAnchorEndpoint = (ep: unknown): boolean =>
  isPlainRecord(ep) &&
  typeof ep.elementId === 'string' &&
  ep.elementId.length > 0 &&
  typeof ep.offset === 'number' &&
  Number.isSafeInteger(ep.offset) &&
  ep.offset >= 0;

const isValidCommentAnchor = (value: unknown): value is CommentAnchor => {
  if (!isPlainRecord(value)) return false;
  return (
    isValidCommentAnchorEndpoint(value.start) &&
    isValidCommentAnchorEndpoint(value.end) &&
    isPlainRecord(value.quote) &&
    typeof value.quote.exact === 'string' &&
    (value.quote.prefix === undefined ||
      typeof value.quote.prefix === 'string') &&
    (value.quote.suffix === undefined ||
      typeof value.quote.suffix === 'string') &&
    (value.revision === undefined ||
      (typeof value.revision === 'string' && value.revision.length > 0)) &&
    (value.root === undefined ||
      (typeof value.root === 'string' && value.root.length > 0))
  );
};

/** Type guard validating the required shape of a CommentThread object. */
export function isValidCommentThread(value: unknown): value is CommentThread {
  if (!value || typeof value !== 'object') return false;
  const rec = value as Record<string, unknown>;
  return (
    typeof rec.id === 'string' &&
    rec.id.length > 0 &&
    isSafeObjectKey(rec.id) &&
    Array.isArray(rec.messages) &&
    isValidCommentTarget(rec.target)
  );
}

function isEditorReadOnlyOrRootLocked(editor: Editor, root?: string): boolean {
  const lockPort = editor.getPort(LockPolicyPort);
  if (!lockPort) return false;
  if (lockPort.isRootLocked(root)) return true;
  if (root !== undefined && root !== 'main' && lockPort.isRootLocked('main')) {
    return true;
  }
  return false;
}

function collectLeavesInBlock(
  block: Descendant,
  blockIndex: number
): Array<{ readonly node: TextNode; readonly path: Path }> {
  if (isTextNode(block)) {
    return [{ node: block, path: [blockIndex] }];
  }
  if (isElementNode(block)) {
    return collectTextLeavesInDoc(block.children, [blockIndex]);
  }
  return [];
}

function getBlockOffsetForPoint(
  block: Descendant,
  blockIndex: number,
  targetPath: Path,
  targetOffset: number
): number {
  const leaves = collectLeavesInBlock(block, blockIndex);
  let cursor = 0;
  for (const leaf of leaves) {
    const len = leaf.node.text.length;
    if (pathEquals(leaf.path, targetPath)) {
      return cursor + Math.max(0, Math.min(targetOffset, len));
    }
    cursor += len;
  }
  return cursor;
}

function resolvePointFromBlockOffset(
  block: Descendant,
  blockIndex: number,
  blockOffset: number,
  root?: string,
  preferNextLeaf = false
): Point | null {
  const leaves = collectLeavesInBlock(block, blockIndex);
  if (leaves.length === 0) return null;
  const clamped = Math.max(0, blockOffset);
  let cursor = 0;
  for (let i = 0; i < leaves.length; i += 1) {
    const leaf = leaves[i];
    const len = leaf.node.text.length;
    const isLast = i === leaves.length - 1;
    if (
      isLast ||
      (preferNextLeaf ? clamped < cursor + len : clamped <= cursor + len)
    ) {
      return {
        offset: Math.max(0, Math.min(clamped - cursor, len)),
        path: leaf.path,
        ...(root ? { root } : {}),
      };
    }
    cursor += len;
  }
  return null;
}

function findQuoteRangeInBlock(
  block: Descendant,
  blockIndex: number,
  quote: string,
  occurrence = 1,
  root?: string
): Range | null {
  if (!quote || !Number.isFinite(occurrence) || occurrence < 1) return null;
  const leaves = collectLeavesInBlock(block, blockIndex);
  if (leaves.length === 0) return null;
  const fullText = leaves.map((l) => l.node.text).join('');
  const targetOcc = Math.floor(occurrence);
  let from = 0;
  let found = -1;
  for (let i = 0; i < targetOcc; i += 1) {
    found = fullText.indexOf(quote, from);
    if (found === -1) return null;
    from = found + quote.length;
  }
  const anchor = resolvePointFromBlockOffset(block, blockIndex, found, root);
  const focus = resolvePointFromBlockOffset(
    block,
    blockIndex,
    found + quote.length,
    root
  );
  return anchor && focus ? { anchor, focus } : null;
}

function applyCommentMarksToRange(
  tx: Transaction,
  editor: Editor,
  range: Range,
  threadId: string
): void {
  const [start, end] = RangeApi.edges(range);
  const root = toDocRoot(start.root ?? end.root);
  const markKey = `comment_${threadId}`;
  const markPatch = { comment: true, [markKey]: true };
  const leaves = collectTextLeavesInDoc(getRootNodes(editor, root));
  const selected = leaves.filter(
    ({ path }) =>
      pathCompare(path, start.path) >= 0 && pathCompare(path, end.path) <= 0
  );
  if (selected.length === 0) return;

  const isCollapsedRange =
    pathEquals(start.path, end.path) && start.offset === end.offset;

  // Iterate in reverse document order so splitLeaf never shifts earlier leaf paths.
  for (let i = selected.length - 1; i >= 0; i -= 1) {
    const { node, path } = selected[i];
    const len = node.text.length;
    const isStart = pathEquals(path, start.path);
    const isEnd = pathEquals(path, end.path);
    const s = isStart ? Math.max(0, Math.min(start.offset, len)) : 0;
    const e = isEnd ? Math.max(s, Math.min(end.offset, len)) : len;
    if (e === s) {
      if (isCollapsedRange) {
        tx.setLeafMarks(path, markPatch, root);
      }
      continue;
    }
    if (s === 0 && e === len) {
      tx.setLeafMarks(path, markPatch, root);
      continue;
    }
    if (e < len) {
      tx.splitLeaf(path, e, root);
    }
    if (s > 0) {
      tx.splitLeaf(path, s, root);
      const markedPath = [...path.slice(0, -1), (path.at(-1) ?? 0) + 1];
      tx.setLeafMarks(markedPath, markPatch, root);
    } else {
      tx.setLeafMarks(path, markPatch, root);
    }
  }
}

function clearCommentMarksForThread(
  tx: Transaction,
  editor: Editor,
  threadId: string,
  root?: string
): void {
  const docRoot = toDocRoot(root);
  const targetKey = `comment_${threadId}`;
  const leaves = collectTextLeavesInDoc(getRootNodes(editor, docRoot));
  for (const { node, path } of leaves) {
    if (!node[targetKey]) continue;
    const hasOther = Object.keys(node).some(
      (k) =>
        k.startsWith('comment_') && k !== targetKey && node[k] !== undefined
    );
    tx.setLeafMarks(
      path,
      {
        ...(hasOther ? {} : { comment: undefined }),
        [targetKey]: undefined,
      },
      docRoot
    );
  }
}

function findBlockIndexByElementId(
  nodes: readonly Descendant[],
  elementId: string
): number {
  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i];
    if (isElementNode(node) && node.id === elementId) return i;
  }
  const match = /^block\.(\d+)$/.exec(elementId);
  if (match) {
    const idx = Number(match[1]);
    if (Number.isInteger(idx) && idx >= 0 && idx < nodes.length) return idx;
  }
  return -1;
}

function findFirstLeafPathInBlock(
  node: Descendant,
  basePath: Path
): Path | null {
  if (isTextNode(node)) return basePath;
  if (isElementNode(node)) {
    for (let i = 0; i < node.children.length; i += 1) {
      const found = findFirstLeafPathInBlock(node.children[i], [
        ...basePath,
        i,
      ]);
      if (found) return found;
    }
  }
  return null;
}

interface CommentCreationHistoryValue {
  readonly anchor?: CommentAnchor;
  readonly previous: CommentThread | null;
  readonly threadId: string;
  readonly value: CommentThread | null;
}

const COMMENT_CREATION_HISTORY_EFFECT = Object.freeze({
  invert: (step: CommentCreationHistoryValue): CommentCreationHistoryValue => ({
    ...(step.anchor ? { anchor: step.anchor } : {}),
    previous: step.value,
    threadId: step.threadId,
    value: step.previous,
  }),
  key: 'comments:creation',
});

interface CommentResolutionHistoryValue {
  readonly previous: CommentResolution;
  readonly threadId: string;
  readonly value: CommentResolution;
}

const COMMENT_RESOLUTION_HISTORY_EFFECT = Object.freeze({
  invert: (
    step: CommentResolutionHistoryValue
  ): CommentResolutionHistoryValue => ({
    previous: step.value,
    threadId: step.threadId,
    value: step.previous,
  }),
  key: 'comments:resolution',
});

interface HistoryPortWithEffects extends HistoryReplayPortApi {
  readonly record?: (
    effect: unknown,
    value: unknown,
    options?: { readonly firstWrite?: Promise<unknown> }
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

interface SessionCommentsState {
  activeCommentIds: readonly string[];
  readonly activeListeners: Set<() => void>;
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
  readonly attachmentListeners: Set<() => void>;
  readonly carriedCutThreadIds: Set<string>;
  commitUnsub: (() => void) | null;
  readonly deletedRecordIds: Set<string>;
  readonly echoedMutationIds: Set<string>;
  lastHandledCommit: Commit | null;
  lastNotifiedSnapshot: CommentsSnapshot | null;
  lastSnapshot: CommentsSnapshot | null;
  readonly loadIssues: CommentsLoadIssue[];
  readonly localAnchors: Map<string, CommentAnchor>;
  readonly localThreads: Map<string, CommentThread>;
  onCommit: ((commit: Commit) => void) | null;
  pendingComment: PendingComment | null;
  pendingRangeState: Range | null;
  seeded: boolean;
  readonly snapshotListeners: Set<() => void>;
  readonly threadListeners: Set<() => void>;
}

const SHARED_COMMENT_SESSION_STATES = new WeakMap<
  object,
  SessionCommentsState
>();

const sameStringList = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.every((item, idx) => item === b[idx]);

const sameIssuesList = (
  a: readonly CommentsLoadIssue[],
  b: readonly CommentsLoadIssue[]
): boolean =>
  a.length === b.length &&
  a.every((item, idx) => item.code === b[idx].code && item.id === b[idx].id);

/**
 * Comments plugin storing threads in DocumentSession.records['comments']
 * and attaching Lane 2 DOM semantic attribute spans (`comment_<id>` -> `[data-comment-id]`).
 */
export const CommentsPlugin = definePlugin({
  afterPublish: (ctx) => {
    const editor = ctx.editor as Editor | undefined;
    const commit = ctx.commit as Commit | undefined;
    if (!editor || !commit) return;
    const rootEd = getRootEditor(editor);
    const session = getRawSession(rootEd);
    let st = SHARED_COMMENT_SESSION_STATES.get(session);
    if (!st) {
      rootEd.plugin({ key: 'comments' });
      st = SHARED_COMMENT_SESSION_STATES.get(session);
    }
    st?.onCommit?.(commit);
  },
  api: ({ editor, options, state }) => {
    const ed = editor;
    const rootEd = getRootEditor(ed);
    const resolvedOptions = options ?? {};
    let mutationSeq = 0;
    let messageSeq = 0;
    let pendingSeq = 0;

    const getSessionState = (): SessionCommentsState => {
      const session = getRawSession(rootEd);
      let st = SHARED_COMMENT_SESSION_STATES.get(session);
      if (!st) {
        st = {
          activeCommentIds: [],
          activeListeners: new Set(),
          anchorListeners: new Set(),
          anchorRedoStack: [],
          anchorUndoStack: [],
          attachmentListeners: new Set(),
          carriedCutThreadIds: new Set(),
          commitUnsub: null,
          deletedRecordIds: new Set(),
          echoedMutationIds: new Set(),
          lastHandledCommit: null,
          lastNotifiedSnapshot: null,
          lastSnapshot: null,
          loadIssues: [],
          localAnchors: new Map(),
          localThreads: new Map(),
          onCommit: null,
          pendingComment: null,
          pendingRangeState: null,
          seeded: false,
          snapshotListeners: new Set(),
          threadListeners: new Set(),
        };
        SHARED_COMMENT_SESSION_STATES.set(session, st);
      }
      return st;
    };

    const getElementIdForBlock = (
      nodes: readonly Descendant[],
      blockIdx: number
    ): string => {
      const node = nodes[blockIdx];
      return isElementNode(node) &&
        typeof node.id === 'string' &&
        node.id.length > 0
        ? node.id
        : `block.${blockIdx}`;
    };

    const notifyActive = () => {
      for (const l of [...getSessionState().activeListeners]) l();
    };
    const pruneActiveId = (threadId: string) => {
      const st = getSessionState();
      if (!st.activeCommentIds.includes(threadId)) return;
      st.activeCommentIds = Object.freeze(
        st.activeCommentIds.filter((id) => id !== threadId)
      );
      notifyActive();
    };
    const invalidRes = (reason: CommentInvalidReason) => ({
      ok: false as const,
      result: { reason, status: 'invalid' as const },
    });
    const staleRes = () => ({
      ok: false as const,
      result: { status: 'stale' as const },
    });

    const reanchorStoredAnchor = (anchor: CommentAnchor): CommentAnchor => {
      const rootNodes = getRootNodes(rootEd, anchor.root);
      const startIdx = findBlockIndexByElementId(
        rootNodes,
        anchor.start.elementId
      );
      const endIdx = findBlockIndexByElementId(rootNodes, anchor.end.elementId);
      const exact = anchor.quote?.exact ?? '';
      const collectText = (n: Descendant): string =>
        isTextNode(n)
          ? n.text
          : isElementNode(n)
            ? n.children.map(collectText).join('')
            : '';

      if (startIdx !== -1 && endIdx !== -1) {
        const canonicalStartId = getElementIdForBlock(rootNodes, startIdx);
        const canonicalEndId = getElementIdForBlock(rootNodes, endIdx);
        const canonicalize = (base: CommentAnchor): CommentAnchor =>
          canonicalStartId !== base.start.elementId ||
          canonicalEndId !== base.end.elementId
            ? {
                ...base,
                end: { ...base.end, elementId: canonicalEndId },
                start: { ...base.start, elementId: canonicalStartId },
              }
            : base;
        if (!exact) return canonicalize(anchor);
        if (startIdx === endIdx) {
          const text = collectText(rootNodes[startIdx]);
          if (text.slice(anchor.start.offset, anchor.end.offset) === exact) {
            return canonicalize(anchor);
          }
        } else {
          return canonicalize(anchor);
        }
      }

      if (!exact) return anchor;

      type Candidate = {
        readonly blockId: string;
        readonly endOffset: number;
        readonly prefix: string | undefined;
        readonly score: number;
        readonly startOffset: number;
        readonly suffix: string | undefined;
      };
      const candidates: Candidate[] = [];
      for (let i = 0; i < rootNodes.length; i += 1) {
        const node = rootNodes[i];
        if (!isElementNode(node)) continue;
        const blockId = getElementIdForBlock(rootNodes, i);
        const text = collectText(node);
        let from = 0;
        while (from <= text.length) {
          const idx = text.indexOf(exact, from);
          if (idx === -1) break;
          const endOff = idx + exact.length;
          const actualPrefix =
            idx > 0 ? text.slice(Math.max(0, idx - 32), idx) : undefined;
          const actualSuffix =
            endOff < text.length
              ? text.slice(endOff, Math.min(text.length, endOff + 32))
              : undefined;
          let score = 0;
          if (
            anchor.quote.prefix &&
            actualPrefix &&
            actualPrefix.endsWith(anchor.quote.prefix)
          ) {
            score += anchor.quote.prefix.length;
          }
          if (
            anchor.quote.suffix &&
            actualSuffix &&
            actualSuffix.startsWith(anchor.quote.suffix)
          ) {
            score += anchor.quote.suffix.length;
          }
          candidates.push({
            blockId,
            endOffset: endOff,
            prefix: actualPrefix,
            score,
            startOffset: idx,
            suffix: actualSuffix,
          });
          from = idx + 1;
        }
      }
      if (candidates.length === 0) return anchor;
      candidates.sort((a, b) => b.score - a.score);
      const best = candidates[0];
      return {
        ...anchor,
        end: { elementId: best.blockId, offset: best.endOffset },
        quote: {
          exact,
          ...(best.prefix !== undefined ? { prefix: best.prefix } : {}),
          ...(best.suffix !== undefined ? { suffix: best.suffix } : {}),
        },
        start: { elementId: best.blockId, offset: best.startOffset },
      };
    };

    // Seed initialComments into local session store without mutating DocumentValue.
    const initialComments =
      resolvedOptions.initialComments ??
      resolvedOptions.initialState?.initialComments ??
      null;
    if (initialComments !== null && initialComments !== undefined) {
      const initState = getSessionState();
      if (!initState.seeded) {
        initState.seeded = true;
        if (
          !isPlainRecord(initialComments) ||
          !Array.isArray(initialComments.threads) ||
          (initialComments.anchors !== undefined &&
            !isPlainRecord(initialComments.anchors))
        ) {
          throw new Error(
            'Saved comments need a threads array and an anchors record'
          );
        }
        const loadedThreadIds = new Set<string>();
        for (const row of initialComments.threads as readonly unknown[]) {
          const rawId = isPlainRecord(row) ? row.id : undefined;
          if (!isAdmissibleInitialThread(row)) {
            initState.loadIssues.push(
              Object.freeze({
                code: 'invalid-thread' as const,
                id:
                  typeof rawId === 'string' && rawId.length > 0 ? rawId : null,
              })
            );
            continue;
          }
          if (loadedThreadIds.has(row.id)) {
            initState.loadIssues.push(
              Object.freeze({ code: 'duplicate-thread' as const, id: row.id })
            );
            continue;
          }
          loadedThreadIds.add(row.id);
          initState.localThreads.set(row.id, row);
        }
        for (const [anchorId, rawAnchor] of Object.entries(
          initialComments.anchors ?? {}
        )) {
          if (!isSafeObjectKey(anchorId) || !isValidCommentAnchor(rawAnchor)) {
            initState.loadIssues.push(
              Object.freeze({
                code: 'invalid-anchor' as const,
                id: isSafeObjectKey(anchorId) ? anchorId : null,
              })
            );
            continue;
          }
          const thread = initState.localThreads.get(anchorId);
          if (thread && thread.target.type !== 'range') {
            initState.loadIssues.push(
              Object.freeze({ code: 'invalid-anchor' as const, id: anchorId })
            );
            continue;
          }
          initState.localAnchors.set(anchorId, reanchorStoredAnchor(rawAnchor));
        }
      }
    }

    const listThreads = (): CommentThread[] => {
      const st = getSessionState();
      const merged = new Map<string, CommentThread>();
      const col = rootEd.read.records().comments ?? {};
      for (const [id, raw] of Object.entries(col)) {
        if (
          isSafeObjectKey(id) &&
          !st.deletedRecordIds.has(id) &&
          isValidCommentThread(raw)
        ) {
          merged.set(id, raw);
        }
      }
      for (const [id, thread] of st.localThreads) {
        if (isValidCommentThread(thread)) merged.set(id, thread);
      }
      return Array.from(merged.values());
    };

    const computeSnapshot = (): CommentsSnapshot => {
      const st = getSessionState();
      const threads = listThreads();
      const threadIds = threads.map((t) => t.id);
      const threadIdSet = new Set(threadIds);
      const visibleThreadIds = threads
        .filter((t) => t.resolution === null && !t.resolved)
        .map((t) => t.id);
      const issues: CommentsLoadIssue[] = [...st.loadIssues];
      for (const anchorId of st.localAnchors.keys()) {
        if (!threadIdSet.has(anchorId)) {
          issues.push(
            Object.freeze({ code: 'orphan-anchor' as const, id: anchorId })
          );
        }
      }
      const prev = st.lastSnapshot;
      if (
        prev &&
        prev.pending === st.pendingComment &&
        sameStringList(prev.threadIds, threadIds) &&
        sameStringList(prev.visibleThreadIds, visibleThreadIds) &&
        sameIssuesList(prev.issues, issues)
      ) {
        return prev;
      }
      const nextSnapshot: CommentsSnapshot = Object.freeze({
        issues: Object.freeze(issues),
        pending: st.pendingComment,
        threadIds: Object.freeze(threadIds),
        visibleThreadIds: Object.freeze(visibleThreadIds),
      });
      st.lastSnapshot = nextSnapshot;
      return nextSnapshot;
    };

    type NotifyScope = Readonly<{
      anchors?: boolean;
      attachments?: boolean;
      snapshot?: boolean;
      threads?: boolean;
    }>;

    const notifyAll = (opts?: NotifyScope) => {
      const st = getSessionState();
      if (opts?.threads !== false) {
        for (const l of [...st.threadListeners]) l();
      }
      if (opts?.anchors !== false) {
        for (const l of [...st.anchorListeners]) l();
      }
      if (opts?.attachments !== false) {
        for (const l of [...st.attachmentListeners]) l();
      }
      if (opts?.snapshot !== false && st.snapshotListeners.size > 0) {
        const nextSnapshot = computeSnapshot();
        if (nextSnapshot !== st.lastNotifiedSnapshot) {
          st.lastNotifiedSnapshot = nextSnapshot;
          for (const l of [...st.snapshotListeners]) l();
        }
      }
    };

    const mapLocalAnchorsForCommit = (commit: Commit): boolean => {
      const st = getSessionState();
      if (st.localAnchors.size === 0 || commit.steps.length === 0) return false;

      const hasStructuralStep = commit.steps.some(
        (step) =>
          step.kind === 'splitNode' ||
          step.kind === 'joinNodes' ||
          step.kind === 'spliceChildren' ||
          step.kind === 'moveNode'
      );
      const spliceSteps = commit.steps.filter(
        (
          step
        ): step is Extract<Commit['steps'][number], { kind: 'spliceText' }> =>
          step.kind === 'spliceText'
      );
      if (!hasStructuralStep && spliceSteps.length === 0) return false;

      let anyChanged = false;
      const isHistoric =
        commit.tags.includes('historic') ||
        commit.meta.origin === 'history:undo' ||
        commit.meta.origin === 'history:redo';

      const getRootChildrenFromDoc = (
        doc: Commit['before'],
        root: string | undefined
      ): readonly Descendant[] => {
        if (!root) return doc.children;
        return doc.roots && Object.hasOwn(doc.roots, root)
          ? (doc.roots[root] ?? [])
          : [];
      };

      if (hasStructuralStep) {
        const cmpPts = (a: Point, b: Point): number => {
          const pc = pathCompare(a.path, b.path);
          return pc !== 0 ? pc : a.offset - b.offset;
        };

        for (const [id, anchor] of st.localAnchors) {
          const root = toDocRoot(anchor.root);
          const beforeNodes = getRootChildrenFromDoc(commit.before, root);
          const afterNodes = getRootChildrenFromDoc(commit.after, root);
          const startIdx = findBlockIndexByElementId(
            beforeNodes,
            anchor.start.elementId
          );
          const endIdx = findBlockIndexByElementId(
            beforeNodes,
            anchor.end.elementId
          );
          if (startIdx === -1 || endIdx === -1) {
            const reanchored = reanchorStoredAnchor(anchor);
            if (reanchored !== anchor) {
              st.localAnchors.set(id, reanchored);
              anyChanged = true;
            }
            continue;
          }
          let startPt: Point | null = resolvePointFromBlockOffset(
            beforeNodes[startIdx],
            startIdx,
            anchor.start.offset,
            root,
            anchor.start.offset < anchor.end.offset
          );
          let endPt: Point | null = resolvePointFromBlockOffset(
            beforeNodes[endIdx],
            endIdx,
            anchor.end.offset,
            root
          );
          if (!startPt || !endPt) continue;

          const wasCollapsed = cmpPts(startPt, endPt) === 0;
          let collapsedInCommit = false;
          let removedByDeletion = false;
          for (const step of commit.steps) {
            if (
              step.kind === 'setSelection' ||
              step.kind === 'setMeta' ||
              step.kind === 'recordOp' ||
              step.kind === 'setProps' ||
              step.kind === 'setLeafMarks'
            ) {
              continue;
            }
            if (
              startPt &&
              endPt &&
              step.kind === 'spliceText' &&
              step.root === root &&
              pathEquals(startPt.path, step.path) &&
              pathEquals(endPt.path, step.path)
            ) {
              const delLen = step.removed.length;
              const insLen = step.insert.length;
              let s: number = startPt.offset;
              let e: number = endPt.offset;
              if (wasCollapsed && s === e) {
                if (isHistoric && insLen > 0 && step.offset === s) {
                  const { exact } = anchor.quote;
                  if (exact && step.insert === exact) {
                    e = s + insLen;
                  } else if (exact) {
                    const matchIdx = step.insert.indexOf(exact);
                    if (matchIdx !== -1) {
                      s += matchIdx;
                      e = s + exact.length;
                    } else {
                      e = s + insLen;
                    }
                  } else {
                    e = s + insLen;
                  }
                } else {
                  if (delLen > 0) {
                    if (s > step.offset + delLen) s -= delLen;
                    else if (s > step.offset) s = step.offset;
                  }
                  if (insLen > 0 && step.offset <= s) {
                    s += insLen;
                  }
                  e = s;
                }
              } else {
                if (delLen > 0) {
                  if (step.offset <= s && step.offset + delLen >= e) {
                    s = step.offset;
                    e = step.offset;
                    collapsedInCommit = true;
                  } else {
                    if (s > step.offset + delLen) s -= delLen;
                    else if (s > step.offset) s = step.offset;
                    if (e > step.offset + delLen) e -= delLen;
                    else if (e > step.offset) e = step.offset;
                  }
                }
                if (insLen > 0) {
                  if (collapsedInCommit && step.offset === s) {
                    const { exact } = anchor.quote;
                    const matchIdx =
                      isHistoric && exact ? step.insert.indexOf(exact) : -1;
                    if (matchIdx !== -1) {
                      s += matchIdx;
                      e = s + exact.length;
                    } else {
                      e = s + insLen;
                    }
                    collapsedInCommit = false;
                  } else if (step.offset <= s) {
                    s += insLen;
                    e += insLen;
                  } else if (step.offset < e) {
                    e += insLen;
                  }
                }
              }
              startPt = {
                offset: s,
                path: startPt.path,
                ...(startPt.root ? { root: startPt.root } : {}),
              };
              endPt = {
                offset: e,
                path: endPt.path,
                ...(endPt.root ? { root: endPt.root } : {}),
              };
              continue;
            }
            const nextStart: Point | null =
              startPt === null
                ? null
                : step.kind === 'splitNode' &&
                    !wasCollapsed &&
                    step.root === root &&
                    pathEquals(startPt.path, step.path) &&
                    startPt.offset === step.position
                  ? {
                      offset: 0,
                      path: [
                        ...startPt.path.slice(0, -1),
                        (startPt.path.at(-1) ?? 0) + 1,
                      ],
                    }
                  : mapPoint(startPt, step, root, 1);
            const nextEnd: Point | null =
              endPt === null ? null : mapPoint(endPt, step, root, -1);

            if (nextStart && nextEnd) {
              const prevCollapsed = cmpPts(startPt, endPt) === 0;
              startPt = nextStart;
              endPt = nextEnd;
              if (cmpPts(startPt, endPt) > 0) {
                startPt = endPt;
              }
              if (!prevCollapsed && cmpPts(startPt, endPt) === 0) {
                collapsedInCommit = true;
              }
            } else if (
              !nextStart &&
              nextEnd &&
              step.kind === 'spliceChildren'
            ) {
              const parentPath = step.path;
              const fallbackIdx = Math.min(
                step.index,
                nextEnd.path[parentPath.length] ?? step.index
              );
              startPt = {
                offset: 0,
                path:
                  parentPath.length === 0
                    ? [fallbackIdx, 0]
                    : [...parentPath, fallbackIdx],
              };
              endPt = nextEnd;
              if (cmpPts(startPt, endPt) > 0) {
                startPt = endPt;
              }
              if (cmpPts(startPt, endPt) === 0) {
                collapsedInCommit = true;
              }
            } else if (
              nextStart &&
              !nextEnd &&
              step.kind === 'spliceChildren'
            ) {
              startPt = nextStart;
              endPt = nextStart;
              collapsedInCommit = true;
            } else {
              if (
                (!nextStart || !nextEnd) &&
                ((step.kind === 'spliceChildren' &&
                  step.removed.length > 0 &&
                  step.insert.length === 0) ||
                  (step.kind === 'spliceText' &&
                    step.removed.length > 0 &&
                    step.insert.length === 0) ||
                  step.kind === 'joinNodes')
              ) {
                removedByDeletion = true;
              }
              startPt = nextStart;
              endPt = nextEnd;
              break;
            }
          }

          if (!startPt || !endPt) {
            if (removedByDeletion && !isHistoric) {
              const startBlockIdx = afterNodes.findIndex(
                (_n, idx) =>
                  getElementIdForBlock(afterNodes, idx) ===
                  anchor.start.elementId
              );
              const fallbackIdx =
                startBlockIdx !== -1
                  ? startBlockIdx
                  : Math.min(startIdx, Math.max(0, afterNodes.length - 1));
              const fallbackBlock = afterNodes[fallbackIdx];
              const collapsedPos = {
                elementId: fallbackBlock
                  ? getElementIdForBlock(afterNodes, fallbackIdx)
                  : anchor.start.elementId,
                offset: fallbackBlock
                  ? Math.min(
                      anchor.start.offset,
                      getPlainText([fallbackBlock]).length
                    )
                  : 0,
              };
              st.localAnchors.set(id, {
                ...anchor,
                end: collapsedPos,
                start: collapsedPos,
              });
              anyChanged = true;
              continue;
            }
            const reanchored = reanchorStoredAnchor(anchor);
            if (reanchored !== anchor) {
              st.localAnchors.set(id, reanchored);
              anyChanged = true;
            }
            continue;
          }

          const nextStartBlockIdx = startPt.path[0] ?? 0;
          const nextEndBlockIdx = endPt.path[0] ?? 0;
          const nextStartBlock = afterNodes[nextStartBlockIdx];
          const nextEndBlock = afterNodes[nextEndBlockIdx];
          if (!nextStartBlock || !nextEndBlock) {
            const reanchored = reanchorStoredAnchor(anchor);
            if (reanchored !== anchor) {
              st.localAnchors.set(id, reanchored);
              anyChanged = true;
            }
            continue;
          }

          const nextStartId = getElementIdForBlock(
            afterNodes,
            nextStartBlockIdx
          );
          const nextEndId = getElementIdForBlock(afterNodes, nextEndBlockIdx);
          const nextStartOffset = getBlockOffsetForPoint(
            nextStartBlock,
            nextStartBlockIdx,
            startPt.path,
            startPt.offset
          );
          const nextEndOffset = getBlockOffsetForPoint(
            nextEndBlock,
            nextEndBlockIdx,
            endPt.path,
            endPt.offset
          );

          if (
            isHistoric &&
            wasCollapsed &&
            nextStartId === nextEndId &&
            nextStartOffset === nextEndOffset &&
            anchor.quote.exact
          ) {
            const reanchored = reanchorStoredAnchor(anchor);
            if (reanchored !== anchor) {
              st.localAnchors.set(id, reanchored);
              anyChanged = true;
              continue;
            }
          }

          if (
            nextStartId !== anchor.start.elementId ||
            nextEndId !== anchor.end.elementId ||
            nextStartOffset !== anchor.start.offset ||
            nextEndOffset !== anchor.end.offset
          ) {
            st.localAnchors.set(id, {
              ...anchor,
              end: { elementId: nextEndId, offset: nextEndOffset },
              start: { elementId: nextStartId, offset: nextStartOffset },
            });
            anyChanged = true;
          }
        }
        return anyChanged;
      }

      // Build per-root block splice sequences in block-relative offsets keyed by block index.
      type BlockSplice = {
        readonly delLen: number;
        readonly insert: string;
        readonly pos: number;
      };
      const splicesByKey = new Map<string, BlockSplice[]>();
      const leafLengthsByBlock = new Map<
        string,
        { readonly leaves: Array<{ path: Path; len: number }> }
      >();

      for (const step of spliceSteps) {
        const root = toDocRoot(step.root);
        const blockIdx = step.path[0];
        if (blockIdx === undefined) continue;
        const beforeNodes = getRootChildrenFromDoc(commit.before, root);
        const beforeBlock = beforeNodes[blockIdx];
        if (!beforeBlock) continue;
        const cacheKey = `${root ?? ''}::${blockIdx}`;
        let leafTracker = leafLengthsByBlock.get(cacheKey);
        if (!leafTracker) {
          leafTracker = {
            leaves: collectLeavesInBlock(beforeBlock, blockIdx).map((l) => ({
              len: l.node.text.length,
              path: l.path,
            })),
          };
          leafLengthsByBlock.set(cacheKey, leafTracker);
        }
        let prefixLen = 0;
        let matchedLeaf: { path: Path; len: number } | undefined;
        for (const leaf of leafTracker.leaves) {
          if (pathEquals(leaf.path, step.path)) {
            matchedLeaf = leaf;
            break;
          }
          prefixLen += leaf.len;
        }
        const pos = prefixLen + step.offset;
        const delLen = step.removed.length;
        const insLen = step.insert.length;
        if (matchedLeaf) {
          matchedLeaf.len = Math.max(0, matchedLeaf.len - delLen + insLen);
        }
        let list = splicesByKey.get(cacheKey);
        if (!list) {
          list = [];
          splicesByKey.set(cacheKey, list);
        }
        list.push({ delLen, insert: step.insert, pos });
      }

      if (splicesByKey.size === 0) return false;

      for (const [id, anchor] of st.localAnchors) {
        const root = toDocRoot(anchor.root);
        const beforeNodes = getRootChildrenFromDoc(commit.before, root);
        const afterNodes = getRootChildrenFromDoc(commit.after, root);
        const startIdx = findBlockIndexByElementId(
          beforeNodes,
          anchor.start.elementId
        );
        const endIdx = findBlockIndexByElementId(
          beforeNodes,
          anchor.end.elementId
        );
        if (startIdx === -1 || endIdx === -1) continue;
        const nextStartId = getElementIdForBlock(afterNodes, startIdx);
        const nextEndId = getElementIdForBlock(afterNodes, endIdx);

        if (startIdx !== endIdx) {
          const startSplices = splicesByKey.get(`${root ?? ''}::${startIdx}`);
          const endSplices = splicesByKey.get(`${root ?? ''}::${endIdx}`);
          let nextStartOff = anchor.start.offset;
          let nextEndOff = anchor.end.offset;
          if (startSplices) {
            for (const sp of startSplices) {
              if (sp.delLen > 0) {
                if (nextStartOff > sp.pos + sp.delLen) {
                  nextStartOff -= sp.delLen;
                } else if (nextStartOff > sp.pos) {
                  nextStartOff = sp.pos;
                }
              }
              if (sp.insert.length > 0 && sp.pos <= nextStartOff) {
                nextStartOff += sp.insert.length;
              }
            }
          }
          if (endSplices) {
            for (const sp of endSplices) {
              if (sp.delLen > 0) {
                if (nextEndOff > sp.pos + sp.delLen) {
                  nextEndOff -= sp.delLen;
                } else if (nextEndOff > sp.pos) {
                  nextEndOff = sp.pos;
                }
              }
              if (sp.insert.length > 0 && sp.pos < nextEndOff) {
                nextEndOff += sp.insert.length;
              }
            }
          }
          if (
            nextStartId !== anchor.start.elementId ||
            nextEndId !== anchor.end.elementId ||
            nextStartOff !== anchor.start.offset ||
            nextEndOff !== anchor.end.offset
          ) {
            st.localAnchors.set(id, {
              ...anchor,
              end: { elementId: nextEndId, offset: nextEndOff },
              start: { elementId: nextStartId, offset: nextStartOff },
            });
            anyChanged = true;
          }
          continue;
        }
        const splices = splicesByKey.get(`${root ?? ''}::${startIdx}`);
        if (!splices || splices.length === 0) continue;

        let s = anchor.start.offset;
        let e = anchor.end.offset;
        const wasCollapsed = s === e;
        let collapsedInCommit = false;

        for (const sp of splices) {
          const insLen = sp.insert.length;
          if (wasCollapsed && s === e) {
            if (isHistoric && insLen > 0 && sp.pos === s) {
              const { exact } = anchor.quote;
              if (exact && sp.insert === exact) {
                e = s + insLen;
                continue;
              }
              if (exact) {
                const matchIdx = sp.insert.indexOf(exact);
                if (matchIdx !== -1) {
                  s += matchIdx;
                  e = s + exact.length;
                  continue;
                }
              }
              e = s + insLen;
              continue;
            }
            if (sp.delLen > 0) {
              if (s > sp.pos + sp.delLen) s -= sp.delLen;
              else if (s > sp.pos) s = sp.pos;
            }
            if (insLen > 0 && sp.pos <= s) {
              s += insLen;
            }
            e = s;
            continue;
          }

          if (sp.delLen > 0) {
            if (sp.pos <= s && sp.pos + sp.delLen >= e) {
              s = sp.pos;
              e = sp.pos;
              collapsedInCommit = true;
            } else {
              if (s > sp.pos + sp.delLen) s -= sp.delLen;
              else if (s > sp.pos) s = sp.pos;
              if (e > sp.pos + sp.delLen) e -= sp.delLen;
              else if (e > sp.pos) e = sp.pos;
            }
          }
          if (insLen > 0) {
            if (collapsedInCommit && sp.pos === s) {
              const { exact } = anchor.quote;
              const matchIdx =
                isHistoric && exact ? sp.insert.indexOf(exact) : -1;
              if (matchIdx !== -1) {
                s += matchIdx;
                e = s + exact.length;
              } else {
                e = s + insLen;
              }
              collapsedInCommit = false;
            } else if (sp.pos <= s) {
              s += insLen;
              e += insLen;
            } else if (sp.pos < e) {
              e += insLen;
            }
          }
        }

        if (
          nextStartId !== anchor.start.elementId ||
          nextEndId !== anchor.end.elementId ||
          s !== anchor.start.offset ||
          e !== anchor.end.offset
        ) {
          st.localAnchors.set(id, {
            ...anchor,
            end: { elementId: nextEndId, offset: e },
            start: { elementId: nextStartId, offset: s },
          });
          anyChanged = true;
        }
      }
      return anyChanged;
    };

    const cloneAnchorMap = (
      source: ReadonlyMap<string, CommentAnchor>
    ): Map<string, CommentAnchor> => {
      const copy = new Map<string, CommentAnchor>();
      for (const [k, v] of source) copy.set(k, v);
      return copy;
    };

    const isAnchorCollapsed = (anchor: CommentAnchor): boolean =>
      anchor.start.elementId === anchor.end.elementId &&
      anchor.start.offset === anchor.end.offset;

    const extractInsertedSpanInBlock = (
      beforeText: string,
      afterText: string
    ): { readonly inserted: string; readonly startOffset: number } | null => {
      if (afterText.length <= beforeText.length && afterText === beforeText) {
        return null;
      }
      let pre = 0;
      const minLen = Math.min(beforeText.length, afterText.length);
      while (
        pre < minLen &&
        beforeText.charCodeAt(pre) === afterText.charCodeAt(pre)
      ) {
        pre += 1;
      }
      let suf = 0;
      while (
        suf < beforeText.length - pre &&
        suf < afterText.length - pre &&
        beforeText.charCodeAt(beforeText.length - 1 - suf) ===
          afterText.charCodeAt(afterText.length - 1 - suf)
      ) {
        suf += 1;
      }
      const inserted = afterText.slice(pre, afterText.length - suf);
      if (inserted.length === 0) return null;
      return { inserted, startOffset: pre };
    };

    const tryCarryCollapsedComments = (
      commit: Commit,
      st: SessionCommentsState,
      collapsedInThisCommit: ReadonlySet<string>
    ): boolean => {
      if (st.carriedCutThreadIds.size === 0) return false;
      const origin = commit.meta.origin ?? '';
      const isPasteOrDrop =
        origin === 'clipboard:paste' ||
        origin.includes('paste') ||
        origin.includes('drop') ||
        origin.includes('drag') ||
        commit.tags.includes('paste') ||
        commit.tags.includes('drop') ||
        collapsedInThisCommit.size > 0;
      if (!isPasteOrDrop) return false;

      const getRootNodesFromDoc = (
        doc: Commit['before'],
        root: string | undefined
      ): readonly Descendant[] => {
        if (!root) return doc.children;
        return doc.roots && Object.hasOwn(doc.roots, root)
          ? (doc.roots[root] ?? [])
          : [];
      };

      let anyCarried = false;
      for (const id of [...st.carriedCutThreadIds]) {
        const anchor = st.localAnchors.get(id);
        if (!anchor || !isAnchorCollapsed(anchor)) {
          st.carriedCutThreadIds.delete(id);
          continue;
        }
        const { exact } = anchor.quote;
        if (!exact) {
          st.carriedCutThreadIds.delete(id);
          continue;
        }
        const docRoot = toDocRoot(anchor.root);
        const beforeNodes = getRootNodesFromDoc(commit.before, docRoot);
        const afterNodes = getRootNodesFromDoc(commit.after, docRoot);

        // Map before blocks by elementId for accurate diffing even if blocks shifted.
        const beforeTextById = new Map<string, string>();
        for (let i = 0; i < beforeNodes.length; i += 1) {
          beforeTextById.set(
            getElementIdForBlock(beforeNodes, i),
            getPlainText([beforeNodes[i]])
          );
        }

        for (let b = 0; b < afterNodes.length; b += 1) {
          const afterBlock = afterNodes[b];
          const afterId = getElementIdForBlock(afterNodes, b);
          const afterText = getPlainText([afterBlock]);
          const beforeText = beforeTextById.get(afterId) ?? '';
          const diff = extractInsertedSpanInBlock(beforeText, afterText);
          if (!diff) continue;
          const relIdx = diff.inserted.indexOf(exact);
          if (relIdx === -1) continue;
          const nextStart = diff.startOffset + relIdx;
          const nextEnd = nextStart + exact.length;
          st.localAnchors.set(id, {
            ...anchor,
            end: { elementId: afterId, offset: nextEnd },
            start: { elementId: afterId, offset: nextStart },
          });
          st.carriedCutThreadIds.delete(id);
          anyCarried = true;
          break;
        }
      }
      return anyCarried;
    };

    const handleCommit = (commit: Commit): void => {
      const st = getSessionState();
      if (
        st.lastHandledCommit === commit ||
        (st.lastHandledCommit !== null &&
          !commit.sessionSwapped &&
          st.lastHandledCommit.before === commit.before &&
          st.lastHandledCommit.after === commit.after &&
          st.lastHandledCommit.steps === commit.steps)
      ) {
        return;
      }
      st.lastHandledCommit = commit;
      if (commit.sessionSwapped) {
        st.lastNotifiedSnapshot = null;
        st.anchorUndoStack.length = 0;
        st.anchorRedoStack.length = 0;
        st.carriedCutThreadIds.clear();
        notifyActive();
        notifyAll();
        return;
      }
      if (!commit.docChanged) return;
      const origin = commit.meta.origin ?? '';
      if (origin.startsWith('comments:api:')) return;

      if (origin === 'history:undo') {
        const entry = st.anchorUndoStack.pop();
        if (entry) {
          st.localAnchors.clear();
          for (const [k, v] of entry.before) st.localAnchors.set(k, v);
          st.anchorRedoStack.push(entry);
          notifyAll();
          return;
        }
      }
      if (origin === 'history:redo') {
        const entry = st.anchorRedoStack.pop();
        if (entry) {
          st.localAnchors.clear();
          for (const [k, v] of entry.after) st.localAnchors.set(k, v);
          st.anchorUndoStack.push(entry);
          notifyAll();
          return;
        }
      }

      const beforeAnchors = cloneAnchorMap(st.localAnchors);
      const localAnchorsMapped = mapLocalAnchorsForCommit(commit);

      const collapsedInThisCommit = new Set<string>();
      for (const [id, afterAnchor] of st.localAnchors) {
        const beforeAnchor = beforeAnchors.get(id);
        if (
          beforeAnchor &&
          !isAnchorCollapsed(beforeAnchor) &&
          isAnchorCollapsed(afterAnchor) &&
          afterAnchor.quote.exact.length > 0
        ) {
          collapsedInThisCommit.add(id);
          st.carriedCutThreadIds.add(id);
        }
      }

      const localAnchorsCarried = tryCarryCollapsedComments(
        commit,
        st,
        collapsedInThisCommit
      );

      const isHistoric =
        commit.tags.includes('historic') ||
        origin === 'history:undo' ||
        origin === 'history:redo';
      if (!isHistoric && commit.meta.save !== false) {
        const afterAnchors = cloneAnchorMap(st.localAnchors);
        const historyPort = rootEd.getPort(HistoryReplayPort);
        const undos = historyPort?.getSnapshot?.()?.undos;
        const historyDepth = undos?.length;
        const firstUndoTs = undos?.[0]?.timestamp;
        const lastUndoId = undos?.at(-1)?.id;
        const top = st.anchorUndoStack.at(-1);
        if (historyDepth === 0) {
          // History did not record an entry for this commit.
        } else if (
          historyDepth !== undefined &&
          top &&
          top.historyDepth === historyDepth &&
          ((lastUndoId !== undefined && top.lastUndoId === lastUndoId) ||
            historyDepth === 1 ||
            top.firstUndoTs === firstUndoTs)
        ) {
          top.after = afterAnchors;
        } else {
          st.anchorUndoStack.push({
            after: afterAnchors,
            before: beforeAnchors,
            ...(firstUndoTs !== undefined ? { firstUndoTs } : {}),
            ...(historyDepth !== undefined ? { historyDepth } : {}),
            ...(lastUndoId !== undefined ? { lastUndoId } : {}),
          });
          if (st.anchorUndoStack.length > 200) {
            st.anchorUndoStack.shift();
          }
        }
        st.anchorRedoStack.length = 0;
      }

      const commentRecordsChanged = commit.steps.some(
        (step) => step.kind === 'recordOp' && step.collection === 'comments'
      );
      const anchorRecordsChanged = commit.steps.some(
        (step) =>
          step.kind === 'recordOp' && step.collection === 'commentAnchors'
      );
      const structuralOrMarkChange = commit.changed.hasAny(
        'structure',
        'properties',
        'replace',
        'marks'
      );
      let spliceTouchedCommentLeaf = false;
      if (
        !localAnchorsMapped &&
        !localAnchorsCarried &&
        !structuralOrMarkChange &&
        !commentRecordsChanged &&
        !anchorRecordsChanged
      ) {
        const readLeafFromDoc = (
          doc: Commit['before'],
          path: Path,
          root: string | undefined
        ): Descendant | null => {
          const docRoot = toDocRoot(root);
          const rootChildren = !docRoot
            ? doc.children
            : doc.roots && Object.hasOwn(doc.roots, docRoot)
              ? (doc.roots[docRoot] ?? [])
              : [];
          let cur: Descendant | undefined = rootChildren[path[0] ?? -1];
          for (let i = 1; i < path.length; i += 1) {
            if (!cur || !isElementNode(cur)) return null;
            cur = cur.children[path[i]];
          }
          return cur ?? null;
        };
        const hasCommentMark = (leaf: Descendant | null): boolean => {
          if (!leaf || !isTextNode(leaf)) return false;
          if (leaf.comment) return true;
          for (const key of Object.keys(leaf)) {
            if (key.startsWith('comment_') && leaf[key]) return true;
          }
          return false;
        };
        for (const step of commit.steps) {
          if (step.kind !== 'spliceText') continue;
          if (
            hasCommentMark(
              readLeafFromDoc(commit.before, step.path, step.root)
            ) ||
            hasCommentMark(readLeafFromDoc(commit.after, step.path, step.root))
          ) {
            spliceTouchedCommentLeaf = true;
            break;
          }
        }
      }
      const threadsChanged = commentRecordsChanged;
      const anchorsChanged =
        anchorRecordsChanged || localAnchorsMapped || localAnchorsCarried;
      const attachmentsChanged =
        threadsChanged ||
        anchorsChanged ||
        structuralOrMarkChange ||
        spliceTouchedCommentLeaf;
      notifyAll({
        anchors: anchorsChanged,
        attachments: attachmentsChanged,
        snapshot:
          threadsChanged ||
          anchorsChanged ||
          attachmentsChanged ||
          st.pendingComment !== null,
        threads: threadsChanged,
      });
    };

    const initSessionState = getSessionState();
    if (!initSessionState.onCommit || ed === rootEd) {
      initSessionState.onCommit = handleCommit;
    }

    // Bridge external commits (e.g., session swaps, commands.addComment/removeComment/sync) on the root editor.
    const ensureCommitBridge = () => {
      const st = getSessionState();
      if (!st.onCommit || ed === rootEd) {
        st.onCommit = handleCommit;
      }
      if (st.commitUnsub) return;
      const boundSession = getRawSession(rootEd);
      st.commitUnsub = rootEd.subscribeCommit((commit) => {
        if (commit.sessionSwapped) {
          (st.onCommit ?? handleCommit)(commit);
          return;
        }
        if (getRawSession(rootEd) !== boundSession) return;
        (st.onCommit ?? handleCommit)(commit);
      });
    };
    if (
      getSessionState().localAnchors.size > 0 ||
      getSessionState().localThreads.size > 0
    ) {
      ensureCommitBridge();
    }
    const makeSubscribe =
      (pick: (st: SessionCommentsState) => Set<() => void>) =>
      (listener: () => void): (() => void) => {
        const st = getSessionState();
        const set = pick(st);
        set.add(listener);
        ensureCommitBridge();
        return () => {
          set.delete(listener);
          if (
            st.commitUnsub &&
            st.localAnchors.size === 0 &&
            st.activeListeners.size === 0 &&
            st.threadListeners.size === 0 &&
            st.anchorListeners.size === 0 &&
            st.attachmentListeners.size === 0 &&
            st.snapshotListeners.size === 0
          ) {
            st.commitUnsub();
            st.commitUnsub = null;
          }
        };
      };

    const subscribeSnapshotBase = makeSubscribe((st) => st.snapshotListeners);

    const getExternalMutator = (): ExternalCommentMutator | undefined => {
      const fn =
        resolvedOptions.mutate ??
        resolvedOptions.onMutate ??
        resolvedOptions.initialState?.mutate;
      return typeof fn === 'function' ? fn : undefined;
    };

    const resolveHistoryMode = (
      override?: CommentHistoryMode
    ): CommentHistoryMode | undefined => {
      if (override !== undefined) return override;
      const storedState =
        state && typeof state.get === 'function'
          ? (state.get() as { readonly history?: unknown } | undefined)
          : undefined;
      if (
        storedState?.history === 'record' ||
        storedState?.history === 'skip'
      ) {
        return storedState.history;
      }
      return resolvedOptions.history ?? resolvedOptions.initialState?.history;
    };

    const allocateMessageId = (
      threadId: string,
      messages: readonly CommentMessage[]
    ): string => {
      const prefix = `${threadId}-msg-`;
      let maxNum = 0;
      for (const m of messages) {
        if (m.id.startsWith(prefix)) {
          const suffix = Number(m.id.slice(prefix.length));
          if (Number.isSafeInteger(suffix) && suffix > maxNum) {
            maxNum = suffix;
          }
        }
      }
      messageSeq = Math.max(messageSeq + 1, maxNum + 1);
      return `${prefix}${messageSeq}`;
    };

    const runExternalDecision = async (
      request: CommentMutationRequest
    ): Promise<
      | {
          readonly hasExplicitThread: boolean;
          readonly ok: true;
          readonly thread: CommentThread | null;
          readonly version?: number;
        }
      | { readonly ok: false; readonly result: CommentMutationResult<never> }
    > => {
      const fail = (result: CommentMutationResult<never>) => ({
        ok: false as const,
        result,
      });
      const { signal } = request;
      if (signal?.aborted) return fail({ status: 'aborted' });
      const mutator = getExternalMutator();
      if (!mutator) {
        return {
          hasExplicitThread: false,
          ok: true,
          thread: request.proposed,
        };
      }
      let decision: ExternalCommentMutateDecision;
      let onAbort: (() => void) | undefined;
      try {
        const callPromise = Promise.resolve(mutator(request));
        if (signal) {
          callPromise.catch(() => {});
          if (signal.aborted) return fail({ status: 'aborted' });
          const abortPromise = new Promise<'__aborted__'>((resolve) => {
            onAbort = () => resolve('__aborted__');
            signal.addEventListener('abort', onAbort, { once: true });
          });
          const raced = await Promise.race([callPromise, abortPromise]);
          if (raced === '__aborted__' || signal.aborted) {
            return fail({ status: 'aborted' });
          }
          decision = raced;
        } else {
          decision = await callPromise;
        }
      } catch (error) {
        if (signal?.aborted) return fail({ status: 'aborted' });
        throw error;
      } finally {
        if (signal && onAbort) signal.removeEventListener('abort', onAbort);
      }
      if (signal?.aborted) return fail({ status: 'aborted' });
      if (decision === false || decision === null) {
        return fail({ status: 'rejected' });
      }
      if (decision && typeof decision === 'object') {
        const rec = decision as Record<string, unknown>;
        if (rec.status === 'aborted' || rec.status === 'stale') {
          return fail({ status: rec.status });
        }
        if (
          rec.status === 'reject' ||
          rec.status === 'rejected' ||
          rec.ok === false
        ) {
          const code =
            typeof rec.code === 'string'
              ? rec.code
              : typeof rec.reason === 'string'
                ? rec.reason
                : undefined;
          return fail({ ...(code ? { code } : {}), status: 'rejected' });
        }
        if (rec.status === 'commit') {
          const hasExplicitThread = 'thread' in rec;
          return {
            hasExplicitThread,
            ok: true,
            thread: hasExplicitThread
              ? (rec.thread as CommentThread | null)
              : request.proposed,
            version: typeof rec.version === 'number' ? rec.version : undefined,
          };
        }
      }
      return {
        hasExplicitThread: false,
        ok: true,
        thread: request.proposed,
      };
    };

    const isCrdtStorage = (): boolean =>
      (resolvedOptions.storage ?? resolvedOptions.initialState?.storage) ===
      'crdt';

    const getStoredThread = (id: string): CommentThread | undefined => {
      if (!id || !isSafeObjectKey(id)) return undefined;
      const st = getSessionState();
      if (st.deletedRecordIds.has(id)) return undefined;
      const local = st.localThreads.get(id);
      if (local) return isValidCommentThread(local) ? local : undefined;
      const rec = rootEd.read.record('comments', id);
      return isValidCommentThread(rec) ? rec : undefined;
    };

    const readAnchorsRecord = (): CommentAnchors => {
      const storedAnchors = (rootEd.read.records().commentAnchors ??
        {}) as Record<string, CommentAnchor>;
      const sessionAnchors = getSessionState().localAnchors;
      const out: Record<string, CommentAnchor> = Object.create(null) as Record<
        string,
        CommentAnchor
      >;
      for (const thread of listThreads()) {
        if (!isSafeObjectKey(thread.id)) continue;
        const anchor =
          sessionAnchors.get(thread.id) ??
          (Object.hasOwn(storedAnchors, thread.id)
            ? storedAnchors[thread.id]
            : undefined);
        if (anchor) {
          out[thread.id] = anchor;
        }
      }
      for (const [anchorId, anchor] of sessionAnchors) {
        if (isSafeObjectKey(anchorId) && !Object.hasOwn(out, anchorId)) {
          out[anchorId] = anchor;
        }
      }
      return out;
    };

    const extractLeafCommentIds = (leaf: Descendant | null): string[] => {
      if (!leaf || !isTextNode(leaf) || leaf.text.length === 0) return [];
      const ids: string[] = [];
      for (const k of Object.keys(leaf)) {
        if (k.startsWith('comment_') && leaf[k]) {
          ids.push(k.slice('comment_'.length));
        }
      }
      return ids;
    };

    const addLeafIds = (leaf: Descendant | null, target: Set<string>) => {
      for (const id of extractLeafCommentIds(leaf)) target.add(id);
    };
    const makeAttached = (
      elementId: string | null,
      quote: string,
      range: Range
    ): CommentAttachment => ({
      elementId,
      quote,
      range,
      status: 'attached',
      type: 'range',
    });

    const withDecisionVersion = (
      thread: CommentThread,
      version: number | undefined
    ): CommentThread =>
      version !== undefined ? { ...thread, version } : thread;
    const nextMutationId = (): string => {
      mutationSeq += 1;
      return `cmut-${Date.now()}-${mutationSeq}`;
    };

    let registeredHistoryPort: HistoryPortWithEffects | null = null;
    let disposeCreationHistory: (() => void) | null = null;
    let disposeResolutionHistory: (() => void) | null = null;

    const mapDecisionFailureToReplayOutcome = (
      result: CommentMutationResult<never>
    ): { readonly reason: string; readonly status: 'blocked' | 'skipped' } => {
      if (result.status === 'rejected') {
        const { code } = result;
        return {
          reason: code ? `comments-${code}` : 'comments-rejected',
          status: 'blocked',
        };
      }
      return {
        reason: `comments-${result.status}`,
        status: 'blocked',
      };
    };

    const replayCreationHistory = async (
      transition: CommentCreationHistoryValue,
      ctx?: { readonly direction: 'redo' | 'undo'; readonly editor: Editor }
    ): Promise<
      | { readonly reason: string; readonly status: 'blocked' | 'skipped' }
      | {
          readonly status: 'applied';
          readonly value: CommentCreationHistoryValue;
        }
    > => {
      const replayEd = ctx?.editor ?? rootEd;
      const current = getStoredThread(transition.threadId) ?? null;
      const isRemoving = transition.value === null;
      if (isRemoving) {
        if (!current || current.messages.length !== 1) {
          return { reason: 'comments-thread-changed', status: 'skipped' };
        }
      } else if (current !== null) {
        return { reason: 'comments-thread-changed', status: 'skipped' };
      }

      const currentAnchor = isRemoving
        ? (readAnchorsRecord()[transition.threadId] ?? transition.anchor)
        : (transition.anchor ?? readAnchorsRecord()[transition.threadId]);
      if (isEditorReadOnlyOrRootLocked(replayEd, currentAnchor?.root)) {
        return { reason: 'read-only', status: 'blocked' };
      }

      const decision = await runExternalDecision({
        actorId: replayEd.userId || rootEd.userId || 'local',
        ...(!isRemoving && currentAnchor ? { anchor: currentAnchor } : {}),
        mutationId: nextMutationId(),
        operation: isRemoving ? 'removeThread' : 'createThread',
        previous: current,
        proposed: transition.value,
      });
      if (!decision.ok) {
        return mapDecisionFailureToReplayOutcome(decision.result);
      }

      const chosen = decision.hasExplicitThread
        ? decision.thread
        : (decision.thread ?? transition.value);
      const nextThread = chosen
        ? withDecisionVersion(chosen, decision.version)
        : null;

      const sessionState = getSessionState();
      if (!nextThread) {
        sessionState.localThreads.delete(transition.threadId);
        sessionState.localAnchors.delete(transition.threadId);
        sessionState.deletedRecordIds.add(transition.threadId);
        pruneActiveId(transition.threadId);
      } else {
        sessionState.deletedRecordIds.delete(transition.threadId);
        sessionState.localThreads.set(transition.threadId, nextThread);
        if (currentAnchor) {
          sessionState.localAnchors.set(transition.threadId, currentAnchor);
          ensureCommitBridge();
        }
      }
      notifyAll();
      return {
        status: 'applied',
        value: {
          ...(currentAnchor ? { anchor: currentAnchor } : {}),
          previous: current,
          threadId: transition.threadId,
          value: nextThread,
        },
      };
    };

    const replayResolutionHistory = async (
      transition: CommentResolutionHistoryValue,
      ctx?: { readonly direction: 'redo' | 'undo'; readonly editor: Editor }
    ): Promise<
      | { readonly reason: string; readonly status: 'blocked' | 'skipped' }
      | {
          readonly status: 'applied';
          readonly value: CommentResolutionHistoryValue;
        }
    > => {
      const replayEd = ctx?.editor ?? rootEd;
      const current = getStoredThread(transition.threadId) ?? null;
      if (!current || !sameValue(current.resolution, transition.previous)) {
        return { reason: 'comments-resolution-changed', status: 'skipped' };
      }
      const anchor = readAnchorsRecord()[transition.threadId];
      if (isEditorReadOnlyOrRootLocked(replayEd, anchor?.root)) {
        return { reason: 'read-only', status: 'blocked' };
      }
      const proposed: CommentThread = {
        ...current,
        resolution: transition.value,
        resolved: transition.value !== null,
      };
      const decision = await runExternalDecision({
        actorId: replayEd.userId || rootEd.userId || 'local',
        mutationId: nextMutationId(),
        operation: transition.value ? 'resolve' : 'reopen',
        previous: current,
        proposed,
      });
      if (!decision.ok) {
        return mapDecisionFailureToReplayOutcome(decision.result);
      }
      const latest = getStoredThread(transition.threadId);
      if (!latest || !sameValue(latest.resolution, transition.previous)) {
        return { reason: 'comments-resolution-changed', status: 'skipped' };
      }
      const nextResolution = decision.thread
        ? decision.thread.resolution
        : transition.value;
      const nextThread = withDecisionVersion(
        {
          ...latest,
          resolution: nextResolution,
          resolved: nextResolution !== null,
        },
        decision.version
      );
      const sessionState = getSessionState();
      sessionState.deletedRecordIds.delete(transition.threadId);
      sessionState.localThreads.set(transition.threadId, nextThread);
      if (nextThread.resolution !== null || nextThread.resolved) {
        pruneActiveId(transition.threadId);
      }
      notifyAll();
      return {
        status: 'applied',
        value: {
          previous: current.resolution,
          threadId: transition.threadId,
          value: nextThread.resolution,
        },
      };
    };

    const getHistoryPort = (): HistoryPortWithEffects | null => {
      const port: HistoryPortWithEffects | undefined =
        rootEd.getPort(HistoryReplayPort);
      if (
        !port ||
        typeof port.register !== 'function' ||
        typeof port.record !== 'function'
      ) {
        return null;
      }
      return port;
    };

    const ensureHistoryRegistered = (): HistoryPortWithEffects | null => {
      const port = getHistoryPort();
      if (!port) {
        disposeCreationHistory?.();
        disposeCreationHistory = null;
        disposeResolutionHistory?.();
        disposeResolutionHistory = null;
        registeredHistoryPort = null;
        return null;
      }
      if (registeredHistoryPort === port) return port;
      disposeCreationHistory?.();
      disposeResolutionHistory?.();
      disposeCreationHistory =
        port.register?.(COMMENT_CREATION_HISTORY_EFFECT, {
          replay: replayCreationHistory,
        }) ?? null;
      disposeResolutionHistory =
        port.register?.(COMMENT_RESOLUTION_HISTORY_EFFECT, {
          replay: replayResolutionHistory,
        }) ?? null;
      registeredHistoryPort = port;
      return port;
    };

    const recordCommentHistory = (effect: unknown, value: unknown): void => {
      const port = ensureHistoryRegistered();
      port?.record?.(effect, value);
    };
    ensureHistoryRegistered();

    const runThreadMutation = async <T>(cfg: {
      readonly buildProposed: (existing: CommentThread | undefined) =>
        | { readonly ok: false; readonly result: CommentMutationResult<T> }
        | {
            readonly ok: true;
            readonly previous: CommentThread | null;
            readonly proposed: CommentThread | null;
            readonly value: T;
          };
      readonly mergeLatest?: (
        latest: CommentThread | undefined,
        decided: CommentThread | null,
        version: number | undefined,
        hasExplicitThread: boolean
      ) =>
        | { readonly ok: false; readonly result: CommentMutationResult<T> }
        | { readonly ok: true; readonly next: CommentThread | null };
      readonly notify?: NotifyScope;
      readonly operation: Exclude<CommentOperation, 'createThread'>;
      readonly opts?: CommentMutationOptions;
      readonly origin: string;
      readonly threadId: string;
    }): Promise<CommentMutationResult<T>> => {
      if (cfg.opts?.signal?.aborted) return { status: 'aborted' };
      if (!cfg.threadId || !isSafeObjectKey(cfg.threadId)) {
        return { reason: 'invalid-id', status: 'invalid' };
      }
      const startSession = getRawSession(rootEd);
      const initialAnchor = readAnchorsRecord()[cfg.threadId];
      if (isEditorReadOnlyOrRootLocked(ed, initialAnchor?.root)) {
        return { status: 'rejected' };
      }
      const existing = getStoredThread(cfg.threadId);
      const built = cfg.buildProposed(existing);
      if (!built.ok) return built.result;

      const decision = await runExternalDecision({
        actorId: ed.userId || 'local',
        mutationId: nextMutationId(),
        operation: cfg.operation,
        previous: built.previous,
        proposed: built.proposed,
        ...(cfg.opts?.signal ? { signal: cfg.opts.signal } : {}),
      });
      if (!decision.ok) return decision.result;
      if (cfg.opts?.signal?.aborted) return { status: 'aborted' };
      if (getRawSession(rootEd) !== startSession) return { status: 'stale' };

      const anchor = readAnchorsRecord()[cfg.threadId];
      if (isEditorReadOnlyOrRootLocked(ed, anchor?.root)) {
        return { status: 'rejected' };
      }

      const latest = getStoredThread(cfg.threadId);
      let nextThread: CommentThread | null;
      if (
        decision.hasExplicitThread &&
        decision.thread === null &&
        built.proposed !== null
      ) {
        nextThread = null;
      } else if (cfg.mergeLatest) {
        const merged = cfg.mergeLatest(
          latest,
          decision.thread,
          decision.version,
          decision.hasExplicitThread
        );
        if (!merged.ok) return merged.result;
        nextThread = merged.next;
      } else {
        const chosen = decision.hasExplicitThread
          ? decision.thread
          : (decision.thread ?? built.proposed);
        nextThread = chosen
          ? withDecisionVersion(chosen, decision.version)
          : null;
      }

      const sessionState = getSessionState();
      const hasDocRecord =
        ed.read.record('comments', cfg.threadId) !== undefined;
      const historyMode = resolveHistoryMode(cfg.opts?.history);
      if (isCrdtStorage() || hasDocRecord) {
        const committed = ed.tx(
          (tx) => {
            if (!nextThread) {
              clearCommentMarksForThread(tx, ed, cfg.threadId, anchor?.root);
              tx.deleteRecord('comments', cfg.threadId);
              tx.deleteRecord('commentAnchors', cfg.threadId);
            } else {
              tx.setRecord('comments', cfg.threadId, nextThread);
            }
          },
          {
            merge: false,
            origin: cfg.origin,
            ...(historyMode === 'skip' ? { save: false } : {}),
          }
        );
        if (!committed) return { status: 'rejected' };
      }
      if (isCrdtStorage()) {
        sessionState.localThreads.delete(cfg.threadId);
        sessionState.localAnchors.delete(cfg.threadId);
        sessionState.deletedRecordIds.delete(cfg.threadId);
        if (
          !nextThread ||
          nextThread.resolution !== null ||
          nextThread.resolved
        ) {
          pruneActiveId(cfg.threadId);
        }
      } else if (!nextThread) {
        sessionState.localThreads.delete(cfg.threadId);
        sessionState.localAnchors.delete(cfg.threadId);
        sessionState.deletedRecordIds.add(cfg.threadId);
        pruneActiveId(cfg.threadId);
      } else {
        sessionState.deletedRecordIds.delete(cfg.threadId);
        sessionState.localThreads.set(cfg.threadId, nextThread);
        if (nextThread.resolution !== null || nextThread.resolved) {
          pruneActiveId(cfg.threadId);
        }
        if (
          !hasDocRecord &&
          (cfg.operation === 'resolve' || cfg.operation === 'reopen') &&
          historyMode === 'record'
        ) {
          recordCommentHistory(COMMENT_RESOLUTION_HISTORY_EFFECT, {
            previous: built.previous?.resolution ?? null,
            threadId: cfg.threadId,
            value: nextThread.resolution,
          } satisfies CommentResolutionHistoryValue);
        }
      }
      notifyAll(nextThread ? cfg.notify : undefined);
      return { status: 'applied', value: built.value };
    };

    const createThreadImpl = async (
      input: CreateCommentThreadInput,
      submittedPendingId: string | null = null
    ): Promise<CommentMutationResult<string>> => {
      const inv = (
        reason: CommentInvalidReason
      ): CommentMutationResult<string> => ({ reason, status: 'invalid' });
      if (input.signal?.aborted) return { status: 'aborted' };
      const startSession = getRawSession(rootEd);
      const sessionState = getSessionState();
      mutationSeq += 1;
      const id = input.id ?? `comment-${Date.now()}-${mutationSeq}`;
      if (!id || !isSafeObjectKey(id)) return inv('invalid-id');
      if (getStoredThread(id)) return inv('duplicate-id');

      const targetRoot =
        input.target.type === 'element'
          ? input.target.root
          : input.target.type === 'range'
            ? (SelectionApi.root(input.target.range) ??
              SelectionApi.root(sessionState.pendingRangeState) ??
              SelectionApi.root(ed.read.selection()))
            : undefined;
      if (isEditorReadOnlyOrRootLocked(ed, targetRoot)) {
        return { status: 'rejected' };
      }

      const author = ed.userId || 'local';
      const now = new Date().toISOString();
      const bodyValue = normalizeCommentBody(input.body);
      let targetRange: Range | null = null;
      let anchor: CommentAnchor | undefined;
      const target: CommentTarget =
        input.target.type === 'change' ? input.target : { type: 'range' };

      if (input.target.type === 'range') {
        const rawSel = ed.read.selection();
        targetRange =
          input.target.range ??
          sessionState.pendingRangeState ??
          (RangeApi.isRange(rawSel) ? rawSel : null);
        if (!targetRange) return inv('anchor-unavailable');
        const encoded = encodeCommentAnchor(ed, targetRange);
        if (!encoded) return inv('invalid-range');
        anchor = encoded;
      } else if (input.target.type === 'element') {
        const { occurrence, quote, root } = input.target;
        if (
          occurrence !== undefined &&
          (typeof occurrence !== 'number' ||
            !Number.isInteger(occurrence) ||
            occurrence < 1)
        ) {
          return inv('invalid-occurrence');
        }
        const docRoot = toDocRoot(root);
        const rootNodes = getRootNodes(ed, docRoot);
        const blockIdx = findBlockIndexByElementId(rootNodes, input.target.id);
        if (blockIdx === -1) return inv('element-not-found');
        const block = rootNodes[blockIdx];
        if (typeof quote === 'string' && quote) {
          if (occurrence === undefined) {
            const second = findQuoteRangeInBlock(
              block,
              blockIdx,
              quote,
              2,
              docRoot
            );
            if (second) return inv('ambiguous-quote');
          }
          targetRange = findQuoteRangeInBlock(
            block,
            blockIdx,
            quote,
            occurrence ?? 1,
            docRoot
          );
          if (!targetRange) return inv('quote-not-found');
        } else {
          const firstLeafPath = findFirstLeafPathInBlock(block, [blockIdx]);
          if (firstLeafPath) {
            const leafNode = ed.read.node(firstLeafPath, docRoot);
            const rootOpt = docRoot ? { root: docRoot } : {};
            targetRange = {
              anchor: { offset: 0, path: firstLeafPath, ...rootOpt },
              focus: {
                offset:
                  leafNode && isTextNode(leafNode) ? leafNode.text.length : 0,
                path: firstLeafPath,
                ...rootOpt,
              },
            };
          }
        }
        if (targetRange) {
          anchor = encodeCommentAnchor(ed, targetRange) ?? undefined;
        }
      }

      const proposed: CommentThread = {
        authorId: author,
        body: getCommentBodyText(bodyValue),
        createdAt: now,
        ...(input.data ? { data: input.data } : {}),
        excerpt: input.excerpt ?? anchor?.quote.exact ?? '',
        id,
        messages: [
          {
            body: bodyValue,
            createdAt: now,
            ...(input.data ? { data: input.data } : {}),
            id: `${id}-msg-0`,
            userId: author,
          },
        ],
        resolution: null,
        resolved: false,
        target,
        userId: author,
      };
      const mutationId = nextMutationId();
      const liveRangeAnchor =
        targetRange && typeof ed.createRangeAnchor === 'function'
          ? ed.createRangeAnchor(
              targetRange.anchor,
              targetRange.focus,
              toDocRoot(targetRoot)
            )
          : null;
      let decision: Awaited<ReturnType<typeof runExternalDecision>>;
      try {
        decision = await runExternalDecision({
          actorId: author,
          ...(anchor ? { anchor } : {}),
          mutationId,
          operation: 'createThread',
          previous: null,
          proposed,
          ...(input.signal ? { signal: input.signal } : {}),
        });
        if (liveRangeAnchor && decision.ok) {
          const updatedRange = liveRangeAnchor.read();
          if (updatedRange) {
            targetRange = updatedRange;
            const reencoded = encodeCommentAnchor(ed, updatedRange);
            if (reencoded) anchor = reencoded;
          }
        }
      } finally {
        liveRangeAnchor?.destroy();
      }
      if (!decision.ok) return decision.result;
      if (input.signal?.aborted) return { status: 'aborted' };
      if (getRawSession(rootEd) !== startSession) return { status: 'stale' };
      if (
        isEditorReadOnlyOrRootLocked(ed, targetRoot) ||
        (decision.hasExplicitThread && decision.thread === null)
      ) {
        return { status: 'rejected' };
      }

      const committedThread = withDecisionVersion(
        decision.thread ?? proposed,
        decision.version
      );
      if (!isSafeObjectKey(committedThread.id)) return inv('invalid-id');
      if (getStoredThread(committedThread.id)) {
        if (getSessionState().echoedMutationIds.delete(mutationId)) {
          return { status: 'applied', value: committedThread.id };
        }
        return inv('duplicate-id');
      }

      const historyMode = resolveHistoryMode(input.history);
      if (isCrdtStorage()) {
        const committed = ed.tx(
          (tx) => {
            if (targetRange) {
              applyCommentMarksToRange(tx, ed, targetRange, committedThread.id);
            }
            tx.setRecord('comments', committedThread.id, committedThread);
            if (anchor) {
              tx.setRecord('commentAnchors', committedThread.id, anchor);
            }
          },
          {
            merge: false,
            origin: 'comments:api:create',
            ...(historyMode === 'skip' ? { save: false } : {}),
          }
        );
        if (!committed) return { status: 'rejected' };
        sessionState.deletedRecordIds.delete(committedThread.id);
        sessionState.localThreads.delete(committedThread.id);
        sessionState.localAnchors.delete(committedThread.id);
      } else {
        sessionState.deletedRecordIds.delete(committedThread.id);
        sessionState.localThreads.set(committedThread.id, committedThread);
        if (anchor) {
          sessionState.localAnchors.set(committedThread.id, anchor);
          ensureCommitBridge();
        }
        if (historyMode !== 'skip') {
          recordCommentHistory(COMMENT_CREATION_HISTORY_EFFECT, {
            ...(anchor ? { anchor } : {}),
            previous: null,
            threadId: committedThread.id,
            value: committedThread,
          } satisfies CommentCreationHistoryValue);
        }
      }
      if (
        submittedPendingId !== null &&
        sessionState.pendingComment?.id === submittedPendingId
      ) {
        sessionState.pendingComment = null;
        sessionState.pendingRangeState = null;
        sessionState.activeCommentIds = Object.freeze([committedThread.id]);
        notifyActive();
      }
      notifyAll();
      return { status: 'applied', value: committedThread.id };
    };

    const editImpl = (
      threadId: string,
      messageId: string,
      body: CommentBodyValue | string,
      opts?: CommentMutationOptions
    ): Promise<CommentMutationResult> => {
      const now = new Date().toISOString();
      const bodyValue = normalizeCommentBody(body);
      return runThreadMutation<undefined>({
        buildProposed: (existing) => {
          if (!existing) return invalidRes('thread-not-found');
          if (!existing.messages.some((m) => m.id === messageId)) {
            return invalidRes('message-not-found');
          }
          const nextMessages = existing.messages.map((m) =>
            m.id === messageId ? { ...m, body: bodyValue, editedAt: now } : m
          );
          const proposed: CommentThread = {
            ...existing,
            ...(existing.messages[0]?.id === messageId
              ? { body: getCommentBodyText(bodyValue) }
              : {}),
            messages: nextMessages,
          };
          return { ok: true, previous: existing, proposed, value: undefined };
        },
        mergeLatest: (latest, decided, version) => {
          if (!latest || !latest.messages.some((m) => m.id === messageId)) {
            return staleRes();
          }
          const decidedMsg = decided?.messages.find((m) => m.id === messageId);
          const mergedMessages = latest.messages.map((m) =>
            m.id === messageId
              ? (decidedMsg ?? { ...m, body: bodyValue, editedAt: now })
              : m
          );
          const merged: CommentThread = {
            ...latest,
            ...(latest.messages[0]?.id === messageId
              ? {
                  body: getCommentBodyText(
                    decidedMsg ? decidedMsg.body : bodyValue
                  ),
                }
              : {}),
            messages: mergedMessages,
          };
          return { ok: true, next: withDecisionVersion(merged, version) };
        },
        notify: { anchors: false, attachments: false, snapshot: false },
        operation: 'edit',
        opts,
        origin: 'comments:api:edit',
        threadId,
      });
    };

    const setResolutionImpl = (
      threadId: string,
      resolved: boolean,
      opts?: CommentMutationOptions
    ): Promise<CommentMutationResult> => {
      const resolution: CommentResolution = resolved
        ? { resolvedAt: new Date().toISOString(), userId: ed.userId ?? null }
        : null;
      const effectiveOpts: CommentMutationOptions = {
        ...opts,
        history: resolveHistoryMode(opts?.history) ?? 'record',
      };
      return runThreadMutation<undefined>({
        buildProposed: (existing) =>
          existing
            ? {
                ok: true,
                previous: existing,
                proposed: { ...existing, resolution, resolved },
                value: undefined,
              }
            : invalidRes('thread-not-found'),
        mergeLatest: (latest, decided, version) =>
          latest
            ? {
                ok: true,
                next: withDecisionVersion(
                  {
                    ...latest,
                    resolution: decided?.resolution ?? resolution,
                    resolved: decided?.resolved ?? resolved,
                  },
                  version
                ),
              }
            : staleRes(),
        operation: resolved ? 'resolve' : 'reopen',
        opts: effectiveOpts,
        origin: resolved ? 'comments:api:resolve' : 'comments:api:reopen',
        threadId,
      });
    };

    const removeThreadImpl = (
      threadId: string,
      opts?: CommentMutationOptions
    ): Promise<CommentMutationResult> =>
      runThreadMutation<undefined>({
        buildProposed: (existing) => ({
          ok: true,
          previous: existing ?? null,
          proposed: null,
          value: undefined,
        }),
        mergeLatest: () => ({ ok: true, next: null }),
        operation: 'removeThread',
        opts,
        origin: 'comments:api:remove-thread',
        threadId,
      });

    return {
      activeIds: (): readonly string[] => getSessionState().activeCommentIds,
      anchors: readAnchorsRecord,
      applyRemote: (update: CommentRemoteUpdate): void => {
        const validUpserts = (update.upserts ?? []).filter((entry) =>
          isValidCommentThread(entry?.thread)
        );
        const validDeletes = (update.deletes ?? []).filter(
          (del) =>
            del &&
            typeof del.id === 'string' &&
            del.id.length > 0 &&
            isSafeObjectKey(del.id)
        );
        if (validUpserts.length === 0 && validDeletes.length === 0) return;
        const anchorsBefore = readAnchorsRecord();
        if (isCrdtStorage()) {
          const committed = ed.tx(
            (tx) => {
              for (const entry of validUpserts) {
                tx.setRecord('comments', entry.thread.id, entry.thread);
                if (entry.anchor) {
                  tx.setRecord('commentAnchors', entry.thread.id, entry.anchor);
                }
              }
              for (const del of validDeletes) {
                const anchor = Object.hasOwn(anchorsBefore, del.id)
                  ? anchorsBefore[del.id]
                  : undefined;
                clearCommentMarksForThread(tx, ed, del.id, anchor?.root);
                tx.deleteRecord('comments', del.id);
                tx.deleteRecord('commentAnchors', del.id);
              }
            },
            { merge: false, origin: 'comments:api:remote', save: false }
          );
          if (!committed) return;
        }
        const st = getSessionState();
        for (const entry of validUpserts) {
          const entryMutationId = (entry as { readonly mutationId?: unknown })
            .mutationId;
          if (
            typeof entryMutationId === 'string' &&
            entryMutationId.length > 0
          ) {
            st.echoedMutationIds.add(entryMutationId);
          }
          st.deletedRecordIds.delete(entry.thread.id);
          st.localThreads.set(entry.thread.id, entry.thread);
          if (entry.anchor) {
            st.localAnchors.set(entry.thread.id, entry.anchor);
            ensureCommitBridge();
          }
          if (entry.thread.resolution !== null || entry.thread.resolved) {
            pruneActiveId(entry.thread.id);
          }
        }
        for (const del of validDeletes) {
          st.localThreads.delete(del.id);
          st.localAnchors.delete(del.id);
          st.deletedRecordIds.add(del.id);
          pruneActiveId(del.id);
        }
        notifyAll();
      },
      attachment: (id: string): CommentAttachment | null => {
        const thread = getStoredThread(id);
        if (!thread) return null;
        if (thread.target.type === 'change') {
          return resolveChangeTarget(ed, thread.target);
        }
        const storedAnchor = readAnchorsRecord()[id];
        const root = toDocRoot(storedAnchor?.root);
        const rootNodes = getRootNodes(ed, root);
        const markKey = `comment_${id}`;
        const allMarkedLeaves = collectTextLeavesInDoc(rootNodes).filter(
          ({ node }) => Boolean(node[markKey])
        );
        const nonEmptyMarkedLeaves = allMarkedLeaves.filter(
          ({ node }) => node.text.length > 0
        );
        const markedLeaves =
          nonEmptyMarkedLeaves.length > 0
            ? nonEmptyMarkedLeaves
            : allMarkedLeaves;
        if (markedLeaves.length > 0) {
          const first = markedLeaves[0];
          const last = markedLeaves.at(-1) ?? first;
          const blockNode = rootNodes[first.path[0] ?? 0];
          const elementId =
            blockNode &&
            isElementNode(blockNode) &&
            typeof blockNode.id === 'string'
              ? blockNode.id
              : (storedAnchor?.start.elementId ?? null);
          return makeAttached(
            elementId,
            markedLeaves.map((l) => l.node.text).join(''),
            {
              anchor: {
                offset: 0,
                path: first.path,
                ...(root ? { root } : {}),
              },
              focus: {
                offset: last.node.text.length,
                path: last.path,
                ...(root ? { root } : {}),
              },
            }
          );
        }
        if (storedAnchor) {
          const startBlockIdx = findBlockIndexByElementId(
            rootNodes,
            storedAnchor.start.elementId
          );
          const endBlockIdx = findBlockIndexByElementId(
            rootNodes,
            storedAnchor.end.elementId
          );
          if (startBlockIdx !== -1 && endBlockIdx !== -1) {
            const startBlock = rootNodes[startBlockIdx];
            const endBlock = rootNodes[endBlockIdx];
            if (
              startBlockIdx === endBlockIdx &&
              storedAnchor.start.offset === storedAnchor.end.offset
            ) {
              return { status: 'unavailable', type: 'range' };
            }
            if (startBlockIdx === endBlockIdx && storedAnchor.quote.exact) {
              const blockText = collectLeavesInBlock(startBlock, startBlockIdx)
                .map((l) => l.node.text)
                .join('');
              if (
                storedAnchor.start.offset > blockText.length ||
                storedAnchor.end.offset > blockText.length
              ) {
                const quoteRange = findQuoteRangeInBlock(
                  startBlock,
                  startBlockIdx,
                  storedAnchor.quote.exact,
                  1,
                  root
                );
                if (quoteRange) {
                  return makeAttached(
                    storedAnchor.start.elementId,
                    storedAnchor.quote.exact,
                    quoteRange
                  );
                }
              }
            }
            const anchorPt = resolvePointFromBlockOffset(
              startBlock,
              startBlockIdx,
              storedAnchor.start.offset,
              root
            );
            const focusPt = resolvePointFromBlockOffset(
              endBlock,
              endBlockIdx,
              storedAnchor.end.offset,
              root
            );
            if (anchorPt && focusPt) {
              if (
                startBlockIdx === endBlockIdx &&
                storedAnchor.start.offset !== storedAnchor.end.offset &&
                pathEquals(anchorPt.path, focusPt.path) &&
                anchorPt.offset === focusPt.offset
              ) {
                return { status: 'unavailable', type: 'range' };
              }
              const liveQuote =
                startBlockIdx === endBlockIdx
                  ? collectLeavesInBlock(startBlock, startBlockIdx)
                      .map((l) => l.node.text)
                      .join('')
                      .slice(storedAnchor.start.offset, storedAnchor.end.offset)
                  : storedAnchor.quote.exact;
              return makeAttached(
                storedAnchor.start.elementId,
                liveQuote || storedAnchor.quote.exact,
                { anchor: anchorPt, focus: focusPt }
              );
            }
          }
        }
        return { status: 'unavailable', type: 'range' };
      },
      begin: (
        opts?: Range | Readonly<{ range?: Range }>
      ): PendingComment | null => {
        const rawSel = ed.read.selection();
        let range =
          (opts && 'anchor' in opts && 'focus' in opts ? opts : opts?.range) ??
          (RangeApi.isRange(rawSel) ? rawSel : null);
        if (!range) return null;
        if (RangeApi.isCollapsed(range)) {
          const root = toDocRoot(SelectionApi.root(range));
          let blockPath: Path = range.anchor.path.slice(0, -1);
          while (blockPath.length > 1) {
            const candidate = ed.read.node(blockPath, root);
            if (
              candidate &&
              isElementNode(candidate) &&
              !ed.read.schema.isInline(candidate.type)
            ) {
              break;
            }
            blockPath = blockPath.slice(0, -1);
          }
          if (blockPath.length === 0 && range.anchor.path.length > 0) {
            blockPath = [range.anchor.path[0]];
          }
          const blockNode =
            blockPath.length > 0 ? ed.read.node(blockPath, root) : undefined;
          if (blockNode && isElementNode(blockNode)) {
            const leaves = collectTextLeavesInDoc(
              blockNode.children,
              blockPath
            );
            const firstLeaf = leaves[0];
            const lastLeaf = leaves.at(-1);
            if (firstLeaf && lastLeaf) {
              const rootOpt = root ? { root } : {};
              range = {
                anchor: { offset: 0, path: firstLeaf.path, ...rootOpt },
                focus: {
                  offset: lastLeaf.node.text.length,
                  path: lastLeaf.path,
                  ...rootOpt,
                },
                ...rootOpt,
              };
            }
          }
        }
        const anchor = encodeCommentAnchor(ed, range);
        if (!anchor) return null;
        pendingSeq += 1;
        const st = getSessionState();
        st.pendingRangeState = range;
        st.pendingComment = Object.freeze({
          excerpt: anchor.quote.exact,
          id: `pending-${pendingSeq}`,
        });
        notifyAll({ anchors: false, attachments: false, threads: false });
        return st.pendingComment;
      },
      cancel: (): void => {
        const st = getSessionState();
        if (st.pendingComment === null && st.pendingRangeState === null) return;
        st.pendingComment = null;
        st.pendingRangeState = null;
        notifyAll({ anchors: false, attachments: false, threads: false });
      },
      create: (
        body: CommentBodyValue | string,
        opts?: CommentCreateOptions
      ): Promise<CommentMutationResult<string>> => {
        const st = getSessionState();
        const pendingRange = st.pendingRangeState;
        const submittedPendingId = st.pendingComment?.id ?? null;
        return createThreadImpl(
          {
            body,
            ...(opts?.history ? { history: opts.history } : {}),
            ...(opts?.signal ? { signal: opts.signal } : {}),
            target: {
              ...(pendingRange ? { range: pendingRange } : {}),
              type: 'range',
            },
          },
          submittedPendingId
        );
      },
      createThread: (input: CreateCommentThreadInput) =>
        createThreadImpl(input, null),
      deleteThread: removeThreadImpl,
      edit: editImpl,
      editComment: editImpl,
      getSnapshot: computeSnapshot,
      getThread: (id: string) => getStoredThread(id),
      getThreads: (): readonly CommentThread[] => listThreads(),
      idsAt: (
        location: Path | Point | Range | Selection | NodeKey | string | null
      ): readonly string[] => {
        if (!location) return [];
        const found = new Set<string>();
        const addFromPath = (p: Path, rawRoot?: string, offset?: number) => {
          const root = toDocRoot(rawRoot);
          const node = ed.read.node(p, root);
          if (node) {
            if (isTextNode(node)) {
              addLeafIds(node, found);
            } else if (isElementNode(node)) {
              for (const leaf of collectTextLeavesInDoc([node], p)) {
                addLeafIds(leaf.node, found);
              }
            }
          }
          const blockIdx = p[0];
          if (blockIdx === undefined) return;
          const rootNodes = getRootNodes(ed, root);
          const blockNode = rootNodes[blockIdx];
          if (!blockNode) return;
          const blockId =
            isElementNode(blockNode) && typeof blockNode.id === 'string'
              ? blockNode.id
              : `block.${blockIdx}`;
          // Collect thread IDs that have live leaf marks anywhere in this root so drifted fallback anchors cannot create false hits.
          const markedThreadIds = new Set<string>();
          for (const leaf of collectTextLeavesInDoc(rootNodes)) {
            addLeafIds(leaf.node, markedThreadIds);
          }
          const blockOffset =
            offset !== undefined
              ? getBlockOffsetForPoint(blockNode, blockIdx, p, offset)
              : undefined;
          for (const [id, anchor] of Object.entries(readAnchorsRecord())) {
            if (markedThreadIds.has(id)) continue;
            if ((anchor.root ?? undefined) !== (root ?? undefined)) continue;
            const startIdx = findBlockIndexByElementId(
              rootNodes,
              anchor.start.elementId
            );
            const endIdx = findBlockIndexByElementId(
              rootNodes,
              anchor.end.elementId
            );
            if (startIdx === -1 || endIdx === -1) continue;
            if (blockIdx < startIdx || blockIdx > endIdx) continue;
            if (
              blockOffset !== undefined &&
              startIdx === endIdx &&
              anchor.start.elementId === blockId
            ) {
              const lo = Math.min(anchor.start.offset, anchor.end.offset);
              const hi = Math.max(anchor.start.offset, anchor.end.offset);
              if (blockOffset >= lo && blockOffset <= hi) found.add(id);
            } else {
              found.add(id);
            }
          }
          for (const thread of listThreads()) {
            if (thread.resolution !== null || thread.resolved) continue;
            if (found.has(thread.id)) continue;
            const att = ed.use(CommentsPlugin).api.attachment(thread.id);
            if (!att || att.status !== 'attached' || att.type !== 'range') {
              continue;
            }
            if (
              toDocRoot(SelectionApi.root(att.range)) !== (root ?? undefined)
            ) {
              continue;
            }
            const [attStart, attEnd] = orderRangeEndpoints(att.range);
            if (
              pathCompare(p, attStart.path) < 0 ||
              pathCompare(p, attEnd.path) > 0
            ) {
              continue;
            }
            if (offset !== undefined) {
              if (pathEquals(p, attStart.path) && offset < attStart.offset) {
                continue;
              }
              if (pathEquals(p, attEnd.path) && offset > attEnd.offset) {
                continue;
              }
            }
            found.add(thread.id);
          }
        };

        if (typeof location === 'string') {
          const idx = findBlockIndexByElementId(ed.read.children(), location);
          if (idx !== -1) addFromPath([idx]);
        } else if (Array.isArray(location)) {
          addFromPath(location as Path);
        } else if (typeof location === 'object') {
          if ('path' in location && Array.isArray(location.path)) {
            addFromPath(
              location.path,
              location.root ?? undefined,
              'offset' in location && typeof location.offset === 'number'
                ? location.offset
                : undefined
            );
          } else if ('anchor' in location && location.anchor) {
            const root = SelectionApi.root(location);
            const [start, end] = RangeApi.edges(location);
            for (const leaf of collectTextLeavesInDoc(getRootNodes(ed, root))) {
              if (
                pathCompare(leaf.path, start.path) >= 0 &&
                pathCompare(leaf.path, end.path) <= 0
              ) {
                addLeafIds(leaf.node, found);
              }
            }
            addFromPath(start.path, root, start.offset);
          }
        }
        return [...found];
      },
      listThreads,
      pendingRange: (): Range | null => getSessionState().pendingRangeState,
      removeMessage: (
        threadId: string,
        messageId: string,
        opts?: CommentMutationOptions
      ): Promise<CommentMutationResult> =>
        runThreadMutation<undefined>({
          buildProposed: (existing) => {
            if (!existing) return invalidRes('thread-not-found');
            if (!existing.messages.some((m) => m.id === messageId)) {
              return invalidRes('message-not-found');
            }
            const nextMessages = existing.messages.filter(
              (m) => m.id !== messageId
            );
            const proposed: CommentThread | null =
              nextMessages.length === 0
                ? null
                : {
                    ...existing,
                    ...(existing.messages[0]?.id === messageId
                      ? { body: getCommentBodyText(nextMessages[0].body) }
                      : {}),
                    messages: nextMessages,
                  };
            return { ok: true, previous: existing, proposed, value: undefined };
          },
          mergeLatest: (latest, decided, version, hasExplicitThread) => {
            if (!latest || !latest.messages.some((m) => m.id === messageId)) {
              return staleRes();
            }
            const remaining = latest.messages.filter((m) => m.id !== messageId);
            if (remaining.length === 0) {
              return {
                ok: true,
                next:
                  hasExplicitThread && decided
                    ? withDecisionVersion(decided, version)
                    : null,
              };
            }
            const defaultBody =
              latest.messages[0]?.id === messageId
                ? getCommentBodyText(remaining[0].body)
                : latest.body;
            if (decided) {
              const decidedIds = new Set(decided.messages.map((m) => m.id));
              const concurrentReplies = remaining.filter(
                (m) => !decidedIds.has(m.id)
              );
              return {
                ok: true,
                next: withDecisionVersion(
                  {
                    ...latest,
                    ...decided,
                    body: decided.body ?? defaultBody,
                    messages:
                      concurrentReplies.length > 0
                        ? [...decided.messages, ...concurrentReplies]
                        : decided.messages,
                  },
                  version
                ),
              };
            }
            return {
              ok: true,
              next: withDecisionVersion(
                { ...latest, body: defaultBody, messages: remaining },
                version
              ),
            };
          },
          notify: { anchors: false, attachments: false },
          operation: 'removeMessage',
          opts,
          origin: 'comments:api:remove-message',
          threadId,
        }),
      removeThread: removeThreadImpl,
      reopen: (threadId: string, opts?: CommentMutationOptions) =>
        setResolutionImpl(threadId, false, opts),
      reply: (
        threadId: string,
        body: CommentBodyValue | string,
        opts?: CommentMutationOptions
      ): Promise<CommentMutationResult<string>> => {
        const now = new Date().toISOString();
        const bodyValue = normalizeCommentBody(body);
        const actor = ed.userId || 'local';
        let createdMsg: CommentMessage | null = null;
        return runThreadMutation<string>({
          buildProposed: (existing) => {
            if (!existing) return invalidRes('thread-not-found');
            if (existing.resolution !== null || existing.resolved) {
              return invalidRes('thread-resolved');
            }
            const messageId = allocateMessageId(threadId, existing.messages);
            createdMsg = {
              body: bodyValue,
              createdAt: now,
              id: messageId,
              userId: actor,
            };
            return {
              ok: true,
              previous: existing,
              proposed: {
                ...existing,
                messages: [...existing.messages, createdMsg],
              },
              value: messageId,
            };
          },
          mergeLatest: (latest, decided, version) => {
            if (
              !latest ||
              !createdMsg ||
              latest.resolution !== null ||
              latest.resolved
            ) {
              return staleRes();
            }
            const msgToAdd =
              decided?.messages.find((m) => m.id === createdMsg?.id) ??
              createdMsg;
            const mergedMessages = latest.messages.some(
              (m) => m.id === msgToAdd.id
            )
              ? latest.messages
              : [...latest.messages, msgToAdd];
            return {
              ok: true,
              next: withDecisionVersion(
                { ...latest, messages: mergedMessages },
                version
              ),
            };
          },
          notify: { anchors: false, attachments: false, snapshot: false },
          operation: 'reply',
          opts,
          origin: 'comments:api:reply',
          threadId,
        });
      },
      resolve: (threadId: string, opts?: CommentMutationOptions) =>
        setResolutionImpl(threadId, true, opts),
      setActive: (ids: readonly string[] | string | null): void => {
        const sessionState = getSessionState();
        const nextIds =
          ids === null ? [] : typeof ids === 'string' ? [ids] : [...ids];
        const prevIds = sessionState.activeCommentIds;
        if (
          prevIds.length === nextIds.length &&
          prevIds.every((id, idx) => id === nextIds[idx])
        ) {
          return;
        }
        sessionState.activeCommentIds = nextIds;
        notifyActive();
      },
      setData: (
        threadId: string,
        data: CommentData | null | undefined,
        opts?: CommentMutationOptions & Readonly<{ messageId?: string }>
      ): Promise<CommentMutationResult> => {
        const normalizedData = data ?? undefined;
        return runThreadMutation<undefined>({
          buildProposed: (existing) => {
            if (!existing) return invalidRes('thread-not-found');
            if (
              opts?.messageId &&
              !existing.messages.some((m) => m.id === opts.messageId)
            ) {
              return invalidRes('message-not-found');
            }
            const proposed: CommentThread = opts?.messageId
              ? {
                  ...existing,
                  messages: existing.messages.map((m) =>
                    m.id === opts.messageId ? { ...m, data: normalizedData } : m
                  ),
                }
              : { ...existing, data: normalizedData };
            return { ok: true, previous: existing, proposed, value: undefined };
          },
          mergeLatest: (latest, decided, version) => {
            if (!latest) return staleRes();
            if (opts?.messageId) {
              if (!latest.messages.some((m) => m.id === opts.messageId)) {
                return staleRes();
              }
              const decidedMsg = decided?.messages.find(
                (m) => m.id === opts.messageId
              );
              const nextData = decidedMsg ? decidedMsg.data : normalizedData;
              return {
                ok: true,
                next: withDecisionVersion(
                  {
                    ...latest,
                    messages: latest.messages.map((m) =>
                      m.id === opts.messageId ? { ...m, data: nextData } : m
                    ),
                  },
                  version
                ),
              };
            }
            return {
              ok: true,
              next: withDecisionVersion(
                { ...latest, data: decided ? decided.data : normalizedData },
                version
              ),
            };
          },
          notify: { anchors: false, attachments: false, snapshot: false },
          operation: 'setData',
          opts,
          origin: 'comments:api:set-data',
          threadId,
        });
      },
      subscribeActive: makeSubscribe((st) => st.activeListeners),
      subscribeAnchors: makeSubscribe((st) => st.anchorListeners),
      subscribeAttachments: makeSubscribe((st) => st.attachmentListeners),
      subscribeSnapshot: (listener: () => void): (() => void) => {
        const st = getSessionState();
        if (st.snapshotListeners.size === 0) {
          st.lastNotifiedSnapshot = computeSnapshot();
        }
        return subscribeSnapshotBase(listener);
      },
      subscribeThreads: makeSubscribe((st) => st.threadListeners),
    };
  },
  commands: ({ editor }) => {
    const ed = editor;
    return {
      addComment: (leafPath: Path, id: string, body: string) => {
        ed.tx(
          (tx) => {
            tx.setLeafMarks(leafPath, {
              comment: true,
              [`comment_${id}`]: true,
            });
            const author = ed.userId || 'local';
            const now = new Date().toISOString();
            const leaf = ed.read.node(leafPath);
            tx.setRecord('comments', id, {
              authorId: author,
              body,
              createdAt: now,
              excerpt: leaf && isTextNode(leaf) ? leaf.text : '',
              id,
              messages: [
                {
                  body: normalizeCommentBody(body),
                  createdAt: now,
                  id: `${id}-msg-0`,
                  userId: author,
                },
              ],
              resolution: null,
              resolved: false,
              target: { type: 'range' },
              userId: author,
            } satisfies CommentThread);
          },
          { merge: false, origin: 'comments:add' }
        );
      },
      removeComment: (_leafPath: Path, id: string) => {
        ed.tx(
          (tx) => {
            clearCommentMarksForThread(tx, ed, id);
            tx.deleteRecord('comments', id);
          },
          { merge: false, origin: 'comments:remove' }
        );
      },
      resolveComment: (id: string) => {
        const existing = ed.read.record('comments', id) as
          | CommentThread
          | undefined;
        if (!existing) return;
        const anchor = ed.read.record('commentAnchors', id) as
          | CommentAnchor
          | undefined;
        if (isEditorReadOnlyOrRootLocked(ed, anchor?.root)) return;
        ed.tx(
          (tx) => {
            tx.setRecord('comments', id, {
              ...existing,
              resolution: {
                resolvedAt: new Date().toISOString(),
                userId: ed.userId ?? null,
              },
              resolved: true,
            });
          },
          { merge: false, origin: 'comments:resolve' }
        );
      },
    };
  },
  decorate: {
    observe: ({
      editor,
      refresh,
    }: {
      readonly editor: Editor;
      readonly refresh: () => void;
    }) => {
      const { api } = editor.use(CommentsPlugin);
      const u1 = api.subscribeSnapshot(refresh);
      const u2 = api.subscribeAnchors(refresh);
      const u3 = api.subscribeActive(refresh);
      return () => {
        u1();
        u2();
        u3();
      };
    },
    read: ({
      editor,
      entry,
    }: {
      readonly editor: Editor;
      readonly entry: readonly [Descendant, Path];
    }) => {
      const [node, path] = entry;
      if (!isTextNode(node) || node.text.length === 0) return [];
      const plugin = editor.use(CommentsPlugin);
      const commentsApi = plugin.api;
      const rootEd = getRootEditor(editor);
      const st = SHARED_COMMENT_SESSION_STATES.get(getRawSession(rootEd));
      const threadMap = new Map<string, CommentThread>();
      const docRecords = editor.read.records().comments;
      if (docRecords) {
        for (const [id, raw] of Object.entries(docRecords)) {
          if (st?.deletedRecordIds.has(id)) continue;
          if (isValidCommentThread(raw)) threadMap.set(id, raw);
        }
      }
      if (st) {
        for (const [id, t] of st.localThreads) {
          threadMap.set(id, t);
        }
      }
      const rangeThreads: CommentThread[] = [];
      for (const thread of threadMap.values()) {
        if (
          thread.resolution !== null ||
          thread.resolved ||
          thread.target.type === 'change'
        ) {
          continue;
        }
        rangeThreads.push(thread);
      }
      if (rangeThreads.length === 0) return [];
      const activeSet = new Set(commentsApi.activeIds());
      const decorateOpts = (
        plugin.options as {
          readonly decorate?: {
            readonly attributes?: {
              readonly className?: string;
            };
          };
        }
      )?.decorate;
      const className = decorateOpts?.attributes?.className;
      const ranges: Array<{
        readonly anchor: Point;
        readonly attrs?: Readonly<Record<string, string>>;
        readonly className?: string;
        readonly focus: Point;
      }> = [];
      const viewRoot = editor.read.view?.root?.();
      const normViewRoot =
        typeof viewRoot === 'string' && viewRoot.length > 0 ? viewRoot : 'main';
      for (const thread of rangeThreads) {
        const att = commentsApi.attachment(thread.id);
        if (!att || att.status !== 'attached' || att.type !== 'range') continue;
        const attRawRoot = SelectionApi.root(att.range);
        const attNormRoot =
          typeof attRawRoot === 'string' && attRawRoot.length > 0
            ? attRawRoot
            : 'main';
        if (attNormRoot !== normViewRoot) continue;
        const resolvedAtAttRoot = editor.read.node(
          path,
          toDocRoot(attNormRoot)
        );
        if (
          resolvedAtAttRoot !== node &&
          getProjectedNodeOrigin(node) !== resolvedAtAttRoot
        ) {
          continue;
        }
        const [start, end] = orderRangeEndpoints(att.range);
        if (
          pathCompare(path, start.path) < 0 ||
          pathCompare(path, end.path) > 0
        ) {
          continue;
        }
        const from = pathEquals(path, start.path)
          ? Math.max(0, Math.min(start.offset, node.text.length))
          : 0;
        const to = pathEquals(path, end.path)
          ? Math.max(0, Math.min(end.offset, node.text.length))
          : node.text.length;
        if (to <= from) continue;
        ranges.push({
          anchor: { offset: from, path },
          attrs: {
            'data-comment': 'true',
            'data-comment-id': thread.id,
            ...(activeSet.has(thread.id)
              ? { 'data-comment-active': 'true' }
              : {}),
          },
          ...(className ? { className } : {}),
          focus: { offset: to, path },
        });
      }
      return ranges;
    },
  },
  key: 'comments',
  options: defaultCommentsOptions,
});

export { CommentsPlugin as BaseCommentsPlugin };

/** Serializes a CommentAnchor object into a JSON string. */
export function encodeCommentAnchor(anchor: CommentAnchor): string;
/** Encodes a live editor range into a persistent CommentAnchor object. */
export function encodeCommentAnchor(
  editor: Editor,
  range: Range
): CommentAnchor | null;
export function encodeCommentAnchor(
  editorOrAnchor: Editor | CommentAnchor,
  range?: Range
): CommentAnchor | string | null {
  if (range === undefined) {
    return JSON.stringify(editorOrAnchor);
  }
  const editor = editorOrAnchor as Editor;
  const [start, end] = RangeApi.edges(range);
  const root = toDocRoot(start.root ?? end.root);
  const startBlockPath = start.path.slice(0, 1);
  const endBlockPath = end.path.slice(0, 1);
  const startNode = editor.read.node(startBlockPath, root);
  const endNode = editor.read.node(endBlockPath, root);
  const startLeaf = editor.read.node(start.path, root);
  const endLeaf = editor.read.node(end.path, root);
  if (!startNode || !endNode || !startLeaf || !endLeaf) {
    return null;
  }
  const startId =
    isElementNode(startNode) && typeof startNode.id === 'string'
      ? startNode.id
      : `block.${startBlockPath[0] ?? 0}`;
  const endId =
    isElementNode(endNode) && typeof endNode.id === 'string'
      ? endNode.id
      : `block.${endBlockPath[0] ?? 0}`;

  let prefix: string | undefined;
  let suffix: string | undefined;
  const leaves =
    pathEquals(start.path, end.path) && isTextNode(startLeaf)
      ? [{ node: startLeaf, path: start.path }]
      : collectTextLeavesInDoc(getRootNodes(editor, root));
  const parts: string[] = [];
  for (const { node, path } of leaves) {
    if (pathCompare(path, start.path) < 0 || pathCompare(path, end.path) > 0) {
      continue;
    }
    const isStart = pathEquals(path, start.path);
    const isEnd = pathEquals(path, end.path);
    const lo = isStart
      ? Math.max(0, Math.min(start.offset, node.text.length))
      : 0;
    const hi = isEnd
      ? Math.max(lo, Math.min(end.offset, node.text.length))
      : node.text.length;
    if (isStart && lo > 0) prefix = node.text.slice(Math.max(0, lo - 32), lo);
    if (isEnd && hi < node.text.length) {
      suffix = node.text.slice(hi, Math.min(node.text.length, hi + 32));
    }
    parts.push(node.text.slice(lo, hi));
  }
  const exact = parts.join('');

  const startBlockOffset = getBlockOffsetForPoint(
    startNode,
    startBlockPath[0] ?? 0,
    start.path,
    start.offset
  );
  const endBlockOffset = getBlockOffsetForPoint(
    endNode,
    endBlockPath[0] ?? 0,
    end.path,
    end.offset
  );

  return {
    end: { elementId: endId, offset: endBlockOffset },
    quote: {
      exact,
      ...(prefix ? { prefix } : {}),
      ...(suffix ? { suffix } : {}),
    },
    ...(root ? { root } : {}),
    start: { elementId: startId, offset: startBlockOffset },
  };
}

const MAX_FIT_DEPTH = 256;

const BOOLEAN_TEXT_MARKS = new Set([
  'bold',
  'code',
  'highlight',
  'italic',
  'kbd',
  'strikethrough',
  'underline',
]);

const STRING_TEXT_MARK_PLUGIN_KEY: Readonly<Record<string, string>> = {
  backgroundColor: 'fontBackgroundColor',
  color: 'fontColor',
  fontFamily: 'fontFamily',
  fontSize: 'fontSize',
  fontWeight: 'fontWeight',
};

const safeCommentNodeString = (node: unknown): string => {
  if (isTextNode(node)) {
    return typeof node.text === 'string' ? node.text : '';
  }
  if (!isElementNode(node)) return '';
  try {
    return getPlainText([node]);
  } catch {
    return '';
  }
};

const isPlainJsonValue = (
  value: unknown,
  seen = new WeakSet<object>()
): boolean => {
  if (
    value === null ||
    typeof value === 'boolean' ||
    typeof value === 'string'
  ) {
    return true;
  }
  if (typeof value === 'number') return Number.isFinite(value);
  if (typeof value !== 'object') return false;
  if (seen.has(value)) return false;

  seen.add(value);
  try {
    if (Array.isArray(value)) {
      return value.every((item) => isPlainJsonValue(item, seen));
    }
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) return false;
    for (const entry of Object.values(value)) {
      if (entry === undefined || !isPlainJsonValue(entry, seen)) return false;
    }
    return true;
  } finally {
    seen.delete(value);
  }
};

const isValidSchemaPropertyValue = (
  rawDescriptor: unknown,
  value: unknown
): boolean => {
  if (!rawDescriptor || typeof rawDescriptor !== 'object') return false;
  const raw = rawDescriptor as Record<string, unknown>;
  const desc =
    raw.value && typeof raw.value === 'object'
      ? (raw.value as Record<string, unknown>)
      : raw;
  const opts =
    desc.opts && typeof desc.opts === 'object'
      ? (desc.opts as Record<string, unknown>)
      : desc;
  const kind = typeof desc.kind === 'string' ? desc.kind : undefined;
  switch (kind) {
    case 'boolean': {
      if (typeof value !== 'boolean') return false;
      break;
    }
    case 'number': {
      if (typeof value !== 'number' || !Number.isFinite(value)) return false;
      break;
    }
    case 'string': {
      if (typeof value !== 'string') return false;
      break;
    }
    case 'enum': {
      const values = Array.isArray(desc.values)
        ? (desc.values as readonly unknown[])
        : null;
      if (typeof value !== 'string' || (values && !values.includes(value))) {
        return false;
      }
      break;
    }
    case 'json': {
      if (!isPlainJsonValue(value)) return false;
      break;
    }
    case 'array': {
      if (!Array.isArray(value)) return false;
      break;
    }
    case 'object': {
      if (typeof value !== 'object' || value === null || Array.isArray(value)) {
        return false;
      }
      break;
    }
    case 'set': {
      const itemDescriptor = desc.item ?? null;
      if (
        !Array.isArray(value) ||
        (itemDescriptor !== null &&
          !value.every((entry) =>
            isValidSchemaPropertyValue(itemDescriptor, entry)
          ))
      ) {
        return false;
      }
      break;
    }
    default: {
      if (kind !== undefined) return false;
      if (!isPlainJsonValue(value)) return false;
      break;
    }
  }
  const validateFn =
    typeof desc.opts === 'function'
      ? desc.opts
      : typeof opts.validate === 'function'
        ? opts.validate
        : typeof desc.validate === 'function'
          ? desc.validate
          : null;
  return !validateFn || Boolean((validateFn as (v: unknown) => boolean)(value));
};

type DefaultBlockSpec = Readonly<{
  props: Record<string, unknown>;
  type: string;
}>;

const extractDefaultBlockSpec = (node: unknown): DefaultBlockSpec | null => {
  if (!isElementNode(node)) return null;
  const props: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(node)) {
    if (key === 'children' || key === 'id' || key === 'type') continue;
    if (value !== undefined) props[key] = value;
  }
  return { props, type: node.type };
};

/** Adapts an arbitrary rich-text comment body to satisfy a target editor schema. */
export function fitCommentBody(
  body: CommentBodyValue,
  options?: FitCommentBodyOptions
): CommentBodyValue;
/** Trims and truncates a plain-text comment string to maxLength characters. */
export function fitCommentBody(body: string, maxLength?: number): string;
export function fitCommentBody(
  body: CommentBodyValue | string,
  optionsOrMaxLength?: FitCommentBodyOptions | number
): CommentBodyValue | string {
  if (typeof body === 'string') {
    const maxLen =
      typeof optionsOrMaxLength === 'number' ? optionsOrMaxLength : 4000;
    return body.trim().slice(0, maxLen);
  }
  const options =
    optionsOrMaxLength && typeof optionsOrMaxLength === 'object'
      ? optionsOrMaxLength
      : undefined;
  if (!options?.to) {
    if (!Array.isArray(body) || body.length === 0) {
      return [{ children: [{ text: '' }], type: 'paragraph' }];
    }
    return body;
  }

  const { from, to } = options;
  const targetSchema = to.kit.schema;
  const targetPlugins = to.kit.pluginsByKey;
  let sourceSchema: Editor['kit']['schema'] | null = null;
  let sourcePlainTextCodecs:
    | ReadonlyMap<string, Record<string, unknown>>
    | undefined;
  if (from) {
    try {
      const destroyed = EDITOR_INTERNALS.get(from)?.isDestroyed?.() ?? false;
      if (!destroyed) {
        sourceSchema = from.kit.schema;
        sourcePlainTextCodecs = from.kit.codecs.get('plainText') as
          | ReadonlyMap<string, Record<string, unknown>>
          | undefined;
      }
    } catch {
      sourceSchema = null;
      sourcePlainTextCodecs = undefined;
    }
  }

  const tryCreateDefaultSpec = (): DefaultBlockSpec | null => {
    try {
      return extractDefaultBlockSpec(targetSchema.createDefaultChild());
    } catch {
      return null;
    }
  };

  const defaultSpec: DefaultBlockSpec = tryCreateDefaultSpec() ?? {
    props: {},
    type: 'paragraph',
  };

  const makeDefaultBlock = (children: readonly Descendant[]): ElementNode => ({
    ...defaultSpec.props,
    children: children.length > 0 ? [...children] : [{ text: '' }],
    type: defaultSpec.type,
  });

  const canPlaceRootCandidate = (candidate: ElementNode): boolean => {
    try {
      return targetSchema.canPlace([candidate], { at: [0], replace: true });
    } catch {
      return Boolean(targetSchema.element(candidate.type));
    }
  };

  const sanitizeLeaf = (leaf: TextNode, parentType: string): TextNode => {
    const text = typeof leaf.text === 'string' ? leaf.text : '';
    const next: Record<string, unknown> = { text };

    for (const [key, value] of Object.entries(leaf)) {
      if (key === 'text' || value === undefined) continue;
      const descriptor = targetSchema.property({
        key,
        placement: 'text',
        type: parentType,
      });
      if (descriptor !== undefined && descriptor !== null) {
        if (isValidSchemaPropertyValue(descriptor, value)) {
          next[key] = value;
        }
        continue;
      }
      if (BOOLEAN_TEXT_MARKS.has(key)) {
        if (targetPlugins.has(key) && typeof value === 'boolean') {
          next[key] = value;
        }
        continue;
      }
      if (key === 'script') {
        if (
          targetPlugins.has('script') &&
          (value === 'sub' || value === 'sup')
        ) {
          next[key] = value;
        }
        continue;
      }
      if (key === 'subscript' || key === 'superscript') {
        if (
          (targetPlugins.has(key) || targetPlugins.has('script')) &&
          typeof value === 'boolean'
        ) {
          next[key] = value;
        }
        continue;
      }
      if (Object.hasOwn(STRING_TEXT_MARK_PLUGIN_KEY, key)) {
        const pluginKey = STRING_TEXT_MARK_PLUGIN_KEY[key];
        if (
          (targetPlugins.has(key) || targetPlugins.has(pluginKey)) &&
          typeof value === 'string'
        ) {
          next[key] = value;
        }
        continue;
      }
      if (targetPlugins.has(key) && isPlainJsonValue(value)) {
        next[key] = value;
      }
    }

    return next as TextNode;
  };

  const sanitizeElementProps = (
    node: ElementNode,
    type: string
  ): Record<string, unknown> | null => {
    const targetEl = targetSchema.element(type) as
      | { readonly properties?: Readonly<Record<string, unknown>> }
      | undefined;
    const declaredProps = targetEl?.properties;
    const hasDeclaredProps = Boolean(
      declaredProps && Object.keys(declaredProps).length > 0
    );
    const props: Record<string, unknown> = {};

    for (const [key, value] of Object.entries(node)) {
      if (
        key === 'children' ||
        key === 'id' ||
        key === 'type' ||
        value === undefined
      ) {
        continue;
      }
      const descriptor = targetSchema.property(type, key);
      if (descriptor !== undefined && descriptor !== null) {
        if (isValidSchemaPropertyValue(descriptor, value)) {
          props[key] = value;
        }
      } else if (!hasDeclaredProps && isPlainJsonValue(value)) {
        props[key] = value;
      }
    }

    const probeNode: ElementNode = {
      ...props,
      children: [{ text: '' }],
      type,
    };
    if (
      targetSchema.validateNodeProps &&
      !targetSchema.validateNodeProps(probeNode)
    ) {
      return null;
    }
    return props;
  };

  const isKnownForeignVoid = (node: Descendant): boolean =>
    isElementNode(node) &&
    sourceSchema !== null &&
    sourceSchema.element(node.type) !== undefined &&
    sourceSchema.isVoid(node);

  const projectForeignVoidText = (node: Descendant): string => {
    if (!isElementNode(node) || !from || !sourceSchema) return '';
    if (sourceSchema.element(node.type) === undefined) return '';
    const codec = sourcePlainTextCodecs?.get(node.type);
    if (!codec) return '';
    try {
      const encoder =
        typeof codec.encode === 'function'
          ? (codec.encode as (ctx: {
              readonly editor: Editor;
              readonly node: ElementNode;
            }) => unknown)
          : typeof codec.serialize === 'function'
            ? (codec.serialize as (node: ElementNode) => unknown)
            : null;
      if (!encoder) return '';
      const encoded =
        typeof codec.encode === 'function'
          ? (
              encoder as (ctx: {
                readonly editor: Editor;
                readonly node: ElementNode;
              }) => unknown
            )({ editor: from, node })
          : (encoder as (node: ElementNode) => unknown)(node);
      return typeof encoded === 'string' && encoded.length > 0 ? encoded : '';
    } catch {
      return '';
    }
  };

  const isKnownInline = (node: Descendant): boolean => {
    if (!isElementNode(node)) return false;
    if (targetSchema.element(node.type) !== undefined) {
      return targetSchema.isInline(node);
    }
    if (sourceSchema && sourceSchema.element(node.type) !== undefined) {
      return sourceSchema.isInline(node);
    }
    return false;
  };

  const isContainerElement = (node: Descendant): boolean => {
    if (!isElementNode(node) || node.children.length === 0) return false;
    if (node.children.some((child) => isTextNode(child))) return false;
    if (node.children.every((child) => isKnownInline(child))) return false;
    return node.children.every((child) => isElementNode(child));
  };

  const collectInlineChildren = (
    nodes: readonly Descendant[],
    parentType: string,
    depth: number
  ): Descendant[] => {
    if (depth >= MAX_FIT_DEPTH) {
      const text = nodes.map(safeCommentNodeString).join('');
      return text.length > 0 ? [{ text }] : [];
    }

    const output: Descendant[] = [];
    for (const node of nodes) {
      if (isTextNode(node)) {
        output.push(sanitizeLeaf(node, parentType));
        continue;
      }
      if (!isElementNode(node)) continue;

      if (
        targetSchema.element(node.type) !== undefined &&
        targetSchema.isInline(node) &&
        targetSchema.allowsElementType(parentType, node.type)
      ) {
        const props = sanitizeElementProps(node, node.type);
        if (props !== null) {
          const children = targetSchema.isVoid(node)
            ? [{ text: '' }]
            : collectInlineChildren(node.children, node.type, depth + 1);
          output.push({
            ...props,
            children: children.length > 0 ? children : [{ text: '' }],
            type: node.type,
          });
          continue;
        }
      }

      if (isKnownForeignVoid(node)) {
        const projected = projectForeignVoidText(node);
        if (projected.length > 0) {
          output.push({ text: projected });
          continue;
        }
      }

      const inner = collectInlineChildren(node.children, parentType, depth + 1);
      if (inner.some((child) => safeCommentNodeString(child).length > 0)) {
        output.push(...inner);
      } else {
        const projected = projectForeignVoidText(node);
        if (projected.length > 0) {
          output.push({ text: projected });
        } else {
          output.push(...inner);
        }
      }
    }

    return output;
  };

  const fitChildBlocks = (
    nodes: readonly Descendant[],
    parentType: string,
    depth: number
  ): Descendant[] => {
    if (depth >= MAX_FIT_DEPTH) {
      const text = nodes.map(safeCommentNodeString).join('');
      return text.length > 0 ? [makeDefaultBlock([{ text }])] : [];
    }

    const children: Descendant[] = [];
    for (const node of nodes) {
      if (isTextNode(node)) {
        children.push(sanitizeLeaf(node, parentType));
        continue;
      }
      if (!isElementNode(node)) continue;

      if (
        targetSchema.element(node.type) !== undefined &&
        targetSchema.allowsElementType(parentType, node.type)
      ) {
        const props = sanitizeElementProps(node, node.type);
        if (props !== null) {
          const nested = targetSchema.isVoid(node)
            ? [{ text: '' }]
            : targetSchema.isInline(node)
              ? collectInlineChildren(node.children, node.type, depth + 1)
              : isContainerElement(node)
                ? fitChildBlocks(node.children, node.type, depth + 1)
                : collectInlineChildren(node.children, node.type, depth + 1);
          children.push({
            ...props,
            children: nested.length > 0 ? nested : [{ text: '' }],
            type: node.type,
          });
          continue;
        }
      }

      if (targetSchema.allowsElementType(parentType, defaultSpec.type)) {
        if (isContainerElement(node)) {
          children.push(
            ...fitChildBlocks(node.children, parentType, depth + 1)
          );
        } else if (isKnownForeignVoid(node)) {
          const projected = projectForeignVoidText(node);
          children.push(
            makeDefaultBlock(
              projected.length > 0
                ? [{ text: projected }]
                : collectInlineChildren(
                    node.children,
                    defaultSpec.type,
                    depth + 1
                  )
            )
          );
        } else {
          const inline = collectInlineChildren(
            node.children,
            defaultSpec.type,
            depth + 1
          );
          const hasText = inline.some(
            (child) => safeCommentNodeString(child).length > 0
          );
          const projected = hasText
            ? inline
            : (() => {
                const text = projectForeignVoidText(node);
                return text.length > 0 ? [{ text }] : inline;
              })();
          children.push(makeDefaultBlock(projected));
        }
      } else {
        children.push(...collectInlineChildren([node], parentType, depth + 1));
      }
    }

    return children;
  };

  const fitRootBlocks = (
    nodes: readonly Descendant[],
    blocks: ElementNode[],
    depth: number
  ): void => {
    if (depth >= MAX_FIT_DEPTH) {
      const text = nodes.map(safeCommentNodeString).join('');
      if (text.length > 0) {
        blocks.push(makeDefaultBlock([{ text }]));
      }
      return;
    }

    let inlineRun: Descendant[] = [];
    const flushInlineRun = () => {
      if (inlineRun.length === 0) return;
      blocks.push(makeDefaultBlock(inlineRun));
      inlineRun = [];
    };

    for (const node of nodes) {
      if (isTextNode(node)) {
        inlineRun.push(sanitizeLeaf(node, defaultSpec.type));
        continue;
      }
      if (!isElementNode(node)) continue;

      if (isKnownInline(node)) {
        inlineRun.push(
          ...collectInlineChildren([node], defaultSpec.type, depth + 1)
        );
        continue;
      }

      flushInlineRun();

      if (
        targetSchema.element(node.type) !== undefined &&
        !targetSchema.isInline(node)
      ) {
        const props = sanitizeElementProps(node, node.type);
        if (props !== null) {
          const fittedChildren = targetSchema.isVoid(node)
            ? [{ text: '' }]
            : isContainerElement(node)
              ? fitChildBlocks(node.children, node.type, depth + 1)
              : collectInlineChildren(node.children, node.type, depth + 1);
          if (fittedChildren.length > 0) {
            const candidate: ElementNode = {
              ...props,
              children: fittedChildren,
              type: node.type,
            };
            if (canPlaceRootCandidate(candidate)) {
              blocks.push(candidate);
              continue;
            }
          }
        }
      }

      if (isContainerElement(node)) {
        fitRootBlocks(node.children, blocks, depth + 1);
        continue;
      }

      if (isKnownForeignVoid(node)) {
        const projected = projectForeignVoidText(node);
        if (projected.length > 0) {
          blocks.push(makeDefaultBlock([{ text: projected }]));
          continue;
        }
      }

      const inline = collectInlineChildren(
        node.children,
        defaultSpec.type,
        depth + 1
      );
      if (inline.some((child) => safeCommentNodeString(child).length > 0)) {
        blocks.push(makeDefaultBlock(inline));
      } else {
        const projected = projectForeignVoidText(node);
        blocks.push(
          makeDefaultBlock(
            projected.length > 0
              ? [{ text: projected }]
              : inline.length > 0
                ? inline
                : [{ text: '' }]
          )
        );
      }
    }

    flushInlineRun();
  };

  const fitted: ElementNode[] = [];
  fitRootBlocks(Array.isArray(body) ? body : [], fitted, 0);
  const candidate: CommentBodyValue =
    fitted.length > 0 ? fitted : [makeDefaultBlock([{ text: '' }])];

  try {
    return targetSchema.assertDocument({ children: candidate }).children;
  } catch {
    const plainBlocks: CommentBodyValue = candidate.map((block) =>
      makeDefaultBlock([{ text: safeCommentNodeString(block) }])
    );
    try {
      return targetSchema.assertDocument({ children: plainBlocks }).children;
    } catch {
      const plainText = (Array.isArray(body) ? body : [])
        .map(safeCommentNodeString)
        .join('\n');
      return [makeDefaultBlock([{ text: plainText }])];
    }
  }
}

/** Extracts plain newline-joined text from a comment body string or node array. */
export function getCommentBodyText(body: string | readonly unknown[]): string {
  if (typeof body === 'string') return body;
  return body
    .map((node) => {
      if (!node || typeof node !== 'object') return '';
      if ('children' in node && Array.isArray((node as ElementNode).children)) {
        return getPlainText([node as Descendant]);
      }
      if (
        'text' in node &&
        typeof (node as { text?: unknown }).text === 'string'
      ) {
        return (node as { text: string }).text;
      }
      return '';
    })
    .join('\n');
}

/** Type guard checking whether a comment body consists of non-empty plain paragraphs. */
export function isPlainCommentBody(body: unknown): body is CommentBodyValue {
  if (!Array.isArray(body) || body.length === 0) return false;
  return (
    body.every(
      (node) =>
        isElementNode(node) &&
        node.type === 'paragraph' &&
        node.children.length > 0 &&
        node.children.every((child) => isTextNode(child))
    ) && getCommentBodyText(body).trim().length > 0
  );
}

/** Parses a low-level CommentMutationRequest into a typed CommentCommand. */
export function parseCommentCommand(
  request: CommentMutationRequest
): CommentCommand | null {
  const { operation, previous, proposed } = request;
  switch (operation) {
    case 'createThread': {
      if (!proposed || previous) return null;
      if (proposed.target.type === 'range' && !request.anchor) return null;
      return { anchor: request.anchor, kind: 'create', thread: proposed };
    }
    case 'reply': {
      if (!previous || !proposed) return null;
      const beforeIds = new Set(previous.messages.map((m) => m.id));
      const added = proposed.messages.filter((m) => !beforeIds.has(m.id));
      return added.length === 1 ? { kind: 'reply', message: added[0] } : null;
    }
    case 'edit': {
      if (!previous || !proposed) return null;
      const prevById = new Map(previous.messages.map((m) => [m.id, m]));
      for (const nextMsg of proposed.messages) {
        const prevMsg = prevById.get(nextMsg.id);
        if (prevMsg && JSON.stringify(prevMsg) !== JSON.stringify(nextMsg)) {
          return { kind: 'edit', message: nextMsg, previous: prevMsg };
        }
      }
      return null;
    }
    case 'resolve':
    case 'reopen': {
      return previous && proposed ? { kind: operation, previous } : null;
    }
    case 'removeMessage': {
      if (!previous) return null;
      if (!proposed) return { kind: 'removeThread', previous };
      const afterIds = new Set(proposed.messages.map((m) => m.id));
      const removed = previous.messages.filter((m) => !afterIds.has(m.id));
      return removed.length === 1
        ? { kind: 'removeMessage', previous: removed[0] }
        : null;
    }
    case 'removeThread': {
      return previous && !proposed ? { kind: 'removeThread', previous } : null;
    }
    case 'setData': {
      if (!previous || !proposed) return null;
      if (
        JSON.stringify(previous.data ?? null) !==
        JSON.stringify(proposed.data ?? null)
      ) {
        return { data: proposed.data, kind: 'setThreadData', previous };
      }
      for (let i = 0; i < previous.messages.length; i += 1) {
        const prevMsg = previous.messages[i];
        const nextMsg = proposed.messages[i];
        if (
          prevMsg &&
          nextMsg &&
          JSON.stringify(prevMsg.data ?? null) !==
            JSON.stringify(nextMsg.data ?? null)
        ) {
          return {
            data: nextMsg.data,
            kind: 'setMessageData',
            previous: prevMsg,
          };
        }
      }
      return null;
    }
    default: {
      return null;
    }
  }
}

function rejectComment(code: string, reason?: string): CommentCommandDecision {
  return reason !== undefined
    ? { code, ok: false, reason }
    : { code, ok: false };
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isSameCommentMessage(a: CommentMessage, b: CommentMessage): boolean {
  return (
    a.id === b.id &&
    a.userId === b.userId &&
    a.createdAt === b.createdAt &&
    a.editedAt === b.editedAt &&
    sameValue(a.body, b.body)
  );
}

function isSameCommentThread(a: CommentThread, b: CommentThread): boolean {
  return (
    a.id === b.id &&
    a.userId === b.userId &&
    a.createdAt === b.createdAt &&
    sameValue(a.resolution, b.resolution) &&
    sameValue(a.target, b.target) &&
    a.messages.length === b.messages.length &&
    a.messages.every((msg, idx) => isSameCommentMessage(msg, b.messages[idx]))
  );
}

function isSelfReactionOnlyDiff(
  prevData: CommentData | undefined,
  nextData: CommentData | undefined,
  actorId: string
): boolean {
  const prevObj = isPlainRecord(prevData) ? prevData : {};
  const nextObj = isPlainRecord(nextData) ? nextData : {};
  for (const key of new Set([
    ...Object.keys(prevObj),
    ...Object.keys(nextObj),
  ])) {
    if (key !== 'reactions' && !sameValue(prevObj[key], nextObj[key])) {
      return false;
    }
  }
  const prevReactions = isPlainRecord(prevObj.reactions)
    ? prevObj.reactions
    : {};
  const nextReactions = isPlainRecord(nextObj.reactions)
    ? nextObj.reactions
    : {};
  for (const emoji of new Set([
    ...Object.keys(prevReactions),
    ...Object.keys(nextReactions),
  ])) {
    const prevList = Array.isArray(prevReactions[emoji])
      ? (prevReactions[emoji] as unknown[])
      : [];
    const nextList = Array.isArray(nextReactions[emoji])
      ? (nextReactions[emoji] as unknown[])
      : [];
    if (
      !prevList.every((v) => typeof v === 'string') ||
      !nextList.every((v) => typeof v === 'string') ||
      !sameValue(
        prevList.filter((u) => u !== actorId),
        nextList.filter((u) => u !== actorId)
      )
    ) {
      return false;
    }
  }
  return true;
}

/** Evaluates actor permissions and validity rules for a parsed comment command. */
export function decideCommentCommand(
  command: CommentCommand,
  context?: CommentCommandContext
): CommentCommandDecision {
  if (!context) {
    return rejectComment(
      'missing-context',
      'Command authorization context is required'
    );
  }
  const {
    actorId,
    canCreateMessage,
    canSpeakFor,
    canWrite,
    current,
    isOwner,
    isValidBody = isPlainCommentBody,
  } = context;
  if (!actorId || typeof actorId !== 'string' || !canWrite) {
    return rejectComment('forbidden');
  }

  const speaksFor = (thread: CommentThread, message: CommentMessage): boolean =>
    message.userId === actorId ||
    Boolean(canSpeakFor?.(thread, message, actorId));

  const getStored = (id: string) => current?.messages.find((m) => m.id === id);
  const canAuthor = (
    msg: CommentMessage,
    info: { kind: 'create' | 'reply'; thread?: CommentThread }
  ) =>
    msg.userId === actorId || Boolean(canCreateMessage?.(msg, actorId, info));

  switch (command.kind) {
    case 'create': {
      const { thread } = command;
      if (current) return rejectComment('thread-exists');
      const first = thread.messages[0];
      return !first ||
        thread.messages.length !== 1 ||
        first.userId !== thread.userId ||
        !canAuthor(first, { kind: 'create', thread }) ||
        !isValidBody(first.body)
        ? rejectComment('invalid')
        : { ok: true };
    }
    case 'reply': {
      if (!current) return rejectComment('thread-missing');
      if (current.resolution) return rejectComment('thread-resolved');
      if (current.messages.some((m) => m.id === command.message.id)) {
        return rejectComment('message-exists');
      }
      return !canAuthor(command.message, { kind: 'reply', thread: current }) ||
        !isValidBody(command.message.body)
        ? rejectComment('invalid')
        : { ok: true };
    }
    case 'edit': {
      const stored = getStored(command.previous.id);
      if (!current || !stored) return rejectComment('message-missing');
      if (!speaksFor(current, stored)) return rejectComment('forbidden');
      if (!isSameCommentMessage(stored, command.previous)) {
        return rejectComment('stale');
      }
      return isValidBody(command.message.body)
        ? { ok: true }
        : rejectComment('invalid');
    }
    case 'resolve':
    case 'reopen': {
      if (!current) return rejectComment('thread-missing');
      return (current.resolution === null) !==
        (command.previous.resolution === null)
        ? rejectComment('stale')
        : { ok: true };
    }
    case 'removeMessage': {
      const stored = getStored(command.previous.id);
      if (!current || !stored) return rejectComment('message-missing');
      if (!(speaksFor(current, stored) || isOwner)) {
        return rejectComment('forbidden');
      }
      return !isSameCommentMessage(stored, command.previous) ||
        current.messages.length < 2
        ? rejectComment('stale')
        : { ok: true };
    }
    case 'removeThread': {
      if (!current) return rejectComment('thread-missing');
      const first = current.messages[0];
      const isLastAuthor =
        current.messages.length === 1 && first?.userId === actorId;
      if (
        current.userId !== actorId &&
        !(first && canSpeakFor?.(current, first, actorId)) &&
        !isLastAuthor &&
        !isOwner
      ) {
        return rejectComment('forbidden');
      }
      return isSameCommentThread(current, command.previous)
        ? { ok: true }
        : rejectComment('stale');
    }
    case 'setMessageData': {
      const stored = getStored(command.previous.id);
      if (!current || !stored) return rejectComment('message-missing');
      if (command.data !== undefined && !isPlainRecord(command.data)) {
        return rejectComment('invalid');
      }
      if (
        !speaksFor(current, stored) &&
        !isSelfReactionOnlyDiff(command.previous.data, command.data, actorId)
      ) {
        return rejectComment('forbidden');
      }
      if (
        !isSameCommentMessage(stored, command.previous) ||
        !sameValue(stored.data ?? null, command.previous.data ?? null)
      ) {
        return rejectComment('stale');
      }
      return { ok: true };
    }
    case 'setThreadData': {
      if (!current) return rejectComment('thread-missing');
      if (command.data !== undefined && !isPlainRecord(command.data)) {
        return rejectComment('invalid');
      }
      const first = current.messages[0];
      if (
        current.userId !== actorId &&
        !(first && canSpeakFor?.(current, first, actorId))
      ) {
        return rejectComment('forbidden');
      }
      if (!sameValue(current.data ?? null, command.previous.data ?? null)) {
        return rejectComment('stale');
      }
      return { ok: true };
    }
    default: {
      return rejectComment('invalid');
    }
  }
}
