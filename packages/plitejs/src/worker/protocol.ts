import type { DocumentChangeJson } from '../core/change/document-change';
import { isRecord } from '../core/change/json';
import { isSelectionBookmark } from '../core/selection-bookmark';
import type { EditorDocumentValue } from '../interfaces/editor';
import type { Path } from '../interfaces/path';
import type { Point } from '../interfaces/point';
import type { Range } from '../interfaces/range';
import type { EditorSelection } from '../interfaces/selection';
import {
  type RemoteDecoration,
  type RemoteDecorationOwnerState,
  type RemoteDecorationPatch,
  RemoteEditorError,
  type RemoteEditorErrorCode,
  type RemoteRejectCode,
  type RemoteSelectionPayload,
  type RemoteSessionRecordOp,
  type RemoteSessionRecordSnapshot,
  type WorkerClientFrame,
  type WorkerHostFrame,
} from './types';

export const WORKER_PROTOCOL_CHANNEL = 'editor-worker-v1' as const;
export const WORKER_PROTOCOL_VERSION = 1 as const;

export const DEFAULT_MAX_DECORATIONS_PER_OWNER = 10_000;
export const DEFAULT_MAX_MESSAGE_BYTES = 4 * 1024 * 1024;
const DEFAULT_MAX_DEPTH = 64;
const DEFAULT_MAX_NODES = 200_000;
const BYTES_PER_NODE_BUDGET = 20;

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const VALID_BLOCK_TAGS = new Set(['div', 'li', 'span', 'tr']);
const VALID_REJECT_CODES = new Set<RemoteRejectCode>([
  'conflict',
  'limit-exceeded',
  'read-only',
  'refused',
  'stale-base',
]);
const VALID_ERROR_CODES = new Set<RemoteEditorErrorCode>([
  'aborted',
  'closed',
  'conflict',
  'handler-error',
  'invalid-argument',
  'limit-exceeded',
  'method-not-found',
  'port-error',
  'protocol-error',
  'read-only',
  'refused',
  'schema-mismatch',
  'stale-base',
  'timeout',
]);

const isNonNegativeInt = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0;

export const isPositiveInt = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value > 0;

/** @internal */
export const resolveLimitInt = (
  value: number | undefined,
  fallback: number,
  name: string,
  min: 0 | 1 = 1
): number => {
  if (value === undefined) return fallback;
  if (
    typeof value !== 'number' ||
    !Number.isFinite(value) ||
    !Number.isInteger(value) ||
    value < min
  ) {
    throw new RemoteEditorError(
      'invalid-argument',
      `Worker limit "${name}" must be an integer >= ${min}.`
    );
  }

  return value;
};

const isSafeString = (value: unknown, maxLen = 1_048_576): value is string =>
  typeof value === 'string' && value.length <= maxLen;

const isPlainObject = (value: unknown): value is Record<string, unknown> => {
  if (!isRecord(value)) return false;
  const proto = Object.getPrototypeOf(value);

  return proto === Object.prototype || proto === null;
};

/**
 * Single-pass untrusted structured-clone payload inspection enforcing depth,
 * node/key count, prototype-pollution rejection, and bounded byte estimate
 * before any decoding or `JSON.stringify`.
 *
 * @internal
 */
export const inspectUntrustedPayload = (
  value: unknown,
  maxBytes: number = DEFAULT_MAX_MESSAGE_BYTES
):
  | Readonly<{ bytes: number; ok: true }>
  | Readonly<{
      limitExceeded?: boolean;
      ok: false;
      reason: string;
    }> => {
  const maxNodes = Math.max(
    DEFAULT_MAX_NODES,
    Math.ceil(maxBytes / BYTES_PER_NODE_BUDGET)
  );
  let bytes = 0;
  let nodes = 0;
  const seen = new Set<object>();

  const walk = (
    node: unknown,
    depth: number
  ): Readonly<{ limitExceeded?: boolean; reason: string }> | null => {
    if (depth > DEFAULT_MAX_DEPTH) {
      return { reason: 'Payload exceeds maximum nesting depth.' };
    }
    nodes += 1;
    if (nodes > maxNodes) {
      return {
        limitExceeded: true,
        reason: 'Payload exceeds maximum node count.',
      };
    }

    if (node === null || node === undefined) {
      bytes += 4;

      return bytes > maxBytes
        ? { limitExceeded: true, reason: 'Payload exceeds maxMessageBytes.' }
        : null;
    }

    const kind = typeof node;

    if (kind === 'boolean') {
      bytes += 5;

      return bytes > maxBytes
        ? { limitExceeded: true, reason: 'Payload exceeds maxMessageBytes.' }
        : null;
    }
    if (kind === 'number') {
      if (!Number.isFinite(node)) {
        return { reason: 'Non-finite number in payload.' };
      }
      bytes += 16;

      return bytes > maxBytes
        ? { limitExceeded: true, reason: 'Payload exceeds maxMessageBytes.' }
        : null;
    }
    if (kind === 'string') {
      bytes += (node as string).length * 2 + 2;

      return bytes > maxBytes
        ? { limitExceeded: true, reason: 'Payload exceeds maxMessageBytes.' }
        : null;
    }
    if (kind !== 'object') {
      return { reason: `Unsupported value type "${kind}" in wire payload.` };
    }

    const obj = node;

    if (seen.has(obj)) return { reason: 'Cyclic reference in wire payload.' };
    seen.add(obj);

    try {
      if (Array.isArray(obj)) {
        bytes += 2;
        if (bytes > maxBytes) {
          return {
            limitExceeded: true,
            reason: 'Payload exceeds maxMessageBytes.',
          };
        }
        for (const item of obj) {
          const err = walk(item, depth + 1);

          if (err) return err;
        }

        return null;
      }

      if (!isPlainObject(obj)) {
        return { reason: 'Non-plain object in wire payload.' };
      }

      bytes += 2;
      for (const key of Object.keys(obj)) {
        if (FORBIDDEN_KEYS.has(key)) {
          return { reason: `Forbidden key "${key}" in wire payload.` };
        }
        bytes += key.length * 2 + 4;
        if (bytes > maxBytes) {
          return {
            limitExceeded: true,
            reason: 'Payload exceeds maxMessageBytes.',
          };
        }
        const err = walk(obj[key], depth + 1);

        if (err) return err;
      }

      return null;
    } finally {
      seen.delete(obj);
    }
  };

  const error = walk(value, 0);

  return error
    ? {
        ...(error.limitExceeded ? { limitExceeded: true } : {}),
        ok: false,
        reason: error.reason,
      }
    : { bytes, ok: true };
};

const isValidPath = (value: unknown): value is Path =>
  Array.isArray(value) &&
  value.length <= 64 &&
  value.every((segment) => isNonNegativeInt(segment));

const isValidPoint = (value: unknown): value is Point => {
  if (!isPlainObject(value)) return false;
  if (!isValidPath(value.path) || !isNonNegativeInt(value.offset)) return false;
  if (value.root !== undefined && !isSafeString(value.root, 256)) return false;

  return true;
};

const isValidRange = (value: unknown): value is Range =>
  isPlainObject(value) &&
  isValidPoint(value.anchor) &&
  isValidPoint(value.focus);

const isValidEditorSelection = (value: unknown): value is EditorSelection => {
  if (!isPlainObject(value) || typeof value.kind !== 'string') return false;

  switch (value.kind) {
    case 'text': {
      return isValidPoint(value.anchor) && isValidPoint(value.focus);
    }
    case 'node': {
      return (
        isValidPath(value.anchorPath) &&
        isValidPath(value.focusPath) &&
        (value.mode === 'block' || value.mode === 'object') &&
        Array.isArray(value.paths) &&
        value.paths.length > 0 &&
        value.paths.every((path) => isValidPath(path)) &&
        (value.root === undefined || isSafeString(value.root, 256))
      );
    }
    case 'multi-range': {
      return (
        isNonNegativeInt(value.primaryIndex) &&
        Array.isArray(value.ranges) &&
        value.ranges.length >= 2 &&
        value.primaryIndex < value.ranges.length &&
        value.ranges.every((range) => isValidRange(range))
      );
    }
    case 'grid': {
      return (
        isValidPath(value.anchorCellPath) &&
        isValidPath(value.focusCellPath) &&
        (value.root === undefined || isSafeString(value.root, 256))
      );
    }
    default: {
      return false;
    }
  }
};

const isValidSelectionPayload = (
  value: unknown
): value is RemoteSelectionPayload => {
  if (!isPlainObject(value)) return false;

  const selOk =
    value.selection === null || isValidEditorSelection(value.selection);
  const bmOk = value.bookmark === null || isSelectionBookmark(value.bookmark);

  return selOk && bmOk;
};

const isValidDecorationAttributes = (value: unknown): boolean => {
  if (!isPlainObject(value)) return false;

  for (const [key, entry] of Object.entries(value)) {
    if (key === 'className') {
      if (entry !== undefined && typeof entry !== 'string') return false;
      continue;
    }
    if (key === 'style') {
      if (entry !== undefined) {
        if (!isPlainObject(entry)) return false;
        for (const styleVal of Object.values(entry)) {
          if (
            styleVal !== undefined &&
            typeof styleVal !== 'string' &&
            typeof styleVal !== 'number'
          ) {
            return false;
          }
        }
      }
      continue;
    }
    if (key.startsWith('aria-') || key.startsWith('data-')) {
      if (
        entry !== undefined &&
        typeof entry !== 'string' &&
        typeof entry !== 'number' &&
        typeof entry !== 'boolean'
      ) {
        return false;
      }
      continue;
    }

    return false;
  }

  return true;
};

const isValidRemoteDecoration = (value: unknown): value is RemoteDecoration => {
  if (!isPlainObject(value)) return false;
  if (!isSafeString(value.key, 512) || value.key.length === 0) return false;

  const kind = value.kind ?? 'mark';

  switch (kind) {
    case 'mark': {
      return (
        isValidRange(value.range) &&
        isValidDecorationAttributes(value.attributes)
      );
    }
    case 'atomic': {
      return isValidRange(value.range);
    }
    case 'node': {
      return (
        isValidPath(value.at) &&
        isValidDecorationAttributes(value.attributes) &&
        (value.root === undefined || isSafeString(value.root, 256))
      );
    }
    case 'widget': {
      if (
        !isSafeString(value.widgetType, 256) ||
        value.widgetType.length === 0
      ) {
        return false;
      }
      if (
        value.attributes !== undefined &&
        !isValidDecorationAttributes(value.attributes)
      ) {
        return false;
      }
      if (
        value.side !== undefined &&
        (typeof value.side !== 'number' || !Number.isFinite(value.side))
      ) {
        return false;
      }
      if (value.block !== undefined && typeof value.block !== 'boolean') {
        return false;
      }
      if (value.block === true) {
        return (
          isValidPath(value.at) &&
          (value.root === undefined || isSafeString(value.root, 256)) &&
          (value.as === undefined ||
            (typeof value.as === 'string' && VALID_BLOCK_TAGS.has(value.as)))
        );
      }

      return isValidPoint(value.at);
    }
    case 'replace': {
      if (
        value.widgetType !== undefined &&
        (!isSafeString(value.widgetType, 256) || value.widgetType.length === 0)
      ) {
        return false;
      }
      if (
        value.attributes !== undefined &&
        !isValidDecorationAttributes(value.attributes)
      ) {
        return false;
      }
      if (value.block !== undefined && typeof value.block !== 'boolean') {
        return false;
      }
      if (value.block === true) {
        return (
          isValidPath(value.from) &&
          (value.to === undefined || isValidPath(value.to)) &&
          (value.root === undefined || isSafeString(value.root, 256)) &&
          (value.as === undefined ||
            (typeof value.as === 'string' && VALID_BLOCK_TAGS.has(value.as)))
        );
      }

      return isValidRange(value.range);
    }
    default: {
      return false;
    }
  }
};

const isValidDecorationPatch = (
  value: unknown,
  maxDecorationsPerOwner: number
): value is RemoteDecorationPatch => {
  if (!isPlainObject(value)) return false;
  if (!isSafeString(value.owner, 256) || value.owner.length === 0) return false;
  if (value.revision !== undefined && !isNonNegativeInt(value.revision)) {
    return false;
  }

  if (value.mode === 'replace') {
    return (
      Array.isArray(value.decorations) &&
      value.decorations.length <= maxDecorationsPerOwner &&
      value.decorations.every((item) => isValidRemoteDecoration(item))
    );
  }
  if (value.mode === 'patch') {
    return (
      Array.isArray(value.upsert) &&
      Array.isArray(value.removeKeys) &&
      value.upsert.length <= maxDecorationsPerOwner &&
      value.removeKeys.length <= maxDecorationsPerOwner &&
      value.upsert.every((item) => isValidRemoteDecoration(item)) &&
      value.removeKeys.every((key) => isSafeString(key, 512))
    );
  }

  return false;
};

const isValidDecorationOwnerStateList = (
  value: unknown,
  maxDecorationsPerOwner: number
): value is readonly RemoteDecorationOwnerState[] =>
  Array.isArray(value) &&
  value.every(
    (entry) =>
      isPlainObject(entry) &&
      isSafeString(entry.owner, 256) &&
      entry.owner.length > 0 &&
      (entry.revision === undefined || isNonNegativeInt(entry.revision)) &&
      Array.isArray(entry.decorations) &&
      entry.decorations.length <= maxDecorationsPerOwner &&
      entry.decorations.every((item) => isValidRemoteDecoration(item))
  );

const isValidSessionRecordOp = (
  value: unknown
): value is RemoteSessionRecordOp => {
  if (!isPlainObject(value)) return false;
  if (
    !isSafeString(value.recordSet, 256) ||
    value.recordSet.length === 0 ||
    !isSafeString(value.id, 512) ||
    value.id.length === 0
  ) {
    return false;
  }
  if (value.action === 'drop') return true;
  if (value.action === 'put') return isPlainObject(value.value);

  return false;
};

const isValidSessionRecordSnapshot = (
  value: unknown
): value is RemoteSessionRecordSnapshot => {
  if (!isPlainObject(value)) return false;
  for (const entries of Object.values(value)) {
    if (!isPlainObject(entries)) return false;
    for (const record of Object.values(entries)) {
      if (!isPlainObject(record)) return false;
    }
  }

  return true;
};

const isValidDocumentChangeJsonShape = (
  value: unknown
): value is DocumentChangeJson =>
  isPlainObject(value) &&
  value.version === 4 &&
  (value.steps === undefined || Array.isArray(value.steps)) &&
  (value.records === undefined || isPlainObject(value.records));

const isValidDocumentShape = (value: unknown): value is EditorDocumentValue =>
  isPlainObject(value) && Array.isArray(value.children);

/** @internal */
export const isWorkerChannelMessage = (data: unknown): boolean =>
  isPlainObject(data) && data.channel === WORKER_PROTOCOL_CHANNEL;

const validateEnvelope = (
  data: unknown,
  maxBytes: number
):
  | Readonly<{
      bytes: number;
      frame: Record<string, unknown> & { type: string };
      ok: true;
    }>
  | Readonly<{ limitExceeded?: boolean; ok: false; reason: string }> => {
  const checked = inspectUntrustedPayload(data, maxBytes);

  if (!checked.ok) return checked;
  if (!isPlainObject(data)) {
    return { ok: false, reason: 'Frame must be an object.' };
  }
  if (
    data.channel !== WORKER_PROTOCOL_CHANNEL ||
    data.version !== WORKER_PROTOCOL_VERSION ||
    typeof data.type !== 'string'
  ) {
    return { ok: false, reason: 'Invalid worker protocol envelope.' };
  }

  return {
    bytes: checked.bytes,
    frame: data as Record<string, unknown> & { type: string },
    ok: true,
  };
};

/** @internal */
export const parseClientFrame = (
  data: unknown,
  maxBytes: number = DEFAULT_MAX_MESSAGE_BYTES
):
  | Readonly<{ frame: WorkerClientFrame; ok: true }>
  | Readonly<{ limitExceeded?: boolean; ok: false; reason: string }> => {
  const env = validateEnvelope(data, maxBytes);

  if (!env.ok) return env;
  const { frame } = env;

  switch (frame.type) {
    case 'hello': {
      if (!isSafeString(frame.clientId, 256) || frame.clientId.length === 0) {
        return { ok: false, reason: 'Invalid hello.clientId.' };
      }
      if (
        frame.schemaFingerprint !== undefined &&
        !isSafeString(frame.schemaFingerprint, 256)
      ) {
        return { ok: false, reason: 'Invalid hello.schemaFingerprint.' };
      }
      if (
        frame.initialDigest !== undefined &&
        !isSafeString(frame.initialDigest, 256)
      ) {
        return { ok: false, reason: 'Invalid hello.initialDigest.' };
      }

      break;
    }
    case 'submit': {
      if (
        !isPositiveInt(frame.txSeq) ||
        !isNonNegativeInt(frame.baseRevision) ||
        !isValidDocumentChangeJsonShape(frame.change)
      ) {
        return { ok: false, reason: 'Invalid submit frame.' };
      }
      if (frame.author !== undefined && !isSafeString(frame.author, 256)) {
        return { ok: false, reason: 'Invalid submit.author.' };
      }
      if (frame.origin !== undefined && !isSafeString(frame.origin, 256)) {
        return { ok: false, reason: 'Invalid submit.origin.' };
      }
      if (
        frame.selectionAfter !== undefined &&
        frame.selectionAfter !== null &&
        !isValidSelectionPayload(frame.selectionAfter)
      ) {
        return { ok: false, reason: 'Invalid submit.selectionAfter.' };
      }

      break;
    }
    case 'selection': {
      if (
        !isNonNegativeInt(frame.revision) ||
        !isValidSelectionPayload({
          bookmark: frame.bookmark,
          selection: frame.selection,
        })
      ) {
        return { ok: false, reason: 'Invalid selection frame.' };
      }

      break;
    }
    case 'dec-ack': {
      if (!isPositiveInt(frame.seq)) {
        return { ok: false, reason: 'Invalid dec-ack.seq.' };
      }

      break;
    }
    case 'rpc-request': {
      if (
        !isSafeString(frame.id, 256) ||
        frame.id.length === 0 ||
        !isSafeString(frame.method, 256) ||
        frame.method.length === 0
      ) {
        return { ok: false, reason: 'Invalid rpc-request frame.' };
      }

      break;
    }
    case 'resync': {
      if (frame.reason !== undefined && !isSafeString(frame.reason, 256)) {
        return { ok: false, reason: 'Invalid resync.reason.' };
      }
      if (frame.resyncId !== undefined && !isPositiveInt(frame.resyncId)) {
        return { ok: false, reason: 'Invalid resync.resyncId.' };
      }

      break;
    }
    case 'bye': {
      break;
    }
    default: {
      return {
        ok: false,
        reason: `Unknown client frame type "${frame.type}".`,
      };
    }
  }

  return { frame: frame as WorkerClientFrame, ok: true };
};

/** @internal */
export const parseHostFrame = (
  data: unknown,
  maxBytes: number = DEFAULT_MAX_MESSAGE_BYTES,
  maxDecorationsPerOwner: number = DEFAULT_MAX_DECORATIONS_PER_OWNER
):
  | Readonly<{ bytes: number; frame: WorkerHostFrame; ok: true }>
  | Readonly<{ limitExceeded?: boolean; ok: false; reason: string }> => {
  const env = validateEnvelope(data, maxBytes);

  if (!env.ok) return env;
  const { bytes, frame } = env;

  switch (frame.type) {
    case 'host-ready': {
      if (
        !isSafeString(frame.hostId, 256) ||
        !isPositiveInt(frame.connectionGen) ||
        (frame.hostInstanceId !== undefined &&
          !isSafeString(frame.hostInstanceId, 256))
      ) {
        return { ok: false, reason: 'Invalid host-ready frame.' };
      }

      break;
    }
    case 'welcome': {
      if (
        !isSafeString(frame.hostId, 256) ||
        (frame.hostInstanceId !== undefined &&
          !isSafeString(frame.hostInstanceId, 256)) ||
        !isSafeString(frame.clientId, 256) ||
        !isPositiveInt(frame.connectionGen) ||
        !isNonNegativeInt(frame.revision) ||
        !isSafeString(frame.digest, 256) ||
        !isNonNegativeInt(frame.lastSettledTxSeq) ||
        !isSafeString(frame.schemaFingerprint, 256)
      ) {
        return { ok: false, reason: 'Invalid welcome header fields.' };
      }
      if (
        frame.document !== undefined &&
        !isValidDocumentShape(frame.document)
      ) {
        return { ok: false, reason: 'Invalid welcome.document.' };
      }
      if (
        frame.sessionRecords !== undefined &&
        !isValidSessionRecordSnapshot(frame.sessionRecords)
      ) {
        return { ok: false, reason: 'Invalid welcome.sessionRecords.' };
      }
      if (
        frame.decorations !== undefined &&
        !isValidDecorationOwnerStateList(
          frame.decorations,
          maxDecorationsPerOwner
        )
      ) {
        return { ok: false, reason: 'Invalid welcome.decorations.' };
      }
      if (
        frame.selection !== undefined &&
        frame.selection !== null &&
        !isValidSelectionPayload(frame.selection)
      ) {
        return { ok: false, reason: 'Invalid welcome.selection.' };
      }

      break;
    }
    case 'ack': {
      if (
        !isPositiveInt(frame.txSeq) ||
        !isNonNegativeInt(frame.revision) ||
        typeof frame.rewritten !== 'boolean' ||
        (frame.noop !== undefined && typeof frame.noop !== 'boolean') ||
        (frame.digest !== undefined && !isSafeString(frame.digest, 256))
      ) {
        return { ok: false, reason: 'Invalid ack frame.' };
      }
      if (
        frame.appliedChange !== undefined &&
        !isValidDocumentChangeJsonShape(frame.appliedChange)
      ) {
        return { ok: false, reason: 'Invalid ack.appliedChange.' };
      }
      if (
        frame.sessionRecords !== undefined &&
        (!Array.isArray(frame.sessionRecords) ||
          !frame.sessionRecords.every((op) => isValidSessionRecordOp(op)))
      ) {
        return { ok: false, reason: 'Invalid ack.sessionRecords.' };
      }

      break;
    }
    case 'reject': {
      if (
        !isPositiveInt(frame.txSeq) ||
        !isNonNegativeInt(frame.revision) ||
        !VALID_REJECT_CODES.has(frame.code as RemoteRejectCode) ||
        !isSafeString(frame.message, 4096)
      ) {
        return { ok: false, reason: 'Invalid reject frame.' };
      }

      break;
    }
    case 'delta': {
      if (!isNonNegativeInt(frame.revision)) {
        return { ok: false, reason: 'Invalid delta.revision.' };
      }
      if (
        frame.change !== undefined &&
        !isValidDocumentChangeJsonShape(frame.change)
      ) {
        return { ok: false, reason: 'Invalid delta.change.' };
      }
      if (
        frame.sessionRecords !== undefined &&
        (!Array.isArray(frame.sessionRecords) ||
          !frame.sessionRecords.every((op) => isValidSessionRecordOp(op)))
      ) {
        return { ok: false, reason: 'Invalid delta.sessionRecords.' };
      }

      break;
    }
    case 'snapshot': {
      if (
        !isPositiveInt(frame.connectionGen) ||
        !isNonNegativeInt(frame.revision) ||
        !isSafeString(frame.digest, 256) ||
        !isNonNegativeInt(frame.lastSettledTxSeq) ||
        !isValidDocumentShape(frame.document)
      ) {
        return { ok: false, reason: 'Invalid snapshot frame.' };
      }
      if (frame.resyncId !== undefined && !isPositiveInt(frame.resyncId)) {
        return { ok: false, reason: 'Invalid snapshot.resyncId.' };
      }
      if (
        frame.sessionRecords !== undefined &&
        !isValidSessionRecordSnapshot(frame.sessionRecords)
      ) {
        return { ok: false, reason: 'Invalid snapshot.sessionRecords.' };
      }
      if (
        frame.decorations !== undefined &&
        !isValidDecorationOwnerStateList(
          frame.decorations,
          maxDecorationsPerOwner
        )
      ) {
        return { ok: false, reason: 'Invalid snapshot.decorations.' };
      }

      break;
    }
    case 'decorations': {
      if (
        !isPositiveInt(frame.seq) ||
        !isNonNegativeInt(frame.revision) ||
        !Array.isArray(frame.patches) ||
        !frame.patches.every((patch) =>
          isValidDecorationPatch(patch, maxDecorationsPerOwner)
        )
      ) {
        return { ok: false, reason: 'Invalid decorations frame.' };
      }

      break;
    }
    case 'selection': {
      if (
        !isNonNegativeInt(frame.revision) ||
        !isValidSelectionPayload({
          bookmark: frame.bookmark,
          selection: frame.selection,
        })
      ) {
        return { ok: false, reason: 'Invalid selection frame.' };
      }

      break;
    }
    case 'rpc-response': {
      if (
        !isSafeString(frame.id, 256) ||
        !isNonNegativeInt(frame.revision) ||
        typeof frame.ok !== 'boolean'
      ) {
        return { ok: false, reason: 'Invalid rpc-response frame.' };
      }
      if (
        !frame.ok &&
        (!VALID_ERROR_CODES.has(frame.errorCode as RemoteEditorErrorCode) ||
          !isSafeString(frame.errorMessage, 4096))
      ) {
        return { ok: false, reason: 'Invalid rpc-response error fields.' };
      }

      break;
    }
    case 'error': {
      if (
        !VALID_ERROR_CODES.has(frame.code as RemoteEditorErrorCode) ||
        !isSafeString(frame.message, 4096) ||
        (frame.fatal !== undefined && typeof frame.fatal !== 'boolean')
      ) {
        return { ok: false, reason: 'Invalid error frame.' };
      }

      break;
    }
    default: {
      return { ok: false, reason: `Unknown host frame type "${frame.type}".` };
    }
  }

  return { bytes, frame: frame as WorkerHostFrame, ok: true };
};
