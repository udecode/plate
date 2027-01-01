import {
  type Editor,
  ends,
  getPluginStore,
  type Receipt,
  recordDelete,
  recordGet,
  recordSet,
  type SelectionLook,
  type Span,
} from '../../core';
import { nanoid } from '../../core/nanoid';
import { recall } from '../../core/recall';
import {
  isValidCommentAnchor,
  isValidCommentThread,
  isValidCommentVersion,
  sameJsonValue,
  snapshotComment,
  snapshotThread,
} from './admission';
import { elementIdAtSpan, encodeCommentAnchor, textInSpan } from './anchors';
import {
  changedRecords,
  type CrdtWriteHint,
  readThread,
  writeRecords,
} from './crdt-store';
import { followTurns, type ThreadStep } from './history';
import { createCommentRanges } from './ranges';
import {
  COMMENT_ANCHORS_COLLECTION,
  COMMENT_MARK,
  COMMENT_MESSAGES_COLLECTION,
  COMMENT_THREADS_COLLECTION,
  isSpanLike,
  markComment,
  normalizeIdList,
  readActorId,
  readPluginConfig,
  removeCommentIdFromDoc,
  resolveChangeAttachment,
  seedInitialComments,
  selectionSpan,
  threadIdOfMessageKey,
} from './runtime-helpers';
import type {
  AttachmentChange,
  CommentAnchor,
  CommentAnchors,
  CommentAttachment,
  CommentMessage,
  CommentMutationOptions,
  CommentMutationResult,
  CommentOperation,
  CommentRemoteDelete,
  CommentRemoteUpdate,
  CommentsChange,
  CommentsSnapshot,
  CommentThread,
  PendingComment,
} from './types';

export {
  COMMENT_ANCHORS_COLLECTION,
  COMMENT_MARK,
  COMMENT_MESSAGES_COLLECTION,
  COMMENT_THREADS_COLLECTION,
};

type MutationOptions = CommentMutationOptions &
  Readonly<{
    actorId?: string;
    anchor?: CommentAnchor | undefined;
    deletedMessageId?: string;
    touchedMessage?: CommentMessage | undefined;
    /** Runs the undo that this is for. */
    turn?: () => boolean;
  }>;
/** What an editor knows of its comments, and what the functions of the API change them with. */
export interface CommentsEditorRuntime {
  readonly activeIds: () => readonly string[];
  readonly anchors: () => CommentAnchors;
  readonly applyRemote: (input: CommentRemoteUpdate) => boolean;
  readonly attachment: (id: string) => CommentAttachment | null;
  readonly begin: (opts?: Span | Readonly<{ range?: Span }>) => boolean;
  /** Ends the draft. With an id, its text went to that thread, which is the active one from then on. */
  readonly cancel: (id?: string) => void;
  readonly discardOrphan: (id: string) => string;
  readonly getSnapshot: () => CommentsSnapshot;
  readonly getThread: (id: string) => CommentThread | undefined;
  readonly getThreads: () => readonly CommentThread[];
  readonly hoveredIds: () => readonly string[];
  /** What a view paints over the colors of `ranges`: the threads under the pointer, and the draft. */
  readonly looks: () => readonly SelectionLook[];
  /** Changes a thread once the app agrees. */
  readonly mutate: <T = undefined>(
    operation: CommentOperation,
    threadId: string,
    previous: CommentThread | null,
    proposed: CommentThread | null,
    opts: MutationOptions
  ) => Promise<CommentMutationResult<T>>;
  readonly nextId: (prefix: string) => string;
  readonly onCommit: (receipt: Receipt) => void;
  readonly pendingRange: () => Span | null;
  /** Changes a thread without asking the app that stores them. */
  readonly put: (
    id: string,
    to: CommentThread | null,
    hint: CrdtWriteHint,
    more?: Readonly<{
      anchor?: CommentAnchor | undefined;
      spans?: readonly Span[];
      step?: ThreadStep | undefined;
      turn?: (() => boolean) | undefined;
    }>
  ) => void;
  /** Where the text of each thread is. */
  readonly ranges: ReturnType<typeof createCommentRanges>;
  readonly setActive: (ids: readonly string[] | string | null) => void;
  readonly setHovered: (ids: readonly string[]) => void;
  readonly subscribeActive: (listener: () => void) => () => void;
  readonly subscribeAnchors: (listener: () => void) => () => void;
  readonly subscribeAttachments: (
    listener: (change: AttachmentChange) => void
  ) => () => void;
  readonly subscribeHovered: (listener: () => void) => () => void;
  readonly subscribeSnapshot: (listener: () => void) => () => void;
  readonly subscribeThread: (id: string, listener: () => void) => () => void;
  readonly subscribeThreads: (
    listener: (change: CommentsChange) => void
  ) => () => void;
}

type Topic = 'anchors' | 'attachments' | 'snapshot' | 'threads';
/** What listeners hear of when a thread comes or goes, in this order. */
const ALL: readonly Topic[] = ['threads', 'anchors', 'attachments', 'snapshot'];
type Listener = (change: AttachmentChange) => void;

const runtimes = new WeakMap<object, CommentsEditorRuntime>();

/** What stands for an editor, also in a wrapper around it. */
export const runtimeKeyOf = (editor: Editor): object => {
  try {
    return getPluginStore(editor, COMMENT_MARK);
  } catch {
    return editor;
  }
};

function createCommentsEditorRuntime(editor: Editor): CommentsEditorRuntime {
  const cfg = readPluginConfig(editor);
  const isCrdt = cfg.storage === 'crdt';
  /** The last version of each thread that is gone. */
  const tombstones = new Map<string, number>();
  /** What the app told of a change that it has not answered yet, by the id of the change. */
  const echoes = new Map<string, CommentRemoteUpdate[]>();

  const listeners = new Map<string, Set<Listener>>();
  const hearing = (topic: string) => (listener: Listener) => {
    const own = recall(listeners, topic, () => new Set());
    own.add(listener);
    return () => {
      own.delete(listener);
    };
  };
  const tell = (
    topic: string,
    ids: readonly string[],
    reason: AttachmentChange['reason'] = 'comments'
  ) => {
    for (const listener of listeners.get(topic) ?? []) {
      listener({ ids, nodeKeys: [], reason });
    }
  };
  /** Some threads that stand out from the others. */
  const picksOf = (topic: string) => {
    let ids: readonly string[] = [];
    const set = (next: readonly string[]) => {
      if (sameJsonValue(ids, next)) return;
      const changed = [...ids, ...next];
      ids = next;
      ranges.show(changed);
      tell(topic, next);
    };
    return {
      get: () => ids,
      set,
      drop: (gone: readonly string[]) => {
        set(ids.filter((id) => !gone.includes(id)));
      },
      subscribe: hearing(topic),
    };
  };
  const active = picksOf('active');
  const hovered = picksOf('hovered');
  let pendingComment: PendingComment | null = null;
  /** What is left of the text when the document joins a room, which has other names for it. */
  let pendingAnchor: CommentAnchor | null = null;
  let lastSnapshot: CommentsSnapshot | null = null;
  /** The threads about a suggestion, which can change its state in any commit. */
  let changeIds: string[] = [];

  let seq = 0;
  /** The number keeps the ids of this session in order, and the letters keep them apart from all others. */
  const nextId = (prefix: string): string => {
    seq += 1;
    return `${prefix}-${String(seq).padStart(6, '0')}-${nanoid(8)}`;
  };
  const {
    anchors: localAnchors,
    issues,
    threads: localThreads,
  } = seedInitialComments(editor, cfg.initialComments, isCrdt);

  const getThread = (id: string): CommentThread | undefined =>
    (isCrdt && readThread(editor.state.doc, id)) || localThreads.get(id);
  const getAnchor = (id: string): CommentAnchor | undefined => {
    const own = isCrdt && recordGet(editor, COMMENT_ANCHORS_COLLECTION, id);
    if (isValidCommentAnchor(own)) return own;
    return (
      localAnchors.get(id) ??
      (id === pendingComment?.id ? (pendingAnchor ?? undefined) : undefined)
    );
  };
  /** Everything of one kind, here and in the document. */
  const readAll = <T>(
    local: ReadonlyMap<string, T>,
    collection: string,
    read: (id: string) => T | undefined
  ): ReadonlyMap<string, T> => {
    const all = new Map(local);
    if (isCrdt) {
      for (const id of Object.keys(editor.state.doc.records(collection))) {
        const own = read(id);
        if (own) all.set(id, own);
      }
    }
    return all;
  };
  const getThreads = () =>
    readAll(localThreads, COMMENT_THREADS_COLLECTION, getThread);

  const ranges = createCommentRanges(editor, {
    activeIds: active.get,
    getAnchor,
    getThread,
    threadIds: () => getThreads().keys(),
  });

  const pendingRange = () =>
    (pendingComment && ranges.spansOf(pendingComment.id)[0]) ?? null;
  const pend = (next: PendingComment | null, anchor: CommentAnchor | null) => {
    if (pendingComment) ranges.drop(pendingComment.id);
    pendingComment = next;
    pendingAnchor = anchor;
  };

  const attachment = (id: string): CommentAttachment | null => {
    const thread = getThread(id);
    if (!thread) return null;
    if (thread.target.type === 'change') {
      return resolveChangeAttachment(editor, thread.target);
    }

    const spans = ranges.spansOf(id);
    const [range] = spans;
    return range
      ? {
          type: 'range',
          status: 'attached',
          range,
          ranges: spans,
          quote: spans
            .flatMap((each) => textInSpan(editor, each) || [])
            .join('\n'),
          elementId: elementIdAtSpan(editor, range),
        }
      : { type: 'range', status: 'unavailable' };
  };

  const computeSnapshot = (): CommentsSnapshot => {
    const threads = getThreads();
    const threadIds = [...threads.keys()];
    changeIds = [];
    const visibleThreadIds = [...threads]
      .filter(([id, { target }]) => {
        if (target.type !== 'change') return ranges.partsOf(id);
        changeIds.push(id);
        return resolveChangeAttachment(editor, target).status !== 'unavailable';
      })
      .map(([id]) => id);
    const next: CommentsSnapshot = Object.freeze({
      issues: Object.freeze(issues),
      pending: pendingComment,
      threadIds: Object.freeze(threadIds),
      visibleThreadIds: Object.freeze(visibleThreadIds),
    });
    if (!sameJsonValue(lastSnapshot, next)) lastSnapshot = next;
    return lastSnapshot ?? next;
  };

  const notify = (
    all: readonly string[],
    topics: readonly Topic[],
    reason?: AttachmentChange['reason']
  ): void => {
    const ids = [...new Set(all)];
    if (!reason) ranges.show(ids);
    for (const topic of topics) {
      if (topic === 'snapshot') computeSnapshot();
      tell(topic, ids, reason);
      if (topic === 'threads') for (const id of ids) tell(`thread ${id}`, ids);
    }
  };

  /** `turn` runs an undo in place of the edit, when it can. */
  const put: CommentsEditorRuntime['put'] = (
    id,
    to,
    hint,
    { anchor, spans = [], step, turn } = {}
  ) => {
    const thread = to && snapshotThread(to);
    if (!thread) ranges.drop(id);
    if (!isCrdt) {
      if (thread) localThreads.set(id, thread);
      else localThreads.delete(id);
      if (thread && anchor) localAnchors.set(id, snapshotComment(anchor));
      if (!thread) localAnchors.delete(id);
      const isDone = turn?.();
      if (thread && anchor) ranges.reread(id);
      if (isDone || (thread && !spans.length && !step)) return;
    }
    history.write((tx) => {
      // Writes the marks anew, since a room keeps the later one of two when somebody undoes the other.
      if (!thread || (spans.length && hint.operation === 'remoteUpsert')) {
        removeCommentIdFromDoc(tx, id);
      }
      if (isCrdt) writeRecords(tx, thread, id, anchor, spans, hint);
      else if (spans.length) markComment(tx, spans, id);
      else if (thread) {
        // Undo only knows of edits, so a step that changes no text leaves a record with a value of its own.
        recordSet(tx, COMMENT_THREADS_COLLECTION, id, {
          resolved: !!thread.resolution,
          step: nextId('step'),
        });
      }
    }, step);
    if (step) step.after = threadOf(id);
  };

  /** A card that goes with its thread tells nobody that the pointer left it. */
  const unpick = (ids: readonly string[]): void => {
    active.drop(ids);
    hovered.drop(ids);
  };

  const threadOf = (id: string) => getThread(id) ?? null;
  /** The latest version that is known of a thread. */
  const versionOf = (id: string) =>
    Math.max(getThread(id)?.version ?? -1, tombstones.get(id) ?? -1);
  /** What the app tells others of a change before it answers comes after that. */
  const mutate = async <T = undefined>(
    operation: CommentOperation,
    threadId: string,
    previous: CommentThread | null,
    proposed: CommentThread | null,
    {
      actorId = readActorId(editor),
      anchor,
      deletedMessageId,
      history: mode = cfg.history,
      signal,
      touchedMessage,
      turn,
    }: MutationOptions
  ): Promise<CommentMutationResult<T>> => {
    const mutationId = nextId('mut');
    const own: CommentRemoteUpdate[] = [];
    echoes.set(mutationId, own);
    try {
      if (signal?.aborted) return { status: 'aborted' };
      let committed = proposed;
      if (!isCrdt) {
        if (operation === 'createThread') tombstones.delete(threadId);
        const answer = await cfg.mutate({
          actorId,
          ...(anchor && { anchor }),
          mutationId,
          operation,
          previous,
          proposed,
          ...(signal && { signal }),
        });
        if (signal?.aborted) return { status: 'aborted' };
        const {
          code,
          ok = answer !== false,
          status = '',
          thread = proposed,
          version = thread?.version,
        } = (answer || {}) as Readonly<{
          code?: string;
          ok?: boolean;
          status?: string;
          thread?: CommentThread | null;
          version?: number;
        }>;
        if (!ok || status.startsWith('reject')) {
          return { status: 'rejected', ...(code && { code }) };
        }
        // Something later is here already, or the thread is gone. This answer must not bring back what was before that.
        if (
          [threadId, thread?.id ?? threadId].some(
            (id) => Number(version) < versionOf(id)
          ) ||
          (previous && thread && !getThread(threadId))
        ) {
          return { status: 'stale' };
        }
        committed =
          thread && version !== undefined ? { ...thread, version } : thread;
        if (!thread) {
          tombstones.set(threadId, version ?? previous?.version ?? -1);
        }
      }
      const id = committed?.id ?? threadId;
      // The text of a new thread as it is now. All of it can be gone by the time that an app answers.
      const spans = anchor ? ranges.spansOf(threadId) : [];
      const held = anchor && ranges.anchorOf(threadId);
      if (held && id !== threadId) ranges.hold(id, held);
      // What people say to each other stays when somebody undoes an edit.
      const isStep =
        !turn &&
        mode !== 'skip' &&
        /^(createThread|reopen|resolve)$/.test(operation);
      put(
        id,
        committed,
        { deletedMessageId, operation, touchedMessage },
        {
          anchor:
            (spans.length ? encodeCommentAnchor(editor, spans[0]) : null) ??
            anchor,
          spans,
          step: isStep ? { id, after: null, before: previous } : undefined,
          turn,
        }
      );
      const ids = [threadId, id];
      if (operation === 'resolve' || !committed) unpick(ids);
      notify(
        ids,
        ALL.filter((topic) => topic !== 'anchors' || anchor || !committed)
      );
      return {
        status: 'applied',
        value: (operation === 'createThread' ? id : undefined) as T,
      };
    } finally {
      echoes.delete(mutationId);
      for (const echo of own) runtime.applyRemote(echo);
    }
  };
  const history = followTurns(editor, {
    read: threadOf,
    keep(id) {
      const thread = threadOf(id);
      const anchor = getAnchor(id);
      const held = ranges.anchorOf(id);
      const ids = active.get();
      const again = () => {
        if (thread && held) ranges.hold(id, held);
        const spans = thread ? ranges.spansOf(id) : [];
        put(id, thread, { operation: 'remoteUpsert' }, { anchor, spans });
        active.set(ids);
      };
      again();
      return again;
    },
    ...(!isCrdt && {
      async replay(step, to, turn) {
        const { id } = step;
        const then = step[to];
        const now = threadOf(id);
        if (!then) step.anchor = getAnchor(id);
        const resolution = then?.resolution ?? null;
        const isLeft = now && then;
        const { status } = await mutate(
          isLeft
            ? resolution
              ? 'resolve'
              : 'reopen'
            : then
              ? 'createThread'
              : 'removeThread',
          id,
          now,
          isLeft
            ? snapshotThread({ ...now, resolution, resolved: !!resolution })
            : then,
          { ...(!now && { anchor: step.anchor }), turn }
        );
        if (status === 'applied') step[to] = threadOf(id);
      },
    }),
  });

  const runtime: CommentsEditorRuntime = {
    activeIds: active.get,
    anchors: () =>
      Object.fromEntries(
        readAll(localAnchors, COMMENT_ANCHORS_COLLECTION, getAnchor)
      ),

    applyRemote: (input) => {
      const ids: string[] = [];
      const isNews = (
        id: string,
        {
          mutationId = '',
          version,
        }: Pick<CommentRemoteDelete, 'mutationId' | 'version'>,
        update: CommentRemoteUpdate
      ) =>
        !echoes.get(mutationId)?.push(update) &&
        (version === undefined ||
          (isValidCommentVersion(version) && version > versionOf(id)));
      for (const upsert of input.upserts ?? []) {
        const { anchor, mutationId, thread } = upsert;
        if (!isValidCommentThread(thread)) continue;
        const { id, version } = thread;
        if (!isNews(id, { mutationId, version }, { upserts: [upsert] })) {
          continue;
        }
        put(
          id,
          thread,
          { operation: 'remoteUpsert' },
          { anchor: isValidCommentAnchor(anchor) ? anchor : undefined }
        );
        ids.push(id);
      }
      for (const gone of input.deletes ?? []) {
        const { id, version } = gone;
        if (!isNews(id, gone, { deletes: [gone] })) continue;
        if (version !== undefined) tombstones.set(id, version);
        const existing = getThread(id);
        if (!existing) continue;
        put(id, null, { operation: 'removeThread' });
        ids.push(id);
      }
      if (ids.length) notify(ids, ALL);
      return ids.length > 0;
    },

    attachment,

    begin: (opts) => {
      const candidate = isSpanLike(opts)
        ? opts
        : opts && 'range' in opts && opts.range
          ? opts.range
          : selectionSpan(editor);
      if (!candidate) return false;
      const { from, to } = ends(candidate);
      if (from >= to) return false;
      const anchor = encodeCommentAnchor(editor, candidate);
      const id = nextId('pending');
      if (!anchor || !ranges.hold(id, candidate)) return false;
      pend(
        Object.freeze({ id, excerpt: textInSpan(editor, candidate) }),
        anchor
      );
      notify([], ['attachments', 'snapshot']);
      return true;
    },

    cancel: (id) => {
      if (!pendingComment) return;
      pend(null, null);
      if (id) active.set([id]);
      notify(id ? [id] : [], ['attachments', 'snapshot']);
    },

    discardOrphan: (id) => {
      if (isCrdt) {
        editor.update(
          (tx) => {
            recordDelete(tx, COMMENT_ANCHORS_COLLECTION, id);
          },
          { save: false, tags: ['comments'] }
        );
      } else {
        localAnchors.delete(id);
        ranges.reread(id);
      }
      notify([id], ['anchors', 'attachments', 'snapshot']);
      return id;
    },

    getSnapshot: computeSnapshot,
    getThread,
    getThreads: () => [...getThreads().values()],

    hoveredIds: hovered.get,

    onCommit: (receipt) => {
      history.hear(receipt);
      const threads = changedRecords(receipt, COMMENT_THREADS_COLLECTION);
      const anchors = changedRecords(receipt, COMMENT_ANCHORS_COLLECTION);
      const ids = new Set([
        ...ranges.follow(receipt, { anchors, threads }),
        ...changedRecords(receipt, COMMENT_MESSAGES_COLLECTION).flatMap(
          (key) => threadIdOfMessageKey(key) ?? []
        ),
      ]);
      for (const id of threads) if (!getThread(id)) ranges.drop(id);
      unpick([...ids].filter((id) => !getThread(id)));
      const pendingInvalidated = pendingComment !== null && !pendingRange();
      if (pendingInvalidated) pend(null, null);

      if (![...listeners.values()].some(({ size }) => size)) {
        if (ids.size) lastSnapshot = null;
        return;
      }
      if (!lastSnapshot) computeSnapshot();
      for (const id of changeIds) ids.add(id);
      const isAbout = pendingInvalidated || ids.size > 0;
      // Blocks that moved can put threads in another order.
      if (!isAbout && !receipt.reshaped) return;
      notify([...ids], isAbout ? ALL : ['attachments'], 'editor');
    },

    looks: () => {
      const shown = hovered
        .get()
        .filter((id) => getThread(id)?.target.type === 'range')
        .flatMap(ranges.spansOf);
      const draft = pendingComment ? ranges.spansOf(pendingComment.id) : [];
      const look = (
        channel: SelectionLook['channel'],
        spans: readonly Span[]
      ): SelectionLook[] =>
        spans.map((range) => ({ channel, print: false, range }));
      return [
        ...look('comment-hover', shown),
        ...look('comment-active', draft),
      ];
    },
    mutate,
    nextId,
    pendingRange,
    put,
    ranges,

    setActive: (ids) => {
      active.set(normalizeIdList(ids));
    },

    setHovered: (ids) => {
      hovered.set(normalizeIdList(ids));
    },

    subscribeActive: active.subscribe,
    subscribeAnchors: hearing('anchors'),
    subscribeAttachments: hearing('attachments'),
    subscribeHovered: hovered.subscribe,
    subscribeSnapshot: hearing('snapshot'),
    subscribeThreads: hearing('threads'),
    subscribeThread: (id, listener) => hearing(`thread ${id}`)(listener),
  };

  return runtime;
}

export const getCommentsEditorRuntime = (
  editor: Editor
): CommentsEditorRuntime => {
  const key = runtimeKeyOf(editor);
  return recall(runtimes, key, () => createCommentsEditorRuntime(editor));
};
