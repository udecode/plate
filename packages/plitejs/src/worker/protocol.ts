import type { DocumentChangeJson } from '../core/change/document-change';
import { isRecord } from '../core/change/json';
import {
  isSelectionBookmark,
  type SelectionBookmark,
} from '../core/selection-bookmark';
import type { EditorDocumentValue } from '../interfaces/editor';
import type { Path } from '../interfaces/path';
import type { Point } from '../interfaces/point';
import type { Range } from '../interfaces/range';
import type { EditorSelection } from '../interfaces/selection';
import type {
  RemoteDecoration,
  RemoteDecorationOwnerState,
  RemoteDecorationPatch,
  RemoteEditorErrorCode,
  RemoteRejectCode,
  RemoteSelectionPayload,
  RemoteSessionRecordOp,
  RemoteSessionRecordSnapshot,
  WorkerClientFrame,
  WorkerHostFrame,
} from './types';

export const WORKER_PROTOCOL_CHANNEL = 'editor-worker-v1' as const;
export const WORKER_PROTOCOL_VERSION = 1 as const;

export const DEFAULT_MAX_MESSAGE_BYTES = 4 * 1024 * 1024;
const DEFAULT_MAX_DEPTH = 64;
const DEFAULT_MAX_NODES = 200_000;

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

const isPositiveInt = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value > 0;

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
  | Readonly<{ ok: false; reason: string }> => {
  let bytes = 0;
  let nodes = 0;
  const seen = new Set<object>();

  const walk = (node: unknown, depth: number): string | null => {
    if (depth > DEFAULT_MAX_DEPTH) {
      return 'Payload exceeds maximum nesting depth.';
    }
    nodes += 1;
    if (nodes > DEFAULT_MAX_NODES) return 'Payload exceeds maximum node count.';

    if (node === null || node === undefined) {
      bytes += 4;

      return bytes > maxBytes ? 'Payload exceeds maxMessageBytes.' : null;
    }

    const kind = typeof node;

    if (kind === 'boolean') {
      bytes += 5;

      return bytes > maxBytes ? 'Payload exceeds maxMessageBytes.' : null;
    }
    if (kind === 'number') {
      if (!Number.isFinite(node)) return 'Non-finite number in payload.';
      bytes += 16;

      return bytes > maxBytes ? 'Payload exceeds maxMessageBytes.' : null;
    }
    if (kind === 'string') {
      bytes += (node as string).length * 2 + 2;

      return bytes > maxBytes ? 'Payload exceeds maxMessageBytes.' : null;
    }
    if (kind !== 'object') {
      return `Unsupported value type "${kind}" in wire payload.`;
    }

    const obj = node;

    if (seen.has(obj)) return 'Cyclic reference in wire payload.';
    seen.add(obj);

    try {
      if (Array.isArray(obj)) {
        bytes += 2;
        if (bytes > maxBytes) return 'Payload exceeds maxMessageBytes.';
        for (const item of obj) {
          const err = walk(item, depth + 1);

          if (err) return err;
        }

        return null;
      }

      if (!isPlainObject(obj)) {
        return 'Non-plain object in wire payload.';
      }

      bytes += 2;
      for (const key of Object.keys(obj)) {
        if (FORBIDDEN_KEYS.has(key)) {
          return `Forbidden key "${key}" in wire payload.`;
        }
        bytes += key.length * 2 + 4;
        if (bytes > maxBytes) return 'Payload exceeds maxMessageBytes.';
        const err = walk(obj[key], depth + 1);

        if (err) return err;
      }

      return null;
    } finally {
      seen.delete(obj);
    }
  };

  const error = walk(value, 0);

  return error ? { ok: false, reason: error } : { bytes, ok: true };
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

const isValidSelectionBookmark = (value: unknown): value is SelectionBookmark =>
  isSelectionBookmark(value);

const isValidSelectionPayload = (
  value: unknown
): value is RemoteSelectionPayload => {
  if (!isPlainObject(value)) return false;

  const selOk =
    value.selection === null || isValidEditorSelection(value.selection);
  const bmOk =
    value.bookmark === null || isValidSelectionBookmark(value.bookmark);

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
      if (entry !== undefined && !isPlainObject(entry)) return false;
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

/** @internal */
export const parseClientFrame = (
  data: unknown,
  maxBytes: number = DEFAULT_MAX_MESSAGE_BYTES
):
  | Readonly<{ frame: WorkerClientFrame; ok: true }>
  | Readonly<{ ok: false; reason: string }> => {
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

  switch (data.type) {
    case 'hello': {
      if (!isSafeString(data.clientId, 256) || data.clientId.length === 0) {
        return { ok: false, reason: 'Invalid hello.clientId.' };
      }
      if (
        data.schemaFingerprint !== undefined &&
        !isSafeString(data.schemaFingerprint, 256)
      ) {
        return { ok: false, reason: 'Invalid hello.schemaFingerprint.' };
      }
      if (
        data.initialDigest !== undefined &&
        !isSafeString(data.initialDigest, 256)
      ) {
        return { ok: false, reason: 'Invalid hello.initialDigest.' };
      }

      return { frame: data as WorkerClientFrame, ok: true };
    }
    case 'submit': {
      if (
        !isPositiveInt(data.txSeq) ||
        !isNonNegativeInt(data.baseRevision) ||
        !isValidDocumentChangeJsonShape(data.change)
      ) {
        return { ok: false, reason: 'Invalid submit frame.' };
      }
      if (data.author !== undefined && !isSafeString(data.author, 256)) {
        return { ok: false, reason: 'Invalid submit.author.' };
      }
      if (data.origin !== undefined && !isSafeString(data.origin, 256)) {
        return { ok: false, reason: 'Invalid submit.origin.' };
      }
      if (
        data.selectionAfter !== undefined &&
        data.selectionAfter !== null &&
        !isValidSelectionPayload(data.selectionAfter)
      ) {
        return { ok: false, reason: 'Invalid submit.selectionAfter.' };
      }

      return { frame: data as WorkerClientFrame, ok: true };
    }
    case 'selection': {
      if (
        !isNonNegativeInt(data.revision) ||
        !isValidSelectionPayload({
          bookmark: data.bookmark,
          selection: data.selection,
        })
      ) {
        return { ok: false, reason: 'Invalid selection frame.' };
      }

      return { frame: data as WorkerClientFrame, ok: true };
    }
    case 'dec-ack': {
      if (!isPositiveInt(data.seq)) {
        return { ok: false, reason: 'Invalid dec-ack.seq.' };
      }

      return { frame: data as WorkerClientFrame, ok: true };
    }
    case 'rpc-request': {
      if (
        !isSafeString(data.id, 256) ||
        data.id.length === 0 ||
        !isSafeString(data.method, 256) ||
        data.method.length === 0
      ) {
        return { ok: false, reason: 'Invalid rpc-request frame.' };
      }

      return { frame: data as WorkerClientFrame, ok: true };
    }
    case 'resync': {
      if (data.reason !== undefined && !isSafeString(data.reason, 256)) {
        return { ok: false, reason: 'Invalid resync.reason.' };
      }
      if (data.resyncId !== undefined && !isPositiveInt(data.resyncId)) {
        return { ok: false, reason: 'Invalid resync.resyncId.' };
      }

      return { frame: data as WorkerClientFrame, ok: true };
    }
    case 'bye': {
      return { frame: data as WorkerClientFrame, ok: true };
    }
    default: {
      return { ok: false, reason: `Unknown client frame type "${data.type}".` };
    }
  }
};

/** @internal */
export const parseHostFrame = (
  data: unknown,
  maxBytes: number = DEFAULT_MAX_MESSAGE_BYTES,
  maxDecorationsPerOwner = 10_000
):
  | Readonly<{ bytes: number; frame: WorkerHostFrame; ok: true }>
  | Readonly<{ ok: false; reason: string }> => {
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

  switch (data.type) {
    case 'host-ready': {
      if (
        !isSafeString(data.hostId, 256) ||
        !isPositiveInt(data.connectionGen)
      ) {
        return { ok: false, reason: 'Invalid host-ready frame.' };
      }

      return { bytes: checked.bytes, frame: data as WorkerHostFrame, ok: true };
    }
    case 'welcome': {
      if (
        !isSafeString(data.hostId, 256) ||
        !isSafeString(data.clientId, 256) ||
        !isPositiveInt(data.connectionGen) ||
        !isNonNegativeInt(data.revision) ||
        !isSafeString(data.digest, 256) ||
        !isNonNegativeInt(data.lastSettledTxSeq) ||
        !isSafeString(data.schemaFingerprint, 256)
      ) {
        return { ok: false, reason: 'Invalid welcome header fields.' };
      }
      if (data.document !== undefined && !isValidDocumentShape(data.document)) {
        return { ok: false, reason: 'Invalid welcome.document.' };
      }
      if (
        data.sessionRecords !== undefined &&
        !isValidSessionRecordSnapshot(data.sessionRecords)
      ) {
        return { ok: false, reason: 'Invalid welcome.sessionRecords.' };
      }
      if (
        data.decorations !== undefined &&
        !isValidDecorationOwnerStateList(
          data.decorations,
          maxDecorationsPerOwner
        )
      ) {
        return { ok: false, reason: 'Invalid welcome.decorations.' };
      }
      if (
        data.selection !== undefined &&
        data.selection !== null &&
        !isValidSelectionPayload(data.selection)
      ) {
        return { ok: false, reason: 'Invalid welcome.selection.' };
      }

      return { bytes: checked.bytes, frame: data as WorkerHostFrame, ok: true };
    }
    case 'ack': {
      if (
        !isPositiveInt(data.txSeq) ||
        !isNonNegativeInt(data.revision) ||
        typeof data.rewritten !== 'boolean' ||
        (data.noop !== undefined && typeof data.noop !== 'boolean') ||
        (data.digest !== undefined && !isSafeString(data.digest, 256))
      ) {
        return { ok: false, reason: 'Invalid ack frame.' };
      }
      if (
        data.appliedChange !== undefined &&
        !isValidDocumentChangeJsonShape(data.appliedChange)
      ) {
        return { ok: false, reason: 'Invalid ack.appliedChange.' };
      }
      if (
        data.sessionRecords !== undefined &&
        (!Array.isArray(data.sessionRecords) ||
          !data.sessionRecords.every((op) => isValidSessionRecordOp(op)))
      ) {
        return { ok: false, reason: 'Invalid ack.sessionRecords.' };
      }

      return { bytes: checked.bytes, frame: data as WorkerHostFrame, ok: true };
    }
    case 'reject': {
      if (
        !isPositiveInt(data.txSeq) ||
        !isNonNegativeInt(data.revision) ||
        !VALID_REJECT_CODES.has(data.code as RemoteRejectCode) ||
        !isSafeString(data.message, 4096)
      ) {
        return { ok: false, reason: 'Invalid reject frame.' };
      }

      return { bytes: checked.bytes, frame: data as WorkerHostFrame, ok: true };
    }
    case 'delta': {
      if (!isNonNegativeInt(data.revision)) {
        return { ok: false, reason: 'Invalid delta.revision.' };
      }
      if (
        data.change !== undefined &&
        !isValidDocumentChangeJsonShape(data.change)
      ) {
        return { ok: false, reason: 'Invalid delta.change.' };
      }
      if (
        data.sessionRecords !== undefined &&
        (!Array.isArray(data.sessionRecords) ||
          !data.sessionRecords.every((op) => isValidSessionRecordOp(op)))
      ) {
        return { ok: false, reason: 'Invalid delta.sessionRecords.' };
      }

      return { bytes: checked.bytes, frame: data as WorkerHostFrame, ok: true };
    }
    case 'snapshot': {
      if (
        !isPositiveInt(data.connectionGen) ||
        !isNonNegativeInt(data.revision) ||
        !isSafeString(data.digest, 256) ||
        !isNonNegativeInt(data.lastSettledTxSeq) ||
        !isValidDocumentShape(data.document)
      ) {
        return { ok: false, reason: 'Invalid snapshot frame.' };
      }
      if (data.resyncId !== undefined && !isPositiveInt(data.resyncId)) {
        return { ok: false, reason: 'Invalid snapshot.resyncId.' };
      }
      if (
        data.sessionRecords !== undefined &&
        !isValidSessionRecordSnapshot(data.sessionRecords)
      ) {
        return { ok: false, reason: 'Invalid snapshot.sessionRecords.' };
      }
      if (
        data.decorations !== undefined &&
        !isValidDecorationOwnerStateList(
          data.decorations,
          maxDecorationsPerOwner
        )
      ) {
        return { ok: false, reason: 'Invalid snapshot.decorations.' };
      }

      return { bytes: checked.bytes, frame: data as WorkerHostFrame, ok: true };
    }
    case 'decorations': {
      if (
        !isPositiveInt(data.seq) ||
        !isNonNegativeInt(data.revision) ||
        !Array.isArray(data.patches) ||
        !data.patches.every((patch) =>
          isValidDecorationPatch(patch, maxDecorationsPerOwner)
        )
      ) {
        return { ok: false, reason: 'Invalid decorations frame.' };
      }

      return { bytes: checked.bytes, frame: data as WorkerHostFrame, ok: true };
    }
    case 'selection': {
      if (
        !isNonNegativeInt(data.revision) ||
        !isValidSelectionPayload({
          bookmark: data.bookmark,
          selection: data.selection,
        })
      ) {
        return { ok: false, reason: 'Invalid selection frame.' };
      }

      return { bytes: checked.bytes, frame: data as WorkerHostFrame, ok: true };
    }
    case 'rpc-response': {
      if (
        !isSafeString(data.id, 256) ||
        !isNonNegativeInt(data.revision) ||
        typeof data.ok !== 'boolean'
      ) {
        return { ok: false, reason: 'Invalid rpc-response frame.' };
      }
      if (
        !data.ok &&
        (!VALID_ERROR_CODES.has(data.errorCode as RemoteEditorErrorCode) ||
          !isSafeString(data.errorMessage, 4096))
      ) {
        return { ok: false, reason: 'Invalid rpc-response error fields.' };
      }

      return { bytes: checked.bytes, frame: data as WorkerHostFrame, ok: true };
    }
    case 'error': {
      if (
        !VALID_ERROR_CODES.has(data.code as RemoteEditorErrorCode) ||
        !isSafeString(data.message, 4096) ||
        (data.fatal !== undefined && typeof data.fatal !== 'boolean')
      ) {
        return { ok: false, reason: 'Invalid error frame.' };
      }

      return { bytes: checked.bytes, frame: data as WorkerHostFrame, ok: true };
    }
    default: {
      return { ok: false, reason: `Unknown host frame type "${data.type}".` };
    }
  }
};
