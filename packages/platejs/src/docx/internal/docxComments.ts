import {
  allBlocks,
  type Anchor,
  byId as nodeKeyById,
  contributionFacet,
  type Editor,
  facet,
  innerText,
  isElementNode,
  type NodeJSON,
  recordGet,
  relocateTextQuoteAnchor,
  runsIn,
  span,
  type Span,
  textOf,
  type TextQuoteAnchor,
} from '../../core';
import { selectionRoot } from '../../core/tree-selection';
import { reviewOf } from './review';
import type { DocxComment } from './types';
import { cloneJson, isRecord } from './units';

const WORD_COMMENT_USER_PREFIX = 'word:';
const COMMENT_MARK = 'comment';
const COMMENT_THREADS_COLLECTION = 'comment-threads';
const COMMENT_ANCHORS_COLLECTION = 'comment-anchors';
const COMMENT_MESSAGES_COLLECTION = 'comment-messages';
const AUTHORED_THREADS_COLLECTION = 'authored-threads';
const AUTHORED_COMMENT_SEP = '/';

/** Word comment author identity mapped into Plate comment threads. */
export type DocxCommentUser = Readonly<{
  id: string;
  name: string;
}>;

type DocxCommentThreadRecord = Readonly<{
  createdAt: string;
  excerpt: string;
  id: string;
  messages: ReadonlyArray<
    Readonly<{
      body: readonly NodeJSON[];
      createdAt: string;
      data?: Readonly<Record<string, unknown>>;
      id: string;
      userId: string;
    }>
  >;
  range: Span;
  resolution: Readonly<{
    resolvedAt: string | null;
    userId: string | null;
  }> | null;
  userId: string;
}>;

/** Comment threads, author records, and original DOCX comments extracted on import. */
export type ImportedDocxComments = Readonly<{
  imported: number;
  originals: ReadonlyMap<string, DocxComment>;
  skipped: number;
  threads: readonly DocxCommentThreadRecord[];
  users: Readonly<Record<string, DocxCommentUser>>;
}>;

/** Options controlling how Plate comment threads serialize into DOCX comment parts. */
export type ToDocxCommentsOptions = Readonly<{
  getAuthor?: (
    userId: string
  ) => Readonly<{ initials?: string; name: string }> | null | undefined;
  originals?: ReadonlyMap<string, DocxComment> | null;
  projection: 'accepted' | 'proposed' | 'review';
  threads?: readonly DocxCommentThreadRecord[];
}>;

/** Serialized DOCX comments paired with the count of omitted unanchored threads. */
export type ExportedDocxComments = Readonly<{
  comments: readonly DocxComment[];
  omittedCount: number;
}>;

const isWordCommentUserId = (userId: string): boolean =>
  userId.startsWith(WORD_COMMENT_USER_PREFIX);

const formatWordCommentUser = (comment: DocxComment): DocxCommentUser => {
  const name = comment.author?.name.trim() || 'Unknown';
  const id = `${WORD_COMMENT_USER_PREFIX}${JSON.stringify([
    name,
    comment.author?.initials ?? '',
  ])}`;
  return Object.freeze({ id, name });
};

const plainText = (nodes: readonly NodeJSON[]): string =>
  nodes
    .map((n) => (isElementNode(n) ? plainText(n.children) : n.text))
    .join('');

const hasVoidRef = (nodes: readonly NodeJSON[]): boolean =>
  nodes.some(
    (n) =>
      isElementNode(n) && (typeof n.ref === 'string' || hasVoidRef(n.children))
  );

const commentHasContent = (comment: DocxComment): boolean =>
  plainText(comment.body).trim().length > 0 || hasVoidRef(comment.body);

const deriveInitials = (name: string): string =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .map((p) => p[0])
    .join('')
    .slice(0, 4);

const trimNonEmpty = (v: unknown): string | null =>
  typeof v === 'string' && v.trim().length > 0 ? v.trim() : null;

const readReactions = (
  data: Readonly<Record<string, unknown>> | undefined,
  getAuthor?: ToDocxCommentsOptions['getAuthor']
): DocxComment['reactions'] => {
  const raw = data?.reactions;
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  const reactions: Array<NonNullable<DocxComment['reactions']>[number]> = [];
  for (const item of raw) {
    if (!isRecord(item)) continue;
    const emoji = trimNonEmpty(item.emoji);
    if (!emoji) continue;
    const userId = trimNonEmpty(item.userId);
    const createdAt = trimNonEmpty(item.createdAt);
    const rawAuthor = isRecord(item.author) ? item.author : null;
    const expName = trimNonEmpty(rawAuthor?.name);
    const expInit = trimNonEmpty(rawAuthor?.initials) ?? undefined;
    const profile = !expName && userId ? getAuthor?.(userId) : undefined;
    const profName = profile?.name.trim();
    const author = expName
      ? Object.freeze({
          ...(expInit ? { initials: expInit } : {}),
          name: expName,
        })
      : profName
        ? Object.freeze({
            ...(profile?.initials?.trim()
              ? { initials: profile.initials.trim() }
              : {}),
            name: profName,
          })
        : null;
    reactions.push(
      Object.freeze({
        ...(author ? { author } : {}),
        ...(createdAt ? { createdAt } : {}),
        emoji,
        ...(userId ? { userId } : {}),
      })
    );
  }
  return reactions.length > 0 ? Object.freeze(reactions) : undefined;
};

/** Converts imported DOCX comments into editor-anchored comment threads and user profiles. */
export const fromDocxComments = (
  editor: Editor,
  source: readonly DocxComment[]
): ImportedDocxComments => {
  if (source.length === 0) {
    return Object.freeze({
      imported: 0,
      originals: new Map(),
      skipped: 0,
      threads: Object.freeze([]),
      users: Object.freeze({}),
    });
  }

  const importedAt = new Date().toISOString();
  const timestamp = (value: string | null) =>
    value &&
    /^\d{4}-\d{2}-\d{2}T/.test(value) &&
    Number.isFinite(Date.parse(value))
      ? value
      : importedAt;

  const byId = new Map<string, DocxComment>();
  const orderById = new Map<string, number>();
  source.forEach((c, idx) => {
    if (!byId.has(c.id)) {
      byId.set(c.id, c);
      orderById.set(c.id, idx);
    }
  });

  const groups = new Map<string, DocxComment[]>();
  for (const comment of byId.values()) {
    let cur = comment;
    const seen = new Set([comment.id]);
    while (cur.parentId) {
      const parent = byId.get(cur.parentId);
      if (!parent || seen.has(parent.id)) break;
      seen.add(parent.id);
      cur = parent;
    }
    const list = groups.get(cur.id) ?? [];
    list.push(comment);
    groups.set(cur.id, list);
  }

  const users: Record<string, DocxCommentUser> = {};
  const threads: DocxCommentThreadRecord[] = [];
  const originalEntries: Array<
    Readonly<{ comment: DocxComment; key: string; order: number }>
  > = [];
  let imported = 0;

  for (const [rootId, group] of groups) {
    const root = byId.get(rootId) ?? group[0];
    const target = root.target ?? group.find((c) => c.target)?.target;
    const seen = new Set<string>();
    const kept = [root, ...group.filter((c) => c !== root)].filter((c) => {
      if (seen.has(c.id) || !commentHasContent(c)) return false;
      seen.add(c.id);
      return true;
    });
    if (!target || kept.length === 0) continue;

    const rootName = selectionRoot(target.range);
    const size = editor.doc.size(rootName);
    const { anchor, focus } = target.range;
    if (
      anchor.pos < 0 ||
      anchor.pos > size ||
      focus.pos < 0 ||
      focus.pos > size
    ) {
      continue;
    }

    const excerpt = textOf(editor, target.range);
    const messages = kept.map((c) => {
      const user = formatWordCommentUser(c);
      users[user.id] ??= user;
      return Object.freeze({
        body: cloneJson(c.body),
        createdAt: timestamp(c.createdAt),
        ...(c.reactions?.length
          ? { data: Object.freeze({ reactions: cloneJson(c.reactions) }) }
          : {}),
        id: `word:${c.id}`,
        userId: user.id,
      });
    });

    const id = `word:${root.id}`;
    threads.push(
      Object.freeze({
        createdAt: messages[0].createdAt,
        excerpt,
        id,
        messages: Object.freeze(messages),
        range: target.range,
        resolution:
          root.resolved === true || kept[0].resolved === true
            ? Object.freeze({ resolvedAt: null, userId: null })
            : null,
        userId: messages[0].userId,
      })
    );
    kept.forEach((comment, i) => {
      originalEntries.push({
        comment,
        key: `${id}:${messages[i].id}`,
        order: orderById.get(comment.id) ?? Number.MAX_SAFE_INTEGER,
      });
    });
    imported += messages.length;
  }

  originalEntries.sort((a, b) => a.order - b.order);
  return Object.freeze({
    imported,
    originals: new Map(
      originalEntries.map(({ comment, key }) => [key, comment])
    ),
    skipped: source.length - imported,
    threads: Object.freeze(threads),
    users: Object.freeze(users),
  });
};

type CommentsContributionLike = Readonly<{
  attachment: (
    id: string
  ) =>
    | Readonly<{ range: Span; status: 'attached'; type: 'range' }>
    | Readonly<{ status: 'unavailable'; type: 'range' }>
    | Readonly<{ ranges: readonly Span[]; type: 'change' }>
    | null;
  getThreads: () => ReadonlyArray<
    Readonly<{
      createdAt: string;
      excerpt: string;
      id: string;
      messages: DocxCommentThreadRecord['messages'];
      resolution: DocxCommentThreadRecord['resolution'];
      userId: string;
    }>
  >;
}>;

const commentMarkIdsOf = (value: unknown): readonly string[] => {
  if (typeof value === 'string' && value.length > 0) return [value];
  if (Array.isArray(value)) {
    return value.filter(
      (item): item is string => typeof item === 'string' && item.length > 0
    );
  }
  return [];
};

const findMarkedRangeForComment = (editor: Editor, id: string): Span | null => {
  const roots: Array<string | undefined> = [
    undefined,
    ...editor.state.doc.roots().filter((r) => r !== 'main'),
  ];
  for (const root of roots) {
    const size = editor.state.doc.size(root);
    if (size <= 0) continue;
    let firstFrom: number | null = null;
    let lastTo: number | null = null;
    for (const run of runsIn(editor.state.doc, span(0, size, root))) {
      if (!commentMarkIdsOf(run.marks[COMMENT_MARK]).includes(id)) continue;
      if (firstFrom === null) firstFrom = run.from;
      lastTo = run.to;
    }
    if (firstFrom !== null && lastTo !== null && lastTo > firstFrom) {
      return span(firstFrom, lastTo, root);
    }
  }
  return null;
};

const resolveStoredCommentAnchor = (
  editor: Editor,
  raw: unknown
): Span | null => {
  if (!isRecord(raw) || !isRecord(raw.start) || !isRecord(raw.end)) return null;
  const root =
    typeof raw.root === 'string' && raw.root.length > 0 && raw.root !== 'main'
      ? raw.root
      : undefined;
  const quote = isRecord(raw.quote) ? raw.quote : null;
  const exact = typeof quote?.exact === 'string' ? quote.exact : '';
  const blocks = allBlocks(editor.state, root);
  const findBlock = (elementId: unknown) => {
    if (typeof elementId !== 'string' || !elementId) return null;
    const key = nodeKeyById(editor.state, elementId, root);
    if (key) {
      const hit = blocks.find((b) => b.key === key);
      if (hit) return hit;
    }
    for (let i = 0; i < blocks.length; i += 1) {
      const b = blocks[i];
      const bid =
        typeof b.node.id === 'string' && b.node.id.length > 0
          ? b.node.id
          : `block:${i}`;
      if (bid === elementId) return b;
    }
    return null;
  };
  const startBlock = findBlock(raw.start.elementId);
  const endBlock = findBlock(raw.end.elementId);
  if (
    startBlock &&
    endBlock &&
    typeof raw.start.offset === 'number' &&
    typeof raw.end.offset === 'number'
  ) {
    const startText = innerText(editor.state, startBlock);
    const endText = innerText(editor.state, endBlock);
    const from =
      startBlock.start + Math.min(raw.start.offset, startText.length);
    const to = endBlock.start + Math.min(raw.end.offset, endText.length);
    if (to > from) {
      const candidate = span(from, to, root);
      if (!exact || textOf(editor, candidate) === exact) return candidate;
    }
  }
  if (!exact) return null;
  const relocated = relocateTextQuoteAnchor(editor.state, {
    exact,
    prefix: typeof quote?.prefix === 'string' ? quote.prefix : '',
    suffix: typeof quote?.suffix === 'string' ? quote.suffix : '',
    ...(root ? { root } : {}),
  });
  return relocated.status === 'exact' || relocated.status === 'fuzzy'
    ? relocated.range
    : null;
};

const parseMessageKeyThreadId = (key: string): string | null => {
  const idx = key.indexOf(':');
  if (idx <= 0) return null;
  try {
    return decodeURIComponent(key.slice(0, idx));
  } catch {
    return null;
  }
};

const normalizeMessageRecord = (
  raw: unknown
): DocxCommentThreadRecord['messages'][number] | null => {
  if (
    !isRecord(raw) ||
    typeof raw.id !== 'string' ||
    !raw.id ||
    typeof raw.userId !== 'string' ||
    typeof raw.createdAt !== 'string' ||
    !Array.isArray(raw.body)
  ) {
    return null;
  }
  return Object.freeze({
    body: cloneJson(raw.body as readonly NodeJSON[]),
    createdAt: raw.createdAt,
    ...(isRecord(raw.data) ? { data: cloneJson(raw.data) } : {}),
    id: raw.id,
    userId: raw.userId,
  });
};

const compareMessagesByCreatedAt = (
  a: DocxCommentThreadRecord['messages'][number],
  b: DocxCommentThreadRecord['messages'][number]
): number => {
  const aMs = Date.parse(a.createdAt);
  const bMs = Date.parse(b.createdAt);
  if (Number.isFinite(aMs) && Number.isFinite(bMs) && aMs !== bMs) {
    return aMs - bMs;
  }
  if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? -1 : 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
};

const normalizeAuthoredBody = (body: unknown): readonly NodeJSON[] => {
  if (
    Array.isArray(body) &&
    body.length > 0 &&
    body.every((n) => isRecord(n) && ('text' in n || 'type' in n))
  ) {
    return cloneJson(body as readonly NodeJSON[]);
  }
  const text =
    typeof body === 'string' ? body : body == null ? '' : JSON.stringify(body);
  return Object.freeze([
    Object.freeze({
      children: Object.freeze([Object.freeze({ text })]),
      type: 'paragraph',
    }),
  ]);
};

const isoFromEpochMs = (value: unknown, fallback: string): string =>
  typeof value === 'number' && Number.isFinite(value)
    ? new Date(value).toISOString()
    : fallback;

const readStoredThreads = (
  editor: Editor
): Readonly<{
  omittedCount: number;
  threads: readonly DocxCommentThreadRecord[];
}> => {
  const out: DocxCommentThreadRecord[] = [];
  const seenIds = new Set<string>();
  let omittedCount = 0;

  const commentsContrib = facet(editor, contributionFacet).find(
    (entry) => entry.id === 'comments.threads'
  )?.value as ((e: Editor) => CommentsContributionLike) | undefined;
  if (typeof commentsContrib === 'function') {
    const bridge = commentsContrib(editor);
    for (const thread of bridge.getThreads()) {
      seenIds.add(thread.id);
      const att = bridge.attachment(thread.id);
      const range =
        att?.type === 'range' && att.status === 'attached'
          ? att.range
          : att?.type === 'change' && att.ranges.length > 0
            ? att.ranges[0]
            : null;
      if (!range || thread.messages.length === 0) {
        omittedCount += 1;
        continue;
      }
      out.push(
        Object.freeze({
          createdAt: thread.createdAt,
          excerpt: thread.excerpt,
          id: thread.id,
          messages: thread.messages,
          range,
          resolution: thread.resolution,
          userId: thread.userId,
        })
      );
    }
  }

  const doc = editor.doc.toJSON();
  const commentThreads = doc.records?.[COMMENT_THREADS_COLLECTION];
  if (commentThreads) {
    const commentAnchors = doc.records?.[COMMENT_ANCHORS_COLLECTION];
    const commentMessages = doc.records?.[COMMENT_MESSAGES_COLLECTION];
    const messagesByThread = new Map<
      string,
      Array<DocxCommentThreadRecord['messages'][number]>
    >();
    if (commentMessages) {
      for (const [key, rawMsg] of Object.entries(commentMessages)) {
        const msg = normalizeMessageRecord(rawMsg);
        if (!msg) continue;
        const threadId =
          isRecord(rawMsg) && typeof rawMsg.threadId === 'string'
            ? rawMsg.threadId
            : parseMessageKeyThreadId(key);
        if (!threadId) continue;
        const list = messagesByThread.get(threadId) ?? [];
        list.push(msg);
        messagesByThread.set(threadId, list);
      }
    }
    for (const [id, rec] of Object.entries(commentThreads)) {
      if (seenIds.has(id) || !isRecord(rec) || typeof rec.id !== 'string') {
        continue;
      }
      seenIds.add(id);
      const inlineMsgs = Array.isArray(rec.messages)
        ? rec.messages
            .map(normalizeMessageRecord)
            .filter(
              (m): m is DocxCommentThreadRecord['messages'][number] =>
                m !== null
            )
        : [];
      const perMsgs = messagesByThread.get(id) ?? [];
      let messages: DocxCommentThreadRecord['messages'];
      if (perMsgs.length === 0) {
        messages = inlineMsgs;
      } else {
        const merged = new Map<
          string,
          DocxCommentThreadRecord['messages'][number]
        >();
        for (const m of inlineMsgs) merged.set(m.id, m);
        for (const m of perMsgs) merged.set(m.id, m);
        messages = [...merged.values()].sort(compareMessagesByCreatedAt);
      }
      const range =
        findMarkedRangeForComment(editor, id) ??
        resolveStoredCommentAnchor(editor, commentAnchors?.[id]);
      if (!range || messages.length === 0) {
        omittedCount += 1;
        continue;
      }
      const resolution = isRecord(rec.resolution)
        ? Object.freeze({
            resolvedAt:
              typeof rec.resolution.resolvedAt === 'string'
                ? rec.resolution.resolvedAt
                : null,
            userId:
              typeof rec.resolution.userId === 'string'
                ? rec.resolution.userId
                : null,
          })
        : rec.resolved === true
          ? Object.freeze({ resolvedAt: null, userId: null })
          : null;
      out.push(
        Object.freeze({
          createdAt:
            typeof rec.createdAt === 'string'
              ? rec.createdAt
              : messages[0].createdAt,
          excerpt:
            typeof rec.excerpt === 'string'
              ? rec.excerpt
              : textOf(editor, range),
          id,
          messages: Object.freeze(messages),
          range,
          resolution,
          userId:
            typeof rec.userId === 'string' ? rec.userId : messages[0].userId,
        })
      );
    }
  }

  const legacyComments = doc.records?.comments;
  if (legacyComments) {
    for (const id of Object.keys(legacyComments)) {
      if (seenIds.has(id)) continue;
      const rec = recordGet(editor, 'comments', id);
      if (
        rec &&
        Array.isArray(rec.messages) &&
        isRecord(rec.range) &&
        isRecord(rec.range.anchor) &&
        isRecord(rec.range.focus)
      ) {
        seenIds.add(id);
        out.push(rec as unknown as DocxCommentThreadRecord);
      }
    }
  }

  const authoredThreads = doc.records?.[AUTHORED_THREADS_COLLECTION];
  if (authoredThreads) {
    const fallbackIso = new Date().toISOString();
    const review = reviewOf(editor);
    const threadRangeFn =
      review &&
      'threadRange' in review &&
      typeof (review as Readonly<{ threadRange?: unknown }>).threadRange ===
        'function'
        ? (
            review as Readonly<{
              threadRange: (id: string) => Span | null;
            }>
          ).threadRange
        : undefined;
    const commentsByThread = new Map<
      string,
      Array<{
        at: number;
        body: readonly NodeJSON[];
        by: string;
        id: string;
      }>
    >();
    for (const [key, entry] of Object.entries(authoredThreads)) {
      const sep = key.indexOf(AUTHORED_COMMENT_SEP);
      if (sep <= 0 || !isRecord(entry)) continue;
      const threadId = key.slice(0, sep);
      const commentId = key.slice(sep + 1);
      if (!commentId) continue;
      const list = commentsByThread.get(threadId) ?? [];
      list.push({
        at: typeof entry.at === 'number' ? entry.at : 0,
        body: normalizeAuthoredBody(entry.body),
        by: typeof entry.by === 'string' ? entry.by : '',
        id: commentId,
      });
      commentsByThread.set(threadId, list);
    }
    for (const [threadId, entries] of commentsByThread) {
      if (seenIds.has(threadId)) continue;
      seenIds.add(threadId);
      const sorted = entries.toSorted(
        (a, b) => a.at - b.at || (a.id < b.id ? -1 : 1)
      );
      const meta = isRecord(authoredThreads[threadId])
        ? authoredThreads[threadId]
        : {};
      let range: Span | null = threadRangeFn?.(threadId) ?? null;
      if (!range && !threadRangeFn) {
        if (isRecord(meta.anchor) && typeof meta.anchor.encoded === 'string') {
          const located = editor.doc.locate(meta.anchor as unknown as Anchor);
          const first = located.pieces[0];
          const last = located.pieces.at(-1);
          if (!located.conflicts.includes('wrong-session') && first && last) {
            range = { anchor: first.anchor, focus: last.focus };
          }
        }
        if (!range && !meta.suggested && !meta.gone) {
          const target = isRecord(meta.place)
            ? meta.place
            : isRecord(meta.quote)
              ? meta.quote
              : null;
          if (target && typeof target.exact === 'string') {
            const relocated = relocateTextQuoteAnchor(
              editor.state,
              target as unknown as TextQuoteAnchor
            );
            if (relocated.status === 'exact' || relocated.status === 'fuzzy') {
              ({ range } = relocated);
            }
          }
        }
      }
      if (!range || sorted.length === 0) {
        omittedCount += 1;
        continue;
      }
      const lastAt = sorted.at(-1)?.at ?? 0;
      const resolvedRaw = isRecord(meta.resolved) ? meta.resolved : null;
      const resolvedAtMs =
        resolvedRaw && typeof resolvedRaw.at === 'number' ? resolvedRaw.at : 0;
      const resolution =
        resolvedRaw && lastAt <= resolvedAtMs
          ? Object.freeze({
              resolvedAt: isoFromEpochMs(resolvedRaw.at, fallbackIso),
              userId:
                typeof resolvedRaw.by === 'string' ? resolvedRaw.by : null,
            })
          : null;
      const messages = sorted.map((c) =>
        Object.freeze({
          body: c.body,
          createdAt: isoFromEpochMs(c.at, fallbackIso),
          id: c.id,
          userId: c.by,
        })
      );
      const quoteExact =
        isRecord(meta.quote) && typeof meta.quote.exact === 'string'
          ? meta.quote.exact
          : textOf(editor, range);
      out.push(
        Object.freeze({
          createdAt: isoFromEpochMs(meta.at, messages[0].createdAt),
          excerpt: quoteExact,
          id: threadId,
          messages: Object.freeze(messages),
          range,
          resolution,
          userId: typeof meta.by === 'string' ? meta.by : messages[0].userId,
        })
      );
    }
  }

  return { omittedCount, threads: out };
};

/** Collects editor comment threads into DOCX comment payloads for export. */
export const toDocxComments = (
  editor: Editor,
  options: ToDocxCommentsOptions
): ExportedDocxComments => {
  const stored = options.threads ? null : readStoredThreads(editor);
  const threads = options.threads ?? stored?.threads ?? [];
  let omittedCount = stored?.omittedCount ?? 0;
  if (threads.length === 0) {
    return Object.freeze({ comments: Object.freeze([]), omittedCount });
  }
  const { getAuthor, originals } = options;
  const originalOrder = new Map<string, number>();
  if (originals) {
    let i = 0;
    originals.forEach((_c, key) => {
      originalOrder.set(key, i);
      i += 1;
    });
  }

  const emitted: Array<
    Readonly<{ comment: DocxComment; emitIndex: number; originalIndex: number }>
  > = [];

  const review = reviewOf(editor);
  const activeDoc =
    review && review.lens.kind !== 'base'
      ? review.ledger.project({ kind: 'proposed' }).doc
      : editor.doc;

  for (const thread of threads) {
    const size = activeDoc.size(selectionRoot(thread.range));
    const valid =
      thread.range.anchor.pos >= 0 &&
      thread.range.anchor.pos <= size &&
      thread.range.focus.pos >= 0 &&
      thread.range.focus.pos <= size;
    if (!valid || thread.messages.length === 0) {
      omittedCount += 1;
      continue;
    }

    const rootMsg = thread.messages[0];
    const rootOrig = rootMsg
      ? originals?.get(`${thread.id}:${rootMsg.id}`)
      : undefined;
    const parentId = rootMsg
      ? (rootOrig?.id ?? `${thread.id}:${rootMsg.id}`)
      : null;

    thread.messages.forEach((msg, idx) => {
      const key = `${thread.id}:${msg.id}`;
      const orig = originals?.get(key);
      const profile = getAuthor?.(msg.userId);
      const name = profile?.name.trim() || 'Unknown';
      const initials = profile?.initials?.trim() || deriveInitials(name);
      const author =
        orig && isWordCommentUserId(msg.userId)
          ? orig.author
          : Object.freeze({ ...(initials ? { initials } : {}), name });
      const resolved =
        idx === 0
          ? thread.resolution !== null
            ? true
            : orig?.resolved === null
              ? null
              : false
          : null;
      const reactions = readReactions(msg.data, getAuthor);

      emitted.push({
        comment: Object.freeze({
          author,
          body: msg.body,
          createdAt: orig ? orig.createdAt : msg.createdAt,
          durableId: orig?.durableId ?? null,
          id: orig?.id ?? key,
          parentId: idx === 0 ? null : parentId,
          ...(reactions ? { reactions } : {}),
          resolved,
          target: Object.freeze({ range: thread.range }),
        }),
        emitIndex: emitted.length,
        originalIndex: originalOrder.get(key) ?? Number.MAX_SAFE_INTEGER,
      });
    });
  }

  if (originalOrder.size > 0) {
    emitted.sort((a, b) =>
      a.originalIndex !== b.originalIndex
        ? a.originalIndex - b.originalIndex
        : a.emitIndex - b.emitIndex
    );
  }
  return Object.freeze({
    comments: Object.freeze(emitted.map(({ comment }) => comment)),
    omittedCount,
  });
};
