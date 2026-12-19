import {
  getRecordSetVersion,
  NodeApi,
  type NodeKey,
  readRecord,
  readShownRecords,
  type RuntimeAnyEditor,
} from '../headlessCompat.internal';
import type {
  InkPlaybackStroke,
  InkStrokePlaybackPayload,
  InkStrokeTextBinding,
  InkStrokeTextBindingInput,
  InkStrokeTextMode,
} from '../types';
import { isValidInkBrush } from './inkCodec.internal';

export const INK_STROKE_TEXT_RECORD_SET = 'ink-stroke-text' as const;

export type {
  InkPlaybackStroke,
  InkStrokePlaybackPayload,
  InkStrokeTextBinding,
  InkStrokeTextBindingInput,
  InkStrokeTextMode,
};

const BLOB_URI_RE = /^blob:(?:sha256:)?[0-9a-f]{64}$/;
const UTF8_ENCODER = new TextEncoder();
const UTF8_DECODER = new TextDecoder('utf-8', { fatal: true });
const EMPTY_BINDINGS: readonly InkStrokeTextBinding[] = Object.freeze([]);

export const isInkStrokeBlobUri = (value: string): boolean =>
  BLOB_URI_RE.test(value);

export const sameStrokeTextBinding = (
  previous: InkStrokeTextBinding | null,
  next: InkStrokeTextBinding | null
): boolean => {
  if (previous === next) return true;
  if (!previous || !next) return false;

  return (
    previous.blockId === next.blockId &&
    previous.blobUri === next.blobUri &&
    previous.endMs === next.endMs &&
    previous.id === next.id &&
    previous.key === next.key &&
    previous.liveText === next.liveText &&
    previous.mode === next.mode &&
    previous.startMs === next.startMs &&
    previous.textModified === next.textModified &&
    previous.textSnapshot === next.textSnapshot
  );
};

type RawStrokeTextRecord = Readonly<{
  blockId?: unknown;
  blobUri?: unknown;
  endMs?: unknown;
  mode?: unknown;
  startMs?: unknown;
  textSnapshot?: unknown;
}>;

const readStrokeTextSet = (editor: RuntimeAnyEditor) => {
  const recs = readShownRecords(editor);

  return (
    getRecordSetVersion(recs, INK_STROKE_TEXT_RECORD_SET) ??
    getRecordSetVersion(recs, 'ink:strokeText')
  );
};

export const readStrokeTextRecordIdsByBlock = (
  records: Readonly<Record<string, unknown>> | undefined,
  blockId: string
): readonly string[] => {
  if (!records) return [];
  const out: string[] = [];

  for (const [id, raw] of Object.entries(records)) {
    if (
      raw &&
      typeof raw === 'object' &&
      (raw as RawStrokeTextRecord).blockId === blockId
    ) {
      out.push(id);
    }
  }

  return out;
};

const resolveBindingFromRecord = (
  editor: RuntimeAnyEditor,
  recordId: string,
  record: RawStrokeTextRecord
): InkStrokeTextBinding | null => {
  if (
    typeof record.blockId !== 'string' ||
    typeof record.blobUri !== 'string' ||
    typeof record.startMs !== 'number' ||
    typeof record.endMs !== 'number'
  ) {
    return null;
  }

  const entry = editor.read.nodes.byId(record.blockId);

  if (!entry) return null;

  const liveText = NodeApi.string(entry.node);
  const textSnapshot =
    typeof record.textSnapshot === 'string' ? record.textSnapshot : '';
  const mode: InkStrokeTextMode = record.mode === 'text' ? 'text' : 'stroke';

  return Object.freeze({
    blockId: record.blockId,
    blobUri: record.blobUri,
    endMs: record.endMs,
    id: recordId,
    key: entry.key,
    liveText,
    mode,
    startMs: record.startMs,
    textModified: liveText !== textSnapshot,
    textSnapshot,
  });
};

export const readStrokeTextBinding = (
  editor: RuntimeAnyEditor,
  blockId: string
): InkStrokeTextBinding | null => {
  const set = readStrokeTextSet(editor);

  if (!set) return null;
  const ids = readStrokeTextRecordIdsByBlock(set, blockId);
  const recordId = ids[0];

  if (!recordId) return null;
  const record = readRecord(set, recordId) as RawStrokeTextRecord | undefined;

  return record ? resolveBindingFromRecord(editor, recordId, record) : null;
};

export const readStrokeTextBindings = (
  editor: RuntimeAnyEditor
): readonly InkStrokeTextBinding[] => {
  const set = readStrokeTextSet(editor);

  if (!set) return EMPTY_BINDINGS;

  const bindings: InkStrokeTextBinding[] = [];

  for (const [id, raw] of Object.entries(set)) {
    if (!raw || typeof raw !== 'object') continue;
    const binding = resolveBindingFromRecord(editor, id, raw);

    if (binding) bindings.push(binding);
  }

  return bindings.length === 0 ? EMPTY_BINDINGS : Object.freeze(bindings);
};

// Lightweight vNext index descriptors compatible with `editor.read.index(...)`
export const inkStrokeTextByBlockIndex = {
  compute: (
    read: { readonly records: () => Record<string, unknown> },
    blockId: string
  ) => {
    const recs = read.records();
    const set =
      (recs[INK_STROKE_TEXT_RECORD_SET] as
        | Record<string, unknown>
        | undefined) ??
      (recs['ink:strokeText'] as Record<string, unknown> | undefined);

    return readStrokeTextRecordIdsByBlock(set, blockId);
  },
  key: 'ink.strokeText.byBlock',
};

export const inkStrokeTextBindingIndex = {
  compute: (
    read: {
      readonly nodes: { readonly byId: (id: string) => any };
      readonly records: () => Record<string, unknown>;
    },
    blockId: string
  ): InkStrokeTextBinding | null => {
    const recs = read.records();
    const set =
      (recs[INK_STROKE_TEXT_RECORD_SET] as
        | Record<string, unknown>
        | undefined) ??
      (recs['ink:strokeText'] as Record<string, unknown> | undefined);
    const ids = readStrokeTextRecordIdsByBlock(set, blockId);
    const recordId = ids[0];

    if (!recordId || !set) return null;
    const record = readRecord(set, recordId) as RawStrokeTextRecord | undefined;

    if (
      !record ||
      typeof record.blockId !== 'string' ||
      typeof record.blobUri !== 'string' ||
      typeof record.startMs !== 'number' ||
      typeof record.endMs !== 'number'
    ) {
      return null;
    }

    const entry = read.nodes.byId(record.blockId);

    if (!entry) return null;

    const liveText = NodeApi.string(entry.node);
    const textSnapshot =
      typeof record.textSnapshot === 'string' ? record.textSnapshot : '';

    return Object.freeze({
      blockId: record.blockId,
      blobUri: record.blobUri,
      endMs: record.endMs,
      id: recordId,
      key: entry.key as NodeKey,
      liveText,
      mode: record.mode === 'text' ? 'text' : 'stroke',
      startMs: record.startMs,
      textModified: liveText !== textSnapshot,
      textSnapshot,
    });
  },
  key: 'ink.strokeText.binding',
};

export const inkStrokeTextBindingsIndex = {
  compute: (read: {
    readonly nodes: { readonly byId: (id: string) => any };
    readonly records: () => Record<string, unknown>;
  }): readonly InkStrokeTextBinding[] => {
    const recs = read.records();
    const set =
      (recs[INK_STROKE_TEXT_RECORD_SET] as
        | Record<string, unknown>
        | undefined) ??
      (recs['ink:strokeText'] as Record<string, unknown> | undefined);

    if (!set) return EMPTY_BINDINGS;

    const bindings: InkStrokeTextBinding[] = [];

    for (const [id, raw] of Object.entries(set)) {
      if (!raw || typeof raw !== 'object') continue;
      const rec = raw as RawStrokeTextRecord;

      if (typeof rec.blockId !== 'string') continue;
      const b = inkStrokeTextBindingIndex.compute(read, rec.blockId);

      if (b && b.id === id) bindings.push(b);
    }

    return bindings.length === 0 ? EMPTY_BINDINGS : Object.freeze(bindings);
  },
  key: 'ink.strokeText.bindings',
};

const isFiniteNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);

const isValidStroke = (value: unknown): value is InkPlaybackStroke => {
  if (typeof value !== 'object' || value === null) return false;

  const candidate = value as Record<string, unknown>;

  if (
    !isValidInkBrush(candidate.brush, true) ||
    !isFiniteNumber(candidate.startMs) ||
    !isFiniteNumber(candidate.endMs) ||
    candidate.endMs < candidate.startMs ||
    !Array.isArray(candidate.points)
  ) {
    return false;
  }

  for (const point of candidate.points) {
    if (
      !Array.isArray(point) ||
      point.length !== 2 ||
      !isFiniteNumber(point[0]) ||
      !isFiniteNumber(point[1])
    ) {
      return false;
    }
  }

  if (
    candidate.halfWidths !== undefined &&
    (!Array.isArray(candidate.halfWidths) ||
      candidate.halfWidths.length !== candidate.points.length ||
      !candidate.halfWidths.every(isFiniteNumber))
  ) {
    return false;
  }

  if (
    candidate.role !== undefined &&
    candidate.role !== 'write' &&
    candidate.role !== 'strike'
  ) {
    return false;
  }

  return true;
};

const validateInkStrokePayload = (
  value: unknown
): InkStrokePlaybackPayload | null => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return null;
  }

  const candidate = value as Record<string, unknown>;

  if (
    !isFiniteNumber(candidate.width) ||
    candidate.width <= 0 ||
    !isFiniteNumber(candidate.height) ||
    candidate.height <= 0 ||
    !Array.isArray(candidate.strokes) ||
    !candidate.strokes.every(isValidStroke)
  ) {
    return null;
  }

  if (
    candidate.baselineY !== undefined &&
    !isFiniteNumber(candidate.baselineY)
  ) {
    return null;
  }

  if (
    candidate.bleedY !== undefined &&
    (!isFiniteNumber(candidate.bleedY) || candidate.bleedY < 0)
  ) {
    return null;
  }

  return {
    ...(candidate.baselineY === undefined
      ? {}
      : { baselineY: candidate.baselineY }),
    ...(candidate.bleedY === undefined ? {} : { bleedY: candidate.bleedY }),
    height: candidate.height,
    strokes: candidate.strokes,
    width: candidate.width,
  };
};

export const assertValidInkStrokePayload = (
  payload: InkStrokePlaybackPayload
): InkStrokePlaybackPayload => {
  const valid = validateInkStrokePayload(payload);

  if (!valid) {
    throw new TypeError('Invalid ink stroke playback payload.');
  }

  return valid;
};

export const encodeInkStrokePayload = (
  payload: InkStrokePlaybackPayload
): Uint8Array =>
  UTF8_ENCODER.encode(JSON.stringify(assertValidInkStrokePayload(payload)));

export const decodeInkStrokePayload = (
  bytes: Uint8Array
): InkStrokePlaybackPayload | null => {
  let parsed: unknown;

  try {
    parsed = JSON.parse(UTF8_DECODER.decode(bytes));
  } catch {
    return null;
  }

  return validateInkStrokePayload(parsed);
};
