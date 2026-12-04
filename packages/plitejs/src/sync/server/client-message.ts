import type { DocumentChangeJson } from '../../core/change/document-change';
import {
  SYNC_MAX_TOKEN_LENGTH,
  type SyncClientMessage,
} from '../wire/protocol';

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
    const { digest, epoch, protocol, room, schema, token, version } = message;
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

    return typeof protocol === 'number' &&
      typeof room === 'string' &&
      !room.includes('\0') &&
      !hasLoneSurrogate(room) &&
      (epoch === null || typeof epoch === 'string') &&
      typeof schema === 'string' &&
      validDigest &&
      validToken &&
      (version === null || isCount(version))
      ? {
          ...(digest === undefined ? {} : { digest }),
          epoch,
          protocol,
          room,
          schema,
          ...(token === undefined ? {} : { token }),
          type,
          version,
        }
      : null;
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
          ...(txId === undefined ? {} : { txId }),
          type,
          writer,
        }
      : { seq, type: 'malformed', writer };
  }

  return null;
};
