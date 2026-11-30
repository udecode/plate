import { readJsonMeta } from './json';
import { measureMessage } from './protocol';

export const SYNC_PRESENCE_PREFIX = 'p:';

/** Max UTF-8 bytes allowed on the wire for any single ephemeral presence frame. */
export const SYNC_MAX_PRESENCE_BYTES = 4096;

/** Largest UTF-8 byte size allowed for serialized `p:` presence metadata. */
export const SYNC_MAX_PRESENCE_META_BYTES = 256;

/** Plain JSON object advertised with a peer's ephemeral presence (`<= 256 B`). */
export type SyncPresenceMeta = Readonly<Record<string, unknown>>;

/** Wire-encoded selection endpoint addressed by element ID, text-stream offset, and optional named root. */
export type SyncWirePoint = Readonly<{
  id: string;
  offset: number;
  root?: string;
}>;

/** Wire-encoded selection range sent in ephemeral sync presence updates. */
export type SyncWireSelection = Readonly<{
  anchor: SyncWirePoint;
  focus: SyncWirePoint;
}>;

export type SyncPresenceClientFrame = Readonly<{
  meta?: SyncPresenceMeta;
  selection: SyncWireSelection | null;
  version: number;
}>;

export type SyncPresencePeerState = Readonly<{
  actor: string;
  meta?: SyncPresenceMeta;
  peer: string;
  selection: SyncWireSelection | null;
  version: number;
}>;

export type SyncPresenceServerFrame =
  | Readonly<{
      actor: string;
      meta?: SyncPresenceMeta;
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

export const isWireSelection = (value: unknown): value is SyncWireSelection =>
  isRecord(value) && isWirePoint(value.anchor) && isWirePoint(value.focus);

export const cloneWireSelection = (
  selection: SyncWireSelection | null
): SyncWireSelection | null =>
  selection === null
    ? null
    : {
        anchor: {
          id: selection.anchor.id,
          offset: selection.anchor.offset,
          ...(selection.anchor.root === undefined
            ? {}
            : { root: selection.anchor.root }),
        },
        focus: {
          id: selection.focus.id,
          offset: selection.focus.offset,
          ...(selection.focus.root === undefined
            ? {}
            : { root: selection.focus.root }),
        },
      };

export const readPresenceMeta = (value: unknown): SyncPresenceMeta | null =>
  readJsonMeta(value, SYNC_MAX_PRESENCE_META_BYTES);

const canonicalizeJson = (value: unknown): string => {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalizeJson(item)).join(',')}]`;
  }
  const entries = Object.keys(value)
    .sort((left, right) => (left < right ? -1 : left > right ? 1 : 0))
    .map(
      (key) =>
        `${JSON.stringify(key)}:${canonicalizeJson((value as Record<string, unknown>)[key])}`
    );

  return `{${entries.join(',')}}`;
};

export const canonicalPresenceMeta = (
  meta: SyncPresenceMeta | undefined
): string => (meta === undefined ? '' : canonicalizeJson(meta));

export const readPresencePeerState = (
  value: unknown
): SyncPresencePeerState | null => {
  if (!isRecord(value)) return null;
  if (typeof value.actor !== 'string' || value.actor.length === 0) return null;
  if (typeof value.peer !== 'string' || value.peer.length === 0) return null;
  if (!isSafeCount(value.version)) return null;
  if (value.selection !== null && !isWireSelection(value.selection)) {
    return null;
  }

  const parsedMeta =
    value.meta === undefined
      ? undefined
      : (readPresenceMeta(value.meta) ?? undefined);

  return {
    actor: value.actor,
    ...(parsedMeta === undefined ? {} : { meta: parsedMeta }),
    peer: value.peer,
    selection: cloneWireSelection(value.selection),
    version: value.version,
  };
};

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

  let meta: SyncPresenceMeta | undefined;

  if (parsed.meta !== undefined) {
    const checked = readPresenceMeta(parsed.meta);

    if (!checked) return null;
    meta = checked;
  }

  return {
    ...(meta === undefined ? {} : { meta }),
    selection: cloneWireSelection(parsed.selection),
    version: parsed.version,
  };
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
      const peerState = readPresencePeerState(parsed);

      return peerState
        ? {
            actor: peerState.actor,
            ...(peerState.meta === undefined ? {} : { meta: peerState.meta }),
            peer: peerState.peer,
            selection: peerState.selection,
            type: 'presence',
            version: peerState.version,
          }
        : null;
    }
    case 'presence_leave': {
      return typeof parsed.peer === 'string' && parsed.peer.length > 0
        ? { peer: parsed.peer, type: 'presence_leave' }
        : null;
    }
    case 'presence_state': {
      if (!Array.isArray(parsed.peers)) return null;

      const peers: SyncPresencePeerState[] = [];

      for (const entry of parsed.peers) {
        const peerState = readPresencePeerState(entry);

        if (!peerState) return null;
        peers.push(peerState);
      }

      return { peers, type: 'presence_state' };
    }
    default: {
      return null;
    }
  }
};
