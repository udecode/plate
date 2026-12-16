import type { BaseCommentsPlugin, CommentRemoteUpdate } from './index';

export const COMMENT_SYNC_EVENT = 'comments:update';
export const DEFAULT_COMMENT_SYNC_MAX_BYTES = 14 * 1024;

export type CommentSyncRoomEvent = Readonly<{
  name: string;
  payload: unknown;
}>;

export type SyncServerBroadcastLike<TMatch = unknown> = Readonly<{
  broadcast: (
    room: string,
    event: CommentSyncRoomEvent,
    match?: TMatch
  ) => Promise<void> | void;
}>;

export type BroadcastCommentUpdateOptions<TMatch = unknown> = Readonly<{
  eventName?: string;
  match?: TMatch;
  maxPayloadBytes?: number;
}>;

export type SyncCommentEditorLike = Readonly<{
  api: Readonly<{
    sync?: Readonly<{
      subscribeEvent?: (
        listener: (event: CommentSyncRoomEvent) => void
      ) => () => void;
    }>;
    [key: string]: unknown;
  }>;
  plugin: (plugin: typeof BaseCommentsPlugin) => Readonly<{
    api: Readonly<{
      applyRemote?: (update: CommentRemoteUpdate) => void;
      [key: string]: unknown;
    }>;
    installed: boolean;
  }>;
}>;

export type BindSyncCommentUpdatesOptions = Readonly<{
  commentsPlugin: typeof BaseCommentsPlugin;
  eventName?: string;
  maxPayloadBytes?: number;
  onInvalidPayload?: (reason: string) => void;
}>;

const encoder = new TextEncoder();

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
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return null;
  }
  let serialized: string;
  try {
    serialized = JSON.stringify(payload);
  } catch {
    return null;
  }
  if (encoder.encode(serialized).byteLength > maxPayloadBytes) {
    return null;
  }
  const rec = payload as Record<string, unknown>;
  const hasUpserts = Array.isArray(rec.upserts) && rec.upserts.length > 0;
  const hasDeletes = Array.isArray(rec.deletes) && rec.deletes.length > 0;
  if (!hasUpserts && !hasDeletes) return null;
  return payload;
}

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

export function bindSyncCommentUpdates(
  editor: SyncCommentEditorLike,
  options: BindSyncCommentUpdatesOptions
): () => void {
  const eventName = options.eventName ?? COMMENT_SYNC_EVENT;
  const maxPayloadBytes =
    options.maxPayloadBytes ?? DEFAULT_COMMENT_SYNC_MAX_BYTES;
  const subscribeEvent = editor.api.sync?.subscribeEvent;
  if (!subscribeEvent) return () => {};

  return subscribeEvent((event) => {
    if (event.name !== eventName) return;
    const parsed = parseCommentSyncPayload(event.payload, maxPayloadBytes);
    if (!parsed) {
      options.onInvalidPayload?.('invalid-comment-sync-payload');
      return;
    }
    const comments = editor.plugin(options.commentsPlugin);
    if (!comments.installed) return;
    try {
      comments.api.applyRemote?.(parsed);
    } catch {
      options.onInvalidPayload?.('apply-remote-failed');
    }
  });
}
