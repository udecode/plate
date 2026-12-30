import { contributionFacet, type Editor, facet, hasPlugin } from '../../core';
import { isPlainRecord } from './admission';
import { commentsApplyRemote } from './api';
import type { CommentsPlugin as BaseCommentsPlugin } from './plugin';
import type { CommentRemoteUpdate } from './types';

/** Default room event name used for broadcasting comment sync updates. */
export const COMMENT_SYNC_EVENT = 'comments:update';
/** Default maximum serialized byte size accepted for a comment sync payload. */
export const DEFAULT_COMMENT_SYNC_MAX_BYTES = 14 * 1024;

/** Room event envelope carrying a serialized comment sync payload. */
export type CommentSyncRoomEvent = Readonly<{
  name: string;
  payload: unknown;
}>;

/** Minimal sync server interface supporting room-scoped event broadcasts. */
export type SyncServerBroadcastLike<TMatch = unknown> = Readonly<{
  broadcast: (
    room: string,
    event: CommentSyncRoomEvent,
    match?: TMatch
  ) => Promise<void> | void;
}>;

/** Options customizing event name, filter match, and payload size limit. */
export type BroadcastCommentUpdateOptions<TMatch = unknown> = Readonly<{
  eventName?: string;
  match?: TMatch;
  maxPayloadBytes?: number;
}>;

/** Minimal editor shape required to subscribe and apply synced comment updates. */
export type SyncCommentEditorLike = Readonly<{
  applyRemote?: (update: CommentRemoteUpdate) => void;
  subscribeEvent?: (
    listener: (event: CommentSyncRoomEvent) => void
  ) => () => void;
}>;

/** Options for wiring incoming sync room events to the comments plugin. */
export type BindSyncCommentUpdatesOptions = Readonly<{
  commentsPlugin: typeof BaseCommentsPlugin;
  eventName?: string;
  maxPayloadBytes?: number;
  onInvalidPayload?: (reason: string) => void;
}>;

type SyncEventSubscriber = (
  editor: Editor,
  listener: (event: CommentSyncRoomEvent) => void
) => () => void;

const encoder = new TextEncoder();

const isCommentId = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0;

const isVersion = (value: unknown): value is number =>
  typeof value === 'number' &&
  Number.isSafeInteger(value) &&
  value >= 0 &&
  value < Number.MAX_SAFE_INTEGER;

const isIsoTimestamp = (value: unknown): value is string =>
  typeof value === 'string' &&
  /^\d{4}-\d{2}-\d{2}T/.test(value) &&
  Number.isFinite(Date.parse(value));

const isValidChangeTarget = (target: Record<string, unknown>): boolean => {
  if (target.type !== 'change' || !isCommentId(target.id)) return false;
  for (const key of Object.keys(target)) {
    if (
      key !== 'type' &&
      key !== 'id' &&
      key !== 'incarnation' &&
      key !== 'members'
    ) {
      return false;
    }
  }
  if (target.incarnation !== undefined && !isCommentId(target.incarnation)) {
    return false;
  }
  if (target.members !== undefined) {
    if (!Array.isArray(target.members)) return false;
    for (const member of target.members) {
      if (!isPlainRecord(member) || !isCommentId(member.id)) return false;
      for (const key of Object.keys(member)) {
        if (key !== 'id' && key !== 'incarnations') return false;
      }
      if (
        member.incarnations !== undefined &&
        (!Array.isArray(member.incarnations) ||
          !member.incarnations.every(isCommentId))
      ) {
        return false;
      }
    }
  }
  return true;
};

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

const extractBodyText = (nodes: readonly unknown[]): string => {
  let out = '';
  for (const node of nodes) {
    if (!isPlainRecord(node)) continue;
    if (typeof node.text === 'string') {
      out += node.text;
    } else if (Array.isArray(node.children)) {
      if (typeof node.ref === 'string' && node.ref.trim().length > 0) {
        out += node.ref;
      }
      out += extractBodyText(node.children);
    }
  }
  return out;
};

const isValidCommentThread = (input: unknown): boolean => {
  if (!isPlainRecord(input)) return false;
  if (
    !isCommentId(input.id) ||
    !isCommentId(input.userId) ||
    !isIsoTimestamp(input.createdAt) ||
    typeof input.excerpt !== 'string' ||
    (input.version !== undefined && !isVersion(input.version)) ||
    !isPlainRecord(input.target) ||
    (input.target.type === 'range'
      ? Object.keys(input.target).length !== 1
      : !isValidChangeTarget(input.target)) ||
    (input.data !== undefined &&
      input.data !== null &&
      !isPlainRecord(input.data)) ||
    (input.resolution !== null &&
      (!isPlainRecord(input.resolution) ||
        (input.resolution.resolvedAt !== null &&
          !isIsoTimestamp(input.resolution.resolvedAt)) ||
        (input.resolution.userId !== null &&
          !isCommentId(input.resolution.userId)))) ||
    !Array.isArray(input.messages) ||
    input.messages.length === 0
  ) {
    return false;
  }
  const messageIds = new Set<string>();
  for (const message of input.messages) {
    if (
      !isPlainRecord(message) ||
      !isCommentId(message.id) ||
      messageIds.has(message.id) ||
      !isCommentId(message.userId) ||
      !isIsoTimestamp(message.createdAt) ||
      (message.editedAt !== undefined && !isIsoTimestamp(message.editedAt)) ||
      (message.data !== undefined &&
        message.data !== null &&
        !isPlainRecord(message.data)) ||
      !isValidCommentNodeList(message.body) ||
      extractBodyText(message.body as readonly unknown[]).trim().length === 0
    ) {
      return false;
    }
    messageIds.add(message.id);
  }
  return true;
};

const isValidCommentAnchorEndpoint = (ep: unknown): boolean =>
  isPlainRecord(ep) &&
  isCommentId(ep.elementId) &&
  typeof ep.offset === 'number' &&
  Number.isSafeInteger(ep.offset) &&
  ep.offset >= 0;

const isValidCommentAnchor = (anchor: unknown): boolean => {
  if (!isPlainRecord(anchor)) return false;
  return !(
    Object.keys(anchor).some(
      (key) => !['start', 'end', 'quote', 'revision', 'root'].includes(key)
    ) ||
    !isValidCommentAnchorEndpoint(anchor.start) ||
    !isValidCommentAnchorEndpoint(anchor.end) ||
    !isPlainRecord(anchor.quote) ||
    typeof anchor.quote.exact !== 'string' ||
    (anchor.quote.prefix !== undefined &&
      typeof anchor.quote.prefix !== 'string') ||
    (anchor.quote.suffix !== undefined &&
      typeof anchor.quote.suffix !== 'string') ||
    (anchor.revision !== undefined && !isCommentId(anchor.revision)) ||
    (anchor.root !== undefined && !isCommentId(anchor.root))
  );
};

/** Validates and bounds an untrusted comment sync payload before applying it. */
export function parseCommentSyncPayload(
  payload: unknown,
  maxPayloadBytes = DEFAULT_COMMENT_SYNC_MAX_BYTES
): CommentRemoteUpdate | null {
  if (
    typeof maxPayloadBytes !== 'number' ||
    !Number.isFinite(maxPayloadBytes) ||
    maxPayloadBytes <= 0
  ) {
    return null;
  }
  if (!isPlainRecord(payload)) return null;
  let serialized: string;
  try {
    serialized = JSON.stringify(payload);
  } catch {
    return null;
  }
  if (
    typeof serialized !== 'string' ||
    encoder.encode(serialized).byteLength > maxPayloadBytes
  ) {
    return null;
  }
  const rec = payload;
  if (rec.version !== undefined && !isVersion(rec.version)) return null;
  if (rec.upserts !== undefined && !Array.isArray(rec.upserts)) return null;
  if (rec.deletes !== undefined && !Array.isArray(rec.deletes)) return null;

  if (Array.isArray(rec.upserts)) {
    for (const item of rec.upserts) {
      if (!isPlainRecord(item)) return null;
      if (item.version !== undefined && !isVersion(item.version)) return null;
      if (!isValidCommentThread(item.thread)) return null;
      const threadTargetType = (
        (item.thread as Record<string, unknown>).target as Record<
          string,
          unknown
        >
      ).type;
      if (item.anchor !== undefined) {
        if (threadTargetType === 'change') return null;
        if (!isValidCommentAnchor(item.anchor)) return null;
      }
      if (item.mutationId !== undefined && !isCommentId(item.mutationId)) {
        return null;
      }
    }
  }
  if (Array.isArray(rec.deletes)) {
    for (const item of rec.deletes) {
      if (!isPlainRecord(item) || !isCommentId(item.id)) return null;
      if (item.version !== undefined && !isVersion(item.version)) return null;
      if (item.mutationId !== undefined && !isCommentId(item.mutationId)) {
        return null;
      }
    }
  }

  const hasUpserts = Array.isArray(rec.upserts) && rec.upserts.length > 0;
  const hasDeletes = Array.isArray(rec.deletes) && rec.deletes.length > 0;
  if (!hasUpserts && !hasDeletes) return null;
  const validated = payload as CommentRemoteUpdate;
  if (validated.upserts?.some(({ thread }) => thread.data === null)) {
    return {
      ...validated,
      upserts: validated.upserts.map((item) => {
        if (item.thread.data !== null) return item;
        const { data: _data, ...thread } = item.thread;
        return { ...item, thread };
      }),
    };
  }
  return validated;
}

/** Validates and broadcasts a comment update event to a sync room. */
export async function broadcastCommentUpdate<TMatch = unknown>(
  server: SyncServerBroadcastLike<TMatch>,
  room: string,
  update: CommentRemoteUpdate,
  options?: BroadcastCommentUpdateOptions<TMatch>
): Promise<boolean> {
  if (!room || typeof room !== 'string') return false;
  const validated = parseCommentSyncPayload(
    update,
    options?.maxPayloadBytes ?? DEFAULT_COMMENT_SYNC_MAX_BYTES
  );
  if (!validated) return false;
  try {
    await server.broadcast(
      room,
      {
        name: options?.eventName ?? COMMENT_SYNC_EVENT,
        payload: validated,
      },
      options?.match
    );
    return true;
  } catch {
    return false;
  }
}

const isEditorHost = (host: Editor | SyncCommentEditorLike): host is Editor =>
  'state' in host && typeof host.update === 'function';

/** Subscribes an editor to remote comment sync events and returns an unsubscriber. */
export function bindSyncCommentUpdates(
  host: Editor | SyncCommentEditorLike,
  options: BindSyncCommentUpdatesOptions
): () => void {
  const eventName = options.eventName ?? COMMENT_SYNC_EVENT;
  const maxPayloadBytes =
    options.maxPayloadBytes ?? DEFAULT_COMMENT_SYNC_MAX_BYTES;
  if (isEditorHost(host)) {
    const subscribe = facet(host, contributionFacet).find(
      (entry) => entry.id === 'sync.events'
    )?.value as SyncEventSubscriber | undefined;
    if (typeof subscribe !== 'function') return () => {};
    return subscribe(host, (event) => {
      if (event.name !== eventName) return;
      const parsed = parseCommentSyncPayload(event.payload, maxPayloadBytes);
      if (!parsed) {
        options.onInvalidPayload?.('invalid-comment-sync-payload');
        return;
      }
      if (!hasPlugin(host, options.commentsPlugin)) return;
      try {
        commentsApplyRemote(host, parsed);
      } catch {
        options.onInvalidPayload?.('apply-remote-failed');
      }
    });
  }
  const { subscribeEvent } = host;
  if (!subscribeEvent) return () => {};

  return subscribeEvent((event: CommentSyncRoomEvent) => {
    if (event.name !== eventName) return;
    const parsed = parseCommentSyncPayload(event.payload, maxPayloadBytes);
    if (!parsed) {
      options.onInvalidPayload?.('invalid-comment-sync-payload');
      return;
    }
    try {
      host.applyRemote?.(parsed);
    } catch {
      options.onInvalidPayload?.('apply-remote-failed');
    }
  });
}
