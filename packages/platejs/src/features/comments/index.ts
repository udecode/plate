import {
  cloneValue,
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
  type SessionHost,
  subscribeEditorViewState,
  type TextNode,
  type Transaction,
} from '../../core';
import {
  EDITOR_INTERNALS,
  getRawDocumentValue,
  getRawSession,
} from '../../core/commit-pipeline';
import { countWork } from '../../core/ports';
import { EDITOR_PRESENTATIONS } from '../../core/presentation-bindings';
import { mapPoint } from '../../core/steps';
import { registerCollabHistory } from '../../history/rebase';
import {
  buildCommentRootStream,
  encodeCommentAnchorFromStream,
  resolveCommentAnchor,
} from '../../interchange/comment-anchor.internal';
import { fnv1a64Hex } from '../../lens/sensitivity';

function snapshotComment<T>(value: T): T {
  if (!isPlainJsonValue(value)) {
    throw new Error('Comments must contain JSON data');
  }
  const freeze = (item: unknown): void => {
    if (!item || typeof item !== 'object') return;
    for (const child of Object.values(item)) freeze(child);
    Object.freeze(item);
  };
  const result = cloneValue(value);
  freeze(result);
  return result;
}

export * from './sync';

const streams = new WeakMap<
  readonly Descendant[],
  WeakMap<Editor['read']['schema'], ReturnType<typeof buildCommentRootStream>>
>();
function readStream(editor: Editor, root?: string) {
  return streamForNodes(getRootNodes(editor, root), editor.read.schema);
}
function storedStream(editor: Editor, root?: string) {
  const value = getRawDocumentValue(editor);
  return streamForNodes(
    root && root !== 'main'
      ? value.roots && Object.hasOwn(value.roots, root)
        ? (value.roots[root] ?? [])
        : []
      : value.children,
    editor.read.schema
  );
}
function streamForNodes(
  nodes: readonly Descendant[],
  schema: Editor['read']['schema']
) {
  let cache = streams.get(nodes);
  if (!cache) {
    cache = new WeakMap();
    streams.set(nodes, cache);
  }
  let stream = cache.get(schema);
  if (!stream) {
    stream = buildCommentRootStream(nodes, schema);
    cache.set(schema, stream);
  }
  return stream;
}
const revisions = new WeakMap<
  Editor['read'],
  { revision: number; fingerprint: string }
>();
function commentRevision(editor: Editor) {
  const revision = editor.read.revision();
  const cached = revisions.get(editor.read);
  if (cached?.revision === revision) return cached.fingerprint;
  const { children, roots } = getRawDocumentValue(editor);
  const fingerprint = `doc:${fnv1a64Hex(JSON.stringify({ children, roots }))}`;
  revisions.set(editor.read, { revision, fingerprint });
  return fingerprint;
}
function snapshotThread(thread: CommentThread) {
  const clean = <T extends { readonly data?: CommentData }>(record: T) => {
    if (record.data != null || !Object.hasOwn(record, 'data')) return record;
    const result = { ...record };
    Reflect.deleteProperty(result, 'data');
    return result;
  };
  return snapshotComment({
    ...clean(thread),
    messages: thread.messages.map(clean),
  });
}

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
  return cloneValue(body);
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
  return editor.read.children(root ?? 'main');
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
    Array.isArray(rec.messages) &&
    isValidCommentTarget(rec.target)
  );
}

function isRootLocked(editor: Editor, root?: string): boolean {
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

function findCommentElement(
  nodes: readonly Descendant[],
  id: string,
  base: Path = []
): readonly [ElementNode, Path] | null {
  for (const [index, node] of nodes.entries()) {
    if (!isElementNode(node)) continue;
    const path = [...base, index];
    if (node.id === id) return [node, path];
    const nested = findCommentElement(node.children, id, path);
    if (nested) return nested;
  }
  return null;
}

interface ObservedRange {
  handle: { release: () => void; resolve: (editor: Editor) => Range | null };
  observers: number;
  preview?: unknown;
  revision?: number;
  resolved?: Range | null;
}

const observations = new WeakMap<
  Editor,
  WeakMap<CommentAnchor, ObservedRange>
>();

function commentRangeInView(
  editor: Editor,
  stored: CommentAnchor
): Range | null {
  const preview = readAuthoredChangeBridge(editor)?.view?.()?.preview;
  const observed = preview
    ? observations.get(getRootEditor(editor))?.get(stored)
    : undefined;
  if (observed) {
    const owner = getRootEditor(editor);
    const revision = owner.read.revision();
    if (observed.revision !== revision || observed.preview !== preview) {
      observed.preview = preview;
      observed.revision = revision;
      try {
        observed.resolved = observed.handle.resolve(owner);
      } catch (error) {
        console.error('Comment thread preview resolution failed', error);
      }
    }
    if (observed.resolved) {
      const current = encodeCommentAnchorFromStream(
        storedStream(owner, stored.root),
        observed.resolved,
        { root: stored.root }
      );
      if (current?.quote.exact === stored.quote.exact) {
        return resolveRangeInView(editor, current);
      }
    }
  }
  return resolveRangeInView(editor, stored);
}

function resolveRangeInView(
  editor: Editor,
  original: CommentAnchor
): Range | null {
  let stored = original;
  const root = toDocRoot(stored.root);
  const stream = readStream(editor, root);
  const owner = getRootEditor(editor);
  const raw = storedStream(owner, root);
  const sameBlock = stream.blocksById.get(stored.start.elementId)?.[0];
  const documentView = EDITOR_INTERNALS.get(editor)
    ?.getViewScopeChain?.()
    .some((s) => s.rawOptions?.document);
  if (
    documentView &&
    sameBlock &&
    stored.start.elementId === stored.end.elementId &&
    stored.quote.exact.includes('\uFFFC') &&
    sameBlock.text.length >= stored.end.offset
  ) {
    const exact = sameBlock.text.slice(stored.start.offset, stored.end.offset);
    if (exact.length !== stored.quote.exact.length) return null;
    stored = { ...stored, quote: { ...stored.quote, exact } };
  }
  const repaired =
    stream !== raw && sameBlock && !sameBlock.text.includes(stored.quote.exact)
      ? recoverCommentQuote(stream, stored)
      : null;
  const resolved = resolveCommentAnchor(stream, repaired ?? stored, {
    root,
    currentRevision:
      stream === raw ||
      (!readAuthoredChangeBridge(editor)?.view?.()?.preview &&
        !EDITOR_INTERNALS.get(editor)
          ?.getViewScopeChain?.()
          .some((s) => s.lens))
        ? commentRevision(owner)
        : undefined,
  });
  if (resolved) return resolved.range;
  if (stream === raw || !readAuthoredChangeBridge(editor)?.view?.()?.preview) {
    return null;
  }
  const from = raw.blocksById.get(stored.start.elementId)?.[0];
  const to = raw.blocksById.get(stored.end.elementId)?.[0];
  if (!from || !to) return null;
  const visible = raw.blocks.filter(
    (block) =>
      block.streamStart >= from.streamStart &&
      block.streamEnd <= to.streamEnd &&
      block.elementId &&
      stream.blocksById.has(block.elementId)
  );
  const first = visible[0];
  const last = visible.at(-1);
  if (!first?.elementId || !last?.elementId) return null;
  const head = stream.blocksById.get(first.elementId)?.[0];
  const tail = stream.blocksById.get(last.elementId)?.[0];
  if (!head || !tail) return null;
  const at = (
    block: typeof head,
    offset: number,
    end: boolean
  ): Point | null => {
    const segment = block.segments.find(
      (seg) =>
        offset >= seg.localStart &&
        (offset < seg.localEnd || (end && offset === seg.localEnd))
    );
    return segment
      ? {
          path: segment.path,
          offset: offset - segment.localStart,
          ...(root ? { root } : {}),
        }
      : null;
  };
  if (head === tail && from === to) {
    const index = head.text.indexOf(stored.quote.exact);
    if (index === -1 || index !== head.text.lastIndexOf(stored.quote.exact)) {
      return null;
    }
    const anchor = at(head, index, false);
    const focus = at(head, index + stored.quote.exact.length, true);
    return anchor && focus ? { anchor, focus } : null;
  }
  const anchor = at(head, from === first ? stored.start.offset : 0, false);
  const focus = at(
    tail,
    to === last ? stored.end.offset : tail.text.length,
    true
  );
  return anchor && focus ? { anchor, focus } : null;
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
type AttachmentChange = CommentChange & {
  readonly reason: 'editor' | 'comments';
  readonly nodeKeys: readonly NodeKey[];
};
interface SessionCommentsState {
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

const presentations = new WeakMap<
  object,
  { ids: readonly string[]; listeners: Set<() => void> }
>();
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

// A message is a separate record so concurrent replies never overwrite the conversation.
function deleteSharedThread(tx: Transaction, id: string) {
  const prior = tx.records.get('comments', id);
  if (typeof prior?.generation === 'string') {
    for (const [key, row] of tx.records.entries('commentMessages')) {
      if (row?.threadId !== id || row.generation !== prior.generation) continue;
      tx.deleteRecord('commentMessages', key);
      if (tx.records.has('commentMessageData', key)) {
        tx.deleteRecord('commentMessageData', key);
      }
    }
  }
  tx.deleteRecord('comments', id);
}

function storeSharedThread(
  tx: Transaction,
  thread: CommentThread,
  anchor?: CommentAnchor
) {
  const { id, messages, resolution, ...properties } = thread;
  const prior = tx.records.get('comments', id);
  const generation =
    typeof prior?.generation === 'string'
      ? prior.generation
      : crypto.randomUUID();
  Reflect.deleteProperty(properties, 'body');
  const next = {
    ...properties,
    id,
    generation,
    ...(anchor ? { anchor } : {}),
    ...(resolution ? { resolution } : {}),
  };
  if (!sameValue(prior, next)) tx.setRecord('comments', id, next);
  const retained = new Set<string>();
  let nextOrder = 0;
  for (const message of messages) {
    const key = JSON.stringify([generation, message.id]);
    retained.add(key);
    const { data, ...content } = message;
    const previous = tx.records.get('commentMessages', key);
    const order =
      typeof previous?.order === 'number' ? previous.order : nextOrder;
    nextOrder = Math.max(nextOrder, order + 1);
    const row = { threadId: id, generation, order, message: content };
    if (!sameValue(previous, row)) {
      tx.setRecord('commentMessages', key, row);
    }
    const previousData = tx.records.get('commentMessageData', key);
    if (data && !sameValue(previousData, data)) {
      tx.setRecord('commentMessageData', key, data);
    }
    if (!data && previousData) tx.deleteRecord('commentMessageData', key);
  }
  for (const [key, row] of tx.records.entries('commentMessages')) {
    if (
      row?.generation === generation &&
      row?.threadId === id &&
      !retained.has(key)
    ) {
      tx.deleteRecord('commentMessages', key);
      if (tx.records.has('commentMessageData', key)) {
        tx.deleteRecord('commentMessageData', key);
      }
    }
  }
}

type MessageRow = {
  key: string;
  order: number;
  message: Record<string, unknown>;
};
const sharedComments = new WeakMap<
  object,
  {
    messages: Map<string, MessageRow[]>;
    threads: WeakMap<object, CommentThread>;
  }
>();

function readSharedThread(
  editor: Editor,
  raw: unknown
): CommentThread | undefined {
  if (isValidCommentThread(raw)) return raw;
  if (
    !isPlainRecord(raw) ||
    typeof raw.generation !== 'string' ||
    typeof raw.id !== 'string'
  ) {
    return undefined;
  }
  const records = editor.read.records();
  let index = sharedComments.get(records);
  if (!index) {
    const messages = new Map<string, MessageRow[]>();
    for (const [key, row] of Object.entries(records.commentMessages ?? {})) {
      if (
        !isPlainRecord(row) ||
        typeof row.threadId !== 'string' ||
        typeof row.generation !== 'string' ||
        !isPlainRecord(row.message) ||
        typeof row.order !== 'number'
      ) {
        continue;
      }
      const data = records.commentMessageData?.[key];
      const group = JSON.stringify([row.threadId, row.generation]);
      const rows = messages.get(group) ?? [];
      rows.push({
        key,
        order: row.order,
        message: { ...row.message, ...(data ? { data } : {}) },
      });
      messages.set(group, rows);
    }
    index = { messages, threads: new WeakMap() };
    sharedComments.set(records, index);
  }
  const cached = index.threads.get(raw);
  if (cached) return cached;
  const { generation, ...thread } = raw;
  const rows = index.messages.get(JSON.stringify([thread.id, generation]));
  if (!rows) return undefined;
  rows.sort(
    (a, b) => a.order - b.order || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)
  );
  const result = {
    ...thread,
    resolution: thread.resolution ?? null,
    messages: rows.map((row) => row.message),
  };
  if (!isAdmissibleInitialThread(result)) return undefined;
  const snapshot = snapshotThread({
    ...result,
    body: getCommentBodyText(result.messages[0].body),
  });
  index.threads.set(raw, snapshot);
  return snapshot;
}

function recoverCommentQuote(
  stream: ReturnType<typeof readStream>,
  anchor: CommentAnchor
) {
  const { root } = anchor;
  const resolved = resolveCommentAnchor(stream, anchor, {
    root,
    allowTier3: false,
  });
  if (resolved) {
    return encodeCommentAnchorFromStream(stream, resolved.range, { root });
  }
  const fallback = () => {
    const match = resolveCommentAnchor(stream, anchor, { root });
    return (
      match && encodeCommentAnchorFromStream(stream, match.range, { root })
    );
  };
  if (anchor.start.elementId !== anchor.end.elementId) return fallback();
  const { exact, prefix = '', suffix = '' } = anchor.quote;
  if (exact.length < 4 || !(prefix || suffix)) return fallback();
  const before = prefix.split('\n').at(-1) ?? '';
  const after = suffix.split('\n')[0];
  let candidate: CommentAnchor | null = null;
  for (const block of stream.blocks) {
    if (!block.elementId || !block.text.startsWith(before)) continue;
    let end = block.text.length - after.length;
    if (!block.text.endsWith(after)) {
      // Snapshot rollback can remove later text as well as an edit inside the quote.
      if (block.elementId !== anchor.start.elementId) continue;
      const word = after.match(/^\s*\S+/u)?.[0];
      if (!word) continue;
      end = block.text.indexOf(word, before.length);
      if (end < 0 || block.text.lastIndexOf(word) !== end) continue;
    }
    const edited = block.text.slice(before.length, end);
    let common = 0;
    while (
      common < edited.length &&
      common < exact.length &&
      exact[common] === edited[common]
    ) {
      common += 1;
    }
    let tail = 0;
    while (
      tail + common < Math.min(edited.length, exact.length) &&
      exact.at(-1 - tail) === edited.at(-1 - tail)
    ) {
      tail += 1;
    }
    if (
      Math.max(edited.length, exact.length) - common - tail >
      Math.ceil(exact.length / 4)
    ) {
      continue;
    }
    if (candidate && block.elementId !== anchor.start.elementId) {
      return fallback();
    }
    candidate = {
      start: { elementId: block.elementId, offset: before.length },
      end: {
        elementId: block.elementId,
        offset: before.length + edited.length,
      },
      quote: { ...anchor.quote, exact: edited },
      ...(root ? { root } : {}),
    };
    if (block.elementId === anchor.start.elementId) return candidate;
  }
  return candidate ?? fallback();
}

function refreshSharedCommentAnchors({
  editor,
  tx,
}: {
  editor: Editor;
  tx: Transaction;
}) {
  const doc = tx.getValue();
  const records = doc.records?.comments;
  if (!records || tx.tags.has?.('collaboration') || tx.tags.has?.('historic')) {
    return;
  }
  const { steps } = tx;
  if (
    !steps.length ||
    steps.some(
      (step) => step.kind === 'recordOp' && step.collection === 'comments'
    )
  ) {
    return;
  }
  const splices = steps.filter((step) => step.kind === 'spliceText');
  const structural = steps.some(
    (step) => step.kind === 'spliceChildren' || step.kind === 'moveNode'
  );
  if (!splices.length && !structural) return;
  for (const [id, record] of Object.entries(records)) {
    if (!isPlainRecord(record) || !isValidCommentAnchor(record.anchor)) {
      continue;
    }
    const { anchor } = record;
    const root = toDocRoot(anchor.root);
    const nodes = tx.children(root);
    let next: CommentAnchor | null = null;
    if (structural) {
      next = recoverCommentQuote(
        streamForNodes(nodes, editor.read.schema),
        anchor
      );
    } else if (anchor.start.elementId === anchor.end.elementId) {
      let start = anchor.start.offset;
      let end = anchor.end.offset;
      let { exact } = anchor.quote;
      for (const step of splices) {
        if (toDocRoot(step.root) !== root) continue;
        const top = nodes[step.path[0]];
        if (!isElementNode(top)) continue;
        const block = streamForNodes([top], editor.read.schema).blocksById.get(
          anchor.start.elementId
        )?.[0];
        const segment = block?.segments.find((item) =>
          pathEquals(item.path, [0, ...step.path.slice(1)])
        );
        if (!segment) continue;
        const at = segment.localStart + step.offset;
        const delta = step.insert.length - step.removed.length;
        if (
          at <= start &&
          at + step.removed.length >= end &&
          step.removed.length
        ) {
          exact = '';
          break;
        }
        if (at + step.removed.length <= start) {
          start += delta;
          end += delta;
        } else if (at >= start && at < end && at + step.removed.length <= end) {
          exact =
            exact.slice(0, at - start) +
            step.insert +
            exact.slice(at - start + step.removed.length);
          end += delta;
        }
      }
      if (
        exact &&
        (start !== anchor.start.offset ||
          end !== anchor.end.offset ||
          exact !== anchor.quote.exact)
      ) {
        next = {
          start: { ...anchor.start, offset: start },
          end: { ...anchor.end, offset: end },
          quote: { ...anchor.quote, exact },
          ...(root ? { root } : {}),
        };
      }
    }
    if (
      !next &&
      splices.some(
        (step) => step.removed.length > 0 && toDocRoot(step.root) === root
      )
    ) {
      const stream = streamForNodes(nodes, editor.read.schema);
      next = recoverCommentQuote(stream, anchor);
    }
    if (next && !sameValue(anchor, next)) {
      tx.records.patch('comments', id, { set: { anchor: next } });
    }
  }
}

const COMMENTS_HISTORY_CAPABILITY_ID =
  /*#__PURE__*/
  Symbol.for('platejs.comments.history');

/**
 * Comments plugin storing threads in DocumentSession.records['comments']
 * and attaching Lane 2 DOM semantic attribute spans (`comment_<id>` -> `[data-comment-id]`).
 */
export const CommentsPlugin = definePlugin({
  capabilities: [
    {
      createSessionState: (host: SessionHost) => {
        registerCollabHistory(host);
        return { state: null };
      },
      hookMask: 0,
      id: COMMENTS_HISTORY_CAPABILITY_ID,
    },
  ],
  activate: ({ editor, onCleanup }) => {
    const session = getRawSession(editor as Editor);
    (onCleanup as (cleanup: () => void) => void)(() => {
      SHARED_COMMENT_SESSION_STATES.delete(session);
    });
  },
  on: {
    // Views read decorations during commit delivery, so their anchors must already be mapped.
    commit: ({ editor, commit }: { editor: Editor; commit: Commit }) => {
      const rootEd = getRootEditor(editor);
      const session = getRawSession(rootEd);
      let st = SHARED_COMMENT_SESSION_STATES.get(session);
      if (!st) {
        rootEd.plugin({ key: 'comments' });
        st = SHARED_COMMENT_SESSION_STATES.get(session);
      }
      st?.onCommit?.(commit);
    },
  },
  api: ({ editor, options, state }) => {
    const ed = editor;
    const rootEd = getRootEditor(ed);
    const documentView = Boolean(
      (ed as Editor & { options?: { document?: unknown } }).options?.document
    );
    const resolvedOptions = options ?? {};
    const scope = EDITOR_INTERNALS.get(ed)?.getViewScopeChain?.();
    const hasLens = scope?.some((entry) => Boolean(entry.rawOptions?.lens));
    const visibleAnchor = (anchor: CommentAnchor | undefined) => {
      if (!hasLens || !anchor) return true;
      const { blocksById } = readStream(ed, anchor.root);
      return (
        blocksById.has(anchor.start.elementId) &&
        blocksById.has(anchor.end.elementId)
      );
    };
    const visibleThread = (thread: CommentThread) =>
      !hasLens ||
      visibleAnchor(
        getSessionState().localAnchors.get(thread.id) ??
          (thread as CommentThread & { anchor?: CommentAnchor }).anchor
      );
    const owner = documentView
      ? ed
      : (EDITOR_PRESENTATIONS.get(ed) ?? scope?.[0] ?? ed);
    const presentation = presentations.get(owner) ?? {
      ids: [],
      listeners: new Set<() => void>(),
    };
    presentations.set(owner, presentation);
    const activeListeners = presentation.listeners;

    const getSessionState = (): SessionCommentsState => {
      const session = getRawSession(rootEd);
      let st = SHARED_COMMENT_SESSION_STATES.get(session);
      if (!st) {
        st = {
          mutations: new Map(),
          notifiedThreads: new Map(),
          notifiedAnchors: new Map(),

          anchorListeners: new Set(),
          anchorRedoStack: [],
          anchorUndoStack: [],
          attachmentListeners: new Set(),
          carriedCutThreadIds: new Set(),
          commitUnsub: null,
          deletedRecordIds: new Set(),
          inFlight: new Map(),
          tombstones: new Map(),
          lastHandledCommit: null,
          lastNotifiedSnapshot: null,
          lastSnapshot: null,
          loadIssues: [],
          localAnchors: new Map(),
          lastEncoded: new WeakMap(),
          unresolved: new WeakSet(),
          localThreads: new Map(),
          messageSeq: 0,
          mutationSeq: 0,
          onCommit: null,
          pendingComment: null,
          pendingRangeState: null,
          pendingSeq: 0,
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

    const dispatch = <T>(
      listeners: Set<(change: T) => void>,
      change: T,
      phase = 'snapshot-listener'
    ) => {
      for (const listener of [...listeners]) {
        if (
          !listeners.has(listener) ||
          EDITOR_INTERNALS.get(rootEd)?.isDestroyed()
        ) {
          continue;
        }
        try {
          listener(change);
        } catch (error) {
          try {
            EDITOR_INTERNALS.get(rootEd)
              ?.getRawSession()
              .getActiveHost()
              ?.reportError?.({ cause: error, phase, pluginName: 'comments' });
          } catch {
            /* Continue notifying the remaining listeners. */
          }
        }
      }
    };
    const notifyActive = () => {
      dispatch(activeListeners, undefined);
    };
    const pruneActiveId = (threadId: string) => {
      if (!presentation.ids.includes(threadId)) return;
      presentation.ids = Object.freeze(
        presentation.ids.filter((id) => id !== threadId)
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

    const reanchorStoredAnchor = (
      anchor: CommentAnchor,
      allowTier3 = true
    ): CommentAnchor => {
      const stream = storedStream(rootEd, anchor.root);
      const currentRevision = commentRevision(rootEd);
      const resolved = resolveCommentAnchor(stream, anchor, {
        allowTier3,
        currentRevision,
        root: anchor.root,
      });
      if (!resolved) {
        getSessionState().unresolved.add(anchor);
        return anchor;
      }
      getSessionState().unresolved.delete(anchor);
      if (resolved.tier === 1 && anchor.revision) return anchor;
      const next = encodeCommentAnchorFromStream(stream, resolved.range, {
        root: anchor.root,
        revision: currentRevision,
      });
      return !next || sameValue(anchor, next) ? anchor : next;
    };

    // Seed initialComments into local session store without mutating DocumentValue.
    const initialComments =
      resolvedOptions.initialComments ??
      resolvedOptions.initialState?.initialComments ??
      null;
    const hasSharedThreads =
      (resolvedOptions.storage ?? resolvedOptions.initialState?.storage) ===
        'crdt' && rootEd.read.records().comments !== undefined;
    if (
      !hasSharedThreads &&
      initialComments !== null &&
      initialComments !== undefined
    ) {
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
          if (!isPlainJsonValue(row) || !isAdmissibleInitialThread(row)) {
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
          initState.localThreads.set(row.id, snapshotThread(row));
        }
        for (const [anchorId, rawAnchor] of Object.entries(
          initialComments.anchors ?? {}
        )) {
          if (!isValidCommentAnchor(rawAnchor)) {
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
      if (
        EDITOR_INTERNALS.get(rootEd)?.isDestroyed() ||
        !rootEd.kit.pluginsByKey.has('comments')
      ) {
        return [];
      }
      const merged = new Map<string, CommentThread>();
      const col = rootEd.read.records().comments ?? {};
      for (const [id, raw] of Object.entries(col)) {
        if (isSafeObjectKey(id) && !st.deletedRecordIds.has(id)) {
          const thread = readSharedThread(rootEd, raw);
          if (thread) merged.set(id, thread);
        }
      }
      for (const [id, thread] of st.localThreads) {
        if (isValidCommentThread(thread)) merged.set(id, thread);
      }
      return Array.from(merged.values()).filter(visibleThread);
    };

    let documentSnapshot: CommentsSnapshot | undefined;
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
      const pending = documentView ? null : st.pendingComment;
      const prev = documentView ? documentSnapshot : st.lastSnapshot;
      if (
        prev &&
        prev.pending === pending &&
        sameStringList(prev.threadIds, threadIds) &&
        sameStringList(prev.visibleThreadIds, visibleThreadIds) &&
        sameIssuesList(prev.issues, issues)
      ) {
        return prev;
      }
      const nextSnapshot: CommentsSnapshot = Object.freeze({
        issues: Object.freeze(issues),
        pending,
        threadIds: Object.freeze(threadIds),
        visibleThreadIds: Object.freeze(visibleThreadIds),
      });
      if (documentView) documentSnapshot = nextSnapshot;
      else st.lastSnapshot = nextSnapshot;
      return nextSnapshot;
    };

    type NotifyScope = Readonly<{
      reason?: 'editor' | 'comments';
      commit?: Commit;
      anchors?: boolean;
      attachments?: boolean;
      snapshot?: boolean;
      threads?: boolean;
    }>;

    const notifyAll = (opts?: NotifyScope) => {
      const st = getSessionState();
      const ids = new Set<string>();
      if (
        opts?.threads !== false &&
        (st.threadListeners.size || st.attachmentListeners.size)
      ) {
        const next = new Map(listThreads().map((t) => [t.id, t]));
        for (const [id, t] of next) {
          if (!sameValue(t, st.notifiedThreads.get(id))) ids.add(id);
        }
        for (const id of st.notifiedThreads.keys()) {
          if (!next.has(id)) ids.add(id);
        }
        st.notifiedThreads = next;
        if (ids.size) dispatch(st.threadListeners, { ids: [...ids] });
      }
      if (
        opts?.anchors !== false &&
        (opts?.reason !== 'editor' ||
          opts.commit?.steps.some((step) => step.kind === 'spliceChildren'))
      ) {
        dispatch(st.anchorListeners, undefined);
      }
      if (opts?.attachments !== false && st.attachmentListeners.size) {
        const next = new Map(Object.entries(readAnchorsRecord()));
        const changedAttachments = new Set<string>();
        const nodeKeys = new Set<NodeKey>();
        const commit = opts?.commit;
        const changedRoots = new Set(
          commit?.steps.flatMap((step) => {
            if (step.kind === 'moveNode') {
              return [toDocRoot(step.fromRoot), toDocRoot(step.toRoot)];
            }
            if (step.kind === 'spliceText' && !step.removed.length) return [];
            return [toDocRoot('root' in step ? step.root : undefined)];
          })
        );
        for (const [id, anchor] of next) {
          const root = toDocRoot(anchor.root);
          if (
            commit &&
            changedRoots.has(root) &&
            anchor === st.notifiedAnchors.get(id)
          ) {
            const before = root
              ? commit.before.roots && Object.hasOwn(commit.before.roots, root)
                ? (commit.before.roots[root] ?? [])
                : []
              : commit.before.children;
            const prev = streamForNodes(before, rootEd.read.schema);
            const current = storedStream(rootEd, root);
            if (prev !== current) {
              const range = (stream: typeof prev) =>
                resolveCommentAnchor(stream, anchor, {
                  root,
                  allowTier3: false,
                  currentRevision: anchor.revision,
                })?.range;
              if (!sameValue(range(prev), range(current))) {
                ids.add(id);
                changedAttachments.add(id);
              }
            }
          }
          if (!sameValue(anchor, st.notifiedAnchors.get(id))) {
            ids.add(id);
            changedAttachments.add(id);
          }
        }
        for (const id of st.notifiedAnchors.keys()) {
          if (!next.has(id)) {
            ids.add(id);
            changedAttachments.add(id);
          }
        }
        for (const id of ids) {
          const anchor = next.get(id) ?? st.notifiedAnchors.get(id);
          if (!anchor) continue;

          const stream = storedStream(rootEd, anchor.root);
          const first = stream.blocksById.get(anchor.start.elementId)?.[0];
          const last = stream.blocksById.get(anchor.end.elementId)?.[0];
          if (!first || !last) continue;
          for (const block of first === last ? [first] : stream.blocks) {
            if (
              block.streamStart < first.streamStart ||
              block.streamEnd > last.streamEnd
            ) {
              continue;
            }
            for (const leaf of block.segments) {
              const key = rootEd.read.key(leaf.path, anchor.root);
              if (key) nodeKeys.add(String(key));
            }
          }
        }
        st.notifiedAnchors = next;
        if (ids.size || commit?.kitChanged || commit?.docChanged) {
          dispatch(
            st.attachmentListeners,
            {
              reason: opts?.reason ?? 'comments',
              ids: [...(opts?.reason === 'editor' ? changedAttachments : ids)],
              nodeKeys: [...nodeKeys],
            },
            'commit-listener'
          );
        }
      }
      if (opts?.snapshot !== false && st.snapshotListeners.size > 0) {
        const nextSnapshot = computeSnapshot();
        if (nextSnapshot !== st.lastNotifiedSnapshot) {
          st.lastNotifiedSnapshot = nextSnapshot;
          dispatch(st.snapshotListeners, undefined);
        }
      }
    };

    const mapLocalAnchorsForCommit = (
      commit: Commit,
      skipIds?: ReadonlyMap<string, CommentAnchor>
    ): boolean => {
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

      const replacesAll = () => {
        if (
          !hasStructuralStep ||
          !commit.before.children.length ||
          !commit.steps.some(
            (step) =>
              step.kind === 'spliceChildren' &&
              !step.path.length &&
              !step.root &&
              step.insert.length
          )
        ) {
          return false;
        }
        const remaining = new Set(commit.after.children);
        return commit.before.children.every((node) => !remaining.has(node));
      };
      if (
        commit.changed.hasAny('replace') ||
        replacesAll() ||
        commit.tags.includes('collaboration-snapshot')
      ) {
        for (const [id, anchor] of st.localAnchors) {
          if (skipIds?.has(id)) continue;
          const stream = storedStream(rootEd, anchor.root);
          const next =
            recoverCommentQuote(stream, anchor) ?? reanchorStoredAnchor(anchor);
          if (!sameValue(next, anchor)) {
            st.localAnchors.set(id, next);
            anyChanged = true;
          }
        }
        return anyChanged;
      }
      if (hasStructuralStep) {
        const cmpPts = (a: Point, b: Point): number => {
          const pc = pathCompare(a.path, b.path);
          return pc !== 0 ? pc : a.offset - b.offset;
        };

        for (const [id, anchor] of st.localAnchors) {
          if (skipIds?.has(id)) continue;
          const root = toDocRoot(anchor.root);
          if (
            !commit.steps.some(
              (step) =>
                (step.kind !== 'moveNode' &&
                  toDocRoot('root' in step ? step.root : undefined) === root) ||
                step.kind === 'moveNode'
            )
          ) {
            continue;
          }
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
            const waiting = getSessionState().unresolved.has(anchor);
            const reanchored = reanchorStoredAnchor(anchor, !waiting);
            if (waiting && !getSessionState().unresolved.has(anchor)) {
              anyChanged = true;
            }
            if (reanchored !== anchor) {
              st.localAnchors.set(id, reanchored);
              anyChanged = true;
            }
            continue;
          }
          const source = beforeNodes[startIdx];
          if (
            startIdx === endIdx &&
            Array.isArray(source.authored) &&
            source.authored.some(
              (mark) => mark.kind === 'delete' && mark.move
            ) &&
            findBlockIndexByElementId(afterNodes, anchor.start.elementId) !== -1
          ) {
            const moved = recoverCommentQuote(
              storedStream(rootEd, root),
              anchor
            );
            if (moved && moved.start.elementId === anchor.start.elementId) {
              st.localAnchors.set(id, moved);
              anyChanged = true;
              continue;
            }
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
              if (
                commit.steps.some(
                  (step) =>
                    step.kind === 'spliceChildren' &&
                    step.insert.length &&
                    toDocRoot(step.root) === root
                )
              ) {
                const restored = reanchorStoredAnchor(anchor);
                st.localAnchors.set(id, restored);
                anyChanged = true;
                continue;
              }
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

          if (!wasCollapsed && !collapsedInCommit) {
            const next = encodeCommentAnchorFromStream(
              streamForNodes(afterNodes, rootEd.read.schema),
              { anchor: startPt, focus: endPt },
              { root, revision: commentRevision(rootEd) }
            );
            if (next) {
              if (
                !sameValue(next.start, anchor.start) ||
                !sameValue(next.end, anchor.end) ||
                next.quote.exact !== anchor.quote.exact ||
                startPt.path[0] !== startIdx ||
                endPt.path[0] !== endIdx
              ) {
                st.localAnchors.set(id, next);
                anyChanged = true;
              }
              continue;
            }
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

      const touched = new Map<string | undefined, Set<string>>();
      for (const step of spliceSteps) {
        const root = toDocRoot(step.root);
        const ids = touched.get(root) ?? new Set<string>();
        const nodes = getRootChildrenFromDoc(commit.before, root);
        let node = nodes[step.path[0]];
        for (const index of step.path.slice(1)) {
          if (!isElementNode(node)) break;
          if (node.id) ids.add(node.id);
          node = node.children[index];
        }
        touched.set(root, ids);
      }
      for (const [id, anchor] of st.localAnchors) {
        if (skipIds?.has(id)) continue;
        const root = toDocRoot(anchor.root);
        const ids = touched.get(root);
        if (
          getSessionState().unresolved.has(anchor) ||
          !ids ||
          (!ids.has(anchor.start.elementId) && !ids.has(anchor.end.elementId))
        ) {
          continue;
        }
        countWork('comments.resolve');
        if (root) countWork('comments.resolveNamed');
        const before = getRootChildrenFromDoc(commit.before, root);
        const prev = streamForNodes(before, rootEd.read.schema);
        const prior = resolveCommentAnchor(prev, anchor, {
          currentRevision: anchor.revision,
          allowTier3: false,
          root,
        });
        if (!prior) continue;
        let start: Point | null = prior.range.anchor;
        let end: Point | null = prior.range.focus;
        for (const step of spliceSteps) {
          if (toDocRoot(step.root) !== root) continue;
          start &&= mapPoint(start, step, root, 1);
          end &&= mapPoint(end, step, root, -1);
        }
        if (
          !start ||
          !end ||
          (pathEquals(start.path, end.path) && start.offset >= end.offset)
        ) {
          if (start && end) {
            const replaced = spliceSteps.find(
              (step) =>
                toDocRoot(step.root) === root &&
                pathEquals(step.path, prior.range.anchor.path) &&
                step.removed.length > 0 &&
                step.offset <= prior.range.anchor.offset &&
                step.offset + step.removed.length >= prior.range.focus.offset
            );
            const insertion =
              replaced &&
              spliceSteps.find(
                (step) =>
                  toDocRoot(step.root) === root &&
                  pathEquals(step.path, replaced.path) &&
                  step.offset === replaced.offset &&
                  step.insert.length > 0
              );
            if (replaced && insertion) {
              const stream = storedStream(rootEd, root);
              const next =
                replaced.removed === anchor.quote.exact
                  ? encodeCommentAnchorFromStream(
                      stream,
                      {
                        anchor: {
                          ...prior.range.anchor,
                          offset: insertion.offset,
                        },
                        focus: {
                          ...prior.range.focus,
                          offset: insertion.offset + insertion.insert.length,
                        },
                      },
                      { root }
                    )
                  : recoverCommentQuote(stream, anchor);
              st.localAnchors.set(id, next ?? anchor);
            } else {
              st.localAnchors.set(id, { ...anchor, end: anchor.start });
            }
            anyChanged = true;
          }
          continue;
        }
        const next = encodeCommentAnchorFromStream(
          storedStream(rootEd, root),
          { anchor: start, focus: end },
          { root, revision: commentRevision(rootEd) }
        );
        if (
          !next ||
          (sameValue(anchor.start, next.start) &&
            sameValue(anchor.end, next.end) &&
            anchor.quote.exact === next.quote.exact)
        ) {
          continue;
        }
        st.localAnchors.set(id, next);
        anyChanged = true;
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
          const currentRevision = commentRevision(rootEd);
          const landed = {
            ...anchor,
            end: { elementId: afterId, offset: nextEnd },
            start: { elementId: afterId, offset: nextStart },
            revision: currentRevision,
          };
          const stream = storedStream(rootEd, anchor.root);
          const resolved = resolveCommentAnchor(stream, landed, {
            allowTier3: false,
            currentRevision,
            root: anchor.root,
          });
          const encoded = resolved
            ? encodeCommentAnchorFromStream(stream, resolved.range, {
                revision: currentRevision,
                root: anchor.root,
              })
            : null;
          st.localAnchors.set(
            id,
            encoded ?? reanchorStoredAnchor(landed, false)
          );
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
      if (commit.kitChanged) {
        notifyAll({ reason: 'editor', commit, anchors: false, threads: false });
        ensureHistoryRegistered();
        return;
      }
      if (!commit.docChanged) return;
      if (st.pendingRangeState) {
        const root = toDocRoot(SelectionApi.root(st.pendingRangeState));
        for (const step of commit.steps) {
          const anchor = mapPoint(st.pendingRangeState.anchor, step, root, 1);
          const focus = mapPoint(st.pendingRangeState.focus, step, root, -1);
          if (!anchor || !focus || RangeApi.isCollapsed({ anchor, focus })) {
            st.pendingRangeState = null;
            break;
          }
          st.pendingRangeState = { anchor, focus };
        }
      }
      if (st.pendingRangeState && commit.docChanged) {
        st.pendingAnchor =
          encodeCommentAnchor(rootEd, st.pendingRangeState) ?? undefined;
      }
      const origin = commit.meta.origin ?? '';
      if (origin.startsWith('comments:api:')) return;

      const restoreHistoricAnchors = (
        target: ReadonlyMap<string, CommentAnchor>
      ) => {
        const currentRevision = commentRevision(rootEd);
        for (const [k, v] of target) {
          if (!st.localAnchors.has(k)) continue;
          if (!isAnchorCollapsed(v)) {
            const stream = storedStream(rootEd, v.root);
            const matched = resolveCommentAnchor(stream, v, {
              allowTier3: false,
              currentRevision: v.revision ?? currentRevision,
              root: v.root,
            });
            if (matched?.tier === 1) {
              st.unresolved.delete(v);
              st.localAnchors.set(
                k,
                v.revision === currentRevision
                  ? v
                  : Object.freeze({ ...v, revision: currentRevision })
              );
              continue;
            }
          }
          st.localAnchors.set(k, v);
        }
      };

      if (origin === 'history:undo') {
        const entry = st.anchorUndoStack.pop();
        if (entry) {
          mapLocalAnchorsForCommit(commit, entry.before);
          restoreHistoricAnchors(entry.before);
          st.anchorRedoStack.push(entry);
          notifyAll({ commit });
          return;
        }
      }
      if (origin === 'history:redo') {
        const entry = st.anchorRedoStack.pop();
        if (entry) {
          mapLocalAnchorsForCommit(commit, entry.after);
          restoreHistoricAnchors(entry.after);
          st.anchorUndoStack.push(entry);
          notifyAll({ commit });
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
          st.lastEncoded.set(afterAnchor, beforeAnchor);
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
        (step) =>
          step.kind === 'recordOp' &&
          ['comments', 'commentMessages', 'commentMessageData'].includes(
            step.collection
          )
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
        spliceTouchedCommentLeaf ||
        Boolean(commit.kitChanged) ||
        commit.docChanged;
      notifyAll({
        commit,
        reason: 'editor',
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
      if (
        st.commitUnsub ||
        !(
          st.attachmentListeners.size ||
          st.snapshotListeners.size ||
          st.threadListeners.size ||
          st.anchorListeners.size ||
          activeListeners.size
        )
      ) {
        return;
      }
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
      <T extends (...args: never[]) => void>(
        pick: (st: SessionCommentsState) => Set<T>
      ) =>
      (listener: T): (() => void) => {
        const st = getSessionState();
        if (EDITOR_INTERNALS.get(rootEd)?.isDestroyed()) return () => {};
        const set = pick(st);
        if (!st.attachmentListeners.size && !st.threadListeners.size) {
          st.notifiedThreads = new Map(listThreads().map((t) => [t.id, t]));
        }
        if (!st.attachmentListeners.size) {
          st.notifiedAnchors = new Map(Object.entries(readAnchorsRecord()));
        }

        set.add(listener);
        ensureCommitBridge();
        return () => {
          set.delete(listener);
          if (
            st.commitUnsub &&
            activeListeners.size === 0 &&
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

    const subscribeAttachments = (
      listener: (change: AttachmentChange) => void
    ) => {
      if (EDITOR_INTERNALS.get(rootEd)?.isDestroyed()) return () => {};
      const scoped = toDocRoot(ed.read.view.root());
      let previous = readAnchorsRecord();
      const tracked = new Set<CommentAnchor>();
      const observedRanges =
        observations.get(rootEd) ?? new WeakMap<CommentAnchor, ObservedRange>();
      observations.set(rootEd, observedRanges);
      const untrack = (anchor: CommentAnchor) => {
        tracked.delete(anchor);
        const item = observedRanges.get(anchor);
        if (!item) return;
        item.observers -= 1;
        if (item.observers === 0) {
          item.handle.release();
          observedRanges.delete(anchor);
        }
      };
      const track = (anchors: CommentAnchors) => {
        if (documentView || !readAuthoredChangeBridge(ed)) return;
        const live = new Set(Object.values(anchors));
        for (const anchor of tracked) if (!live.has(anchor)) untrack(anchor);
        for (const anchor of live) {
          if (tracked.has(anchor) || (scoped && scoped !== anchor.root)) {
            continue;
          }
          let item = observedRanges.get(anchor);
          if (!item) {
            const match = resolveCommentAnchor(
              storedStream(rootEd, anchor.root),
              anchor,
              { root: anchor.root, currentRevision: commentRevision(rootEd) }
            );
            if (!match) continue;
            item = { handle: rootEd.anchor<Range>(match.range), observers: 0 };
            observedRanges.set(anchor, item);
          }
          item.observers += 1;
          tracked.add(anchor);
        }
      };
      track(previous);
      let { schema } = ed.read;
      const preview = () => readAuthoredChangeBridge(ed)?.view?.()?.preview;
      const projected = () =>
        new Map(
          Object.entries(readAnchorsRecord())
            .filter(([, anchor]) => !scoped || scoped === anchor.root)
            .map(([id, anchor]) => [id, commentRangeInView(ed, anchor)])
        );
      let ranges =
        readAuthoredChangeBridge(ed) || documentView ? projected() : null;
      const refresh = (change?: AttachmentChange) => {
        const schemaChanged =
          schema !== ed.read.schema ||
          Boolean(
            change &&
            getSessionState().lastHandledCommit?.kitChanged &&
            change.reason === 'editor'
          );
        ({ schema } = ed.read);
        if (documentView && !schemaChanged) return;
        const next = readAnchorsRecord();
        const ids = new Set(
          change?.ids.filter(
            (id) => !scoped || scoped === (next[id] ?? previous[id])?.root
          )
        );
        previous = next;
        track(next);
        if (ranges || preview() || schemaChanged) {
          const current = projected();
          for (const [id, range] of current) {
            if (
              schemaChanged ||
              (ranges && !sameValue(ranges.get(id), range))
            ) {
              ids.add(id);
            }
          }
          ranges = current;
        }
        if (!ids.size) return;
        const keys = new Set(change?.nodeKeys);
        if (!change || schemaChanged) {
          for (const id of ids) {
            const anchor = next[id];
            if (!anchor) continue;
            const block = readStream(ed, anchor.root).blocksById.get(
              anchor.start.elementId
            )?.[0];
            for (const leaf of block?.segments ?? []) {
              const key = ed.read.key(leaf.path, anchor.root);
              if (key) keys.add(String(key));
            }
          }
        }
        listener({
          ids: [...ids],
          nodeKeys: [...keys],
          reason: schemaChanged ? 'comments' : (change?.reason ?? 'comments'),
        });
      };
      const unsubscribe = makeSubscribe((st) => st.attachmentListeners)(
        refresh
      );
      const stopView = subscribeEditorViewState(ed, () => refresh());
      return () => {
        unsubscribe();
        stopView();
        for (const anchor of tracked) untrack(anchor);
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
      if (isCrdtStorage()) return crypto.randomUUID();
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
      const st = getSessionState();
      st.messageSeq = Math.max(st.messageSeq + 1, maxNum + 1);
      return `${prefix}${st.messageSeq}`;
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
      const st = getSessionState();
      const pending: { id: string; echo?: ExternalCommentMutateDecision } = {
        id: (request.proposed ?? request.previous)?.id ?? '',
      };
      st.inFlight.set(request.mutationId, pending);
      try {
        decision = await mutator(
          Object.freeze({
            ...request,
            ...(request.anchor
              ? { anchor: snapshotComment(request.anchor) }
              : {}),
            proposed: request.proposed
              ? snapshotThread(request.proposed)
              : null,
          })
        );
      } catch (error) {
        if (!pending.echo) {
          if (signal?.aborted) return fail({ status: 'aborted' });
          throw error;
        }
        decision = pending.echo;
      } finally {
        st.inFlight.delete(request.mutationId);
      }
      if (pending.echo) decision = pending.echo;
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
          if (
            hasExplicitThread &&
            isPlainRecord(rec.thread) &&
            (rec.thread.id !== (request.proposed ?? request.previous)?.id ||
              !sameValue(
                rec.thread.target,
                (request.proposed ?? request.previous)?.target
              ))
          ) {
            throw new Error(
              'Comment mutation cannot replace thread identity or target'
            );
          }
          if (
            hasExplicitThread &&
            rec.thread !== null &&
            (!isAdmissibleInitialThread(rec.thread) ||
              rec.thread.id !== (request.proposed ?? request.previous)?.id ||
              !sameValue(
                rec.thread.target,
                (request.proposed ?? request.previous)?.target
              ))
          ) {
            throw new Error('Invalid canonical comment thread');
          }
          return {
            hasExplicitThread,
            ok: true,
            thread: hasExplicitThread
              ? (rec.thread as CommentThread | null)
              : request.proposed,
            version:
              typeof rec.version === 'number'
                ? rec.version
                : (rec.thread as CommentThread | null)?.version,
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

    const isEditorReadOnlyOrRootLocked = (target: Editor, root?: string) =>
      isRootLocked(target, root) ||
      (target.api.sync?.status?.()?.access === 'read' &&
        (isCrdtStorage() || !getExternalMutator()));

    const getStoredThread = (id: string): CommentThread | undefined => {
      if (
        !id ||
        EDITOR_INTERNALS.get(rootEd)?.isDestroyed() ||
        !rootEd.kit.pluginsByKey.has('comments')
      ) {
        return undefined;
      }
      const st = getSessionState();
      if (st.deletedRecordIds.has(id)) return undefined;
      const local = st.localThreads.get(id);
      if (local) {
        return isValidCommentThread(local) && visibleThread(local)
          ? local
          : undefined;
      }
      if (!isSafeObjectKey(id)) return undefined;
      const rec = rootEd.read.record('comments', id);
      const thread = readSharedThread(rootEd, rec);
      return thread && visibleThread(thread) ? thread : undefined;
    };

    const readAnchorsRecord = (): CommentAnchors => {
      if (
        EDITOR_INTERNALS.get(rootEd)?.isDestroyed() ||
        EDITOR_INTERNALS.get(rootEd)?.getRawSession().destroyed
      ) {
        throw new Error('Cannot read comment anchors after destroy');
      }
      const storedAnchors = (rootEd.read.records().commentAnchors ??
        {}) as Record<string, CommentAnchor>;
      const sessionAnchors = getSessionState().localAnchors;
      const out: Record<string, CommentAnchor> = Object.create(null) as Record<
        string,
        CommentAnchor
      >;
      for (const thread of listThreads()) {
        const anchor =
          sessionAnchors.get(thread.id) ??
          (thread as CommentThread & { anchor?: CommentAnchor }).anchor ??
          (Object.hasOwn(storedAnchors, thread.id)
            ? storedAnchors[thread.id]
            : undefined);
        if (anchor) {
          out[thread.id] = anchor;
        }
      }
      for (const [anchorId, anchor] of sessionAnchors) {
        if (
          isSafeObjectKey(anchorId) &&
          !Object.hasOwn(out, anchorId) &&
          visibleAnchor(anchor)
        ) {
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
      range: snapshotComment({ anchor: range.anchor, focus: range.focus }),
      status: 'attached',
      type: 'range',
    });

    const withDecisionVersion = (
      thread: CommentThread,
      version: number | undefined
    ): CommentThread =>
      version !== undefined ? { ...thread, version } : thread;
    const nextMutationId = (): string => {
      const st = getSessionState();
      st.mutationSeq += 1;
      return `cmut-${Date.now()}-${st.mutationSeq}`;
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
      const waiting = getSessionState().mutations.get(transition.threadId);
      if (waiting) await waiting;
      const current = getStoredThread(transition.threadId) ?? null;
      const isRemoving = transition.value === null;
      if (isRemoving) {
        if (!current || current.messages.length !== 1) {
          return { reason: 'comments-thread-changed', status: 'skipped' };
        }
      } else if (current !== null) {
        return { reason: 'comments-thread-changed', status: 'skipped' };
      }

      let currentAnchor = isRemoving
        ? (readAnchorsRecord()[transition.threadId] ?? transition.anchor)
        : (transition.anchor ?? readAnchorsRecord()[transition.threadId]);
      if (!isRemoving && currentAnchor) {
        const stream = storedStream(rootEd, currentAnchor.root);
        const block = stream.blocksById.get(currentAnchor.start.elementId)?.[0];
        if (
          block &&
          currentAnchor.start.elementId === currentAnchor.end.elementId &&
          block.text === currentAnchor.quote.exact
        ) {
          currentAnchor = {
            ...currentAnchor,
            revision: commentRevision(rootEd),
          };
        }
      }
      if (isEditorReadOnlyOrRootLocked(replayEd, currentAnchor?.root)) {
        return { reason: 'read-only', status: 'blocked' };
      }

      const st = getSessionState();
      const resolved =
        !isRemoving && currentAnchor
          ? resolveCommentAnchor(
              storedStream(rootEd, currentAnchor.root),
              currentAnchor,
              {
                root: currentAnchor.root,
                currentRevision: commentRevision(rootEd),
              }
            )
          : null;
      const live = resolved
        ? rootEd.createRangeAnchor(
            resolved.range.anchor,
            resolved.range.focus,
            currentAnchor?.root
          )
        : null;
      if (!isRemoving && currentAnchor && !isCrdtStorage()) {
        st.localAnchors.set(transition.threadId, currentAnchor);
      }
      let decision: Awaited<ReturnType<typeof runExternalDecision>>;
      try {
        decision = await runExternalDecision({
          actorId: replayEd.userId || rootEd.userId || 'local',
          ...(!isRemoving && currentAnchor ? { anchor: currentAnchor } : {}),
          mutationId: nextMutationId(),
          operation: isRemoving ? 'removeThread' : 'createThread',
          previous: current,
          proposed: transition.value,
        });
        if (!decision.ok) {
          if (!isRemoving) st.localAnchors.delete(transition.threadId);
          return mapDecisionFailureToReplayOutcome(decision.result);
        }
      } catch (error) {
        EDITOR_INTERNALS.get(rootEd)
          ?.getRawSession()
          .getActiveHost()
          ?.reportError?.({
            cause: error,
            phase: 'replay',
            source: 'history',
            direction: ctx?.direction,
          });
        return { reason: 'comments-mutation-failed', status: 'blocked' };
      } finally {
        live?.destroy();
      }
      const chosen = decision.hasExplicitThread
        ? decision.thread
        : (decision.thread ?? transition.value);
      const nextThread = chosen
        ? withDecisionVersion(chosen, decision.version)
        : null;

      const sessionState = getSessionState();
      if (isCrdtStorage()) {
        if (
          !writeComments(
            (tx) => {
              if (nextThread) storeSharedThread(tx, nextThread, currentAnchor);
              else deleteSharedThread(tx, transition.threadId);
            },
            { merge: false, origin: 'comments:api:history', save: false }
          )
        ) {
          return { reason: 'read-only', status: 'blocked' };
        }
        if (!nextThread) pruneActiveId(transition.threadId);
      } else if (!nextThread) {
        if (decision.version !== undefined) {
          sessionState.tombstones.set(transition.threadId, decision.version);
        }
        sessionState.localThreads.delete(transition.threadId);
        sessionState.localAnchors.delete(transition.threadId);
        sessionState.deletedRecordIds.add(transition.threadId);
        pruneActiveId(transition.threadId);
      } else {
        sessionState.tombstones.delete(transition.threadId);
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
      const waiting = getSessionState().mutations.get(transition.threadId);
      if (waiting) await waiting;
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
      let decision: Awaited<ReturnType<typeof runExternalDecision>>;
      try {
        decision = await runExternalDecision({
          actorId: replayEd.userId || rootEd.userId || 'local',
          mutationId: nextMutationId(),
          operation: transition.value ? 'resolve' : 'reopen',
          previous: current,
          proposed,
        });
      } catch (error) {
        EDITOR_INTERNALS.get(rootEd)
          ?.getRawSession()
          .getActiveHost()
          ?.reportError?.({
            cause: error,
            phase: 'replay',
            source: 'history',
            direction: ctx?.direction,
          });
        return { reason: 'comments-mutation-failed', status: 'blocked' };
      }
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
      if (isCrdtStorage()) {
        if (
          !writeComments((tx) => storeSharedThread(tx, nextThread, anchor), {
            merge: false,
            origin: 'comments:api:history',
            save: false,
          })
        ) {
          return { reason: 'read-only', status: 'blocked' };
        }
      } else sessionState.localThreads.set(transition.threadId, nextThread);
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
      if (ed !== rootEd) {
        rootEd.plugin({ key: 'comments' });
        return getHistoryPort();
      }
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

    const reportCommitError = (error: unknown) => {
      EDITOR_INTERNALS.get(rootEd)
        ?.getRawSession()
        .getActiveHost()
        ?.reportError?.({
          cause: error,
          phase: 'after-commit',
          pluginName: 'comments',
        });
    };
    const writeComments = (...args: Parameters<Editor['tx']>) => {
      const before = getRawDocumentValue(ed);
      try {
        return Boolean(ed.tx(...args));
      } catch (error) {
        if (before === getRawDocumentValue(ed)) {
          if (error instanceof Error && 'refusal' in error) return false;
          throw error;
        }
        reportCommitError(error);
        return true;
      }
    };
    const recordCommentHistory = (
      effect: unknown,
      value: CommentCreationHistoryValue | CommentResolutionHistoryValue
    ): void => {
      const port = ensureHistoryRegistered();
      if (!port) return;
      const ownerLens = scope?.findLast((entry) => entry.lens)?.lens;
      port.record?.(effect, value, {
        visible: (viewer) => {
          const lens = EDITOR_INTERNALS.get(viewer)
            ?.getViewScopeChain?.()
            .findLast((entry) => entry.lens)?.lens;
          if (!lens) return true;
          if (lens !== ownerLens) return false;
          const anchor =
            readAnchorsRecord()[value.threadId] ??
            ('anchor' in value ? value.anchor : undefined);
          if (!anchor) return 'unavailable';
          const stream = readStream(viewer, anchor.root);
          return (
            (stream.blocksById.has(anchor.start.elementId) &&
              stream.blocksById.has(anchor.end.elementId)) ||
            'unavailable'
          );
        },
      });
      try {
        ed.tx((tx) => tx.effects.emit(effect, value), {
          origin: 'comments:api:history',
          save: false,
        });
      } catch (error) {
        reportCommitError(error);
      }
    };
    ensureHistoryRegistered();

    const enqueue = <T>(
      id: string,
      signal: AbortSignal | undefined,
      run: () => Promise<CommentMutationResult<T>>
    ): Promise<CommentMutationResult<T>> => {
      if (documentView) {
        return Promise.resolve({ reason: 'document-view', status: 'invalid' });
      }
      const { mutations } = getSessionState();
      const prev = mutations.get(id);
      const result = prev ? prev.then(run) : run();
      const clear = () => {
        if (mutations.get(id) === tail) mutations.delete(id);
      };
      const tail = result.then(clear, clear);
      mutations.set(id, tail);
      if (!prev || !signal) return result;
      if (signal.aborted) return Promise.resolve({ status: 'aborted' });
      return new Promise((resolve, reject) => {
        const abort = () => resolve({ status: 'aborted' });
        signal.addEventListener('abort', abort, { once: true });
        result
          .then(resolve, reject)
          .finally(() => signal.removeEventListener('abort', abort));
      });
    };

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
    }): Promise<CommentMutationResult<T>> =>
      enqueue<T>(cfg.threadId, cfg.opts?.signal, async () => {
        if (!rootEd.kit.pluginsByKey.has('comments')) {
          return { status: 'stale' };
        }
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
        if (!rootEd.kit.pluginsByKey.has('comments')) {
          return { status: 'stale' };
        }
        if (
          !rootEd.kit.pluginsByKey.has('comments') ||
          getRawSession(rootEd) !== startSession
        ) {
          return { status: 'stale' };
        }

        const anchor = readAnchorsRecord()[cfg.threadId];
        if (isEditorReadOnlyOrRootLocked(ed, anchor?.root)) {
          return { status: 'rejected' };
        }

        const latest = getStoredThread(cfg.threadId);
        if (
          latest?.version !== undefined &&
          decision.version !== undefined &&
          latest.version > decision.version
        ) {
          return { status: 'stale' };
        }
        if (cfg.opts?.signal?.aborted && !decision.hasExplicitThread) {
          return { status: 'aborted' };
        }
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
        if (!nextThread && decision.version !== undefined) {
          sessionState.tombstones.set(cfg.threadId, decision.version);
        }
        const hasDocRecord =
          ed.read.record('comments', cfg.threadId) !== undefined;
        const historyMode = resolveHistoryMode(cfg.opts?.history);
        if (isCrdtStorage() || hasDocRecord) {
          const committed = writeComments(
            (tx) => {
              if (!nextThread) {
                clearCommentMarksForThread(tx, ed, cfg.threadId, anchor?.root);
                deleteSharedThread(tx, cfg.threadId);
                tx.deleteRecord('commentAnchors', cfg.threadId);
              } else if (isCrdtStorage()) {
                storeSharedThread(tx, nextThread, anchor);
              } else tx.setRecord('comments', cfg.threadId, nextThread);
            },
            {
              merge: false,
              origin: cfg.origin,
              ...(isCrdtStorage() ||
              historyMode === 'skip' ||
              (cfg.operation !== 'resolve' && cfg.operation !== 'reopen')
                ? { save: false }
                : {}),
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
          sessionState.localThreads.set(
            cfg.threadId,
            snapshotThread(nextThread)
          );
          if (nextThread.resolution !== null || nextThread.resolved) {
            pruneActiveId(cfg.threadId);
          }
        }
        if (
          nextThread &&
          (isCrdtStorage() || !hasDocRecord) &&
          (cfg.operation === 'resolve' || cfg.operation === 'reopen') &&
          historyMode === 'record'
        ) {
          recordCommentHistory(COMMENT_RESOLUTION_HISTORY_EFFECT, {
            previous: built.previous?.resolution ?? null,
            threadId: cfg.threadId,
            value: nextThread.resolution,
          } satisfies CommentResolutionHistoryValue);
        }
        notifyAll(nextThread ? cfg.notify : undefined);
        return { status: 'applied', value: built.value };
      });

    const createThreadImpl = async (
      input: CreateCommentThreadInput,
      submittedPendingId: string | null = null
    ): Promise<CommentMutationResult<string>> => {
      const inv = (
        reason: CommentInvalidReason
      ): CommentMutationResult<string> => ({ reason, status: 'invalid' });
      if (EDITOR_INTERNALS.get(rootEd)?.isDestroyed()) {
        return { status: 'stale' };
      }
      if (input.signal?.aborted) return { status: 'aborted' };
      const startSession = getRawSession(rootEd);
      const sessionState = getSessionState();
      sessionState.mutationSeq += 1;
      const id =
        input.id ??
        submittedPendingId ??
        `comment-${Date.now()}-${sessionState.mutationSeq}`;
      if (!id || !isSafeObjectKey(id)) return inv('invalid-id');
      if (documentView) return inv('document-view');
      const originalAnchor = sessionState.localAnchors.get(id);
      if (getStoredThread(id)) {
        return inv('duplicate-id');
      }

      let targetRoot: string | undefined;
      try {
        targetRoot =
          input.target.type === 'element'
            ? input.target.root
            : input.target.type === 'range'
              ? SelectionApi.root(
                  input.target.range ??
                    sessionState.pendingRangeState ??
                    ed.read.selection()
                )
              : undefined;
      } catch {
        return inv('invalid-range');
      }
      if (isEditorReadOnlyOrRootLocked(ed, targetRoot)) {
        return { status: 'rejected' };
      }

      const author = ed.userId || 'local';
      const now = new Date().toISOString();
      const bodyValue = normalizeCommentBody(input.body);
      if (!hasCommentBodyText(bodyValue)) return inv('empty-body');
      let targetRange: Range | null = null;
      let anchor: CommentAnchor | undefined;
      const target: CommentTarget =
        input.target.type === 'change' ? input.target : { type: 'range' };

      if (!isValidStrictCommentTarget(target)) return inv('invalid-target');
      if (
        input.target.type === 'range' &&
        (input.target.range || input.data?.scope !== 'page')
      ) {
        const rawSel = ed.read.selection();
        targetRange =
          input.target.range ??
          sessionState.pendingRangeState ??
          (RangeApi.isRange(rawSel) ? rawSel : null);
        if (!targetRange) return inv('anchor-unavailable');
        const [start, end] = RangeApi.edges(targetRange);
        if (toDocRoot(start.root) !== toDocRoot(end.root)) {
          return inv('invalid-range');
        }
        if (RangeApi.isCollapsed(targetRange)) return inv('empty-range');
        const encoded = encodeCommentAnchor(ed, targetRange);
        if (!encoded) {
          const points = [targetRange.anchor, targetRange.focus];
          return inv(
            points.every((pt) => {
              const leaf = rootEd.read.node(pt.path, pt.root);
              return (
                isTextNode(leaf) &&
                pt.offset >= 0 &&
                pt.offset <= leaf.text.length
              );
            })
              ? 'empty-range'
              : 'invalid-range'
          );
        }
        if (!encoded.quote.exact) return inv('empty-range');
        anchor = encoded;
      } else if (input.target.type === 'element') {
        const { occurrence, quote, root, projection } = input.target;
        if (
          projection !== undefined &&
          projection !== 'stored' &&
          (!['accepted', 'proposed'].includes(projection) ||
            !readAuthoredChangeBridge(ed))
        ) {
          return inv('invalid-projection');
        }
        const viewRoot = toDocRoot(ed.read.view.root());
        if (viewRoot && root !== undefined && viewRoot !== toDocRoot(root)) {
          return inv('wrong-root');
        }
        if (
          occurrence !== undefined &&
          (typeof occurrence !== 'number' ||
            !Number.isInteger(occurrence) ||
            occurrence < 1)
        ) {
          return inv('invalid-occurrence');
        }
        if (occurrence !== undefined && !quote) {
          return inv('invalid-occurrence');
        }
        const docRoot = toDocRoot(root) ?? viewRoot;
        if (
          docRoot &&
          !Object.hasOwn(rootEd.read.value().roots ?? {}, docRoot)
        ) {
          return inv('root-not-found');
        }
        const entry = findCommentElement(
          getRootNodes(rootEd, docRoot),
          input.target.id
        );
        if (!entry) return inv('element-not-found');
        const [node, path] = entry;
        if (
          node.children.some(
            (child) =>
              isElementNode(child) && !rootEd.read.schema.isInline(child)
          )
        ) {
          return inv('empty-range');
        }
        const hidden = (leaf: TextNode) =>
          Array.isArray(leaf.authored) &&
          leaf.authored.some(
            (mark) =>
              mark.kind === (projection === 'accepted' ? 'insert' : 'delete')
          );
        const leaves = collectTextLeavesInDoc(node.children, path).filter(
          ({ node: leaf }) =>
            !projection || projection === 'stored' || !hidden(leaf)
        );
        const text = leaves.map(({ node: leaf }) => leaf.text).join('');
        if (!text) return inv('empty-range');
        let offset = 0;
        if (quote) {
          for (let index = 0; index < (occurrence ?? 1); index += 1) {
            offset = text.indexOf(quote, index ? offset + quote.length : 0);
            if (offset === -1) {
              return inv(index ? 'occurrence-out-of-range' : 'quote-not-found');
            }
          }
          if (!occurrence && text.includes(quote, offset + quote.length)) {
            return inv('ambiguous-quote');
          }
        }
        const pointAt = (position: number, end: boolean): Point | null => {
          let start = 0;
          for (const leaf of leaves) {
            const next = start + leaf.node.text.length;
            if (position < next || (end && position === next)) {
              return {
                path: leaf.path,
                offset: position - start,
                ...(docRoot ? { root: docRoot } : {}),
              };
            }
            start = next;
          }
          return null;
        };
        const first = pointAt(offset, false);
        const last = pointAt(offset + (quote ?? text).length, true);
        if (!first || !last) return inv('empty-range');
        targetRange = { anchor: first, focus: last };
        anchor = encodeCommentAnchor(rootEd, targetRange) ?? undefined;
        if (!anchor) return inv('anchor-unavailable');
      }

      const proposed: CommentThread = {
        authorId: author,
        body: getCommentBodyText(bodyValue),
        createdAt: now,
        ...(input.data ? { data: input.data } : {}),
        excerpt:
          input.excerpt ??
          anchor?.quote.exact.split('\n').filter(Boolean).join(' · ') ??
          '',
        id,
        messages: [
          {
            body: bodyValue,
            createdAt: now,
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
      if (anchor && getExternalMutator()) {
        sessionState.localAnchors.set(id, anchor);
        ensureCommitBridge();
        dispatch(sessionState.anchorListeners, undefined);
        anchor = sessionState.localAnchors.get(id);
        if (!anchor || EDITOR_INTERNALS.get(rootEd)?.isDestroyed()) {
          liveRangeAnchor?.destroy();
          return { status: 'stale' };
        }
      }
      if (
        submittedPendingId &&
        sessionState.pendingComment?.id === submittedPendingId
      ) {
        sessionState.pendingActivation = {
          id,
          activate: () => {
            if (!input.signal?.aborted) {
              presentation.ids = Object.freeze([id]);
              notifyActive();
            }
          },
        };
      }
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
            else if (!getExternalMutator()) return inv('anchor-unavailable');
          }
        }
        if (!decision.ok && !getStoredThread(id)) {
          if (originalAnchor) sessionState.localAnchors.set(id, originalAnchor);
          else sessionState.localAnchors.delete(id);
        }
      } finally {
        if (sessionState.pendingActivation?.id === id) {
          delete sessionState.pendingActivation;
        }
        liveRangeAnchor?.destroy();
      }
      if (!decision.ok) return decision.result;
      if (
        !rootEd.kit.pluginsByKey.has('comments') ||
        getRawSession(rootEd) !== startSession
      ) {
        return { status: 'stale' };
      }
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
      const duplicate = getStoredThread(committedThread.id);
      if (duplicate) {
        if (
          (submittedPendingId || decision.hasExplicitThread) &&
          sameValue(duplicate, committedThread)
        ) {
          if (
            !isCrdtStorage() &&
            !input.signal?.aborted &&
            resolveHistoryMode(input.history) !== 'skip'
          ) {
            recordCommentHistory(COMMENT_CREATION_HISTORY_EFFECT, {
              anchor,
              previous: null,
              threadId: committedThread.id,
              value: committedThread,
            });
          }
          return { status: 'applied', value: committedThread.id };
        }
        return inv('duplicate-id');
      }

      const rawOptions = scope?.at(-1)?.rawOptions;
      const historyMode =
        input.signal?.aborted ||
        rawOptions?.writePolicy === 'propose-only' ||
        rawOptions?.proposeOnly ||
        (rawOptions?.authored as { proposeOnly?: boolean } | undefined)
          ?.proposeOnly
          ? 'skip'
          : resolveHistoryMode(input.history);
      if (isCrdtStorage()) {
        const committed = writeComments(
          (tx) => {
            storeSharedThread(tx, committedThread, anchor);
          },
          {
            merge: false,
            origin: 'comments:api:create',
            save: false,
          }
        );
        if (!committed) return { status: 'rejected' };
        sessionState.deletedRecordIds.delete(committedThread.id);
        sessionState.localThreads.delete(committedThread.id);
        sessionState.localAnchors.delete(committedThread.id);
      } else {
        sessionState.deletedRecordIds.delete(committedThread.id);
        sessionState.localThreads.set(
          committedThread.id,
          snapshotThread(committedThread)
        );
        if (anchor) {
          sessionState.localAnchors.set(committedThread.id, anchor);
          ensureCommitBridge();
        }
      }
      if (
        sessionState.pendingComment?.id ===
        (submittedPendingId ?? committedThread.id)
      ) {
        sessionState.pendingComment = null;
        sessionState.pendingRangeState = null;
        if (!input.signal?.aborted) {
          presentation.ids = Object.freeze([committedThread.id]);
          notifyActive();
        }
      }
      if (historyMode !== 'skip' && !ed.read.view.isReadOnly()) {
        recordCommentHistory(COMMENT_CREATION_HISTORY_EFFECT, {
          ...(anchor ? { anchor } : {}),
          previous: null,
          threadId: committedThread.id,
          value: committedThread,
        } satisfies CommentCreationHistoryValue);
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
          existing &&
          Boolean(existing.resolution || existing.resolved) === resolved
            ? invalidRes(resolved ? 'thread-resolved' : 'not-resolved')
            : existing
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
        buildProposed: (existing) =>
          !existing && hasLens
            ? invalidRes('thread-not-found')
            : {
                ok: true,
                previous: existing ?? null,
                proposed: null,
                value: undefined,
              },
        mergeLatest: () => ({ ok: true, next: null }),
        operation: 'removeThread',
        opts,
        origin: 'comments:api:remove-thread',
        threadId,
      });

    return {
      activeIds: (): readonly string[] => presentation.ids,
      anchors: (): CommentAnchors => {
        const anchors = readAnchorsRecord();
        const saved = getSessionState().lastEncoded;
        const out: Record<string, CommentAnchor> = Object.create(null);
        for (const [id, anchor] of Object.entries(anchors)) {
          out[id] = saved.get(anchor) ?? anchor;
        }
        return out;
      },
      applyRemote: (input: CommentRemoteUpdate): boolean => {
        for (const [key, label] of [
          ['upserts', 'upsert'],
          ['deletes', 'delete'],
        ] as const) {
          const entries = Object.getOwnPropertyDescriptor(input, key)?.value;
          if (Array.isArray(entries)) {
            for (let i = 0; i < entries.length; i += 1) {
              if (!Object.hasOwn(entries, i)) {
                throw new Error(`Invalid remote comment ${label}`);
              }
            }
          }
        }
        const update = snapshotComment(input);
        const st = getSessionState();
        const versions = new Map<string, number>();
        const accepts = (id: string, version?: number) => {
          const prior =
            versions.get(id) ??
            st.tombstones.get(id) ??
            getStoredThread(id)?.version;
          if (
            prior !== undefined &&
            (version === undefined || version <= prior)
          ) {
            return false;
          }
          if (version !== undefined) versions.set(id, version);
          return true;
        };
        const upserts = new Map<string, CommentRemoteUpsert>();
        const deletes = new Map<string, CommentRemoteDelete>();
        for (const entry of update.upserts ?? []) {
          if (
            !isValidCommentThread(entry?.thread) ||
            !isSafeObjectKey(entry.thread.id)
          ) {
            continue;
          }
          const { thread, mutationId } = entry;
          if (!accepts(thread.id, thread.version)) continue;
          const pending = mutationId && st.inFlight.get(mutationId);
          if (pending && pending.id === thread.id) {
            pending.echo = { status: 'commit', thread };
            continue;
          }
          upserts.set(thread.id, entry);
        }
        for (const del of update.deletes ?? []) {
          if (
            !del ||
            typeof del.id !== 'string' ||
            !del.id ||
            !isSafeObjectKey(del.id) ||
            !accepts(del.id, del.version)
          ) {
            continue;
          }
          const pending = del.mutationId && st.inFlight.get(del.mutationId);
          if (pending && pending.id === del.id) {
            pending.echo = {
              status: 'commit',
              thread: null,
              version: del.version,
            };
            continue;
          }
          upserts.delete(del.id);
          deletes.set(del.id, del);
        }
        const validUpserts = [...upserts.values()];
        const validDeletes = [...deletes.values()];
        if (!validUpserts.length && !validDeletes.length) return false;
        const anchorsBefore = readAnchorsRecord();
        if (isCrdtStorage()) {
          const committed = writeComments(
            (tx) => {
              for (const entry of validUpserts) {
                const anchor = anchorsBefore[entry.thread.id] ?? entry.anchor;
                storeSharedThread(tx, entry.thread, anchor);
              }
              for (const del of validDeletes) {
                const anchor = Object.hasOwn(anchorsBefore, del.id)
                  ? anchorsBefore[del.id]
                  : undefined;
                clearCommentMarksForThread(tx, ed, del.id, anchor?.root);
                deleteSharedThread(tx, del.id);
                tx.deleteRecord('commentAnchors', del.id);
              }
            },
            { merge: false, origin: 'comments:api:remote', save: false }
          );
          if (!committed) return false;
        }
        for (const entry of validUpserts) {
          const { id } = entry.thread;
          st.tombstones.delete(id);
          st.deletedRecordIds.delete(id);
          if (!isCrdtStorage()) st.localThreads.set(id, entry.thread);
          const currentAnchor = st.localAnchors.get(id);
          if (entry.thread.target.type === 'change') st.localAnchors.delete(id);
          else if (
            entry.anchor &&
            (!currentAnchor || isAnchorCollapsed(currentAnchor)) &&
            !isCrdtStorage()
          ) {
            st.localAnchors.set(id, reanchorStoredAnchor(entry.anchor));
            ensureCommitBridge();
          }
          if (st.pendingComment?.id === id) {
            st.pendingComment = null;
            st.pendingRangeState = null;
            if (st.pendingActivation?.id === id) {
              st.pendingActivation.activate();
            }
          }
          if (entry.thread.resolution !== null || entry.thread.resolved) {
            pruneActiveId(entry.thread.id);
          }
        }
        for (const del of validDeletes) {
          if (del.version !== undefined) st.tombstones.set(del.id, del.version);
          st.localThreads.delete(del.id);
          st.localAnchors.delete(del.id);
          st.deletedRecordIds.add(del.id);
          pruneActiveId(del.id);
        }
        notifyAll();
        return true;
      },
      attachment: (id: string): CommentAttachment | null => {
        const thread = getStoredThread(id);
        if (!thread) return null;
        if (thread.target.type === 'change') {
          return resolveChangeTarget(ed, thread.target);
        }
        const storedAnchor = readAnchorsRecord()[id];
        const root = toDocRoot(storedAnchor?.root);
        if (!root && toDocRoot(ed.read.view.root())) {
          return { status: 'unavailable', type: 'range' };
        }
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
        if (storedAnchor && !isAnchorCollapsed(storedAnchor)) {
          const stream = readStream(ed, root);
          const range = getSessionState().unresolved.has(storedAnchor)
            ? resolveCommentAnchor(stream, storedAnchor, {
                allowTier3: false,
                root,
              })?.range
            : commentRangeInView(ed, storedAnchor);
          if (range) {
            getSessionState().unresolved.delete(storedAnchor);
            const encoded = encodeCommentAnchorFromStream(stream, range, {
              root,
            });
            return makeAttached(
              encoded?.start.elementId ?? storedAnchor.start.elementId,
              encoded?.quote.exact ?? storedAnchor.quote.exact,
              range
            );
          }
        }
        return { status: 'unavailable', type: 'range' };
      },
      begin: (opts?: Range | Readonly<{ range?: Range }>): boolean => {
        if (documentView) return false;
        const rawSel = ed.read.selection();
        let range =
          (opts && 'anchor' in opts && 'focus' in opts ? opts : opts?.range) ??
          (RangeApi.isRange(rawSel) ? rawSel : null);
        if (!range) return false;
        const scopedRoot = ed.read.view.root();
        if (scopedRoot && scopedRoot !== 'main' && !SelectionApi.root(range)) {
          range = {
            anchor: { ...range.anchor, root: scopedRoot },
            focus: { ...range.focus, root: scopedRoot },
          };
        }
        if (RangeApi.isCollapsed(range) || !encodeCommentAnchor(ed, range)) {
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
        if (!anchor) return false;
        const st = getSessionState();
        let pendingId = '';
        do {
          st.pendingSeq += 1;
          pendingId = `pending-${st.pendingSeq}`;
        } while (getStoredThread(pendingId));
        if (presentation.ids.length) {
          presentation.ids = [];
          notifyActive();
        }
        ensureCommitBridge();
        st.pendingAnchor = anchor;
        st.pendingRangeState = { anchor: range.anchor, focus: range.focus };
        st.pendingComment = Object.freeze({
          excerpt: anchor.quote.exact.split('\n').filter(Boolean).join(' · '),
          id: pendingId,
        });
        notifyAll({ anchors: false, attachments: false, threads: false });
        return true;
      },
      cancel: (): void => {
        if (documentView) return;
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
        if (documentView) {
          return Promise.resolve({
            reason: 'document-view',
            status: 'invalid',
          });
        }
        if (EDITOR_INTERNALS.get(rootEd)?.isDestroyed()) {
          return Promise.resolve({ status: 'stale' });
        }
        const pendingRange = st.pendingRangeState;
        const submittedPendingId = st.pendingComment?.id ?? null;
        if (!submittedPendingId) {
          return Promise.resolve({
            status: 'invalid',
            reason: 'no-pending-comment',
          });
        }
        if (!pendingRange) {
          return Promise.resolve({ reason: 'empty-range', status: 'invalid' });
        }
        return enqueue(submittedPendingId, opts?.signal, () =>
          createThreadImpl(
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
          )
        );
      },
      createThread: (input: CreateCommentThreadInput) =>
        createThreadImpl(input, null),
      discardOrphan: (id: string) => {
        const st = getSessionState();
        if (getStoredThread(id) || !st.localAnchors.delete(id)) {
          return 'missing' as const;
        }
        notifyAll({ threads: false });
        return 'discarded' as const;
      },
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
          const scoped = toDocRoot(ed.read.view.root());
          const root = toDocRoot(rawRoot ?? ed.read.view.root());
          if (
            scoped &&
            root !== scoped &&
            (documentView || readAuthoredChangeBridge(ed)?.view?.()?.preview)
          ) {
            return;
          }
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
              pathCompare(p, attStart.path.slice(0, p.length)) < 0 ||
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
      pendingRange: (): Range | null => {
        const { pendingRangeState, pendingAnchor } = getSessionState();
        if (documentView || !pendingRangeState) return null;
        return pendingAnchor && readAuthoredChangeBridge(ed)?.view?.()?.preview
          ? commentRangeInView(ed, pendingAnchor)
          : pendingRangeState;
      },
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
        opts?: CommentMutationOptions & { data?: CommentData }
      ): Promise<CommentMutationResult> => {
        const now = new Date().toISOString();
        const bodyValue = normalizeCommentBody(body);
        const actor = ed.userId || 'local';
        let createdMsg: CommentMessage | null = null;
        return runThreadMutation<undefined>({
          buildProposed: (existing) => {
            if (!existing) return invalidRes('thread-not-found');
            if (existing.resolution !== null || existing.resolved) {
              return invalidRes('thread-resolved');
            }
            const messageId = allocateMessageId(threadId, existing.messages);
            createdMsg = {
              body: bodyValue,
              ...(opts?.data ? { data: cloneValue(opts.data) } : {}),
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
              value: undefined,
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
        if (documentView) return;
        const nextIds = (
          ids === null ? [] : typeof ids === 'string' ? [ids] : ids
        ).filter((id) => getStoredThread(id));
        const prevIds = presentation.ids;
        if (
          prevIds.length === nextIds.length &&
          prevIds.every((id, idx) => id === nextIds[idx])
        ) {
          return;
        }

        presentation.ids = Object.freeze(nextIds);
        notifyActive();
      },
      setData: (
        threadId: string,
        data: CommentData | null | undefined,
        opts?: CommentMutationOptions & Readonly<{ messageId?: string }>
      ): Promise<CommentMutationResult> => {
        if (data != null && (!isPlainRecord(data) || !isPlainJsonValue(data))) {
          return Promise.resolve({ reason: 'invalid-data', status: 'invalid' });
        }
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
      subscribeActive: makeSubscribe(() => activeListeners),
      subscribeAnchors: makeSubscribe((st) => st.anchorListeners),
      subscribeAttachments,
      subscribeSnapshot: (listener: () => void): (() => void) => {
        const st = getSessionState();
        if (st.snapshotListeners.size === 0) {
          st.lastNotifiedSnapshot = computeSnapshot();
        }
        return subscribeSnapshotBase(listener);
      },
      subscribeThread: (id: string, listener: () => void) =>
        makeSubscribe((st) => st.threadListeners)((change) => {
          if (change.ids.includes(id)) listener();
        }),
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
        if (
          ed.api.sync?.status?.()?.access === 'read' ||
          isRootLocked(ed, anchor?.root)
        ) {
          return;
        }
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
      readonly refresh: (change: { nodeKeys: readonly NodeKey[] }) => void;
    }) => {
      const { api } = editor.use(CommentsPlugin);

      const u2 = api.subscribeAttachments(({ nodeKeys, reason }) => {
        if (
          reason !== 'editor' ||
          editor.read
            .lastCommit()
            ?.steps.some(
              (step) =>
                step.kind === 'spliceChildren' ||
                (step.kind === 'recordOp' && step.collection === 'comments')
            )
        ) {
          refresh({ nodeKeys });
        }
      });
      let active = api.activeIds();
      const u3 = api.subscribeActive(() => {
        const next = api.activeIds();
        const keys = new Set<NodeKey>();
        for (const id of new Set([...active, ...next])) {
          const att = api.attachment(id);
          if (att?.type !== 'range' || att.status !== 'attached') continue;
          for (const pt of [att.range.anchor, att.range.focus]) {
            const key = editor.read.key(pt.path, pt.root);
            if (key) keys.add(String(key));
          }
        }
        active = next;
        try {
          refresh({ nodeKeys: [...keys] });
        } catch (error) {
          EDITOR_INTERNALS.get(editor)
            ?.getRawSession()
            .getActiveHost()
            ?.reportError?.({
              cause: error,
              phase: 'commit-listener',
              pluginName: 'comments',
            });
        }
      });
      return () => {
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
      for (let depth = path.length - 1; depth > 0; depth--) {
        const parent = editor.read.node(
          path.slice(0, depth),
          editor.read.view.root()
        );
        if (
          parent &&
          isElementNode(parent) &&
          editor.read.schema.isVoid(parent)
        ) {
          return [];
        }
      }
      const plugin = editor.use(CommentsPlugin);
      const commentsApi = plugin.api;
      const rangeThreads: CommentThread[] = [];
      for (const id of commentsApi.getSnapshot().visibleThreadIds) {
        const thread = commentsApi.getThread(id);
        if (
          !thread ||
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
        readonly attributes: Readonly<Record<string, string>>;
        readonly key: string;
        readonly range: Range;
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
        const attributes = {
          'data-comment': 'true',
          'data-comment-id': thread.id,
          ...(activeSet.has(thread.id) ? { 'data-comment-active': '' } : {}),
        };
        const scope = normViewRoot === 'main' ? {} : { root: normViewRoot };
        const range = {
          anchor: { offset: from, path, ...scope },
          focus: { offset: to, path, ...scope },
        };
        ranges.push({
          ...range,
          range,
          attributes,
          attrs: attributes,
          key: `${thread.id}:${editor.key(path)}`,
          ...(className ? { className } : {}),
        });
      }
      return ranges;
    },
  },
  key: 'comments',
  normalize: refreshSharedCommentAnchors,
  schema: {
    records: {
      comments: { onReplace: 'retain' },
      commentAnchors: { onReplace: 'retain' },
      commentMessages: { onReplace: 'retain' },
      commentMessageData: { onReplace: 'retain' },
    },
  },
  viewState: { activeIds: [] as readonly string[] },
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
  inputRange?: Range
): CommentAnchor | string | null {
  let range = inputRange;
  if (range === undefined) {
    return JSON.stringify(editorOrAnchor);
  }
  const editor = editorOrAnchor as Editor;
  const [start, end] = RangeApi.edges(range);
  const root = toDocRoot(start.root ?? end.root);
  const scopedRoot = toDocRoot(editor.read.view.root());
  if (
    EDITOR_INTERNALS.get(editor)?.isDestroyed() ||
    toDocRoot(start.root) !== toDocRoot(end.root) ||
    (scopedRoot && root && root !== scopedRoot)
  ) {
    return null;
  }
  const owner = getRootEditor(editor);
  const targetRoot = root ?? scopedRoot;
  if (targetRoot && !root) {
    range = {
      anchor: { ...range.anchor, root: targetRoot },
      focus: { ...range.focus, root: targetRoot },
    };
  }
  if (editor !== owner && readAuthoredChangeBridge(editor)?.view?.()?.preview) {
    const viewAnchor = encodeCommentAnchorFromStream(
      readStream(editor, targetRoot),
      range,
      { root: targetRoot }
    );
    if (!viewAnchor) return null;
    const stream = storedStream(owner, targetRoot);
    const resolved = resolveCommentAnchor(stream, viewAnchor, {
      root: targetRoot,
    });
    if (resolved) {
      return encodeCommentAnchorFromStream(stream, resolved.range, {
        root: targetRoot,
        revision: commentRevision(owner),
      });
    }
    const startBlock = stream.blocksById.get(viewAnchor.start.elementId)?.[0];
    const endBlock = stream.blocksById.get(viewAnchor.end.elementId)?.[0];
    if (!startBlock || !endBlock) return null;
    const { exact } = viewAnchor.quote;
    const at = stream.text.indexOf(exact, startBlock.streamStart);
    if (at === -1 || at + exact.length > endBlock.streamEnd) return null;
    const shifted = {
      ...viewAnchor,
      start: { ...viewAnchor.start, offset: at - startBlock.streamStart },
      end: {
        ...viewAnchor.end,
        offset: at + exact.length - endBlock.streamStart,
      },
      revision: commentRevision(owner),
    };
    const located = resolveCommentAnchor(stream, shifted, {
      root: targetRoot,
      currentRevision: shifted.revision,
    });
    return located
      ? encodeCommentAnchorFromStream(stream, located.range, {
          root: targetRoot,
          revision: shifted.revision,
        })
      : null;
  }
  for (const point of [start, end]) {
    const leaf = owner.read.node(point.path, targetRoot);
    if (
      !isTextNode(leaf) ||
      !Number.isInteger(point.offset) ||
      point.offset < 0 ||
      point.offset > leaf.text.length
    ) {
      return null;
    }
  }
  return encodeCommentAnchorFromStream(storedStream(owner, targetRoot), range, {
    root: targetRoot,
    revision: commentRevision(owner),
  });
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
      for (let i = 0; i < value.length; i += 1) {
        const desc = Object.getOwnPropertyDescriptor(value, i);
        if (
          !desc ||
          !('value' in desc) ||
          !isPlainJsonValue(desc.value, seen)
        ) {
          return false;
        }
      }
      return true;
    }
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) return false;
    for (const desc of Object.values(Object.getOwnPropertyDescriptors(value))) {
      if (!('value' in desc) || !isPlainJsonValue(desc.value, seen)) {
        return false;
      }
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
      if (!previous || !proposed || !isSameCommentThread(previous, proposed)) {
        return null;
      }
      let change: CommentCommand | null = sameValue(
        previous.data,
        proposed.data
      )
        ? null
        : { data: proposed.data, kind: 'setThreadData', previous };
      for (const [index, message] of previous.messages.entries()) {
        const { data } = proposed.messages[index];
        if (sameValue(message.data, data)) continue;
        if (change) return null;
        change = { data, kind: 'setMessageData', previous: message };
      }
      return change;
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

/** Compares message content and identity independently of reaction metadata. */
export function isSameCommentMessage(
  a: CommentMessage,
  b: CommentMessage
): boolean {
  return (
    a.id === b.id &&
    a.userId === b.userId &&
    a.createdAt === b.createdAt &&
    a.editedAt === b.editedAt &&
    sameValue(a.body, b.body)
  );
}

/** Compares thread identity, resolution and message content independently of metadata. */
export function isSameCommentThread(
  a: CommentThread,
  b: CommentThread
): boolean {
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
