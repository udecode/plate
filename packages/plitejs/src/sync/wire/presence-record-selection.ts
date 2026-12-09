import { hasLoneSurrogate, utf8ByteLength } from './json';

/** Maximum number of selected record IDs in one ephemeral `SyncWireRecordSelection`. */
export const SYNC_MAX_PRESENCE_RECORD_IDS = 128;

/** Maximum UTF-8 byte size of one serialized `SyncWireRecordSelection` inside a `p:` frame. */
export const SYNC_MAX_PRESENCE_RECORD_SELECTION_BYTES = 4096;

/** Wire-encoded document-record selection sent in ephemeral sync presence updates. */
export type SyncWireRecordSelection = Readonly<{
  anchorId: string;
  focusId: string;
  ids: readonly [string, ...string[]];
  recordSet: string;
}>;

const INTERNAL_PRESENCE_RECORD_SETS = new Set(['record-meta', 'shared-state']);
const PRESENCE_RECORD_ID_MAX_LENGTH = 128;

const isRecordObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const compareStrings = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

const isPresenceSafeId = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= PRESENCE_RECORD_ID_MAX_LENGTH &&
  !value.includes('\u0000') &&
  !hasLoneSurrogate(value);

/** Validate and normalize one wire `SyncWireRecordSelection` within its byte and count caps. */
export const readPresenceRecordSelection = (
  value: unknown
): SyncWireRecordSelection | null => {
  if (!isRecordObject(value)) return null;
  for (const key of Object.keys(value)) {
    if (
      key !== 'anchorId' &&
      key !== 'focusId' &&
      key !== 'ids' &&
      key !== 'recordSet' &&
      key !== 'kind'
    ) {
      return null;
    }
  }
  if (value.kind !== undefined && value.kind !== 'record') return null;

  const { anchorId, focusId, ids, recordSet } = value;

  if (
    !isPresenceSafeId(recordSet) ||
    INTERNAL_PRESENCE_RECORD_SETS.has(recordSet)
  ) {
    return null;
  }
  if (
    !Array.isArray(ids) ||
    ids.length === 0 ||
    ids.length > SYNC_MAX_PRESENCE_RECORD_IDS
  ) {
    return null;
  }

  const normalizedIds: string[] = [];

  for (let i = 0; i < ids.length; i += 1) {
    const id = ids[i];

    if (!isPresenceSafeId(id)) return null;
    if (i > 0 && compareStrings(normalizedIds[i - 1], id) >= 0) {
      return null;
    }
    normalizedIds.push(id);
  }

  if (
    typeof anchorId !== 'string' ||
    typeof focusId !== 'string' ||
    !normalizedIds.includes(anchorId) ||
    !normalizedIds.includes(focusId)
  ) {
    return null;
  }

  const normalized: SyncWireRecordSelection = Object.freeze({
    anchorId,
    focusId,
    ids: Object.freeze(normalizedIds) as readonly [string, ...string[]],
    recordSet,
  });

  if (
    utf8ByteLength(JSON.stringify(normalized)) >
    SYNC_MAX_PRESENCE_RECORD_SELECTION_BYTES
  ) {
    return null;
  }

  return normalized;
};

export const sameWireRecordSelection = (
  left: SyncWireRecordSelection | undefined,
  right: SyncWireRecordSelection | undefined
): boolean => {
  if (left === right) return true;
  if (!left || !right) return false;
  if (
    left.recordSet !== right.recordSet ||
    left.anchorId !== right.anchorId ||
    left.focusId !== right.focusId ||
    left.ids.length !== right.ids.length
  ) {
    return false;
  }
  for (let i = 0; i < left.ids.length; i += 1) {
    if (left.ids[i] !== right.ids[i]) return false;
  }

  return true;
};
