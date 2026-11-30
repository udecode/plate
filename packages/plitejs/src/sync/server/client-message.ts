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
    const { epoch, protocol, room, schema, token, version } = message;
    const validToken =
      token === undefined ||
      (typeof token === 'string' &&
        token.length > 0 &&
        token.length <= SYNC_MAX_TOKEN_LENGTH);

    return typeof protocol === 'number' &&
      typeof room === 'string' &&
      (epoch === null || typeof epoch === 'string') &&
      typeof schema === 'string' &&
      validToken &&
      (version === null || isCount(version))
      ? {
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
    const { actor, base, change, digest, seq, writer } = message;

    if (typeof writer !== 'string' || !isInteger(seq)) return null;

    const validActor =
      actor === undefined ||
      (typeof actor === 'string' &&
        actor.length > 0 &&
        actor.length <= MAX_WRITER_LENGTH &&
        !actor.includes('\0'));

    return isCount(base) &&
      isVersion4Change(change) &&
      typeof digest === 'string' &&
      isCount(seq) &&
      writer.length <= MAX_WRITER_LENGTH &&
      validActor
      ? {
          ...(actor === undefined ? {} : { actor }),
          base,
          change,
          digest,
          seq,
          type,
          writer,
        }
      : { seq, type: 'malformed', writer };
  }

  return null;
};
