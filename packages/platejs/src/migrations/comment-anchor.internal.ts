import {
  type ElementNode,
  isElementNode,
  isTextNode,
  type NodeJSON,
  type Span,
} from '../core';
import { selectionRoot as coreSelectionRoot } from '../core/tree-selection';
import { isPlainRecord } from '../interchange/json-helpers';

type Descendant = NodeJSON;
type NamedRootKey = string;
type Path = readonly number[];
type Point = Readonly<{
  offset: number;
  path: Path;
  root?: NamedRootKey;
}>;
type Range = Readonly<{
  anchor: Point;
  focus: Point;
  root?: NamedRootKey;
}>;

const pathCompare = (a: Path, b: Path): number => {
  const minLen = Math.min(a.length, b.length);
  for (let i = 0; i < minLen; i += 1) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return a.length - b.length;
};

const pathEquals = (a: Path, b: Path): boolean =>
  a.length === b.length && a.every((v, i) => v === b[i]);

const pathIsAncestor = (ancestor: Path, descendant: Path): boolean =>
  ancestor.length < descendant.length &&
  ancestor.every((v, i) => v === descendant[i]);

const pointCompare = (a: Point, b: Point): number => {
  const pCmp = pathCompare(a.path, b.path);
  return pCmp !== 0 ? pCmp : a.offset - b.offset;
};

const rangeEdges = (range: Range): readonly [Point, Point] =>
  pointCompare(range.anchor, range.focus) <= 0
    ? [range.anchor, range.focus]
    : [range.focus, range.anchor];

const selectionRoot = (range: Range): NamedRootKey | undefined =>
  range.root ?? coreSelectionRoot(range as unknown as Span);

/** Sentinel character representing an inline or block void element in comment quote streams. */
const COMMENT_VOID_SENTINEL = '\uFFFC';

const CONTEXT_LENGTH = 32;
const FILL_ID_PATTERN = /^fill\.\d+$/;

/** One endpoint of a durable `CommentAnchor`, identified by stable block `elementId` and character offset. */
type CommentAnchorEndpoint = Readonly<{
  elementId: string;
  offset: number;
}>;

/** Exact quoted text and surrounding context used to verify and relocate a `CommentAnchor`. */
type CommentAnchorQuote = Readonly<{
  exact: string;
  prefix?: string;
  suffix?: string;
}>;

/**
 * Durable, quote-verified comment anchor stored externally beside a Plate document.
 * Endpoints name leaf text-bearing blocks (or block voids) and offsets in their
 * inline text/void stream (`'\uFFFC'` per void).
 */
export type CommentAnchor = Readonly<{
  end: CommentAnchorEndpoint;
  quote: CommentAnchorQuote;
  revision?: string;
  root?: NamedRootKey;
  start: CommentAnchorEndpoint;
}>;

/** Durable comment anchors keyed by thread ID. */
export type CommentAnchors = Readonly<Record<string, CommentAnchor>>;

export type CommentAnchorSchema = Readonly<{
  isInline: (element: ElementNode) => boolean;
  isOpaqueUnknown?: (element: ElementNode) => boolean;
  isVoid: (element: ElementNode) => boolean;
}>;

type BlockSegment = Readonly<{
  kind: 'text' | 'void';
  localEnd: number;
  localStart: number;
  path: Path;
  streamEnd: number;
  streamStart: number;
}>;

type CommentRootStreamBlock = Readonly<{
  elementId: string | null;
  kind: 'block' | 'void';
  path: Path;
  segments: readonly BlockSegment[];
  streamEnd: number;
  streamStart: number;
  text: string;
  voidTextPath?: Path;
}>;

export type CommentRootStream = Readonly<{
  blocks: readonly CommentRootStreamBlock[];
  blocksById: ReadonlyMap<string, readonly CommentRootStreamBlock[]>;
  text: string;
}>;

export type ResolvedCommentAnchor = Readonly<{
  range: Range;
  tier: 1 | 2 | 3 | 4;
}>;

const readOwnValue = (value: Record<string, unknown>, key: string) => {
  const descriptor = Object.getOwnPropertyDescriptor(value, key);

  return descriptor &&
    Object.hasOwn(descriptor, 'value') &&
    descriptor.enumerable
    ? descriptor.value
    : undefined;
};

const isNonEmptyString = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0;

const isNonWhitespaceChar = (code: number) =>
  code !== 0x20 &&
  code !== 0x09 &&
  code !== 0x0a &&
  code !== 0x0d &&
  code !== 0xa0;

/** Returns whether an element ID is a temporary positional `fill.*` stand-in. */
const isFillElementId = (id: string): boolean => FILL_ID_PATTERN.test(id);

const validateEndpoint = (input: unknown): CommentAnchorEndpoint => {
  if (!isPlainRecord(input)) {
    throw new Error('Invalid comment anchor endpoint');
  }
  const keys = Reflect.ownKeys(input);

  if (keys.length !== 2) {
    throw new Error('Invalid comment anchor endpoint');
  }
  const elementId = readOwnValue(input, 'elementId');
  const offset = readOwnValue(input, 'offset');

  if (
    !isNonEmptyString(elementId) ||
    typeof offset !== 'number' ||
    !Number.isInteger(offset) ||
    offset < 0
  ) {
    throw new Error('Invalid comment anchor endpoint');
  }

  return Object.freeze({ elementId, offset });
};

const validateQuote = (input: unknown): CommentAnchorQuote => {
  if (!isPlainRecord(input)) {
    throw new Error('Invalid comment anchor quote');
  }
  const keys = Reflect.ownKeys(input);

  for (const key of keys) {
    if (key !== 'exact' && key !== 'prefix' && key !== 'suffix') {
      throw new Error('Invalid comment anchor quote');
    }
  }
  const exact = readOwnValue(input, 'exact');
  const prefix = Object.hasOwn(input, 'prefix')
    ? readOwnValue(input, 'prefix')
    : undefined;
  const suffix = Object.hasOwn(input, 'suffix')
    ? readOwnValue(input, 'suffix')
    : undefined;

  if (
    !isNonEmptyString(exact) ||
    (prefix !== undefined && typeof prefix !== 'string') ||
    (suffix !== undefined && typeof suffix !== 'string')
  ) {
    throw new Error('Invalid comment anchor quote');
  }

  return Object.freeze({
    exact,
    ...(prefix !== undefined && prefix.length > 0 ? { prefix } : {}),
    ...(suffix !== undefined && suffix.length > 0 ? { suffix } : {}),
  });
};

/** Validate and return an immutable `CommentAnchor`, throwing on invalid structure. */
export const prepareCommentAnchor = (input: unknown): CommentAnchor => {
  if (!isPlainRecord(input)) {
    throw new Error('Invalid comment anchor');
  }
  const keys = Reflect.ownKeys(input);

  for (const key of keys) {
    if (
      key !== 'end' &&
      key !== 'quote' &&
      key !== 'revision' &&
      key !== 'root' &&
      key !== 'start'
    ) {
      throw new Error('Invalid comment anchor');
    }
  }
  const start = validateEndpoint(readOwnValue(input, 'start'));
  const end = validateEndpoint(readOwnValue(input, 'end'));
  const quote = validateQuote(readOwnValue(input, 'quote'));
  const root = Object.hasOwn(input, 'root')
    ? readOwnValue(input, 'root')
    : undefined;
  const revision = Object.hasOwn(input, 'revision')
    ? readOwnValue(input, 'revision')
    : undefined;

  if (
    (root !== undefined && (!isNonEmptyString(root) || root === 'main')) ||
    (revision !== undefined && !isNonEmptyString(revision))
  ) {
    throw new Error('Invalid comment anchor');
  }

  return Object.freeze({
    end,
    quote,
    ...(revision !== undefined ? { revision } : {}),
    ...(root !== undefined ? { root } : {}),
    start,
  });
};

const firstTextPathIn = (node: ElementNode, path: Path): Path | undefined => {
  for (let index = 0; index < node.children.length; index++) {
    const child = node.children[index];
    const childPath = [...path, index];

    if (isTextNode(child)) return childPath;
    if (isElementNode(child)) {
      const nested = firstTextPathIn(child, childPath);

      if (nested) return nested;
    }
  }

  return undefined;
};

const isLeafTextBearingBlock = (
  element: ElementNode,
  schema: CommentAnchorSchema
): boolean => {
  if (
    schema.isVoid(element) ||
    schema.isInline(element) ||
    schema.isOpaqueUnknown?.(element)
  ) {
    return false;
  }

  const hasTextChild = element.children.some((child) => isTextNode(child));

  for (const child of element.children) {
    if (
      isElementNode(child) &&
      !schema.isInline(child) &&
      !(hasTextChild && schema.isOpaqueUnknown?.(child))
    ) {
      return false;
    }
  }

  return true;
};

const readElementId = (element: ElementNode): string | null => {
  const { id } = element as { id?: unknown };

  return typeof id === 'string' && id.length > 0 ? id : null;
};

const collectInlineSegments = (
  children: readonly Descendant[],
  parentPath: Path,
  schema: CommentAnchorSchema,
  blockStreamStart: number,
  segments: BlockSegment[],
  chunks: string[],
  offsetState: { local: number }
) => {
  for (let index = 0; index < children.length; index++) {
    const child = children[index];
    const childPath = [...parentPath, index];

    if (isTextNode(child)) {
      const localStart = offsetState.local;
      const localEnd = localStart + child.text.length;

      chunks.push(child.text);
      segments.push(
        Object.freeze({
          kind: 'text',
          localEnd,
          localStart,
          path: childPath,
          streamEnd: blockStreamStart + localEnd,
          streamStart: blockStreamStart + localStart,
        })
      );
      offsetState.local = localEnd;
    } else if (isElementNode(child)) {
      if (schema.isVoid(child) || schema.isOpaqueUnknown?.(child)) {
        const localStart = offsetState.local;
        const localEnd = localStart + 1;

        chunks.push(COMMENT_VOID_SENTINEL);
        segments.push(
          Object.freeze({
            kind: 'void',
            localEnd,
            localStart,
            path: childPath,
            streamEnd: blockStreamStart + localEnd,
            streamStart: blockStreamStart + localStart,
          })
        );
        offsetState.local = localEnd;
      } else {
        collectInlineSegments(
          child.children,
          childPath,
          schema,
          blockStreamStart,
          segments,
          chunks,
          offsetState
        );
      }
    }
  }
};

const appendSubtreeBlocks = (
  nodes: readonly Descendant[],
  basePath: Path,
  schema: CommentAnchorSchema,
  blocks: CommentRootStreamBlock[],
  blocksById: Map<string, CommentRootStreamBlock[]>,
  streamChunks: string[],
  cursor: { offset: number },
  startIndex = 0
) => {
  for (let index = 0; index < nodes.length; index++) {
    const node = nodes[index];

    if (!isElementNode(node)) continue;

    const path = [...basePath, startIndex + index];

    if (schema.isVoid(node) || schema.isOpaqueUnknown?.(node)) {
      if (blocks.length > 0) {
        streamChunks.push('\n');
        cursor.offset += 1;
      }
      const streamStart = cursor.offset;
      const streamEnd = streamStart + 1;
      const elementId = readElementId(node);
      const entry: CommentRootStreamBlock = Object.freeze({
        elementId,
        kind: 'void',
        path,
        segments: Object.freeze([
          Object.freeze({
            kind: 'void' as const,
            localEnd: 1,
            localStart: 0,
            path,
            streamEnd,
            streamStart,
          }),
        ]),
        streamEnd,
        streamStart,
        text: COMMENT_VOID_SENTINEL,
        voidTextPath: firstTextPathIn(node, path),
      });

      streamChunks.push(COMMENT_VOID_SENTINEL);
      cursor.offset = streamEnd;
      blocks.push(entry);
      if (elementId) {
        const list = blocksById.get(elementId);

        if (list) list.push(entry);
        else blocksById.set(elementId, [entry]);
      }
    } else if (isLeafTextBearingBlock(node, schema)) {
      if (blocks.length > 0) {
        streamChunks.push('\n');
        cursor.offset += 1;
      }
      const streamStart = cursor.offset;
      const segments: BlockSegment[] = [];
      const chunks: string[] = [];
      const offsetState = { local: 0 };

      collectInlineSegments(
        node.children,
        path,
        schema,
        streamStart,
        segments,
        chunks,
        offsetState
      );

      const text = chunks.join('');
      const streamEnd = streamStart + text.length;
      const elementId = readElementId(node);
      const entry: CommentRootStreamBlock = Object.freeze({
        elementId,
        kind: 'block',
        path,
        segments: Object.freeze(segments),
        streamEnd,
        streamStart,
        text,
      });

      streamChunks.push(text);
      cursor.offset = streamEnd;
      blocks.push(entry);
      if (elementId) {
        const list = blocksById.get(elementId);

        if (list) list.push(entry);
        else blocksById.set(elementId, [entry]);
      }
    } else {
      appendSubtreeBlocks(
        node.children,
        path,
        schema,
        blocks,
        blocksById,
        streamChunks,
        cursor
      );
    }
  }
};

/**
 * Partition a root's children into non-overlapping leaf text-bearing blocks and
 * block voids joined by `'\n'`.
 */
export const buildCommentRootStream = (
  children: readonly Descendant[],
  schema: CommentAnchorSchema
): CommentRootStream => {
  const blocks: CommentRootStreamBlock[] = [];
  const blocksById = new Map<string, CommentRootStreamBlock[]>();
  const streamChunks: string[] = [];

  appendSubtreeBlocks(children, [], schema, blocks, blocksById, streamChunks, {
    offset: 0,
  });

  return Object.freeze({
    blocks: Object.freeze(blocks),
    blocksById,
    text: streamChunks.join(''),
  });
};

const findBlockForPoint = (
  blocks: readonly CommentRootStreamBlock[],
  point: Point
): CommentRootStreamBlock | null => {
  let low = 0;
  let high = blocks.length - 1;

  while (low <= high) {
    const mid = (low + high) >> 1;
    const block = blocks[mid];

    if (
      pathEquals(block.path, point.path) ||
      pathIsAncestor(block.path, point.path)
    ) {
      return block;
    }
    if (pathCompare(block.path, point.path) < 0) {
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }

  return null;
};

const pointToBlockPosition = (
  block: CommentRootStreamBlock,
  point: Point,
  side: 'end' | 'start'
): Readonly<{ localOffset: number; streamOffset: number }> | null => {
  if (block.kind === 'void') {
    const localOffset = side === 'start' ? 0 : 1;

    return {
      localOffset,
      streamOffset: block.streamStart + localOffset,
    };
  }

  for (const segment of block.segments) {
    if (segment.kind === 'text' && pathEquals(segment.path, point.path)) {
      const clamped = Math.max(
        0,
        Math.min(point.offset, segment.localEnd - segment.localStart)
      );

      return {
        localOffset: segment.localStart + clamped,
        streamOffset: segment.streamStart + clamped,
      };
    }
    if (
      segment.kind === 'void' &&
      (pathEquals(segment.path, point.path) ||
        pathIsAncestor(segment.path, point.path))
    ) {
      const localOffset =
        side === 'start' ? segment.localStart : segment.localEnd;

      return {
        localOffset,
        streamOffset: block.streamStart + localOffset,
      };
    }
  }

  return null;
};

const blockLocalToPoint = (
  block: CommentRootStreamBlock,
  localOffset: number,
  side: 'end' | 'start',
  root: NamedRootKey | undefined
): Point | null => {
  const withRoot = (path: Path, offset: number): Point =>
    root === undefined ? { offset, path } : { offset, path, root };

  if (localOffset < 0 || localOffset > block.text.length) return null;

  if (block.kind === 'void') {
    if (!block.voidTextPath) return null;

    return withRoot(block.voidTextPath, 0);
  }

  const textSegments = block.segments.filter((seg) => seg.kind === 'text');

  if (textSegments.length === 0) return null;

  if (side === 'start') {
    for (let index = 0; index < block.segments.length; index++) {
      const segment = block.segments[index];

      if (
        segment.kind === 'text' &&
        localOffset >= segment.localStart &&
        localOffset < segment.localEnd
      ) {
        return withRoot(segment.path, localOffset - segment.localStart);
      }
      if (segment.kind === 'void' && localOffset === segment.localStart) {
        for (let prev = index - 1; prev >= 0; prev--) {
          const candidate = block.segments[prev];

          if (candidate.kind === 'text') {
            return withRoot(
              candidate.path,
              candidate.localEnd - candidate.localStart
            );
          }
        }

        return null;
      }
    }

    if (localOffset === block.text.length) {
      const last = textSegments.at(-1);

      if (last) {
        return withRoot(last.path, last.localEnd - last.localStart);
      }
    }

    for (const segment of textSegments) {
      if (
        localOffset >= segment.localStart &&
        localOffset <= segment.localEnd
      ) {
        return withRoot(segment.path, localOffset - segment.localStart);
      }
    }

    return null;
  }

  for (let index = 0; index < block.segments.length; index++) {
    const segment = block.segments[index];

    if (
      segment.kind === 'text' &&
      localOffset > segment.localStart &&
      localOffset <= segment.localEnd
    ) {
      return withRoot(segment.path, localOffset - segment.localStart);
    }
    if (segment.kind === 'void' && localOffset === segment.localEnd) {
      for (let next = index + 1; next < block.segments.length; next++) {
        const candidate = block.segments[next];

        if (candidate.kind === 'text') {
          return withRoot(candidate.path, 0);
        }
      }

      return null;
    }
  }

  if (localOffset === 0) {
    const first = textSegments[0];

    if (first) {
      return withRoot(first.path, 0);
    }
  }

  for (let index = textSegments.length - 1; index >= 0; index--) {
    const segment = textSegments[index];

    if (localOffset >= segment.localStart && localOffset <= segment.localEnd) {
      return withRoot(segment.path, localOffset - segment.localStart);
    }
  }

  return null;
};

const streamSpanCoversContent = (
  blocks: readonly CommentRootStreamBlock[],
  streamStart: number,
  streamEnd: number
): boolean => {
  if (streamStart >= streamEnd || blocks.length === 0) return false;

  let low = 0;
  let high = blocks.length - 1;
  let first = blocks.length;

  while (low <= high) {
    const mid = (low + high) >> 1;

    if (blocks[mid].streamEnd > streamStart) {
      first = mid;
      high = mid - 1;
    } else {
      low = mid + 1;
    }
  }

  for (let index = first; index < blocks.length; index++) {
    const block = blocks[index];

    if (block.streamStart >= streamEnd) break;
    if (
      Math.max(block.streamStart, streamStart) <
      Math.min(block.streamEnd, streamEnd)
    ) {
      return true;
    }
  }

  return false;
};

/** Encode a live stored `Range` against a `CommentRootStream` into a `CommentAnchor`. */
export const encodeCommentAnchorFromStream = (
  stream: CommentRootStream,
  range: Range,
  options: Readonly<{ revision?: string; root?: NamedRootKey }> = {}
): CommentAnchor | null => {
  const [start, end] = rangeEdges(range);

  if (pointCompare(start, end) >= 0) return null;

  const startBlock = findBlockForPoint(stream.blocks, start);
  const endBlock = findBlockForPoint(stream.blocks, end);

  if (!startBlock?.elementId || !endBlock?.elementId) return null;

  const startPos = pointToBlockPosition(startBlock, start, 'start');
  const endPos = pointToBlockPosition(endBlock, end, 'end');

  if (!startPos || !endPos || startPos.streamOffset >= endPos.streamOffset) {
    return null;
  }

  if (
    !streamSpanCoversContent(
      stream.blocks,
      startPos.streamOffset,
      endPos.streamOffset
    )
  ) {
    return null;
  }

  const exact = stream.text.slice(startPos.streamOffset, endPos.streamOffset);

  if (exact.length === 0) return null;

  const prefix = stream.text.slice(
    Math.max(0, startPos.streamOffset - CONTEXT_LENGTH),
    startPos.streamOffset
  );
  const suffix = stream.text.slice(
    endPos.streamOffset,
    Math.min(stream.text.length, endPos.streamOffset + CONTEXT_LENGTH)
  );

  const root = options.root ?? selectionRoot(range);

  return Object.freeze({
    end: Object.freeze({
      elementId: endBlock.elementId,
      offset: endPos.localOffset,
    }),
    quote: Object.freeze({
      exact,
      ...(prefix.length > 0 ? { prefix } : {}),
      ...(suffix.length > 0 ? { suffix } : {}),
    }),
    ...(options.revision ? { revision: options.revision } : {}),
    ...(root ? { root } : {}),
    start: Object.freeze({
      elementId: startBlock.elementId,
      offset: startPos.localOffset,
    }),
  });
};

const scoreQuoteContext = (
  streamText: string,
  matchStart: number,
  matchEnd: number,
  quote: CommentAnchorQuote
) => {
  const hasPrefix = Boolean(quote.prefix && quote.prefix.length > 0);
  const hasSuffix = Boolean(quote.suffix && quote.suffix.length > 0);

  if (!hasPrefix && !hasSuffix) {
    return {
      hasContext: false,
      hasMeaningfulContext: false,
      meaningfulScore: 0,
      score: 0,
    };
  }

  const hasMeaningfulContext = Boolean(
    (quote.prefix && /\S/.test(quote.prefix)) ||
    (quote.suffix && /\S/.test(quote.suffix))
  );
  let score = 0;
  let meaningfulScore = 0;

  if (quote.prefix) {
    const maxLen = Math.min(quote.prefix.length, matchStart);

    for (let offset = 1; offset <= maxLen; offset++) {
      const code = streamText.charCodeAt(matchStart - offset);

      if (code === quote.prefix.charCodeAt(quote.prefix.length - offset)) {
        score += 1;
        if (isNonWhitespaceChar(code)) meaningfulScore += 1;
      } else {
        break;
      }
    }
  }

  if (quote.suffix) {
    const maxLen = Math.min(quote.suffix.length, streamText.length - matchEnd);

    for (let offset = 0; offset < maxLen; offset++) {
      const code = streamText.charCodeAt(matchEnd + offset);

      if (code === quote.suffix.charCodeAt(offset)) {
        score += 1;
        if (isNonWhitespaceChar(code)) meaningfulScore += 1;
      } else {
        break;
      }
    }
  }

  return { hasContext: true, hasMeaningfulContext, meaningfulScore, score };
};

const findBlockAtStreamOffset = (
  blocks: readonly CommentRootStreamBlock[],
  offset: number
): CommentRootStreamBlock | null => {
  let low = 0;
  let high = blocks.length - 1;

  while (low <= high) {
    const mid = (low + high) >> 1;
    const block = blocks[mid];

    if (offset < block.streamStart) {
      high = mid - 1;
    } else if (offset > block.streamEnd) {
      low = mid + 1;
    } else {
      return block;
    }
  }

  return null;
};

const decodeStreamSpan = (
  stream: CommentRootStream,
  streamStart: number,
  streamEnd: number,
  root: NamedRootKey | undefined
): Range | null => {
  if (!streamSpanCoversContent(stream.blocks, streamStart, streamEnd)) {
    return null;
  }

  const startBlock = findBlockAtStreamOffset(stream.blocks, streamStart);
  const endBlock = findBlockAtStreamOffset(stream.blocks, streamEnd);

  if (!startBlock || !endBlock) return null;

  const startPoint = blockLocalToPoint(
    startBlock,
    streamStart - startBlock.streamStart,
    'start',
    root
  );
  const endPoint = blockLocalToPoint(
    endBlock,
    streamEnd - endBlock.streamStart,
    'end',
    root
  );

  if (!startPoint || !endPoint || pointCompare(startPoint, endPoint) >= 0) {
    return null;
  }

  return { anchor: startPoint, focus: endPoint };
};

const pickUniqueQuoteMatch = (
  haystack: string,
  haystackStreamOffset: number,
  fullStreamText: string,
  quote: CommentAnchorQuote,
  requireMeaningfulContext = false
): Readonly<{ streamEnd: number; streamStart: number }> | null => {
  const { exact } = quote;

  if (exact.length === 0) return null;

  let best: Readonly<{ streamEnd: number; streamStart: number }> | null = null;
  let bestScore = -1;
  let tied = false;

  for (
    let idx = haystack.indexOf(exact, 0);
    idx !== -1;
    idx = haystack.indexOf(exact, idx + 1)
  ) {
    const streamStart = haystackStreamOffset + idx;
    const streamEnd = streamStart + exact.length;
    const { hasContext, hasMeaningfulContext, meaningfulScore, score } =
      scoreQuoteContext(fullStreamText, streamStart, streamEnd, quote);

    if (hasContext) {
      if (score === 0) continue;
      if (
        requireMeaningfulContext &&
        hasMeaningfulContext &&
        meaningfulScore === 0
      ) {
        continue;
      }
    }

    if (score > bestScore) {
      bestScore = score;
      best = { streamEnd, streamStart };
      tied = false;
    } else if (score === bestScore) {
      tied = true;
    }
  }

  return !best || tied ? null : best;
};

const meaningfulTier3CharCount = (exact: string): number => {
  let count = 0;

  for (const char of exact) {
    if (char !== COMMENT_VOID_SENTINEL && !/\s/.test(char)) {
      count += 1;
    }
  }

  return count;
};

/**
 * Resolve a `CommentAnchor` against a `CommentRootStream` using context-verified
 * 3-tier resolution.
 */
export const resolveCommentAnchor = (
  stream: CommentRootStream,
  anchor: CommentAnchor,
  options: Readonly<{
    allowTier3?: boolean;
    currentRevision?: string;
    root?: NamedRootKey;
  }> = {}
): ResolvedCommentAnchor | null => {
  const { allowTier3 = true, currentRevision, root } = options;
  const startIsFill = isFillElementId(anchor.start.elementId);
  const endIsFill = isFillElementId(anchor.end.elementId);
  const exactRevisionMatch =
    anchor.revision !== undefined &&
    currentRevision !== undefined &&
    anchor.revision === currentRevision;

  if ((!startIsFill && !endIsFill) || exactRevisionMatch) {
    const startBlocks = stream.blocksById.get(anchor.start.elementId);
    const endBlocks = stream.blocksById.get(anchor.end.elementId);

    if (startBlocks?.length === 1 && endBlocks?.length === 1) {
      const [startBlock] = startBlocks;
      const [endBlock] = endBlocks;

      if (
        anchor.start.offset <= startBlock.text.length &&
        anchor.end.offset <= endBlock.text.length
      ) {
        const streamStart = startBlock.streamStart + anchor.start.offset;
        const streamEnd = endBlock.streamStart + anchor.end.offset;

        if (
          streamStart < streamEnd &&
          stream.text.slice(streamStart, streamEnd) === anchor.quote.exact
        ) {
          const contextOk =
            exactRevisionMatch ||
            (() => {
              const { hasContext, score } = scoreQuoteContext(
                stream.text,
                streamStart,
                streamEnd,
                anchor.quote
              );

              return !hasContext || score > 0;
            })();

          if (contextOk) {
            const startPoint = blockLocalToPoint(
              startBlock,
              anchor.start.offset,
              'start',
              root
            );
            const endPoint = blockLocalToPoint(
              endBlock,
              anchor.end.offset,
              'end',
              root
            );

            if (
              startPoint &&
              endPoint &&
              pointCompare(startPoint, endPoint) < 0 &&
              streamSpanCoversContent(stream.blocks, streamStart, streamEnd)
            ) {
              return {
                range: { anchor: startPoint, focus: endPoint },
                tier: 1,
              };
            }
          }
        }
      }
    }
  }

  if (anchor.start.elementId === anchor.end.elementId && !startIsFill) {
    const blocks = stream.blocksById.get(anchor.start.elementId);

    if (blocks?.length === 1) {
      const [block] = blocks;
      const match = pickUniqueQuoteMatch(
        block.text,
        block.streamStart,
        stream.text,
        anchor.quote
      );

      if (match) {
        const range = decodeStreamSpan(
          stream,
          match.streamStart,
          match.streamEnd,
          root
        );

        if (range) return { range, tier: 2 };
      }
    }
  }

  if (allowTier3 && meaningfulTier3CharCount(anchor.quote.exact) >= 2) {
    const match = pickUniqueQuoteMatch(
      stream.text,
      0,
      stream.text,
      anchor.quote,
      true
    );

    if (match) {
      const range = decodeStreamSpan(
        stream,
        match.streamStart,
        match.streamEnd,
        root
      );

      if (range) return { range, tier: 3 };
    }
  }

  return null;
};
