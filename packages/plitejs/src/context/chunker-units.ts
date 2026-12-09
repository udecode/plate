import { sha256HexSync } from '../core/sha256';
import {
  type Descendant,
  type Element,
  ElementApi,
  type NamedRootKey,
  type Path,
  type Point,
  TextApi,
} from '../interfaces';
import {
  defaultTokenEstimator,
  evaluateTokenEstimator,
  hashBlock,
} from './tokens';
import {
  type AncestorBreadcrumbItem,
  type ChunkNodesOptions,
  type ChunkOptions,
  ContextValidationError,
  type TextQuoteNodesSchema,
  type TokenEstimator,
} from './types';

const DEFAULT_MAX_CHUNK_TOKENS = 512;
const DEFAULT_MAX_DEPTH = 64;
const DEFAULT_ANCHOR_CONTEXT_LENGTH = 32;
export const KEYED_BLOCK_INDEX_MAX_ENTRIES = 65_536;
const HEADING_TYPE_RE = /^h([1-6])$/u;

export type NormalizedChunkConfig = Readonly<{
  anchorContextLength: number;
  estimateTokens: TokenEstimator;
  getHeadingLevel: (element: Element) => number | null;
  getNodeLabel: (element: Element) => string | null;
  includeBreadcrumbTokens: boolean;
  maxChunkTokens: number;
  maxDepth: number;
  renderBlock?: ChunkOptions['renderBlock'];
  root?: NamedRootKey;
  schema?: TextQuoteNodesSchema;
}>;

export type LeafTextSlice = Readonly<{
  endOffset: number;
  startOffset: number;
  text: string;
}>;

export type BlockUnit = Readonly<{
  blockIds: readonly string[];
  containerBreadcrumb: readonly AncestorBreadcrumbItem[];
  hash: string;
  headingItem: AncestorBreadcrumbItem | null;
  /** Local path inside the top-level block for nested splits (`[]` for whole block). */
  localPath: Path;
  nodes: readonly Descendant[];
  /** Optional UTF-16 slice bounds within a split single-block text stream. */
  slice?: Readonly<{ endOffset: number; startOffset: number }>;
  text: string;
  tokens: number;
}>;

const defaultGetHeadingLevel = (element: Element): number | null => {
  const type = typeof element.type === 'string' ? element.type : '';
  const match = HEADING_TYPE_RE.exec(type);

  if (match) return Number(match[1]);

  if (type === 'heading') {
    const { level } = element as Readonly<Record<string, unknown>>;

    if (
      typeof level === 'number' &&
      Number.isInteger(level) &&
      level >= 1 &&
      level <= 6
    ) {
      return level;
    }
  }

  return null;
};

const defaultGetNodeLabel = (element: Element): string | null => {
  const type = typeof element.type === 'string' ? element.type : '';

  return type.length > 0 ? type : null;
};

export const normalizeChunkConfig = (
  options?: ChunkNodesOptions
): NormalizedChunkConfig => {
  const maxChunkTokens = options?.maxChunkTokens ?? DEFAULT_MAX_CHUNK_TOKENS;

  if (
    typeof maxChunkTokens !== 'number' ||
    !Number.isInteger(maxChunkTokens) ||
    maxChunkTokens < 1
  ) {
    throw new ContextValidationError(
      `maxChunkTokens must be a positive integer; received ${String(maxChunkTokens)}.`
    );
  }

  const maxDepth = options?.maxDepth ?? DEFAULT_MAX_DEPTH;

  if (
    typeof maxDepth !== 'number' ||
    !Number.isInteger(maxDepth) ||
    maxDepth < 1
  ) {
    throw new ContextValidationError(
      `maxDepth must be a positive integer; received ${String(maxDepth)}.`
    );
  }

  const anchorContextLength =
    options?.anchorContextLength ?? DEFAULT_ANCHOR_CONTEXT_LENGTH;

  if (
    typeof anchorContextLength !== 'number' ||
    !Number.isInteger(anchorContextLength) ||
    anchorContextLength < 0
  ) {
    throw new ContextValidationError(
      `anchorContextLength must be a non-negative integer; received ${String(anchorContextLength)}.`
    );
  }

  return {
    anchorContextLength,
    estimateTokens: options?.estimateTokens ?? defaultTokenEstimator,
    getHeadingLevel: options?.getHeadingLevel ?? defaultGetHeadingLevel,
    getNodeLabel: options?.getNodeLabel ?? defaultGetNodeLabel,
    includeBreadcrumbTokens: options?.includeBreadcrumbTokens ?? true,
    maxChunkTokens,
    maxDepth,
    ...(options?.renderBlock ? { renderBlock: options.renderBlock } : {}),
    ...(options?.root !== undefined ? { root: options.root } : {}),
    ...(options?.schema ? { schema: options.schema } : {}),
  };
};

/**
 * Iteratively verifies that `nodes` does not exceed `maxDepth` without using the JS call stack.
 * Throws `ContextValidationError` (never `RangeError`) on pathological nesting.
 */
export const assertMaxDepth = (
  nodes: readonly Descendant[],
  maxDepth: number
): void => {
  const stack: Array<{ depth: number; node: Descendant }> = [];

  for (let i = nodes.length - 1; i >= 0; i -= 1) {
    const node = nodes[i];

    if (node) stack.push({ depth: 1, node });
  }

  while (stack.length > 0) {
    const frame = stack.pop();

    if (!frame) break;
    if (frame.depth > maxDepth) {
      throw new ContextValidationError(
        `Document AST exceeds maximum nesting depth of ${maxDepth}.`
      );
    }

    if (ElementApi.isElement(frame.node)) {
      const { children } = frame.node;

      for (let i = children.length - 1; i >= 0; i -= 1) {
        const child = children[i];

        if (child) stack.push({ depth: frame.depth + 1, node: child });
      }
    }
  }
};

export const getElementId = (node: Descendant): string | undefined => {
  if (!ElementApi.isElement(node)) return undefined;
  const raw = (node as Readonly<Record<string, unknown>>).id;

  return typeof raw === 'string' && raw.length > 0 ? raw : undefined;
};

export const extractPlainText = (
  node: Descendant,
  schema?: TextQuoteNodesSchema
): string => {
  if (TextApi.isText(node)) return node.text;
  if (!ElementApi.isElement(node)) return '';
  if (schema?.isVoid?.(node)) return '\uFFFC';

  const parts: string[] = [];

  for (const child of node.children) {
    if (TextApi.isText(child)) {
      parts.push(child.text);
    } else if (ElementApi.isElement(child)) {
      if (schema?.isVoid?.(child)) {
        parts.push('\uFFFC');
      } else {
        const childText = extractPlainText(child, schema);

        if (childText.length > 0) {
          if (parts.length > 0 && !schema?.isInline?.(child)) {
            parts.push('\n');
          }
          parts.push(childText);
        }
      }
    }
  }

  return parts.join('');
};

export const hasStructuralElementChildren = (
  element: Element,
  schema?: TextQuoteNodesSchema
): boolean => {
  if (schema?.isVoid?.(element)) return false;

  for (const child of element.children) {
    if (ElementApi.isElement(child) && !schema?.isInline?.(child)) {
      return true;
    }
  }

  return false;
};

export const formatBreadcrumbHeader = (
  breadcrumb: readonly AncestorBreadcrumbItem[]
): string => {
  if (breadcrumb.length === 0) return '';

  return breadcrumb.map((item) => item.label).join(' > ');
};

const snapToSurrogateBoundary = (text: string, index: number): number => {
  if (index <= 0 || index >= text.length) return index;
  const code = text.charCodeAt(index);

  if (code >= 0xdc_00 && code <= 0xdf_ff) {
    const prev = text.charCodeAt(index - 1);

    if (prev >= 0xd8_00 && prev <= 0xdb_ff) {
      return index - 1;
    }
  }

  return index;
};

export const splitLeafText = (
  text: string,
  maxTokens: number,
  estimateTokens: TokenEstimator
): readonly LeafTextSlice[] => {
  if (text.length === 0) return [];
  if (evaluateTokenEstimator(estimateTokens, text) <= maxTokens) {
    return [{ endOffset: text.length, startOffset: 0, text }];
  }

  const slices: LeafTextSlice[] = [];
  let cursor = 0;

  while (cursor < text.length) {
    let lo = 1;
    let hi = text.length - cursor;
    let best = 0;

    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const candidateEnd = snapToSurrogateBoundary(text, cursor + mid);

      if (candidateEnd <= cursor) {
        lo = mid + 1;
        continue;
      }

      const candidate = text.slice(cursor, candidateEnd);

      if (evaluateTokenEstimator(estimateTokens, candidate) <= maxTokens) {
        best = candidateEnd - cursor;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }

    if (best === 0) {
      const firstCodePoint = text.codePointAt(cursor);
      const step =
        firstCodePoint !== undefined && firstCodePoint > 0xff_ff ? 2 : 1;
      const endOffset = cursor + step;

      slices.push({
        endOffset,
        startOffset: cursor,
        text: text.slice(cursor, endOffset),
      });
      cursor = endOffset;
      continue;
    }

    let endOffset = cursor + best;

    if (endOffset < text.length) {
      const windowText = text.slice(cursor, endOffset);
      const lineBreak = windowText.lastIndexOf('\n');
      const sentenceBreak = Math.max(
        windowText.lastIndexOf('. '),
        windowText.lastIndexOf('? '),
        windowText.lastIndexOf('! ')
      );
      const wordBreak = windowText.lastIndexOf(' ');

      if (lineBreak > Math.floor(best * 0.4)) {
        endOffset = cursor + lineBreak + 1;
      } else if (sentenceBreak > Math.floor(best * 0.4)) {
        endOffset = cursor + sentenceBreak + 2;
      } else if (wordBreak > Math.floor(best * 0.4)) {
        endOffset = cursor + wordBreak + 1;
      }
    }

    endOffset = snapToSurrogateBoundary(text, endOffset);
    if (endOffset <= cursor) {
      const firstCodePoint = text.codePointAt(cursor);
      const step =
        firstCodePoint !== undefined && firstCodePoint > 0xff_ff ? 2 : 1;

      endOffset = cursor + step;
    }

    slices.push({
      endOffset,
      startOffset: cursor,
      text: text.slice(cursor, endOffset),
    });
    cursor = endOffset;
  }

  return slices;
};

const collectNodeIds = (node: Descendant): readonly string[] => {
  const id = getElementId(node);

  return id ? [id] : [];
};

export const splitBlockNode = (
  node: Descendant,
  config: NormalizedChunkConfig,
  containerBreadcrumb: readonly AncestorBreadcrumbItem[],
  localPath: Path,
  childIndex: number,
  headingItem: AncestorBreadcrumbItem | null
): readonly BlockUnit[] => {
  const blockIds = collectNodeIds(node);
  const renderedText = config.renderBlock
    ? config.renderBlock(node, {
        ancestorBreadcrumb: containerBreadcrumb,
        childIndex,
        maxDepth: config.maxDepth,
      })
    : extractPlainText(node, config.schema);
  const tokens = evaluateTokenEstimator(config.estimateTokens, renderedText);

  if (tokens <= config.maxChunkTokens || !ElementApi.isElement(node)) {
    return [
      Object.freeze({
        blockIds,
        containerBreadcrumb,
        hash: hashBlock(node),
        headingItem,
        localPath,
        nodes: Object.freeze([node]),
        text: renderedText,
        tokens,
      }),
    ];
  }

  if (hasStructuralElementChildren(node, config.schema)) {
    const label = config.getNodeLabel(node) ?? node.type;
    const blockId = getElementId(node);
    const nextBreadcrumb: readonly AncestorBreadcrumbItem[] = Object.freeze([
      ...containerBreadcrumb,
      Object.freeze({
        ...(blockId ? { blockId } : {}),
        depth: containerBreadcrumb.length + 1,
        kind: 'container' as const,
        label,
        type: node.type,
      }),
    ]);

    const childUnits: BlockUnit[] = [];

    for (const [i, child] of node.children.entries()) {
      const split = splitBlockNode(
        child,
        config,
        nextBreadcrumb,
        [...localPath, i],
        childIndex,
        null
      );

      for (const unit of split) {
        childUnits.push(unit);
      }
    }

    if (childUnits.length > 0) {
      return childUnits;
    }
  }

  const leafSlices = splitLeafText(
    renderedText,
    config.maxChunkTokens,
    config.estimateTokens
  );

  if (leafSlices.length <= 1) {
    return [
      Object.freeze({
        blockIds,
        containerBreadcrumb,
        hash: hashBlock(node),
        headingItem,
        localPath,
        nodes: Object.freeze([node]),
        text: renderedText,
        tokens,
      }),
    ];
  }

  const baseHash = hashBlock(node);

  return leafSlices.map((slice, idx) =>
    Object.freeze({
      blockIds,
      containerBreadcrumb,
      hash: sha256HexSync(
        `${baseHash}:${idx}:${slice.startOffset}:${slice.endOffset}`
      ),
      headingItem: idx === 0 ? headingItem : null,
      localPath,
      nodes: Object.freeze([node]),
      slice: Object.freeze({
        endOffset: slice.endOffset,
        startOffset: slice.startOffset,
      }),
      text: slice.text,
      tokens: evaluateTokenEstimator(config.estimateTokens, slice.text),
    })
  );
};

export const findEdgeTextPoint = (
  node: Descendant,
  basePath: Path,
  edge: 'end' | 'start',
  root: NamedRootKey | undefined
): Point | null => {
  if (TextApi.isText(node)) {
    return {
      offset: edge === 'end' ? node.text.length : 0,
      path: basePath,
      ...(root !== undefined ? { root } : {}),
    };
  }

  if (!ElementApi.isElement(node) || node.children.length === 0) return null;

  if (edge === 'start') {
    for (const [i, child] of node.children.entries()) {
      const found = findEdgeTextPoint(child, [...basePath, i], 'start', root);

      if (found) return found;
    }
  } else {
    for (let i = node.children.length - 1; i >= 0; i -= 1) {
      const child = node.children[i];

      if (!child) continue;
      const found = findEdgeTextPoint(child, [...basePath, i], 'end', root);

      if (found) return found;
    }
  }

  return null;
};

export const findPointAtBlockOffset = (
  node: Descendant,
  basePath: Path,
  targetOffset: number,
  root: NamedRootKey | undefined,
  schema?: TextQuoteNodesSchema
): Point | null => {
  let remaining = Math.max(0, targetOffset);
  let lastTextPoint: Point | null = null;

  const walk = (curr: Descendant, path: Path): Point | null => {
    if (TextApi.isText(curr)) {
      const len = curr.text.length;

      lastTextPoint = {
        offset: len,
        path,
        ...(root !== undefined ? { root } : {}),
      };

      if (remaining <= len) {
        return {
          offset: remaining,
          path,
          ...(root !== undefined ? { root } : {}),
        };
      }
      remaining -= len;

      return null;
    }

    if (ElementApi.isElement(curr)) {
      if (schema?.isVoid?.(curr)) {
        const voidEdge = findEdgeTextPoint(curr, path, 'start', root);

        if (voidEdge) lastTextPoint = voidEdge;
        if (remaining === 0 && voidEdge) {
          return voidEdge;
        }
        remaining = Math.max(0, remaining - 1);

        return null;
      }

      let hasPrecedingNonEmpty = false;

      for (const [i, child] of curr.children.entries()) {
        if (
          ElementApi.isElement(child) &&
          !schema?.isInline?.(child) &&
          !schema?.isVoid?.(child)
        ) {
          const childText = extractPlainText(child, schema);

          if (childText.length > 0 && hasPrecedingNonEmpty) {
            if (remaining === 0 && lastTextPoint) {
              return lastTextPoint;
            }
            remaining = Math.max(0, remaining - 1);
          }
          const hit = walk(child, [...path, i]);

          if (hit) return hit;
          if (childText.length > 0) hasPrecedingNonEmpty = true;
        } else {
          const hit = walk(child, [...path, i]);

          if (hit) return hit;
          if (
            (TextApi.isText(child) && child.text.length > 0) ||
            (ElementApi.isElement(child) && schema?.isVoid?.(child))
          ) {
            hasPrecedingNonEmpty = true;
          }
        }
      }
    }

    return null;
  };

  return walk(node, basePath) ?? lastTextPoint;
};

export const resolveNodeAtPath = (
  rootNodes: readonly Descendant[],
  path: Path
): Descendant | null => {
  const rootIdx = path[0];

  if (rootIdx === undefined) return null;
  let curr: Descendant | undefined = rootNodes[rootIdx];

  for (let i = 1; i < path.length; i += 1) {
    const step = path[i];

    if (step === undefined || !curr || !ElementApi.isElement(curr)) return null;
    curr = curr.children[step];
  }

  return curr ?? null;
};
