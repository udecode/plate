import {
  defineIndex,
  defineRecordSet,
  defineRuntimePlugin,
  type NodeKey,
  property,
} from '../../../facade';
import type { InkBrush } from './BaseInkPlugin';
import { isValidInkBrush } from './inkCodec.internal';

const INK_STROKE_TEXT_RECORD_SET = 'ink-stroke-text' as const;

/** Presentation mode of a stroke-backed text block. */
export type InkStrokeTextMode = 'stroke' | 'text';

const STROKE_TEXT_MODES = ['stroke', 'text'] as const;
const BLOB_URI_RE = /^blob:[0-9a-f]{64}$/;
const UTF8_ENCODER = new TextEncoder();
const UTF8_DECODER = new TextDecoder('utf-8', { fatal: true });

/** One timed polyline stroke inside a stroke-backed text playback payload. */
export type InkPlaybackStroke = Readonly<{
  brush: InkBrush;
  endMs: number;
  halfWidths?: readonly number[];
  points: ReadonlyArray<readonly [x: number, y: number]>;
  role?: 'strike' | 'write';
  startMs: number;
}>;

/**
 * Content-addressed stroke-playback geometry bound to one editable Plate text
 * block. Stored in a `BlobStore` (`platejs/workspace/blobs`) outside the CRDT.
 */
export type InkStrokePlaybackPayload = Readonly<{
  baselineY?: number;
  bleedY?: number;
  height: number;
  strokes: readonly InkPlaybackStroke[];
  width: number;
}>;

/** Resolved binding for one editable text block, produced incrementally by `inkStrokeTextBindingIndex`. */
export type InkStrokeTextBinding = Readonly<{
  blockId: string;
  blobUri: string;
  endMs: number;
  id: string;
  key: NodeKey;
  liveText: string;
  mode: InkStrokeTextMode;
  startMs: number;
  /** True once the block's live text differs from the snapshot the strokes match. */
  textModified: boolean;
  textSnapshot: string;
}>;

/** Input accepted by `tx.plugin(BaseInkPlugin).bindStrokeText(...)`. */
export type InkStrokeTextBindingInput = Readonly<{
  blockId: string;
  blobUri: string;
  endMs: number;
  id?: string;
  mode?: InkStrokeTextMode;
  startMs: number;
  textSnapshot?: string;
}>;

const EMPTY_BINDINGS: readonly InkStrokeTextBinding[] = Object.freeze([]);

/**
 * Typed mutable CRDT record set binding an editable Plate text block (`blockId`)
 * to content-addressed stroke-playback geometry (`blobUri`) and its timing window.
 */
export const inkStrokeTextRecordSet = defineRecordSet(
  INK_STROKE_TEXT_RECORD_SET,
  {
    fields: {
      blockId: property.string({ required: true }),
      blobUri: property.string({ required: true }),
      endMs: property.number({ required: true }),
      mode: property.enum(STROKE_TEXT_MODES, { required: true }),
      startMs: property.number({ required: true }),
      textSnapshot: property.string({ required: true }),
    },
    mutable: true,
    scope: 'document',
    unknownFields: 'reject',
  }
);

/** Runtime plugin registering the `ink-stroke-text` CRDT record set on an editor. */
export const inkStrokeTextRecords = defineRuntimePlugin(
  'inkStrokeTextRecords',
  {
    schema: {
      records: {
        [INK_STROKE_TEXT_RECORD_SET]: inkStrokeTextRecordSet,
      },
    },
  }
);

/** Whether `value` is a valid content-addressed `blob:<64-hex>` URI. */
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

const sameStrokeTextBindings = (
  previous: readonly InkStrokeTextBinding[],
  next: readonly InkStrokeTextBinding[]
): boolean =>
  previous.length === next.length &&
  previous.every((item, index) =>
    sameStrokeTextBinding(item, next[index] ?? null)
  );

/** Incremental O(delta) bucket index mapping each bound `blockId` to its record ids. */
export const inkStrokeTextByBlockIndex = defineIndex('ink.strokeText.byBlock', {
  from: inkStrokeTextRecordSet,
  keys: (record) => [record.blockId],
});

/**
 * Keyed incremental reactive index resolving one block's stroke-backed text
 * binding and live text-diff state without recomputing sibling blocks.
 */
export const inkStrokeTextBindingIndex =
  defineIndex<InkStrokeTextBinding | null>('ink.strokeText.binding', {
    compute: (ctx, blockId) => {
      const ids = ctx.index(inkStrokeTextByBlockIndex, blockId);
      const recordId = ids[0];

      if (!recordId) return null;

      const record = ctx.records.get(inkStrokeTextRecordSet, recordId);

      if (!record) return null;

      const entry = ctx.nodes.byId(blockId);

      if (!entry || !ctx.nodes.isContent(entry.node)) return null;

      const liveText = ctx.text.content(entry.node);

      return Object.freeze({
        blockId,
        blobUri: record.blobUri,
        endMs: record.endMs,
        id: recordId,
        key: entry.key,
        liveText,
        mode: record.mode,
        startMs: record.startMs,
        textModified: liveText !== record.textSnapshot,
        textSnapshot: record.textSnapshot,
      });
    },
    equals: sameStrokeTextBinding,
    keyed: true,
  });

/**
 * Incremental reactive index listing every active stroke-backed text binding in
 * the document. Returns a shared empty list in O(1) when no records exist.
 */
export const inkStrokeTextBindingsIndex = defineIndex<
  readonly InkStrokeTextBinding[]
>('ink.strokeText.bindings', {
  compute: (ctx) => {
    if (ctx.records.count(inkStrokeTextRecordSet) === 0) {
      return EMPTY_BINDINGS;
    }

    const bindings: InkStrokeTextBinding[] = [];

    for (const [, record] of ctx.records.entries(inkStrokeTextRecordSet)) {
      const binding = ctx.index(inkStrokeTextBindingIndex, record.blockId);

      if (binding) bindings.push(binding);
    }

    return bindings.length === 0 ? EMPTY_BINDINGS : Object.freeze(bindings);
  },
  equals: sameStrokeTextBindings,
});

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

/** Encode an `InkStrokePlaybackPayload` into deterministic UTF-8 bytes for `BlobStore`. */
export const encodeInkStrokePayload = (
  payload: InkStrokePlaybackPayload
): Uint8Array =>
  UTF8_ENCODER.encode(JSON.stringify(assertValidInkStrokePayload(payload)));

/** Validate and decode UTF-8 `BlobStore` bytes into an `InkStrokePlaybackPayload`. */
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
