import {
  definePlugin,
  type Descendant,
  type Editor,
  type ElementNode,
  getPlainText,
  isElementNode,
  isTextNode,
  type NodeKey,
  type Path,
  pathCompare,
  pathEquals,
  type Point,
  type Range,
  sameValue,
  type Selection,
  SelectionApi,
  type TextNode,
  type Transaction,
} from '../../core';

export * from './sync';

export type CommentDataValue =
  | boolean
  | null
  | number
  | string
  | CommentDataList
  | CommentData;

export interface CommentDataList extends ReadonlyArray<CommentDataValue> {}

export interface CommentData {
  readonly [key: string]: CommentDataValue | undefined;
}

export type CommentBodyValue = readonly Descendant[];

export type CommentMessage = Readonly<{
  body: CommentBodyValue;
  createdAt: string;
  data?: CommentData;
  editedAt?: string;
  id: string;
  userId: string;
}>;

export type CommentChangeMember = Readonly<{
  id: string;
  incarnations?: readonly string[];
}>;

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

export type CommentChangeTargetStatus =
  | 'accepted'
  | 'contested'
  | 'deleted'
  | 'pending'
  | 'rejected'
  | 'unavailable';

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

export type CommentAnchorEndpoint = Readonly<{
  elementId: string;
  offset: number;
}>;

export type CommentAnchorQuote = Readonly<{
  exact: string;
  prefix?: string;
  suffix?: string;
}>;

export type CommentAnchor = Readonly<{
  end: CommentAnchorEndpoint;
  quote: CommentAnchorQuote;
  revision?: string;
  root?: string;
  start: CommentAnchorEndpoint;
}>;

export type CommentAnchors = Readonly<Record<string, CommentAnchor>>;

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

export type PendingComment = Readonly<{
  excerpt: string;
  id: string;
}>;

export type SavedComments = Readonly<{
  anchors: CommentAnchors;
  threads: readonly CommentThread[];
}>;

export type CommentsLoadIssue = Readonly<{
  code:
    | 'duplicate-thread'
    | 'invalid-anchor'
    | 'invalid-thread'
    | 'orphan-anchor';
  id: string | null;
}>;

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

export type CommentHistoryMode = 'record' | 'skip';

export type CreateCommentThreadInput = Readonly<{
  body: CommentBodyValue | string;
  data?: CommentData;
  excerpt?: string;
  history?: CommentHistoryMode;
  id?: string;
  signal?: AbortSignal;
  target: CreateCommentThreadTarget;
}>;

export type CommentMutationOptions = Readonly<{
  history?: CommentHistoryMode;
  signal?: AbortSignal;
}>;

export type CommentCreateOptions = CommentMutationOptions &
  Readonly<{
    history?: CommentHistoryMode;
  }>;

export type CommentOperation =
  | 'createThread'
  | 'edit'
  | 'removeMessage'
  | 'removeThread'
  | 'reopen'
  | 'reply'
  | 'resolve'
  | 'setData';

export type CommentMutationRequest = Readonly<{
  actorId: string;
  anchor?: CommentAnchor;
  mutationId: string;
  operation: CommentOperation;
  previous: CommentThread | null;
  proposed: CommentThread | null;
  signal?: AbortSignal;
}>;

export type CommentMutationDecision =
  | Readonly<{
      status: 'commit';
      thread: CommentThread | null;
      version?: number;
    }>
  | Readonly<{ code?: string; status: 'reject' }>;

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

export type CommentRemoteUpsert = Readonly<{
  anchor?: CommentAnchor;
  mutationId?: string;
  thread: CommentThread;
}>;

export type CommentRemoteDelete = Readonly<{
  id: string;
  mutationId?: string;
  version?: number;
}>;

export type CommentRemoteUpdate = Readonly<{
  deletes?: readonly CommentRemoteDelete[];
  upserts?: readonly CommentRemoteUpsert[];
}>;

export type CommentsSnapshot = Readonly<{
  issues: readonly CommentsLoadIssue[];
  pending: PendingComment | null;
  threadIds: readonly string[];
  visibleThreadIds: readonly string[];
}>;

export type CommentsChange = Readonly<{
  ids: readonly string[];
}>;

export type CommentStorageMode = 'crdt' | 'external';

export type CommentsPluginState = {
  history: CommentHistoryMode;
  initialComments: SavedComments | null;
  mutate: (
    request: CommentMutationRequest
  ) => CommentMutationDecision | Promise<CommentMutationDecision>;
  storage: CommentStorageMode;
};

export type CommentsPluginViewState = Readonly<{
  activeIds: readonly string[];
}>;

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

export type CommentCommandDecision =
  | { code: string; ok: false; reason?: string }
  | { ok: true };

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

export type FitCommentBodyOptions = Readonly<{
  from?: Editor;
  to: Editor;
}>;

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

export type ExternalCommentMutator = (
  request: CommentMutationRequest
) => ExternalCommentMutateDecision | Promise<ExternalCommentMutateDecision>;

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

function applyCommentMarksToRange(
  tx: Transaction,
  editor: Editor,
  range: Range,
  threadId: string
): void {
  const [start, end] = orderRangeEndpoints(range);
  const root = start.root ?? end.root;
  const markKey = `comment_${threadId}`;
  const markPatch = { comment: true, [markKey]: true };
  const leaves = collectTextLeavesInDoc(getRootNodes(editor, root));
  const selected = leaves.filter(
    ({ path }) =>
      pathCompare(path, start.path) >= 0 && pathCompare(path, end.path) <= 0
  );
  if (selected.length === 0) return;

  // Iterate in reverse document order so splitLeaf never shifts earlier leaf paths.
  for (let i = selected.length - 1; i >= 0; i -= 1) {
    const { node, path } = selected[i];
    const len = node.text.length;
    const isStart = pathEquals(path, start.path);
    const isEnd = pathEquals(path, end.path);
    const s = isStart ? Math.max(0, Math.min(start.offset, len)) : 0;
    const e = isEnd ? Math.max(s, Math.min(end.offset, len)) : len;
    if (s === 0 && e === len) {
      tx.setLeafMarks(path, markPatch, root);
      continue;
    }
    if (e === s) {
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
  const targetKey = `comment_${threadId}`;
  const leaves = collectTextLeavesInDoc(getRootNodes(editor, root));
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
      root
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

/**
 * Comments plugin storing threads in DocumentSession.records['comments']
 * and attaching Lane 2 DOM semantic attribute spans (`comment_<id>` -> `[data-comment-id]`).
 */
export const CommentsPlugin = definePlugin({
  api: ({ editor, options }) => {
    const ed = editor;
    const resolvedOptions = options ?? {};
    let mutationSeq = 0;
    let pendingSeq = 0;
    let activeCommentIds: readonly string[] = [];
    let pendingComment: PendingComment | null = null;
    let pendingRangeState: Range | null = null;

    const activeListeners = new Set<() => void>();
    const threadListeners = new Set<() => void>();
    const anchorListeners = new Set<() => void>();
    const attachmentListeners = new Set<() => void>();
    const snapshotListeners = new Set<() => void>();

    // Seed initialComments if provided and records are currently empty.
    const initialComments =
      resolvedOptions.initialComments ??
      resolvedOptions.initialState?.initialComments ??
      null;
    const localAnchors = new Map<string, CommentAnchor>();
    if (initialComments) {
      for (const [anchorId, anchor] of Object.entries(
        initialComments.anchors ?? {}
      )) {
        localAnchors.set(anchorId, anchor);
      }
      const existingComments = ed.read.records().comments ?? {};
      if (
        Object.keys(existingComments).length === 0 &&
        initialComments.threads.length > 0
      ) {
        ed.tx(
          (tx) => {
            for (const thread of initialComments.threads) {
              tx.setRecord('comments', thread.id, thread);
            }
            for (const [anchorId, anchor] of Object.entries(
              initialComments.anchors ?? {}
            )) {
              tx.setRecord('commentAnchors', anchorId, anchor);
            }
          },
          { merge: false, origin: 'comments:init', save: false }
        );
      }
    }

    const notifyAll = (opts?: {
      readonly anchors?: boolean;
      readonly attachments?: boolean;
      readonly snapshot?: boolean;
      readonly threads?: boolean;
    }) => {
      if (opts?.threads !== false) {
        for (const l of [...threadListeners]) l();
      }
      if (opts?.anchors !== false) {
        for (const l of [...anchorListeners]) l();
      }
      if (opts?.attachments !== false) {
        for (const l of [...attachmentListeners]) l();
      }
      if (opts?.snapshot !== false) {
        for (const l of [...snapshotListeners]) l();
      }
    };

    // Bridge external commits (e.g., commands.addComment/removeComment/sync) to subscribers.
    let commitUnsub: (() => void) | null = null;
    const ensureCommitBridge = () => {
      if (commitUnsub) return;
      commitUnsub = ed.subscribeCommit((commit) => {
        if (!commit.docChanged) return;
        const origin = commit.meta.origin ?? '';
        if (origin.startsWith('comments:api:')) return;
        notifyAll();
      });
    };
    const cleanupCommitBridgeIfIdle = () => {
      if (
        commitUnsub &&
        threadListeners.size === 0 &&
        anchorListeners.size === 0 &&
        attachmentListeners.size === 0 &&
        snapshotListeners.size === 0
      ) {
        commitUnsub();
        commitUnsub = null;
      }
    };

    const getExternalMutator = (): ExternalCommentMutator | undefined => {
      const fn =
        resolvedOptions.mutate ??
        resolvedOptions.onMutate ??
        resolvedOptions.initialState?.mutate;
      return typeof fn === 'function' ? fn : undefined;
    };

    const runExternalDecision = async (
      request: CommentMutationRequest
    ): Promise<
      | {
          readonly ok: true;
          readonly thread: CommentThread | null;
          readonly version?: number;
        }
      | { readonly ok: false; readonly result: CommentMutationResult<never> }
    > => {
      if (request.signal?.aborted) {
        return { ok: false, result: { status: 'aborted' } };
      }
      const mutator = getExternalMutator();
      if (!mutator) {
        return { ok: true, thread: request.proposed };
      }
      let decision: ExternalCommentMutateDecision;
      try {
        decision = await mutator(request);
      } catch (error) {
        if (request.signal?.aborted) {
          return { ok: false, result: { status: 'aborted' } };
        }
        return {
          ok: false,
          result: {
            code: error instanceof Error ? error.message : 'rejected',
            status: 'rejected',
          },
        };
      }
      if (request.signal?.aborted) {
        return { ok: false, result: { status: 'aborted' } };
      }
      if (decision === false || decision === null) {
        return { ok: false, result: { status: 'rejected' } };
      }
      if (decision && typeof decision === 'object') {
        const rec = decision as Record<string, unknown>;
        if (rec.status === 'aborted') {
          return { ok: false, result: { status: 'aborted' } };
        }
        if (rec.status === 'stale') {
          return { ok: false, result: { status: 'stale' } };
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
          return {
            ok: false,
            result: { ...(code ? { code } : {}), status: 'rejected' },
          };
        }
        if (rec.status === 'commit') {
          const committedThread =
            'thread' in rec
              ? (rec.thread as CommentThread | null)
              : request.proposed;
          const version =
            typeof rec.version === 'number' ? rec.version : undefined;
          return { ok: true, thread: committedThread, version };
        }
      }
      return { ok: true, thread: request.proposed };
    };

    const listThreads = (): CommentThread[] => {
      const col = ed.read.records().comments ?? {};
      return Object.values(col) as CommentThread[];
    };

    const readAnchorsRecord = (): CommentAnchors => {
      const threads = ed.read.records().comments ?? {};
      const storedAnchors = (ed.read.records().commentAnchors ?? {}) as Record<
        string,
        CommentAnchor
      >;
      const out: Record<string, CommentAnchor> = {};
      for (const id of Object.keys(threads)) {
        const anchor = storedAnchors[id] ?? localAnchors.get(id);
        if (anchor) {
          out[id] = anchor;
        }
      }
      return out;
    };

    const extractLeafCommentIds = (leaf: Descendant | null): string[] => {
      if (!leaf || !isTextNode(leaf)) return [];
      const ids: string[] = [];
      for (const k of Object.keys(leaf)) {
        if (k.startsWith('comment_') && leaf[k]) {
          ids.push(k.slice('comment_'.length));
        }
      }
      return ids;
    };

    const nextMutationId = (): string => {
      mutationSeq += 1;
      return `cmut-${Date.now()}-${mutationSeq}`;
    };

    const createThreadImpl = async (
      input: CreateCommentThreadInput
    ): Promise<CommentMutationResult<string>> => {
      if (input.signal?.aborted) {
        return { status: 'aborted' };
      }
      mutationSeq += 1;
      const id = input.id ?? `comment-${Date.now()}-${mutationSeq}`;
      const existing = ed.read.record('comments', id);
      if (existing) {
        return { reason: 'duplicate-id', status: 'invalid' };
      }
      const author = ed.userId ?? 'anon';
      const now = new Date().toISOString();
      const bodyValue = normalizeCommentBody(input.body);

      let targetRange: Range | null = null;
      let anchor: CommentAnchor | undefined;
      let target: CommentTarget =
        input.target.type === 'change' ? input.target : { type: 'range' };

      if (input.target.type === 'range') {
        targetRange =
          input.target.range ?? pendingRangeState ?? ed.read.selection();
        if (targetRange) {
          const encoded = encodeCommentAnchor(ed, targetRange);
          if (!encoded) {
            return { reason: 'invalid-range', status: 'invalid' };
          }
          anchor = encoded;
        }
      } else if (input.target.type === 'element') {
        const rootNodes = getRootNodes(ed, input.target.root);
        const blockIdx = findBlockIndexByElementId(rootNodes, input.target.id);
        if (blockIdx === -1) {
          return { reason: 'element-not-found', status: 'invalid' };
        }
        const block = rootNodes[blockIdx];
        const firstLeafPath = findFirstLeafPathInBlock(block, [blockIdx]);
        if (firstLeafPath) {
          const leafNode = ed.read.node(firstLeafPath, input.target.root);
          const textLen =
            leafNode && isTextNode(leafNode) ? leafNode.text.length : 0;
          targetRange = {
            anchor: {
              offset: 0,
              path: firstLeafPath,
              ...(input.target.root ? { root: input.target.root } : {}),
            },
            focus: {
              offset: textLen,
              path: firstLeafPath,
              ...(input.target.root ? { root: input.target.root } : {}),
            },
          };
          anchor = encodeCommentAnchor(ed, targetRange) ?? undefined;
        }
        target = { type: 'range' };
      }

      const excerpt = input.excerpt ?? anchor?.quote.exact ?? '';
      const proposed: CommentThread = {
        authorId: author,
        body: getCommentBodyText(bodyValue),
        createdAt: now,
        ...(input.data ? { data: input.data } : {}),
        excerpt,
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

      const request: CommentMutationRequest = {
        actorId: author,
        ...(anchor ? { anchor } : {}),
        mutationId: nextMutationId(),
        operation: 'createThread',
        previous: null,
        proposed,
        ...(input.signal ? { signal: input.signal } : {}),
      };
      const decision = await runExternalDecision(request);
      if (!decision.ok) return decision.result;

      const committedThread: CommentThread = decision.thread
        ? {
            ...decision.thread,
            ...(decision.version !== undefined
              ? { version: decision.version }
              : {}),
          }
        : proposed;

      const historyMode =
        input.history ??
        resolvedOptions.history ??
        resolvedOptions.initialState?.history;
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
      if (!committed) {
        return { status: 'rejected' };
      }
      if (anchor) {
        localAnchors.set(committedThread.id, anchor);
      }
      if (pendingComment !== null || pendingRangeState !== null) {
        pendingComment = null;
        pendingRangeState = null;
      }
      notifyAll();
      return { status: 'applied', value: committedThread.id };
    };

    const editImpl = async (
      threadId: string,
      messageId: string,
      body: CommentBodyValue | string,
      opts?: CommentMutationOptions
    ): Promise<CommentMutationResult> => {
      if (opts?.signal?.aborted) return { status: 'aborted' };
      const existing = ed.read.record('comments', threadId) as
        | CommentThread
        | undefined;
      if (!existing) {
        return { reason: 'thread-not-found', status: 'invalid' };
      }
      if (!existing.messages.some((m) => m.id === messageId)) {
        return { reason: 'message-not-found', status: 'invalid' };
      }
      const now = new Date().toISOString();
      const bodyValue = normalizeCommentBody(body);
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
      const decision = await runExternalDecision({
        actorId: ed.userId ?? 'anon',
        mutationId: nextMutationId(),
        operation: 'edit',
        previous: existing,
        proposed,
        ...(opts?.signal ? { signal: opts.signal } : {}),
      });
      if (!decision.ok) return decision.result;

      const committed = ed.tx(
        (tx) => {
          tx.setRecord('comments', threadId, decision.thread ?? proposed);
        },
        {
          merge: false,
          origin: 'comments:api:edit',
          ...(opts?.history === 'skip' ? { save: false } : {}),
        }
      );
      if (!committed) return { status: 'rejected' };
      notifyAll({ anchors: false, attachments: false });
      return { status: 'applied', value: undefined };
    };

    const removeThreadImpl = async (
      threadId: string,
      opts?: CommentMutationOptions
    ): Promise<CommentMutationResult> => {
      if (opts?.signal?.aborted) return { status: 'aborted' };
      const existing = ed.read.record('comments', threadId) as
        | CommentThread
        | undefined;
      const decision = await runExternalDecision({
        actorId: ed.userId ?? 'anon',
        mutationId: nextMutationId(),
        operation: 'removeThread',
        previous: existing ?? null,
        proposed: null,
        ...(opts?.signal ? { signal: opts.signal } : {}),
      });
      if (!decision.ok) return decision.result;

      const anchor = readAnchorsRecord()[threadId];
      const committed = ed.tx(
        (tx) => {
          clearCommentMarksForThread(tx, ed, threadId, anchor?.root);
          tx.deleteRecord('comments', threadId);
          tx.deleteRecord('commentAnchors', threadId);
        },
        {
          merge: false,
          origin: 'comments:api:remove-thread',
          ...(opts?.history === 'skip' ? { save: false } : {}),
        }
      );
      if (!committed) return { status: 'rejected' };
      localAnchors.delete(threadId);
      notifyAll();
      return { status: 'applied', value: undefined };
    };

    return {
      activeIds: (): readonly string[] => activeCommentIds,
      anchors: readAnchorsRecord,
      applyRemote: (update: CommentRemoteUpdate): void => {
        ed.tx(
          (tx) => {
            for (const entry of update.upserts ?? []) {
              tx.setRecord('comments', entry.thread.id, entry.thread);
              if (entry.anchor) {
                tx.setRecord('commentAnchors', entry.thread.id, entry.anchor);
                localAnchors.set(entry.thread.id, entry.anchor);
              }
            }
            for (const del of update.deletes ?? []) {
              tx.deleteRecord('comments', del.id);
              tx.deleteRecord('commentAnchors', del.id);
              localAnchors.delete(del.id);
            }
          },
          { merge: false, origin: 'comments:api:remote', save: false }
        );
        notifyAll();
      },
      attachment: (id: string): CommentAttachment | null => {
        const thread = ed.read.record('comments', id) as
          | CommentThread
          | undefined;
        if (!thread) return null;
        if (thread.target.type === 'change') {
          return {
            activeChangeId: thread.target.id,
            groupId: thread.target.id,
            id: thread.target.id,
            ...(thread.target.incarnation
              ? { incarnation: thread.target.incarnation }
              : {}),
            locations: [],
            ...(thread.target.members
              ? { members: thread.target.members }
              : {}),
            ranges: [],
            status: 'pending',
            type: 'change',
          };
        }
        const storedAnchor = readAnchorsRecord()[id];
        const root = storedAnchor?.root;
        const rootNodes = getRootNodes(ed, root);
        const markKey = `comment_${id}`;
        const markedLeaves = collectTextLeavesInDoc(rootNodes).filter(
          ({ node }) => Boolean(node[markKey])
        );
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
          const quote = markedLeaves.map((l) => l.node.text).join('');
          return {
            elementId,
            quote,
            range: {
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
            },
            status: 'attached',
            type: 'range',
          };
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
            const startLeaf = findFirstLeafPathInBlock(
              rootNodes[startBlockIdx],
              [startBlockIdx]
            );
            const endLeaf = findFirstLeafPathInBlock(rootNodes[endBlockIdx], [
              endBlockIdx,
            ]);
            if (startLeaf && endLeaf) {
              return {
                elementId: storedAnchor.start.elementId,
                quote: storedAnchor.quote.exact,
                range: {
                  anchor: {
                    offset: storedAnchor.start.offset,
                    path: startLeaf,
                    ...(root ? { root } : {}),
                  },
                  focus: {
                    offset: storedAnchor.end.offset,
                    path: endLeaf,
                    ...(root ? { root } : {}),
                  },
                },
                status: 'attached',
                type: 'range',
              };
            }
          }
        }
        return { status: 'unavailable', type: 'range' };
      },
      begin: (opts?: Readonly<{ range?: Range }>): PendingComment | null => {
        const range = opts?.range ?? ed.read.selection();
        if (!range) return null;
        const anchor = encodeCommentAnchor(ed, range);
        if (!anchor) return null;
        pendingSeq += 1;
        pendingRangeState = range;
        pendingComment = Object.freeze({
          excerpt: anchor.quote.exact,
          id: `pending-${pendingSeq}`,
        });
        notifyAll({ anchors: false, attachments: false, threads: false });
        return pendingComment;
      },
      cancel: (): void => {
        if (pendingComment === null && pendingRangeState === null) return;
        pendingComment = null;
        pendingRangeState = null;
        notifyAll({ anchors: false, attachments: false, threads: false });
      },
      create: (
        body: CommentBodyValue | string,
        opts?: CommentCreateOptions
      ): Promise<CommentMutationResult<string>> =>
        createThreadImpl({
          body,
          ...(opts?.history ? { history: opts.history } : {}),
          ...(opts?.signal ? { signal: opts.signal } : {}),
          target: {
            ...(pendingRangeState ? { range: pendingRangeState } : {}),
            type: 'range',
          },
        }),
      createThread: createThreadImpl,
      deleteThread: removeThreadImpl,
      edit: editImpl,
      editComment: editImpl,
      getSnapshot: (): CommentsSnapshot => {
        const threads = listThreads();
        const threadIds = threads.map((t) => t.id);
        const visibleThreadIds = threads
          .filter((t) => t.resolution === null && !t.resolved)
          .map((t) => t.id);
        return {
          issues: [],
          pending: pendingComment,
          threadIds,
          visibleThreadIds,
        };
      },
      getThread: (id: string) =>
        ed.read.record('comments', id) as CommentThread | undefined,
      getThreads: (): readonly CommentThread[] => listThreads(),
      idsAt: (
        location: Path | Point | Range | Selection | NodeKey | string | null
      ): readonly string[] => {
        if (!location) return [];
        const found = new Set<string>();
        const addFromPath = (p: Path, root?: string, offset?: number) => {
          const node = ed.read.node(p, root);
          if (node) {
            if (isTextNode(node)) {
              for (const id of extractLeafCommentIds(node)) found.add(id);
            } else if (isElementNode(node)) {
              for (const leaf of collectTextLeavesInDoc([node], p)) {
                for (const id of extractLeafCommentIds(leaf.node)) {
                  found.add(id);
                }
              }
            }
          }
          const blockIdx = p[0];
          if (blockIdx === undefined) return;
          const rootNodes = getRootNodes(ed, root);
          const blockNode = rootNodes[blockIdx];
          const blockId =
            blockNode &&
            isElementNode(blockNode) &&
            typeof blockNode.id === 'string'
              ? blockNode.id
              : `block.${blockIdx}`;
          for (const [id, anchor] of Object.entries(readAnchorsRecord())) {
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
              offset !== undefined &&
              startIdx === endIdx &&
              anchor.start.elementId === blockId
            ) {
              const lo = Math.min(anchor.start.offset, anchor.end.offset);
              const hi = Math.max(anchor.start.offset, anchor.end.offset);
              if (offset >= lo && offset <= hi) found.add(id);
            } else {
              found.add(id);
            }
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
            const [start, end] = orderRangeEndpoints(location);
            const leaves = collectTextLeavesInDoc(getRootNodes(ed, root));
            for (const leaf of leaves) {
              if (
                pathCompare(leaf.path, start.path) >= 0 &&
                pathCompare(leaf.path, end.path) <= 0
              ) {
                for (const id of extractLeafCommentIds(leaf.node)) {
                  found.add(id);
                }
              }
            }
            addFromPath(start.path, root, start.offset);
          }
        }
        return [...found];
      },
      listThreads,
      pendingRange: (): Range | null => pendingRangeState,
      removeMessage: async (
        threadId: string,
        messageId: string,
        opts?: CommentMutationOptions
      ): Promise<CommentMutationResult> => {
        if (opts?.signal?.aborted) return { status: 'aborted' };
        const existing = ed.read.record('comments', threadId) as
          | CommentThread
          | undefined;
        if (!existing) {
          return { reason: 'thread-not-found', status: 'invalid' };
        }
        if (!existing.messages.some((m) => m.id === messageId)) {
          return { reason: 'message-not-found', status: 'invalid' };
        }
        const nextMessages = existing.messages.filter(
          (m) => m.id !== messageId
        );
        const proposed: CommentThread | null =
          nextMessages.length === 0
            ? null
            : { ...existing, messages: nextMessages };
        const decision = await runExternalDecision({
          actorId: ed.userId ?? 'anon',
          mutationId: nextMutationId(),
          operation: 'removeMessage',
          previous: existing,
          proposed,
          ...(opts?.signal ? { signal: opts.signal } : {}),
        });
        if (!decision.ok) return decision.result;

        const nextThread = decision.thread;
        const anchor = readAnchorsRecord()[threadId];
        const committed = ed.tx(
          (tx) => {
            if (!nextThread) {
              clearCommentMarksForThread(tx, ed, threadId, anchor?.root);
              tx.deleteRecord('comments', threadId);
              tx.deleteRecord('commentAnchors', threadId);
            } else {
              tx.setRecord('comments', threadId, nextThread);
            }
          },
          {
            merge: false,
            origin: 'comments:api:remove-message',
            ...(opts?.history === 'skip' ? { save: false } : {}),
          }
        );
        if (!committed) return { status: 'rejected' };
        if (!nextThread) localAnchors.delete(threadId);
        notifyAll();
        return { status: 'applied', value: undefined };
      },
      removeThread: removeThreadImpl,
      reopen: async (
        threadId: string,
        opts?: CommentMutationOptions
      ): Promise<CommentMutationResult> => {
        if (opts?.signal?.aborted) return { status: 'aborted' };
        const existing = ed.read.record('comments', threadId) as
          | CommentThread
          | undefined;
        if (!existing) {
          return { reason: 'thread-not-found', status: 'invalid' };
        }
        const proposed: CommentThread = {
          ...existing,
          resolution: null,
          resolved: false,
        };
        const decision = await runExternalDecision({
          actorId: ed.userId ?? 'anon',
          mutationId: nextMutationId(),
          operation: 'reopen',
          previous: existing,
          proposed,
          ...(opts?.signal ? { signal: opts.signal } : {}),
        });
        if (!decision.ok) return decision.result;

        const committed = ed.tx(
          (tx) => {
            tx.setRecord('comments', threadId, decision.thread ?? proposed);
          },
          {
            merge: false,
            origin: 'comments:api:reopen',
            ...(opts?.history === 'skip' ? { save: false } : {}),
          }
        );
        if (!committed) return { status: 'rejected' };
        notifyAll({ anchors: false, attachments: false });
        return { status: 'applied', value: undefined };
      },
      reply: async (
        threadId: string,
        body: CommentBodyValue | string,
        opts?: CommentMutationOptions
      ): Promise<CommentMutationResult<string>> => {
        if (opts?.signal?.aborted) return { status: 'aborted' };
        const existing = ed.read.record('comments', threadId) as
          | CommentThread
          | undefined;
        if (!existing) {
          return { reason: 'thread-not-found', status: 'invalid' };
        }
        const messageId = `${threadId}-msg-${existing.messages.length}`;
        const now = new Date().toISOString();
        const bodyValue = normalizeCommentBody(body);
        const proposed: CommentThread = {
          ...existing,
          messages: [
            ...existing.messages,
            {
              body: bodyValue,
              createdAt: now,
              id: messageId,
              userId: ed.userId ?? 'anon',
            },
          ],
        };
        const decision = await runExternalDecision({
          actorId: ed.userId ?? 'anon',
          mutationId: nextMutationId(),
          operation: 'reply',
          previous: existing,
          proposed,
          ...(opts?.signal ? { signal: opts.signal } : {}),
        });
        if (!decision.ok) return decision.result;

        const committed = ed.tx(
          (tx) => {
            tx.setRecord('comments', threadId, decision.thread ?? proposed);
          },
          {
            merge: false,
            origin: 'comments:api:reply',
            ...(opts?.history === 'skip' ? { save: false } : {}),
          }
        );
        if (!committed) return { status: 'rejected' };
        notifyAll({ anchors: false, attachments: false });
        return { status: 'applied', value: messageId };
      },
      resolve: async (
        threadId: string,
        opts?: CommentMutationOptions
      ): Promise<CommentMutationResult> => {
        if (opts?.signal?.aborted) return { status: 'aborted' };
        const existing = ed.read.record('comments', threadId) as
          | CommentThread
          | undefined;
        if (!existing) {
          return { reason: 'thread-not-found', status: 'invalid' };
        }
        const proposed: CommentThread = {
          ...existing,
          resolution: {
            resolvedAt: new Date().toISOString(),
            userId: ed.userId ?? null,
          },
          resolved: true,
        };
        const decision = await runExternalDecision({
          actorId: ed.userId ?? 'anon',
          mutationId: nextMutationId(),
          operation: 'resolve',
          previous: existing,
          proposed,
          ...(opts?.signal ? { signal: opts.signal } : {}),
        });
        if (!decision.ok) return decision.result;

        const committed = ed.tx(
          (tx) => {
            tx.setRecord('comments', threadId, decision.thread ?? proposed);
          },
          {
            merge: false,
            origin: 'comments:api:resolve',
            ...(opts?.history === 'skip' ? { save: false } : {}),
          }
        );
        if (!committed) return { status: 'rejected' };
        notifyAll({ anchors: false, attachments: false });
        return { status: 'applied', value: undefined };
      },
      setActive: (ids: readonly string[] | string | null): void => {
        activeCommentIds =
          ids === null ? [] : typeof ids === 'string' ? [ids] : [...ids];
        for (const listener of [...activeListeners]) listener();
      },
      setData: async (
        threadId: string,
        data: CommentData | null | undefined,
        opts?: CommentMutationOptions & Readonly<{ messageId?: string }>
      ): Promise<CommentMutationResult> => {
        if (opts?.signal?.aborted) return { status: 'aborted' };
        const existing = ed.read.record('comments', threadId) as
          | CommentThread
          | undefined;
        if (!existing) {
          return { reason: 'thread-not-found', status: 'invalid' };
        }
        const normalizedData = data ?? undefined;
        const proposed: CommentThread = opts?.messageId
          ? {
              ...existing,
              messages: existing.messages.map((m) =>
                m.id === opts.messageId ? { ...m, data: normalizedData } : m
              ),
            }
          : {
              ...existing,
              data: normalizedData,
            };
        const decision = await runExternalDecision({
          actorId: ed.userId ?? 'anon',
          mutationId: nextMutationId(),
          operation: 'setData',
          previous: existing,
          proposed,
          ...(opts?.signal ? { signal: opts.signal } : {}),
        });
        if (!decision.ok) return decision.result;

        const committed = ed.tx(
          (tx) => {
            tx.setRecord('comments', threadId, decision.thread ?? proposed);
          },
          {
            merge: false,
            origin: 'comments:api:set-data',
            ...(opts?.history === 'skip' ? { save: false } : {}),
          }
        );
        if (!committed) return { status: 'rejected' };
        notifyAll({ anchors: false, attachments: false });
        return { status: 'applied', value: undefined };
      },
      subscribeActive: (listener: () => void): (() => void) => {
        activeListeners.add(listener);
        return () => {
          activeListeners.delete(listener);
        };
      },
      subscribeAnchors: (listener: () => void): (() => void) => {
        anchorListeners.add(listener);
        ensureCommitBridge();
        return () => {
          anchorListeners.delete(listener);
          cleanupCommitBridgeIfIdle();
        };
      },
      subscribeAttachments: (listener: () => void): (() => void) => {
        attachmentListeners.add(listener);
        ensureCommitBridge();
        return () => {
          attachmentListeners.delete(listener);
          cleanupCommitBridgeIfIdle();
        };
      },
      subscribeSnapshot: (listener: () => void): (() => void) => {
        snapshotListeners.add(listener);
        ensureCommitBridge();
        return () => {
          snapshotListeners.delete(listener);
          cleanupCommitBridgeIfIdle();
        };
      },
      subscribeThreads: (listener: () => void): (() => void) => {
        threadListeners.add(listener);
        ensureCommitBridge();
        return () => {
          threadListeners.delete(listener);
          cleanupCommitBridgeIfIdle();
        };
      },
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
            const author = ed.userId ?? 'anon';
            const now = new Date().toISOString();
            const leaf = ed.read.node(leafPath);
            const excerpt = leaf && isTextNode(leaf) ? leaf.text : '';
            const thread: CommentThread = {
              authorId: author,
              body,
              createdAt: now,
              excerpt,
              id,
              messages: [
                {
                  body: [{ children: [{ text: body }], type: 'paragraph' }],
                  createdAt: now,
                  id: `${id}-msg-0`,
                  userId: author,
                },
              ],
              resolution: null,
              resolved: false,
              target: { type: 'range' },
              userId: author,
            };
            tx.setRecord('comments', id, thread);
          },
          { merge: false, origin: 'comments:add' }
        );
      },
      removeComment: (leafPath: Path, id: string) => {
        ed.tx(
          (tx) => {
            const leaf = ed.read.node(leafPath);
            const targetKey = `comment_${id}`;
            const hasOtherComments =
              leaf &&
              isTextNode(leaf) &&
              Object.keys(leaf).some(
                (k) =>
                  k.startsWith('comment_') &&
                  k !== targetKey &&
                  leaf[k] !== undefined
              );
            tx.setLeafMarks(leafPath, {
              ...(hasOtherComments ? {} : { comment: undefined }),
              [targetKey]: undefined,
            });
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
  key: 'comments',
  options: defaultCommentsOptions,
});

export { CommentsPlugin as BaseCommentsPlugin };

export function encodeCommentAnchor(anchor: CommentAnchor): string;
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
  const [start, end] = orderRangeEndpoints(range);
  const root = start.root ?? end.root;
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

  let exact = '';
  let prefix: string | undefined;
  let suffix: string | undefined;

  if (pathEquals(start.path, end.path) && isTextNode(startLeaf)) {
    const lo = Math.max(0, Math.min(start.offset, startLeaf.text.length));
    const hi = Math.max(lo, Math.min(end.offset, startLeaf.text.length));
    exact = startLeaf.text.slice(lo, hi);
    if (lo > 0) prefix = startLeaf.text.slice(Math.max(0, lo - 32), lo);
    if (hi < startLeaf.text.length) {
      suffix = startLeaf.text.slice(
        hi,
        Math.min(startLeaf.text.length, hi + 32)
      );
    }
  } else {
    const leaves = collectTextLeavesInDoc(getRootNodes(editor, root));
    const parts: string[] = [];
    for (const { node, path } of leaves) {
      if (
        pathCompare(path, start.path) < 0 ||
        pathCompare(path, end.path) > 0
      ) {
        continue;
      }
      const lo = pathEquals(path, start.path)
        ? Math.max(0, Math.min(start.offset, node.text.length))
        : 0;
      const hi = pathEquals(path, end.path)
        ? Math.max(lo, Math.min(end.offset, node.text.length))
        : node.text.length;
      if (pathEquals(path, start.path) && lo > 0) {
        prefix = node.text.slice(Math.max(0, lo - 32), lo);
      }
      if (pathEquals(path, end.path) && hi < node.text.length) {
        suffix = node.text.slice(hi, Math.min(node.text.length, hi + 32));
      }
      parts.push(node.text.slice(lo, hi));
    }
    exact = parts.join('');
  }

  return {
    end: { elementId: endId, offset: end.offset },
    quote: {
      exact,
      ...(prefix ? { prefix } : {}),
      ...(suffix ? { suffix } : {}),
    },
    ...(root ? { root } : {}),
    start: { elementId: startId, offset: start.offset },
  };
}

export function fitCommentBody(
  body: CommentBodyValue,
  options?: FitCommentBodyOptions
): CommentBodyValue;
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
  if (!Array.isArray(body) || body.length === 0) {
    return [{ children: [{ text: '' }], type: 'paragraph' }];
  }
  return body;
}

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

function rejectComment(code: string, reason = code): CommentCommandDecision {
  return { code, ok: false, reason };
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
  const keys = new Set([...Object.keys(prevObj), ...Object.keys(nextObj)]);
  for (const key of keys) {
    if (key === 'reactions') continue;
    if (!sameValue(prevObj[key], nextObj[key])) return false;
  }
  const prevReactions = isPlainRecord(prevObj.reactions)
    ? prevObj.reactions
    : {};
  const nextReactions = isPlainRecord(nextObj.reactions)
    ? nextObj.reactions
    : {};
  const emojiKeys = new Set([
    ...Object.keys(prevReactions),
    ...Object.keys(nextReactions),
  ]);
  for (const emoji of emojiKeys) {
    const prevList = Array.isArray(prevReactions[emoji])
      ? (prevReactions[emoji] as unknown[])
      : [];
    const nextList = Array.isArray(nextReactions[emoji])
      ? (nextReactions[emoji] as unknown[])
      : [];
    if (
      !prevList.every((v) => typeof v === 'string') ||
      !nextList.every((v) => typeof v === 'string')
    ) {
      return false;
    }
    const prevOthers = prevList.filter((u) => u !== actorId);
    const nextOthers = nextList.filter((u) => u !== actorId);
    if (!sameValue(prevOthers, nextOthers)) return false;
  }
  return true;
}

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

  switch (command.kind) {
    case 'create': {
      const { thread } = command;
      if (current) return rejectComment('thread-exists');
      const first = thread.messages[0];
      if (
        !first ||
        thread.messages.length !== 1 ||
        first.userId !== thread.userId ||
        !(
          first.userId === actorId ||
          canCreateMessage?.(first, actorId, { kind: 'create', thread })
        ) ||
        !isValidBody(first.body)
      ) {
        return rejectComment('invalid');
      }
      return { ok: true };
    }
    case 'reply': {
      if (!current) return rejectComment('thread-missing');
      if (current.resolution) return rejectComment('thread-resolved');
      if (
        current.messages.some((message) => message.id === command.message.id)
      ) {
        return rejectComment('message-exists');
      }
      if (
        !(
          command.message.userId === actorId ||
          canCreateMessage?.(command.message, actorId, {
            kind: 'reply',
            thread: current,
          })
        ) ||
        !isValidBody(command.message.body)
      ) {
        return rejectComment('invalid');
      }
      return { ok: true };
    }
    case 'edit': {
      const stored = current?.messages.find(
        (message) => message.id === command.previous.id
      );
      if (!current || !stored) return rejectComment('message-missing');
      if (!speaksFor(current, stored)) return rejectComment('forbidden');
      if (!isSameCommentMessage(stored, command.previous)) {
        return rejectComment('stale');
      }
      if (!isValidBody(command.message.body)) return rejectComment('invalid');
      return { ok: true };
    }
    case 'resolve':
    case 'reopen': {
      if (!current) return rejectComment('thread-missing');
      if (
        (current.resolution === null) !==
        (command.previous.resolution === null)
      ) {
        return rejectComment('stale');
      }
      return { ok: true };
    }
    case 'removeMessage': {
      const stored = current?.messages.find(
        (message) => message.id === command.previous.id
      );
      if (!current || !stored) return rejectComment('message-missing');
      if (!(speaksFor(current, stored) || isOwner)) {
        return rejectComment('forbidden');
      }
      if (!isSameCommentMessage(stored, command.previous)) {
        return rejectComment('stale');
      }
      if (current.messages.length < 2) return rejectComment('stale');
      return { ok: true };
    }
    case 'removeThread': {
      if (!current) return rejectComment('thread-missing');
      const first = current.messages[0];
      const isLastMessageAuthor =
        current.messages.length === 1 && first?.userId === actorId;
      if (
        current.userId !== actorId &&
        !(first && canSpeakFor?.(current, first, actorId)) &&
        !isLastMessageAuthor &&
        !isOwner
      ) {
        return rejectComment('forbidden');
      }
      if (!isSameCommentThread(current, command.previous)) {
        return rejectComment('stale');
      }
      return { ok: true };
    }
    case 'setMessageData': {
      const stored = current?.messages.find(
        (message) => message.id === command.previous.id
      );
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
