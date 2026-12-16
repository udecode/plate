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
  type Point,
  type Range,
  sameValue,
  type Selection,
  SelectionApi,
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
  body: CommentBodyValue;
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

export interface CommentsPluginOptions {
  readonly decorate?: Readonly<{
    attributes?: unknown;
    [key: string]: unknown;
  }>;
  readonly initialState?: Partial<CommentsPluginState>;
  readonly [key: string]: unknown;
}

const defaultCommentsOptions: CommentsPluginOptions = {};

/**
 * Comments plugin storing threads in DocumentSession.records['comments']
 * and attaching Lane 2 DOM semantic attribute spans (`comment_<id>` -> `[data-comment-id]`).
 */
export const CommentsPlugin = definePlugin({
  api: ({ editor }) => {
    const ed = editor;
    const listThreads = (): CommentThread[] => {
      const col = ed.read.records().comments ?? {};
      return Object.values(col) as CommentThread[];
    };
    const noopUnsub = (_listener: () => void) => () => {};
    let activeCommentIds: readonly string[] = [];
    const activeListeners = new Set<() => void>();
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
    const createThreadImpl = (
      input: CreateCommentThreadInput
    ): Promise<CommentMutationResult<string>> => {
      const id = input.id ?? `comment-${Date.now()}`;
      const author = ed.userId ?? 'anon';
      const now = new Date().toISOString();
      const thread: CommentThread = {
        authorId: author,
        body: getCommentBodyText(input.body),
        createdAt: now,
        ...(input.data ? { data: input.data } : {}),
        excerpt: input.excerpt ?? '',
        id,
        messages: [
          {
            body: input.body,
            createdAt: now,
            ...(input.data ? { data: input.data } : {}),
            id: `${id}-msg-0`,
            userId: author,
          },
        ],
        resolution: null,
        resolved: false,
        target:
          input.target.type === 'change' ? input.target : { type: 'range' },
        userId: author,
      };
      ed.tx(
        (tx) => {
          tx.setRecord('comments', id, thread);
        },
        { merge: false, origin: 'comments:create' }
      );
      return Promise.resolve({ status: 'applied', value: id });
    };
    return {
      activeIds: (): readonly string[] => activeCommentIds,
      anchors: (): CommentAnchors => ({}),
      applyRemote: (update: CommentRemoteUpdate): void => {
        ed.tx(
          (tx) => {
            for (const entry of update.upserts ?? []) {
              tx.setRecord('comments', entry.thread.id, entry.thread);
            }
            for (const del of update.deletes ?? []) {
              tx.deleteRecord('comments', del.id);
            }
          },
          { merge: false, origin: 'comments:remote' }
        );
      },
      attachment: (_id: string): CommentAttachment | null => null,
      begin: (_options?: Readonly<{ range?: Range }>): PendingComment | null =>
        null,
      cancel: (): void => {},
      create: (
        body: CommentBodyValue,
        options?: CommentCreateOptions
      ): Promise<CommentMutationResult<string>> =>
        createThreadImpl({
          body,
          ...(options?.history ? { history: options.history } : {}),
          ...(options?.signal ? { signal: options.signal } : {}),
          target: { type: 'range' },
        }),
      createThread: createThreadImpl,
      edit: (
        threadId: string,
        messageId: string,
        body: CommentBodyValue,
        options?: CommentMutationOptions
      ): Promise<CommentMutationResult> => {
        const existing = ed.read.record('comments', threadId) as
          | CommentThread
          | undefined;
        if (!existing) {
          return Promise.resolve({
            reason: 'thread-not-found',
            status: 'invalid',
          });
        }
        const now = new Date().toISOString();
        const nextMessages = existing.messages.map((m) =>
          m.id === messageId ? { ...m, body, editedAt: now } : m
        );
        ed.tx(
          (tx) => {
            tx.setRecord('comments', threadId, {
              ...existing,
              messages: nextMessages,
            });
          },
          {
            merge: false,
            origin: 'comments:edit',
            ...(options?.history === 'skip' ? { save: false } : {}),
          }
        );
        return Promise.resolve({ status: 'applied', value: undefined });
      },
      getSnapshot: (): CommentsSnapshot => {
        const threads = listThreads();
        const threadIds = threads.map((t) => t.id);
        const visibleThreadIds = threads
          .filter((t) => t.resolution === null && !t.resolved)
          .map((t) => t.id);
        return {
          issues: [],
          pending: null,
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
        if (Array.isArray(location)) {
          return extractLeafCommentIds(ed.read.node(location as Path));
        }
        if (typeof location === 'object') {
          if ('path' in location && Array.isArray(location.path)) {
            return extractLeafCommentIds(
              ed.read.node(location.path, location.root ?? undefined)
            );
          }
          if ('anchor' in location && location.anchor) {
            return extractLeafCommentIds(
              ed.read.node(location.anchor.path, SelectionApi.root(location))
            );
          }
        }
        return [];
      },
      listThreads,
      pendingRange: (): Range | null => null,
      removeMessage: (
        threadId: string,
        messageId: string,
        options?: CommentMutationOptions
      ): Promise<CommentMutationResult> => {
        const existing = ed.read.record('comments', threadId) as
          | CommentThread
          | undefined;
        if (!existing) {
          return Promise.resolve({
            reason: 'thread-not-found',
            status: 'invalid',
          });
        }
        const nextMessages = existing.messages.filter(
          (m) => m.id !== messageId
        );
        ed.tx(
          (tx) => {
            if (nextMessages.length === 0) {
              tx.deleteRecord('comments', threadId);
            } else {
              tx.setRecord('comments', threadId, {
                ...existing,
                messages: nextMessages,
              });
            }
          },
          {
            merge: false,
            origin: 'comments:remove-message',
            ...(options?.history === 'skip' ? { save: false } : {}),
          }
        );
        return Promise.resolve({ status: 'applied', value: undefined });
      },
      removeThread: (
        threadId: string,
        options?: CommentMutationOptions
      ): Promise<CommentMutationResult> => {
        ed.tx(
          (tx) => {
            tx.deleteRecord('comments', threadId);
          },
          {
            merge: false,
            origin: 'comments:remove-thread',
            ...(options?.history === 'skip' ? { save: false } : {}),
          }
        );
        return Promise.resolve({ status: 'applied', value: undefined });
      },
      reopen: (
        threadId: string,
        options?: CommentMutationOptions
      ): Promise<CommentMutationResult> => {
        const existing = ed.read.record('comments', threadId) as
          | CommentThread
          | undefined;
        if (!existing) {
          return Promise.resolve({
            reason: 'thread-not-found',
            status: 'invalid',
          });
        }
        ed.tx(
          (tx) => {
            tx.setRecord('comments', threadId, {
              ...existing,
              resolution: null,
              resolved: false,
            });
          },
          {
            merge: false,
            origin: 'comments:reopen',
            ...(options?.history === 'skip' ? { save: false } : {}),
          }
        );
        return Promise.resolve({ status: 'applied', value: undefined });
      },
      reply: (
        threadId: string,
        body: CommentBodyValue,
        options?: CommentMutationOptions
      ): Promise<CommentMutationResult<string>> => {
        const existing = ed.read.record('comments', threadId) as
          | CommentThread
          | undefined;
        if (!existing) {
          return Promise.resolve({
            reason: 'thread-not-found',
            status: 'invalid',
          });
        }
        const messageId = `${threadId}-msg-${existing.messages.length}`;
        const now = new Date().toISOString();
        ed.tx(
          (tx) => {
            tx.setRecord('comments', threadId, {
              ...existing,
              messages: [
                ...existing.messages,
                {
                  body,
                  createdAt: now,
                  id: messageId,
                  userId: ed.userId ?? 'anon',
                },
              ],
            });
          },
          {
            merge: false,
            origin: 'comments:reply',
            ...(options?.history === 'skip' ? { save: false } : {}),
          }
        );
        return Promise.resolve({ status: 'applied', value: messageId });
      },
      resolve: (
        threadId: string,
        options?: CommentMutationOptions
      ): Promise<CommentMutationResult> => {
        const existing = ed.read.record('comments', threadId) as
          | CommentThread
          | undefined;
        if (!existing) {
          return Promise.resolve({
            reason: 'thread-not-found',
            status: 'invalid',
          });
        }
        ed.tx(
          (tx) => {
            tx.setRecord('comments', threadId, {
              ...existing,
              resolution: {
                resolvedAt: new Date().toISOString(),
                userId: ed.userId ?? null,
              },
              resolved: true,
            });
          },
          {
            merge: false,
            origin: 'comments:resolve',
            ...(options?.history === 'skip' ? { save: false } : {}),
          }
        );
        return Promise.resolve({ status: 'applied', value: undefined });
      },
      setActive: (ids: readonly string[] | string | null): void => {
        activeCommentIds =
          ids === null ? [] : typeof ids === 'string' ? [ids] : [...ids];
        for (const listener of activeListeners) listener();
      },
      setData: (
        threadId: string,
        data: CommentData | null | undefined,
        options?: CommentMutationOptions & Readonly<{ messageId?: string }>
      ): Promise<CommentMutationResult> => {
        const existing = ed.read.record('comments', threadId) as
          | CommentThread
          | undefined;
        if (!existing) {
          return Promise.resolve({
            reason: 'thread-not-found',
            status: 'invalid',
          });
        }
        const normalizedData = data ?? undefined;
        ed.tx(
          (tx) => {
            if (options?.messageId) {
              tx.setRecord('comments', threadId, {
                ...existing,
                messages: existing.messages.map((m) =>
                  m.id === options.messageId
                    ? { ...m, data: normalizedData }
                    : m
                ),
              });
            } else {
              tx.setRecord('comments', threadId, {
                ...existing,
                data: normalizedData,
              });
            }
          },
          {
            merge: false,
            origin: 'comments:set-data',
            ...(options?.history === 'skip' ? { save: false } : {}),
          }
        );
        return Promise.resolve({ status: 'applied', value: undefined });
      },
      subscribeActive: (listener: () => void): (() => void) => {
        activeListeners.add(listener);
        return () => {
          activeListeners.delete(listener);
        };
      },
      subscribeAnchors: noopUnsub,
      subscribeAttachments: noopUnsub,
      subscribeSnapshot: noopUnsub,
      subscribeThreads: noopUnsub,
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
  const startBlockPath = range.anchor.path.slice(0, 1);
  const endBlockPath = range.focus.path.slice(0, 1);
  const startNode = editor.read.node(startBlockPath);
  const endNode = editor.read.node(endBlockPath);
  const startId =
    startNode && isElementNode(startNode) && typeof startNode.id === 'string'
      ? startNode.id
      : `block.${startBlockPath[0] ?? 0}`;
  const endId =
    endNode && isElementNode(endNode) && typeof endNode.id === 'string'
      ? endNode.id
      : `block.${endBlockPath[0] ?? 0}`;
  const startLeaf = editor.read.node(range.anchor.path);
  const exact =
    startLeaf && isTextNode(startLeaf)
      ? startLeaf.text.slice(
          Math.min(range.anchor.offset, range.focus.offset),
          Math.max(range.anchor.offset, range.focus.offset)
        )
      : '';
  return {
    end: { elementId: endId, offset: range.focus.offset },
    quote: { exact },
    start: { elementId: startId, offset: range.anchor.offset },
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
