import {
  capabilityFacet,
  CommentsPort,
  type Commit,
  commitListener,
  correctionFacet,
  decorationFacet,
  type Descendant,
  type Editor,
  getPluginStore,
  getProjectedNodeOrigin,
  hasPlugin,
  isElementNode,
  isTextNode,
  lastCommitGet,
  lifecycleFacet,
  nodeGet,
  nodeKey,
  type NodeKey,
  type Path,
  pathCompare,
  pathEquals,
  pluginOptions,
  pluginStoreFacet,
  type Point,
  provide,
  type Range,
  recordGet,
  sameValue,
  schemaContribution,
  type Selection,
  selectionRoot,
  type SessionHost,
  SyncPolicyPort,
} from '../../core';
import { EDITOR_INTERNALS, getRawSession } from '../../core/commit-pipeline';
import { defineBuiltinPlugin } from '../../core/plugin';
import { normalizeCommentBody } from './admission';
import { encodeCommentAnchor, refreshSharedCommentAnchors } from './anchors';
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

const defaultCommentsOptions: CommentsPluginOptions = {
  decorate: undefined,
  history: undefined,
  initialComments: undefined,
  initialState: undefined,
  mutate: undefined,
  onMutate: undefined,
  storage: undefined,
};

const COMMENTS_HISTORY_CAPABILITY_ID =
  /*#__PURE__*/
  Symbol.for('platejs.comments.history');

const COMMENTS_RUNTIME_CONFIGS =
  /*#__PURE__*/
  new WeakMap<
    Editor,
    {
      readonly options?: CommentsPluginOptions;
      readonly state?: { readonly get?: () => unknown };
    }
  >();

const COMMENTS_RUNTIMES_BY_SESSION =
  /*#__PURE__*/
  new WeakMap<object, WeakMap<Editor, CommentsEditorRuntime>>();

const createCommentsEditorRuntime = (
  editor: Editor,
  options?: CommentsPluginOptions,
  state?: { readonly get?: () => unknown }
) => {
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
  const removeThreadImpl = (threadId: string, opts?: CommentMutationOptions) =>
    removeThread(ctx, threadId, opts);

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
};

type CommentsEditorRuntime = ReturnType<typeof createCommentsEditorRuntime>;

export function getCommentsEditorRuntime(
  editor: Editor,
  explicitOptions?: CommentsPluginOptions,
  explicitState?: { readonly get?: () => unknown }
): CommentsEditorRuntime {
  const rootEd = getRootEditor(editor);
  const session = getRawSession(rootEd);
  let byEditor = COMMENTS_RUNTIMES_BY_SESSION.get(session);
  if (!byEditor) {
    byEditor = new WeakMap();
    COMMENTS_RUNTIMES_BY_SESSION.set(session, byEditor);
  }
  const existing = byEditor.get(editor);
  if (
    existing &&
    explicitOptions === undefined &&
    explicitState === undefined
  ) {
    return existing;
  }
  const saved =
    COMMENTS_RUNTIME_CONFIGS.get(editor) ??
    COMMENTS_RUNTIME_CONFIGS.get(rootEd);
  const installedOptions = pluginOptions<CommentsPluginOptions>(
    editor,
    'comments'
  );
  const resolvedOptions =
    explicitOptions ??
    saved?.options ??
    installedOptions ??
    defaultCommentsOptions;
  const resolvedState =
    explicitState ?? saved?.state ?? getPluginStore(editor, 'comments');
  if (explicitOptions !== undefined || explicitState !== undefined) {
    COMMENTS_RUNTIME_CONFIGS.set(editor, {
      options: resolvedOptions,
      state: resolvedState,
    });
  }
  const rt = createCommentsEditorRuntime(
    editor,
    resolvedOptions,
    resolvedState
  );
  byEditor.set(editor, rt);
  return rt;
}

export function addCommentOnEditor(
  ed: Editor,
  leafPath: Path,
  id: string,
  body: string
): void {
  ed.tx(
    (tx) => {
      tx.setLeafMarks(leafPath, {
        comment: true,
        [`comment_${id}`]: true,
      });
      const author = ed.userId || 'local';
      const now = new Date().toISOString();
      const leaf = nodeGet(ed, leafPath);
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
}

export function removeCommentOnEditor(
  ed: Editor,
  _leafPath: Path,
  id: string
): void {
  ed.tx(
    (tx) => {
      clearCommentMarksForThread(tx, ed, id);
      tx.deleteRecord('comments', id);
    },
    { merge: false, origin: 'comments:remove' }
  );
}

export function resolveCommentOnEditor(ed: Editor, id: string): void {
  const existing = recordGet(ed, 'comments', id) as CommentThread | undefined;
  if (!existing) return;
  const anchor = recordGet(ed, 'commentAnchors', id) as
    | CommentAnchor
    | undefined;
  if (
    ed.getPort(SyncPolicyPort)?.isReadOnly() ||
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
}

/**
 * Comments plugin storing threads in DocumentSession.records['comments']
 * and attaching Lane 2 DOM semantic attribute spans (`comment_<id>` -> `[data-comment-id]`).
 */
export const CommentsPlugin =
  /*#__PURE__*/
  defineBuiltinPlugin<CommentsPluginOptions>({
    build: ({ options }) => [
      provide(capabilityFacet, {
        createSessionState: (host: SessionHost) => {
          host.registerPort(CommentsPort, {
            activeIds: (ed) => getCommentsEditorRuntime(ed).activeIds(),
            subscribeActive: (ed, listener) =>
              getCommentsEditorRuntime(ed).subscribeActive(listener),
            attachment: (ed, id) => getCommentsEditorRuntime(ed).attachment(id),
            createThread: (ed, input) =>
              getCommentsEditorRuntime(ed).createThread(
                input as Parameters<
                  ReturnType<typeof getCommentsEditorRuntime>['createThread']
                >[0]
              ),
            edit: (ed, threadId, messageId, body, opts) =>
              getCommentsEditorRuntime(ed).edit(
                threadId,
                messageId,
                body as Parameters<
                  ReturnType<typeof getCommentsEditorRuntime>['edit']
                >[2],
                opts as Parameters<
                  ReturnType<typeof getCommentsEditorRuntime>['edit']
                >[3]
              ),
            encodeAnchor: (ed, range) => encodeCommentAnchor(ed, range),
            getThread: (ed, id) => getCommentsEditorRuntime(ed).getThread(id),
            getThreads: (ed) => getCommentsEditorRuntime(ed).getThreads(),
            idsAt: (ed, at) =>
              getCommentsEditorRuntime(ed).idsAt(
                at as Parameters<
                  ReturnType<typeof getCommentsEditorRuntime>['idsAt']
                >[0]
              ),
            removeMessage: (ed, threadId, messageId, opts) =>
              getCommentsEditorRuntime(ed).removeMessage(
                threadId,
                messageId,
                opts as Parameters<
                  ReturnType<typeof getCommentsEditorRuntime>['removeMessage']
                >[2]
              ),
            reopen: (ed, threadId, opts) =>
              getCommentsEditorRuntime(ed).reopen(
                threadId,
                opts as Parameters<
                  ReturnType<typeof getCommentsEditorRuntime>['reopen']
                >[1]
              ),
            reply: (ed, threadId, body, opts) =>
              getCommentsEditorRuntime(ed).reply(
                threadId,
                body as Parameters<
                  ReturnType<typeof getCommentsEditorRuntime>['reply']
                >[1],
                opts as Parameters<
                  ReturnType<typeof getCommentsEditorRuntime>['reply']
                >[2]
              ),
            resolve: (ed, threadId, opts) =>
              getCommentsEditorRuntime(ed).resolve(
                threadId,
                opts as Parameters<
                  ReturnType<typeof getCommentsEditorRuntime>['resolve']
                >[1]
              ),
          });
          return { state: null };
        },
        hookMask: 0,
        id: COMMENTS_HISTORY_CAPABILITY_ID,
      }),
      provide(pluginStoreFacet, {
        initialState: () => ({ ...options.initialState }),
        initialViewState: () => ({ activeIds: [] as readonly string[] }),
        key: 'comments',
      }),
      provide(lifecycleFacet, {
        key: 'comments',
        mount: ({ editor }) => {
          const session = getRawSession(editor);
          const store = getPluginStore(editor, 'comments');
          const prev = COMMENTS_RUNTIME_CONFIGS.get(editor);
          const sameConfig =
            prev !== undefined &&
            prev.state === store &&
            sameValue(prev.options, options);
          COMMENTS_RUNTIME_CONFIGS.set(editor, {
            options,
            state: store,
          });
          if (sameConfig) {
            getCommentsEditorRuntime(editor);
          } else {
            getCommentsEditorRuntime(editor, options, store);
          }
          return () => {
            if (
              EDITOR_INTERNALS.get(editor)?.isDestroyed() ||
              !hasPlugin(editor, 'comments')
            ) {
              SHARED_COMMENT_SESSION_STATES.delete(session);
              COMMENTS_RUNTIMES_BY_SESSION.delete(session);
              COMMENTS_RUNTIME_CONFIGS.delete(editor);
            }
          };
        },
      }),
      // Views read decorations during commit delivery, so their anchors must already be mapped.
      provide(commitListener, ({ commit, editor }) => {
        const rootEd = getRootEditor(editor);
        const session = getRawSession(rootEd);
        let st = SHARED_COMMENT_SESSION_STATES.get(session);
        if (!st) {
          getCommentsEditorRuntime(rootEd);
          st = SHARED_COMMENT_SESSION_STATES.get(session);
        }
        st?.onCommit?.(commit);
      }),
      provide(decorationFacet, {
        decorate: {
          observe: ({
            editor,
            refresh,
          }: {
            readonly editor: Editor;
            readonly refresh: (change: {
              nodeKeys: readonly NodeKey[];
            }) => void;
          }) => {
            const api = getCommentsEditorRuntime(editor);

            const u2 = api.subscribeAttachments(({ nodeKeys, reason }) => {
              if (
                reason !== 'editor' ||
                lastCommitGet(editor)?.steps.some(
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
                if (att?.type !== 'range' || att.status !== 'attached') {
                  continue;
                }
                for (const pt of [att.range.anchor, att.range.focus]) {
                  const key = nodeKey(editor, pt.path, pt.root);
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
              const parent = nodeGet(
                editor,
                path.slice(0, depth),
                editor.state.root
              );
              if (
                parent &&
                isElementNode(parent) &&
                editor.state.schema.isVoid(parent)
              ) {
                return [];
              }
            }
            const commentsApi = getCommentsEditorRuntime(editor);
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
            const decorateOpts = (pluginOptions<CommentsPluginOptions>(
              editor,
              'comments'
            )?.decorate ?? options.decorate) as
              | {
                  readonly attributes?: {
                    readonly className?: string;
                  };
                }
              | undefined;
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
            const viewRoot = editor?.state.root;
            const normViewRoot =
              typeof viewRoot === 'string' && viewRoot.length > 0
                ? viewRoot
                : 'main';
            for (const thread of rangeThreads) {
              const att = commentsApi.attachment(thread.id);
              if (!att || att.status !== 'attached' || att.type !== 'range') {
                continue;
              }
              const attRawRoot = selectionRoot(att.range);
              const attNormRoot =
                typeof attRawRoot === 'string' && attRawRoot.length > 0
                  ? attRawRoot
                  : 'main';
              if (attNormRoot !== normViewRoot) continue;
              const resolvedAtAttRoot = nodeGet(
                editor,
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
                ...(activeSet.has(thread.id)
                  ? { 'data-comment-active': '' }
                  : {}),
              };
              const scope =
                normViewRoot === 'main' ? {} : { root: normViewRoot };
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
        pluginKey: 'comments',
      }),
      provide(correctionFacet, {
        correct: refreshSharedCommentAnchors,
        pluginKey: 'comments',
      }),
      schemaContribution(
        {
          records: {
            comments: { onReplace: 'retain' },
            commentAnchors: { onReplace: 'retain' },
            commentMessages: { onReplace: 'retain' },
            commentMessageData: { onReplace: 'retain' },
          },
        },
        'comments'
      ),
    ],
    key: 'comments',
    options: defaultCommentsOptions,
  });
