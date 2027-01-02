import {
  type Anchor,
  type Editor,
  ends,
  type HighlightLook,
  type Receipt,
  type SelectionLook,
  type Span,
} from '../../core';
import { stableJson } from '../../core/json';
import { nanoid } from '../../core/nanoid';
import { textInSpans } from '../../core/places';
import { hostOf, type PluginHost } from '../../core/reader';
import { recall } from '../../core/recall';
import { createSignal, type Signal } from '../../core/signal';
import {
  isAdmissibleInitialThread,
  isCommentAnchor,
  isCommentId,
  MAX_BEFORE,
  remoteWaiters,
  sameJsonValue,
} from './admission';
import { elementIdAtSpan, encodeCommentAnchor } from './anchors';
import { createMemoryFeed } from './memory';
import { createMoves } from './moves';
import { type CommentPlace, createCommentRanges } from './ranges';
import { commentRowOf, commentThreadOf } from './row';
import { commentAnchorsOf, joinRuns, withoutQuote } from './rules';
import type {
  ClockRun,
  CommentCommand,
  CommentContext,
  CommentDelta,
  CommentRow,
  Of,
} from './store';
import {
  changeTarget,
  type ChangeTarget,
  isSpanLike,
  resolveChangeAttachment,
  roomOrder,
  selectionSpan,
  suggestionsOf,
} from './targets';
import type {
  AttachmentChange,
  CommentAnchor,
  CommentAnchors,
  CommentAttachment,
  CommentMutationOptions,
  CommentMutationResult,
  CommentsLoadIssue,
  CommentsPluginOptions,
  CommentsSnapshot,
  PendingComment,
  SavedComments,
} from './types';

export const COMMENTS = 'comment';
/** How long an earlier name can be, so that a command has room for the rest of it. */
const MAX_NAME = 2048;

type Without<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
/** What a command says, without who says it and when. */
export type CommentEdit = Without<
  CommentCommand,
  'actor' | 'clock' | 'mutationId' | 'scope' | 'seen' | 'thread' | 'userId'
>;

type Topic =
  | 'active'
  | 'anchors'
  | 'attachments'
  | 'hovered'
  | 'snapshot'
  | 'threads'
  | `thread ${string}`;
/** What listeners hear of when a thread comes or goes, in this order. */
const ALL: readonly Topic[] = ['threads', 'anchors', 'attachments', 'snapshot'];
type Listener = (change: AttachmentChange) => void;

const OPEN: HighlightLook = { channel: 'comment' };
const ACTIVE: HighlightLook = { channel: 'comment-active' };
/** A thread that is done has a color only while somebody looks at it. */
const DONE: HighlightLook = { channel: 'comment-active', print: false };

type CommentsEditorRuntime = ReturnType<typeof createCommentsEditorRuntime>;
/** By the states of the plugins, which a view with suggestions in the text shares with its editor. */
const runtimes = new WeakMap<PluginHost['stores'], CommentsEditorRuntime>();

const toIds = (ids: readonly string[] | string | null): readonly string[] => [
  ...new Set(
    (typeof ids === 'string' ? [ids] : (ids ?? [])).filter(isCommentId)
  ),
];
/** The threads that an app saved, and what is wrong with the others. */
function readSaved(saved: SavedComments | null | undefined) {
  const issues: CommentsLoadIssue[] = [];
  const rows = new Map<string, CommentRow>();
  const anchors = new Map<string, CommentAnchor>();
  for (const [id, anchor] of Object.entries(saved?.anchors ?? {})) {
    if (isCommentAnchor(anchor)) anchors.set(id, anchor);
    else issues.push({ code: 'invalid-anchor', id });
  }
  for (const thread of saved?.threads ?? []) {
    const raw: unknown = thread;
    if (!isAdmissibleInitialThread(raw)) {
      const id = (raw as { id?: unknown } | null)?.id;
      issues.push({
        code: 'invalid-thread',
        id: typeof id === 'string' ? id : null,
      });
    } else if (rows.has(raw.id)) {
      issues.push({ code: 'duplicate-thread', id: raw.id });
    } else rows.set(raw.id, commentRowOf(raw, anchors.get(raw.id)));
  }
  for (const id of anchors.keys()) {
    if (!rows.has(id)) issues.push({ code: 'orphan-anchor', id });
  }
  return { issues, rows };
}

/**
 * What an editor knows of its comments, and what the functions of the API change them with. A view that has suggestions in
 * the text shares it, and `from` says which of the two a range is in.
 */
function createCommentsEditorRuntime(editor: Editor) {
  const options: CommentsPluginOptions =
    editor.plugins.options.get(COMMENTS) ?? {};
  const { initialComments: initial } = options;
  const { issues, rows } = readSaved(
    typeof initial === 'function' ? initial(editor) : initial
  );
  let actor = options.actorId;
  const actorId = () => (actor ??= nanoid());
  const store =
    options.store ??
    createMemoryFeed({ rows: [...rows.values()] }, stableJson)();

  const signals = new Map<Topic, Signal<[AttachmentChange]>>();
  const tell = (
    topic: Topic,
    ids: readonly string[],
    reason: AttachmentChange['reason'] = 'comments'
  ) => signals.get(topic)?.tell({ ids, nodeKeys: [], reason });
  /** Some threads that stand out from the others. */
  const picksOf = (topic: Topic) => {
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
    };
  };
  const active = picksOf('active');
  const hovered = picksOf('hovered');

  /** The threads as people read them, in the order of the store. */
  const threads = new Map(
    [...rows].flatMap(([id, row]) => {
      const thread = commentThreadOf(row);
      return thread ? [[id, thread] as const] : [];
    })
  );
  let pending: PendingComment | null = null;
  let pendingAnchor: CommentAnchor | null = null;
  /** Where somebody picked the text of the draft. */
  let pendingIn = editor;
  let snapshot: CommentsSnapshot | null = null;
  let isStale = true;

  const ranges = createCommentRanges(editor, {
    anchorsOf: (id) => {
      if (id === pending?.id) return pendingAnchor ? [pendingAnchor] : [];
      const row = rows.get(id);
      return row ? commentAnchorsOf(row) : [];
    },
    colorOf: (id) => {
      const thread = threads.get(id);
      if (thread?.target.type !== 'range') return undefined;
      const isOpen = !thread.resolution;
      if (!active.get().includes(id)) return isOpen ? OPEN : undefined;
      return isOpen ? ACTIVE : DONE;
    },
    ids: () => [...threads.keys(), ...(pending ? [pending.id] : [])],
  });
  const spansOf = (id: string, from = editor) =>
    ranges.locate(id, from)?.pieces ?? [];
  const savedOf = (id: string) => {
    const row = rows.get(id);
    return row && commentAnchorsOf(row)[0];
  };
  /** Whether the document, or what somebody suggests for it, has text of a thread. */
  const isShown = (id: string): boolean => {
    if (ranges.isFound(id)) return true;
    if (!savedOf(id)?.suggested) return false;
    const proposed = suggestionsOf(editor)?.ledger?.project({
      kind: 'proposed',
    });
    return !!proposed && ranges.isIn(id, proposed.doc);
  };

  const getSnapshot = (): CommentsSnapshot => {
    if (snapshot && !isStale) return snapshot;
    isStale = false;
    const next: CommentsSnapshot = {
      issues,
      pending,
      threadIds: [...threads.keys()],
      visibleThreadIds: [...threads].flatMap(([id, { target }]) =>
        (
          target.type === 'change'
            ? resolveChangeAttachment(editor, target).status !== 'unavailable'
            : isShown(id)
        )
          ? id
          : []
      ),
    };
    if (!sameJsonValue(snapshot, next)) snapshot = next;
    return snapshot ?? next;
  };
  const notify = (
    ids: readonly string[],
    topics: readonly Topic[],
    reason?: AttachmentChange['reason']
  ) => {
    isStale = true;
    for (const topic of topics) {
      tell(topic, ids, reason);
      if (topic === 'threads') for (const id of ids) tell(`thread ${id}`, ids);
    }
  };
  const pend = (
    next: PendingComment | null,
    anchor: CommentAnchor | null = null,
    from = editor
  ) => {
    if (pending) ranges.drop(pending.id);
    pending = next;
    pendingAnchor = anchor;
    pendingIn = from;
  };

  // What the store says

  let cursor: string | null = null;
  let scope = 'document';
  let seen: CommentContext = {};
  let clock = 0;
  /** Clocks that the store refused, which it has to hear of with the next command. */
  let lost: readonly ClockRun[] = [];
  /** Clocks that the store has not answered yet. */
  const waiting = new Set<number>();
  let reads = 0;
  let latest = 0;
  const apply = (delta: CommentDelta) => {
    const changed = new Set<string>();
    const gone = new Set(
      delta.withdrawn || delta.reset ? rows.keys() : delta.removed
    );
    if (!delta.withdrawn) {
      for (const row of delta.rows) {
        const { id } = row;
        gone.delete(id);
        const before = rows.get(id);
        if (before === row) continue;
        // An app can write the place of a comment anew as its text changes. The editor knows better where that is now.
        const isFollowed =
          before?.moves?.at(-1)?.mutationId === row.moves?.at(-1)?.mutationId &&
          isShown(id);
        rows.set(id, row);
        const thread = commentThreadOf(row);
        const isMoved =
          !before ||
          !sameJsonValue(commentAnchorsOf(before), commentAnchorsOf(row));
        if (isMoved && !isFollowed) ranges.drop(id);
        if (!isMoved && sameJsonValue(threads.get(id) ?? null, thread)) {
          continue;
        }
        if (thread) threads.set(id, thread);
        else threads.delete(id);
        changed.add(id);
      }
    }
    for (const id of gone) {
      rows.delete(id);
      threads.delete(id);
      changed.add(id);
    }
    ({ cursor, scope, seen } = delta);
    if (delta.withdrawn) cursor = null;
    const { prefix = 0 } = (actor ? seen[actor] : undefined) ?? {};
    lost = lost.filter(([, to]) => to > prefix);
    if (!changed.size) return;
    const ids = [...changed];
    const left = ids.filter((id) => !threads.has(id));
    for (const id of left) ranges.drop(id);
    // A card that goes with its thread tells nobody that the pointer left it.
    active.drop(left);
    hovered.drop(left);
    ranges.show(ids);
    notify(ids, ALL);
  };
  const pull = async () => {
    reads += 1;
    const read = reads;
    try {
      const delta = await store.pull(cursor);
      if (read < latest) return;
      latest = read;
      apply(delta);
    } catch {
      // The store wakes its readers once it can answer.
    }
  };
  let ready: Promise<void> | null = null;
  /** Gives the store a command, for a new thread when `id` is null. The result names the thread or message that it made. */
  const send = async (
    id: string | null,
    edit: CommentEdit,
    { signal }: CommentMutationOptions = {}
  ): Promise<CommentMutationResult<string>> => {
    // Nobody knows what the store has before it has said so once.
    ready ??= pull();
    await ready;
    if (signal?.aborted) return { status: 'aborted' };
    clock += 1;
    const own = clock;
    const currentActor = actorId();
    const mutationId = `${currentActor}~${own}`;
    const thread = id ?? mutationId;
    const command = {
      ...edit,
      actor: currentActor,
      clock,
      mutationId,
      ...(lost.length && { reserved: lost }),
      scope,
      seen,
      thread,
      userId: editor.userId,
    } as CommentCommand;
    let isTaken = false;
    try {
      const holes = [...waiting];
      waiting.add(own);
      const submitted = await store.submit(command, signal, holes);
      const { code, status } =
        submitted.status === 'queued'
          ? await (remoteWaiters.get(store)?.(mutationId, signal) ?? submitted)
          : submitted;
      isTaken = status === 'committed' || status === 'queued';
      if (isTaken) {
        await pull();
        if (edit.kind === 'resolve') {
          active.drop([thread]);
          hovered.drop([thread]);
        }
        return { status: 'applied', value: mutationId };
      }
      if (submitted.status === 'queued') await pull();
      if (status === 'aborted') return { status };
      return status === 'conflict'
        ? { status: 'stale' }
        : { status: 'rejected', ...(code && { code }) };
    } finally {
      waiting.delete(own);
      if (!isTaken) lost = joinRuns([...lost, [own, own]]);
    }
  };

  /** Saves the place of some text, which can have moved apart since somebody picked it. */
  const anchorTo = (place: Anchor, from: Editor): CommentAnchor | null => {
    const { doc } = editor.state;
    return encodeCommentAnchor(from, from.state.doc.locate(place).pieces, {
      docAnchor: place,
      order: roomOrder(editor),
      suggested:
        doc !== from.state.doc && doc.locate(place).conflicts.length > 0,
    });
  };
  /** The same for the text of a thread, with the places that an undo can bring it back to. */
  const anchorOf = (
    id: string,
    { anchor, chain }: Pick<CommentPlace, 'anchor' | 'chain'>
  ): CommentAnchor | null => {
    const now = anchorTo(anchor, editor);
    const before = chain
      .filter((each) => each !== anchor && each.encoded.length <= MAX_NAME)
      .slice(0, MAX_BEFORE);
    const all = now && { ...now, ...(before.length && { before }) };
    return all && savedOf(id)?.erased ? withoutQuote(all) : all;
  };
  /** Takes a comment to where its text was pasted. */
  const follow = async (id: string, anchor: Anchor) => {
    try {
      const chain = ranges.locate(id)?.chain ?? [];
      const to = anchorOf(id, { anchor, chain });
      if (to) await send(id, { anchor: to, kind: 'retarget' });
    } catch {
      // In a store that cannot keep that it stays where the text was.
    }
  };
  const idsAt = (range: Span, view: Editor): readonly string[] => {
    const { from, root, to } = ends(range);
    const isIn = (piece: Span) => {
      const own = ends(piece);
      if (own.root !== root) return false;
      if (from < to) return own.from < to && own.to > from;
      // A caret is in the text that it follows, as what somebody types there would be.
      return own.from <= from && own.to >= from;
    };
    return ranges
      .idsIn(range, view)
      .filter((id) => threads.has(id) && spansOf(id, view).some(isIn));
  };

  const moves = createMoves((range, from) =>
    idsAt(range, from).map((id) => ({ id, pieces: spansOf(id, from) }))
  );

  return {
    activeIds: active.get,
    anchorTo,
    anchors: (): CommentAnchors =>
      Object.fromEntries(
        [...threads.keys()].flatMap((id) => {
          const at = ranges.locate(id);
          const now = at?.pieces.length ? anchorOf(id, at) : null;
          const anchor = now ?? savedOf(id);
          return anchor ? [[id, anchor]] : [];
        })
      ),
    attachment: (id: string, from: Editor): CommentAttachment | null => {
      const target = threads.get(id)?.target;
      if (!target) return null;
      if (target.type === 'change') {
        return resolveChangeAttachment(from, target);
      }
      const at = ranges.locate(id, from);
      if (!at) return { status: 'unavailable', type: 'range' };
      const { isWhole, pieces } = at;
      const [range] = pieces;
      const order = savedOf(id)?.order ?? 0;
      if (!isWhole && order > (roomOrder(editor) ?? order)) {
        return { status: 'waiting', type: 'range' };
      }
      return range
        ? {
            elementId: elementIdAtSpan(from, range),
            isPartial: !isWhole,
            quote: textInSpans(from, pieces),
            range,
            ranges: pieces,
            status: 'attached',
            type: 'range',
          }
        : { status: 'detached', type: 'range' };
    },

    begin: (
      opts: Span | Readonly<{ range?: Span }> | undefined,
      view: Editor
    ): boolean => {
      const range = isSpanLike(opts)
        ? opts
        : (opts?.range ?? selectionSpan(view));
      if (!range) return false;
      const { from, to } = ends(range);
      if (from >= to) return false;
      const anchor = anchorTo(view.state.doc.anchor(range), view);
      if (!anchor) return false;
      const excerpt = textInSpans(view, [range]);
      const id = `pending-${nanoid()}`;
      pend({ excerpt, id }, anchor, view);
      notify([], ['attachments', 'snapshot']);
      return true;
    },
    /** Ends the draft. With an id, its text went to that thread, which is the active one from then on. */
    cancel: (id?: string) => {
      if (!pending) return;
      pend(null);
      if (id) active.set([id]);
      notify(id ? [id] : [], ['attachments', 'snapshot']);
    },

    getSnapshot,
    getThread: (id: string) => threads.get(id),
    getThreads: () => [...threads.values()],
    hoveredIds: hovered.get,
    idsAt,
    /** What a view paints over the colors of `ranges`: the threads under the pointer, and the draft. */
    looks: (from: Editor): readonly SelectionLook[] => {
      const look = (
        channel: SelectionLook['channel'],
        ids: readonly string[]
      ): SelectionLook[] =>
        ids
          .flatMap((id) => spansOf(id, from))
          .map((range) => ({ channel, print: false, range }));
      return [
        ...look('comment-hover', hovered.get()),
        ...look('comment-active', pending ? [pending.id] : []),
      ];
    },
    moves,

    onCommit: (receipt: Receipt) => {
      const ids = new Set(ranges.follow(receipt));
      for (const { anchor, id } of moves.finish(receipt)) {
        void follow(id, anchor);
      }
      const isLost = pending !== null && !spansOf(pending.id, pendingIn).length;
      if (isLost) pend(null);
      if (pending) ids.delete(pending.id);
      // Any edit can change what became of a suggestion.
      for (const [id, { target }] of threads) {
        if (target.type === 'change' || savedOf(id)?.suggested) ids.add(id);
      }
      // Blocks that moved can put threads in another order.
      if (!isLost && !ids.size && !receipt.reshaped) return;
      const isAbout = isLost || ids.size > 0;
      notify(
        [...ids],
        isAbout ? ['anchors', 'attachments', 'snapshot'] : ['attachments'],
        'editor'
      );
    },
    /** The place of the draft. */
    pendingAnchor: () => {
      const at = pending && ranges.locate(pending.id, pendingIn);
      return at && anchorTo(at.anchor, pendingIn);
    },
    pendingRange: (from: Editor): Span | null =>
      (pending && spansOf(pending.id, from)[0]) ?? null,
    /** Where the text of each thread is. */
    ranges,
    send,

    setActive: (ids: readonly string[] | string | null) =>
      active.set(toIds(ids)),
    setHovered: (ids: readonly string[]) => hovered.set(toIds(ids)),
    /** Starts a thread about some text or a suggestion. */
    start: async (
      about: ChangeTarget | Span,
      said: Pick<Of<'create'>, 'author' | 'body' | 'data' | 'excerpt'>,
      from: Editor,
      opts?: CommentMutationOptions
    ): Promise<CommentMutationResult<string>> => {
      const command = { ...said, kind: 'create' as const };
      if (!isSpanLike(about)) {
        return send(null, { ...command, target: changeTarget(about) }, opts);
      }
      const anchor = anchorTo(from.state.doc.anchor(about), from);
      return anchor
        ? send(
            null,
            {
              excerpt: textInSpans(from, [about]),
              ...command,
              target: { anchor, type: 'range' },
            },
            opts
          )
        : { reason: 'anchor-unavailable', status: 'invalid' };
    },
    store,

    /** Calls a listener each time something of a topic is another one. The result stops it. */
    subscribe: (topic: Topic, listener: Listener) =>
      recall(signals, topic, createSignal).subscribe(listener),
    /** Listens to the store, until the result runs. */
    watch: () => {
      ready ??= pull();
      return store.watch(() => void pull());
    },
  };
}

export const getCommentsEditorRuntime = (
  editor: Editor
): CommentsEditorRuntime =>
  recall(runtimes, hostOf(editor).stores, () =>
    createCommentsEditorRuntime(editor)
  );
