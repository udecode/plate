import { isFillElementId } from '../core/element-id';
import {
  type Descendant,
  type Element,
  ElementApi,
  type NamedRootKey,
  type Node,
  type NodeTextRangeView,
  type Path,
  PathApi,
  type Point,
  type Range,
  type RootKey,
  TextApi,
  type TextQuoteAnchor,
} from '../index';
import type { DiagnosticBlockTextTarget } from './types';

type ProjectedLeaf = Readonly<{
  end: number;
  relativePath: Path;
  start: number;
}>;

export type BlockProjection = Readonly<{
  leaves: readonly ProjectedLeaf[];
  text: string;
  voidOffsets: readonly number[];
}>;

export type PointLocation =
  | Readonly<{ kind: 'text'; offset: number }>
  | Readonly<{ end: number; kind: 'void'; start: number }>;

const DEFAULT_QUOTE_CONTEXT = 32;

const isInlineSubtree = (
  view: NodeTextRangeView,
  node: Descendant
): boolean => {
  if (TextApi.isText(node)) return true;
  if (!view.schema.isInline(node)) return false;
  if (view.schema.isVoid?.(node)) return true;

  return node.children.every((child) => isInlineSubtree(view, child));
};

export const computeBlockKind = (
  view: NodeTextRangeView,
  node: Node
): 'container' | 'other' | 'text-block' => {
  if (
    !ElementApi.isElement(node) ||
    view.schema.isInline(node) ||
    view.schema.isVoid?.(node) ||
    node.children.length === 0
  ) {
    return 'other';
  }

  return node.children.every((child) => isInlineSubtree(view, child))
    ? 'text-block'
    : 'container';
};

export const projectBlock = (
  view: NodeTextRangeView,
  block: Element
): BlockProjection => {
  const chunks: string[] = [];
  const leaves: ProjectedLeaf[] = [];
  const voidOffsets: number[] = [];
  let offset = 0;

  const walk = (children: readonly Descendant[], parent: Path) => {
    for (let index = 0; index < children.length; index += 1) {
      const child = children[index];
      const relativePath = [...parent, index];

      if (TextApi.isText(child)) {
        if (!view.nodes.isContent(child)) continue;

        const start = offset;

        offset += child.text.length;
        chunks.push(child.text);
        leaves.push({ end: offset, relativePath, start });
        continue;
      }

      if (view.schema.isVoid?.(child)) {
        voidOffsets.push(offset);
        chunks.push('\uFFFC');
        offset += 1;
        continue;
      }

      walk(child.children, relativePath);
    }
  };

  walk(block.children, []);

  return { leaves, text: chunks.join(''), voidOffsets };
};

export const crossesVoid = (
  voidOffsets: readonly number[],
  start: number,
  end: number
): boolean => voidOffsets.some((offset) => offset >= start && offset < end);

export const rangeFromProjection = (
  projection: BlockProjection,
  blockPath: Path,
  start: number,
  end: number
): Range | null => {
  let anchor: Point | null = null;
  let focus: Point | null = null;

  for (const leaf of projection.leaves) {
    if (!anchor && leaf.start <= start && start < leaf.end) {
      anchor = {
        offset: start - leaf.start,
        path: [...blockPath, ...leaf.relativePath],
      };
    }
    if (!focus && leaf.start < end && end <= leaf.end) {
      focus = {
        offset: end - leaf.start,
        path: [...blockPath, ...leaf.relativePath],
      };
    }
    if (anchor && focus) return { anchor, focus };
  }

  return null;
};

export const locatePointInBlock = (
  view: NodeTextRangeView,
  block: Element,
  blockPath: Path,
  point: Point
): PointLocation | null => {
  let offset = 0;

  const walk = (
    children: readonly Descendant[],
    parent: Path
  ): PointLocation | null => {
    for (let index = 0; index < children.length; index += 1) {
      const child = children[index];
      const path = [...parent, index];

      if (TextApi.isText(child)) {
        const content = view.nodes.isContent(child);

        if (PathApi.equals(path, point.path)) {
          return {
            kind: 'text',
            offset: content ? offset + point.offset : offset,
          };
        }
        if (content) offset += child.text.length;
        continue;
      }

      if (view.schema.isVoid?.(child)) {
        if (PathApi.isCommon(path, point.path)) {
          return { end: offset + 1, kind: 'void', start: offset };
        }
        offset += 1;
        continue;
      }

      const nested = walk(child.children, path);

      if (nested) return nested;
    }

    return null;
  };

  return walk(block.children, blockPath);
};

export const getDurableElementId = (element: Element): string | undefined => {
  const { id } = element as Readonly<{ id?: unknown }>;

  return typeof id === 'string' && id.length > 0 && !isFillElementId(id)
    ? id
    : undefined;
};

export const captureSingleBlockQuote = (
  projection: BlockProjection,
  block: Element,
  start: number,
  end: number,
  root?: RootKey,
  contextLength = DEFAULT_QUOTE_CONTEXT
): TextQuoteAnchor | null => {
  if (
    !Number.isInteger(start) ||
    !Number.isInteger(end) ||
    start < 0 ||
    start >= end ||
    end > projection.text.length ||
    crossesVoid(projection.voidOffsets, start, end)
  ) {
    return null;
  }

  const exact = projection.text.slice(start, end);
  const prefixStart = Math.max(0, start - contextLength);
  const suffixEnd = Math.min(projection.text.length, end + contextLength);
  const prefix = projection.text.slice(prefixStart, start);
  const suffix = projection.text.slice(end, suffixEnd);
  const elementId = getDurableElementId(block);
  const quote = Object.freeze({
    exact,
    ...(prefix.length > 0 ? { prefix } : {}),
    ...(suffix.length > 0 ? { suffix } : {}),
  });
  const namedRoot: NamedRootKey | undefined =
    root !== undefined && root !== 'main' ? root : undefined;

  return Object.freeze({
    ...(elementId
      ? {
          hint: Object.freeze({
            end: Object.freeze({ elementId, offset: end }),
            start: Object.freeze({ elementId, offset: start }),
          }),
        }
      : {}),
    quote,
    ...(namedRoot !== undefined ? { root: namedRoot } : {}),
  });
};

export const sameNode = (a: Descendant, b: Descendant): boolean => {
  if (a === b) return true;

  const keys = Object.keys(a);

  return (
    keys.length === Object.keys(b).length &&
    keys.every((key) =>
      key === 'children'
        ? ElementApi.isElement(a) &&
          ElementApi.isElement(b) &&
          a.children.length === b.children.length &&
          a.children.every((child, index) => sameNode(child, b.children[index]))
        : Object.hasOwn(b, key) && Object.is(a[key], b[key])
    )
  );
};

export const diffSpan = (before: string, after: string) => {
  const shortest = Math.min(before.length, after.length);
  let prefix = 0;

  while (prefix < shortest && before[prefix] === after[prefix]) prefix += 1;

  let suffix = 0;

  while (
    suffix < shortest - prefix &&
    before[before.length - 1 - suffix] === after[after.length - 1 - suffix]
  ) {
    suffix += 1;
  }

  return { prefix, shift: after.length - before.length, suffix };
};

export const shiftBlockTextTarget = (
  target: DiagnosticBlockTextTarget,
  projection: BlockProjection,
  block: Element,
  start: number,
  end: number,
  captureQuotes: boolean,
  root?: RootKey
): DiagnosticBlockTextTarget => {
  const quote = captureQuotes
    ? captureSingleBlockQuote(projection, block, start, end, root)
    : null;

  return Object.freeze({
    ...target,
    end,
    ...(quote !== null ? { quote } : {}),
    start,
  });
};
