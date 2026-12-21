import {
  type Commit,
  definePlugin,
  type Descendant,
  type Editor,
  getProjectedNodeOrigin,
  isElementNode,
  isTextNode,
  type NodeKey,
  type Path,
  pathCompare,
  pathEquals,
  type Point,
  type Range,
  type Selection,
  SelectionApi,
  type SessionHost,
} from '../../core';
import { EDITOR_INTERNALS, getRawSession } from '../../core/commit-pipeline';
import { registerCollabHistory } from '../../history/rebase';
import { normalizeCommentBody } from './admission';
import { refreshSharedCommentAnchors } from './anchors';
import {
  applyRemoteUpdate,
  beginPendingComment,
  cancelPendingComment,
  createFromPending,
  createThreadImpl,
} from './commands-create';
import {
  discardOrphanAnchor,
  editThreadMessage,
  removeThread,
  removeThreadMessage,
  replyToThread,
  setThreadData,
  setThreadResolution,
} from './commands-thread';
import {
  ensureCommitBridge,
  handleCommit,
  makeSubscribe,
  subscribeAttachments,
} from './commit-bridge';
import { ensureHistoryRegistered } from './history';
import {
  clearCommentMarksForThread,
  getRootEditor,
  isRootLocked,
  orderRangeEndpoints,
  toDocRoot,
} from './outcomes';
import {
  findCommentIdsAt,
  readCommentAnchors,
  readPendingRange,
  readThreadAttachment,
  setActiveComments,
} from './queries';
import {
  computeSnapshot,
  createCommentsApiContext,
  getSessionState,
  getStoredThread,
  listThreads,
  seedInitialComments,
  SHARED_COMMENT_SESSION_STATES,
} from './state';
import type {
  AttachmentChange,
  CommentAnchor,
  CommentAnchors,
  CommentBodyValue,
  CommentCreateOptions,
  CommentData,
  CommentMutationOptions,
  CommentRemoteUpdate,
  CommentsPluginOptions,
  CommentThread,
  CreateCommentThreadInput,
} from './types';

const defaultCommentsOptions: CommentsPluginOptions = {};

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
    const ctx = createCommentsApiContext(editor, options, state);
    ctx.ensureCommitBridge = () => ensureCommitBridge(ctx);
    ctx.ensureHistoryRegistered = () => ensureHistoryRegistered(ctx);

    seedInitialComments(ctx);

    const initSessionState = getSessionState(ctx);
    if (!initSessionState.onCommit || ctx.ed === ctx.rootEd) {
      initSessionState.onCommit = (commit: Commit) => handleCommit(ctx, commit);
    }
    if (
      initSessionState.localAnchors.size > 0 ||
      initSessionState.localThreads.size > 0
    ) {
      ensureCommitBridge(ctx);
    }
    ensureHistoryRegistered(ctx);

    const subscribeSnapshotBase = makeSubscribe(
      ctx,
      (st) => st.snapshotListeners
    );
    const editImpl = (
      threadId: string,
      messageId: string,
      body: CommentBodyValue | string,
      opts?: CommentMutationOptions
    ) => editThreadMessage(ctx, threadId, messageId, body, opts);
    const removeThreadImpl = (
      threadId: string,
      opts?: CommentMutationOptions
    ) => removeThread(ctx, threadId, opts);

    return {
      activeIds: (): readonly string[] => ctx.presentation.ids,
      anchors: (): CommentAnchors => readCommentAnchors(ctx),
      applyRemote: (input: CommentRemoteUpdate): boolean =>
        applyRemoteUpdate(ctx, input),
      attachment: (id: string) => readThreadAttachment(ctx, id),
      begin: (opts?: Range | Readonly<{ range?: Range }>): boolean =>
        beginPendingComment(ctx, opts),
      cancel: (): void => cancelPendingComment(ctx),
      create: (body: CommentBodyValue | string, opts?: CommentCreateOptions) =>
        createFromPending(ctx, body, opts),
      createThread: (input: CreateCommentThreadInput) =>
        createThreadImpl(ctx, input, null),
      discardOrphan: (id: string) => discardOrphanAnchor(ctx, id),
      deleteThread: removeThreadImpl,
      edit: editImpl,
      editComment: editImpl,
      getSnapshot: () => computeSnapshot(ctx),
      getThread: (id: string) => getStoredThread(ctx, id),
      getThreads: (): readonly CommentThread[] => listThreads(ctx),
      idsAt: (
        location: Path | Point | Range | Selection | NodeKey | string | null
      ): readonly string[] => findCommentIdsAt(ctx, location),
      listThreads: () => listThreads(ctx),
      pendingRange: (): Range | null => readPendingRange(ctx),
      removeMessage: (
        threadId: string,
        messageId: string,
        opts?: CommentMutationOptions
      ) => removeThreadMessage(ctx, threadId, messageId, opts),
      removeThread: removeThreadImpl,
      reopen: (threadId: string, opts?: CommentMutationOptions) =>
        setThreadResolution(ctx, threadId, false, opts),
      reply: (
        threadId: string,
        body: CommentBodyValue | string,
        opts?: CommentMutationOptions & { data?: CommentData }
      ) => replyToThread(ctx, threadId, body, opts),
      resolve: (threadId: string, opts?: CommentMutationOptions) =>
        setThreadResolution(ctx, threadId, true, opts),
      setActive: (ids: readonly string[] | string | null): void =>
        setActiveComments(ctx, ids),
      setData: (
        threadId: string,
        data: CommentData | null | undefined,
        opts?: CommentMutationOptions & Readonly<{ messageId?: string }>
      ) => setThreadData(ctx, threadId, data, opts),
      subscribeActive: makeSubscribe(ctx, () => ctx.activeListeners),
      subscribeAnchors: makeSubscribe(ctx, (st) => st.anchorListeners),
      subscribeAttachments: (listener: (change: AttachmentChange) => void) =>
        subscribeAttachments(ctx, listener),
      subscribeSnapshot: (listener: () => void): (() => void) => {
        const st = getSessionState(ctx);
        if (st.snapshotListeners.size === 0) {
          st.lastNotifiedSnapshot = computeSnapshot(ctx);
        }
        return subscribeSnapshotBase(listener);
      },
      subscribeThread: (id: string, listener: () => void) =>
        makeSubscribe(
          ctx,
          (st) => st.threadListeners
        )((change) => {
          if (change.ids.includes(id)) listener();
        }),
      subscribeThreads: makeSubscribe(ctx, (st) => st.threadListeners),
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
