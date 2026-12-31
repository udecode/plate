import { contributionFacet, type Editor, facet, hasPlugin } from '../../core';
import {
  isAdmissibleInitialThread,
  isCommentId,
  isPlainRecord,
  isValidCommentAnchor as isValidBaseCommentAnchor,
  isValidCommentVersion,
} from './admission';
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

const ANCHOR_KEYS = new Set(['start', 'end', 'quote', 'revision', 'root']);

const isValidStrictAnchor = (anchor: unknown): boolean =>
  isValidBaseCommentAnchor(anchor) &&
  Object.keys(anchor).every((key) => ANCHOR_KEYS.has(key));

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
  if (rec.version !== undefined && !isValidCommentVersion(rec.version)) {
    return null;
  }
  if (rec.upserts !== undefined && !Array.isArray(rec.upserts)) return null;
  if (rec.deletes !== undefined && !Array.isArray(rec.deletes)) return null;

  if (Array.isArray(rec.upserts)) {
    for (const item of rec.upserts) {
      if (!isPlainRecord(item)) return null;
      if (item.version !== undefined && !isValidCommentVersion(item.version)) {
        return null;
      }
      if (!isAdmissibleInitialThread(item.thread)) return null;
      if (
        item.anchor !== undefined &&
        (item.thread.target.type === 'change' ||
          !isValidStrictAnchor(item.anchor))
      ) {
        return null;
      }
      if (item.mutationId !== undefined && !isCommentId(item.mutationId)) {
        return null;
      }
    }
  }
  if (Array.isArray(rec.deletes)) {
    for (const item of rec.deletes) {
      if (!isPlainRecord(item) || !isCommentId(item.id)) return null;
      if (item.version !== undefined && !isValidCommentVersion(item.version)) {
        return null;
      }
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
