import type {
  BaseCommentsPlugin,
  CommentAnchor,
  CommentRemoteDelete,
  CommentRemoteUpdate,
  CommentRemoteUpsert,
  CommentThread,
} from './BaseCommentsPlugin';

/** Default sync room event name used to relay comment updates. */
export const COMMENT_SYNC_EVENT = 'comments:update';

/**
 * Default payload budget kept safely under the 16 KiB sync event frame
 * envelope so validated updates never fail room broadcast.
 */
export const DEFAULT_COMMENT_SYNC_MAX_BYTES = 14 * 1024;

const textEncoder = new TextEncoder();

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isNonEmptyString = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0;

const isOptionalFiniteVersion = (value: unknown): value is number | undefined =>
  value === undefined ||
  (typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    value >= 0 &&
    value < Number.MAX_SAFE_INTEGER);

const isValidAnchorEndpoint = (value: unknown): boolean =>
  isRecord(value) &&
  isNonEmptyString(value.elementId) &&
  typeof value.offset === 'number' &&
  Number.isInteger(value.offset) &&
  value.offset >= 0;

const isValidCommentAnchor = (value: unknown): value is CommentAnchor => {
  if (!isRecord(value)) return false;
  if (value.root !== undefined && !isNonEmptyString(value.root)) return false;
  if (value.revision !== undefined && !isNonEmptyString(value.revision)) {
    return false;
  }
  if (
    !isValidAnchorEndpoint(value.start) ||
    !isValidAnchorEndpoint(value.end)
  ) {
    return false;
  }
  if (!isRecord(value.quote) || typeof value.quote.exact !== 'string') {
    return false;
  }
  if (
    value.quote.prefix !== undefined &&
    typeof value.quote.prefix !== 'string'
  ) {
    return false;
  }
  if (
    value.quote.suffix !== undefined &&
    typeof value.quote.suffix !== 'string'
  ) {
    return false;
  }
  return true;
};

const isValidCommentMessage = (value: unknown): boolean =>
  isRecord(value) &&
  isNonEmptyString(value.id) &&
  isNonEmptyString(value.userId) &&
  isNonEmptyString(value.createdAt) &&
  Array.isArray(value.body) &&
  value.body.length > 0 &&
  value.body.every((node) => isRecord(node)) &&
  (value.editedAt === undefined || isNonEmptyString(value.editedAt)) &&
  (value.data === undefined || value.data === null || isRecord(value.data));

const isValidCommentResolution = (value: unknown): boolean =>
  value === null ||
  (isRecord(value) &&
    (value.resolvedAt === null || isNonEmptyString(value.resolvedAt)) &&
    (value.userId === null || isNonEmptyString(value.userId)));

const isValidChangeMembers = (value: unknown): boolean =>
  value === undefined ||
  (Array.isArray(value) &&
    value.every(
      (member) =>
        isRecord(member) &&
        isNonEmptyString(member.id) &&
        (member.incarnations === undefined ||
          (Array.isArray(member.incarnations) &&
            member.incarnations.every((inc) => isNonEmptyString(inc))))
    ));

const isValidCommentThread = (value: unknown): value is CommentThread => {
  if (!isRecord(value)) return false;
  if (!isNonEmptyString(value.id)) return false;
  if (!isNonEmptyString(value.userId)) return false;
  if (!isNonEmptyString(value.createdAt)) return false;
  if (typeof value.excerpt !== 'string') return false;
  if (!isOptionalFiniteVersion(value.version)) return false;
  if (!isValidCommentResolution(value.resolution)) return false;
  if (
    value.data !== undefined &&
    value.data !== null &&
    !isRecord(value.data)
  ) {
    return false;
  }
  if (!Array.isArray(value.messages) || value.messages.length === 0) {
    return false;
  }
  const seenMessageIds = new Set<string>();
  for (const message of value.messages) {
    if (!isValidCommentMessage(message)) return false;
    const msgId = (message as Record<string, unknown>).id as string;
    if (seenMessageIds.has(msgId)) return false;
    seenMessageIds.add(msgId);
  }
  if (!isRecord(value.target)) return false;
  if (value.target.type === 'range') return true;
  if (
    value.target.type === 'change' &&
    isNonEmptyString(value.target.id) &&
    (value.target.incarnation === undefined ||
      isNonEmptyString(value.target.incarnation)) &&
    isValidChangeMembers(value.target.members)
  ) {
    return true;
  }
  return false;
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
  if (!isRecord(payload)) return null;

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
      if (!isRecord(item) || !isValidCommentThread(item.thread)) return null;
      if (
        item.anchor !== undefined &&
        (item.thread.target.type === 'change' ||
          !isValidCommentAnchor(item.anchor))
      ) {
        return null;
      }
      if (item.mutationId !== undefined && !isNonEmptyString(item.mutationId)) {
        return null;
      }
      upserts.push({
        ...(item.anchor ? { anchor: item.anchor } : {}),
        ...(item.mutationId ? { mutationId: item.mutationId } : {}),
        thread: item.thread,
      });
    }
  }

  let deletes: CommentRemoteDelete[] | undefined;
  if (payload.deletes !== undefined) {
    if (!Array.isArray(payload.deletes)) return null;
    deletes = [];
    for (const item of payload.deletes) {
      if (!isRecord(item) || !isNonEmptyString(item.id)) return null;
      if (!isOptionalFiniteVersion(item.version)) return null;
      if (item.mutationId !== undefined && !isNonEmptyString(item.mutationId)) {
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
  if (!isNonEmptyString(room)) return false;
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
