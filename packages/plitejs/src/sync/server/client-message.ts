import type { DocumentChangeJson } from '../../core/change/document-change';
import type { SyncWireContract } from '../../core/sync-wire-schema';
import { validateSyncWireContractShape } from '../../core/sync-wire-superset';
import {
  measureMessage,
  SYNC_MAX_CAPABILITIES_BYTES,
  SYNC_MAX_TOKEN_LENGTH,
  type SyncClientMessage,
} from '../wire/protocol';
import type { DocumentBlockQuery } from '../wire/skeleton';
import { isOptionalSplitRightBias } from '../wire/split-right-bias';

export type MalformedSubmit = Readonly<{
  seq: number;
  type: 'malformed';
  writer: string;
}>;

const MAX_WRITER_LENGTH = 256;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isInteger = (value: unknown): value is number =>
  Number.isSafeInteger(value);

const isCount = (value: unknown): value is number =>
  isInteger(value) && value >= 0;

const isVersion4Change = (value: unknown): value is DocumentChangeJson =>
  isRecord(value) && value.version === 4;

const hasLoneSurrogate = (value: string): boolean => {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);

    if (code >= 0xd8_00 && code <= 0xdb_ff) {
      const next = i + 1 < value.length ? value.charCodeAt(i + 1) : 0;

      if (next < 0xdc_00 || next > 0xdf_ff) return true;
      i += 1;
    } else if (code >= 0xdc_00 && code <= 0xdf_ff) {
      return true;
    }
  }

  return false;
};

const isSafeIdentifier = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= MAX_WRITER_LENGTH &&
  !value.includes('\0') &&
  !hasLoneSurrogate(value);

const isOptionalStringMap = (
  value: unknown
): value is Readonly<Record<string, string>> | undefined => {
  if (value === undefined) return true;
  if (!isRecord(value)) return false;
  for (const [k, v] of Object.entries(value)) {
    if (!isSafeIdentifier(k) || typeof v !== 'string' || v.length > 128) {
      return false;
    }
  }

  return true;
};

const readBlockQuery = (value: unknown): DocumentBlockQuery | null => {
  if (!isRecord(value)) return null;
  const { blockIds, expectedRevision, knownHashes, maxBytes, range } = value;

  if (
    expectedRevision !== undefined &&
    (typeof expectedRevision !== 'string' || expectedRevision.length > 128)
  ) {
    return null;
  }
  if (!isOptionalStringMap(knownHashes)) return null;
  if (maxBytes !== undefined && (!isInteger(maxBytes) || maxBytes <= 0)) {
    return null;
  }

  const base = {
    ...(expectedRevision === undefined ? {} : { expectedRevision }),
    ...(knownHashes === undefined ? {} : { knownHashes }),
    ...(maxBytes === undefined ? {} : { maxBytes }),
  };

  if (range !== undefined && blockIds === undefined) {
    if (
      !isRecord(range) ||
      !isCount(range.start) ||
      !isCount(range.end) ||
      range.end < range.start
    ) {
      return null;
    }

    return { ...base, range: { end: range.end, start: range.start } };
  }

  if (Array.isArray(blockIds) && range === undefined) {
    if (blockIds.length > 10_000) return null;
    for (const id of blockIds) {
      if (typeof id !== 'string' || id.length === 0 || id.length > 256) {
        return null;
      }
    }

    return { ...base, blockIds: blockIds as readonly string[] };
  }

  return null;
};

export const readClientMessage = (
  data: string
): MalformedSubmit | SyncClientMessage | null => {
  let message: unknown;

  try {
    message = JSON.parse(data);
  } catch {
    return null;
  }

  if (!isRecord(message)) return null;

  const { type } = message;

  if (type === 'hello') {
    const {
      capabilities,
      digest,
      epoch,
      protocol,
      room,
      schema,
      token,
      version,
    } = message;
    const validToken =
      token === undefined ||
      (typeof token === 'string' &&
        token.length > 0 &&
        token.length <= SYNC_MAX_TOKEN_LENGTH);
    const validDigest =
      digest === undefined ||
      (typeof digest === 'string' &&
        digest.length > 0 &&
        digest.length <= 128 &&
        /^[0-9a-f]+$/i.test(digest));

    if (
      typeof protocol !== 'number' ||
      typeof room !== 'string' ||
      room.includes('\0') ||
      hasLoneSurrogate(room) ||
      (epoch !== null && typeof epoch !== 'string') ||
      typeof schema !== 'string' ||
      !validDigest ||
      !validToken ||
      (version !== null && !isCount(version))
    ) {
      return null;
    }

    let validatedCapabilities: SyncWireContract | undefined;
    let capabilitiesInvalid = false;

    if (capabilities !== undefined) {
      let serialized: string | null = null;

      try {
        serialized = JSON.stringify(capabilities);
      } catch {
        serialized = null;
      }

      if (
        serialized === null ||
        measureMessage(serialized, SYNC_MAX_CAPABILITIES_BYTES) === null
      ) {
        capabilitiesInvalid = true;
      } else {
        const parsed = validateSyncWireContractShape(capabilities);

        if (parsed === null) {
          capabilitiesInvalid = true;
        } else {
          validatedCapabilities = parsed;
        }
      }
    }

    return {
      ...(validatedCapabilities !== undefined
        ? { capabilities: validatedCapabilities }
        : {}),
      ...(capabilitiesInvalid ? { capabilitiesInvalid: true as const } : {}),
      ...(digest === undefined ? {} : { digest }),
      epoch,
      protocol,
      room,
      schema,
      ...(token === undefined ? {} : { token }),
      type,
      version,
    };
  }
  if (type === 'reauth') {
    const { token } = message;

    return typeof token === 'string' &&
      token.length > 0 &&
      token.length <= SYNC_MAX_TOKEN_LENGTH
      ? { token, type }
      : null;
  }
  if (type === 'submit') {
    const {
      actor,
      base,
      change,
      digest,
      exactHead,
      expectedEpoch,
      projectionToken,
      seq,
      splitRightBiasAt,
      txId,
      writer,
    } = message;

    if (typeof writer !== 'string' || !isInteger(seq)) return null;

    const validActor = actor === undefined || isSafeIdentifier(actor);
    const validExactHead = exactHead === undefined || exactHead === true;
    const validExpectedEpoch =
      expectedEpoch === undefined ||
      (exactHead === true &&
        typeof expectedEpoch === 'string' &&
        expectedEpoch.length > 0 &&
        expectedEpoch.length <= MAX_WRITER_LENGTH &&
        !expectedEpoch.includes('\0') &&
        !hasLoneSurrogate(expectedEpoch));
    const validProjectionToken =
      projectionToken === undefined ||
      (typeof projectionToken === 'string' &&
        /^[\u0021-\u007E]{1,128}$/.test(projectionToken));
    const validSplitRightBias = isOptionalSplitRightBias(splitRightBiasAt);
    const validTxId =
      txId === undefined ||
      (typeof txId === 'string' && /^[\u0021-\u007E]{1,128}$/.test(txId));
    const validWriter =
      writer.length <= MAX_WRITER_LENGTH &&
      !writer.includes('\0') &&
      !hasLoneSurrogate(writer);

    return isCount(base) &&
      isVersion4Change(change) &&
      typeof digest === 'string' &&
      isCount(seq) &&
      validWriter &&
      validActor &&
      validExactHead &&
      validExpectedEpoch &&
      validProjectionToken &&
      validSplitRightBias &&
      validTxId
      ? {
          ...(actor === undefined ? {} : { actor }),
          base,
          change,
          digest,
          ...(exactHead === true ? { exactHead: true as const } : {}),
          ...(expectedEpoch === undefined ? {} : { expectedEpoch }),
          ...(projectionToken === undefined ? {} : { projectionToken }),
          seq,
          ...(splitRightBiasAt === undefined ? {} : { splitRightBiasAt }),
          ...(txId === undefined ? {} : { txId }),
          type,
          writer,
        }
      : { seq, type: 'malformed', writer };
  }

  if (type === 'skeleton-request') {
    const { limit, requestId, start } = message;

    if (!isSafeIdentifier(requestId)) return null;
    if (start !== undefined && !isCount(start)) return null;
    if (limit !== undefined && (!isInteger(limit) || limit <= 0)) return null;

    return {
      ...(limit === undefined ? {} : { limit }),
      requestId,
      ...(start === undefined ? {} : { start }),
      type,
    };
  }
  if (type === 'blocks-request') {
    const { query, requestId } = message;

    if (!isSafeIdentifier(requestId)) return null;
    const parsedQuery = readBlockQuery(query);

    if (!parsedQuery) return null;

    return {
      query: parsedQuery,
      requestId,
      type,
    };
  }

  return null;
};
