import type { ElementNode } from '../core';
import {
  type Descendant,
  type Path,
  type Point,
  type Range,
  isElementNode,
  findEdgeText,
  isTextNode,
  isPlainRecord,
  pathCompare,
  pathEquals,
  pathIsCommon,
  pointCompare,
  rangeEdges,
  selectionRoot,
} from './detached.internal';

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
  root?: string;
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

function fields(input: unknown, keys: string[], label = '') {
  if (
    !isPlainRecord(input) ||
    Reflect.ownKeys(input).some(
      (k) => typeof k !== 'string' || !keys.includes(k)
    )
  ) {
    throw new Error(`Invalid comment anchor${label}`);
  }

  return (key: string) => {
    const field = Object.getOwnPropertyDescriptor(input, key);
    return field?.enumerable && Object.hasOwn(field, 'value')
      ? (field.value as unknown)
      : undefined;
  };
}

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
  const get = fields(input, ['elementId', 'offset'], ' endpoint');
  const elementId = get('elementId');
  const offset = get('offset');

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
  const get = fields(input, ['exact', 'prefix', 'suffix'], ' quote');
  const exact = get('exact');
  const prefix = get('prefix');
  const suffix = get('suffix');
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
  const get = fields(input, ['start', 'end', 'root', 'revision', 'quote']);
  const start = validateEndpoint(get('start'));
  const end = validateEndpoint(get('end'));
  const quote = validateQuote(get('quote'));
  const root = get('root');
  const revision = get('revision');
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

/** Join leaf blocks with newlines, counting each opaque node as one character. */
export function buildCommentRootStream(
  children: readonly Descendant[],
  schema: CommentAnchorSchema
): CommentRootStream {
  const blocks: CommentRootStreamBlock[] = [];
  const blocksById = new Map<string, CommentRootStreamBlock[]>();
  const opaque = (node: ElementNode) =>
    schema.isVoid(node) || schema.isOpaqueUnknown?.(node);

  function visit(node: Descendant, path: Path) {
    if (!isElementNode(node)) return;
    const isVoid = opaque(node);
    if (!isVoid && !isLeafTextBearingBlock(node, schema)) {
      node.children.forEach((child, i) => visit(child, [...path, i]));
      return;
    }
    const streamStart = (blocks.at(-1)?.streamEnd ?? -1) + 1;
    const segments: BlockSegment[] = [];
    let text = '';
    function append(child: Descendant, at: Path) {
      const leaf = isTextNode(child);
      if (!leaf) {
        if (!isElementNode(child)) return;
        if (!opaque(child)) {
          child.children.forEach((c, i) => append(c, [...at, i]));
          return;
        }
      }
      const localStart = text.length;
      text += leaf ? child.text : COMMENT_VOID_SENTINEL;
      segments.push(
        Object.freeze({
          kind: leaf ? 'text' : 'void',
          localStart,
          localEnd: text.length,
          path: at,
          streamStart: streamStart + localStart,
          streamEnd: streamStart + text.length,
        })
      );
    }
    if (isVoid) append(node, path);
    else node.children.forEach((c, i) => append(c, [...path, i]));
    const elementId = isNonEmptyString(node.id) ? node.id : null;
    const block: CommentRootStreamBlock = Object.freeze({
      elementId,
      kind: isVoid ? 'void' : 'block',
      path,
      segments: Object.freeze(segments),
      streamStart,
      streamEnd: streamStart + text.length,
      text,
      ...(isVoid
        ? { voidTextPath: findEdgeText(node.children, path)?.path }
        : {}),
    });
    blocks.push(block);
    if (elementId) {
      const list = blocksById.get(elementId);
      if (list) list.push(block);
      else blocksById.set(elementId, [block]);
    }
  }
  children.forEach((child, i) => visit(child, [i]));
  return Object.freeze({
    blocks: Object.freeze(blocks),
    blocksById,
    text: blocks.map((b) => b.text).join('\n'),
  });
}

const findBlockForPoint = (
  blocks: readonly CommentRootStreamBlock[],
  point: Point
): CommentRootStreamBlock | null => {
  let low = 0;
  let high = blocks.length - 1;

  while (low <= high) {
    const mid = (low + high) >> 1;
    const block = blocks[mid];

    if (pathIsCommon(block.path, point.path)) return block;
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
  const position = (localOffset: number) => ({
    localOffset,
    streamOffset: block.streamStart + localOffset,
  });
  if (block.kind === 'void') return position(side === 'start' ? 0 : 1);
  for (const { kind, path, localStart, localEnd } of block.segments) {
    if (kind === 'text' && pathEquals(path, point.path)) {
      return position(
        localStart + Math.max(0, Math.min(point.offset, localEnd - localStart))
      );
    }

    if (kind === 'void' && pathIsCommon(path, point.path)) {
      return position(side === 'start' ? localStart : localEnd);
    }
  }
  return null;
};

const blockLocalToPoint = (
  block: CommentRootStreamBlock,
  localOffset: number,
  side: 'end' | 'start',
  root: string | undefined
): Point | null => {
  const withRoot = (path: Path, offset: number): Point =>
    root === undefined ? { offset, path } : { offset, path, root };

  if (localOffset < 0 || localOffset > block.text.length) return null;

  if (block.kind === 'void') {
    if (!block.voidTextPath) return null;

    return withRoot(block.voidTextPath, 0);
  }

  const start = side === 'start';
  const { segments } = block;
  const edge = (s?: BlockSegment) =>
    s ? withRoot(s.path, start ? s.localEnd - s.localStart : 0) : null;
  let previous: BlockSegment | undefined;
  let fallback: BlockSegment | undefined;
  for (const [i, s] of segments.entries()) {
    if (s.kind === 'void') {
      if (localOffset === (start ? s.localStart : s.localEnd)) {
        return edge(
          start
            ? previous
            : segments.slice(i + 1).find((n) => n.kind === 'text')
        );
      }

      continue;
    }
    previous = s;
    if (localOffset < s.localStart || localOffset > s.localEnd) continue;
    if (start ? localOffset < s.localEnd : localOffset > s.localStart) {
      return withRoot(s.path, localOffset - s.localStart);
    }

    if (!fallback || !start) fallback = s;
  }
  if (start && localOffset === block.text.length) return edge(previous);
  if (!start && localOffset === 0) {
    return edge(segments.find((s) => s.kind === 'text'));
  }
  return fallback
    ? withRoot(fallback.path, localOffset - fallback.localStart)
    : null;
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
  options: Readonly<{ revision?: string; root?: string }> = {}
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
  const { prefix = '', suffix = '' } = quote;
  let score = 0;
  let meaningfulScore = 0;
  function compare(context: string, at: number, direction: -1 | 1) {
    for (let i = 0; i < context.length; i++) {
      const code = streamText.charCodeAt(at + i * direction);
      if (
        code !==
        context.charCodeAt(direction === 1 ? i : context.length - i - 1)
      ) {
        break;
      }
      score += 1;
      if (isNonWhitespaceChar(code)) meaningfulScore += 1;
    }
  }
  compare(prefix, matchStart - 1, -1);
  compare(suffix, matchEnd, 1);
  return {
    hasContext: Boolean(prefix || suffix),
    hasMeaningfulContext: /\S/.test(prefix) || /\S/.test(suffix),
    meaningfulScore,
    score,
  };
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
  root: string | undefined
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
    root?: string;
  }> = {}
): ResolvedCommentAnchor | null => {
  const { allowTier3 = true, currentRevision, root } = options;
  const { start, end, quote, revision } = anchor;
  const unique = (id: string) => {
    const candidates = stream.blocksById.get(id);
    return candidates?.length === 1 ? candidates[0] : undefined;
  };
  const first = unique(start.elementId);
  const last = unique(end.elementId);
  const exact = revision !== undefined && currentRevision === revision;
  const fill = isFillElementId(start.elementId);
  if (
    first &&
    last &&
    (exact || (!fill && !isFillElementId(end.elementId))) &&
    start.offset <= first.text.length &&
    end.offset <= last.text.length
  ) {
    const from = first.streamStart + start.offset;
    const to = last.streamStart + end.offset;
    if (from < to && stream.text.slice(from, to) === quote.exact) {
      const { hasContext, score } = scoreQuoteContext(
        stream.text,
        from,
        to,
        quote
      );
      if (exact || !hasContext || score > 0) {
        const range = decodeStreamSpan(stream, from, to, root);
        if (range) return { range, tier: 1 };
      }
    }
  }
  function search(text: string, offset: number, tier: 2 | 3) {
    const match = pickUniqueQuoteMatch(
      text,
      offset,
      stream.text,
      quote,
      tier === 3
    );
    const range =
      match &&
      decodeStreamSpan(stream, match.streamStart, match.streamEnd, root);
    return range ? { range, tier } : null;
  }
  if (!fill && first && start.elementId === end.elementId) {
    const local = search(first.text, first.streamStart, 2);
    if (local) return local;
  }
  return allowTier3 && meaningfulTier3CharCount(quote.exact) >= 2
    ? search(stream.text, 0, 3)
    : null;
};
