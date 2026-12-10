import {
  type Descendant,
  type Editor,
  type Element,
  ElementApi,
  type NamedRootKey,
  NodeApi,
  type Path,
  PathApi,
  type Point,
  PointApi,
  type Range,
  RangeApi,
  relocateTextQuoteAnchor,
  relocateTextQuoteAnchorInNodes,
  SelectionApi,
  TextApi,
  type TextQuoteAnchor,
} from '../../core';

/** Sentinel character representing an inline or block void element in comment quote streams. */
const COMMENT_VOID_SENTINEL = '\uFFFC';

const CONTEXT_LENGTH = 32;
const FILL_ID_PATTERN = /^fill\.\d+$/;

/** One endpoint of a durable `CommentAnchor`, identified by stable block `elementId` and character offset. */
export type CommentAnchorEndpoint = Readonly<{
  elementId: string;
  offset: number;
}>;

/** Exact quoted text and surrounding context used to verify and relocate a `CommentAnchor`. */
export type CommentAnchorQuote = Readonly<{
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
  isInline: (element: Element) => boolean;
  isOpaqueUnknown?: (element: Element) => boolean;
  isVoid: (element: Element) => boolean;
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

/** Paired `#24` authored move metadata read directly from stored node marks. */
export type AuthoredMoveInfo = Readonly<{
  asElementId: string | null;
  kind: 'delete' | 'insert';
  moveId: string;
}>;

const isPlainRecord = (value: unknown): value is Record<string, unknown> => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);

  return proto === Object.prototype || proto === null;
};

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

/** Returns whether an element ID is a temporary positional `fill.*` stand-in. */
export const isFillElementId = (id: string): boolean =>
  FILL_ID_PATTERN.test(id);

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

const firstTextPathIn = (node: Element, path: Path): Path | undefined => {
  for (let index = 0; index < node.children.length; index++) {
    const child = node.children[index];
    const childPath = [...path, index];

    if (TextApi.isText(child)) return childPath;
    if (ElementApi.isElement(child)) {
      const nested = firstTextPathIn(child, childPath);

      if (nested) return nested;
    }
  }

  return undefined;
};

const isLeafTextBearingBlock = (
  element: Element,
  schema: CommentAnchorSchema
): boolean => {
  if (
    schema.isVoid(element) ||
    schema.isInline(element) ||
    schema.isOpaqueUnknown?.(element)
  ) {
    return false;
  }

  const hasTextChild = element.children.some((child) => TextApi.isText(child));

  for (const child of element.children) {
    if (
      ElementApi.isElement(child) &&
      !schema.isInline(child) &&
      !(hasTextChild && schema.isOpaqueUnknown?.(child))
    ) {
      return false;
    }
  }

  return true;
};

const readElementId = (element: Element): string | null => {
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

    if (TextApi.isText(child)) {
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
    } else if (ElementApi.isElement(child)) {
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

    if (!ElementApi.isElement(node)) continue;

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

/** Build a `CommentRootStream` over a bounded subset of top-level blocks in document order. */
export const buildCommentSliceStream = (
  entries: ReadonlyArray<Readonly<{ node: Descendant; path: Path }>>,
  schema: CommentAnchorSchema
): CommentRootStream => {
  const blocks: CommentRootStreamBlock[] = [];
  const blocksById = new Map<string, CommentRootStreamBlock[]>();
  const streamChunks: string[] = [];
  const cursor = { offset: 0 };

  for (const { node, path } of entries) {
    const parentPath = path.slice(0, -1);
    const startIndex = path.at(-1) ?? 0;

    appendSubtreeBlocks(
      [node],
      parentPath,
      schema,
      blocks,
      blocksById,
      streamChunks,
      cursor,
      startIndex
    );
  }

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
      PathApi.equals(block.path, point.path) ||
      PathApi.isAncestor(block.path, point.path)
    ) {
      return block;
    }
    if (PathApi.compare(block.path, point.path) < 0) {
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
    if (segment.kind === 'text' && PathApi.equals(segment.path, point.path)) {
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
      (PathApi.equals(segment.path, point.path) ||
        PathApi.isAncestor(segment.path, point.path))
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
        // Inline-void start affinity: land on the preceding text leaf's end (left of the void).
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

    // Boundary between two adjacent text segments where earlier text was empty.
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

  // side === 'end'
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
      // Inline-void end affinity: land on the following text leaf's start (right of the void).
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
  const [start, end] = RangeApi.edges(range);

  if (PointApi.compare(start, end) >= 0) return null;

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

  const root = options.root ?? SelectionApi.root(range);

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

/**
 * Whether `stored` still resolves at Tier 1 to the range `fresh` encodes from
 * the current document. Both carry the same endpoints and quote, and the stored
 * context still scores against the current text, which `fresh`'s context holds
 * up to `CONTEXT_LENGTH` characters on each side. Only a `fill.*` endpoint
 * needs a matching revision, so `fresh` carries one only then.
 */
export const commentAnchorStillResolves = (
  stored: CommentAnchor,
  fresh: CommentAnchor
): boolean => {
  if (
    stored.root !== fresh.root ||
    (fresh.revision !== undefined && stored.revision !== fresh.revision) ||
    stored.start.elementId !== fresh.start.elementId ||
    stored.start.offset !== fresh.start.offset ||
    stored.end.elementId !== fresh.end.elementId ||
    stored.end.offset !== fresh.end.offset ||
    stored.quote.exact !== fresh.quote.exact
  ) {
    return false;
  }

  const prefix = fresh.quote.prefix ?? '';
  const { hasContext, score } = scoreQuoteContext(
    `${prefix}${fresh.quote.exact}${fresh.quote.suffix ?? ''}`,
    prefix.length,
    prefix.length + fresh.quote.exact.length,
    stored.quote
  );

  return !hasContext || score > 0;
};

/**
 * Whether a Tier 1 or Tier 2 resolve of `anchor` could land inside `element`.
 * `false` only when the single-block quote is absent from the block text, which
 * both tiers require verbatim.
 */
export const mayResolveCommentAnchorIn = (
  element: Element,
  anchor: CommentAnchor
): boolean =>
  anchor.start.elementId !== anchor.end.elementId ||
  anchor.quote.exact.includes(COMMENT_VOID_SENTINEL) ||
  NodeApi.string(element).includes(anchor.quote.exact);

/**
 * Encode `range` against the smallest run of top-level `children` whose quote
 * context equals a full `buildCommentRootStream` encoding, so refreshing an
 * anchor costs the anchor's neighborhood instead of the whole root.
 */
export const encodeCommentAnchorInChildren = (
  children: readonly Descendant[],
  range: Range,
  schema: CommentAnchorSchema,
  options: Readonly<{ revision?: string; root?: NamedRootKey }> = {}
): CommentAnchor | null => {
  const [start, end] = RangeApi.edges(range);
  let low = start.path[0];
  let high = end.path[0];

  if (low === undefined || high === undefined) return null;

  for (let step = 1; ; step *= 2) {
    const entries: Array<Readonly<{ node: Descendant; path: Path }>> = [];

    for (let index = low; index <= high; index += 1) {
      const node = children[index];

      if (node) entries.push({ node, path: [index] });
    }

    const encoded = encodeCommentAnchorFromStream(
      buildCommentSliceStream(entries, schema),
      range,
      options
    );

    if (!encoded) return null;

    const growLow =
      low > 0 && (encoded.quote.prefix?.length ?? 0) < CONTEXT_LENGTH;
    const growHigh =
      high < children.length - 1 &&
      (encoded.quote.suffix?.length ?? 0) < CONTEXT_LENGTH;

    if (!growLow && !growHigh) return encoded;
    if (growLow) low = Math.max(0, low - step);
    if (growHigh) high = Math.min(children.length - 1, high + step);
  }
};

const isNonWhitespaceChar = (charCode: number) =>
  !/\s/.test(String.fromCharCode(charCode));

const scoreQuoteContext = (
  streamText: string,
  matchStart: number,
  matchEnd: number,
  quote: CommentAnchorQuote
): Readonly<{
  hasContext: boolean;
  hasMeaningfulContext: boolean;
  meaningfulScore: number;
  score: number;
}> => {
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

  if (!startPoint || !endPoint || PointApi.compare(startPoint, endPoint) >= 0) {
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
 * 3-tier resolution (Tier 1 exact ID+offset+quote, Tier 2 same non-`fill.*` block,
 * Tier 3 target-root quote when `allowTier3 !== false`).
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

  // Tier 1: direct elementId + offset + quote verification.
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
              PointApi.compare(startPoint, endPoint) < 0 &&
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

  // Tier 2: same non-fill.* block quote fallback.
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

  // Tier 3: target-root quote fallback (only when allowed and quote has >= 2 meaningful chars).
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

const toTextQuoteAnchor = (
  anchor: CommentAnchor,
  options: Readonly<{ elementId?: string; omitRoot?: boolean }> = {}
): TextQuoteAnchor => {
  const overrideId = options.elementId;
  const startId = overrideId ?? anchor.start.elementId;
  const endId =
    overrideId !== undefined && anchor.start.elementId === anchor.end.elementId
      ? overrideId
      : anchor.end.elementId;
  const hint = !isFillElementId(startId)
    ? Object.freeze({
        start: Object.freeze({
          elementId: startId,
          offset: anchor.start.offset,
        }),
        ...(!isFillElementId(endId)
          ? {
              end: Object.freeze({
                elementId: endId,
                offset: anchor.end.offset,
              }),
            }
          : {}),
      })
    : undefined;

  return Object.freeze({
    ...(hint ? { hint } : {}),
    quote: anchor.quote,
    ...(!options.omitRoot && anchor.root !== undefined
      ? { root: anchor.root }
      : {}),
  });
};

const rebaseDetachedRange = (
  range: Range,
  targetPath: Path,
  root: NamedRootKey | undefined
): Range => {
  const rebasePoint = (point: Point): Point => {
    const rebasedPath = [...targetPath, ...point.path.slice(1)];

    return root === undefined
      ? { offset: point.offset, path: rebasedPath }
      : { offset: point.offset, path: rebasedPath, root };
  };

  return {
    anchor: rebasePoint(range.anchor),
    focus: rebasePoint(range.focus),
  };
};

const readAuthoredMoveOnPath = (
  children: readonly Descendant[],
  path: Path,
  schema?: CommentAnchorSchema
): AuthoredMoveInfo | null => {
  let moveKind: 'delete' | 'insert' | null = null;
  let moveId: string | null = null;
  let asElementId: string | null = null;

  for (let depth = path.length; depth >= 1; depth -= 1) {
    const node = NodeApi.getIf({ children, type: '' }, path.slice(0, depth));
    if (!node || typeof node !== 'object') continue;
    const marks = (node as { authored?: unknown }).authored;
    if (!Array.isArray(marks)) continue;

    if (
      asElementId === null &&
      ElementApi.isElement(node) &&
      (!schema || !schema.isInline(node))
    ) {
      for (const mark of marks) {
        if (
          isPlainRecord(mark) &&
          mark.kind === 'as' &&
          isPlainRecord(mark.values) &&
          isNonEmptyString(mark.values.id)
        ) {
          asElementId = mark.values.id;
          break;
        }
      }
    }

    if (moveId === null) {
      for (const mark of marks) {
        if (
          isPlainRecord(mark) &&
          (mark.kind === 'delete' || mark.kind === 'insert') &&
          isNonEmptyString(mark.move)
        ) {
          moveKind = mark.kind;
          moveId = mark.move;
          break;
        }
      }
    }
  }

  return moveKind && moveId ? { asElementId, kind: moveKind, moveId } : null;
};

/**
 * Read `#24` paired move metadata (`delete` = `moveFrom`, `insert` = `moveTo`)
 * directly from stored authored marks along `range`. Returns `null` for
 * ordinary edits or deletions without a `move` token.
 */
export const readAuthoredMoveInfoInNodes = (
  children: readonly Descendant[],
  range: Range,
  schema?: CommentAnchorSchema
): AuthoredMoveInfo | null => {
  const [start, end] = RangeApi.edges(range);
  const startInfo = readAuthoredMoveOnPath(children, start.path, schema);
  if (!startInfo) return null;

  if (!PathApi.equals(start.path, end.path)) {
    const endInfo = readAuthoredMoveOnPath(children, end.path, schema);
    if (!endInfo || endInfo.kind !== startInfo.kind) return null;
  }

  return startInfo;
};

const readEditorRootChildren = (
  editor: Editor,
  root: NamedRootKey | undefined
): readonly Descendant[] | null => {
  const viewRoot = editor.read.view.root();
  if (root === viewRoot) return editor.read.children();
  if (
    root !== undefined &&
    editor.read.roots().some((entry) => entry.root === root)
  ) {
    return editor.read.root(root);
  }
  return null;
};

/**
 * Relocate a `CommentAnchor` through Plite `#22` `TextQuoteSelector` fuzzy
 * relocation (`relocateTextQuoteAnchor` / `relocateTextQuoteAnchorInNodes`).
 *
 * When `restrictToElementId` is provided (for `#24` authored move twins),
 * searches strictly inside that element in O(block size) so duplicate text in
 * other blocks can never steal the comment.
 */
export const relocateCommentAnchorWithPlite = (
  editor: Editor,
  anchor: CommentAnchor,
  options: Readonly<{
    maxErrorRatio?: number;
    requireContextMatch?: boolean;
    restrictToElementId?: string;
    root?: NamedRootKey;
  }> = {}
): ResolvedCommentAnchor | null => {
  const {
    maxErrorRatio = 0.2,
    requireContextMatch = false,
    restrictToElementId,
    root = anchor.root,
  } = options;
  const schema: CommentAnchorSchema = {
    isInline: (element) => editor.read.schema.isInline(element),
    isVoid: (element) => editor.read.schema.isVoid(element),
  };

  if (restrictToElementId && !isFillElementId(restrictToElementId)) {
    const children = readEditorRootChildren(editor, root);
    if (!children) return null;

    const found = findElementByIdInNodes(
      children,
      restrictToElementId,
      [],
      null,
      schema
    );
    if (!found) return null;

    const blockQuote = toTextQuoteAnchor(anchor, {
      elementId: restrictToElementId,
      omitRoot: true,
    });
    const relocated = relocateTextQuoteAnchorInNodes(
      [found.element],
      blockQuote,
      { maxErrorRatio, schema }
    );
    if (relocated.status === 'orphaned') return null;

    const viewRoot = editor.read.view.root();
    const outputRoot = root === viewRoot ? viewRoot : root;
    return {
      range: rebaseDetachedRange(relocated.range, found.path, outputRoot),
      tier: relocated.status === 'fuzzy' ? 4 : 2,
    };
  }

  if (meaningfulTier3CharCount(anchor.quote.exact) < 2) return null;

  const quoteAnchor = toTextQuoteAnchor(anchor);
  const relocated = relocateTextQuoteAnchor(editor, quoteAnchor, {
    maxErrorRatio,
  });
  if (relocated.status === 'orphaned') return null;

  if (requireContextMatch) {
    const children = readEditorRootChildren(editor, root);
    if (!children) return null;

    const fresh = encodeCommentAnchorInChildren(
      children,
      relocated.range,
      schema,
      { root }
    );
    if (!fresh) return null;

    const prefix = fresh.quote.prefix ?? '';
    const { hasContext, hasMeaningfulContext, meaningfulScore, score } =
      scoreQuoteContext(
        `${prefix}${fresh.quote.exact}${fresh.quote.suffix ?? ''}`,
        prefix.length,
        prefix.length + fresh.quote.exact.length,
        anchor.quote
      );
    if (
      hasContext &&
      (score === 0 || (hasMeaningfulContext && meaningfulScore === 0))
    ) {
      return null;
    }
  }

  return {
    range: relocated.range,
    tier: relocated.status === 'fuzzy' ? 4 : 3,
  };
};

const findElementByIdInNodes = (
  nodes: readonly Descendant[],
  id: string,
  basePath: Path,
  enclosingBlock: Readonly<{ element: Element; path: Path }> | null = null,
  schema?: CommentAnchorSchema
): Readonly<{
  element: Element;
  enclosingBlock: Readonly<{ element: Element; path: Path }> | null;
  path: Path;
}> | null => {
  for (let index = 0; index < nodes.length; index++) {
    const node = nodes[index];

    if (!ElementApi.isElement(node)) continue;

    const path = [...basePath, index];
    const nextEnclosing =
      schema && !schema.isInline(node) && !schema.isVoid(node)
        ? { element: node, path }
        : enclosingBlock;

    if (readElementId(node) === id) {
      return { element: node, enclosingBlock, path };
    }

    const nested = findElementByIdInNodes(
      node.children,
      id,
      path,
      nextEnclosing,
      schema
    );

    if (nested) return nested;
  }

  return null;
};

type ElementTargetRangeFailureReason =
  | 'ambiguous-quote'
  | 'element-not-found'
  | 'empty-range'
  | 'invalid-occurrence'
  | 'invalid-target'
  | 'occurrence-out-of-range'
  | 'quote-not-found';

export type ElementTargetRangeResult =
  | Readonly<{ ok: true; range: Range }>
  | Readonly<{ ok: false; reason: ElementTargetRangeFailureReason }>;

const decodeElementTargetSpan = (
  subtreeStream: CommentRootStream,
  start: number,
  end: number,
  root?: NamedRootKey
): ElementTargetRangeResult => {
  const range = decodeStreamSpan(subtreeStream, start, end, root);

  return range ? { ok: true, range } : { ok: false, reason: 'empty-range' };
};

/**
 * Resolve `{ type: 'element', id, quote?, occurrence? }` inside a root's
 * children array (stored or projected) to a concrete `Range` or structured reason.
 */
export const resolveElementTargetRange = (
  children: readonly Descendant[],
  schema: CommentAnchorSchema,
  options: Readonly<{
    id: string;
    occurrence?: number;
    quote?: string;
    root?: NamedRootKey;
  }>
): ElementTargetRangeResult => {
  const { id, occurrence, quote, root } = options;

  if (!id) return { ok: false, reason: 'invalid-target' };
  if (
    occurrence !== undefined &&
    (!Number.isInteger(occurrence) || occurrence < 1)
  ) {
    return { ok: false, reason: 'invalid-occurrence' };
  }

  const found = findElementByIdInNodes(children, id, [], null, schema);

  if (!found) return { ok: false, reason: 'element-not-found' };

  const isInlineTarget = schema.isInline(found.element);
  const host = isInlineTarget ? found.enclosingBlock : found;

  if (!host) return { ok: false, reason: 'element-not-found' };

  const subtreeStream = buildCommentSliceStream(
    [{ node: host.element, path: host.path }],
    schema
  );

  if (subtreeStream.text.length === 0 || subtreeStream.blocks.length === 0) {
    return { ok: false, reason: 'empty-range' };
  }

  let spanStart = 0;
  let spanEnd = subtreeStream.text.length;

  if (isInlineTarget) {
    const hostBlock = subtreeStream.blocks[0];

    if (!hostBlock || hostBlock.kind !== 'block') {
      return { ok: false, reason: 'empty-range' };
    }

    let minOffset = Number.POSITIVE_INFINITY;
    let maxOffset = -1;

    for (const segment of hostBlock.segments) {
      if (
        PathApi.equals(found.path, segment.path) ||
        PathApi.isAncestor(found.path, segment.path)
      ) {
        minOffset = Math.min(
          minOffset,
          hostBlock.streamStart + segment.localStart
        );
        maxOffset = Math.max(
          maxOffset,
          hostBlock.streamStart + segment.localEnd
        );
      }
    }

    if (!Number.isFinite(minOffset) || maxOffset <= minOffset) {
      return { ok: false, reason: 'empty-range' };
    }

    spanStart = minOffset;
    spanEnd = maxOffset;
  }

  const haystack = subtreeStream.text.slice(spanStart, spanEnd);

  if (haystack.length === 0) return { ok: false, reason: 'empty-range' };

  if (quote === undefined) {
    if (occurrence !== undefined) {
      return { ok: false, reason: 'invalid-occurrence' };
    }

    return decodeElementTargetSpan(subtreeStream, spanStart, spanEnd, root);
  }

  if (quote.length === 0) return { ok: false, reason: 'invalid-target' };

  const hits: Array<Readonly<{ end: number; start: number }>> = [];

  for (
    let idx = haystack.indexOf(quote, 0);
    idx !== -1;
    idx = haystack.indexOf(quote, idx + quote.length)
  ) {
    hits.push({
      end: spanStart + idx + quote.length,
      start: spanStart + idx,
    });
  }

  if (hits.length === 0) return { ok: false, reason: 'quote-not-found' };

  if (occurrence !== undefined) {
    const picked = hits[occurrence - 1];

    return picked
      ? decodeElementTargetSpan(subtreeStream, picked.start, picked.end, root)
      : { ok: false, reason: 'occurrence-out-of-range' };
  }

  if (hits.length > 1) return { ok: false, reason: 'ambiguous-quote' };

  const [only] = hits;

  if (only && haystack.includes(quote, only.start - spanStart + 1)) {
    return { ok: false, reason: 'ambiguous-quote' };
  }

  return only
    ? decodeElementTargetSpan(subtreeStream, only.start, only.end, root)
    : { ok: false, reason: 'quote-not-found' };
};

/**
 * Compute `{ elementId, quote }` for an attached range in O(range size) without
 * serializing untouched blocks in the root.
 */
export const readRangeAttachmentMetadata = (
  children: readonly Descendant[],
  schema: CommentAnchorSchema,
  range: Range
): Readonly<{ elementId: string | null; quote: string }> => {
  const [start, end] = RangeApi.edges(range);
  const firstTop = start.path[0] ?? 0;
  const lastTop = end.path[0] ?? firstTop;

  if (firstTop < 0 || lastTop >= children.length || firstTop > lastTop) {
    return { elementId: null, quote: '' };
  }

  const entries: Array<Readonly<{ node: Descendant; path: Path }>> = [];

  for (let index = firstTop; index <= lastTop; index += 1) {
    const node = children[index];

    if (node) entries.push({ node, path: [index] });
  }

  const sliceStream = buildCommentSliceStream(entries, schema);
  const startBlock = findBlockForPoint(sliceStream.blocks, start);
  const endBlock = findBlockForPoint(sliceStream.blocks, end);

  if (!startBlock || !endBlock) {
    return { elementId: null, quote: '' };
  }

  const startPos = pointToBlockPosition(startBlock, start, 'start');
  const endPos = pointToBlockPosition(endBlock, end, 'end');

  if (!startPos || !endPos || startPos.streamOffset >= endPos.streamOffset) {
    return { elementId: startBlock.elementId, quote: '' };
  }

  return {
    elementId: startBlock.elementId,
    quote: sliceStream.text.slice(startPos.streamOffset, endPos.streamOffset),
  };
};
