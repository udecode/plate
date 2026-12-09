import {
  canonicalizeWireJson,
  hasLoneSurrogate,
  isPlainObject,
  readJsonMeta,
  utf8ByteLength,
} from './json';
import {
  readPresenceRecordSelection,
  sameWireRecordSelection,
  SYNC_MAX_PRESENCE_RECORD_IDS,
  SYNC_MAX_PRESENCE_RECORD_SELECTION_BYTES,
  type SyncWireRecordSelection,
} from './presence-record-selection';
import { measureMessage } from './protocol';

export {
  readPresenceRecordSelection,
  sameWireRecordSelection,
  SYNC_MAX_PRESENCE_RECORD_IDS,
  SYNC_MAX_PRESENCE_RECORD_SELECTION_BYTES,
  type SyncWireRecordSelection,
};

export const SYNC_PRESENCE_PREFIX = 'p:';

/** Max UTF-8 bytes allowed on the wire for any single inbound client ephemeral presence frame. */
export const SYNC_MAX_PRESENCE_BYTES = 8192;

/** Largest UTF-8 byte size allowed for serialized `p:` presence metadata. */
export const SYNC_MAX_PRESENCE_META_BYTES = 256;

/** Maximum UTF-16 code-unit length allowed for a spatial pointer or viewport surface name. */
export const SYNC_MAX_PRESENCE_SURFACE_LENGTH = 64;

/** Maximum UTF-16 code-unit length allowed for a presence block/root ID. */
export const SYNC_MAX_PRESENCE_ID_LENGTH = 128;

/** Maximum UTF-16 code-unit length allowed for a presence peer ID (`followPeerId`). */
export const SYNC_MAX_PRESENCE_PEER_ID_LENGTH = 512;

/** Maximum number of explicit block IDs in one `SyncLeaseReservation`. */
export const SYNC_MAX_LEASE_BLOCKS = 64;

/** Maximum number of single-block text ranges in one `SyncLeaseReservation`. */
export const SYNC_MAX_LEASE_RANGES = 16;

/** Maximum UTF-8 byte size of one serialized `SyncLeaseReservation`. */
export const SYNC_MAX_LEASE_RESERVATION_BYTES = 4096;

/** Maximum UTF-8 byte size per `presence_state` snapshot frame emitted by `SyncServer`. */
export const SYNC_MAX_PRESENCE_STATE_FRAME_BYTES = 256 * 1024;

/** Plain JSON object advertised with a peer's ephemeral presence (`<= 256 B`). */
export type SyncPresenceMeta = Readonly<Record<string, unknown>>;

/** Spatial 2D pointer coordinate advertised in ephemeral sync presence. */
export type SyncPresencePointer = Readonly<{
  /** Optional surface namespace (1..64 chars), e.g. `'board'` or `'document'`. */
  surface?: string;
  /** Finite horizontal coordinate in the named surface's coordinate space. */
  x: number;
  /** Finite vertical coordinate in the named surface's coordinate space. */
  y: number;
}>;

/**
 * Ephemeral collaborative viewport advertised in sync presence for follow-me
 * and presenter spotlight. Must include at least one usable locator (`(x, y)`,
 * `anchorBlockId`, `root`, or `surface`). `anchorBlockId` is an advisory hint
 * that may not resolve on peers under schema translation or concurrent deletes.
 */
export type SyncPresenceViewport = Readonly<{
  /** Optional focused or top-visible block/slide ID (1..128 chars). */
  anchorBlockId?: string;
  /** Optional viewport height in surface units (finite >= 0; paired with `width`). */
  height?: number;
  /** Optional named root owning the viewport (1..128 chars). */
  root?: string;
  /** Optional spotlight flag requesting peers to follow this presenter's viewport. */
  spotlight?: true;
  /** Optional surface namespace (1..64 chars), e.g. `'document'`, `'board'`, `'deck'`. */
  surface?: string;
  /** Optional viewport width in surface units (finite >= 0; paired with `height`). */
  width?: number;
  /** Optional horizontal scroll/camera coordinate (finite; paired with `y`). */
  x?: number;
  /** Optional vertical scroll/camera coordinate (finite; paired with `x`). */
  y?: number;
  /** Optional positive finite zoom factor (`> 0`). */
  zoom?: number;
}>;

/** Lease coordination mode for soft block/range reservations. */
export type SyncLeaseMode = 'exclusive' | 'shared';

/** Single-block text offset span reserved by a `SyncActorLease` (`0 <= start <= end`). */
export type SyncLeaseRange = Readonly<{
  blockId: string;
  end: number;
  start: number;
}>;

/** Advisory TTL-leased soft block/range reservation held by a durable `SyncActorLease`. */
export type SyncLeaseReservation = Readonly<{
  /** Sorted unique reserved block IDs (1..64). */
  blocks?: readonly string[];
  /** Coordination mode among lease holders (`'exclusive'` default, or `'shared'`). */
  mode?: SyncLeaseMode;
  /** Sorted unique single-block reserved offset spans (1..16). */
  ranges?: readonly SyncLeaseRange[];
}>;

/** Intersection-only conflict detail returned when an exclusive lease reservation overlaps. */
export type SyncLeaseConflict = Readonly<{
  actor: string;
  /** Overlapping block IDs only (never discloses unrelated targets from the conflicting lease). */
  blocks?: readonly string[];
  expiresAt: number;
  leaseId: string;
  peer: string;
  /** Overlapping single-block ranges only. */
  ranges?: readonly SyncLeaseRange[];
}>;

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
  followPeerId?: string;
  meta?: SyncPresenceMeta;
  pointer?: SyncPresencePointer;
  recordSelection?: SyncWireRecordSelection;
  selection: SyncWireSelection | null;
  version: number;
  viewport?: SyncPresenceViewport;
}>;

export type SyncPresencePeerState = Readonly<{
  actor: string;
  followPeerId?: string;
  meta?: SyncPresenceMeta;
  peer: string;
  pointer?: SyncPresencePointer;
  recordSelection?: SyncWireRecordSelection;
  reservation?: SyncLeaseReservation;
  selection: SyncWireSelection | null;
  version: number;
  viewport?: SyncPresenceViewport;
}>;

export type SyncPresenceServerFrame =
  | Readonly<{
      actor: string;
      followPeerId?: string;
      meta?: SyncPresenceMeta;
      peer: string;
      pointer?: SyncPresencePointer;
      recordSelection?: SyncWireRecordSelection;
      reservation?: SyncLeaseReservation;
      selection: SyncWireSelection | null;
      type: 'presence';
      version: number;
      viewport?: SyncPresenceViewport;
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

const isBoundedString = (value: unknown, maxLen: number): value is string =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= maxLen &&
  !value.includes('\0') &&
  !hasLoneSurrogate(value);

const isValidSurface = (value: unknown): value is string =>
  isBoundedString(value, SYNC_MAX_PRESENCE_SURFACE_LENGTH);

const isValidPresenceId = (value: unknown): value is string =>
  isBoundedString(value, SYNC_MAX_PRESENCE_ID_LENGTH);

const isValidPeerId = (value: unknown): value is string =>
  isBoundedString(value, SYNC_MAX_PRESENCE_PEER_ID_LENGTH);

const compareStrings = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

const normalizeZero = (value: number): number => (value === 0 ? 0 : value);

/**
 * Validates and normalizes a spatial pointer coordinate (`-0` -> `0`, finite
 * `x`/`y`, optional `surface` 1..64 chars, strict plain object with no extra or
 * symbol keys).
 */
export const readPresencePointer = (
  value: unknown
): SyncPresencePointer | null => {
  if (!isPlainObject(value) || Object.getOwnPropertySymbols(value).length > 0) {
    return null;
  }

  for (const key of Object.keys(value)) {
    if (key !== 'x' && key !== 'y' && key !== 'surface') return null;
  }

  const { surface, x, y } = value;

  if (
    typeof x !== 'number' ||
    !Number.isFinite(x) ||
    typeof y !== 'number' ||
    !Number.isFinite(y)
  ) {
    return null;
  }

  if (surface !== undefined && !isValidSurface(surface)) {
    return null;
  }

  return Object.freeze({
    ...(surface === undefined ? {} : { surface }),
    x: normalizeZero(x),
    y: normalizeZero(y),
  });
};

export const samePresencePointer = (
  left: SyncPresencePointer | undefined,
  right: SyncPresencePointer | undefined
): boolean =>
  left === right ||
  (left !== undefined &&
    right !== undefined &&
    left.x === right.x &&
    left.y === right.y &&
    left.surface === right.surface);

/**
 * Validates and normalizes a collaborative viewport (`-0` -> `0`, paired `(x, y)`,
 * paired non-negative `(width, height)`, positive finite `zoom`, `spotlight?: true`,
 * at least one usable locator, strict plain object with no extra or symbol keys).
 */
export const readPresenceViewport = (
  value: unknown
): SyncPresenceViewport | null => {
  if (!isPlainObject(value) || Object.getOwnPropertySymbols(value).length > 0) {
    return null;
  }

  for (const key of Object.keys(value)) {
    if (
      key !== 'anchorBlockId' &&
      key !== 'height' &&
      key !== 'root' &&
      key !== 'spotlight' &&
      key !== 'surface' &&
      key !== 'width' &&
      key !== 'x' &&
      key !== 'y' &&
      key !== 'zoom'
    ) {
      return null;
    }
  }

  const { anchorBlockId, height, root, spotlight, surface, width, x, y, zoom } =
    value;

  if ((x === undefined) !== (y === undefined)) return null;
  if (
    x !== undefined &&
    (typeof x !== 'number' ||
      !Number.isFinite(x) ||
      typeof y !== 'number' ||
      !Number.isFinite(y))
  ) {
    return null;
  }

  if ((width === undefined) !== (height === undefined)) return null;
  if (
    width !== undefined &&
    (typeof width !== 'number' ||
      !Number.isFinite(width) ||
      width < 0 ||
      typeof height !== 'number' ||
      !Number.isFinite(height) ||
      height < 0)
  ) {
    return null;
  }

  if (
    zoom !== undefined &&
    (typeof zoom !== 'number' || !Number.isFinite(zoom) || zoom <= 0)
  ) {
    return null;
  }

  if (anchorBlockId !== undefined && !isValidPresenceId(anchorBlockId)) {
    return null;
  }
  if (root !== undefined && !isValidPresenceId(root)) {
    return null;
  }
  if (surface !== undefined && !isValidSurface(surface)) {
    return null;
  }
  if (spotlight !== undefined && spotlight !== true) {
    return null;
  }

  // Require at least one usable locator so `{ spotlight: true }` alone is rejected.
  if (
    x === undefined &&
    anchorBlockId === undefined &&
    root === undefined &&
    surface === undefined
  ) {
    return null;
  }

  return Object.freeze({
    ...(anchorBlockId === undefined ? {} : { anchorBlockId }),
    ...(height === undefined
      ? {}
      : { height: normalizeZero(height as number) }),
    ...(root === undefined ? {} : { root }),
    ...(spotlight === true ? { spotlight: true as const } : {}),
    ...(surface === undefined ? {} : { surface }),
    ...(width === undefined ? {} : { width: normalizeZero(width) }),
    ...(x === undefined ? {} : { x: normalizeZero(x) }),
    ...(y === undefined ? {} : { y: normalizeZero(y as number) }),
    ...(zoom === undefined ? {} : { zoom }),
  });
};

export const samePresenceViewport = (
  left: SyncPresenceViewport | undefined,
  right: SyncPresenceViewport | undefined
): boolean =>
  left === right ||
  (left !== undefined &&
    right !== undefined &&
    left.anchorBlockId === right.anchorBlockId &&
    left.height === right.height &&
    left.root === right.root &&
    left.spotlight === right.spotlight &&
    left.surface === right.surface &&
    left.width === right.width &&
    left.x === right.x &&
    left.y === right.y &&
    left.zoom === right.zoom);

/** Validates a `followPeerId` string (1..512 UTF-16 code units, no NUL or lone surrogates). */
export const readPresenceFollowPeerId = (value: unknown): string | null =>
  isValidPeerId(value) ? value : null;

const readLeaseRange = (value: unknown): SyncLeaseRange | null => {
  if (!isPlainObject(value) || Object.getOwnPropertySymbols(value).length > 0) {
    return null;
  }

  for (const key of Object.keys(value)) {
    if (key !== 'blockId' && key !== 'end' && key !== 'start') return null;
  }

  const { blockId, end, start } = value;

  if (
    !isValidPresenceId(blockId) ||
    !isSafeCount(start) ||
    !isSafeCount(end) ||
    start > end
  ) {
    return null;
  }

  return Object.freeze({ blockId, end, start });
};

const compareLeaseRanges = (
  left: SyncLeaseRange,
  right: SyncLeaseRange
): number => {
  const byBlock = compareStrings(left.blockId, right.blockId);

  if (byBlock !== 0) return byBlock;
  if (left.start !== right.start) return left.start - right.start;

  return left.end - right.end;
};

/**
 * Validates, deduplicates, sorts, and byte-bounds a soft `SyncLeaseReservation`.
 * Normalizes `mode` to `'exclusive' | 'shared'` (default `'exclusive'`).
 */
export const readLeaseReservation = (
  value: unknown
): SyncLeaseReservation | null => {
  if (!isPlainObject(value) || Object.getOwnPropertySymbols(value).length > 0) {
    return null;
  }

  for (const key of Object.keys(value)) {
    if (key !== 'blocks' && key !== 'mode' && key !== 'ranges') return null;
  }

  const { blocks, mode, ranges } = value;

  if (mode !== undefined && mode !== 'exclusive' && mode !== 'shared') {
    return null;
  }

  let normalizedBlocks: readonly string[] | undefined;

  if (blocks !== undefined) {
    if (!Array.isArray(blocks) || blocks.length === 0) return null;

    const deduped = new Set<string>();

    for (const item of blocks) {
      if (!isValidPresenceId(item)) return null;
      deduped.add(item);
      if (deduped.size > SYNC_MAX_LEASE_BLOCKS) return null;
    }

    normalizedBlocks = Object.freeze([...deduped].sort(compareStrings));
  }

  let normalizedRanges: readonly SyncLeaseRange[] | undefined;

  if (ranges !== undefined) {
    if (!Array.isArray(ranges) || ranges.length === 0) return null;

    const parsed: SyncLeaseRange[] = [];

    for (const item of ranges) {
      const checked = readLeaseRange(item);

      if (!checked) return null;
      parsed.push(checked);
    }

    parsed.sort(compareLeaseRanges);

    const unique: SyncLeaseRange[] = [];

    for (const range of parsed) {
      const prev = unique.at(-1);

      if (
        prev &&
        prev.blockId === range.blockId &&
        prev.start === range.start &&
        prev.end === range.end
      ) {
        continue;
      }
      unique.push(range);
      if (unique.length > SYNC_MAX_LEASE_RANGES) return null;
    }

    normalizedRanges = Object.freeze(unique);
  }

  if (normalizedBlocks === undefined && normalizedRanges === undefined) {
    return null;
  }

  const normalizedMode: SyncLeaseMode = mode ?? 'exclusive';
  const normalized: SyncLeaseReservation = Object.freeze({
    ...(normalizedBlocks === undefined ? {} : { blocks: normalizedBlocks }),
    mode: normalizedMode,
    ...(normalizedRanges === undefined ? {} : { ranges: normalizedRanges }),
  });

  if (
    utf8ByteLength(JSON.stringify(normalized)) >
    SYNC_MAX_LEASE_RESERVATION_BYTES
  ) {
    return null;
  }

  return normalized;
};

export const sameLeaseReservation = (
  left: SyncLeaseReservation | undefined,
  right: SyncLeaseReservation | undefined
): boolean => {
  if (left === right) return true;
  if (left === undefined || right === undefined) return false;
  if ((left.mode ?? 'exclusive') !== (right.mode ?? 'exclusive')) return false;

  const leftBlocks = left.blocks;
  const rightBlocks = right.blocks;

  if ((leftBlocks?.length ?? 0) !== (rightBlocks?.length ?? 0)) return false;
  if (leftBlocks && rightBlocks) {
    for (let i = 0; i < leftBlocks.length; i += 1) {
      if (leftBlocks[i] !== rightBlocks[i]) return false;
    }
  }

  const leftRanges = left.ranges;
  const rightRanges = right.ranges;

  if ((leftRanges?.length ?? 0) !== (rightRanges?.length ?? 0)) return false;
  if (leftRanges && rightRanges) {
    for (let i = 0; i < leftRanges.length; i += 1) {
      const l = leftRanges[i];
      const r = rightRanges[i];

      if (
        !l ||
        !r ||
        l.blockId !== r.blockId ||
        l.start !== r.start ||
        l.end !== r.end
      ) {
        return false;
      }
    }
  }

  return true;
};

const intersectRangesOnSameBlock = (
  left: SyncLeaseRange,
  right: SyncLeaseRange
): SyncLeaseRange | null => {
  if (left.blockId !== right.blockId) return null;

  const leftEmpty = left.start === left.end;
  const rightEmpty = right.start === right.end;

  if (leftEmpty && rightEmpty) {
    return left.start === right.start ? left : null;
  }
  if (leftEmpty) {
    return right.start <= left.start && left.start <= right.end ? left : null;
  }
  if (rightEmpty) {
    return left.start <= right.start && right.start <= left.end ? right : null;
  }

  if (left.start < right.end && right.start < left.end) {
    return Object.freeze({
      blockId: left.blockId,
      end: Math.min(left.end, right.end),
      start: Math.max(left.start, right.start),
    });
  }

  return null;
};

/**
 * Computes the exact overlapping block IDs and ranges between two reservations.
 * Returns `null` when disjoint. Never discloses non-overlapping targets.
 */
const intersectLeaseReservations = (
  left: SyncLeaseReservation,
  right: SyncLeaseReservation
): Readonly<{
  blocks?: readonly string[];
  ranges?: readonly SyncLeaseRange[];
}> | null => {
  const leftBlocks = left.blocks ? new Set(left.blocks) : new Set<string>();
  const rightBlocks = right.blocks ? new Set(right.blocks) : new Set<string>();
  const overlapBlocks = new Set<string>();

  for (const id of leftBlocks) {
    if (rightBlocks.has(id)) overlapBlocks.add(id);
  }

  const overlapRanges: SyncLeaseRange[] = [];

  if (left.ranges) {
    for (const lr of left.ranges) {
      if (rightBlocks.has(lr.blockId)) {
        overlapRanges.push(lr);
      }
    }
  }
  if (right.ranges) {
    for (const rr of right.ranges) {
      if (leftBlocks.has(rr.blockId)) {
        overlapRanges.push(rr);
      }
    }
  }
  if (left.ranges && right.ranges) {
    for (const lr of left.ranges) {
      for (const rr of right.ranges) {
        const hit = intersectRangesOnSameBlock(lr, rr);

        if (hit) overlapRanges.push(hit);
      }
    }
  }

  if (overlapBlocks.size === 0 && overlapRanges.length === 0) {
    return null;
  }

  const sortedBlocks =
    overlapBlocks.size > 0
      ? Object.freeze([...overlapBlocks].sort(compareStrings))
      : undefined;

  let sortedRanges: readonly SyncLeaseRange[] | undefined;

  if (overlapRanges.length > 0) {
    overlapRanges.sort(compareLeaseRanges);
    const deduped: SyncLeaseRange[] = [];

    for (const range of overlapRanges) {
      const prev = deduped.at(-1);

      if (
        prev &&
        prev.blockId === range.blockId &&
        prev.start === range.start &&
        prev.end === range.end
      ) {
        continue;
      }
      deduped.push(range);
    }
    sortedRanges = Object.freeze(deduped);
  }

  return Object.freeze({
    ...(sortedBlocks === undefined ? {} : { blocks: sortedBlocks }),
    ...(sortedRanges === undefined ? {} : { ranges: sortedRanges }),
  });
};

/**
 * Returns the exact overlapping intersection when two reservations conflict
 * (at least one is `'exclusive'`), or `null` when both are `'shared'` or disjoint.
 */
export const doLeaseReservationsConflict = (
  left: SyncLeaseReservation | undefined,
  right: SyncLeaseReservation | undefined
): Readonly<{
  blocks?: readonly string[];
  ranges?: readonly SyncLeaseRange[];
}> | null => {
  if (left === undefined || right === undefined) return null;
  if (
    (left.mode ?? 'exclusive') === 'shared' &&
    (right.mode ?? 'exclusive') === 'shared'
  ) {
    return null;
  }

  return intersectLeaseReservations(left, right);
};

/**
 * Checks whether an exclusive reservation overlaps any block ID in `touchedBlocks`.
 * Block-level conservative check: any edit touching a block with an exclusive
 * block or range reservation intersects.
 */
export const reservationConflictsWithBlocks = (
  reservation: SyncLeaseReservation | undefined,
  touchedBlocks: ReadonlySet<string>
): boolean => {
  if (reservation === undefined || touchedBlocks.size === 0) return false;
  if ((reservation.mode ?? 'exclusive') !== 'exclusive') return false;

  if (reservation.blocks) {
    for (const id of reservation.blocks) {
      if (touchedBlocks.has(id)) return true;
    }
  }
  if (reservation.ranges) {
    for (const range of reservation.ranges) {
      if (touchedBlocks.has(range.blockId)) return true;
    }
  }

  return false;
};

const isWirePoint = (value: unknown): value is SyncWirePoint =>
  isRecord(value) &&
  typeof value.id === 'string' &&
  value.id.length > 0 &&
  value.id.length <= SYNC_MAX_PRESENCE_ID_LENGTH &&
  isSafeCount(value.offset) &&
  (value.root === undefined ||
    (typeof value.root === 'string' &&
      value.root.length > 0 &&
      value.root.length <= SYNC_MAX_PRESENCE_ID_LENGTH));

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

export const canonicalPresenceMeta = (
  meta: SyncPresenceMeta | undefined
): string => (meta === undefined ? '' : canonicalizeWireJson(meta));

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

  let parsedPointer: SyncPresencePointer | undefined;

  if (value.pointer !== undefined) {
    const checked = readPresencePointer(value.pointer);

    if (!checked) return null;
    parsedPointer = checked;
  }

  let parsedViewport: SyncPresenceViewport | undefined;

  if (value.viewport !== undefined) {
    const checked = readPresenceViewport(value.viewport);

    if (!checked) return null;
    parsedViewport = checked;
  }

  let parsedFollowPeerId: string | undefined;

  if (value.followPeerId !== undefined) {
    const checked = readPresenceFollowPeerId(value.followPeerId);

    if (!checked) return null;
    parsedFollowPeerId = checked;
  }

  let parsedReservation: SyncLeaseReservation | undefined;

  if (value.reservation !== undefined) {
    const checked = readLeaseReservation(value.reservation);

    if (!checked) return null;
    parsedReservation = checked;
  }

  let parsedRecordSelection: SyncWireRecordSelection | undefined;

  if (value.recordSelection !== undefined) {
    const checked = readPresenceRecordSelection(value.recordSelection);

    if (!checked) return null;
    parsedRecordSelection = checked;
  }

  const parsedMeta =
    value.meta === undefined
      ? undefined
      : (readPresenceMeta(value.meta) ?? undefined);

  return {
    actor: value.actor,
    ...(parsedFollowPeerId === undefined
      ? {}
      : { followPeerId: parsedFollowPeerId }),
    ...(parsedMeta === undefined ? {} : { meta: parsedMeta }),
    peer: value.peer,
    ...(parsedPointer === undefined ? {} : { pointer: parsedPointer }),
    ...(parsedRecordSelection === undefined
      ? {}
      : { recordSelection: parsedRecordSelection }),
    ...(parsedReservation === undefined
      ? {}
      : { reservation: parsedReservation }),
    selection: cloneWireSelection(value.selection),
    version: value.version,
    ...(parsedViewport === undefined ? {} : { viewport: parsedViewport }),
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

  let pointer: SyncPresencePointer | undefined;

  if (parsed.pointer !== undefined) {
    const checked = readPresencePointer(parsed.pointer);

    if (!checked) return null;
    pointer = checked;
  }

  let viewport: SyncPresenceViewport | undefined;

  if (parsed.viewport !== undefined) {
    const checked = readPresenceViewport(parsed.viewport);

    if (!checked) return null;
    viewport = checked;
  }

  let followPeerId: string | undefined;

  if (parsed.followPeerId !== undefined) {
    const checked = readPresenceFollowPeerId(parsed.followPeerId);

    if (!checked) return null;
    followPeerId = checked;
  }

  let recordSelection: SyncWireRecordSelection | undefined;

  if (parsed.recordSelection !== undefined) {
    const checked = readPresenceRecordSelection(parsed.recordSelection);

    if (!checked) return null;
    recordSelection = checked;
  }

  // Note: `reservation` is never read from inbound client `p:` frames.
  return {
    ...(followPeerId === undefined ? {} : { followPeerId }),
    ...(meta === undefined ? {} : { meta }),
    ...(pointer === undefined ? {} : { pointer }),
    ...(recordSelection === undefined ? {} : { recordSelection }),
    selection: cloneWireSelection(parsed.selection),
    version: parsed.version,
    ...(viewport === undefined ? {} : { viewport }),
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
            ...(peerState.followPeerId === undefined
              ? {}
              : { followPeerId: peerState.followPeerId }),
            ...(peerState.meta === undefined ? {} : { meta: peerState.meta }),
            peer: peerState.peer,
            ...(peerState.pointer === undefined
              ? {}
              : { pointer: peerState.pointer }),
            ...(peerState.recordSelection === undefined
              ? {}
              : { recordSelection: peerState.recordSelection }),
            ...(peerState.reservation === undefined
              ? {}
              : { reservation: peerState.reservation }),
            selection: peerState.selection,
            type: 'presence',
            version: peerState.version,
            ...(peerState.viewport === undefined
              ? {}
              : { viewport: peerState.viewport }),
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
