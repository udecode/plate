import { measureMessage } from './protocol';

export const SYNC_PRESENCE_PREFIX = 'p:';

/** Max UTF-8 bytes allowed on the wire for any single ephemeral presence frame. */
export const SYNC_MAX_PRESENCE_BYTES = 4096;

/** Max UTF-8 bytes of compact presence data stored on a Durable Object socket attachment. */
export const SYNC_DO_ATTACHMENT_PRESENCE_BYTES = 512;

export type SyncWirePoint = Readonly<{
  id: string;
  offset: number;
  root?: string;
}>;

export type SyncWireSelection = Readonly<{
  anchor: SyncWirePoint;
  focus: SyncWirePoint;
}>;

export type SyncPresenceClientFrame = Readonly<{
  selection: SyncWireSelection | null;
  version: number;
}>;

export type SyncPresencePeerState = Readonly<{
  actor: string;
  peer: string;
  selection: SyncWireSelection | null;
  version: number;
}>;

export type SyncPresenceServerFrame =
  | Readonly<{
      actor: string;
      peer: string;
      selection: SyncWireSelection | null;
      type: 'presence';
      version: number;
    }>
  | Readonly<{
      peer: string;
      type: 'presence_leave';
    }>
  | Readonly<{
      peers: readonly SyncPresencePeerState[];
      type: 'presence_state';
    }>;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isSafeCount = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

const isWirePoint = (value: unknown): value is SyncWirePoint =>
  isRecord(value) &&
  typeof value.id === 'string' &&
  value.id.length > 0 &&
  value.id.length <= 128 &&
  isSafeCount(value.offset) &&
  (value.root === undefined ||
    (typeof value.root === 'string' &&
      value.root.length > 0 &&
      value.root.length <= 128));

const isWireSelection = (value: unknown): value is SyncWireSelection =>
  isRecord(value) && isWirePoint(value.anchor) && isWirePoint(value.focus);

const isPeerState = (value: unknown): value is SyncPresencePeerState =>
  isRecord(value) &&
  typeof value.actor === 'string' &&
  value.actor.length > 0 &&
  typeof value.peer === 'string' &&
  value.peer.length > 0 &&
  isSafeCount(value.version) &&
  (value.selection === null || isWireSelection(value.selection));

export const encodePresenceClientFrame = (
  frame: SyncPresenceClientFrame
): string | null => {
  const payload = `${SYNC_PRESENCE_PREFIX}${JSON.stringify(frame)}`;

  return measureMessage(payload, SYNC_MAX_PRESENCE_BYTES) === null
    ? null
    : payload;
};

export const encodePresenceServerFrame = (
  frame: SyncPresenceServerFrame
): string => `${SYNC_PRESENCE_PREFIX}${JSON.stringify(frame)}`;

export const parsePresenceClientFrame = (
  raw: string
): SyncPresenceClientFrame | null => {
  if (!raw.startsWith(SYNC_PRESENCE_PREFIX)) return null;
  if (measureMessage(raw, SYNC_MAX_PRESENCE_BYTES) === null) return null;

  let parsed: unknown;

  try {
    parsed = JSON.parse(raw.slice(SYNC_PRESENCE_PREFIX.length));
  } catch {
    return null;
  }

  if (!isRecord(parsed)) return null;
  if (!isSafeCount(parsed.version)) return null;
  if (parsed.selection !== null && !isWireSelection(parsed.selection)) {
    return null;
  }

  const selection =
    parsed.selection === null
      ? null
      : {
          anchor: {
            id: parsed.selection.anchor.id,
            offset: parsed.selection.anchor.offset,
            ...(parsed.selection.anchor.root === undefined
              ? {}
              : { root: parsed.selection.anchor.root }),
          },
          focus: {
            id: parsed.selection.focus.id,
            offset: parsed.selection.focus.offset,
            ...(parsed.selection.focus.root === undefined
              ? {}
              : { root: parsed.selection.focus.root }),
          },
        };

  return { selection, version: parsed.version };
};

export const parsePresenceServerFrame = (
  raw: string
): SyncPresenceServerFrame | null => {
  if (!raw.startsWith(SYNC_PRESENCE_PREFIX)) return null;

  let parsed: unknown;

  try {
    parsed = JSON.parse(raw.slice(SYNC_PRESENCE_PREFIX.length));
  } catch {
    return null;
  }

  if (!isRecord(parsed)) return null;

  switch (parsed.type) {
    case 'presence': {
      return isPeerState(parsed)
        ? {
            actor: parsed.actor,
            peer: parsed.peer,
            selection: parsed.selection,
            type: 'presence',
            version: parsed.version,
          }
        : null;
    }
    case 'presence_leave': {
      return typeof parsed.peer === 'string' && parsed.peer.length > 0
        ? { peer: parsed.peer, type: 'presence_leave' }
        : null;
    }
    case 'presence_state': {
      return Array.isArray(parsed.peers) && parsed.peers.every(isPeerState)
        ? { peers: parsed.peers, type: 'presence_state' }
        : null;
    }
    default: {
      return null;
    }
  }
};
