import {
  type Descendant,
  ElementApi,
  type NamedRootKey,
  type Path,
  type Point,
  PointApi,
  type Range,
  RangeApi,
  TextApi,
} from '../interfaces';
import type { AnyEditor as Editor } from '../interfaces/editor';
import { MAIN_ROOT_KEY } from '../internal/root-location';
import { getEditorRuntimeRoot } from './editor-runtime';
import { isFillElementId } from './element-id';
import { getCompiledEditorSchema } from './plugin-registry';
import type { CompiledEditorSchema } from './schema-compiler';

/** W3C Web Annotation `TextQuoteSelector` over a document's logical text/void stream (`\uFFFC` per void). */
export type TextQuoteSelector = Readonly<{
  exact: string;
  prefix?: string;
  suffix?: string;
}>;

/** Fast-path block-local UTF-16 offset hint for O(1) exact verification before scanning. */
export type TextQuoteEndpointHint = Readonly<{
  elementId: string;
  offset: number;
}>;

/** Optional structural endpoints pairing stable block IDs and offsets with a W3C `TextQuoteSelector`. */
export type TextQuoteHint = Readonly<{
  end?: TextQuoteEndpointHint;
  start: TextQuoteEndpointHint;
}>;

/**
 * Serializable, edit- and round-trip-resilient text anchor combining a W3C
 * `TextQuoteSelector` with an optional structural fast-path hint and root.
 */
export type TextQuoteAnchor = Readonly<{
  hint?: TextQuoteHint;
  quote: TextQuoteSelector;
  root?: NamedRootKey;
}>;

/** Minimal schema hooks for detached `TextQuoteAnchor` capture/relocation. */
export type TextQuoteNodesSchema = Readonly<{
  isInline?: (element: any) => boolean;
  isVoid?: (element: any) => boolean;
}>;

/** Options controlling detached `captureTextQuoteAnchorInNodes`. */
export type CaptureTextQuoteInNodesOptions = CaptureTextQuoteOptions &
  Readonly<{
    roots?: Readonly<Record<string, readonly Descendant[]>>;
    schema?: TextQuoteNodesSchema;
  }>;

/** Options controlling detached `relocateTextQuoteAnchorInNodes`. */
export type RelocateTextQuoteInNodesOptions = RelocateTextQuoteOptions &
  Readonly<{
    roots?: Readonly<Record<string, readonly Descendant[]>>;
    schema?: TextQuoteNodesSchema;
  }>;

/** Options controlling `captureTextQuoteAnchor`. */
export type CaptureTextQuoteOptions = Readonly<{
  /** UTF-16 prefix/suffix context characters captured around `exact`. Defaults to `32` (clamped `0..256`). */
  contextLength?: number;
}>;

/** Options controlling `relocateTextQuoteAnchor`. */
export type RelocateTextQuoteOptions = Readonly<{
  /**
   * Maximum code-point edit-distance ratio (`editDistance / exactCodePoints`)
   * accepted for fuzzy recovery. Set `0` to disable fuzzy recovery. Defaults to
   * `0.2` (clamped `0..0.4`).
   */
  maxErrorRatio?: number;
}>;

/** Discriminated relocation outcome for a `TextQuoteAnchor` or `TextQuoteSelector`. */
export type TextQuoteRelocation =
  | Readonly<{ range: Range; status: 'exact' }>
  | Readonly<{ distance: number; range: Range; status: 'fuzzy' }>
  | Readonly<{ status: 'orphaned' }>;

/**
 * Neutral serializable 2D offset pinning external spatial content (such as ink
 * or callouts) relative to a resilient text anchor.
 *
 * Canonical origin is the top-left of the resolved range's first fragment rect
 * (`relativeRects[0]`, falling back to `relativeRect`) in unscaled container
 * padding-box pixels. An orphaned `textAnchor` yields no origin.
 */
export type RelativeAnchorOffset = Readonly<{
  dx: number;
  dy: number;
  textAnchor: TextQuoteAnchor;
}>;

const VOID_SENTINEL = '\uFFFC';
const DEFAULT_CONTEXT_LENGTH = 32;
const MAX_CONTEXT_LENGTH = 256;
const DEFAULT_MAX_ERROR_RATIO = 0.2;
const MAX_ERROR_RATIO_CAP = 0.4;
const MAX_FUZZY_PATTERN_CODE_POINTS = 512;
const MIN_MEANINGFUL_FUZZY_CODE_POINTS = 2;
const SMALL_STREAM_CODE_POINT_THRESHOLD = 4096;
const MAX_CANDIDATE_WINDOWS = 128;
const MAX_POSTINGS_PER_NGRAM = 2048;
const MAX_DP_CELLS = 250_000;
const CONTEXT_SIMILARITY_CAP = 64;

const TOKEN_TEXT = 0;
const TOKEN_BLOCK_SEP = 1;

type StreamSegment = Readonly<{
  kind: 'text' | 'void';
  localEnd: number;
  localStart: number;
  path: Path;
  streamEnd: number;
  streamStart: number;
  voidTextPath?: Path;
}>;

type StreamBlock = Readonly<{
  elementId: string | null;
  kind: 'block' | 'void';
  path: Path;
  segments: readonly StreamSegment[];
  streamEnd: number;
  streamStart: number;
  text: string;
  voidTextPath?: Path;
}>;

type CodePointIndex = Readonly<{
  codePoints: Uint32Array;
  cpToUtf16: Int32Array;
  ngrams2?: Map<number, number[]>;
  ngrams3?: Map<string, number[]>;
}>;

type RootTextStream = {
  blocks: readonly StreamBlock[];
  blocksById: ReadonlyMap<string, readonly StreamBlock[]>;
  cpIndex?: CodePointIndex;
  text: string;
  tokenKinds: Uint8Array;
};

const STREAM_CACHE = new WeakMap<
  CompiledEditorSchema,
  WeakMap<readonly Descendant[], RootTextStream>
>();

const isPlainRecord = (value: unknown): value is Record<string, unknown> => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);

  return proto === Object.prototype || proto === null;
};

const INVALID_OWN_PROP = Symbol('invalid-own-prop');

const readOwnValue = (value: Record<string, unknown>, key: string): unknown => {
  const descriptor = Object.getOwnPropertyDescriptor(value, key);

  if (!descriptor) return undefined;
  if (!Object.hasOwn(descriptor, 'value') || !descriptor.enumerable) {
    return INVALID_OWN_PROP;
  }

  return descriptor.value;
};

const isHighSurrogate = (code: number) => code >= 0xd8_00 && code <= 0xdb_ff;
const isLowSurrogate = (code: number) => code >= 0xdc_00 && code <= 0xdf_ff;

const hasLoneSurrogate = (value: string): boolean => {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);

    if (isHighSurrogate(code)) {
      if (i + 1 >= value.length || !isLowSurrogate(value.charCodeAt(i + 1))) {
        return true;
      }
      i += 1;
    } else if (isLowSurrogate(code)) {
      return true;
    }
  }

  return false;
};

const isNonEmptyString = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0;

const isValidQuoteSelector = (value: unknown): value is TextQuoteSelector => {
  if (!isPlainRecord(value)) return false;

  for (const key of Reflect.ownKeys(value)) {
    if (key !== 'exact' && key !== 'prefix' && key !== 'suffix') return false;
  }

  const exact = readOwnValue(value, 'exact');

  if (!isNonEmptyString(exact) || hasLoneSurrogate(exact)) return false;

  if (Object.hasOwn(value, 'prefix')) {
    const prefix = readOwnValue(value, 'prefix');

    if (
      prefix === INVALID_OWN_PROP ||
      (prefix !== undefined &&
        (typeof prefix !== 'string' || hasLoneSurrogate(prefix)))
    ) {
      return false;
    }
  }

  if (Object.hasOwn(value, 'suffix')) {
    const suffix = readOwnValue(value, 'suffix');

    if (
      suffix === INVALID_OWN_PROP ||
      (suffix !== undefined &&
        (typeof suffix !== 'string' || hasLoneSurrogate(suffix)))
    ) {
      return false;
    }
  }

  return true;
};

const isValidEndpointHint = (
  value: unknown
): value is TextQuoteEndpointHint => {
  if (!isPlainRecord(value)) return false;

  const keys = Reflect.ownKeys(value);

  if (keys.length !== 2) return false;

  const elementId = readOwnValue(value, 'elementId');
  const offset = readOwnValue(value, 'offset');

  return (
    isNonEmptyString(elementId) &&
    !isFillElementId(elementId) &&
    typeof offset === 'number' &&
    Number.isSafeInteger(offset) &&
    offset >= 0
  );
};

const isValidHint = (value: unknown): value is TextQuoteHint => {
  if (!isPlainRecord(value)) return false;

  for (const key of Reflect.ownKeys(value)) {
    if (key !== 'start' && key !== 'end') return false;
  }

  if (!isValidEndpointHint(readOwnValue(value, 'start'))) return false;

  if (Object.hasOwn(value, 'end')) {
    const end = readOwnValue(value, 'end');

    if (
      end === INVALID_OWN_PROP ||
      (end !== undefined && !isValidEndpointHint(end))
    ) {
      return false;
    }
  }

  return true;
};

/** Validates whether `value` is a well-formed serializable `TextQuoteAnchor`. */
export const isTextQuoteAnchor = (value: unknown): value is TextQuoteAnchor => {
  if (!isPlainRecord(value)) return false;

  for (const key of Reflect.ownKeys(value)) {
    if (key !== 'quote' && key !== 'hint' && key !== 'root') return false;
  }

  if (!isValidQuoteSelector(readOwnValue(value, 'quote'))) return false;

  if (Object.hasOwn(value, 'hint')) {
    const hint = readOwnValue(value, 'hint');

    if (
      hint === INVALID_OWN_PROP ||
      (hint !== undefined && !isValidHint(hint))
    ) {
      return false;
    }
  }

  if (Object.hasOwn(value, 'root')) {
    const root = readOwnValue(value, 'root');

    if (
      root === INVALID_OWN_PROP ||
      (root !== undefined &&
        (!isNonEmptyString(root) || root === MAIN_ROOT_KEY))
    ) {
      return false;
    }
  }

  return true;
};

/** Validates whether `value` is a well-formed serializable `RelativeAnchorOffset`. */
export const isRelativeAnchorOffset = (
  value: unknown
): value is RelativeAnchorOffset => {
  if (!isPlainRecord(value)) return false;

  const keys = Reflect.ownKeys(value);

  if (keys.length !== 3) return false;

  const dx = readOwnValue(value, 'dx');
  const dy = readOwnValue(value, 'dy');
  const textAnchor = readOwnValue(value, 'textAnchor');

  return (
    typeof dx === 'number' &&
    Number.isFinite(dx) &&
    typeof dy === 'number' &&
    Number.isFinite(dy) &&
    isTextQuoteAnchor(textAnchor)
  );
};

const firstTextPathIn = (node: Descendant, path: Path): Path | undefined => {
  if (TextApi.isText(node)) return path;
  if (!ElementApi.isElement(node)) return undefined;

  for (let index = 0; index < node.children.length; index += 1) {
    const found = firstTextPathIn(node.children[index], [...path, index]);

    if (found) return found;
  }

  return undefined;
};

type StreamSchemaApi = Readonly<{
  isInline: (element: any) => boolean;
  isVoid: (element: any) => boolean;
}>;

const isLeafTextBlock = (
  schema: StreamSchemaApi,
  node: Descendant
): boolean => {
  if (!ElementApi.isElement(node)) return false;
  if (schema.isInline(node) || schema.isVoid(node)) return false;

  for (const child of node.children) {
    if (ElementApi.isElement(child) && !schema.isInline(child)) {
      return false;
    }
  }

  return true;
};

const buildRootTextStream = (
  children: readonly Descendant[],
  schema: StreamSchemaApi
): RootTextStream => {
  const blocks: StreamBlock[] = [];
  const blocksById = new Map<string, StreamBlock[]>();
  const textParts: string[] = [];
  const tokenParts: number[] = [];
  let cursor = 0;

  const pushSeparatorIfNeeded = () => {
    if (blocks.length === 0) return;
    textParts.push('\n');
    tokenParts.push(TOKEN_BLOCK_SEP);
    cursor += 1;
  };

  const registerBlock = (block: StreamBlock) => {
    blocks.push(block);
    if (block.elementId && !isFillElementId(block.elementId)) {
      let list = blocksById.get(block.elementId);

      if (!list) {
        list = [];
        blocksById.set(block.elementId, list);
      }
      list.push(block);
    }
  };

  const collectInlineSegments = (
    node: Descendant,
    path: Path,
    blockStart: number,
    segments: StreamSegment[],
    blockTextParts: string[]
  ) => {
    if (TextApi.isText(node)) {
      const len = node.text.length;
      const streamStart = cursor;
      const streamEnd = cursor + len;

      segments.push({
        kind: 'text',
        localEnd: streamEnd - blockStart,
        localStart: streamStart - blockStart,
        path,
        streamEnd,
        streamStart,
      });

      if (len > 0) {
        blockTextParts.push(node.text);
        textParts.push(node.text);
        for (let i = 0; i < len; i += 1) {
          tokenParts.push(TOKEN_TEXT);
        }
        cursor = streamEnd;
      }

      return;
    }

    if (!ElementApi.isElement(node)) return;

    if (schema.isVoid(node)) {
      const voidTextPath = firstTextPathIn(node, path);
      const streamStart = cursor;
      const streamEnd = cursor + 1;

      segments.push({
        kind: 'void',
        localEnd: streamEnd - blockStart,
        localStart: streamStart - blockStart,
        path,
        streamEnd,
        streamStart,
        voidTextPath,
      });
      blockTextParts.push(VOID_SENTINEL);
      textParts.push(VOID_SENTINEL);
      tokenParts.push(TOKEN_TEXT);
      cursor = streamEnd;

      return;
    }

    for (let index = 0; index < node.children.length; index += 1) {
      collectInlineSegments(
        node.children[index],
        [...path, index],
        blockStart,
        segments,
        blockTextParts
      );
    }
  };

  const visit = (nodes: readonly Descendant[], basePath: Path) => {
    for (let index = 0; index < nodes.length; index += 1) {
      const node = nodes[index];
      const path = [...basePath, index];

      if (!ElementApi.isElement(node)) continue;

      const elementId =
        typeof node.id === 'string' && node.id.length > 0 ? node.id : null;

      if (schema.isVoid(node) && !schema.isInline(node)) {
        pushSeparatorIfNeeded();
        const streamStart = cursor;
        const streamEnd = cursor + 1;
        const voidTextPath = firstTextPathIn(node, path);

        textParts.push(VOID_SENTINEL);
        tokenParts.push(TOKEN_TEXT);
        cursor = streamEnd;

        registerBlock({
          elementId,
          kind: 'void',
          path,
          segments: [
            {
              kind: 'void',
              localEnd: 1,
              localStart: 0,
              path,
              streamEnd,
              streamStart,
              voidTextPath,
            },
          ],
          streamEnd,
          streamStart,
          text: VOID_SENTINEL,
          voidTextPath,
        });
        continue;
      }

      if (isLeafTextBlock(schema, node)) {
        pushSeparatorIfNeeded();
        const streamStart = cursor;
        const segments: StreamSegment[] = [];
        const blockTextParts: string[] = [];

        for (
          let childIndex = 0;
          childIndex < node.children.length;
          childIndex += 1
        ) {
          collectInlineSegments(
            node.children[childIndex],
            [...path, childIndex],
            streamStart,
            segments,
            blockTextParts
          );
        }

        registerBlock({
          elementId,
          kind: 'block',
          path,
          segments,
          streamEnd: cursor,
          streamStart,
          text: blockTextParts.join(''),
        });
        continue;
      }

      visit(node.children, path);
    }
  };

  visit(children, []);

  return {
    blocks,
    blocksById,
    text: textParts.join(''),
    tokenKinds: Uint8Array.from(tokenParts),
  };
};

const getRootTextStream = (
  children: readonly Descendant[],
  compiledSchema: CompiledEditorSchema,
  schemaApi: StreamSchemaApi
): RootTextStream => {
  if (!Object.isFrozen(children)) {
    return buildRootTextStream(children, schemaApi);
  }

  let byChildren = STREAM_CACHE.get(compiledSchema);

  if (!byChildren) {
    byChildren = new WeakMap();
    STREAM_CACHE.set(compiledSchema, byChildren);
  }

  let cached = byChildren.get(children);

  if (!cached) {
    cached = buildRootTextStream(children, schemaApi);
    byChildren.set(children, cached);
  }

  return cached;
};

const pathsEqual = (left: Path, right: Path): boolean => {
  if (left.length !== right.length) return false;

  for (let i = 0; i < left.length; i += 1) {
    if (left[i] !== right[i]) return false;
  }

  return true;
};

const isPathAncestorOrSelf = (ancestor: Path, path: Path): boolean => {
  if (ancestor.length > path.length) return false;

  for (let i = 0; i < ancestor.length; i += 1) {
    if (ancestor[i] !== path[i]) return false;
  }

  return true;
};

const encodePointInStream = (
  stream: RootTextStream,
  point: Point,
  side: 'start' | 'end'
): Readonly<{
  block: StreamBlock;
  localOffset: number;
  streamOffset: number;
}> | null => {
  for (const block of stream.blocks) {
    if (!isPathAncestorOrSelf(block.path, point.path)) continue;

    if (block.kind === 'void') {
      if (block.voidTextPath && pathsEqual(block.voidTextPath, point.path)) {
        const localOffset = side === 'start' ? 0 : 1;

        return {
          block,
          localOffset,
          streamOffset: block.streamStart + localOffset,
        };
      }

      return null;
    }

    for (const seg of block.segments) {
      if (seg.kind === 'text' && pathsEqual(seg.path, point.path)) {
        const clamped = Math.max(
          0,
          Math.min(point.offset, seg.streamEnd - seg.streamStart)
        );
        const streamOffset = seg.streamStart + clamped;

        return {
          block,
          localOffset: streamOffset - block.streamStart,
          streamOffset,
        };
      }

      if (
        seg.kind === 'void' &&
        seg.voidTextPath &&
        pathsEqual(seg.voidTextPath, point.path)
      ) {
        const streamOffset = side === 'start' ? seg.streamStart : seg.streamEnd;

        return {
          block,
          localOffset: streamOffset - block.streamStart,
          streamOffset,
        };
      }
    }
  }

  return null;
};

const findBlockIndexAt = (
  blocks: readonly StreamBlock[],
  offset: number,
  side: 'start' | 'end'
): number => {
  if (blocks.length === 0) return -1;

  let low = 0;
  let high = blocks.length - 1;

  while (low <= high) {
    const mid = (low + high) >>> 1;
    const block = blocks[mid];

    if (offset < block.streamStart) {
      high = mid - 1;
    } else if (offset > block.streamEnd) {
      low = mid + 1;
    } else {
      return mid;
    }
  }

  if (side === 'start') {
    return low < blocks.length ? low : blocks.length - 1;
  }

  return Math.max(high, 0);
};

const pointFromBlockOffset = (
  block: StreamBlock,
  streamOffset: number,
  side: 'start' | 'end',
  root: NamedRootKey | undefined
): Point | null => {
  const makePoint = (path: Path, offset: number): Point =>
    root === undefined
      ? { offset, path: [...path] }
      : { offset, path: [...path], root };

  if (block.kind === 'void') {
    return block.voidTextPath ? makePoint(block.voidTextPath, 0) : null;
  }

  if (block.segments.length === 0) return null;

  const clamped = Math.max(
    block.streamStart,
    Math.min(streamOffset, block.streamEnd)
  );

  for (let i = 0; i < block.segments.length; i += 1) {
    const seg = block.segments[i];

    if (clamped < seg.streamStart) continue;

    if (seg.kind === 'text') {
      if (clamped < seg.streamEnd) {
        return makePoint(seg.path, clamped - seg.streamStart);
      }
      if (clamped === seg.streamEnd) {
        if (side === 'end' || i === block.segments.length - 1) {
          return makePoint(seg.path, clamped - seg.streamStart);
        }
        const nextSeg = block.segments[i + 1];

        if (nextSeg.kind === 'text') {
          return makePoint(nextSeg.path, 0);
        }

        return makePoint(seg.path, clamped - seg.streamStart);
      }
    } else if (seg.kind === 'void') {
      if (clamped === seg.streamStart) {
        if (i > 0 && block.segments[i - 1].kind === 'text') {
          const prev = block.segments[i - 1];

          return makePoint(prev.path, prev.streamEnd - prev.streamStart);
        }
        if (seg.voidTextPath) return makePoint(seg.voidTextPath, 0);
      } else if (clamped === seg.streamEnd) {
        if (
          i + 1 < block.segments.length &&
          block.segments[i + 1].kind === 'text'
        ) {
          const next = block.segments[i + 1];

          return makePoint(next.path, 0);
        }
        if (seg.voidTextPath) return makePoint(seg.voidTextPath, 0);
      }
    }
  }

  const fallback = side === 'start' ? block.segments[0] : block.segments.at(-1);

  if (!fallback) return null;

  if (fallback.kind === 'text') {
    return makePoint(
      fallback.path,
      side === 'start' ? 0 : fallback.streamEnd - fallback.streamStart
    );
  }

  return fallback.voidTextPath ? makePoint(fallback.voidTextPath, 0) : null;
};

const snapStartOffset = (
  stream: RootTextStream,
  start: number,
  end: number
): number => {
  let at = start;

  while (at < end && stream.tokenKinds[at] === TOKEN_BLOCK_SEP) {
    at += 1;
  }

  if (
    at > 0 &&
    at < stream.text.length &&
    isLowSurrogate(stream.text.charCodeAt(at)) &&
    isHighSurrogate(stream.text.charCodeAt(at - 1))
  ) {
    at -= 1;
  }

  return at;
};

const snapEndOffset = (
  stream: RootTextStream,
  start: number,
  end: number
): number => {
  let at = end;

  while (at > start && stream.tokenKinds[at - 1] === TOKEN_BLOCK_SEP) {
    at -= 1;
  }

  if (
    at > 0 &&
    at < stream.text.length &&
    isLowSurrogate(stream.text.charCodeAt(at)) &&
    isHighSurrogate(stream.text.charCodeAt(at - 1))
  ) {
    at += 1;
  }

  return at;
};

const decodeStreamSpanToRange = (
  stream: RootTextStream,
  rawStart: number,
  rawEnd: number,
  root: NamedRootKey | undefined
): Range | null => {
  const start = snapStartOffset(stream, rawStart, rawEnd);
  const end = snapEndOffset(stream, start, rawEnd);

  if (end <= start) return null;

  const startBlockIdx = findBlockIndexAt(stream.blocks, start, 'start');
  const endBlockIdx = findBlockIndexAt(stream.blocks, end, 'end');

  if (startBlockIdx < 0 || endBlockIdx < 0) return null;

  const startPoint = pointFromBlockOffset(
    stream.blocks[startBlockIdx],
    start,
    'start',
    root
  );
  let endPoint = pointFromBlockOffset(
    stream.blocks[endBlockIdx],
    end,
    'end',
    root
  );

  // A selection covering a single block void starts at the void's empty child
  // and ends at the start of the following block.
  if (
    startPoint &&
    endPoint &&
    startBlockIdx === endBlockIdx &&
    stream.blocks[endBlockIdx].kind === 'void' &&
    PointApi.compare(startPoint, endPoint) >= 0 &&
    endBlockIdx + 1 < stream.blocks.length
  ) {
    const nextBlock = stream.blocks[endBlockIdx + 1];

    endPoint = pointFromBlockOffset(
      nextBlock,
      nextBlock.streamStart,
      'start',
      root
    );
  }

  if (!startPoint || !endPoint) return null;
  if (PointApi.compare(startPoint, endPoint) >= 0) return null;

  return { anchor: startPoint, focus: endPoint };
};

const slicePrefixSafe = (
  text: string,
  start: number,
  contextLength: number
): string => {
  if (contextLength <= 0 || start <= 0) return '';

  let from = Math.max(0, start - contextLength);

  if (
    from > 0 &&
    from < text.length &&
    isLowSurrogate(text.charCodeAt(from)) &&
    isHighSurrogate(text.charCodeAt(from - 1))
  ) {
    from += 1;
  }

  return from < start ? text.slice(from, start) : '';
};

const sliceSuffixSafe = (
  text: string,
  end: number,
  contextLength: number
): string => {
  if (contextLength <= 0 || end >= text.length) return '';

  let to = Math.min(text.length, end + contextLength);

  if (
    to > end &&
    to < text.length &&
    isLowSurrogate(text.charCodeAt(to)) &&
    isHighSurrogate(text.charCodeAt(to - 1))
  ) {
    to -= 1;
  }

  return to > end ? text.slice(end, to) : '';
};

const toCodePoints = (
  text: string
): Readonly<{ codePoints: Uint32Array; cpToUtf16: Int32Array }> => {
  const cps: number[] = [];
  const offsets: number[] = [];

  for (let i = 0; i < text.length;) {
    const cp = text.codePointAt(i) ?? 0;

    cps.push(cp);
    offsets.push(i);
    i += cp > 0xff_ff ? 2 : 1;
  }

  offsets.push(text.length);

  return {
    codePoints: Uint32Array.from(cps),
    cpToUtf16: Int32Array.from(offsets),
  };
};

const getCodePointIndex = (stream: RootTextStream): CodePointIndex => {
  if (!stream.cpIndex) {
    const { codePoints, cpToUtf16 } = toCodePoints(stream.text);

    stream.cpIndex = { codePoints, cpToUtf16 };
  }

  return stream.cpIndex;
};

const getTrigramIndex = (cpIndex: CodePointIndex): Map<string, number[]> => {
  if (cpIndex.ngrams3) return cpIndex.ngrams3;

  const map = new Map<string, number[]>();
  const { codePoints } = cpIndex;
  const limit = codePoints.length - 2;

  for (let i = 0; i < limit; i += 1) {
    const key = `${codePoints[i]},${codePoints[i + 1]},${codePoints[i + 2]}`;
    let list = map.get(key);

    if (!list) {
      list = [];
      map.set(key, list);
    }
    // Retain one sentinel entry past MAX_POSTINGS_PER_NGRAM so candidate
    // seeding detects posting-list truncation and fails closed.
    if (list.length <= MAX_POSTINGS_PER_NGRAM) {
      list.push(i);
    }
  }

  (cpIndex as { ngrams3?: Map<string, number[]> }).ngrams3 = map;

  return map;
};

const getBigramIndex = (cpIndex: CodePointIndex): Map<number, number[]> => {
  if (cpIndex.ngrams2) return cpIndex.ngrams2;

  const map = new Map<number, number[]>();
  const { codePoints } = cpIndex;
  const limit = codePoints.length - 1;

  for (let i = 0; i < limit; i += 1) {
    const key = codePoints[i] * 0x11_00_00 + codePoints[i + 1];
    let list = map.get(key);

    if (!list) {
      list = [];
      map.set(key, list);
    }
    // Retain one sentinel entry past MAX_POSTINGS_PER_NGRAM so candidate
    // seeding detects posting-list truncation and fails closed.
    if (list.length <= MAX_POSTINGS_PER_NGRAM) {
      list.push(i);
    }
  }

  (cpIndex as { ngrams2?: Map<number, number[]> }).ngrams2 = map;

  return map;
};

const levenshteinBounded = (
  a: Uint32Array,
  b: Uint32Array,
  maxDist: number
): number => {
  const n = a.length;
  const m = b.length;

  if (Math.abs(n - m) > maxDist) return maxDist + 1;
  if (n === 0) return m;
  if (m === 0) return n;

  let prev = new Int32Array(m + 1);
  let curr = new Int32Array(m + 1);

  for (let j = 0; j <= m; j += 1) prev[j] = j;

  for (let i = 1; i <= n; i += 1) {
    const low = Math.max(1, i - maxDist);
    const high = Math.min(m, i + maxDist);

    curr[0] = i;
    if (low > 1) curr[low - 1] = maxDist + 1;

    let rowMin = maxDist + 1;
    const ai = a[i - 1];

    for (let j = low; j <= high; j += 1) {
      const cost = ai === b[j - 1] ? 0 : 1;
      const del = prev[j] + 1;
      const ins = curr[j - 1] + 1;
      const sub = prev[j - 1] + cost;
      const val = del < ins ? (del < sub ? del : sub) : ins < sub ? ins : sub;

      curr[j] = val;
      if (val < rowMin) rowMin = val;
    }

    if (high < m) curr[high + 1] = maxDist + 1;
    if (rowMin > maxDist) return maxDist + 1;

    const tmp = prev;

    prev = curr;
    curr = tmp;
  }

  return prev[m];
};

const contextSideSimilarity = (
  expected: string,
  actual: string,
  fromRight: boolean
): number => {
  if (expected.length === 0) return 0;

  const trimmedExpected = fromRight
    ? expected.slice(-CONTEXT_SIMILARITY_CAP)
    : expected.slice(0, CONTEXT_SIMILARITY_CAP);
  const trimmedActual = fromRight
    ? actual.slice(-trimmedExpected.length)
    : actual.slice(0, trimmedExpected.length);

  if (trimmedActual === trimmedExpected) return 1;
  if (trimmedActual.length === 0) return 0;

  // Count immediate touching exact matches first so adjacent exact context beats shifted text.
  let exactTouch = 0;
  const minLen = Math.min(trimmedExpected.length, trimmedActual.length);

  if (fromRight) {
    while (
      exactTouch < minLen &&
      trimmedExpected.charCodeAt(trimmedExpected.length - 1 - exactTouch) ===
        trimmedActual.charCodeAt(trimmedActual.length - 1 - exactTouch)
    ) {
      exactTouch += 1;
    }
  } else {
    while (
      exactTouch < minLen &&
      trimmedExpected.charCodeAt(exactTouch) ===
        trimmedActual.charCodeAt(exactTouch)
    ) {
      exactTouch += 1;
    }
  }

  const expCps = toCodePoints(trimmedExpected).codePoints;
  const actCps = toCodePoints(trimmedActual).codePoints;
  const maxLen = Math.max(expCps.length, actCps.length);
  const maxEdit = Math.ceil(maxLen * 0.75);
  const dist = levenshteinBounded(expCps, actCps, maxEdit);
  const editSim = dist <= maxEdit ? Math.max(0, 1 - dist / maxLen) : 0;
  const touchSim = exactTouch / trimmedExpected.length;

  return 0.65 * editSim + 0.35 * touchSim;
};

const scoreContext = (
  streamText: string,
  start: number,
  end: number,
  prefix: string | undefined,
  suffix: string | undefined
): Readonly<{ hasContext: boolean; score: number }> => {
  const hasPrefix = Boolean(prefix && prefix.length > 0);
  const hasSuffix = Boolean(suffix && suffix.length > 0);

  if (!hasPrefix && !hasSuffix) {
    return { hasContext: false, score: 0 };
  }

  let total = 0;
  let weight = 0;

  if (hasPrefix && prefix) {
    const actualPrefix = streamText.slice(
      Math.max(0, start - Math.min(prefix.length, CONTEXT_SIMILARITY_CAP)),
      start
    );

    total += contextSideSimilarity(prefix, actualPrefix, true) * prefix.length;
    weight += prefix.length;
  }

  if (hasSuffix && suffix) {
    const actualSuffix = streamText.slice(
      end,
      Math.min(
        streamText.length,
        end + Math.min(suffix.length, CONTEXT_SIMILARITY_CAP)
      )
    );

    total += contextSideSimilarity(suffix, actualSuffix, false) * suffix.length;
    weight += suffix.length;
  }

  return { hasContext: true, score: weight > 0 ? total / weight : 0 };
};

const findExactOccurrences = (
  haystack: string,
  needle: string,
  from: number,
  to: number
): number[] => {
  const hits: number[] = [];
  let cursor = from;
  const maxStart = to - needle.length;

  while (cursor <= maxStart) {
    const found = haystack.indexOf(needle, cursor);

    if (found === -1 || found > maxStart) break;
    hits.push(found);
    cursor = found + 1;
  }

  return hits;
};

const countMeaningfulCodePoints = (cps: Uint32Array): number => {
  let count = 0;

  for (const cp of cps) {
    if (
      cp !== 0xff_fc &&
      cp !== 0x20 &&
      cp !== 0x09 &&
      cp !== 0x0a &&
      cp !== 0x0d &&
      cp !== 0xa0
    ) {
      count += 1;
    }
  }

  return count;
};

type FuzzyWindowMatch = Readonly<{
  cpEnd: number;
  cpStart: number;
  distance: number;
}>;

/**
 * Semi-global approximate substring search over `textCps[winStart..winEnd)` for
 * `patternCps` with edit distance `<= maxDist`.
 *
 * Uses 32-bit Myers bit-parallel scan for `m <= 32` and Ukkonen active-row
 * semi-global DP for `m > 32`, followed by reverse DP start refinement and
 * overlap-only cluster deduplication (keeping disjoint ties distinct).
 */
const searchFuzzyWindow = (
  textCps: Uint32Array,
  winStart: number,
  winEnd: number,
  patternCps: Uint32Array,
  maxDist: number,
  dpBudget: { remaining: number }
): FuzzyWindowMatch[] => {
  const m = patternCps.length;
  const wLen = winEnd - winStart;

  if (m === 0 || wLen <= 0) return [];

  const endHits: Array<{ cpEnd: number; distance: number }> = [];

  if (m <= 32) {
    if (wLen > dpBudget.remaining) {
      dpBudget.remaining = -1;

      return [];
    }
    dpBudget.remaining -= wLen;

    const peq = new Map<number, number>();

    for (let i = 0; i < m; i += 1) {
      const cp = patternCps[i];

      peq.set(cp, ((peq.get(cp) ?? 0) | (1 << i)) >>> 0);
    }

    let pv = 0xff_ff_ff_ff;
    let mv = 0;
    let score = m;
    const lastBit = (1 << (m - 1)) >>> 0;

    for (let idx = winStart; idx < winEnd; idx += 1) {
      const eq = peq.get(textCps[idx]) ?? 0;
      const xv = (eq | mv) >>> 0;
      const xh = ((((eq & pv) + pv) ^ pv) | eq) >>> 0;
      let ph = (mv | ~(xh | pv)) >>> 0;
      let mh = (pv & xh) >>> 0;

      if ((ph & lastBit) !== 0) score += 1;
      else if ((mh & lastBit) !== 0) score -= 1;

      ph = (ph << 1) >>> 0;
      mh = (mh << 1) >>> 0;
      pv = (mh | ~(xv | ph)) >>> 0;
      mv = (ph & xv) >>> 0;

      if (score <= maxDist) {
        endHits.push({ cpEnd: idx + 1, distance: score });
      }
    }
  } else {
    let prev = new Int32Array(m + 1);
    let curr = new Int32Array(m + 1);

    for (let i = 0; i <= m; i += 1) prev[i] = i;

    let activeLimit = Math.min(m, maxDist + 1);

    for (let idx = winStart; idx < winEnd; idx += 1) {
      const tc = textCps[idx];
      const upper = Math.min(m, activeLimit + 1);

      dpBudget.remaining -= upper;
      if (dpBudget.remaining < 0) return [];

      curr[0] = 0;
      let nextActive = 0;

      for (let i = 1; i <= upper; i += 1) {
        const cost = tc === patternCps[i - 1] ? 0 : 1;
        const del = i <= activeLimit ? prev[i] + 1 : maxDist + 2;
        const ins = curr[i - 1] + 1;
        const sub = prev[i - 1] + cost;
        const val = del < ins ? (del < sub ? del : sub) : ins < sub ? ins : sub;

        curr[i] = val;
        if (val <= maxDist) nextActive = i;
      }

      if (upper === m && curr[m] <= maxDist) {
        endHits.push({ cpEnd: idx + 1, distance: curr[m] });
      }

      activeLimit = nextActive;
      const tmp = prev;

      prev = curr;
      curr = tmp;
    }
  }

  if (endHits.length === 0) return [];

  // Group adjacent end positions within the same local run, retaining all
  // endpoints tied at the cluster's minimum distance so downstream context
  // scoring can distinguish boundary substitutions (e.g. `abcd` vs `abcdX`).
  const reducedHits: Array<{ cpEnd: number; distance: number }> = [];
  let clusterStart = 0;

  while (clusterStart < endHits.length) {
    let clusterEnd = clusterStart + 1;
    let minDist = endHits[clusterStart].distance;

    while (
      clusterEnd < endHits.length &&
      endHits[clusterEnd].cpEnd - endHits[clusterEnd - 1].cpEnd <= 1
    ) {
      if (endHits[clusterEnd].distance < minDist) {
        minDist = endHits[clusterEnd].distance;
      }
      clusterEnd += 1;
    }

    let kept = 0;

    for (let k = clusterStart; k < clusterEnd && kept < 8; k += 1) {
      if (endHits[k].distance === minDist) {
        reducedHits.push(endHits[k]);
        kept += 1;
      }
    }
    clusterStart = clusterEnd;
  }

  // Refine exact start(s) for each candidate via reverse DP on [cpEnd - m - maxDist, cpEnd),
  // retaining all equal-minimum-distance starts so boundary substitutions keep full context.
  const rawMatches: FuzzyWindowMatch[] = [];

  for (const hit of reducedHits) {
    const sliceStart = Math.max(winStart, hit.cpEnd - m - maxDist);
    const sliceLen = hit.cpEnd - sliceStart;

    if (sliceLen <= 0) continue;

    dpBudget.remaining -= sliceLen * m;
    if (dpBudget.remaining < 0) return [];

    let prev = new Int32Array(m + 1);
    let curr = new Int32Array(m + 1);

    for (let i = 0; i <= m; i += 1) prev[i] = i;

    let bestDist = hit.distance + 1;
    const bestStarts: number[] = [];

    for (let step = 1; step <= sliceLen; step += 1) {
      const tc = textCps[hit.cpEnd - step];

      curr[0] = 0;
      for (let i = 1; i <= m; i += 1) {
        const pc = patternCps[m - i];
        const cost = tc === pc ? 0 : 1;
        const del = prev[i] + 1;
        const ins = curr[i - 1] + 1;
        const sub = prev[i - 1] + cost;

        curr[i] = del < ins ? (del < sub ? del : sub) : ins < sub ? ins : sub;
      }

      const d = curr[m];

      if (d <= hit.distance) {
        const candidateStart = hit.cpEnd - step;

        if (d < bestDist) {
          bestDist = d;
          bestStarts.length = 0;
          bestStarts.push(candidateStart);
        } else if (d === bestDist && bestStarts.length < 4) {
          bestStarts.push(candidateStart);
        }
      }

      const tmp = prev;

      prev = curr;
      curr = tmp;
    }

    if (bestDist > 0 && bestDist <= maxDist) {
      for (const cpStart of bestStarts) {
        if (cpStart < hit.cpEnd) {
          rawMatches.push({
            cpEnd: hit.cpEnd,
            cpStart,
            distance: bestDist,
          });
        }
      }
    }
  }

  return rawMatches;
};

const collectCandidateWindows = (
  cpIndex: CodePointIndex,
  patternCps: Uint32Array,
  maxDist: number
): ReadonlyArray<readonly [number, number]> | null => {
  const totalCps = cpIndex.codePoints.length;
  const m = patternCps.length;

  if (totalCps <= SMALL_STREAM_CODE_POINT_THRESHOLD) {
    return [[0, totalCps]];
  }

  const rawWindows: Array<[number, number]> = [];
  const seedCount = maxDist + 1;
  const slotSize = Math.floor(m / seedCount);

  if (slotSize >= 3) {
    // Pigeonhole over `maxDist + 1` disjoint slots, choosing the rarest trigram
    // inside each slot so common prose trigrams never starve candidate budgets.
    const trigrams = getTrigramIndex(cpIndex);

    for (let s = 0; s < seedCount; s += 1) {
      const slotStart = s * slotSize;
      const slotEnd = s === seedCount - 1 ? m : (s + 1) * slotSize;
      let bestHits: number[] | undefined;
      let bestOffset = slotStart;
      let bestCount = Number.POSITIVE_INFINITY;

      for (let off = slotStart; off + 3 <= slotEnd; off += 1) {
        const key = `${patternCps[off]},${patternCps[off + 1]},${patternCps[off + 2]}`;
        const hits = trigrams.get(key);
        const count = hits ? hits.length : 0;

        if (count < bestCount) {
          bestCount = count;
          bestHits = hits;
          bestOffset = off;
          if (count === 0) break;
        }
      }

      if (!bestHits || bestHits.length === 0) continue;
      if (bestHits.length > MAX_POSTINGS_PER_NGRAM) return null;
      for (const pos of bestHits) {
        const start = Math.max(0, pos - bestOffset - maxDist - 4);
        const end = Math.min(totalCps, start + m + maxDist * 2 + 8);

        rawWindows.push([start, end]);
        if (rawWindows.length > MAX_CANDIDATE_WINDOWS * 8) return null;
      }
    }
  } else if (slotSize >= 2) {
    const bigrams = getBigramIndex(cpIndex);

    for (let s = 0; s < seedCount; s += 1) {
      const slotStart = s * slotSize;
      const slotEnd = s === seedCount - 1 ? m : (s + 1) * slotSize;
      let bestHits: number[] | undefined;
      let bestOffset = slotStart;
      let bestCount = Number.POSITIVE_INFINITY;

      for (let off = slotStart; off + 2 <= slotEnd; off += 1) {
        const key = patternCps[off] * 0x11_00_00 + patternCps[off + 1];
        const hits = bigrams.get(key);
        const count = hits ? hits.length : 0;

        if (count < bestCount) {
          bestCount = count;
          bestHits = hits;
          bestOffset = off;
          if (count === 0) break;
        }
      }

      if (!bestHits || bestHits.length === 0) continue;
      if (bestHits.length > MAX_POSTINGS_PER_NGRAM) return null;
      for (const pos of bestHits) {
        const start = Math.max(0, pos - bestOffset - maxDist - 4);
        const end = Math.min(totalCps, start + m + maxDist * 2 + 8);

        rawWindows.push([start, end]);
        if (rawWindows.length > MAX_CANDIDATE_WINDOWS * 8) return null;
      }
    }
  } else {
    // Very short patterns where `m < 2 * (maxDist + 1)` (e.g. `abc` with 1 typo):
    // pigeonhole guarantees at least one of the `maxDist + 1` code points survives intact.
    const { codePoints } = cpIndex;
    const seedChars = new Map<number, number>();

    for (let off = 0; off < Math.min(m, seedCount); off += 1) {
      const cp = patternCps[off];

      if (!seedChars.has(cp)) seedChars.set(cp, off);
    }
    for (let pos = 0; pos < totalCps; pos += 1) {
      const off = seedChars.get(codePoints[pos]);

      if (off === undefined) continue;
      const start = Math.max(0, pos - off - maxDist - 2);
      const end = Math.min(totalCps, start + m + maxDist * 2 + 4);

      rawWindows.push([start, end]);
      if (rawWindows.length > MAX_CANDIDATE_WINDOWS * 8) return null;
    }
  }

  if (rawWindows.length === 0) return [];

  rawWindows.sort((a, b) => a[0] - b[0]);

  const merged: Array<[number, number]> = [];

  for (const [start, end] of rawWindows) {
    const last = merged.at(-1);

    if (last && start <= last[1]) {
      if (end > last[1]) last[1] = end;
    } else {
      merged.push([start, end]);
    }
  }

  // Fail closed on candidate budget exhaustion
  if (merged.length > MAX_CANDIDATE_WINDOWS) {
    return null;
  }

  return merged;
};

const readScopedRootChildren = (
  editor: Editor,
  requestedRoot: NamedRootKey | undefined
): Readonly<{
  children: readonly Descendant[];
  compiledSchema: CompiledEditorSchema;
  outputRoot: NamedRootKey | undefined;
  schemaApi: StreamSchemaApi;
}> | null => {
  const viewRoot = getEditorRuntimeRoot(editor);

  if (viewRoot !== MAIN_ROOT_KEY) {
    if (requestedRoot !== undefined && requestedRoot !== viewRoot) {
      return null;
    }

    return editor.read((state) => ({
      children: state.children() as readonly Descendant[],
      compiledSchema: getCompiledEditorSchema(editor),
      outputRoot: viewRoot,
      schemaApi: state.schema,
    }));
  }

  if (requestedRoot === undefined) {
    return editor.read((state) => ({
      children: state.children() as readonly Descendant[],
      compiledSchema: getCompiledEditorSchema(editor),
      outputRoot: undefined,
      schemaApi: state.schema,
    }));
  }

  if (requestedRoot === (MAIN_ROOT_KEY as string)) return null;

  return editor.read((state) => {
    const hasNamedRoot = state
      .roots()
      .some((entry) => entry.root === requestedRoot);

    if (!hasNamedRoot) return null;

    return {
      children: state.root(requestedRoot) as readonly Descendant[],
      compiledSchema: getCompiledEditorSchema(editor),
      outputRoot: requestedRoot,
      schemaApi: state.schema,
    };
  });
};

const DEFAULT_DETACHED_SCHEMA: StreamSchemaApi = Object.freeze({
  isInline: () => false,
  isVoid: () => false,
});

const toStreamSchemaApi = (
  schema: TextQuoteNodesSchema | undefined
): StreamSchemaApi => {
  if (!schema) return DEFAULT_DETACHED_SCHEMA;

  return {
    isInline: schema.isInline ?? DEFAULT_DETACHED_SCHEMA.isInline,
    isVoid: schema.isVoid ?? DEFAULT_DETACHED_SCHEMA.isVoid,
  };
};

const captureTextQuoteAnchorInStream = (
  stream: RootTextStream,
  range: Range,
  outputRoot: NamedRootKey | undefined,
  options?: CaptureTextQuoteOptions
): TextQuoteAnchor | null => {
  const [startPoint, endPoint] = RangeApi.edges(range);
  const encodedStart = encodePointInStream(stream, startPoint, 'start');
  const encodedEnd = encodePointInStream(stream, endPoint, 'end');

  if (!encodedStart || !encodedEnd) return null;
  if (encodedEnd.streamOffset <= encodedStart.streamOffset) return null;

  const streamStart = snapStartOffset(
    stream,
    encodedStart.streamOffset,
    encodedEnd.streamOffset
  );
  const streamEnd = snapEndOffset(stream, streamStart, encodedEnd.streamOffset);

  if (streamEnd <= streamStart) return null;

  const exact = stream.text.slice(streamStart, streamEnd);

  if (exact.length === 0 || hasLoneSurrogate(exact)) return null;

  const rawContextLength = options?.contextLength ?? DEFAULT_CONTEXT_LENGTH;
  const contextLength = Number.isFinite(rawContextLength)
    ? Math.max(0, Math.min(MAX_CONTEXT_LENGTH, Math.floor(rawContextLength)))
    : DEFAULT_CONTEXT_LENGTH;

  const prefix = slicePrefixSafe(stream.text, streamStart, contextLength);
  const suffix = sliceSuffixSafe(stream.text, streamEnd, contextLength);

  const quote: TextQuoteSelector = Object.freeze({
    exact,
    ...(prefix.length > 0 ? { prefix } : {}),
    ...(suffix.length > 0 ? { suffix } : {}),
  });

  let hint: TextQuoteHint | undefined;
  const snappedStartIdx = findBlockIndexAt(stream.blocks, streamStart, 'start');
  const snappedEndIdx = findBlockIndexAt(stream.blocks, streamEnd, 'end');
  const snappedStartBlock =
    snappedStartIdx >= 0 ? stream.blocks[snappedStartIdx] : null;
  const snappedEndBlock =
    snappedEndIdx >= 0 ? stream.blocks[snappedEndIdx] : null;
  const startId = snappedStartBlock?.elementId ?? null;

  if (snappedStartBlock && startId && !isFillElementId(startId)) {
    const startHint: TextQuoteEndpointHint = Object.freeze({
      elementId: startId,
      offset: Math.max(0, streamStart - snappedStartBlock.streamStart),
    });
    const endId = snappedEndBlock?.elementId ?? null;

    hint = Object.freeze({
      start: startHint,
      ...(snappedEndBlock && endId && !isFillElementId(endId)
        ? {
            end: Object.freeze({
              elementId: endId,
              offset: Math.max(0, streamEnd - snappedEndBlock.streamStart),
            }),
          }
        : {}),
    });
  }

  return Object.freeze({
    ...(hint ? { hint } : {}),
    quote,
    ...(outputRoot !== undefined ? { root: outputRoot } : {}),
  });
};

/**
 * Capture a serializable `TextQuoteAnchor` directly against detached document
 * nodes without requiring a live `Editor`.
 */
export const captureTextQuoteAnchorInNodes = (
  nodes: readonly Descendant[],
  range: Range,
  options?: CaptureTextQuoteInNodesOptions
): TextQuoteAnchor | null => {
  if (
    !Array.isArray(nodes) ||
    !RangeApi.isRange(range) ||
    RangeApi.isCollapsed(range)
  ) {
    return null;
  }

  const anchorRoot = range.anchor.root;
  const focusRoot = range.focus.root;

  if (
    anchorRoot !== undefined &&
    focusRoot !== undefined &&
    anchorRoot !== focusRoot
  ) {
    return null;
  }

  const explicitRoot = anchorRoot ?? focusRoot;

  if (explicitRoot === (MAIN_ROOT_KEY as string)) return null;

  const targetNodes =
    explicitRoot === undefined
      ? nodes
      : options?.roots && Object.hasOwn(options.roots, explicitRoot)
        ? options.roots[explicitRoot]
        : undefined;

  if (!targetNodes) return null;

  const stream = buildRootTextStream(
    targetNodes,
    toStreamSchemaApi(options?.schema)
  );

  return captureTextQuoteAnchorInStream(stream, range, explicitRoot, options);
};

/**
 * Capture serializable `TextQuoteAnchor`s for multiple ranges against detached
 * document nodes while building the underlying `#22` `RootTextStream` once.
 */
export const captureTextQuoteAnchorsInNodes = (
  nodes: readonly Descendant[],
  ranges: ReadonlyArray<Range | null | undefined>,
  options?: CaptureTextQuoteInNodesOptions & Readonly<{ root?: NamedRootKey }>
): ReadonlyArray<TextQuoteAnchor | null> => {
  if (!Array.isArray(nodes) || !Array.isArray(ranges) || ranges.length === 0) {
    return Object.freeze([]);
  }

  const explicitRoot = options?.root;

  if (explicitRoot === (MAIN_ROOT_KEY as string)) {
    return Object.freeze(ranges.map(() => null));
  }

  const targetNodes =
    explicitRoot === undefined
      ? nodes
      : options?.roots && Object.hasOwn(options.roots, explicitRoot)
        ? options.roots[explicitRoot]
        : undefined;

  if (!targetNodes) {
    return Object.freeze(ranges.map(() => null));
  }

  const stream = buildRootTextStream(
    targetNodes,
    toStreamSchemaApi(options?.schema)
  );

  const results = new Array<TextQuoteAnchor | null>(ranges.length);

  for (let i = 0; i < ranges.length; i += 1) {
    const range = ranges[i];

    if (!range || !RangeApi.isRange(range) || RangeApi.isCollapsed(range)) {
      results[i] = null;
      continue;
    }

    const anchorRoot = range.anchor.root;
    const focusRoot = range.focus.root;

    if (
      (anchorRoot !== undefined &&
        focusRoot !== undefined &&
        anchorRoot !== focusRoot) ||
      (explicitRoot !== undefined &&
        ((anchorRoot !== undefined && anchorRoot !== explicitRoot) ||
          (focusRoot !== undefined && focusRoot !== explicitRoot))) ||
      (explicitRoot === undefined &&
        (anchorRoot !== undefined || focusRoot !== undefined))
    ) {
      results[i] = null;
      continue;
    }

    results[i] = captureTextQuoteAnchorInStream(
      stream,
      range,
      explicitRoot,
      options
    );
  }

  return Object.freeze(results);
};

/**
 * Capture a serializable, edit- and round-trip-resilient `TextQuoteAnchor` for
 * `range` inside `editor`'s active view root. Returns `null` for collapsed,
 * cross-root, or hidden ranges. Positional `fill.*` IDs are omitted from hints.
 */
export const captureTextQuoteAnchor = (
  editor: Editor,
  range: Range,
  options?: CaptureTextQuoteOptions
): TextQuoteAnchor | null => {
  if (!RangeApi.isRange(range) || RangeApi.isCollapsed(range)) return null;

  const anchorRoot = range.anchor.root;
  const focusRoot = range.focus.root;

  if (
    anchorRoot !== undefined &&
    focusRoot !== undefined &&
    anchorRoot !== focusRoot
  ) {
    return null;
  }

  const explicitRoot = anchorRoot ?? focusRoot;

  if (explicitRoot === (MAIN_ROOT_KEY as string)) return null;

  const scoped = readScopedRootChildren(editor, explicitRoot);

  if (!scoped) return null;

  const stream = getRootTextStream(
    scoped.children,
    scoped.compiledSchema,
    scoped.schemaApi
  );

  return captureTextQuoteAnchorInStream(
    stream,
    range,
    scoped.outputRoot,
    options
  );
};

const pickUniqueExactHit = (
  stream: RootTextStream,
  hits: readonly number[],
  exactLength: number,
  prefix: string | undefined,
  suffix: string | undefined,
  outputRoot: NamedRootKey | undefined,
  minContextScore = 0
): Range | null => {
  if (hits.length === 0) return null;

  if (hits.length === 1) {
    if (minContextScore > 0) {
      const ctx = scoreContext(
        stream.text,
        hits[0],
        hits[0] + exactLength,
        prefix,
        suffix
      );

      if (ctx.hasContext && ctx.score < minContextScore) {
        return null;
      }
    }

    return decodeStreamSpanToRange(
      stream,
      hits[0],
      hits[0] + exactLength,
      outputRoot
    );
  }

  if (hits.length > MAX_POSTINGS_PER_NGRAM) return null;

  let bestScore = -1;
  let bestStart = -1;
  let tied = false;

  for (const hit of hits) {
    const { hasContext, score } = scoreContext(
      stream.text,
      hit,
      hit + exactLength,
      prefix,
      suffix
    );

    if (!hasContext) return null;

    if (score > bestScore + 1e-9) {
      bestScore = score;
      bestStart = hit;
      tied = false;
    } else if (Math.abs(score - bestScore) <= 1e-9) {
      tied = true;
    }
  }

  if (tied || bestStart < 0 || bestScore <= 0 || bestScore < minContextScore) {
    return null;
  }

  return decodeStreamSpanToRange(
    stream,
    bestStart,
    bestStart + exactLength,
    outputRoot
  );
};

const parseAnchorInput = (
  anchor: TextQuoteAnchor | TextQuoteSelector
): Readonly<{
  hint?: TextQuoteHint;
  quote: TextQuoteSelector;
  requestedRoot?: NamedRootKey;
}> | null => {
  if (isPlainRecord(anchor) && Object.hasOwn(anchor, 'quote')) {
    if (!isTextQuoteAnchor(anchor)) return null;

    return {
      hint: anchor.hint,
      quote: anchor.quote,
      requestedRoot: anchor.root,
    };
  }
  if (!isValidQuoteSelector(anchor)) return null;

  return { quote: anchor };
};

/**
 * Relocate a serializable `TextQuoteAnchor` or bare W3C `TextQuoteSelector`
 * directly against detached document nodes without requiring a live `Editor`.
 */
export const relocateTextQuoteAnchorInNodes = (
  nodes: readonly Descendant[],
  anchor: TextQuoteAnchor | TextQuoteSelector,
  options?: RelocateTextQuoteInNodesOptions
): TextQuoteRelocation => {
  if (!Array.isArray(nodes)) return Object.freeze({ status: 'orphaned' });

  const parsed = parseAnchorInput(anchor);

  if (!parsed) return Object.freeze({ status: 'orphaned' });

  const { hint, quote, requestedRoot } = parsed;

  if (requestedRoot === (MAIN_ROOT_KEY as string)) {
    return Object.freeze({ status: 'orphaned' });
  }

  const targetNodes =
    requestedRoot === undefined
      ? nodes
      : options?.roots && Object.hasOwn(options.roots, requestedRoot)
        ? options.roots[requestedRoot]
        : undefined;

  if (!targetNodes) return Object.freeze({ status: 'orphaned' });

  const stream = buildRootTextStream(
    targetNodes,
    toStreamSchemaApi(options?.schema)
  );

  return relocateTextQuoteAnchorInStream(
    stream,
    quote,
    hint,
    requestedRoot,
    options
  );
};

/**
 * Relocate a serializable `TextQuoteAnchor` or bare W3C `TextQuoteSelector`
 * against `editor`'s active view root.
 *
 * Runs exact verification (`hint` -> hint block -> full root) before bounded
 * code-point fuzzy recovery, failing closed to `{ status: 'orphaned' }` on
 * ambiguous ties, budget exhaustion, or missing content.
 */
export const relocateTextQuoteAnchor = (
  editor: Editor,
  anchor: TextQuoteAnchor | TextQuoteSelector,
  options?: RelocateTextQuoteOptions
): TextQuoteRelocation => {
  const parsed = parseAnchorInput(anchor);

  if (!parsed) return Object.freeze({ status: 'orphaned' });

  const { hint, quote, requestedRoot } = parsed;
  const scoped = readScopedRootChildren(editor, requestedRoot);

  if (!scoped) return Object.freeze({ status: 'orphaned' });

  const stream = getRootTextStream(
    scoped.children,
    scoped.compiledSchema,
    scoped.schemaApi
  );
  const outputRoot =
    requestedRoot !== undefined ? scoped.outputRoot : undefined;

  return relocateTextQuoteAnchorInStream(
    stream,
    quote,
    hint,
    outputRoot,
    options
  );
};

const relocateTextQuoteAnchorInStream = (
  stream: RootTextStream,
  quote: TextQuoteSelector,
  hint: TextQuoteHint | undefined,
  outputRoot: NamedRootKey | undefined,
  options?: RelocateTextQuoteOptions
): TextQuoteRelocation => {
  const { exact, prefix, suffix } = quote;

  // Resolve valid non-fill hint block if unique in root.
  let hintBlock: StreamBlock | null = null;

  if (hint && !isFillElementId(hint.start.elementId)) {
    const blocks = stream.blocksById.get(hint.start.elementId);

    if (blocks && blocks.length === 1) {
      [hintBlock] = blocks;
    }
  }

  // Tier 1: O(1) exact verification at structural hint (verifying context when present).
  if (hint && hintBlock) {
    const startOffset = hintBlock.streamStart + hint.start.offset;
    const endOffset = startOffset + exact.length;
    let endHintValid = true;

    if (hint.end) {
      if (isFillElementId(hint.end.elementId)) {
        endHintValid = false;
      } else {
        const endBlocks = stream.blocksById.get(hint.end.elementId);

        if (
          !endBlocks ||
          endBlocks.length !== 1 ||
          endBlocks[0].streamStart + hint.end.offset !== endOffset
        ) {
          endHintValid = false;
        }
      }
    }

    if (
      endHintValid &&
      startOffset >= 0 &&
      endOffset <= stream.text.length &&
      stream.text.slice(startOffset, endOffset) === exact
    ) {
      const ctx = scoreContext(
        stream.text,
        startOffset,
        endOffset,
        prefix,
        suffix
      );

      if (!ctx.hasContext || ctx.score >= 0.5) {
        const range = decodeStreamSpanToRange(
          stream,
          startOffset,
          endOffset,
          outputRoot
        );

        if (range) return Object.freeze({ range, status: 'exact' });
      }
    }
  }

  // Tier 2: Exact occurrences within hint block (verifying context >= 0.5 when context exists).
  if (hintBlock && hintBlock.text.length >= exact.length) {
    const blockHits = findExactOccurrences(
      stream.text,
      exact,
      hintBlock.streamStart,
      hintBlock.streamEnd
    );

    if (blockHits.length > 0) {
      const range = pickUniqueExactHit(
        stream,
        blockHits,
        exact.length,
        prefix,
        suffix,
        outputRoot,
        0.5
      );

      if (range) return Object.freeze({ range, status: 'exact' });
    }
  }

  // Tier 3: Exact occurrences across full root stream.
  const allHits = findExactOccurrences(
    stream.text,
    exact,
    0,
    stream.text.length
  );

  if (allHits.length > 0) {
    const range = pickUniqueExactHit(
      stream,
      allHits,
      exact.length,
      prefix,
      suffix,
      outputRoot
    );

    return range
      ? Object.freeze({ range, status: 'exact' })
      : Object.freeze({ status: 'orphaned' });
  }

  // Tier 4: Bounded code-point fuzzy recovery.
  const rawRatio = options?.maxErrorRatio ?? DEFAULT_MAX_ERROR_RATIO;
  const maxErrorRatio =
    typeof rawRatio === 'number' && Number.isFinite(rawRatio) && rawRatio > 0
      ? Math.min(MAX_ERROR_RATIO_CAP, rawRatio)
      : 0;

  if (maxErrorRatio <= 0) return Object.freeze({ status: 'orphaned' });

  const patternCps = toCodePoints(exact).codePoints;
  const m = patternCps.length;

  if (
    m > MAX_FUZZY_PATTERN_CODE_POINTS ||
    countMeaningfulCodePoints(patternCps) < MIN_MEANINGFUL_FUZZY_CODE_POINTS
  ) {
    return Object.freeze({ status: 'orphaned' });
  }

  const maxDist = Math.floor(m * maxErrorRatio);

  if (maxDist < 1) return Object.freeze({ status: 'orphaned' });

  const cpIndex = getCodePointIndex(stream);
  const dpBudget = { remaining: MAX_DP_CELLS };
  const evaluated = new Map<
    string,
    Readonly<{
      contextScore: number;
      distance: number;
      range: Range;
      snappedEnd: number;
      snappedStart: number;
    }>
  >();

  const evaluateWindow = (winStart: number, winEnd: number) => {
    const hits = searchFuzzyWindow(
      cpIndex.codePoints,
      winStart,
      winEnd,
      patternCps,
      maxDist,
      dpBudget
    );

    if (dpBudget.remaining < 0) return;

    for (const hit of hits) {
      const utf16Start = cpIndex.cpToUtf16[hit.cpStart];
      const utf16End = cpIndex.cpToUtf16[hit.cpEnd];
      const snappedStart = snapStartOffset(stream, utf16Start, utf16End);
      const snappedEnd = snapEndOffset(stream, snappedStart, utf16End);

      if (snappedEnd <= snappedStart) continue;

      const dedupeKey = `${snappedStart}:${snappedEnd}`;
      const existing = evaluated.get(dedupeKey);

      if (existing && existing.distance <= hit.distance) continue;

      const range = decodeStreamSpanToRange(
        stream,
        snappedStart,
        snappedEnd,
        outputRoot
      );

      if (!range) continue;

      const ctx = scoreContext(
        stream.text,
        snappedStart,
        snappedEnd,
        prefix,
        suffix
      );

      evaluated.set(dedupeKey, {
        contextScore: ctx.score,
        distance: hit.distance,
        range,
        snappedEnd,
        snappedStart,
      });
    }
  };

  let searchedHintWindow: readonly [number, number] | null = null;

  // Search hint block first if available.
  if (hintBlock) {
    const utf16ToCp = (targetUtf16: number): number => {
      let low = 0;
      let high = cpIndex.codePoints.length;

      while (low < high) {
        const mid = (low + high) >>> 1;

        if (cpIndex.cpToUtf16[mid] < targetUtf16) low = mid + 1;
        else high = mid;
      }

      return low;
    };

    const blockCpStart = Math.max(
      0,
      utf16ToCp(hintBlock.streamStart) - maxDist
    );
    const blockCpEnd = Math.min(
      cpIndex.codePoints.length,
      utf16ToCp(hintBlock.streamEnd) + maxDist
    );

    searchedHintWindow = [blockCpStart, blockCpEnd];
    evaluateWindow(blockCpStart, blockCpEnd);
  }

  // Always also search root seed windows so a stale hint block cannot hide a
  // closer or equal-distance match elsewhere in the root.
  if (dpBudget.remaining >= 0) {
    const windows = collectCandidateWindows(cpIndex, patternCps, maxDist);

    if (windows === null) return Object.freeze({ status: 'orphaned' });

    for (const [winStart, winEnd] of windows) {
      if (
        searchedHintWindow &&
        winStart >= searchedHintWindow[0] &&
        winEnd <= searchedHintWindow[1]
      ) {
        continue;
      }
      evaluateWindow(winStart, winEnd);
      if (dpBudget.remaining < 0) return Object.freeze({ status: 'orphaned' });
    }
  }

  if (dpBudget.remaining < 0 || evaluated.size === 0) {
    return Object.freeze({ status: 'orphaned' });
  }

  // Collapse ONLY overlapping spans AFTER context scoring so the best-context
  // boundary (e.g. `abcdX` over `abcd`) represents its cluster while disjoint
  // equal-score occurrences stay distinct and fail closed to `'orphaned'`.
  const sortedCands = [...evaluated.values()].sort(
    (a, b) => a.snappedStart - b.snappedStart || a.snappedEnd - b.snappedEnd
  );
  const clusters: Array<(typeof sortedCands)[number]> = [];
  const isBetterCandidate = (
    cand: (typeof sortedCands)[number],
    incumbent: (typeof sortedCands)[number]
  ): boolean =>
    cand.distance < incumbent.distance ||
    (cand.distance === incumbent.distance &&
      cand.contextScore > incumbent.contextScore + 1e-9);

  let clusterMaxEnd = -1;

  for (const cand of sortedCands) {
    const prev = clusters.at(-1);

    if (prev && cand.snappedStart < clusterMaxEnd) {
      if (cand.snappedEnd > clusterMaxEnd) clusterMaxEnd = cand.snappedEnd;
      if (isBetterCandidate(cand, prev)) {
        clusters[clusters.length - 1] = cand;
      }
    } else {
      clusters.push(cand);
      clusterMaxEnd = cand.snappedEnd;
    }
  }

  let best: (typeof clusters)[number] | null = null;
  let tied = false;

  for (const cand of clusters) {
    if (!best) {
      best = cand;
      continue;
    }

    if (cand.distance < best.distance) {
      best = cand;
      tied = false;
    } else if (cand.distance === best.distance) {
      if (cand.contextScore > best.contextScore + 1e-9) {
        best = cand;
        tied = false;
      } else if (Math.abs(cand.contextScore - best.contextScore) <= 1e-9) {
        tied = true;
      }
    }
  }

  if (!best || tied) return Object.freeze({ status: 'orphaned' });

  return Object.freeze({
    distance: best.distance,
    range: best.range,
    status: 'fuzzy',
  });
};
