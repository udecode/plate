import { prepareCommentAnchor } from '../../internal/comments/comment-anchor.internal';
import type {
  BaseCommentsPlugin,
  CommentAnchor,
  CommentRemoteDelete,
  CommentRemoteUpdate,
  CommentRemoteUpsert,
  CommentThread,
} from './BaseCommentsPlugin';
import {
  isCommentId,
  isVersion,
  prepareCommentThread,
  record,
} from './comment-validation.internal';

/** Default sync room event name used to relay comment updates. */
export const COMMENT_SYNC_EVENT = 'comments:update';

/**
 * Default payload budget kept safely under the 16 KiB sync event frame
 * envelope so validated updates never fail room broadcast.
 */
export const DEFAULT_COMMENT_SYNC_MAX_BYTES = 14 * 1024;

const textEncoder = new TextEncoder();

const tryPrepareCommentThread = (value: unknown): CommentThread | null => {
  try {
    return prepareCommentThread(value);
  } catch {
    return null;
  }
};

const tryPrepareCommentAnchor = (value: unknown): CommentAnchor | null => {
  try {
    return prepareCommentAnchor(value);
  } catch {
    return null;
  }
};

/**
 * Validates and bounds an incoming realtime comment sync payload before
 * broadcasting or passing it into `BaseCommentsPlugin.api.applyRemote`.
 */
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
  if (!record(payload)) return null;

  let serialized: string;
  try {
    serialized = JSON.stringify(payload);
  } catch {
    return null;
  }
  if (
    typeof serialized !== 'string' ||
    textEncoder.encode(serialized).byteLength > maxPayloadBytes
  ) {
    return null;
  }

  let upserts: CommentRemoteUpsert[] | undefined;
  if (payload.upserts !== undefined) {
    if (!Array.isArray(payload.upserts)) return null;
    upserts = [];
    for (const item of payload.upserts) {
      if (!record(item)) return null;
      const thread = tryPrepareCommentThread(item.thread);
      if (!thread) return null;
      let anchor: CommentAnchor | undefined;
      if (item.anchor !== undefined) {
        if (thread.target.type === 'change') return null;
        const preparedAnchor = tryPrepareCommentAnchor(item.anchor);
        if (!preparedAnchor) return null;
        anchor = preparedAnchor;
      }
      if (item.mutationId !== undefined && !isCommentId(item.mutationId)) {
        return null;
      }
      upserts.push({
        ...(anchor ? { anchor } : {}),
        ...(item.mutationId ? { mutationId: item.mutationId } : {}),
        thread,
      });
    }
  }

  let deletes: CommentRemoteDelete[] | undefined;
  if (payload.deletes !== undefined) {
    if (!Array.isArray(payload.deletes)) return null;
    deletes = [];
    for (const item of payload.deletes) {
      if (!record(item) || !isCommentId(item.id)) return null;
      if (item.version !== undefined && !isVersion(item.version)) return null;
      if (item.mutationId !== undefined && !isCommentId(item.mutationId)) {
        return null;
      }
      deletes.push({
        id: item.id,
        ...(item.mutationId ? { mutationId: item.mutationId } : {}),
        ...(item.version !== undefined ? { version: item.version } : {}),
      });
    }
  }

  if (
    (!upserts || upserts.length === 0) &&
    (!deletes || deletes.length === 0)
  ) {
    return null;
  }

  return {
    ...(upserts && upserts.length > 0 ? { upserts } : {}),
    ...(deletes && deletes.length > 0 ? { deletes } : {}),
  };
}

/** Minimal room event envelope compatible with `platejs/sync` room events. */
export type CommentSyncRoomEvent = Readonly<{
  name: string;
  payload: unknown;
}>;

/** Minimal server broadcast host compatible with `platejs/sync/server`. */
export type SyncServerBroadcastLike<TMatch = unknown> = Readonly<{
  broadcast: (
    room: string,
    event: CommentSyncRoomEvent,
    match?: TMatch
  ) => Promise<void>;
}>;

/** Options for validating and broadcasting a realtime comment update. */
export type BroadcastCommentUpdateOptions<TMatch = unknown> = Readonly<{
  eventName?: string;
  match?: TMatch;
  maxPayloadBytes?: number;
}>;

/**
 * Validates and broadcasts a `CommentRemoteUpdate` across a sync room using an
 * optional fail-closed per-peer `match` predicate.
 */
export async function broadcastCommentUpdate<TMatch = unknown>(
  server: SyncServerBroadcastLike<TMatch>,
  room: string,
  update: CommentRemoteUpdate,
  options?: BroadcastCommentUpdateOptions<TMatch>
): Promise<boolean> {
  if (!isCommentId(room)) return false;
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

/** Minimal live editor shape compatible with `platejs/sync` and `platejs/comments`. */
export type SyncCommentEditorLike = Readonly<{
  api: Readonly<{
    sync: Readonly<{
      subscribeEvent: (
        listener: (event: CommentSyncRoomEvent) => void
      ) => () => void;
    }>;
  }>;
  plugin: (plugin: typeof BaseCommentsPlugin) => Readonly<{
    api: Readonly<{
      applyRemote: (update: CommentRemoteUpdate) => void;
    }>;
    installed: boolean;
  }>;
}>;

/** Options for subscribing a Plate editor to realtime comment sync updates. */
export type BindSyncCommentUpdatesOptions = Readonly<{
  commentsPlugin: typeof BaseCommentsPlugin;
  eventName?: string;
  maxPayloadBytes?: number;
  onInvalidPayload?: (reason: string) => void;
}>;

/**
 * Subscribes a live Plate editor to room-broadcast comment updates and
 * reconciles valid updates through `BaseCommentsPlugin.api.applyRemote`.
 */
export function bindSyncCommentUpdates(
  editor: SyncCommentEditorLike,
  options: BindSyncCommentUpdatesOptions
): () => void {
  const eventName = options.eventName ?? COMMENT_SYNC_EVENT;
  const maxPayloadBytes =
    options.maxPayloadBytes ?? DEFAULT_COMMENT_SYNC_MAX_BYTES;

  return editor.api.sync.subscribeEvent((event) => {
    if (event.name !== eventName) return;
    const parsed = parseCommentSyncPayload(event.payload, maxPayloadBytes);
    if (!parsed) {
      options.onInvalidPayload?.('invalid-comment-sync-payload');
      return;
    }
    const comments = editor.plugin(options.commentsPlugin);
    if (!comments.installed) return;
    try {
      comments.api.applyRemote(parsed);
    } catch {
      options.onInvalidPayload?.('apply-remote-failed');
    }
  });
}
