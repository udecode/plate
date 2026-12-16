import {
  definePlugin,
  type Descendant,
  type Editor,
  type ElementNode,
  getPlainText,
  getRawSessionId,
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
  if (!value || typeof value !== 'object') return false;
  const rec = value as Record<string, unknown>;
  if (rec.type === 'range') return true;
  return (
    rec.type === 'change' && typeof rec.id === 'string' && rec.id.length > 0
  );
}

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
  const read = editor.read as Editor['read'] & {
    readonly readOnly?: () => boolean;
    readonly view?: { readonly isReadOnly?: () => boolean };
  };
  if (typeof read.readOnly === 'function' && read.readOnly()) return true;
  if (typeof read.view?.isReadOnly === 'function' && read.view.isReadOnly()) {
    return true;
  }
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
  root?: string
): Point | null {
  const leaves = collectLeavesInBlock(block, blockIndex);
  if (leaves.length === 0) return null;
  const clamped = Math.max(0, blockOffset);
  let cursor = 0;
  for (let i = 0; i < leaves.length; i += 1) {
    const leaf = leaves[i];
    const len = leaf.node.text.length;
    if (clamped <= cursor + len || i === leaves.length - 1) {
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

/**
 * Comments plugin storing threads in DocumentSession.records['comments']
 * and attaching Lane 2 DOM semantic attribute spans (`comment_<id>` -> `[data-comment-id]`).
 */
export const CommentsPlugin = definePlugin({
  api: ({ editor, options }) => {
    const ed = editor;
    const resolvedOptions = options ?? {};
    let mutationSeq = 0;
    let messageSeq = 0;
    let pendingSeq = 0;

    interface SessionCommentsState {
      activeCommentIds: readonly string[];
      readonly localAnchors: Map<string, CommentAnchor>;
      pendingComment: PendingComment | null;
      pendingRangeState: Range | null;
    }
    const sessionStates = new Map<string, SessionCommentsState>();
    const getSessionState = (): SessionCommentsState => {
      const sessionId = getRawSessionId(ed);
      let st = sessionStates.get(sessionId);
      if (!st) {
        if (sessionStates.size >= 64) {
          const oldest = sessionStates.keys().next().value;
          if (oldest !== undefined) sessionStates.delete(oldest);
        }
        st = {
          activeCommentIds: [],
          localAnchors: new Map(),
          pendingComment: null,
          pendingRangeState: null,
        };
        sessionStates.set(sessionId, st);
      }
      return st;
    };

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
    if (initialComments) {
      const initAnchors = getSessionState().localAnchors;
      for (const [anchorId, anchor] of Object.entries(
        initialComments.anchors ?? {}
      )) {
        initAnchors.set(anchorId, anchor);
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

    type NotifyScope = Readonly<{
      anchors?: boolean;
      attachments?: boolean;
      snapshot?: boolean;
      threads?: boolean;
    }>;

    const notifyAll = (opts?: NotifyScope) => {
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
        if (commit.sessionSwapped) {
          for (const l of [...activeListeners]) l();
          notifyAll();
          return;
        }
        if (!commit.docChanged) return;
        const origin = commit.meta.origin ?? '';
        if (origin.startsWith('comments:api:')) return;
        notifyAll();
      });
    };
    const cleanupCommitBridgeIfIdle = () => {
      if (
        commitUnsub &&
        activeListeners.size === 0 &&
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

    const resolveHistoryMode = (
      override?: CommentHistoryMode
    ): CommentHistoryMode | undefined =>
      override ??
      resolvedOptions.history ??
      resolvedOptions.initialState?.history;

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
      const { signal } = request;
      if (signal?.aborted) {
        return { ok: false, result: { status: 'aborted' } };
      }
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
          // Suppress late unhandled rejections if abort wins the race.
          callPromise.catch(() => {});
          // Check immediately after invoking mutator() in case it aborted synchronously.
          if (signal.aborted) {
            return { ok: false, result: { status: 'aborted' } };
          }
          const abortPromise = new Promise<'__aborted__'>((resolve) => {
            onAbort = () => resolve('__aborted__');
            signal.addEventListener('abort', onAbort, { once: true });
          });
          const raced = await Promise.race([callPromise, abortPromise]);
          if (raced === '__aborted__' || signal.aborted) {
            return { ok: false, result: { status: 'aborted' } };
          }
          decision = raced;
        } else {
          decision = await callPromise;
        }
      } catch (error) {
        if (signal?.aborted) {
          return { ok: false, result: { status: 'aborted' } };
        }
        return {
          ok: false,
          result: {
            code: error instanceof Error ? error.message : 'rejected',
            status: 'rejected',
          },
        };
      } finally {
        if (signal && onAbort) {
          signal.removeEventListener('abort', onAbort);
        }
      }
      if (signal?.aborted) {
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
          const hasExplicitThread = 'thread' in rec;
          const committedThread = hasExplicitThread
            ? (rec.thread as CommentThread | null)
            : request.proposed;
          const version =
            typeof rec.version === 'number' ? rec.version : undefined;
          return {
            hasExplicitThread,
            ok: true,
            thread: committedThread,
            version,
          };
        }
      }
      return {
        hasExplicitThread: false,
        ok: true,
        thread: request.proposed,
      };
    };

    const listThreads = (): CommentThread[] => {
      const col = ed.read.records().comments ?? {};
      return Object.values(col).filter(isValidCommentThread);
    };

    const readAnchorsRecord = (): CommentAnchors => {
      const threads = ed.read.records().comments ?? {};
      const storedAnchors = (ed.read.records().commentAnchors ?? {}) as Record<
        string,
        CommentAnchor
      >;
      const sessionAnchors = getSessionState().localAnchors;
      const out: Record<string, CommentAnchor> = Object.create(null) as Record<
        string,
        CommentAnchor
      >;
      for (const id of Object.keys(threads)) {
        if (!isSafeObjectKey(id) || !Object.hasOwn(threads, id)) continue;
        const anchor =
          (Object.hasOwn(storedAnchors, id) ? storedAnchors[id] : undefined) ??
          sessionAnchors.get(id);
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

    const withDecisionVersion = (
      thread: CommentThread,
      version: number | undefined
    ): CommentThread =>
      version !== undefined ? { ...thread, version } : thread;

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
      const startSessionId = getRawSessionId(ed);
      const initialAnchor = readAnchorsRecord()[cfg.threadId];
      if (isEditorReadOnlyOrRootLocked(ed, initialAnchor?.root)) {
        return { status: 'rejected' };
      }
      const rawExisting = ed.read.record('comments', cfg.threadId);
      const existing = isValidCommentThread(rawExisting)
        ? rawExisting
        : undefined;
      const built = cfg.buildProposed(existing);
      if (!built.ok) return built.result;

      const decision = await runExternalDecision({
        actorId: ed.userId ?? 'anon',
        mutationId: nextMutationId(),
        operation: cfg.operation,
        previous: built.previous,
        proposed: built.proposed,
        ...(cfg.opts?.signal ? { signal: cfg.opts.signal } : {}),
      });
      if (!decision.ok) return decision.result;
      if (cfg.opts?.signal?.aborted) return { status: 'aborted' };
      if (getRawSessionId(ed) !== startSessionId) return { status: 'stale' };

      const anchor = readAnchorsRecord()[cfg.threadId];
      if (isEditorReadOnlyOrRootLocked(ed, anchor?.root)) {
        return { status: 'rejected' };
      }

      const rawLatest = ed.read.record('comments', cfg.threadId);
      const latest = isValidCommentThread(rawLatest) ? rawLatest : undefined;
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

      const historyMode = resolveHistoryMode(cfg.opts?.history);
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
      if (!nextThread) getSessionState().localAnchors.delete(cfg.threadId);
      notifyAll(nextThread ? cfg.notify : undefined);
      return { status: 'applied', value: built.value };
    };

    const createThreadImpl = async (
      input: CreateCommentThreadInput
    ): Promise<CommentMutationResult<string>> => {
      if (input.signal?.aborted) {
        return { status: 'aborted' };
      }
      const startSessionId = getRawSessionId(ed);
      const sessionState = getSessionState();
      mutationSeq += 1;
      const id = input.id ?? `comment-${Date.now()}-${mutationSeq}`;
      if (!id || !isSafeObjectKey(id)) {
        return { reason: 'invalid-id', status: 'invalid' };
      }
      const existing = ed.read.record('comments', id);
      if (existing) {
        return { reason: 'duplicate-id', status: 'invalid' };
      }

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

      const author = ed.userId ?? 'anon';
      const now = new Date().toISOString();
      const bodyValue = normalizeCommentBody(input.body);

      let targetRange: Range | null = null;
      let anchor: CommentAnchor | undefined;
      let target: CommentTarget =
        input.target.type === 'change' ? input.target : { type: 'range' };

      if (input.target.type === 'range') {
        const rawSel = ed.read.selection();
        const fallbackSel = RangeApi.isRange(rawSel) ? rawSel : null;
        targetRange =
          input.target.range ?? sessionState.pendingRangeState ?? fallbackSel;
        if (!targetRange) {
          return { reason: 'anchor-unavailable', status: 'invalid' };
        }
        const encoded = encodeCommentAnchor(ed, targetRange);
        if (!encoded) {
          return { reason: 'invalid-range', status: 'invalid' };
        }
        anchor = encoded;
      } else if (input.target.type === 'element') {
        if (
          input.target.occurrence !== undefined &&
          (typeof input.target.occurrence !== 'number' ||
            !Number.isInteger(input.target.occurrence) ||
            input.target.occurrence < 1)
        ) {
          return { reason: 'invalid-occurrence', status: 'invalid' };
        }
        const docRoot = toDocRoot(input.target.root);
        const rootNodes = getRootNodes(ed, docRoot);
        const blockIdx = findBlockIndexByElementId(rootNodes, input.target.id);
        if (blockIdx === -1) {
          return { reason: 'element-not-found', status: 'invalid' };
        }
        const block = rootNodes[blockIdx];
        if (typeof input.target.quote === 'string' && input.target.quote) {
          const quotedRange = findQuoteRangeInBlock(
            block,
            blockIdx,
            input.target.quote,
            input.target.occurrence ?? 1,
            docRoot
          );
          if (!quotedRange) {
            return { reason: 'quote-not-found', status: 'invalid' };
          }
          targetRange = quotedRange;
          anchor = encodeCommentAnchor(ed, targetRange) ?? undefined;
        } else {
          const firstLeafPath = findFirstLeafPathInBlock(block, [blockIdx]);
          if (firstLeafPath) {
            const leafNode = ed.read.node(firstLeafPath, docRoot);
            const textLen =
              leafNode && isTextNode(leafNode) ? leafNode.text.length : 0;
            targetRange = {
              anchor: {
                offset: 0,
                path: firstLeafPath,
                ...(docRoot ? { root: docRoot } : {}),
              },
              focus: {
                offset: textLen,
                path: firstLeafPath,
                ...(docRoot ? { root: docRoot } : {}),
              },
            };
            anchor = encodeCommentAnchor(ed, targetRange) ?? undefined;
          }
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
      if (input.signal?.aborted) return { status: 'aborted' };
      if (getRawSessionId(ed) !== startSessionId) return { status: 'stale' };
      if (isEditorReadOnlyOrRootLocked(ed, targetRoot)) {
        return { status: 'rejected' };
      }

      // Honor explicit `{ status: 'commit', thread: null }` from an external mutator without storing a thread.
      if (decision.hasExplicitThread && decision.thread === null) {
        return { status: 'rejected' };
      }

      const committedThread = withDecisionVersion(
        decision.thread ?? proposed,
        decision.version
      );
      if (!isSafeObjectKey(committedThread.id)) {
        return { reason: 'invalid-id', status: 'invalid' };
      }
      if (ed.read.record('comments', committedThread.id)) {
        return { reason: 'duplicate-id', status: 'invalid' };
      }

      const historyMode = resolveHistoryMode(input.history);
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
        sessionState.localAnchors.set(committedThread.id, anchor);
      }
      if (
        sessionState.pendingComment !== null ||
        sessionState.pendingRangeState !== null
      ) {
        sessionState.pendingComment = null;
        sessionState.pendingRangeState = null;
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
          if (!existing) {
            return {
              ok: false,
              result: { reason: 'thread-not-found', status: 'invalid' },
            };
          }
          if (!existing.messages.some((m) => m.id === messageId)) {
            return {
              ok: false,
              result: { reason: 'message-not-found', status: 'invalid' },
            };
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
          if (!latest) return { ok: false, result: { status: 'stale' } };
          if (!latest.messages.some((m) => m.id === messageId)) {
            return { ok: false, result: { status: 'stale' } };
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
        notify: { anchors: false, attachments: false },
        operation: 'edit',
        opts,
        origin: 'comments:api:edit',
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
        const sessionAnchors = getSessionState().localAnchors;
        for (const entry of validUpserts) {
          if (entry.anchor) {
            sessionAnchors.set(entry.thread.id, entry.anchor);
          }
        }
        for (const del of validDeletes) {
          sessionAnchors.delete(del.id);
        }
        notifyAll();
      },
      attachment: (id: string): CommentAttachment | null => {
        const rawThread = ed.read.record('comments', id);
        if (!isValidCommentThread(rawThread)) return null;
        const thread = rawThread;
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
        const root = toDocRoot(storedAnchor?.root);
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
            const startBlock = rootNodes[startBlockIdx];
            const endBlock = rootNodes[endBlockIdx];
            if (startBlockIdx === endBlockIdx && storedAnchor.quote.exact) {
              const blockText = collectLeavesInBlock(startBlock, startBlockIdx)
                .map((l) => l.node.text)
                .join('');
              const directSlice = blockText.slice(
                storedAnchor.start.offset,
                storedAnchor.end.offset
              );
              if (directSlice !== storedAnchor.quote.exact) {
                const quoteRange = findQuoteRangeInBlock(
                  startBlock,
                  startBlockIdx,
                  storedAnchor.quote.exact,
                  1,
                  root
                );
                if (quoteRange) {
                  return {
                    elementId: storedAnchor.start.elementId,
                    quote: storedAnchor.quote.exact,
                    range: quoteRange,
                    status: 'attached',
                    type: 'range',
                  };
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
              return {
                elementId: storedAnchor.start.elementId,
                quote: storedAnchor.quote.exact,
                range: {
                  anchor: anchorPt,
                  focus: focusPt,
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
        const rawSel = ed.read.selection();
        const range = opts?.range ?? (RangeApi.isRange(rawSel) ? rawSel : null);
        if (!range) return null;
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
        const pendingRange = getSessionState().pendingRangeState;
        return createThreadImpl({
          body,
          ...(opts?.history ? { history: opts.history } : {}),
          ...(opts?.signal ? { signal: opts.signal } : {}),
          target: {
            ...(pendingRange ? { range: pendingRange } : {}),
            type: 'range',
          },
        });
      },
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
          pending: getSessionState().pendingComment,
          threadIds,
          visibleThreadIds,
        };
      },
      getThread: (id: string) => {
        if (!id || !isSafeObjectKey(id)) return undefined;
        const rec = ed.read.record('comments', id);
        return isValidCommentThread(rec) ? rec : undefined;
      },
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
          if (!blockNode) return;
          const blockId =
            isElementNode(blockNode) && typeof blockNode.id === 'string'
              ? blockNode.id
              : `block.${blockIdx}`;
          // Collect thread IDs that have live leaf marks anywhere in this root so drifted fallback anchors cannot create false hits.
          const rootLeaves = collectTextLeavesInDoc(rootNodes);
          const markedThreadIds = new Set<string>();
          for (const leaf of rootLeaves) {
            for (const id of extractLeafCommentIds(leaf.node)) {
              markedThreadIds.add(id);
            }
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
      pendingRange: (): Range | null => getSessionState().pendingRangeState,
      removeMessage: (
        threadId: string,
        messageId: string,
        opts?: CommentMutationOptions
      ): Promise<CommentMutationResult> =>
        runThreadMutation<undefined>({
          buildProposed: (existing) => {
            if (!existing) {
              return {
                ok: false,
                result: { reason: 'thread-not-found', status: 'invalid' },
              };
            }
            if (!existing.messages.some((m) => m.id === messageId)) {
              return {
                ok: false,
                result: { reason: 'message-not-found', status: 'invalid' },
              };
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
          mergeLatest: (latest, _decided, version) => {
            if (!latest) return { ok: false, result: { status: 'stale' } };
            if (!latest.messages.some((m) => m.id === messageId)) {
              return { ok: false, result: { status: 'stale' } };
            }
            const remaining = latest.messages.filter((m) => m.id !== messageId);
            if (remaining.length === 0) return { ok: true, next: null };
            return {
              ok: true,
              next: withDecisionVersion(
                {
                  ...latest,
                  ...(latest.messages[0]?.id === messageId
                    ? { body: getCommentBodyText(remaining[0].body) }
                    : {}),
                  messages: remaining,
                },
                version
              ),
            };
          },
          operation: 'removeMessage',
          opts,
          origin: 'comments:api:remove-message',
          threadId,
        }),
      removeThread: removeThreadImpl,
      reopen: (
        threadId: string,
        opts?: CommentMutationOptions
      ): Promise<CommentMutationResult> =>
        runThreadMutation<undefined>({
          buildProposed: (existing) => {
            if (!existing) {
              return {
                ok: false,
                result: { reason: 'thread-not-found', status: 'invalid' },
              };
            }
            return {
              ok: true,
              previous: existing,
              proposed: {
                ...existing,
                resolution: null,
                resolved: false,
              },
              value: undefined,
            };
          },
          mergeLatest: (latest, decided, version) => {
            if (!latest) return { ok: false, result: { status: 'stale' } };
            return {
              ok: true,
              next: withDecisionVersion(
                {
                  ...latest,
                  resolution: decided?.resolution ?? null,
                  resolved: decided?.resolved ?? false,
                },
                version
              ),
            };
          },
          notify: { anchors: false, attachments: false },
          operation: 'reopen',
          opts,
          origin: 'comments:api:reopen',
          threadId,
        }),
      reply: (
        threadId: string,
        body: CommentBodyValue | string,
        opts?: CommentMutationOptions
      ): Promise<CommentMutationResult<string>> => {
        const now = new Date().toISOString();
        const bodyValue = normalizeCommentBody(body);
        const actor = ed.userId ?? 'anon';
        let createdMsg: CommentMessage | null = null;
        return runThreadMutation<string>({
          buildProposed: (existing) => {
            if (!existing) {
              return {
                ok: false,
                result: { reason: 'thread-not-found', status: 'invalid' },
              };
            }
            if (existing.resolution !== null || existing.resolved) {
              return {
                ok: false,
                result: { reason: 'thread-resolved', status: 'invalid' },
              };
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
            if (!latest || !createdMsg) {
              return { ok: false, result: { status: 'stale' } };
            }
            if (latest.resolution !== null || latest.resolved) {
              return { ok: false, result: { status: 'stale' } };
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
          notify: { anchors: false, attachments: false },
          operation: 'reply',
          opts,
          origin: 'comments:api:reply',
          threadId,
        });
      },
      resolve: (
        threadId: string,
        opts?: CommentMutationOptions
      ): Promise<CommentMutationResult> => {
        const resolvedAt = new Date().toISOString();
        const resolvedBy = ed.userId ?? null;
        return runThreadMutation<undefined>({
          buildProposed: (existing) => {
            if (!existing) {
              return {
                ok: false,
                result: { reason: 'thread-not-found', status: 'invalid' },
              };
            }
            return {
              ok: true,
              previous: existing,
              proposed: {
                ...existing,
                resolution: { resolvedAt, userId: resolvedBy },
                resolved: true,
              },
              value: undefined,
            };
          },
          mergeLatest: (latest, decided, version) => {
            if (!latest) return { ok: false, result: { status: 'stale' } };
            return {
              ok: true,
              next: withDecisionVersion(
                {
                  ...latest,
                  resolution: decided?.resolution ?? {
                    resolvedAt,
                    userId: resolvedBy,
                  },
                  resolved: decided?.resolved ?? true,
                },
                version
              ),
            };
          },
          notify: { anchors: false, attachments: false },
          operation: 'resolve',
          opts,
          origin: 'comments:api:resolve',
          threadId,
        });
      },
      setActive: (ids: readonly string[] | string | null): void => {
        getSessionState().activeCommentIds =
          ids === null ? [] : typeof ids === 'string' ? [ids] : [...ids];
        for (const listener of [...activeListeners]) listener();
      },
      setData: (
        threadId: string,
        data: CommentData | null | undefined,
        opts?: CommentMutationOptions & Readonly<{ messageId?: string }>
      ): Promise<CommentMutationResult> => {
        const normalizedData = data ?? undefined;
        return runThreadMutation<undefined>({
          buildProposed: (existing) => {
            if (!existing) {
              return {
                ok: false,
                result: { reason: 'thread-not-found', status: 'invalid' },
              };
            }
            if (
              opts?.messageId &&
              !existing.messages.some((m) => m.id === opts.messageId)
            ) {
              return {
                ok: false,
                result: { reason: 'message-not-found', status: 'invalid' },
              };
            }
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
            return { ok: true, previous: existing, proposed, value: undefined };
          },
          mergeLatest: (latest, decided, version) => {
            if (!latest) return { ok: false, result: { status: 'stale' } };
            if (opts?.messageId) {
              if (!latest.messages.some((m) => m.id === opts.messageId)) {
                return { ok: false, result: { status: 'stale' } };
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
                {
                  ...latest,
                  data: decided ? decided.data : normalizedData,
                },
                version
              ),
            };
          },
          notify: { anchors: false, attachments: false },
          operation: 'setData',
          opts,
          origin: 'comments:api:set-data',
          threadId,
        });
      },
      subscribeActive: (listener: () => void): (() => void) => {
        activeListeners.add(listener);
        ensureCommitBridge();
        return () => {
          activeListeners.delete(listener);
          cleanupCommitBridgeIfIdle();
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
